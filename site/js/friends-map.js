/**
 * friends-map.js — "Friends' rides" on the Map and Album tabs, for the
 * rider only.
 *
 * Other riders share their live map as a link. Add it here once (a name and
 * the link) and pick it from Friends' rides: their map or their photo album
 * opens inside this tab exactly as it does in a browser (their own pages,
 * from their own site, so their photos, map style and live updates all
 * work). Map | Album switches between the two; "Mine" goes back. While a
 * friend's ride is showing, the bar, frame and tab bar take a muted violet
 * tint so it's clear this isn't your own ride.
 *
 * The list is kept on this rider's Worker (GET/PUT /admin/friends, admin
 * sign-in from Base Camp), so phone and computer share it; a copy stays on
 * this device for when there's no signal. Followers never see any of this.
 */
(function () {
  "use strict";
  const ss = { get: (k) => { try { return sessionStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch (e) { /* fine */ } } };
  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* fine */ } } };
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const rider = ss.get("rs.app") === "rider" || (!standalone && !!ls.get("admin.pw") && ss.get("rs.tabs") === "1");
  if (!rider || window.top !== window) return;

  const api = (ls.get("admin.api") || "").replace(/\/$/, "");
  const pw = ls.get("admin.pw") || "";
  let friends = (() => { try { return JSON.parse(ls.get("friends.list") || "[]"); } catch (e) { return []; } })();
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const host = (u) => { try { return new URL(u).host; } catch (e) { return u; } };
  const PAGE = /album\.html$/.test(location.pathname) ? "album" : "map";
  const KEY = `fm.${PAGE}`; // what this tab shows: { url, kind }
  // Their album sits beside their map: …/site/ → …/site/album.html (same ride).
  const albumOf = (u) => { try { const m = new URL(u); const a = new URL("album.html", m); const ride = m.searchParams.get("ride"); if (ride) a.searchParams.set("ride", ride); return a.href; } catch (e) { return u; } };
  const state = () => { try { return JSON.parse(ss.get(KEY) || "null"); } catch (e) { return null; } };

  async function call(method, body) {
    const res = await fetch(`${api}/admin/friends`, { method, cache: "no-store", headers: { Authorization: `Bearer ${pw}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (res.status === 404) throw new Error("your Worker needs the latest update for this (paste the new worker.js in Cloudflare)");
    if (res.status === 401) throw new Error("sign in on Base Camp again");
    if (!res.ok) throw new Error(data.error || `error ${res.status}`);
    return data;
  }
  const keep = () => ls.set("friends.list", JSON.stringify(friends));

  // ---------- styles ----------
  const css = document.createElement("style");
  css.textContent = `
    .fm-open { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
    dialog.fm-sheet { width: min(440px, calc(100vw - 20px)); max-height: calc(100dvh - 40px); border: 0; border-radius: 16px; padding: 18px; background: #161d20; color: #eef0ea; font: 15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 12px 40px rgba(0,0,0,.45); }
    dialog.fm-sheet::backdrop { background: rgba(0,0,0,.55); }
    .fm-sheet h2 { margin: 0 0 4px; font-size: 1.15rem; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .fm-sheet .x { font: 600 18px/1 system-ui, sans-serif; background: none; border: 0; color: #9fb0a8; cursor: pointer; min-width: 40px; min-height: 40px; }
    .fm-sheet .sub { margin: 0 0 12px; color: #9fb0a8; font-size: .88rem; }
    .fm-list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
    .fm-row { display: flex; gap: 6px; }
    .fm-pick { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; text-align: left; font: 600 15px system-ui, sans-serif; color: #eef0ea; background: #1d262a; border: 1px solid #3a4448; border-radius: 10px; padding: 9px 12px; cursor: pointer; }
    .fm-pick small { font-weight: 400; color: #9fb0a8; font-size: .8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
    .fm-pick[aria-current="true"] { border-color: #ff6a2b; box-shadow: inset 3px 0 0 #ff6a2b; }
    .fm-del { flex: none; font: 600 13px system-ui, sans-serif; color: #ffb4a8; background: none; border: 1px solid #5a3a36; border-radius: 10px; padding: 0 12px; cursor: pointer; }
    .fm-add { display: grid; gap: 8px; border-top: 1px solid #2c3639; padding-top: 12px; }
    .fm-add label { display: grid; gap: 4px; font-size: .88rem; color: #cfd8d3; }
    .fm-add input { font: 16px system-ui, sans-serif; color: #eef0ea; background: #0f1517; border: 1px solid #3a4448; border-radius: 9px; padding: 9px 10px; min-width: 0; }
    .fm-btns { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .fm-btns button { font: 600 14px system-ui, sans-serif; min-height: 40px; border-radius: 9px; border: 1px solid #3a4448; background: #1d262a; color: #eef0ea; padding: 0 14px; cursor: pointer; }
    .fm-btns .go { background: #ff6a2b; border-color: #ff6a2b; color: #1a0f08; }
    .fm-msg { font-size: .85rem; color: #ffcf7a; min-height: 1.2em; margin: 0; }
    .fm-view { position: fixed; left: 0; right: 0; top: 0; bottom: var(--rs-tabs-h, 0px); z-index: 2147482000; display: flex; flex-direction: column; background: #2a2548; padding: 0 4px 4px; box-sizing: border-box; }
    .fm-view[hidden] { display: none; }
    .fm-bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: calc(env(safe-area-inset-top, 0px) + 6px) 6px 6px; background: #2a2548; color: #eef0ea; font: 14px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .fm-bar .who { flex: 1 1 100%; display: flex; align-items: baseline; gap: 8px; min-width: 0; }
    .fm-bar .tag { flex: none; font: 700 11px/1 system-ui, sans-serif; letter-spacing: .02em; color: #2a2548; background: #c9c1ff; border-radius: 999px; padding: 4px 8px; }
    .fm-seg { display: inline-flex; border: 1px solid #5a5190; border-radius: 999px; overflow: hidden; margin-right: auto; }
    .fm-bar .fm-seg button { border: 0; border-radius: 0; background: transparent; color: #cfc9f2; }
    .fm-bar .fm-seg button[aria-pressed="true"] { background: #c9c1ff; color: #2a2548; }
    html.fm-friend .rs-tabs { background: #2a2548 !important; border-top-color: #4b437e !important; }
    .fm-bar b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; }
    .fm-bar b small { font-weight: 400; color: #9fb0a8; margin-left: 6px; }
    .fm-bar button, .fm-bar a { flex: none; font: 600 13px system-ui, sans-serif; min-height: 36px; display: inline-flex; align-items: center; border-radius: 999px; border: 1px solid #5a5190; background: #383163; color: #eef0ea; padding: 0 12px; cursor: pointer; text-decoration: none; }
    .fm-bar .mine { background: #ff6a2b; border-color: #ff6a2b; color: #1a0f08; }
    .fm-view iframe { flex: 1; width: 100%; border: 0; border-radius: 6px; background: #0e1714; }
    .abar .fm-open { margin-left: auto; color: #cfd8d3; font-size: 14px; white-space: nowrap; }
    @media (max-width: 420px) { .fm-bar .ext { display: none; } }
  `;
  document.head.appendChild(css);

  // ---------- the button on the map page ----------
  function addButton() {
    const host = PAGE === "album" ? document.querySelector(".abar") : document.querySelector(".toplinks");
    if (!host || host.querySelector(".fm-open")) return;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fm-open";
    b.textContent = "Friends' rides";
    b.addEventListener("click", openSheet);
    PAGE === "album" ? host.append(b) : host.prepend(b);
  }

  // ---------- a friend's map, full screen above the tabs ----------
  // The phone's status bar follows along (theme colour).
  const meta = document.querySelector('meta[name="theme-color"]');
  const own = meta?.content;
  const tint = (c) => { if (meta) meta.content = c || own; };
  let view = null, closing = 0;
  function show(i, kind) {
    const f = friends[i];
    if (!f) return mine();
    kind = kind || state()?.kind || PAGE;
    if (!view) {
      view = document.createElement("div");
      view.className = "fm-view";
      view.innerHTML = `<div class="fm-bar"><div class="who"><span class="tag">Friend's ride</span><b></b></div><div class="fm-seg" role="group" aria-label="Show"><button type="button" data-k="map">Map</button><button type="button" data-k="album">Album</button></div><button type="button" class="pick">Friends</button><a class="ext" target="_blank" rel="noopener">Open ↗</a><button type="button" class="mine"></button></div><iframe title="Friend's ride" allow="geolocation; fullscreen"></iframe>`;
      view.querySelector(".pick").addEventListener("click", openSheet);
      view.querySelector(".mine").addEventListener("click", mine);
      view.querySelectorAll("[data-k]").forEach((b) => b.addEventListener("click", () => { const st = state(); const j = friends.findIndex((x) => x.url === st?.url); if (j >= 0) { view.querySelector("iframe").dataset.src = ""; show(j, b.dataset.k); } })); // also back from another page of theirs
      document.body.appendChild(view);
    }
    const url = kind === "album" ? albumOf(f.url) : f.url;
    view.querySelector("b").innerHTML = `${esc(f.name)}'s ${kind === "album" ? "photo album" : "map"}`;
    view.querySelector(".mine").textContent = PAGE === "album" ? "My album" : "My map";
    view.querySelectorAll("[data-k]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.k === kind)));
    view.querySelector(".ext").href = url;
    clearTimeout(closing);
    const frame = view.querySelector("iframe");
    frame.title = `${f.name}'s ${kind === "album" ? "photo album" : "map"}`;
    if (frame.dataset.src !== url) { frame.src = url; frame.dataset.src = url; }
    view.hidden = false;
    document.documentElement.classList.add("fm-friend");
    tint("#2a2548");
    document.documentElement.style.overflow = "hidden";
    ss.set(KEY, JSON.stringify({ url: f.url, kind }));
  }
  function mine() {
    if (view) {
      view.hidden = true;
      // Closed a moment later, so a vote just given there still gets sent.
      const fr = view.querySelector("iframe");
      fr.dataset.src = "";
      clearTimeout(closing);
      closing = setTimeout(() => (fr.src = "about:blank"), 4000);
    }
    document.documentElement.classList.remove("fm-friend");
    tint(null);
    document.documentElement.style.overflow = "";
    ss.set(KEY, null);
    sheet?.open && sheet.close();
  }

  // ---------- the list: pick, add, remove ----------
  let sheet = null, editing = false;
  function openSheet() {
    if (!sheet) {
      sheet = document.createElement("dialog");
      sheet.className = "fm-sheet";
      sheet.setAttribute("aria-label", "Friends' maps");
      sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); });
      document.body.appendChild(sheet);
    }
    render();
    if (!sheet.open) sheet.showModal();
    if (api && pw) refresh();
  }
  async function refresh() {
    try { const list = await call("GET"); if (JSON.stringify(list) !== JSON.stringify(friends)) { friends = list; keep(); render(); } }
    catch (e) { say(`Couldn't check your Worker: ${e.message}. Showing what this device saved.`); }
  }
  function say(t) { const m = sheet?.querySelector(".fm-msg"); if (m) m.textContent = t; }
  function render() {
    const open = state()?.url;
    sheet.innerHTML = `<h2><span>Friends' rides</span><button type="button" class="x" aria-label="Close">✕</button></h2>
      <p class="sub">Their live map or photo album, right here, just as it looks in a browser.</p>
      ${friends.length ? "" : `<p class="sub">No friends added yet.</p>`}
      <div class="fm-list">
        ${friends.map((f, i) => `<div class="fm-row"><button type="button" class="fm-pick" data-i="${i}" aria-current="${open === f.url}">${esc(f.name)}<small>${esc(host(f.url))}</small></button>${editing ? `<button type="button" class="fm-del" data-del="${i}">Remove</button>` : ""}</div>`).join("")}
      </div>
      ${api && pw ? `<form class="fm-add">
        <label>Their name<input name="name" maxlength="40" autocomplete="off" placeholder="e.g. Sarah"></label>
        <label>Their map link<input name="url" inputmode="url" autocomplete="off" placeholder="https://…github.io/…/site/"></label>
        <p class="sub" style="margin:0">The link they share for their map (it opens their live map in a browser). Their album comes with it.</p>
        <div class="fm-btns"><button type="submit" class="go">Add friend</button>${friends.length ? `<button type="button" data-edit>${editing ? "Done" : "Remove a friend"}</button>` : ""}</div>
      </form>` : `<p class="sub">To add friends, sign in on <a href="admin.html" style="color:#ffb68f">Base Camp</a> on this device.</p>`}
      <p class="fm-msg" aria-live="polite"></p>`;
    sheet.querySelector(".x").addEventListener("click", () => sheet.close());
    sheet.querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", () => { sheet.close(); show(Number(b.dataset.i), state()?.kind || PAGE); }));
    sheet.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => save(friends.filter((_, i) => i !== Number(b.dataset.del)), "Removed.")));
    sheet.querySelector("[data-edit]")?.addEventListener("click", () => { editing = !editing; render(); });
    sheet.querySelector(".fm-add")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = e.target.elements.name.value.trim();
      let url = e.target.elements.url.value.trim();
      if (!name) return say("Give them a name.");
      if (!url) return say("Paste the link to their map.");
      if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
      try { url = new URL(url).href; } catch (err) { return say("That doesn't look like a web address."); }
      if (!/^https:/.test(url)) return say("The link needs to start with https://");
      if (friends.some((f) => f.url === url)) return say(`${name} is already on your list.`);
      save([...friends, { name, url }], `✓ ${name} added. Tap their name to see their ${PAGE === "album" ? "album" : "map"}.`);
    });
  }
  async function save(list, ok) {
    say("Saving…");
    try {
      friends = await call("PUT", list);
      keep();
      const open = state()?.url;
      if (open && !friends.some((f) => f.url === open)) { mine(); openSheet(); }
      render();
      say(ok);
    } catch (e) { say(`Not saved: ${e.message}.`); }
  }

  // ---------- start ----------
  const start = () => {
    addButton();
    // Back on this tab after another one: the friend's ride that was showing.
    // Not when Studio asked for a day of your own ride.
    if (/[?&](day|rest)=/.test(location.search) && PAGE === "map") ss.set(KEY, null);
    const st = state();
    const i = friends.findIndex((f) => f.url === st?.url);
    if (i >= 0) show(i, st.kind);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
