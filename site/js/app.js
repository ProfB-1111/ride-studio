/* Ride Studio as an app on the home screen.
 *
 * Two installable apps share this site:
 *   - Ride Studio (app.webmanifest, from the Studio page): the rider's app,
 *     with a tab bar: Studio, Map, Album, Plan, Workshop, Go; Base Camp opens from the gear on Studio.
 *   - RideTracker (map.webmanifest, from the live map): for followers, with
 *     three tabs: Map, Photo album and Rides.
 * The tab bars only appear inside the installed apps; in a browser the
 * pages look as they always have. Each app's start address says which one
 * it is (?app=rider / ?app=map), remembered for that app window.
 *
 * Also: registers sw-app.js (a no-signal page that points to the planner),
 * and RSApp.install(kind) for "Install" buttons (Android/desktop prompt, or
 * the steps for iPhone and iPad).
 */
(function () {
  "use strict";
  const script = document.currentScript;
  const base = new URL("../", script ? script.src : location.href).href; // the site folder
  const rel = location.href.split("#")[0].slice(base.length);
  // Shown inside another rider's Ride Studio (Friends' maps) this page is a frame, not an app: no tabs.
  const framed = window.top !== window;
  const standalone = !framed && (window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true);

  const ss = { get: (k) => { try { return sessionStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { sessionStorage.setItem(k, v); } catch (e) { /* private mode */ } } };
  const q = new URLSearchParams(location.search).get("app");
  if (q === "rider" || q === "map" || q === "plan") ss.set("rs.app", q);
  // Opening the Studio home in a browser (not the installed app) shows the
  // rider's tab bar for the rest of that browser tab, so the home works as
  // a hub there too. Followers never open it, so their map stays as it is.
  if (!standalone && /^studio\.html/.test(rel)) { ss.set("rs.app", "rider"); ss.set("rs.tabs", "1"); }
  let kind = ss.get("rs.app");
  if (!kind && standalone) {
    // Opened from a home screen without our start address (older iPhones
    // keep the page that was showing): the map page means a follower.
    kind = /^(index\.html)?(\?|$)|^(album|rides)\.html/.test(rel) ? "map" : /^plan\//.test(rel) ? "plan" : "rider";
    ss.set("rs.app", kind);
  }

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register(base + "sw-app.js", { scope: base }).catch(() => {});
  }

  // ---------- install ----------
  let prompt = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    prompt = e;
    document.querySelectorAll("[data-rs-install]").forEach((b) => (b.hidden = false));
  });
  window.addEventListener("appinstalled", () => {
    prompt = null;
    document.querySelectorAll("[data-rs-install]").forEach((b) => (b.hidden = true));
  });
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  function steps(which) {
    const name = which === "map" ? "RideTracker" : which === "plan" ? "Ride planner" : "Ride Studio";
    if (ios) return [`Tap <b>Share</b> <span aria-hidden="true">(the square with an arrow)</span>. In Safari it's in the toolbar; in Chrome it's next to the address.`, "Scroll down and tap <b>Add to Home Screen</b>.", `Keep the name <b>${name}</b> and tap <b>Add</b>.`];
    return ["Open your browser's menu (⋮ or ⋯).", "Tap <b>Install app</b> or <b>Add to Home screen</b>.", `Confirm. <b>${name}</b> appears with your other apps.`];
  }

  function showSteps(which) {
    let d = document.getElementById("rs-install");
    if (!d) {
      d = document.createElement("dialog");
      d.id = "rs-install";
      d.className = "rs-install";
      document.body.appendChild(d);
      d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
    }
    if (which === "plan" && standalone) return showPlanFromApp(d);
    const head = which === "map" ? "Keep this map on your home screen" : which === "plan" ? "The planner as its own app" : "Ride Studio on your home screen";
    const lead = which === "map"
      ? "One app with three tabs: the live map (where the ride is now), the photo album and all the rides."
      : which === "plan"
      ? "Opens straight to the planner, one tap from your home screen, and works with no signal. Save maps inside the planner app once it's installed" + (ios ? " (on iPhone, maps saved in Safari stay in Safari)." : ".")
      : "One app with tabs for Studio, Map, Album, Plan, Workshop and Go (Base Camp is the gear on Studio). Sign in to Base Camp and download planner maps once inside the app" + (ios ? " (on iPhone, the app keeps its own sign-ins, separate from Safari)." : ".");
    d.innerHTML = `<h2>${head}</h2><p>${lead}</p><ol>${steps(which).map((s) => `<li>${s}</li>`).join("")}</ol><p><button type="button" data-close>OK</button></p>`;
    d.showModal ? d.showModal() : d.setAttribute("open", "");
  }

  // Inside the installed Ride Studio app there's no browser menu to install
  // from, so: the planner's address to open in the browser, then add it there.
  function showPlanFromApp(d) {
    const url = base + "plan/?app=plan";
    const browser = ios ? "Safari" : "Chrome (or your usual browser)";
    d.innerHTML = `<h2>The planner as its own app</h2><p>Opens straight to the planner, one tap from your home screen, and works with no signal. Apps can't add apps, so this takes a quick trip to ${browser}:</p>
      <ol><li><button type="button" data-copy-plan>Copy the planner's link</button> <span data-copy-msg></span></li><li>Open ${browser}, paste it in the address bar and go.</li>${steps("plan").map((s) => `<li>${s}</li>`).join("")}</ol>
      <p style="overflow-wrap:anywhere;font-size:.85em;opacity:.8">${url}</p><p><button type="button" data-close>OK</button></p>`;
    d.querySelector("[data-copy-plan]").addEventListener("click", async () => {
      const m = d.querySelector("[data-copy-msg]");
      try { await navigator.clipboard.writeText(url); m.textContent = "✓ Copied"; } catch (e) { m.textContent = "Copy the link below instead"; }
    });
    d.showModal ? d.showModal() : d.setAttribute("open", "");
  }

  async function install(which) {
    if (which === "plan" && standalone) return showSteps("plan");
    // From any other page in a browser: the planner page itself offers its
    // own app (this page's install button would install Ride Studio).
    if (which === "plan" && !/^plan\//.test(rel)) { location.href = `${base}plan/#get-app`; return; }
    if (prompt) {
      const p = prompt;
      prompt = null;
      await p.prompt();
      await p.userChoice.catch(() => null);
      return;
    }
    showSteps(which);
  }

  // ---------- tab bar (inside the installed rider app only) ----------
  const ICONS = {
    studio: '<path d="M4 11.5 12 5l8 6.5V20a1 1 0 0 1-1 1h-4.5v-5.5h-5V21H5a1 1 0 0 1-1-1z"/>',
    map: '<path d="M12 21s-6.5-6.1-6.5-11a6.5 6.5 0 0 1 13 0c0 4.9-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    plan: '<path d="M3 19 8.5 9l4 6 3-4L21 19z"/><path d="M3 21h18"/>',
    go: '<path d="M4.5 11.2 19.5 4.5l-6.7 15-1.9-6.4z"/>',
    workshop: '<path d="M5 18.5c3-1 3.5-5 7-6.5s4.5-4 7-6"/><circle cx="5" cy="18.5" r="1.8"/><circle cx="19" cy="6" r="1.8"/>',
    camp: '<path d="M12 4 3 20h18z"/><path d="M12 4v16M9 20l3-6 3 6"/>',
    rides: '<path d="M6 21V4M6 4.5h12l-3 4 3 4H6"/>',
    album: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17 5-4.5 3.5 3 3-2.5 4.5 4"/>',
  };
  // Base Camp isn't a tab: it opens from the gear on the Studio tab (and
  // counts as part of Studio here, with the setup guide).
  const TABS = [
    ["studio", "Studio", "studio.html", /^((studio|admin|setup)\.html|guide\/)/],
    ["map", "Map", "./", /^(index\.html)?(\?|$)|^rides\.html/],
    ["album", "Album", "album.html", /^album\.html/],
    ["plan", "Plan", "plan/", /^plan\//],
    ["workshop", "Workshop", "routes.html", /^routes\.html/],
    ["go", "Go", "go.html", /^go\.html/],
  ];

  // The followers' app (RideTracker): the live map, the photo album and the rides.
  const FOLLOW_TABS = [
    ["map", "Map", "./", /^(index\.html)?(\?|$)/],
    ["album", "Photo album", "album.html", /^album\.html/],
    ["rides", "Rides", "rides.html", /^rides\.html/],
  ];

  function tabBar(tabs, label) {
    const nav = document.createElement("nav");
    nav.className = "rs-tabs";
    nav.setAttribute("aria-label", label);
    nav.innerHTML = tabs.map(([k, label, href, re]) => {
      const on = re.test(rel);
      return `<a href="${base}${href}"${on ? ' aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg><span>${label}</span></a>`;
    }).join("");
    document.body.appendChild(nav);
    document.documentElement.classList.add("rs-tabbed");
    // Light the tapped tab at once: on a slow connection the next page can take
    // a while. Put back if this page is shown again (the phone's back button).
    const here = nav.querySelector("a[aria-current]");
    const light = (a, going) => nav.querySelectorAll("a").forEach((x) => {
      if (x === a) x.setAttribute("aria-current", "page"); else x.removeAttribute("aria-current");
      x.classList.toggle("going", going && x === a);
    });
    nav.addEventListener("click", (e) => {
      const a = e.target.closest("a");
      if (a && a !== here && !(e.ctrlKey || e.metaKey || e.shiftKey)) light(a, true);
    });
    window.addEventListener("pageshow", (e) => { if (e.persisted) light(here, false); });
    // On the map, the album tab opens the album of the ride being shown.
    const album = nav.querySelector('a[href$="album.html"]');
    if (album) album.addEventListener("click", (e) => {
      const link = document.getElementById("album-link");
      if (link && link.href && /album\.html/.test(link.href)) { e.preventDefault(); location.href = link.href; }
    });
  }

  const css = document.createElement("style");
  css.textContent = `
    html.rs-tabbed { --rs-tabs-h: calc(56px + env(safe-area-inset-bottom, 0px)); }
    html.rs-tabbed body { box-sizing: border-box; padding-bottom: var(--rs-tabs-h) !important; }
    html.rs-tabbed, html.rs-tabbed body { overscroll-behavior: none; }
    .rs-tabs { touch-action: none; transform: translateZ(0); -webkit-user-select: none; user-select: none; }
    .rs-tabs { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483000; display: flex; height: var(--rs-tabs-h); padding-bottom: env(safe-area-inset-bottom, 0px); box-sizing: border-box; background: #0e1714; border-top: 1px solid #22332c; font: 500 11px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; }
    html.rs-tabbed .savebar { bottom: var(--rs-tabs-h) !important; padding-bottom: 10px !important; }
    html.rs-tabbed .toast { bottom: calc(var(--rs-tabs-h) + 18px) !important; }
    html.rs-tabbed .savebar:not([hidden]) ~ .toast { bottom: calc(var(--rs-tabs-h) + 84px) !important; }
    .rs-tabs a { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; color: #a9b8b1; text-decoration: none; -webkit-tap-highlight-color: transparent; }
    .rs-tabs a[aria-current], .rs-tabs a:active { color: #ff6a2b; }
    .rs-tabs a.going svg { animation: rs-going 0.9s ease-in-out infinite alternate; }
    @keyframes rs-going { to { opacity: 0.35; } }
    @media (prefers-reduced-motion: reduce) { .rs-tabs a.going svg { animation: none; } }
    .rs-get-app-here { outline: 2px solid #ff6a2b; outline-offset: 2px; transition: outline-color 1s; }
    .rs-tabs svg { width: 24px; height: 24px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linejoin: round; stroke-linecap: round; }
    .rs-tabs span { font-size: 10.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
    dialog.rs-install { max-width: min(420px, calc(100vw - 32px)); border: 0; border-radius: 14px; padding: 20px 22px; background: #fff; color: #1c2226; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 12px 40px rgba(0,0,0,.35); }
    dialog.rs-install::backdrop { background: rgba(0,0,0,.45); }
    dialog.rs-install h2 { margin: 0 0 6px; font-size: 1.15rem; font-weight: 700; color: inherit; }
    dialog.rs-install p { color: inherit; }
    dialog.rs-install ol { padding-left: 1.3em; margin: 10px 0; }
    dialog.rs-install li { margin: 6px 0; }
    dialog.rs-install button { font: inherit; font-weight: 700; padding: 9px 18px; border-radius: 9px; border: 0; background: #ff6a2b; color: #111; }
    @media (prefers-color-scheme: dark) { dialog.rs-install { background: #1b2125; color: #e6e9e7; } }
  `;
  document.head.appendChild(css);

  function ready() {
    if (!framed && (standalone || ss.get("rs.tabs") === "1") && kind === "rider") tabBar(TABS, "Ride Studio");
    if (standalone && kind === "map") {
      tabBar(FOLLOW_TABS, "RideTracker");
      document.querySelectorAll(".rides-link").forEach((a) => a.removeAttribute("href")); // Rides has a tab: only the name
    }
    // The planner's own app has no tabs: a link across to Ride Studio instead.
    if (standalone && kind === "plan") document.querySelectorAll("[data-plan-app-only]").forEach((el) => (el.hidden = false));
    // "Install" buttons: hidden inside an installed app.
    document.querySelectorAll("[data-rs-install]").forEach((b) => {
      b.hidden = b.dataset.rsInstall === "plan" ? kind === "plan" : standalone;
      b.addEventListener("click", (e) => { e.preventDefault(); install(b.dataset.rsInstall || "rider"); });
    });
    // Arriving from "Install the Ride planner app" elsewhere: show its line.
    if (location.hash === "#get-app") {
      const line = document.querySelector('[data-rs-install="plan"]:not([hidden])');
      if (line) setTimeout(() => { line.scrollIntoView({ block: "center", behavior: "smooth" }); line.classList.add("rs-get-app-here"); }, 600);
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
  else ready();

  // ---------- Update waiting: a small badge on every page ----------
  // Only for the rider (signed in to Base Camp on this device), never in the
  // followers' app, and not on Base Camp itself (it shows the full card).
  // One colour per kind: Web Update (blue), Worker Update (amber), Web and
  // Worker Update (purple). Tapping it opens Base Camp at that card.
  const KIT_RELEASE = "https://raw.githubusercontent.com/ProfB-1111/ride-studio/release/site/version.json";
  const newer = (x, y) => {
    const a = String(x).split(".").map(Number), b = String(y).split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    return false;
  };
  const BADGES = {
    web: "Web Update available",
    worker: "Worker Update waiting",
    both: "Web and Worker Update available",
  };
  function updateBadge() {
    const ls = { get: (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } } };
    const api = ls.get("admin.api").replace(/\/$/, "");
    if (framed || kind === "map" || !api || !ls.get("admin.pw") || /^admin\.html/.test(rel)) return;
    // "Hide" on the right: the strip stays away for the chosen time, but
    // comes back at once for a different update.
    const HIDE_KEY = "rs.updateHide";
    const HIDES = [
      ["1 hour", () => Date.now() + 3600e3],
      ["1 day", () => Date.now() + 86400e3],
      ["3 days", () => Date.now() + 3 * 86400e3],
      ["1 week", () => Date.now() + 7 * 86400e3],
    ];
    const show = (which, worker, tag) => {
      if (!BADGES[which]) return;
      const id = `${which}:${tag}`, [hidId, until] = ls.get(HIDE_KEY).split("|");
      if (hidId === id && Date.now() < Number(until)) return;
      const bar = document.createElement("div");
      bar.className = `rs-update-badge ${which}`;
      bar.innerHTML = `<a class="rs-ub-open" href="${base}admin.html"><span aria-hidden="true">●</span> ${BADGES[which]} <b>Open ›</b></a>
        <button type="button" class="rs-ub-hide" aria-haspopup="true" aria-expanded="false">Hide ▾</button>
        <div class="rs-ub-menu" role="menu" hidden><p>Hide this for</p>${HIDES.map(([t], i) => `<button type="button" role="menuitem" data-i="${i}">${t}</button>`).join("")}</div>`;
      // The Worker Update alone opens straight at its steps.
      if (which === "worker") bar.querySelector(".rs-ub-open").addEventListener("click", () => ls.set("rs.wantWorker", String(worker)));
      const btn = bar.querySelector(".rs-ub-hide"), menu = bar.querySelector(".rs-ub-menu");
      const toggle = (open) => { menu.hidden = !open; btn.setAttribute("aria-expanded", String(open)); };
      btn.addEventListener("click", (e) => { e.stopPropagation(); toggle(menu.hidden); });
      document.addEventListener("click", (e) => { if (!bar.contains(e.target)) toggle(false); });
      menu.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-i]");
        if (!b) return;
        ls.set(HIDE_KEY, `${id}|${HIDES[Number(b.dataset.i)][1]()}`);
        bar.remove();
        document.documentElement.classList.remove("rs-update-waiting");
      });
      // On top of the tab bar, which grows to make room, so nothing is covered.
      (document.querySelector(".rs-tabs") || document.body).appendChild(bar);
      document.documentElement.classList.add("rs-update-waiting");
    };
    // Asked at most every 10 minutes per tab; the answer is kept meanwhile.
    const KEY = "rs.updateBadge", seen = (ss.get(KEY) || "").split("|");
    if (seen.length === 4 && Date.now() - Number(seen[0]) < 10 * 60000) return show(seen[1], seen[2], seen[3]);
    const get = (u) => fetch(u, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    Promise.all([get(`${base}version.json`), get(KIT_RELEASE), get(`${api}/config`)]).then(([mine, latest, cfg]) => {
      if (!mine || !cfg) return;
      const has = Number(cfg.workerVersion) || 0, w = Number(mine.worker) || 0;
      let which = "", tag = "";
      if (latest && newer(latest.version, mine.version)) { which = (Number(latest.worker) || 0) > has ? "both" : "web"; tag = latest.version; }
      else if (w > has) { which = "worker"; tag = `w${w}`; }
      ss.set(KEY, `${Date.now()}|${which}|${w}|${tag}`);
      show(which, w, tag);
    });
  }
  const badgeCss = document.createElement("style");
  badgeCss.textContent = `
    .rs-update-badge { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483001; height: 30px; display: flex; align-items: center; box-sizing: border-box; border-top: 1px solid; font: 600 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .rs-update-badge a.rs-ub-open { flex: 1 1 auto; min-width: 0; height: 100%; display: flex; flex-direction: row; align-items: center; justify-content: center; gap: 7px; padding: 0 0 0 10px; color: inherit; font: inherit; text-decoration: none; white-space: nowrap; overflow: hidden; -webkit-tap-highlight-color: transparent; }
    .rs-update-badge a.rs-ub-open span { font-size: 10px; max-width: none; overflow: visible; color: var(--rs-ub-dot); }
    .rs-update-badge a.rs-ub-open b { font-weight: 600; text-decoration: underline; text-underline-offset: 2px; }
    .rs-update-badge a.rs-ub-open:hover { filter: brightness(1.25); }
    .rs-update-badge .rs-ub-hide { flex: 0 0 auto; height: 100%; margin: 0; padding: 0 12px; border: 0; border-left: 1px solid var(--rs-ub-dot); border-radius: 0; background: transparent; color: inherit; font: 500 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif; opacity: .85; cursor: pointer; }
    .rs-update-badge .rs-ub-hide:hover, .rs-update-badge .rs-ub-hide[aria-expanded="true"] { opacity: 1; background: rgba(255,255,255,.08); }
    .rs-update-badge .rs-ub-menu { position: absolute; right: 6px; bottom: calc(100% + 6px); min-width: 170px; padding: 6px; border-radius: 10px; border: 1px solid var(--rs-ub-dot); background: #161c1f; box-shadow: 0 8px 24px rgba(0,0,0,.45); display: flex; flex-direction: column; gap: 2px; }
    .rs-update-badge .rs-ub-menu[hidden] { display: none; }
    .rs-update-badge .rs-ub-menu p { margin: 2px 8px 4px; color: #a9b8b1; font: 500 12px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .rs-update-badge .rs-ub-menu button { margin: 0; padding: 9px 10px; border: 0; border-radius: 7px; background: transparent; color: #e6e9e7; text-align: left; font: 500 14px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; cursor: pointer; }
    .rs-update-badge .rs-ub-menu button:hover { background: rgba(255,255,255,.08); }
    .rs-update-badge.web { --rs-ub-dot: #4a7be0; background: #14213d; color: #9dbcff; border-color: #4a7be0; }
    .rs-update-badge.worker { --rs-ub-dot: #e0a43a; background: #2a2110; color: #f3c56b; border-color: #e0a43a; }
    .rs-update-badge.both { --rs-ub-dot: #9a6ee6; background: #261a3a; color: #cdb2ff; border-color: #9a6ee6; }
    html.rs-update-waiting:not(.rs-tabbed) body { padding-bottom: 30px !important; }
    html.rs-tabbed.rs-update-waiting { --rs-tabs-h: calc(86px + env(safe-area-inset-bottom, 0px)); }
    html.rs-tabbed.rs-update-waiting .rs-tabs { padding-top: 30px; }
    .rs-tabs .rs-update-badge { position: absolute; top: 0; bottom: auto; border-top: 0; border-bottom: 1px solid; }
  `;
  document.head.appendChild(badgeCss);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", updateBadge);
  else updateBadge();

  window.RSApp = { standalone, kind, install, ios };
})();
