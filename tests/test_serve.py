"""`pompy serve`: the dashboard as a local web app, reading memory on demand (synthetic data)."""

import http.client
import json
import shutil
import threading
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from pompy import serve
from pompy.ingest import ingest

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def server(tmp_path, monkeypatch):
    source = tmp_path / "projects"
    shutil.copytree(FIXTURES / "projects", source)
    monkeypatch.setenv("POMPY_SOURCE", str(source))
    monkeypatch.setenv("POMPY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("POMPY_OUT", str(tmp_path / "out"))
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setattr("pompy.think.load_env", lambda: None)  # never read the real .env
    ingest(source, tmp_path / "data")
    srv = serve.make_server(0, ZoneInfo("UTC"))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv, tmp_path
    srv.shutdown()
    srv.server_close()


def call(srv, method, path, body=None, host=None, origin="same"):
    port = srv.server_address[1]
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    headers = {"Host": host or f"localhost:{port}"}
    if origin == "same":
        headers["Origin"] = f"http://localhost:{port}"
    elif origin:
        headers["Origin"] = origin
    data = None if body is None else json.dumps(body).encode()
    if data is not None:
        headers["Content-Type"] = "application/json"
    conn.request(method, path, body=data, headers=headers)
    res = conn.getresponse()
    out = res.status, res.read(), res.getheader("Content-Type")
    conn.close()
    return out


def test_binds_to_this_mac_only(server):
    srv, _ = server
    assert srv.server_address[0] == "127.0.0.1"


def test_serves_the_page_with_the_local_shim_first(server):
    srv, _ = server
    status, body, ctype = call(srv, "GET", "/")
    html = body.decode()
    assert status == 200 and ctype.startswith("text/html")
    assert html.index("local-shim.js") < html.index("scorer.js")
    status, body, _ = call(srv, "GET", "/local-shim.js")
    assert status == 200 and b"window.claude" in body
    assert call(srv, "GET", "/app-core.js")[0] == 200


def test_data_is_built_live_from_the_store(server):
    srv, _ = server
    status, body, _ = call(srv, "GET", "/data.json")
    data = json.loads(body)
    assert status == 200 and data["meta"]["prompts"] == 10
    assert {"rules", "prompts", "score"} <= set(data)


def test_only_listed_files_are_served(server):
    srv, _ = server
    for path in ("/../pyproject.toml", "/..%2Fcli.py", "/serve.py", "/data/pompy.db", "/x.js"):
        assert call(srv, "GET", path)[0] == 404, path


def test_store_round_trip_lands_in_data_dir(server):
    srv, tmp = server
    plan = {"items": [{"goal": "ship it"}], "at": "2026-01-01"}
    assert call(srv, "PUT", "/api/store/plans", plan)[0] == 200
    status, body, _ = call(srv, "GET", "/api/store/plans")
    assert status == 200 and json.loads(body)["value"] == plan
    saved = json.loads((tmp / "data" / "local_store.json").read_text())
    assert saved["plans"] == plan
    assert call(srv, "DELETE", "/api/store/plans")[0] == 200
    assert json.loads(call(srv, "GET", "/api/store/plans")[1])["value"] is None
    assert call(srv, "PUT", "/api/store/bad%20key!", {})[0] == 400


def test_feedback_is_appended_and_readable(server):
    srv, _ = server
    assert call(srv, "POST", "/api/feedback", {"text": "  "})[0] == 400
    status, body, _ = call(srv, "POST", "/api/feedback", {"text": "Bigger score", "where": "home"})
    assert status == 200 and json.loads(body)["text"] == "Bigger score"
    notes = serve.read_feedback()
    assert [n["text"] for n in notes] == ["Bigger score"] and notes[0]["where"] == "home"


def test_other_hosts_and_origins_are_refused(server):
    srv, _ = server
    assert call(srv, "GET", "/data.json", host="evil.example:80")[0] == 403  # DNS rebinding
    assert call(srv, "PUT", "/api/store/plans", {}, origin=None)[0] == 403
    assert call(srv, "PUT", "/api/store/plans", {}, origin="http://evil.example")[0] == 403
    evil = "http://evil.example"
    assert call(srv, "POST", "/api/feedback", {"text": "hi"}, origin=evil)[0] == 403


def test_asking_claude_is_off_without_a_key(server):
    srv, _ = server
    assert call(srv, "POST", "/api/sample", {"prompt": ""})[0] == 501


def test_refresh_reads_new_chats(server):
    srv, _ = server
    status, body, _ = call(srv, "POST", "/api/refresh")
    assert status == 200 and json.loads(body)["new_prompts"] == 0  # already ingested


def test_publish_does_not_ship_the_shim():
    from pompy import publish

    assert "local-shim.js" not in {p.name for p in publish.TEMPLATE_DIR.iterdir()}
    assert serve.SHIM.exists()


def test_a_busy_port_is_skipped_not_shared(server, monkeypatch):
    srv, _ = server
    busy = srv.server_address[1]
    monkeypatch.setattr(serve, "DEFAULT_PORT", busy)  # another app already holds the default
    other = serve.open_server(None)
    try:
        assert other.server_address[1] != busy
    finally:
        other.server_close()
    with pytest.raises(SystemExit):
        serve.open_server(busy)


def test_a_handed_over_draft_is_read_once(server):
    srv, tmp = server
    assert json.loads(call(srv, "GET", "/api/draft")[1])["text"] is None
    serve.save_draft("fix the nav bar")
    assert json.loads(call(srv, "GET", "/api/draft")[1])["text"] == "fix the nav bar"
    assert not (tmp / "data" / "draft.json").exists()  # gone once picked up
    assert json.loads(call(srv, "GET", "/api/draft")[1])["text"] is None


def test_ping_says_it_is_pompy(server):
    srv, _ = server
    assert json.loads(call(srv, "GET", "/api/ping")[1]) == {"app": "pompy"}


def test_builds_keep_the_mods_snapshot_fresh(tmp_path, monkeypatch):
    source = tmp_path / "projects"
    shutil.copytree(FIXTURES / "projects", source)
    monkeypatch.setenv("POMPY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("POMPY_OUT", str(tmp_path / "out"))
    ingest(source, tmp_path / "data")
    snap = serve.snapshot_path()
    bundle = serve.Bundle(ZoneInfo("UTC"), snap)
    body = bundle.body()
    assert snap.read_bytes() == body and json.loads(body)["meta"]["prompts"] == 10


def test_feedback_and_draft_commands(tmp_path, monkeypatch, capsys):
    import io
    import sys

    from pompy import cli

    monkeypatch.setenv("POMPY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(sys, "argv", ["pompy", "feedback", "--add", "too", "noisy", "--where", "x"])
    cli.main()
    assert [(n["text"], n["where"]) for n in serve.read_feedback()] == [("too noisy", "x")]
    monkeypatch.setattr(sys, "argv", ["pompy", "feedback", "--add", "-"])
    monkeypatch.setattr(sys, "stdin", io.StringIO("--starts with dashes"))
    cli.main()
    assert serve.read_feedback()[-1]["text"] == "--starts with dashes"
    monkeypatch.setattr(sys, "argv", ["pompy", "draft"])
    monkeypatch.setattr(sys, "stdin", io.StringIO("tidy the README\n"))
    cli.main()
    assert serve.take_draft() == "tidy the README"
