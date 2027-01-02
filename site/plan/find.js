/**
 * find.js — Google search on the planner's map.
 *
 * The magnifying glass opens a search bar; the results show one at a time,
 * with how far each is off the chosen route and where along it. To plan to
 * one, tap the route beside its pin: that sets A or B, as anywhere else.
 *
 * Google's terms decide two things here:
 *   - Its results may only be shown on Google's own map. So search needs
 *     Google's map on screen, and the results go when the planner changes to
 *     OpenStreetMap (no signal, or the offline view).
 *   - Its names, addresses and positions may not be kept. Nothing found here
 *     is saved, and A and B only ever come from the rider's own tap.
 *
 * plan.js calls init() once, button() when the key may have changed, draw() whenever the route or units change, and
 * mapChanged() when the map under the routes changes.
 */
window.PlanFind = (function () {
  "use strict";
  const WAIT_MS = 12000;
  const FAR_M = 500000; // past the map's edge: not what the rider meant
  const $ = (id) => document.getElementById(id);
  const F = { list: [], pins: [], at: -1, req: 0 };
  let io = null; // plan.js: { map(), route(), google(), key(), snap, fmtDist, toast }

  function init(use) {
    io = use;
    button();
    $("btn-find").addEventListener("click", () => ($("find").hidden ? open() : close()));
    $("find-close").addEventListener("click", close);
    $("find-bar").addEventListener("submit", (e) => { e.preventDefault(); search(); });
    $("find-prev").addEventListener("click", () => pick(F.at - 1));
    $("find-next").addEventListener("click", () => pick(F.at + 1));
    $("find").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } });
  }

  // No Google key that works with the planner's map: nothing to search on.
  function button() { if (io) $("btn-find").hidden = !io.key(); }

  function open() {
    if (!io.google()) {
      io.toast(navigator.onLine ? "Search works on Google's map, which isn't showing right now." : "Search needs signal.", 5000);
      return;
    }
    $("find").hidden = false;
    $("btn-find").setAttribute("aria-pressed", "true");
    $("find-q").focus();
    $("find-q").select();
  }
  function close() {
    F.req++; // an answer still on its way is ignored
    clear();
    $("find").hidden = true;
    $("btn-find").setAttribute("aria-pressed", "false");
  }
  function clear() {
    F.pins.forEach((m) => m.remove());
    Object.assign(F, { list: [], pins: [], at: -1 });
    say("");
    draw();
  }
  const say = (t) => { $("find-msg").textContent = t; $("find-msg").hidden = !t; };

  function mapChanged() {
    if (!io || io.google() || $("find").hidden) return;
    close();
    io.toast("Search closed: it only works on Google's map.", 5000);
  }

  async function ask(text) {
    const b = io.map().getBounds();
    if (b.getEast() - b.getWest() >= 180) return call({ textQuery: text });
    // Past 180° (east of New Zealand) the numbers start again from -180.
    const lng = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
    const rectangle = { low: { latitude: b.getSouth(), longitude: lng(b.getWest()) }, high: { latitude: b.getNorth(), longitude: lng(b.getEast()) } };
    // Around the map first. Google can still answer from far away: with a whole
    // ride in New Zealand on the map, "campground" found California. Those are
    // left out, and if that leaves nothing, only what's on the map is asked for.
    const all = await call({ textQuery: text, locationBias: { rectangle } });
    const mid = b.getCenter(), reach = mid.distanceTo(b.getNorthEast()) + FAR_M;
    const near = all.filter((p) => mid.distanceTo(new maplibregl.LngLat(p.lon, p.lat)) <= reach);
    if (near.length || !all.length) return near;
    const here = await call({ textQuery: text, locationRestriction: { rectangle } });
    return here.length ? here : all; // a place by name, really that far away
  }

  async function call(what) {
    const body = { ...what, pageSize: 10, languageCode: navigator.language || "en-US" };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), WAIT_MS);
    try {
      const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
        method: "POST", signal: ctl.signal,
        referrerPolicy: "no-referrer-when-downgrade", // the full address, for the key's website restriction
        // Name, address and place only: more fields cost more (see Go somewhere).
        headers: { "Content-Type": "application/json", "X-Goog-Api-Key": io.key(), "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.location" },
        body: JSON.stringify(body),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(j.error?.message || `error ${res.status}`), { google: true });
      return (j.places || []).filter((p) => p.location).map((p) => ({ name: p.displayName?.text || "Place", addr: p.formattedAddress || "", lat: p.location.latitude, lon: p.location.longitude }));
    } finally {
      clearTimeout(timer);
    }
  }

  async function search() {
    const text = $("find-q").value.trim();
    if (!text) return;
    $("find-q").blur(); // the phone's keyboard away
    clear();
    const id = ++F.req;
    say("Searching…");
    let list;
    try {
      list = await ask(text);
    } catch (e) {
      if (id !== F.req) return;
      say(e.google ? `Search isn't working. Google says: ${String(e.message).replace(/\s+/g, " ").slice(0, 160)}` : "Search didn't get through. Try again with better signal.");
      return;
    }
    if (id !== F.req) return; // closed, or a newer search
    if (!list.length) return say("Nothing found. Try other words, or move the map and search again.");
    say("");
    F.list = list;
    F.pins = list.map((p, i) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "find-pin";
      el.textContent = i + 1;
      el.title = p.name;
      el.addEventListener("click", (e) => { e.stopPropagation(); pick(i); });
      return new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([p.lon, p.lat]).addTo(io.map());
    });
    pick(0, list.length > 1);
    if (list.length > 1) {
      const b = new maplibregl.LngLatBounds();
      list.forEach((p) => b.extend([p.lon, p.lat]));
      const h = io.map().getContainer().clientHeight;
      io.map().fitBounds(b, { padding: { top: top() + 20, bottom: Math.min(60, h * 0.15), left: 30, right: 60 }, maxZoom: 15, duration: 500 });
    }
  }
  // How much of the map's top the search covers (never so much that nothing is left).
  const top = () => Math.min($("find").offsetHeight, io.map().getContainer().clientHeight * 0.55);

  function pick(i, stay) {
    const n = F.list.length;
    if (!n) return;
    F.at = (i + n) % n;
    F.pins.forEach((m, k) => m.getElement().classList.toggle("on", k === F.at));
    draw();
    const p = F.list[F.at], map = io.map();
    if (!stay) map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 13), offset: [0, top() / 2], duration: 500 });
  }

  // The card: one place, and where it is from the chosen route.
  function draw() {
    if (!io) return;
    const p = F.list[F.at], r = io.route();
    $("find-card").hidden = !p;
    if (!p) return;
    if (p.route !== r) { p.route = r; p.near = r ? io.snap(r, p.lon, p.lat) : null; } // worked out once per route
    $("find-name").textContent = p.name;
    $("find-route").textContent = p.near ? `${io.fmtDist(p.near.d)} off the route, ${io.fmtDist(p.near.m)} along it` : "";
    $("find-addr").textContent = p.addr;
    $("find-count").textContent = `${F.at + 1} of ${F.list.length}`;
    $("find-prev").disabled = $("find-next").disabled = F.list.length < 2;
  }

  return { init, button, draw, close, mapChanged };
})();
