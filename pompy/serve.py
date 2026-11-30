"""`pompy serve`: the Pompy Dashboard as a local web app on this Mac (http://localhost:8765).

`pompy publish` takes a snapshot of long-term memory and leaves it in a folder for the artifact.
`serve` reads the same memory on demand instead: every page load builds the data bundle from the
SQLite store as it is now, and the "Refresh" button pulls new lines in from ~/.claude first.

The page is the very same one the artifact shows. On the artifact, Claude's runtime gives it
`window.claude` (a private database, who you are, and "ask Claude"). Here a small shim gives it
the same three things, backed by this Mac instead:

- db + user -> `data/local_store.json`: your saved plans, picture, rewrites and score
  corrections. This is a new *write path* into memory: what you tell Pompy is kept and can be
  read back (`pompy feedback`), so it can shape what Pompy learns next.
- sample -> the Anthropic API, only if ANTHROPIC_API_KEY and the `agent` extra are set up.
  Without them the page says asking Claude isn't available, as before.

Nothing listens beyond this Mac: the server binds 127.0.0.1, only answers requests whose Host is
localhost (so a web page can't reach it through DNS tricks), only accepts writes from its own
page, and only serves a fixed list of files.
"""

from __future__ import annotations

import json
import os
import re
import socket
import sqlite3
import threading
import webbrowser
from datetime import UTC, datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from pompy import config, publish

DEFAULT_PORT = 8765
KEEP_FRESH_S = 90  # how often a running app reads new chats from ~/.claude
SHIM = Path(__file__).parent / "serve_shim.js"
MAX_BODY = 8 * 1024 * 1024  # an uploaded profile picture is the biggest thing the page saves
_KEY_RE = re.compile(r"^[A-Za-z0-9~._-]{1,160}$")
_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8"}


def store_path() -> Path:
    return config.data_dir() / "local_store.json"


def feedback_path() -> Path:
    return config.data_dir() / "feedback.jsonl"


def draft_path() -> Path:
    return config.data_dir() / "draft.json"


def info_path() -> Path:
    """Where a running `pompy serve` says where it is, so the Claude Code mod can find it."""
    return config.out_dir() / "serve.json"


def snapshot_path() -> Path:
    """The data file the Claude Code mod reads; kept fresh while `pompy serve` runs."""
    return config.out_dir() / "dashboard" / "data.json"


def _write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)  # a reader never sees half a file


# ── The local store: one JSON file, written atomically ──────────────────────


class LocalStore:
    """What the page saves (plans, picture, rewrites, corrections), keyed like the artifact db."""

    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()

    def _read(self) -> dict:
        try:
            return json.loads(self.path.read_text())
        except (FileNotFoundError, json.JSONDecodeError):
            return {}

    def get(self, key: str):
        with self._lock:
            return self._read().get(key)

    def set(self, key: str, value) -> None:
        with self._lock:
            data = self._read()
            if value is None:
                data.pop(key, None)
            else:
                data[key] = value
            _write_atomic(self.path, json.dumps(data, ensure_ascii=False, indent=1).encode())

    def all(self) -> dict:
        with self._lock:
            return self._read()


def add_feedback(text: str, where: str = "") -> dict:
    """A note for whoever works on Pompy next (you, or Claude in a chat)."""
    entry = {"at": datetime.now(UTC).isoformat(timespec="seconds"), "where": where, "text": text}
    path = feedback_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entry


# ── A prompt handed over from the Claude Code mod ───────────────────────────
# Working memory passed between two places: the mod saves the prompt you just wrote, the page
# picks it up once (and the file is gone), so it opens ready to improve.


def save_draft(text: str) -> None:
    body = {"text": text, "at": datetime.now(UTC).isoformat(timespec="seconds")}
    _write_atomic(draft_path(), json.dumps(body, ensure_ascii=False).encode())


def take_draft() -> str | None:
    path = draft_path()
    try:
        text = json.loads(path.read_text()).get("text")
    except (FileNotFoundError, json.JSONDecodeError):
        return None
    path.unlink(missing_ok=True)
    return text or None


def read_feedback() -> list[dict]:
    try:
        lines = feedback_path().read_text().splitlines()
    except FileNotFoundError:
        return []
    return [json.loads(line) for line in lines if line.strip()]


# ── The data bundle, rebuilt when the memory store changes ──────────────────


class Bundle:
    """Builds data.json from the store on demand; reuses it until the database changes."""

    def __init__(self, tz=None, snapshot: Path | None = None):
        self.tz = tz
        self.snapshot = snapshot  # also write each build here, for the Claude Code mod
        self._lock = threading.Lock()
        self._key = None
        self._body = b""

    def _db(self) -> Path:
        return config.data_dir() / "pompy.db"

    def _stamp(self):
        db = self._db()
        return tuple(
            (p.stat().st_mtime_ns, p.stat().st_size) if p.exists() else None
            for p in (db, db.with_name(db.name + "-wal"))
        )

    def body(self) -> bytes:
        if not self._db().exists():
            raise FileNotFoundError("No memory store yet: run `pompy ingest` first.")
        with self._lock:
            key = self._stamp()
            if key != self._key:
                conn = sqlite3.connect(self._db())  # short-lived: the notch writes here too
                try:
                    bundle = publish.build_bundle(conn, self.tz)
                finally:
                    conn.close()
                self._body = json.dumps(bundle, ensure_ascii=False, separators=(",", ":")).encode()
                self._key = key
                if self.snapshot:
                    _write_atomic(self.snapshot, self._body)
            return self._body


