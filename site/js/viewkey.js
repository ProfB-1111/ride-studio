/**
 * viewkey.js — for a private tracker (password set on the admin page).
 *
 * Adds the viewer password to every request to this tracker's Worker, and
 * window.trackerUnlock(config) asks for it once on this device when the
 * tracker is private. The password is remembered in this browser; "Forget"
 * is on the prompt's page (?forget in the address clears it too).
 */
(function () {
  const KEY = "tracker.viewKey";
  const base = () => String(window.TRACKER_SETTINGS?.workerUrl || "").replace(/\/+$/, "");
  const read = (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };
  const getKey = () => read(KEY) || read("admin.pw"); // signed in on the admin page counts
  const setKey = (v) => { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) { /* private window */ } };
  if (/[?&]forget\b/.test(location.search)) setKey("");

  const orig = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input && input.url;
    const b = base(), k = getKey();
    if (k && b && typeof url === "string" && url.startsWith(b)) {
      const headers = new Headers((init && init.headers) || (typeof input !== "string" ? input.headers : undefined));
      if (!headers.has("X-View-Key") && !headers.has("Authorization")) headers.set("X-View-Key", k);
      init = { ...(init || {}), headers };
    }
    return orig(input, init);
  };

  async function allowed() {
    try {
      const r = await orig(`${base()}/rides`, { headers: { "X-View-Key": getKey() }, cache: "no-store" });
      return r.status !== 401;
    } catch (e) {
      return true; // offline: let saved data through
    }
  }

  // Resolves once this device may see the rides.
  window.trackerUnlock = async function (cfg) {
    if (!cfg || !cfg.private) return;
    if (getKey() && (await allowed())) return;
    await new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "lock-screen";
      box.innerHTML = '<form class="lock-card"><div class="lock-icon" aria-hidden="true">🔒</div><h1>This ride is private</h1>' +
        '<p>Enter the password you were given to follow along.</p>' +
        '<input type="password" autocomplete="current-password" aria-label="Password" required />' +
        '<p class="lock-msg" role="alert"></p><button type="submit">Open the map</button></form>';
      const css = document.createElement("style");
      css.textContent = ".lock-screen{position:fixed;inset:0;z-index:100000;display:grid;place-items:center;padding:20px;background:#14181a;color:#e7e9e5;font:16px/1.45 system-ui,sans-serif}" +
        ".lock-card{width:min(360px,100%);text-align:center}.lock-icon{font-size:2.4rem}.lock-card h1{font-size:1.35rem;margin:6px 0}.lock-card p{color:#aab3b6;margin:6px 0 14px}" +
        ".lock-card input{width:100%;box-sizing:border-box;font:16px system-ui;padding:12px;border-radius:10px;border:1px solid #3a4448;background:#1d2326;color:#e7e9e5}" +
        ".lock-card button{margin-top:6px;width:100%;font:600 16px system-ui;padding:12px;border-radius:10px;border:0;background:#1e4fb4;color:#fff;cursor:pointer}.lock-msg{color:#ffb4ab!important;min-height:1.2em;margin:8px 0!important}";
      document.head.appendChild(css);
      document.body.appendChild(box);
      const inp = box.querySelector("input");
      inp.focus();
      box.querySelector("form").addEventListener("submit", async (e) => {
        e.preventDefault();
        setKey(inp.value);
        if (await allowed()) { box.remove(); resolve(); }
        else { setKey(""); box.querySelector(".lock-msg").textContent = "That password didn't work. Check with the rider."; inp.select(); }
      });
    });
  };
})();
