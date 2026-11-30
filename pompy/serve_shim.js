// Pompy local shim: loaded only by `pompy serve`, never published to the artifact.
// The artifact's runtime gives the page `window.claude.use("db" | "user" | "sample")`.
// Here the same calls go to the local server, which keeps everything on this Mac.
(function () {
  "use strict";
  const api = async (method, path, body) => {
    const res = await fetch(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(out.error || res.status);
      err.code = out.error || String(res.status);
      throw err;
    }
    return out;
  };

  // A document reference shaped like the artifact db's: get() -> { exists, data() }, set(obj).
  const doc = (key) => {
    const path = "/api/store/" + encodeURIComponent(key).replace(/%7E/g, "~");
    return {
      get: async () => {
        const { value } = await api("GET", path);
        return { exists: value != null, data: () => value };
      },
      set: (value) => api("PUT", path, value).then(() => undefined),
      delete: () => api("DELETE", path).then(() => undefined),
    };
  };
  const caps = {
    // One person on one Mac, so the "user" is always the same local id.
    user: { id: async () => "local" },
    db: { collection: () => ({ doc }) },
    sample: async (prompt, opts) => {
      const res = await api("POST", "/api/sample", { prompt });
      if (opts && opts.onText) opts.onText({ text: res.text });
      return res;
    },
  };
  window.claude = {
    local: true,
    use: async (name) => {
      if (name === "sample") {
        // Ask once whether this Mac can reach Claude; if not, the page shows its usual note.
        const probe = await fetch("/api/sample", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"prompt":""}' }).catch(() => null);
        if (!probe || probe.status === 501) return null;
      }
      if (!(name in caps)) throw new Error("not available locally: " + name);
      return caps[name];
    },
  };

  // A small bar for running Pompy locally: pull new chats in, and leave feedback.
  function bar() {
    const css = document.createElement("style");
    css.textContent = `
      #pompy-local { position: fixed; left: 16px; bottom: 16px; z-index: 9999; display: flex; gap: 8px; align-items: center;
        font: 13px/1.3 var(--font-body, system-ui), sans-serif; color: var(--ink, #111); }
      #pompy-local button { border: 1px solid var(--line, #ccc); background: var(--surface-raised, #fff); color: inherit;
        border-radius: 999px; padding: 6px 12px; cursor: pointer; font: inherit; box-shadow: var(--shadow-lift, 0 2px 8px #0002); }
      #pompy-local button:focus-visible { outline: 2px solid var(--primary, #2747ff); outline-offset: 2px; }
      #pompy-local .msg { background: var(--surface-raised, #fff); padding: 4px 10px; border-radius: 999px; }
      #pompy-local .msg:empty { display: none; }
      #pompy-fb { position: fixed; left: 16px; bottom: 60px; z-index: 9999; width: min(380px, calc(100vw - 32px));
        background: var(--surface-raised, #fff); color: var(--ink, #111); border: 1px solid var(--line, #ccc);
        border-radius: 14px; padding: 12px; box-shadow: var(--shadow-lift, 0 6px 24px #0003); font: 14px/1.4 var(--font-body, system-ui), sans-serif; }
      #pompy-fb[hidden] { display: none; }
      #pompy-fb textarea { width: 100%; box-sizing: border-box; min-height: 110px; font: inherit; padding: 8px;
        border-radius: 8px; border: 1px solid var(--line, #ccc); background: var(--surface, #fff); color: inherit; }
      #pompy-fb .row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 8px; }
      #pompy-fb button { border: 1px solid var(--line, #ccc); background: var(--surface, #fff); color: inherit; border-radius: 999px; padding: 6px 12px; cursor: pointer; font: inherit; }
      #pompy-fb button.go { background: var(--primary, #2747ff); color: var(--on-primary, #fff); border-color: transparent; }`;
    document.head.appendChild(css);

    const wrap = document.createElement("div");
    wrap.id = "pompy-local";
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", "Pompy on this Mac");
    const refresh = Object.assign(document.createElement("button"), { type: "button", textContent: "↻ Refresh data", title: "Read new chats from ~/.claude and reload" });
    const fbBtn = Object.assign(document.createElement("button"), { type: "button", textContent: "✎ Feedback" });
    fbBtn.setAttribute("aria-expanded", "false");
    const msg = Object.assign(document.createElement("span"), { className: "msg" });
    msg.setAttribute("role", "status");
    wrap.append(refresh, fbBtn, msg);

    const box = document.createElement("div");
    box.id = "pompy-fb";
    box.hidden = true;
    box.innerHTML = '<label for="pompy-fb-text"><strong>Feedback on Pompy</strong><br><span style="opacity:.75">Saved on this Mac. Ask Claude to read it with <code>pompy feedback</code>.</span></label>' +
      '<textarea id="pompy-fb-text" placeholder="What should change? What felt off?"></textarea>' +
      '<div class="row"><button type="button" class="cancel">Cancel</button><button type="button" class="go">Save feedback</button></div>';
    const text = box.querySelector("textarea");
    const toggle = (open) => { box.hidden = !open; fbBtn.setAttribute("aria-expanded", String(open)); if (open) text.focus(); };
    fbBtn.addEventListener("click", () => toggle(box.hidden));
    box.querySelector(".cancel").addEventListener("click", () => toggle(false));
    box.addEventListener("keydown", (e) => { if (e.key === "Escape") toggle(false); });
    box.querySelector(".go").addEventListener("click", async () => {
      const t = text.value.trim();
      if (!t) return text.focus();
      try {
        await api("POST", "/api/feedback", { text: t, where: location.hash.slice(1) || "home" });
        text.value = "";
        toggle(false);
        msg.textContent = "Feedback saved. Thanks.";
      } catch (e) {
        msg.textContent = "Couldn't save feedback (" + e.code + ").";
      }
      setTimeout(() => (msg.textContent = ""), 4000);
    });
    refresh.addEventListener("click", async () => {
      refresh.disabled = true;
      msg.textContent = "Reading new chats…";
      try {
        const r = await api("POST", "/api/refresh");
        msg.textContent = r.new_prompts ? `${r.new_prompts} new prompts. Reloading…` : "Already up to date.";
        if (r.new_prompts) setTimeout(() => location.reload(), 600);
        else setTimeout(() => (msg.textContent = ""), 3000);
      } catch (e) {
        msg.textContent = "Refresh failed (" + e.code + ").";
      }
      refresh.disabled = false;
    });
    document.body.append(box, wrap);
  }
  // A prompt handed over from the Claude Code mod ("Plan this in Pompy"): open it in Better prompt.
  async function pickUpDraft() {
    const { text } = await api("GET", "/api/draft").catch(() => ({}));
    if (!text) return;
    const P = window.Pompy;
    if (P && P.useDraft) return P.useDraft(text); // the page is built: fill the box now
    if (P) P.prefill = text; // not yet: the Better prompt box reads this when it is built
    if (location.hash !== "#write") location.hash = "write";
  }
  const boot = () => { bar(); pickUpDraft(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