def refresh() -> dict:
    """Read new transcript lines from ~/.claude into the store (`pompy refresh`, warm path)."""
    from pompy.ingest import ingest

    report = ingest(config.source_dir(), config.data_dir())
    return {"new_prompts": report.new["prompt"], "exchanges": report.excerpts}


def sample(prompt: str) -> dict:
    """Ask Claude, if this Mac is set up for it. Raises LookupError when it isn't.

    An empty prompt only asks whether Claude is reachable, without calling the API."""
    from pompy import think

    think.load_env()
    if not os.environ.get("ANTHROPIC_API_KEY"):
        raise LookupError("no_key")
    try:
        import anthropic
    except ImportError:
        raise LookupError("no_sdk") from None
    if not prompt.strip():
        return {"text": "", "ready": True}
    from pompy.facts import DEFAULT_MODEL

    msg = anthropic.Anthropic().messages.create(
        model=DEFAULT_MODEL, max_tokens=1200, messages=[{"role": "user", "content": prompt}]
    )
    text = "".join(b.text for b in msg.content if getattr(b, "type", "") == "text")
    return {"text": text, "truncated": msg.stop_reason == "max_tokens"}


# ── HTTP ────────────────────────────────────────────────────────────────────


def _page_files() -> dict[str, Path]:
    """The fixed list of files the server will hand out: the dashboard's own page and scripts."""
    files = {
        p.name: p for p in publish.TEMPLATE_DIR.iterdir() if p.suffix in _TYPES and p.is_file()
    }
    files["local-shim.js"] = SHIM
    return files


def _index_html(path: Path) -> bytes:
    """The artifact page, with the local shim loaded before anything asks for `window.claude`."""
    html = path.read_text()
    tag = '<script src="local-shim.js"></script>\n'
    i = html.find("<script")
    html = html[:i] + tag + html[i:] if i >= 0 else html + tag
    return html.encode()


class Handler(BaseHTTPRequestHandler):
    server_version = "Pompy"
    store: LocalStore
    bundle: Bundle
    quiet = True

    def log_message(self, fmt, *args):
        if not self.quiet:
            super().log_message(fmt, *args)

    # Guards: only this Mac, only this page.
    def _allowed_hosts(self) -> set[str]:
        port = self.server.server_address[1]
        return {f"{h}:{port}" for h in ("localhost", "127.0.0.1")}

    def _host_ok(self) -> bool:
        return self.headers.get("Host", "") in self._allowed_hosts()

    def _origin_ok(self) -> bool:
        origin = self.headers.get("Origin")
        return origin is not None and origin.removeprefix("http://") in self._allowed_hosts()

    def _send(self, status: int, body: bytes, ctype: str = "application/json") -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, obj) -> None:
        self._send(status, json.dumps(obj, ensure_ascii=False).encode())

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ValueError("too big")
        return json.loads(self.rfile.read(n) or b"null")

    def do_GET(self):  # noqa: N802 (http.server's naming)
        if not self._host_ok():
            return self._json(HTTPStatus.FORBIDDEN, {"error": "host"})
        path = self.path.split("?", 1)[0]
        if path.startswith("/api/store/"):
            key = path.removeprefix("/api/store/")
            if not _KEY_RE.match(key):
                return self._json(HTTPStatus.BAD_REQUEST, {"error": "key"})
            return self._json(HTTPStatus.OK, {"value": self.store.get(key)})
        if path == "/api/ping":
            return self._json(HTTPStatus.OK, {"app": "pompy"})
        if path == "/api/draft":  # read once: the handed-over prompt is gone after this
            return self._json(HTTPStatus.OK, {"text": take_draft()})
        if path == "/data.json":
            try:
                return self._send(HTTPStatus.OK, self.bundle.body())
            except FileNotFoundError as e:
                return self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": str(e)})
        name = "index.html" if path == "/" else path.lstrip("/")
        files = _page_files()
        if name not in files:  # a fixed list: no path from the URL ever reaches the disk
            return self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})
        f = files[name]
        body = _index_html(f) if name == "index.html" else f.read_bytes()
        self._send(HTTPStatus.OK, body, _TYPES[f.suffix])

    def _write(self, method: str):
        if not self._host_ok() or not self._origin_ok():
            return self._json(HTTPStatus.FORBIDDEN, {"error": "origin"})
        path = self.path.split("?", 1)[0]
        try:
            body = self._body()
        except ValueError:
            return self._json(HTTPStatus.BAD_REQUEST, {"error": "body"})
        if path.startswith("/api/store/") and method in ("PUT", "DELETE"):
            key = path.removeprefix("/api/store/")
            if not _KEY_RE.match(key):
                return self._json(HTTPStatus.BAD_REQUEST, {"error": "key"})
            self.store.set(key, None if method == "DELETE" else body)
            return self._json(HTTPStatus.OK, {"ok": True})
        if method != "POST":
            return self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})
        if path == "/api/feedback":
            text = str((body or {}).get("text", "")).strip()
            if not text:
                return self._json(HTTPStatus.BAD_REQUEST, {"error": "empty"})
            where = str((body or {}).get("where", ""))[:200]
            return self._json(HTTPStatus.OK, add_feedback(text[:5000], where))
        if path == "/api/refresh":
            return self._json(HTTPStatus.OK, refresh())
        if path == "/api/sample":
            try:
                return self._json(HTTPStatus.OK, sample(str((body or {}).get("prompt", ""))))
            except LookupError as e:
                return self._json(HTTPStatus.NOT_IMPLEMENTED, {"error": str(e)})
            except Exception as e:  # the API said no: tell the page, keep serving
                return self._json(HTTPStatus.BAD_GATEWAY, {"error": type(e).__name__})
        return self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})

    def do_POST(self):  # noqa: N802
        self._write("POST")

    def do_PUT(self):  # noqa: N802
        self._write("PUT")

    def do_DELETE(self):  # noqa: N802
        self._write("DELETE")


class _Server(ThreadingHTTPServer):
    # Never share a port with another app's server: binding fails instead of quietly coexisting.
    allow_reuse_address = False


def in_use(port: int) -> bool:
    """Is something already answering on this port (IPv4 or IPv6 localhost)?"""
    for host in ("127.0.0.1", "::1"):
        try:
            with socket.create_connection((host, port), timeout=0.2):
                return True
        except OSError:
            continue
    return False


def make_server(
    port: int = DEFAULT_PORT, tz=None, quiet: bool = True, snapshot: Path | None = None
) -> ThreadingHTTPServer:
    """A server bound to this Mac only. Port 0 picks a free one (the tests use that)."""
    handler = type(
        "PompyHandler",
        (Handler,),
        {"store": LocalStore(store_path()), "bundle": Bundle(tz, snapshot), "quiet": quiet},
    )
    return _Server(("127.0.0.1", port), handler)


def open_server(port: int | None, tz=None, snapshot: Path | None = None) -> ThreadingHTTPServer:
    """The port asked for, or (none asked) the first free one from 8765 up.

    Other local apps like 8765 too, so a busy port is skipped rather than shared."""
    if port is not None:
        if port and in_use(port):
            raise SystemExit(
                f"Port {port} is taken by another app. Try `pompy serve` without --port."
            )
        return make_server(port, tz, snapshot=snapshot)
    for p in range(DEFAULT_PORT, DEFAULT_PORT + 20):
        if in_use(p):
            continue
        try:
            return make_server(p, tz, snapshot=snapshot)
        except OSError:
            continue
    return make_server(0, tz, snapshot=snapshot)


def run(port: int | None = None, tz=None, open_browser: bool = True, update: bool = True):
    if update:
        r = refresh()
        print(f"Read ~/.claude: {r['new_prompts']} new prompts.")
    server = open_server(port, tz, snapshot=snapshot_path())
    url = f"http://127.0.0.1:{server.server_address[1]}/"
    info = {"url": url, "port": server.server_address[1], "pid": os.getpid()}
    _write_atomic(info_path(), json.dumps(info).encode())
    stop = threading.Event()
    threading.Thread(target=keep_fresh, args=(server, stop), daemon=True).start()
    if port is None and server.server_address[1] != DEFAULT_PORT:
        print(f"Port {DEFAULT_PORT} is taken by another app, so Pompy uses this one instead.")
    print(f"Pompy is running at {url}  (only this Mac can reach it; Ctrl+C to stop)")
    print(f"  Your saves and feedback go to {config.data_dir()} (private, git-ignored).")
    if open_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nPompy stopped.")
    finally:
        stop.set()
        server.server_close()
        try:  # only our own note: another `pompy serve` may have started since
            if json.loads(info_path().read_text()).get("pid") == os.getpid():
                info_path().unlink()
        except (FileNotFoundError, json.JSONDecodeError):
            pass


def keep_fresh(server, stop: threading.Event, every: float = KEEP_FRESH_S) -> None:
    """While the app runs, read new chats and rebuild the data, so the mod sees them too."""
    bundle = server.RequestHandlerClass.bundle
    while True:
        try:
            bundle.body()  # writes the mod's snapshot when the store changed
        except Exception:
            pass  # no store yet, or it is busy: try again next round
        if stop.wait(every):
            return
        try:
            refresh()
        except Exception:
            pass
