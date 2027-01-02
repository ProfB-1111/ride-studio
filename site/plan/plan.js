/**
 * plan.js — offline ride planner.
 *
 * Pick a ride and one of its routes (the main routes chained start→finish, or
 * an alternate), set two points on it (tap the map, drag the markers, drag
 * across the profile, or use the phone's GPS), and read the distance, climb,
 * descent and high/low between them.
 *
 * Saved copy first: the service worker (sw.js) keeps the app itself; this file
 * keeps the ride list, rides and routes in Cache Storage ("plan-data"). What's
 * saved is shown at once, without waiting for the network (a weak signal can
 * leave a request hanging for a long time); anything newer is fetched behind it
 * and shown when it arrives. Each route file has its own map extract (a .pmtiles file built
 * by the Offline map workflow); ticking a route's "Offline" box stores its
 * map there too. The map shows every stored extract (and, with signal, the
 * rest straight from the server) as one basemap.
 */
(function () {
  const API_FALLBACK = String(window.TRACKER_SETTINGS?.workerUrl || "").replace(/\/$/, "");
  // Offline maps live in this copy's GitHub release; the Worker fetches them
  // from https://github.com/<owner>/<repo>/releases (owner and repo from this
  // site's address: <owner>.github.io/<repo>/).
  const REPO = /\.github\.io$/i.test(location.hostname) ? `${location.hostname.split(".")[0]}/${location.pathname.split("/").filter(Boolean)[0] || ""}` : "";
  const DATA_CACHE = "plan-data-v1";
  const FIRST_MS = 12000;     // nothing saved: how long to wait for the network
  const BEHIND_MS = 30000;    // updating behind the saved copy: no one is waiting
  const TAP_PX = 22;          // a map tap this close to the route picks a point
  const PIN_PX = 24;          // a tap this close to a POI's middle opens it instead
  const GLYPHS = "https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf";
  const SPRITE = "https://protomaps.github.io/basemaps-assets/sprites/v4/light";
  const PREF_KEY = "ridePlanner.v1";

  const $ = (id) => document.getElementById(id);
  const S = { metaBy: {}, metaTried: false, mapGen: 0, archives: [], api: API_FALLBACK, rides: [], ride: null, routes: [], routeIdx: 0, a: null, b: null, me: null, map: null, tiles: null, markers: {} };

  // ---------- small helpers ----------

  function toast(msg, ms = 2800, onTap) {
    const t = $("toast");
    t.textContent = msg;
    t.onclick = onTap || null;
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.hidden = true), ms);
  }

  function prefs(update) {
    let p = {};
    try { p = JSON.parse(localStorage.getItem(PREF_KEY) || "{}"); } catch (e) { /* ignore */ }
    if (update) {
      p = { ...p, ...update };
      try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch (e) { /* ignore */ }
    }
    return p;
  }

  const dataCache = () => caches.open(DATA_CACHE);

  // The copy saved on this phone, or null.
  async function savedJson(url) {
    const hit = await (await dataCache()).match(url);
    return hit ? hit.json() : null;
  }

  // From the network, as text. The time limit covers the whole download.
  // The Worker is asked only once this phone may see the rides (askWorker).
  async function fetchText(url, ms, headers, first) {
    if (!first && S.api && url.startsWith(S.api)) await S.access;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    try {
      const res = await fetch(url, { signal: ctl.signal, cache: "no-store", headers });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }
  const store = async (url, text) => (await dataCache()).put(url, new Response(text, { headers: { "Content-Type": "application/json" } }));

  async function fetchAndStore(url, ms) {
    const text = await fetchText(url, ms);
    const data = JSON.parse(text);
    await store(url, text);
    return data;
  }

  function setNet() {
    const el = $("net");
    // Three looks: online, offline (no signal), and "offline view": online,
    // but showing only the maps saved on this phone, to check them.
    const st = !navigator.onLine ? "offline" : S.preview ? "preview" : "online";
    el.dataset.state = st;
    el.querySelector("b").textContent = { online: "Online", offline: "Offline", preview: "Offline view" }[st];
    el.title = { online: "Online. Tap to see only the maps saved on this phone", offline: "Offline: using what's saved on this phone", preview: "Showing only the maps saved on this phone. Tap to go back online" }[st];
  }

  // ---------- route geometry ----------

  // One chained route: lines [{coords, cum, offset}], totalM; plus a flat
  // point list for the profile and stats.
  // start: { features, reverse } — where the ride starts (set on Base Camp)
  function chainRoute(features, name, role, start) {
    const days = Progress.build([], features, () => [], [], start);
    const route = days.route;
    // Own copies of the coordinates: their elevations get smoothed below.
    const lines = route.lines.map((l) => ({ ...l, coords: l.coords.map((c) => c.slice()) }));
    const pts = [];
    lines.forEach((l) => l.coords.forEach((c, i) => pts.push({ m: l.offset + l.cum[i], lon: c[0], lat: c[1], e: Number.isFinite(c[2]) ? c[2] : null, c })));
    // Draw a smoothed profile (noisy elevation data looks like a saw blade);
    // eRaw keeps the original for climb / descent, which smooths on its own.
    const sm = Geo.smoothElevations(pts.map((p) => ({ d: p.m, e: p.e })));
    pts.forEach((p, i) => { p.eRaw = p.e; if (sm[i] != null) { p.e = sm[i]; p.c[2] = sm[i]; } delete p.c; });
    return { name, role, lines, totalM: route.totalM, pts, hasEle: pts.some((p) => p.e != null) };
  }

  // The same route ridden the other way: distances run from the far end.
  function flipRoute(r) {
    const T = r.totalM;
    const lines = r.lines.slice().reverse().map((l) => {
      const len = l.cum[l.cum.length - 1];
      return { coords: l.coords.slice().reverse(), cum: l.cum.slice().reverse().map((c) => len - c), offset: T - (l.offset + len) };
    });
    const pts = r.pts.slice().reverse().map((p) => ({ ...p, m: T - p.m }));
    return { ...r, lines, pts, flipped: !r.flipped };
  }

  // Which routes the rider has reversed, remembered on this phone per ride.
  const dirKey = (r) => r.rid || "whole";
  const reversedSet = () => prefs()[`dir:${S.ride.id}`] || {};

  // Nearest point on the route to (lon, lat) → {m, lon, lat, e, d (metres away)}.
  // With `near` = [m0, m1], only that stretch of the route is searched (used
  // while dragging a pin, so it can't jump to another pass of the route that
  // happens to run close by: switchbacks, out-and-backs, loops).
  function snap(route, lon, lat, near) {
    const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
    let best = null;
    route.lines.forEach((l) => {
      const c = l.coords;
      for (let i = 0; i < c.length - 1; i++) {
        if (near && (l.offset + l.cum[i + 1] < near[0] || l.offset + l.cum[i] > near[1])) continue;
        const ax = (c[i][0] - lon) * kx, ay = (c[i][1] - lat) * ky;
        const bx = (c[i + 1][0] - lon) * kx, by = (c[i + 1][1] - lat) * ky;
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        let t = len2 ? -(ax * dx + ay * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = ax + t * dx, ey = ay + t * dy, d2 = ex * ex + ey * ey;
        if (!best || d2 < best.d2) best = { d2, l, i, t };
      }
    });
    if (!best) return null;
    const { l, i, t } = best;
    return { m: l.offset + l.cum[i] + t * (l.cum[i + 1] - l.cum[i]), ...lerp(l.coords[i], l.coords[i + 1], t), d: Math.sqrt(best.d2) };
  }

  function reversed(features) {
    return features.map((f) => {
      const g = f.geometry || {};
      if (g.type === "LineString") return { ...f, geometry: { ...g, coordinates: g.coordinates.slice().reverse() } };
      if (g.type === "MultiLineString") return { ...f, geometry: { ...g, coordinates: g.coordinates.map((c) => c.slice().reverse()).reverse() } };
      return f;
    }).reverse();
  }

  function lerp(a, b, t) {
    const e = Number.isFinite(a[2]) && Number.isFinite(b[2]) ? a[2] + (b[2] - a[2]) * t : null;
    return { lon: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t, e };
  }

  // Point at a distance along the route.
  function pointAt(route, m) {
    m = Math.max(0, Math.min(route.totalM, m));
    const l = route.lines.find((x) => m <= x.offset + x.cum[x.cum.length - 1] + 1e-6) || route.lines[route.lines.length - 1];
    const local = m - l.offset;
    let lo = 0, hi = l.cum.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (l.cum[mid] <= local) lo = mid;
      else hi = mid;
    }
    const seg = l.cum[hi] - l.cum[lo];
    return { m, ...lerp(l.coords[lo], l.coords[hi], seg ? (local - l.cum[lo]) / seg : 0) };
  }

  // Stats between two distances along the route.
  function statsBetween(route, m0, m1) {
    if (m1 < m0) [m0, m1] = [m1, m0];
    const inner = route.pts.filter((p) => p.m > m0 && p.m < m1);
    const pts = [pointAt(route, m0), ...inner, pointAt(route, m1)].filter((p) => p.e != null);
    let hi = -Infinity, lo = Infinity;
    pts.forEach((p) => { hi = Math.max(hi, p.e); lo = Math.min(lo, p.e); });
    // From the original elevations, smoothed inside climbStats, so noisy
    // data (DEM spikes, jitter) doesn't add up to phantom climbing.
    const { up, down } = Geo.climbStats(pts.map((p) => ({ d: p.m, e: p.eRaw ?? p.e })));
    return { dist: m1 - m0, up, down, hi, lo, hasEle: pts.length > 1, m0, m1 };
  }

  // ---------- map ----------

  // Google's map, as an option while there's signal (Map Tiles API: Google's
  // tiles in this map engine, with Google's logo and credits shown). With no
  // signal, or if Google refuses, the planner uses the OpenStreetMap maps as
  // always; offline saving is OpenStreetMap only (Google's map can't be kept).
  // The rider's Google Maps key, from their Worker's /config (see start()).
  const GOOGLE_KEY = () => { try { return localStorage.getItem("plan.gkey") || ""; } catch (e) { return ""; } };
  const G = { session: null, shown: false, failed: false, setup: false, attribTimer: 0, asking: null, retryTimer: 0, retryMs: 30000 };
  const wantGoogle = () => !!GOOGLE_KEY() && !G.setup && navigator.onLine && !S.preview && !G.failed;
  // Map with signal: with a Google key, Google's map while there's signal
  // (OpenStreetMap offline). If the key's Map Tiles API isn't set up, the
  // planner page offers the guide instead.
  function mapChoice() {
    const mc = $("map-choice");
    if (!mc) return;
    mc.hidden = !GOOGLE_KEY();
    $("map-google-on").hidden = G.setup;
    $("map-google-setup").hidden = !G.setup;
    window.PlanFind?.button();
  }
  const askSession = (more, signal) => fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(GOOGLE_KEY())}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ mapType: "roadmap", language: navigator.language || "en-US", region: "US", scale: "scaleFactor2x", highDpi: true, ...more }),
  });
  const saveGoogleSession = (c) => { try { c ? localStorage.setItem("plan.gsession", JSON.stringify(c)) : localStorage.removeItem("plan.gsession"); } catch (e) { /* fine */ } };
  // A session for Google's map, once Google has really answered: the phone can
  // say "online" with a signal too weak to load anything.
  async function googleSession() {
    let c = null;
    try { c = JSON.parse(localStorage.getItem("plan.gsession") || "null"); } catch (e) { /* none saved */ }
    if (c && c.key === GOOGLE_KEY() && Number(c.expiry) * 1000 > Date.now() + 3600e3) {
      try {
        await fetchText(googleViewport(c.session), 6000);
        return c.session;
      } catch (e) {
        if (!e.status) throw e;     // no answer
        saveGoogleSession(null);    // Google refused this session: ask for a new one
      }
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await askSession({}, ctl.signal);
      const j = await res.json().catch((e) => { if (res.ok) throw e; return {}; });
      // Google answered no: the key's Map Tiles API isn't set up (the planner page says so).
      if (!res.ok || !j.session) throw Object.assign(new Error(j.error?.message || `Google said ${res.status}`), { setup: true });
      saveGoogleSession({ key: GOOGLE_KEY(), session: j.session, expiry: j.expiry });
      return j.session;
    } finally {
      clearTimeout(timer);
    }
  }
  function googleViewport(session) {
    const b = S.map.getBounds();
    const q = new URLSearchParams({ session, key: GOOGLE_KEY(), zoom: String(Math.round(S.map.getZoom())), north: b.getNorth().toFixed(5), south: b.getSouth().toFixed(5), east: b.getEast().toFixed(5), west: b.getWest().toFixed(5) });
    return `https://tile.googleapis.com/tile/v1/viewport?${q}`;
  }
  function googleStyle(session) {
    return {
      version: 8,
      sources: { google: { type: "raster", tiles: [`https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${session}&key=${GOOGLE_KEY()}`], tileSize: 256, maxzoom: 22 } },
      layers: [{ id: "google", type: "raster", source: "google" }],
    };
  }
  // Place names above the route: Google's names are part of its map pictures,
  // so the line covers them. This lays the names alone over the line. Every
  // picture counts towards the key's free monthly use, so only the squares a
  // route runs through are asked for. Without it the map is as before.
  // (BLANK: one see-through pixel.)
  const BLANK = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
  async function showNames(session) {
    let c = null;
    try { c = JSON.parse(localStorage.getItem("plan.gnames") || "null"); } catch (e) { /* none saved */ }
    if (!c || c.key !== GOOGLE_KEY() || Number(c.expiry) * 1000 < Date.now() + 3600e3) {
      try {
        const res = await askSession({ layerTypes: ["layerRoadmap"], overlay: true, styles: [{ elementType: "geometry", stylers: [{ visibility: "off" }] }] });
        const j = await res.json();
        if (!res.ok || !j.session) return;
        c = { key: GOOGLE_KEY(), session: j.session, expiry: j.expiry };
        try { localStorage.setItem("plan.gnames", JSON.stringify(c)); } catch (e) { /* fine */ }
      } catch (e) { return; }
    }
    if (!G.shown || G.session !== session) return; // the map has changed meanwhile
    G.names = c.session;
    addNames();
  }
  function addNames() {
    const m = S.map;
    if (!G.shown || !G.names || !m.getSource("routes")) return; // style.load calls again
    if (m.getLayer("google-names")) m.removeLayer("google-names");
    if (m.getSource("google-names")) m.removeSource("google-names");
    G.namesNo = (G.namesNo || 0) + 1; // new addresses: another ride's squares
    G.namesFor = S.routes;
    G.lines = S.routes.flatMap((r) => r.lines.map((l) => l.coords.map(([lon, lat]) => {
      const s = Math.sin((lat * Math.PI) / 180);
      return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
    })));
    m.addSource("google-names", { type: "raster", tiles: [`gnames://${G.namesNo}/{z}/{x}/{y}`], tileSize: 256, maxzoom: 22 });
    m.addLayer({ id: "google-names", type: "raster", source: "google-names" });
  }
  // Does a route run through this square (or right along its edge)?
  function routeInTile(z, x, y) {
    const n = 2 ** z, pad = 0.05;
    const [x0, x1, y0, y1] = [(x - pad) / n, (x + 1 + pad) / n, (y - pad) / n, (y + 1 + pad) / n];
    return (G.lines || []).some((l) => l.some((b, i) => {
      const a = l[i - 1] || b;
      return Math.max(a[0], b[0]) >= x0 && Math.min(a[0], b[0]) <= x1 && Math.max(a[1], b[1]) >= y0 && Math.min(a[1], b[1]) <= y1;
    }));
  }
  async function namesProtocol(params, ctl) {
    const [z, x, y] = params.url.split("/").slice(-3).map(Number);
    if (!routeInTile(z, x, y)) return { data: BLANK.slice().buffer };
    const res = await fetch(`https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?session=${G.names}&key=${GOOGLE_KEY()}`, { signal: ctl.signal });
    if (!res.ok) {
      if (res.status < 500) try { localStorage.removeItem("plan.gnames"); } catch (e) { /* fine */ } // ask for a new session next time
      throw new Error(`Google said ${res.status}`);
    }
    return { data: await res.arrayBuffer() };
  }
  // Google's logo and its data credits (they change with the view).
  function googleAttribution(on) {
    let el = $("g-attrib");
    if (!on) { if (el) el.hidden = true; return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "g-attrib";
      el.className = "g-attrib";
      el.innerHTML = '<img alt="Google" src="https://maps.gstatic.com/mapfiles/api-3/images/google4_hdpi.png" height="18"><span></span>';
      el.querySelector("img").addEventListener("error", (e) => { e.target.replaceWith(Object.assign(document.createElement("b"), { textContent: "Google" })); });
      $("map").appendChild(el);
      S.map.on("moveend", () => { if (G.shown) { clearTimeout(G.attribTimer); G.attribTimer = setTimeout(googleCredits, 400); } });
    }
    el.hidden = false;
    googleCredits();
  }
  async function googleCredits() {
    try {
      const j = await (await fetch(googleViewport(G.session))).json();
      const t = $("g-attrib")?.querySelector("span");
      if (t) t.textContent = j.copyright || "Map data © Google";
    } catch (e) { const t = $("g-attrib")?.querySelector("span"); if (t && !t.textContent) t.textContent = "Map data © Google"; }
  }

  function baseStyle(tilesUrl) {
    const style = { version: 8, sources: {}, layers: [] };
    if (tilesUrl) {
      style.glyphs = GLYPHS;
      style.sprite = SPRITE;
      style.sources.protomaps = { type: "vector", url: tilesUrl, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · <a href="https://protomaps.com">Protomaps</a>' };
      style.layers = basemaps.layers("protomaps", basemaps.namedFlavor("light"), { lang: "en" });
    } else {
      style.layers = [{ id: "background", type: "background", paint: { "background-color": "#dcd9d3" } }];
    }
    return style;
  }

  function initMap() {
    maplibregl.addProtocol("ridemap", rideMapProtocol);
    maplibregl.addProtocol("gnames", namesProtocol);
    S.map = new maplibregl.Map({ container: "map", style: baseStyle(null), center: [-120.5, 44], zoom: 6, attributionControl: { compact: true } });
    S.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    S.scale = new maplibregl.ScaleControl({ unit: Units.metric ? "metric" : "imperial" });
    S.map.addControl(S.scale, "bottom-left");
    S.map.on("click", onMapClick);
    S.map.on("error", (e) => {
      if (!G.shown || e.sourceId !== "google" || G.failed) return;
      G.failed = true;
      toast("Google's map stopped loading. Showing OpenStreetMap.", 7000);
      setBasemap();
    });
    // Pointer cursor over route lines (desktop): they can be tapped.
    ["routes-main", "routes-alt"].forEach((id) => {
      S.map.on("mouseenter", id, () => (S.map.getCanvas().style.cursor = "pointer"));
      S.map.on("mouseleave", id, () => (S.map.getCanvas().style.cursor = ""));
    });
    S.map.on("moveend", viewFromMap);
    S.map.on("movestart", (e) => { if (e.originalEvent) S.fitted = null; }); // moved by hand
    S.map.on("style.load", addOverlays);
  }

  // Our layers sit on top of whichever basemap style is loaded, but under its
  // place names.
  function addOverlays() {
    const m = S.map;
    if (m.getSource("routes")) return;
    const names = m.getStyle().layers.find((l) => l.type === "symbol")?.id;
    m.addSource("routes", { type: "geojson", data: routesGeoJson() });
    m.addSource("sel", { type: "geojson", data: selGeoJson() });
    m.addLayer({ id: "routes-casing", type: "line", source: "routes", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": ["case", ["get", "active"], 7, 5], "line-opacity": ["case", ["get", "active"], 0.9, 0.5] } }, names);
    m.addLayer({ id: "routes-alt", type: "line", source: "routes", filter: ["==", ["get", "role"], "alt"], layout: { "line-join": "round" }, paint: { "line-color": Geo.ROUTE_COLORS.alt, "line-width": ["case", ["get", "active"], 4, 3], "line-opacity": ["case", ["get", "active"], 1, 0.6] } }, names);
    m.addLayer({ id: "routes-main", type: "line", source: "routes", filter: ["!=", ["get", "role"], "alt"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#1e4fb4", "line-width": ["case", ["get", "active"], 4.5, 3], "line-opacity": ["case", ["get", "active"], 1, 0.55] } }, names);
    m.addLayer({ id: "sel-casing", type: "line", source: "sel", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": 10 } }, names);
    m.addLayer({ id: "sel", type: "line", source: "sel", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ff6a00", "line-width": 6 } }, names);
    addNames();
  }

  const routeKeyOf = (r) => `${r.role}:${r.name}`;

  // Single main-route files are only drawn while chosen (the whole main route covers them).
  function routesGeoJson() {
    const features = [];
    S.routes.forEach((r, idx) => (r.role !== "part" || idx === S.routeIdx) && r.lines.forEach((l) => features.push({
      type: "Feature",
      properties: { role: r.role, active: idx === S.routeIdx },
      geometry: { type: "LineString", coordinates: l.coords.map((c) => [c[0], c[1]]) },
    })));
    return { type: "FeatureCollection", features };
  }

  function selGeoJson() {
    const r = S.routes[S.routeIdx];
    if (!r || S.a == null || S.b == null) return { type: "FeatureCollection", features: [] };
    const [m0, m1] = [Math.min(S.a, S.b), Math.max(S.a, S.b)];
    const coords = [pointAt(r, m0), ...r.pts.filter((p) => p.m > m0 && p.m < m1), pointAt(r, m1)].map((p) => [p.lon, p.lat]);
    return { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } }] };
  }

  function refreshMapData() {
    S.map.getSource("routes")?.setData(routesGeoJson());
    S.map.getSource("sel")?.setData(selGeoJson());
    if (G.namesFor && G.namesFor !== S.routes) addNames(); // another ride
  }

  // The map under the routes. Maps saved on the phone show at once; with
  // signal, Google's map (or the other routes' maps from the server) takes
  // over once it has really answered.
  async function setBasemap() {
    const gen = ++S.mapGen; // a newer call takes over from this one
    const files = fileRoutes();
    const saved = (await Promise.all([
      ...files.map((r) => savedArchive(tilesUrl(r.rid))),
      savedArchive(`${S.api}/tiles/${S.ride.id}.pmtiles`), // a whole-ride map downloaded by an earlier version of the planner
    ])).filter(Boolean);
    if (gen !== S.mapGen) return;
    if (wantGoogle()) {
      if (G.shown) { S.archives = saved; return; }
      if (saved.length) showArchives(saved);
      $("map-note").hidden = true;
      try {
        const session = await (G.asking = G.asking || googleSession().finally(() => (G.asking = null)));
        if (gen !== S.mapGen) return;
        if (wantGoogle()) {
          G.session = session;
          G.retryMs = 30000;
          S.archives = saved;
          S.map.setStyle(googleStyle(session), { diff: false });
          G.shown = true;
          googleAttribution(true);
          showNames(session);
          return;
        }
      } catch (e) {
        if (gen !== S.mapGen) return;
        if (e.setup) { G.failed = G.setup = true; mapChoice(); }
        else retryGoogle(); // weak signal
      }
    }
    // Routes whose map isn't on the phone: straight from the server.
    let remote = [];
    if (navigator.onLine && !S.preview) {
      const have = new Set(saved.map((a) => a.savedUrl));
      const wanted = files.filter((r) => S.metaBy[r.rid] && !have.has(tilesUrl(r.rid)));
      if (wanted.length && saved.length) showArchives(saved);
      remote = (await Promise.all(wanted.map((r) => remoteArchive(tilesUrl(r.rid), S.metaBy[r.rid].built)))).filter(Boolean);
      if (gen !== S.mapGen) return;
    }
    showArchives([...saved, ...remote]);
    mapNote(saved.length, remote.length);
  }

  // Google didn't answer: try again later, less and less often.
  function retryGoogle() {
    clearTimeout(G.retryTimer);
    G.retryTimer = setTimeout(() => { if (S.ride && !G.shown && wantGoogle()) document.hidden ? retryGoogle() : setBasemap(); }, G.retryMs);
    G.retryMs = Math.min(G.retryMs * 2, 300000);
  }

  // Opened map files are kept, so showing them again doesn't read them again.
  const opened = {};
  async function savedArchive(url) {
    if (opened[url]) return opened[url];
    const hit = await (await dataCache()).match(url);
    if (!hit) return null;
    const a = new pmtiles.PMTiles(new pmtiles.FileSource(new File([await hit.blob()], url.split("/").pop())));
    a.savedUrl = url;
    return (opened[url] = a);
  }
  async function remoteArchive(url, built) {
    const key = `${url}#${built}`;
    if (opened[key]) return opened[key];
    const a = new pmtiles.PMTiles(url);
    // Left out if it doesn't answer, so it can't hold up the maps that do.
    const ok = await Promise.race([a.getHeader().then(() => true, () => false), new Promise((done) => setTimeout(done, 8000, false))]);
    return ok ? (opened[key] = a) : null;
  }

  function showArchives(archives) {
    const same = !G.shown && S.shown && S.shown.length === archives.length && S.shown.every((a, i) => a === archives[i]);
    S.archives = archives;
    if (same) return;
    S.shown = archives;
    G.shown = false;
    googleAttribution(false);
    window.PlanFind?.mapChanged();
    S.styleNo = (S.styleNo || 0) + 1;
    S.map.setStyle(baseStyle(archives.length ? `ridemap://g${S.styleNo}` : null), { diff: false }); // full reload, so our layers are re-added on style.load
  }

  function mapNote(saved, remote) {
    const note = $("map-note");
    const online = navigator.onLine && !S.preview;
    note.onclick = () => (note.hidden = true);
    // Online, but the server hasn't said yet which maps are built: no note.
    note.hidden = saved + remote > 0 || (online && !S.metaTried);
    note.textContent = S.preview && navigator.onLine
      ? "Offline view: no map saved on this phone for this ride, so only the routes show. Tick routes under Offline to save their maps."
      : online && fileRoutes().some((r) => S.metaBy[r.rid] === null)
      ? "No offline map built for this ride yet. It's built once a day, or now: scroll down to Offline map → Build maps now."
      : "No map saved on this phone for this ride: only the routes are shown. Tick routes under Offline next time you have signal.";
  }

  // "ridemap://g<n>" → a TileJSON for all archives together; "ridemap://g<n>/z/x/y"
  // → the tile from the first archive that has it (neighbouring extracts
  // overlap, and an extract holds whole tiles, so any copy is complete).
  async function rideMapProtocol(params, abort) {
    const m = /^ridemap:\/\/g(\d+)(?:\/(\d+)\/(\d+)\/(\d+))?/.exec(params.url);
    const archives = S.archives || [];
    if (!m || !archives.length) throw new Error("No map");
    if (m[2] === undefined) {
      const headers = await Promise.all(archives.map((a) => a.getHeader()));
      const tj = await archives[0].getTileJson(`ridemap://g${m[1]}`);
      return {
        data: {
          ...tj,
          tiles: [`ridemap://g${m[1]}/{z}/{x}/{y}`],
          minzoom: Math.min(...headers.map((h) => h.minZoom)),
          maxzoom: Math.max(...headers.map((h) => h.maxZoom)),
          bounds: [Math.min(...headers.map((h) => h.minLon)), Math.min(...headers.map((h) => h.minLat)), Math.max(...headers.map((h) => h.maxLon)), Math.max(...headers.map((h) => h.maxLat))],
        },
      };
    }
    const [z, x, y] = [m[2], m[3], m[4]].map(Number);
    for (const a of archives) {
      try {
        const r = await a.getZxy(z, x, y, abort.signal);
        if (r && r.data) return { data: new Uint8Array(r.data) };
      } catch (e) {
        if (abort.signal.aborted) throw e;
      }
    }
    return { data: new Uint8Array() };
  }

  // Tap on the chosen route: set A / B. Tap on another route line (main or
  // alternate): switch to that route. The chosen route wins when both are close.
  function onMapClick(e) {
    if (e.originalEvent?.target?.closest?.(".note-pin, .find-pin")) return; // a note's or a search result's pin
    const near = (idx) => {
      const sn = snap(S.routes[idx], e.lngLat.lng, e.lngLat.lat);
      if (!sn) return null;
      const px = S.map.project([sn.lon, sn.lat]);
      return { idx, sn, px: Math.hypot(px.x - e.point.x, px.y - e.point.y) };
    };
    const cur = S.routes[S.routeIdx] ? near(S.routeIdx) : null;
    // A near miss on a POI beside the route opens the POI; A and B stay put.
    let pin = null;
    S.noteMarkers.forEach((mk) => {
      const p = S.map.project(mk.getLngLat()), px = Math.hypot(p.x - e.point.x, p.y - e.point.y);
      if (px <= PIN_PX && (!pin || px < pin.px)) pin = { mk, px };
    });
    if (pin && (!cur || pin.px - 11 <= cur.px)) { // 11: the pin's own radius
      if (!pin.mk.getPopup().isOpen()) pin.mk.togglePopup();
      return;
    }
    if (cur && cur.px <= TAP_PX) return placePoint(cur.sn.m);
    let best = null;
    S.routes.forEach((r, idx) => {
      if (idx === S.routeIdx || r.role === "part") return;   // single main files aren't drawn unless chosen
      const h = near(idx);
      if (h && h.px <= TAP_PX && (!best || h.px < best.px)) best = h;
    });
    if (best) return selectRoute(best.idx);   // the highlighted line shows the switch
    if (cur) toast("Tap closer to the route");
  }

  // First tap sets A, the second B; after that the nearer of the two moves.
  function placePoint(m) {
    if (S.a == null) S.a = m;
    else if (S.b == null) S.b = m;
    else if (Math.abs(m - S.a) < Math.abs(m - S.b)) S.a = m;
    else S.b = m;
    update();
  }

  // Undo / redo for A, B and C, and for the route they're on. Every change ends
  // in update(), which notes it here; a drag counts once, when let go.
  const past = { list: [], i: -1 };
  function remember(fresh) {
    if (S.dragging || S.sliding) return;
    const now = { route: S.routeIdx, a: S.a, b: S.b, c: S.c };
    if (fresh) { past.list = [now]; past.i = 0; } // a ride was opened
    else if (JSON.stringify(now) !== JSON.stringify(past.list[past.i])) {
      past.list = [...past.list.slice(0, past.i + 1), now].slice(-50);
      past.i = past.list.length - 1;
    }
    $("btn-undo").disabled = past.i < 1;
    $("btn-redo").disabled = past.i >= past.list.length - 1;
  }
  function stepBack(by) {
    const to = past.list[past.i + by];
    if (!to || S.dragging || S.sliding) return;
    past.i += by;
    const other = to.route !== S.routeIdx;
    if (other) { S.routeIdx = to.route; S.view = null; }
    Object.assign(S, { a: to.a, b: to.b, c: to.c });
    if (other) renderRouteList();
    update();
  }

  function pinElement(letter) {
    const el = document.createElement("div");
    el.className = `pin ${letter.toLowerCase()}`;
    el.textContent = letter;
    return el;
  }

  // C (the split point) stays between A and B.
  function clampC() {
    if (S.c == null) return;
    if (S.a == null || S.b == null) { S.c = null; return; }
    S.c = Math.max(Math.min(S.a, S.b), Math.min(Math.max(S.a, S.b), S.c));
  }

  function syncMarkers() {
    const r = S.routes[S.routeIdx];
    ["a", "b", "c"].forEach((k) => {
      const m = S[k];
      if (m == null || !r) {
        S.markers[k]?.remove();
        S.markers[k] = null;
        return;
      }
      const p = pointAt(r, m);
      if (!S.markers[k]) {
        const mk = new maplibregl.Marker({ element: pinElement(k.toUpperCase()), draggable: true, anchor: "center" });
        // While dragging, the point follows the route under the finger and
        // the stats and profile update live; on release the pin snaps onto it.
        // Each step searches only the route near where the point was, so it
        // slides along the route instead of jumping to a nearby other pass.
        let frame = 0;
        const local = (ll) => {
          const z = S.map.getZoom();
          const mPerPx = (156543.03 * Math.cos((ll.lat * Math.PI) / 180)) / 2 ** z;
          const reach = Math.max(1000, 400 * mPerPx);
          return snap(S.routes[S.routeIdx], ll.lng, ll.lat, [S[k] - reach, S[k] + reach]) || snap(S.routes[S.routeIdx], ll.lng, ll.lat);
        };
        mk.on("dragstart", () => (S.dragging = k));
        mk.on("drag", () => {
          if (frame) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            const ll = mk.getLngLat();
            const sn = local(ll);
            if (!sn) return;
            S[k] = sn.m;
            keepInView(sn.m);
            update();
            if (k === "c") { const p = pointAt(S.routes[S.routeIdx], S.c); mk.setLngLat([p.lon, p.lat]); } // C can't leave A–B
          });
        });
        mk.on("dragend", () => {
          cancelAnimationFrame(frame);
          frame = 0;
          const ll = mk.getLngLat();
          const sn = local(ll);
          if (sn) S[k] = sn.m;
          S.dragging = null;
          update();
        });
        S.markers[k] = mk;
      }
      if (S.dragging !== k) S.markers[k].setLngLat([p.lon, p.lat]).addTo(S.map);
    });
  }

  function fitSelection() {
    const r = S.routes[S.routeIdx];
    if (!r) return;
    S.fitted = S.a != null && S.b != null ? `${S.a}|${S.b}` : null;
    let pts = r.pts;
    if (S.a != null && S.b != null) {
      const [m0, m1] = [Math.min(S.a, S.b), Math.max(S.a, S.b)];
      pts = [pointAt(r, m0), ...r.pts.filter((p) => p.m > m0 && p.m < m1), pointAt(r, m1)];
    }
    fitPoints(pts);
  }

  function fitPoints(pts, hold) {
    if (!pts.length) return;
    const b = new maplibregl.LngLatBounds([pts[0].lon, pts[0].lat], [pts[0].lon, pts[0].lat]);
    pts.forEach((p) => b.extend([p.lon, p.lat]));
    // The rows around the map may just have changed height: fit to its size now.
    const box = S.map.getContainer();
    if (box.clientHeight !== S.map.transform.height || box.clientWidth !== S.map.transform.width) {
      S.holdMap = Date.now();
      S.map.resize();
      S.holdMap = 0;
    }
    if (hold) S.holdMap = Date.now(); // the profile already shows this stretch
    S.map.fitBounds(b, { padding: 40, maxZoom: 15, duration: 500 });
  }

  // ---------- the bar between the map and the profile ----------
  // Drag it (mouse, finger, or arrow keys when focused) to give the map or the
  // profile more of the room; double-click resets. The share is remembered on
  // this device. The map and profile stay as they are, zoomed or moved; only
  // straight after Fit A–B does the map keep all of A–B framed as it resizes.
  function initSplit() {
    const bar = $("split");
    const top = document.querySelector(".top-fixed");
    const pf = document.querySelector(".pf-band .profile");
    const mapEl = $("map");
    const root = document.documentElement.style;
    const KEY = "plan.split";
    const MIN_MAP = 120, MIN_PF = 70;
    const desk = () => matchMedia("(min-width: 900px)").matches;
    const h = (el) => el.getBoundingClientRect().height;
    let share = null; // the profile's share of map + profile; null = the page's own sizes
    try { const v = parseFloat(localStorage.getItem(KEY)); if (v > 0 && v < 1) share = v; } catch (e) { /* fine */ }

    // Map height m and profile height p, in pixels.
    const set = (m, p) => {
      const extra = h(top) - h(mapEl); // the bar itself, and the notch on phones
      root.setProperty("--plan-pf-h", `${Math.round(p)}px`);
      if (desk()) root.removeProperty("--plan-map-h"); // there the map takes what's left
      else root.setProperty("--plan-map-h", `${Math.round(m + extra)}px`);
    };
    const clampMap = (m, t) => Math.max(MIN_MAP, Math.min(t - MIN_PF, m));
    const apply = () => {
      root.removeProperty("--plan-pf-h");
      root.removeProperty("--plan-map-h");
      if (share == null) return;
      const t = h(mapEl) + h(pf);
      const m = clampMap(t * (1 - share), t);
      set(m, t - m);
    };

    // Where A–B sits on the map now, so it can be put back the same way.
    function frame() {
      const r = S.routes[S.routeIdx];
      if (!S.map || !r || S.a == null || S.b == null || S.fitted !== `${S.a}|${S.b}`) return null;
      const [m0, m1] = [Math.min(S.a, S.b), Math.max(S.a, S.b)];
      const pts = [pointAt(r, m0), ...r.pts.filter((p) => p.m > m0 && p.m < m1), pointAt(r, m1)];
      const b = new maplibregl.LngLatBounds([pts[0].lon, pts[0].lat], [pts[0].lon, pts[0].lat]);
      pts.forEach((p) => b.extend([p.lon, p.lat]));
      const W = mapEl.clientWidth, H = mapEl.clientHeight;
      const nw = S.map.project(b.getNorthWest()), se = S.map.project(b.getSouthEast());
      const fx = Math.abs(se.x - nw.x) / W, fy = Math.abs(se.y - nw.y) / H;
      const inView = Math.min(nw.x, se.x) >= 0 && Math.max(nw.x, se.x) <= W && Math.min(nw.y, se.y) >= 0 && Math.max(nw.y, se.y) <= H;
      const c = b.getCenter(), pc = S.map.project(c);
      // A–B not fully on the map: from now on show it all, centred, like Fit A–B.
      if (!inView) return { b, c, fill: 0.8, rx: 0, ry: 0 };
      return { b, c, fill: Math.max(0.02, fx, fy), rx: (pc.x - W / 2) / W, ry: (pc.y - H / 2) / H };
    }
    function reframe(f) {
      if (!f) return;
      const cam = S.map.cameraForBounds(f.b, { padding: 0, bearing: S.map.getBearing() });
      if (!cam) return;
      const z = Math.max(S.map.getMinZoom(), Math.min(S.map.getMaxZoom(), cam.zoom + Math.log2(f.fill)));
      S.map.jumpTo({ center: f.c, zoom: z });
      const W = mapEl.clientWidth, H = mapEl.clientHeight;
      S.map.jumpTo({ center: S.map.unproject([W / 2 - f.rx * W, H / 2 - f.ry * H]) });
      // Keep both pins fully on the map (they're 30 px): zoom out or nudge if needed.
      const M = 36;
      const box = () => { const a = S.map.project(f.b.getNorthWest()), b = S.map.project(f.b.getSouthEast()); return { x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) }; };
      let k = box();
      const s = Math.min(1, (W - 2 * M) / Math.max(1, k.x1 - k.x0), (H - 2 * M) / Math.max(1, k.y1 - k.y0));
      if (s < 1) { S.map.jumpTo({ zoom: S.map.getZoom() + Math.log2(s) }); k = box(); }
      const dx = k.x0 < M ? k.x0 - M : k.x1 > W - M ? k.x1 - (W - M) : 0;
      const dy = k.y0 < M ? k.y0 - M : k.y1 > H - M ? k.y1 - (H - M) : 0;
      if (dx || dy) S.map.jumpTo({ center: S.map.unproject([W / 2 + dx, H / 2 + dy]) });
    }
    let raf = 0, keep = null;
    const redraw = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!S.map) return;
        S.barMoving = true; // the profile keeps its stretch
        S.map.resize();
        reframe(keep);
        S.barMoving = false;
      });
    };
    const save = () => {
      const t = h(mapEl) + h(pf);
      share = h(pf) / t;
      try { localStorage.setItem(KEY, share.toFixed(3)); } catch (e) { /* fine */ }
    };
    const moveBy = (start, dy) => { const t = start.m + start.p; const m = clampMap(start.m + dy, t); set(m, t - m); redraw(); };

    let drag = null;
    bar.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.classList.add("drag");
      keep = frame();
      drag = { y: e.clientY, m: h(mapEl), p: h(pf) };
    });
    bar.addEventListener("pointermove", (e) => { if (drag) moveBy(drag, e.clientY - drag.y); });
    const end = () => { if (!drag) return; drag = null; bar.classList.remove("drag"); save(); };
    bar.addEventListener("pointerup", end);
    bar.addEventListener("pointercancel", end);
    bar.addEventListener("keydown", (e) => {
      const dy = { ArrowUp: -24, ArrowDown: 24, PageUp: -96, PageDown: 96 }[e.key];
      if (!dy) return;
      e.preventDefault();
      keep = frame();
      moveBy({ m: h(mapEl), p: h(pf) }, dy);
      save();
    });
    bar.addEventListener("dblclick", () => {
      keep = frame();
      share = null;
      try { localStorage.removeItem(KEY); } catch (e) { /* fine */ }
      apply();
      redraw();
    });
    // A new window size or turning the phone: same share of the new room.
    let rz = 0;
    const again = () => { if (drag) return; cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { keep = null; apply(); }); };
    window.addEventListener("resize", again);
    // The rows around them settle once the ride loads (hint → totals): share again then.
    const ro = new ResizeObserver(again);
    [".tools", ".pf-head", ".pos"].forEach((sel) => { const el = document.querySelector(sel); if (el) ro.observe(el); });
    apply();
  }

  // ---------- profile view (which stretch of the route it shows) ----------

  const MIN_VIEW_M = 500;

  function viewOf(r) {
    if (!S.view) return [0, r.totalM];
    return [Math.max(0, S.view[0]), Math.min(r.totalM, S.view[1])];
  }

  function setView(r, v0, v1) {
    const span = Math.min(r.totalM, Math.max(MIN_VIEW_M, v1 - v0));
    let mid = (v0 + v1) / 2;
    mid = Math.max(span / 2, Math.min(r.totalM - span / 2, mid));
    S.view = span >= r.totalM - 1 ? null : [mid - span / 2, mid + span / 2];
    drawProfile();
  }

  // Map moved by hand → the profile shows the part of the route in view.
  function viewFromMap() {
    // Only its size changed (the bar, full screen, turning the phone): the
    // profile keeps its zoom and place.
    const at = S.map.getCenter(), z = S.map.getZoom(), was = S.mapAt;
    S.mapAt = { lng: at.lng, lat: at.lat, z };
    if (S.barMoving || (was && Math.abs(was.lng - at.lng) < 1e-7 && Math.abs(was.lat - at.lat) < 1e-7 && Math.abs(was.z - z) < 1e-6)) return;
    if (S.holdMap && Date.now() - S.holdMap < 2000) { S.holdMap = 0; return; }
    const r = S.routes[S.routeIdx];
    const bounds = S.map.getBounds?.();
    if (!r || !bounds) return;
    // The route can enter the view more than once (a loop's start and end, an
    // out-and-back): take the stretch nearest the middle of the map, not
    // everything from the first to the last point in view.
    const c = S.map.getCenter(), kx = Math.cos((c.lat * Math.PI) / 180);
    const runs = [];
    let run = null;
    r.pts.forEach((p) => {
      if (bounds.contains([p.lon, p.lat])) {
        if (!run) runs.push((run = { lo: p.m, hi: p.m, near: Infinity }));
        run.hi = p.m;
        run.near = Math.min(run.near, ((p.lon - c.lng) * kx) ** 2 + (p.lat - c.lat) ** 2);
      } else run = null;
    });
    const best = runs.filter((x) => x.hi > x.lo).sort((a, b) => a.near - b.near)[0];
    if (!best) return;
    const { lo, hi } = best;
    const pad = (hi - lo) * 0.03;
    setView(r, lo - pad, hi + pad);
  }

  // Profile zoomed or panned → the map shows that stretch.
  function mapFromView() {
    const r = S.routes[S.routeIdx];
    if (!r) return;
    const [v0, v1] = viewOf(r);
    S.fitted = null;
    fitPoints([pointAt(r, v0), ...r.pts.filter((p) => p.m > v0 && p.m < v1), pointAt(r, v1)], true);
  }

  // Slide the profile (same zoom) so a point being dragged stays in view.
  function keepInView(m) {
    const r = S.routes[S.routeIdx];
    if (!r || !S.view) return;
    const [v0, v1] = S.view, span = v1 - v0, edge = span * 0.05;
    if (m < v0 + edge) S.view = [Math.max(0, m - edge), Math.max(0, m - edge) + span];
    else if (m > v1 - edge) S.view = [Math.min(r.totalM, m + edge) - span, Math.min(r.totalM, m + edge)];
  }

  function zoomProfile(factor, centreM) {
    const r = S.routes[S.routeIdx];
    if (!r) return;
    const [v0, v1] = viewOf(r);
    const c = centreM ?? (v0 + v1) / 2;
    setView(r, c - (c - v0) * factor, c + (v1 - c) * factor);
  }

  // ---------- stats + profile ----------

  function fmtDist(m) {
    const v = Units.dist(m);
    return `${v < 100 ? v.toFixed(1) : Math.round(v).toLocaleString("en-US")} ${Units.distUnit()}`;
  }

  function update() {
    const r = S.routes[S.routeIdx];
    clampC();
    syncMarkers();
    refreshMapData();
    const set = (id, v) => ($(id).textContent = v);
    // Until A and B are both set, a short hint stands where the totals go.
    if (!r || S.a == null || S.b == null) {
      ["s-dist", "s-up", "s-down"].forEach((id) => set(id, "–"));
      $("stats").hidden = true;
      $("hint").hidden = false;
      set("s-pos", S.a != null && r ? `Along the route: A ${fmtDist(S.a)} of ${fmtDist(r.totalM)}` : "");
      $("hint").textContent = !r ? "This ride has no routes yet." : S.a == null ? "Tap the route or the profile to set A, then B. Tap another line to switch routes." : "Now tap the route to set B.";
    } else {
      const st = statsBetween(r, S.a, S.b);
      set("s-dist", fmtDist(st.dist));
      set("s-up", st.hasEle ? `↑ ${Units.fmtElev(st.up)}` : "no elevation");
      set("s-down", st.hasEle ? `↓ ${Units.fmtElev(st.down)}` : "–");
      $("stats").hidden = false;
      $("hint").hidden = true;
      set("s-pos", `Along the route: A ${fmtDist(S.a)} · B ${fmtDist(S.b)} of ${fmtDist(r.totalM)}`);
    }
    $("btn-split").setAttribute("aria-pressed", String(!!(r && S.c != null)));
    drawProfile();
    window.PlanFind?.draw();
    remember();
    if (S.ride && r) prefs({ [`sel:${S.ride.id}`]: { route: routeKeyOf(r), a: S.a, b: S.b, c: S.c } });
  }

  // Top margin = a strip above the plot for the A / B / C handles, so they never cover the profile.
  const HANDLE_Y = 13;
  const PM = { l: 44, r: 8, t: 46, b: 18 };

  function drawProfile() {
    const svg = $("profile");
    const r = S.routes[S.routeIdx];
    const W = svg.clientWidth || 360, H = svg.clientHeight || 120;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    if (!r || !r.hasEle) {
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" class="pf-axis">${r ? "No elevation for this route (add it on Base Camp)" : ""}</text>`;
      return;
    }
    const [v0, v1] = viewOf(r);
    const all = r.pts.filter((p) => p.e != null);
    // The stretch in view, with one point either side so lines reach the edges.
    const i0 = Math.max(0, all.findIndex((p) => p.m >= v0) - 1);
    let i1 = all.findIndex((p) => p.m > v1);
    i1 = i1 < 0 ? all.length - 1 : i1;
    const pts = all.slice(i0, i1 + 1);
    const inView = pts.filter((p) => p.m >= v0 && p.m <= v1);
    const es = (inView.length ? inView : pts).map((p) => p.e);
    let e0 = Math.min(...es), e1 = Math.max(...es);
    const pad = Math.max(10, (e1 - e0) * 0.12);
    e0 -= pad; e1 += pad;
    const X = (m) => PM.l + ((m - v0) / (v1 - v0)) * (W - PM.l - PM.r);
    const Y = (e) => PM.t + (1 - (e - e0) / (e1 - e0)) * (H - PM.t - PM.b);
    const step = Math.max(1, Math.floor(pts.length / (W * 1.5)));
    const thin = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    const line = thin.map((p, i) => `${i ? "L" : "M"}${X(p.m).toFixed(1)},${Y(p.e).toFixed(1)}`).join("");
    const base = H - PM.b;
    let out = `<clipPath id="pf-clip"><rect x="${PM.l}" y="0" width="${W - PM.l - PM.r}" height="${H}"/></clipPath>`;
    const eStep = niceStep(Units.elev(e1) - Units.elev(e0), 3);
    for (let v = Math.ceil(Units.elev(e0) / eStep) * eStep; v <= Units.elev(e1); v += eStep) {
      const y = Y(Units.metric ? v : v / 3.28084);
      out += `<line x1="${PM.l}" x2="${W - PM.r}" y1="${y}" y2="${y}" class="pf-grid"/><text x="${PM.l - 5}" y="${y + 3}" text-anchor="end" class="pf-axis">${(Math.round(v) || 0).toLocaleString("en-US")}</text>`; // || 0: no "-0"
    }
    const d0 = Units.dist(v0), d1 = Units.dist(v1), dStep = niceStep(d1 - d0, Math.max(3, Math.floor(W / 90)));
    const dec = dStep < 1 ? (dStep < 0.1 ? 2 : 1) : 0;
    for (let v = Math.ceil(d0 / dStep) * dStep; v <= d1 + 1e-9; v += dStep) {
      const m = Units.metric ? v * 1000 : v * 1609.344;
      out += `<text x="${X(m)}" y="${H - 4}" text-anchor="middle" class="pf-axis">${v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec })}</text>`;
    }
    out += `<g clip-path="url(#pf-clip)">`;
    if (thin.length > 1) out += `<path d="${line}L${X(thin[thin.length - 1].m)},${base}L${X(thin[0].m)},${base}Z" fill="#1e4fb4" fill-opacity="0.25"/><path d="${line}" fill="none" stroke="#4a90e2" stroke-width="1.5"/>`;
    if (S.a != null && S.b != null) {
      const [m0, m1] = [Math.max(Math.min(S.a, S.b), v0), Math.min(Math.max(S.a, S.b), v1)];
      if (m1 > m0) {
        const sel = [pointAt(r, m0), ...pts.filter((p) => p.m > m0 && p.m < m1), pointAt(r, m1)].filter((p) => p.e != null);
        const st = Math.max(1, Math.floor(sel.length / (W * 1.5)));
        const sl = sel.filter((_, i) => i % st === 0 || i === sel.length - 1).map((p, i) => `${i ? "L" : "M"}${X(p.m).toFixed(1)},${Y(p.e).toFixed(1)}`).join("");
        if (sel.length > 1) out += `<path d="${sl}L${X(m1)},${base}L${X(m0)},${base}Z" fill="#ff6a00" fill-opacity="0.25"/><path d="${sl}" fill="none" stroke="#ff6a00" stroke-width="2.5"/>`;
      }
    }
    [["c", "C", "#009e8e"], ["a", "A", "#ff6a00"], ["b", "B", "#b4235a"]].forEach(([k, label, col]) => {
      if (S[k] == null || S[k] < v0 || S[k] > v1) return;
      const x = X(S[k]);
      // Elevation of the point just under its circle.
      const e = pointAt(r, S[k]).e;
      const ex = Math.max(PM.l + 18, Math.min(W - PM.r - 18, x));
      out += `<line x1="${x}" x2="${x}" y1="${HANDLE_Y + 27}" y2="${base}" stroke="${col}" stroke-width="1.5" stroke-dasharray="3 2" stroke-opacity="0.85"/>` +
        `<circle cx="${x}" cy="${HANDLE_Y}" r="10" fill="${col}" stroke="#fff" stroke-width="1.5"/><text x="${x}" y="${HANDLE_Y + 4}" text-anchor="middle" style="fill:#fff;font:700 11px system-ui">${label}</text>` +
        (e != null ? `<text x="${ex}" y="${HANDLE_Y + 23}" text-anchor="middle" style="fill:#fff;font:600 10.5px system-ui">${Math.round(Units.elev(e)).toLocaleString("en-US")} ${Units.metric ? "m" : "ft"}</text>` : "");
    });
    if (S.me && S.me.route === S.routeIdx && S.me.m >= v0 && S.me.m <= v1) {
      const p = pointAt(r, S.me.m);
      if (p.e != null) out += `<circle cx="${X(p.m)}" cy="${Y(p.e)}" r="4.5" fill="#2f7bf6" stroke="#fff" stroke-width="1.5"/>`;
    }
    out += legLabels(r, X, base, W, v0, v1);
    out += "</g>";
    svg.innerHTML = out;
    const fine = (m) => `${Units.dist(m).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
    S.profileX = (clientX) => {
      const rect = svg.getBoundingClientRect();
      return Math.max(0, Math.min(r.totalM, v0 + ((clientX - rect.left - PM.l) / (W - PM.l - PM.r)) * (v1 - v0)));
    };
    S.profileClientX = (m) => svg.getBoundingClientRect().left + X(m);
  }

  // Floating numbers beside C's and B's dashed lines: the leg that ends there
  // (A→C, then C→B; or A→B without C), as distance from the leg's start and
  // its climb / descent. Plain white text low in the plot, so the peaks stay clear.
  function legLabels(r, X, base, W, v0, v1) {
    if (S.a == null || S.b == null) return "";
    const legs = S.c != null ? [["c", "A→C", S.a, S.c, "#009e8e"], ["b", "C→B", S.c, S.b, "#b4235a"]] : [["b", "A→B", S.a, S.b, "#b4235a"]];
    const unit = Units.metric ? "m" : "ft";
    const n = (m) => Math.round(Units.elev(m)).toLocaleString("en-US");
    const boxes = [];
    let out = "";
    legs.forEach(([k, name, from, to, col]) => {
      const m = S[k];
      if (m < v0 || m > v1) return;
      const st = statsBetween(r, from, to);
      const l1 = `${name} ${fmtDist(st.dist)}`;
      const l2 = st.hasEle ? `↑${n(st.up)} ↓${n(st.down)} ${unit}` : "";
      const w = Math.max(l1.length, l2.length) * 6.3 + 10, h = l2 ? 30 : 17;
      const x = X(m);
      const left = x + 5 + w > W - PM.r;
      const bx = left ? x - 5 - w : x + 5;
      // Stack above an earlier label if they'd overlap.
      let row = 0;
      while (boxes.some((b) => b.row === row && bx < b.x + b.w && bx + w > b.x)) row++;
      boxes.push({ x: bx, w, row });
      const by = base - 4 - h - row * (h + 4);
      // Plain white text, no box, so nothing of the profile is hidden.
      const tx = left ? bx + w - 5 : bx + 5, anchor = left ? "end" : "start";
      out += `<text x="${tx}" y="${by + 12}" text-anchor="${anchor}" style="fill:#fff;font:700 11px system-ui">${l1}</text>` +
        (l2 ? `<text x="${tx}" y="${by + 25}" text-anchor="${anchor}" style="fill:#fff;font:600 10.5px system-ui">${l2}</text>` : "");
    });
    return out;
  }

  function niceStep(range, target) {
    const raw = Math.max(range, 1e-6) / target;
    const mag = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) || 10 * mag;
  }

  // Like the map page's profile: an up/down swipe scrolls the page (the
  // browser takes it, touch-action: pan-y); sideways, one finger pans the profile. A, B and C move only by dragging their
  // circles in the strip above the profile. A tap places A or B while one
  // isn't set yet. Two fingers: pinch to zoom. Mouse wheel / trackpad: zoom
  // (sideways swipe pans). The map follows when you let go.
  function profileGestures() {
    const svg = $("profile");
    const pts = new Map();
    let start = null, pinch = null, wheelTimer = 0;
    const spread = () => { const xs = [...pts.values()]; return Math.max(10, Math.abs(xs[0] - xs[1])); };
    const midX = () => { const xs = [...pts.values()]; return (xs[0] + xs[1]) / 2; };
    svg.addEventListener("pointerdown", (e) => {
      if (!S.profileX || !S.routes[S.routeIdx]) return;
      try { svg.setPointerCapture(e.pointerId); } catch (_) {}
      pts.set(e.pointerId, e.clientX);
      if (pts.size === 1) {
        const r = S.routes[S.routeIdx];
        start = { x: e.clientX, m: S.profileX(e.clientX), moved: false, view: viewOf(r), grab: grabbed(e.clientX, e.clientY) };
      } else if (pts.size === 2) {
        start = null;
        const r = S.routes[S.routeIdx];
        pinch = { d: spread(), view: viewOf(r), m: S.profileX(midX()), x: midX() };
      }
    });
    svg.addEventListener("pointermove", (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, e.clientX);
      const r = S.routes[S.routeIdx];
      if (pinch && pts.size >= 2) {
        const [a, b] = pinch.view;
        const span = (b - a) * (pinch.d / spread());
        const rect = svg.getBoundingClientRect();
        const frac = (midX() - rect.left - PM.l) / (rect.width - PM.l - PM.r);
        setView(r, pinch.m - frac * span, pinch.m + (1 - frac) * span);
        return;
      }
      if (!start) return;
      if (!start.moved && Math.abs(e.clientX - start.x) < 6) return;
      start.moved = true;
      if (start.grab) {
        // Slide that point; the others stay put.
        S.sliding = true;
        S[start.grab] = S.profileX(e.clientX);
        update();
      } else {
        // Pan: the profile follows the finger.
        const [v0, v1] = start.view;
        const rect = svg.getBoundingClientRect();
        const dm = (-(e.clientX - start.x) / (rect.width - PM.l - PM.r)) * (v1 - v0);
        setView(r, v0 + dm, v1 + dm);
      }
    });
    // A touch on (or just below) the strip above the profile, within 24 px of
    // a circle, grabs that point (the nearer one).
    const grabbed = (clientX, clientY) => {
      if (!S.profileClientX) return null;
      if (clientY - svg.getBoundingClientRect().top > PM.t + 6) return null;
      let best = null;
      ["a", "b", "c"].forEach((k) => {
        if (S[k] == null) return;
        const d = Math.abs(S.profileClientX(S[k]) - clientX);
        if (d <= 24 && (!best || d < best.d)) best = { k, d };
      });
      return best?.k || null;
    };
    const end = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (S.sliding) { S.sliding = false; remember(); }
      if (pinch) {
        if (pts.size === 0) { pinch = null; mapFromView(); }
        return;
      }
      if (!start) return;
      if (!start.moved && e.type === "pointerup" && !start.grab && (S.a == null || S.b == null)) placePoint(start.m);
      else if (start.moved && !start.grab) mapFromView();
      start = null;
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
    svg.addEventListener("wheel", (e) => {
      const r = S.routes[S.routeIdx];
      if (!r || !S.profileX) return;
      e.preventDefault();
      const [v0, v1] = viewOf(r);
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const rect = svg.getBoundingClientRect();
        const dm = (e.deltaX / (rect.width - PM.l - PM.r)) * (v1 - v0);
        setView(r, v0 + dm, v1 + dm);
      } else {
        zoomProfile(Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.002)), S.profileX(e.clientX));
      }
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(mapFromView, 300);
    }, { passive: false });
    $("pf-in").addEventListener("click", () => {
      const r = S.routes[S.routeIdx];
      const c = S.a != null && S.b != null ? (S.a + S.b) / 2 : S.a ?? undefined;
      zoomProfile(0.4, r && c != null && c >= viewOf(r)[0] && c <= viewOf(r)[1] ? c : undefined);
      mapFromView();
    });
    $("pf-out").addEventListener("click", () => { zoomProfile(2.5); mapFromView(); });
  }

  // ---------- my location (GPS works without signal) ----------

  // set: "a" or "c" puts that point where the rider is; without it, only shows them.
  function locate(set) {
    if (set === "c" && (S.a == null || S.b == null)) return toast("Set A and B first");
    if (!navigator.geolocation) return toast("Location isn't available on this device");
    toast("Finding your location…", 8000);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { longitude: lon, latitude: lat } = pos.coords;
        window.PlanWeather?.here(pos);
        if (!S.markers.me) {
          const el = document.createElement("div");
          el.className = "me";
          S.markers.me = new maplibregl.Marker({ element: el });
        }
        S.markers.me.setLngLat([lon, lat]).addTo(S.map);
        const r = S.routes[S.routeIdx];
        const sn = r && snap(r, lon, lat);
        S.me = sn ? { m: sn.m, route: S.routeIdx, d: sn.d } : null;
        if (set === "c" && sn && S.a != null && S.b != null) {
          const ends = [Math.min(S.a, S.b), Math.max(S.a, S.b)];
          const on = snap(r, lon, lat, ends); // the pass between A and B, where the route comes by twice
          if (!on || on.d > sn.d + 200) { drawProfile(); return toast("You're not between A and B, so C stays as it was"); }
          S.c = Math.max(ends[0], Math.min(ends[1], on.m));
          update();
          toast(on.d > 1000 ? `You're ${fmtDist(on.d)} from the route; C is at the nearest point on it` : "C set to your location");
        } else if (set === "a" && sn) {
          S.a = sn.m;
          update();
          toast(sn.d > 1000 ? `You're ${fmtDist(sn.d)} from the route; A is at the nearest point on it` : "A set to your location");
        } else {
          drawProfile();
          document.getElementById("toast").hidden = true;
          S.map.easeTo({ center: [lon, lat], zoom: Math.max(S.map.getZoom(), 12) });
        }
      },
      (err) => toast(err.code === 1 ? "Location permission is off for this site" : "Couldn't get a GPS fix; try again in the open"),
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 60000 },
    );
  }

  // ---------- offline maps, one per route file ----------

  const tilesUrl = (rid) => `${S.api}/tiles/${REPO}/${S.ride.id}--${rid}.pmtiles`;
  const metaUrl = (rid) => `${S.api}/tiles/${REPO}/${S.ride.id}--${rid}.json`;
  // (Cache Storage ignores #fragments, so a stored map's details need their own URL.)
  const storedMetaKey = (rid) => `${S.api}/tiles/${REPO}/${S.ride.id}--${rid}.stored-meta.json`;
  const fileRoutes = () => S.routes.filter((r) => r.rid);

  async function storedMeta(rid) {
    const hit = await (await caches.open(DATA_CACHE)).match(storedMetaKey(rid));
    return hit ? hit.json() : null;
  }

  const mb = (bytes) => `${Math.max(1, Math.round(bytes / 1048576)).toLocaleString("en-US")} MB`;
  const day = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });


  // ---------- build maps now ----------
  // Asks the Worker to start the GitHub "Offline map" workflow (admin password,
  // and the Worker's optional GITHUB_TOKEN secret), then watches it and loads
  // the new maps when it's done. Without the token: a link to GitHub's own
  // "Run workflow" button.
  const GH_REPO = REPO;
  const adminPw = () => { try { return localStorage.getItem("admin.pw") || ""; } catch (e) { return ""; } };
  const ghLink = () => `<a href="https://github.com/${GH_REPO}/actions/workflows/offline-map.yml" target="_blank" rel="noopener">run it on GitHub</a> (Run workflow)`;
  const escH = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  let buildTimer = null;

  async function buildCall(method) {
    const res = await fetch(`${S.api}/admin/build-maps${method === "GET" ? `?repo=${encodeURIComponent(GH_REPO)}` : ""}`, {
      method, cache: "no-store",
      headers: { Authorization: `Bearer ${adminPw()}`, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
      body: method === "POST" ? JSON.stringify({ repo: GH_REPO }) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || `Error ${res.status}`); e.status = res.status; throw e; }
    return data;
  }
  const buildMsg = (html) => ($("build-msg").innerHTML = html);

  async function buildNow() {
    if (!navigator.onLine) return toast("Connect to build maps");
    if (!adminPw()) {
      $("build-pw").hidden = false;
      $("build-pw-in").focus();
      return buildMsg("Your admin password, once on this phone:");
    }
    $("btn-build").disabled = true;
    buildMsg("Starting…");
    try {
      await buildCall("POST");
    } catch (e) {
      $("btn-build").disabled = false;
      if (e.status === 401) {
        try { localStorage.removeItem("admin.pw"); } catch (_) { /* ignore */ }
        $("build-pw").hidden = false;
        return buildMsg("That admin password didn't work. Try again:");
      }
      if (e.status === 501) return buildMsg(`One-tap builds aren't set up yet, so ${ghLink()}.`);
      if (/token/i.test(e.message)) return buildMsg(`${escH(e.message)}. The Base Camp shows how to renew it; for now, ${ghLink()}.`);
      return buildMsg(`${escH(e.message)}. You can also ${ghLink()}.`);
    }
    watchBuild(Date.now());
  }

  function watchBuild(t0) {
    clearTimeout(buildTimer);
    const tick = async () => {
      const mins = Math.floor((Date.now() - t0) / 60000);
      try {
        const run = await buildCall("GET");
        const ours = run.created && Date.parse(run.created) >= t0 - 60000;
        if (ours && run.status === "completed") {
          $("btn-build").disabled = false;
          if (run.conclusion !== "success") return buildMsg(`The build didn't finish. <a href="${escH(run.url)}" target="_blank" rel="noopener">See why on GitHub</a>.`);
          await loadMetas();
          await setBasemap();
          renderRouteList();
          const left = run.tokenExpires ? Math.ceil((Date.parse(run.tokenExpires) - Date.now()) / 86400000) : null;
          buildMsg("Maps are ready. Tick a route under Offline to keep its map on the phone." + (left != null && left <= 30 ? ` (The GitHub token behind this button expires in ${left} day${left === 1 ? "" : "s"}; Base Camp shows how to renew it.)` : ""));
          return toast("Maps ready");
        }
        buildMsg(`Building maps: ${!ours ? "starting" : run.status === "queued" ? "waiting for GitHub" : "running"} (${mins} min). Usually 2–5 minutes; you can keep using the planner.`);
      } catch (e) {
        buildMsg(`Building maps (${mins} min). Couldn't check progress: ${escH(e.message)}`);
      }
      if (Date.now() - t0 < 20 * 60000) buildTimer = setTimeout(tick, 15000);
      else { $("btn-build").disabled = false; buildMsg(`Not finished after 20 minutes; ${ghLink()} to check.`); }
    };
    tick();
  }

  $("btn-build").addEventListener("click", buildNow);

  $("build-pw").addEventListener("submit", (e) => {
    e.preventDefault();
    const pw = $("build-pw-in").value;
    if (!pw) return;
    try { localStorage.setItem("admin.pw", pw); } catch (_) { /* ignore */ }
    $("build-pw-in").value = "";
    $("build-pw").hidden = true;
    buildNow();
  });

  // The latest built map details for each route (online only): null = not
  // built yet, missing = the server hasn't answered.
  async function loadMetas() {
    if (!navigator.onLine) { S.metaBy = {}; return; }
    const found = {};
    await Promise.all(fileRoutes().map(async (r) => {
      try { found[r.rid] = JSON.parse(await fetchText(metaUrl(r.rid), FIRST_MS)); }
      catch (e) { if (e.status) found[r.rid] = null; }
    }));
    S.metaBy = found;
    S.metaTried = true;
  }

  // Ticked → download that route's map; unticked → remove it from the phone.
  async function setOffline(r, on, row) {
    const cache = await caches.open(DATA_CACHE);
    if (!on) {
      await cache.delete(tilesUrl(r.rid));
      await cache.delete(storedMetaKey(r.rid));
      delete opened[tilesUrl(r.rid)];
      toast(`${r.label}: removed from the phone`);
    } else {
      if (!navigator.onLine) return toast("Connect to download maps"), renderRouteList();
      if (S.metaBy[r.rid] === undefined) await loadMetas();
      const meta = S.metaBy[r.rid];
      if (meta === undefined) return toast("The signal is too weak to download maps"), renderRouteList();
      if (!meta) return toast("This route's map isn't built yet: tap Build maps now below"), renderRouteList();
      const status = row.querySelector(".r-status");
      try {
        try { await navigator.storage?.persist?.(); } catch (e) { /* ignore */ }
        const res = await fetch(tilesUrl(r.rid), { cache: "no-store" });
        if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
        const total = Number(res.headers.get("Content-Length")) || meta.bytes || 0;
        let got = 0;
        const counted = res.body.pipeThrough(new TransformStream({
          transform(chunk, ctl) {
            got += chunk.byteLength;
            status.textContent = total ? `${Math.floor((got / total) * 100)}% of ${mb(total)}` : mb(got);
            ctl.enqueue(chunk);
          },
        }));
        await cache.put(tilesUrl(r.rid), new Response(counted, { headers: { "Content-Type": "application/octet-stream" } }));
        await cache.put(storedMetaKey(r.rid), new Response(JSON.stringify(meta), { headers: { "Content-Type": "application/json" } }));
        await cache.delete(`${S.api}/tiles/${S.ride.id}.pmtiles`); // older whole-ride download, now covered per route
        delete opened[tilesUrl(r.rid)];
        delete opened[`${S.api}/tiles/${S.ride.id}.pmtiles`];
        toast(`${r.label}: saved for offline`);
      } catch (err) {
        toast(err.name === "QuotaExceededError" ? "Not enough space on the phone for this map" : err.message, 6000);
      }
    }
    await setBasemap();
    renderRouteList();
  }

  async function renderOfflineSummary() {
    const files = fileRoutes();
    let n = 0, bytes = 0, updates = 0;
    for (const r of files) {
      const have = await storedMeta(r.rid);
      if (!have) continue;
      n++;
      bytes += have.bytes || 0;
      if (S.metaBy[r.rid] && S.metaBy[r.rid].built !== have.built) updates++;
    }
    let text = `Saved on this phone: ${n} of ${files.length} route maps${n ? ` (${mb(bytes)})` : ""}.`;
    if (updates) text += ` ${updates} newer map${updates > 1 ? "s" : ""} available: tap ↻ to update.`;
    try {
      const est = await navigator.storage?.estimate?.();
      if (est?.quota) text += ` Free space for this app: ${mb(est.quota - (est.usage || 0))}.`;
    } catch (e) { /* ignore */ }
    $("off-status").textContent = text;
  }

  // ---------- rides ----------

  // A link from the Studio home: plan/?ride=<id>&a=<lat,lon>&b=<lat,lon>
  // opens that ride with A and B already on that day's start and end.
  const LINK = (() => {
    const q = new URLSearchParams(location.search);
    const pt = (v) => { const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(v || ""); return m ? { lat: Number(m[1]), lon: Number(m[2]) } : null; };
    const ride = q.get("ride");
    if (!ride) return null;
    return { ride, a: pt(q.get("a")), b: pt(q.get("b")) };
  })();
  if (LINK) try { history.replaceState(null, "", location.pathname); } catch (e) { /* fine */ }

  function pickDefault(rides) {
    if (LINK && rides.some((r) => r.id === LINK.ride)) return LINK.ride;
    const saved = prefs().ride;
    if (saved && rides.some((r) => r.id === saved)) return saved;
    const now = Date.now();
    const live = rides.find((r) => !r.archived && r.startUtc && Date.parse(r.startUtc) <= now);
    const next = rides.filter((r) => !r.archived && r.startUtc && Date.parse(r.startUtc) > now).sort((a, b) => a.startUtc.localeCompare(b.startUtc))[0];
    return (live || next || rides[0])?.id;
  }

  // ---------- private notes (sent from the route workshop) ----------
  // Fetched with the admin password saved on this device (so only you see
  // them), kept for offline use, and drawn as small lettered pins.
  S.noteMarkers = [];
  async function loadNotes(rideId) {
    const key = `plan.notes.${rideId}`;
    let saved = "[]", pw = "";
    try { saved = localStorage.getItem(key) || "[]"; } catch (e) { /* none */ }
    showNotes(rideId, saved);
    try { pw = localStorage.getItem("admin.pw") || ""; } catch (e) { /* none */ }
    if (!navigator.onLine || !pw) return;
    try {
      const res = JSON.parse(await fetchText(`${S.api}/admin/rides/${encodeURIComponent(rideId)}/notes`, BEHIND_MS, { Authorization: `Bearer ${pw}` }));
      const fresh = JSON.stringify(res.notes || []);
      if (fresh === saved) return;
      try { localStorage.setItem(key, fresh); } catch (e) { /* full */ }
      showNotes(rideId, fresh);
    } catch (e) { /* offline after all */ }
  }

  function showNotes(rideId, text) {
    let notes = [];
    try { notes = JSON.parse(text); } catch (e) { /* unreadable */ }
    if (S.ride?.id !== rideId) return;
    S.noteMarkers.forEach((m) => m.remove());
    S.noteMarkers = notes.map((n) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "note-pin";
      el.style.background = n.color || "#ffd400";
      el.textContent = n.letter || "i";
      el.title = n.title || "Note";
      const box = document.createElement("div");
      box.className = "note-pop";
      const t = document.createElement("b");
      t.textContent = n.title || "Note";
      box.append(t);
      if (n.note) { const p = document.createElement("p"); p.textContent = n.note; box.append(p); }
      return new maplibregl.Marker({ element: el, anchor: "center" })
        .setLngLat([n.lng, n.lat])
        .setPopup(new maplibregl.Popup({ offset: 14, maxWidth: "240px", closeButton: false }).setDOMContent(box))
        .addTo(S.map);
    });
  }

  const rideUrl = (id) => `${S.api}/rides/${id}`;
  const shownRoutes = (ride) => (ride.routes || []).filter((r) => r.visible !== false);
  // A new version of a route has a new address, so a saved one is never out of date.
  const routeUrl = (ride, r) => `${S.api}/rides/${ride.id}/routes/${r.id}?v=${r.version || ride.version}`;
  // The parts of a ride the planner draws: when these change, it draws again.
  const drawnParts = (ride) => JSON.stringify([ride.start || null, shownRoutes(ride).map((r) => [r.id, r.version || ride.version, r.role, r.name, r.fileName])]);

  // Open a ride: the saved copy at once, then anything newer behind it.
  async function loadRide(id) {
    prefs({ ride: id });
    $("ride").value = id;
    S.want = id; // the ride chosen last wins, whichever loads first
    const saved = await savedJson(rideUrl(id));
    const ride = saved || await fetchAndStore(rideUrl(id), FIRST_MS);
    let loaded = saved ? await Promise.all(shownRoutes(ride).map(async (r) => ({ meta: r, geo: await savedJson(routeUrl(ride, r)) }))) : [];
    if (!loaded.some((x) => x.geo)) {
      loaded = await Promise.all(shownRoutes(ride).map(async (r) => ({ meta: r, geo: await getRoute(ride, r, FIRST_MS).catch(() => null) })));
    }
    if (S.want !== id) return;
    const missing = loaded.some((x) => !x.geo);
    showRide(ride, loaded.filter((x) => x.geo));
    if (missing && !navigator.onLine) toast("Some routes aren't stored on this phone yet");
    if (saved || missing) refreshRide(id, missing);
  }

  const getRoute = async (ride, r, ms) => (await savedJson(routeUrl(ride, r))) || fetchAndStore(routeUrl(ride, r), ms);

  // The ride as it is on the server now. Saved only once all its routes are
  // here too, so losing the signal halfway leaves the older, complete copy.
  async function refreshRide(id, missing) {
    if (!navigator.onLine) return;
    try {
      const text = await fetchText(rideUrl(id), BEHIND_MS);
      const ride = JSON.parse(text);
      const loaded = await Promise.all(shownRoutes(ride).map(async (r) => {
        try { return { meta: r, geo: await getRoute(ride, r, BEHIND_MS) }; }
        catch (e) { if (e.status) return null; throw e; } // not on the server: go on without it
      }));
      await store(rideUrl(id), text);
      if (S.want !== id || S.ride?.id !== id) return;
      if (missing || drawnParts(ride) !== drawnParts(S.ride)) showRide(ride, loaded.filter(Boolean), true);
      else { S.ride = ride; showWeather(loaded.filter(Boolean)); } // its daily plan may have changed
    } catch (e) {
      if (missing && S.want === id) toast("Some routes aren't stored on this phone yet");
    }
  }

  // Which maps are built, then the list and the map that go with them.
  async function refreshMaps() {
    const ride = S.ride;
    await loadMetas();
    if (S.ride?.id !== ride.id) return;
    renderRouteList();
    await setBasemap();
  }

  // again: the same ride, changed on the server; the map stays where it is.
  function showRide(ride, ok, again) {
    const id = ride.id;
    S.ride = ride;
    if (!again) { S.metaBy = {}; S.metaTried = false; window.PlanFind?.close(); }
    loadNotes(id);
    const mains = ok.filter((x) => x.meta.role !== "alt");
    S.routes = [];
    const labelOf = (meta) => meta.fileName || meta.name || meta.id;
    // Where the ride starts, as chosen on Base Camp (else worked out).
    const st = S.ride.start && mains.find((x) => x.meta.id === S.ride.start.route);
    const start = st ? { features: st.geo.features, reverse: !!S.ride.start.reverse } : null;
    if (mains.length === 1) S.routes.push(Object.assign(chainRoute(mains[0].geo.features, labelOf(mains[0].meta), "main", start), { rid: mains[0].meta.id, label: labelOf(mains[0].meta) }));
    if (mains.length > 1) S.routes.push(Object.assign(chainRoute(mains.flatMap((x) => x.geo.features), "Whole main route", "main", start), { rid: null, label: "Whole main route" }));
    if (mains.length > 1) {
      // Each main route file on its own, in route order (by where it starts along the whole route).
      const whole = S.routes[0];
      mains
        .map((x) => {
          let part = chainRoute(x.geo.features, labelOf(x.meta), "part");
          const at = (p) => (p ? snap(whole, p.lon, p.lat)?.m ?? 0 : 0);
          // Ride it in the same direction as the whole route (climbs stay climbs).
          if (at(part.pts[0]) > at(part.pts[part.pts.length - 1])) {
            part = chainRoute(reversed(x.geo.features), part.name, "part");
          }
          part.rid = x.meta.id;
          part.label = labelOf(x.meta);
          part.startM = at(part.pts[0]);
          return part;
        })
        .sort((a, b) => a.startM - b.startM)
        .forEach((part) => S.routes.push(part));
    }
    ok.filter((x) => x.meta.role === "alt").forEach((x) => S.routes.push(Object.assign(chainRoute(x.geo.features, labelOf(x.meta), "alt"), { rid: x.meta.id, label: labelOf(x.meta) })));
    S.routes = S.routes.filter((r) => r.lines.length);
    // Directions the rider chose earlier (⇄) stay the default.
    const dirs = reversedSet();
    S.routes = S.routes.map((r) => (dirs[dirKey(r)] ? flipRoute(r) : r));

    const sel = prefs()[`sel:${id}`] || {};
    const savedIdx = S.routes.findIndex((r) => routeKeyOf(r) === sel.route);
    S.routeIdx = savedIdx >= 0 ? savedIdx : 0;
    S.a = sel.a ?? null;
    S.c = sel.c ?? null;
    S.b = sel.b ?? null;
    S.me = null;
    S.byRoute = {};
    S.view = null;
    // From a Studio link: A and B on the whole main route, nearest points.
    if (LINK && LINK.ride === id && LINK.a && S.routes.length) {
      const r = S.routes[0], sa = snap(r, LINK.a.lon, LINK.a.lat), sb = LINK.b ? snap(r, LINK.b.lon, LINK.b.lat) : null;
      if (sa && sa.d < 5000) {
        S.routeIdx = 0;
        S.a = sa.m;
        S.b = sb && sb.d < 5000 && Math.abs(sb.m - sa.m) > 50 ? sb.m : null;
        S.c = null;
      }
      LINK.ride = null; // only once
    }
    renderRouteList();
    update();
    remember(true);
    if (again) viewFromMap();
    else fitSelection();
    setBasemap();
    if (navigator.onLine) refreshMaps();
    showWeather(ok);
  }

  // Today's weather on the map (weather.js), once the ride itself is drawn.
  function showWeather(loaded) {
    const ride = S.ride, mains = loaded.filter((x) => x.meta.role !== "alt");
    setTimeout(() => { if (S.ride === ride) window.PlanWeather?.show(ride, mains, { api: S.api, savedJson, fetchText, store }); }, 300);
  }

  // Route list: tap a name to plan on it; tick "Offline" to keep its map on
  // the phone. Names are the original GPX file names.
  async function renderRouteList() {
    const box = $("route-tabs");
    const rows = [];
    for (const [i, r] of S.routes.entries()) {
      const row = document.createElement("div");
      row.className = `rt ${r.role}${i === S.routeIdx ? " active" : ""}`;
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "r-pick";
      const name = document.createElement("span");
      name.className = "r-name";
      name.textContent = r.label || r.name;
      const sub = document.createElement("span");
      sub.className = "r-sub";
      sub.textContent = `${fmtDist(r.totalM)}${r.role === "alt" ? " · alternate" : r.rid ? "" : " · all main files"}${r.flipped ? " · reversed" : ""}`;
      pick.append(name, sub);
      pick.addEventListener("click", () => selectRoute(i));
      row.appendChild(pick);
      const rev = document.createElement("button");
      rev.type = "button";
      rev.className = "r-rev" + (r.flipped ? " on" : "");
      rev.textContent = "⇄";
      rev.title = r.flipped ? "Reversed: tap to ride it the original way" : "Ride this route the other way";
      rev.setAttribute("aria-pressed", String(!!r.flipped));
      rev.addEventListener("click", () => reverseRoute(i));
      row.appendChild(rev);
      if (r.rid) {
        const meta = S.metaBy[r.rid], have = await storedMeta(r.rid);
        const label = document.createElement("label");
        label.className = "r-off";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !!have;
        cb.setAttribute("aria-label", `Keep ${r.label} offline`);
        const status = document.createElement("span");
        status.className = "r-status";
        status.textContent = have ? `✓ ${mb(have.bytes)}` : meta ? mb(meta.bytes) : navigator.onLine && meta === null ? "not built" : "";
        cb.addEventListener("change", () => { cb.disabled = true; setOffline(r, cb.checked, row); });
        label.append(cb, status);
        row.appendChild(label);
        if (have && meta && meta.built !== have.built && navigator.onLine) {
          const up = document.createElement("button");
          up.type = "button";
          up.className = "r-update";
          up.title = `Update to the map built ${day(meta.built)}`;
          up.textContent = "↻";
          up.addEventListener("click", () => setOffline(r, true, row));
          row.appendChild(up);
        }
      }
      rows.push(row);
    }
    // Main and alternate routes in their own fold-out sections; open or closed
    // is remembered on this phone.
    const open = prefs().rtOpen || {};
    const groups = [["main", "Main routes", rows.filter((x) => !x.classList.contains("alt"))], ["alt", "Alternate routes", rows.filter((x) => x.classList.contains("alt"))]]
      .filter(([, , list]) => list.length)
      .map(([key, title, list]) => {
        const d = document.createElement("details");
        d.className = `rt-group ${key}`;
        d.open = open[key] !== false; // open unless closed before
        const sum = document.createElement("summary");
        sum.innerHTML = `<span class="g-sw"></span><span class="g-title"></span><span class="g-count"></span><span class="g-off">Offline</span>`;
        sum.querySelector(".g-title").textContent = title;
        sum.querySelector(".g-count").textContent = String(list.length);
        d.append(sum, ...list);
        d.addEventListener("toggle", () => prefs({ rtOpen: { ...(prefs().rtOpen || {}), [key]: d.open } }));
        return d;
      });
    box.replaceChildren(...groups);
    renderOfflineSummary();
  }

  // ⇄: ride this route the other way. The selected stretch stays on the same
  // ground, with A and B swapped (distances now count from the new start).
  function reverseRoute(i) {
    const r = S.routes[i];
    const flip = (m) => (m == null ? null : r.totalM - m);
    S.routes[i] = flipRoute(r);
    // A and B swap too, so A is still where you start riding.
    if (i === S.routeIdx) { [S.a, S.b] = [flip(S.b), flip(S.a)]; S.c = flip(S.c); S.view = S.view ? [r.totalM - S.view[1], r.totalM - S.view[0]] : null; }
    const saved = S.byRoute?.[i];
    if (saved) S.byRoute[i] = { a: flip(saved.b), b: flip(saved.a), c: flip(saved.c) };
    // Earlier steps on this route: same ground, counted from the new start.
    past.list = past.list.map((p) => (p.route === i ? { route: i, a: flip(p.b), b: flip(p.a), c: flip(p.c) } : p));
    const dirs = { ...reversedSet() };
    if (S.routes[i].flipped) dirs[dirKey(r)] = true;
    else delete dirs[dirKey(r)];
    prefs({ [`dir:${S.ride.id}`]: dirs });
    renderRouteList();
    update();
    toast(`${r.label}: ${S.routes[i].flipped ? "reversed" : "original direction"}`);
  }

  function selectRoute(i) {
    if (i === S.routeIdx || !S.routes[i]) return;
    const r = S.routes[i], old = S.routes[S.routeIdx];
    // Keep the same stretch by moving A/B to the nearest points on the new
    // route (dropped if more than 2 km away), unless this route has its own.
    const move = (m) => {
      if (m == null) return null;
      const p = pointAt(old, m);
      const sn = snap(r, p.lon, p.lat);
      return sn && sn.d <= 2000 ? sn.m : null;
    };
    S.byRoute = S.byRoute || {};
    S.byRoute[S.routeIdx] = { a: S.a, b: S.b, c: S.c };
    const back = S.byRoute[i];
    if (back && (back.a != null || back.b != null)) {
      S.a = back.a;
      S.b = back.b;
      S.c = back.c ?? null;
    } else {
      S.a = move(S.a);
      S.b = move(S.b);
      S.c = move(S.c);
      if (S.a == null && S.b != null) [S.a, S.b] = [S.b, null];
      if (S.a != null && S.b != null && Math.abs(S.a - S.b) < 50) S.b = null;
    }
    S.routeIdx = i;
    S.view = null;
    renderRouteList();
    update();
    // With A and B placed, stay on that stretch (map and profile); otherwise
    // show the whole chosen route. The page stays where it is.
    if (S.a != null && S.b != null) {
      const lo = Math.min(S.a, S.b), hi = Math.max(S.a, S.b), pad = Math.max(300, (hi - lo) * 0.15);
      setView(r, lo - pad, hi + pad);
      mapFromView();
    } else fitPoints(r.pts, true);
  }

  // Asks the Worker for its settings, behind what's already showing. A private
  // tracker asks for the viewer password once (skipped offline); everything
  // fetched from the Worker waits for that (see fetchText). The same answer
  // carries the Google Maps key (kept on the phone), which offers Google's map
  // in the planner while there's signal.
  let asking = null;
  const askWorker = () => (asking = asking || (async () => {
    if (!navigator.onLine || !S.api) return;
    try {
      const cfg = JSON.parse(await fetchText(`${S.api}/config`, FIRST_MS, undefined, true));
      const key = cfg.googleMapsKey || "";
      if (key !== GOOGLE_KEY()) {
        try { localStorage.setItem("plan.gkey", key); } catch (e) { /* fine */ }
        G.failed = G.setup = false;
        mapChoice();
        if (S.ride) setBasemap();
      }
      await window.trackerUnlock?.(cfg);
    } catch (e) { /* offline, no answer or no Worker yet */ }
  })().finally(() => (asking = null)));

  async function start() {
    setNet();
    window.addEventListener("online", () => { setNet(); G.retryMs = 30000; if (!S.map) return; S.access = askWorker(); if (!S.rides.length) return openRides(); refreshRides(); if (S.ride) { refreshRide(S.ride.id); refreshMaps(); } });
    window.addEventListener("offline", () => { setNet(); if (S.ride) renderRouteList(); if (G.shown && S.ride) setBasemap(); });
    mapChoice();
    S.access = askWorker(); // the Worker address is in ../settings.js (loaded by index.html)
    initMap();
    window.PlanFind?.init({ map: () => S.map, route: () => S.routes[S.routeIdx], google: () => G.shown && navigator.onLine, key: () => (G.setup ? "" : GOOGLE_KEY()), snap, fmtDist, toast });
    initSplit();
    profileGestures();
    $("btn-a-here").addEventListener("click", () => locate("a"));
    $("btn-c-here").addEventListener("click", () => locate("c"));
    $("btn-locate").addEventListener("click", () => locate());
    // Full-screen map (the page's own, so it works on every phone); Esc or
    // the button again returns.
    const setFull = (on) => {
      document.body.classList.toggle("map-full", on);
      $("btn-full").setAttribute("aria-pressed", String(on));
      $("btn-full").title = on ? "Exit full screen" : "Full-screen map";
      requestAnimationFrame(() => S.map.resize());
    };
    $("btn-full").addEventListener("click", () => setFull(!document.body.classList.contains("map-full")));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("map-full")) setFull(false); });
    $("btn-undo").addEventListener("click", () => stepBack(-1));
    $("btn-redo").addEventListener("click", () => stepBack(1));
    $("btn-swap").addEventListener("click", () => { [S.a, S.b] = [S.b, S.a]; update(); });
    $("btn-clear").addEventListener("click", () => { S.a = S.b = S.c = null; update(); });
    $("btn-split").addEventListener("click", () => {
      if (S.c != null) S.c = null;
      else if (S.a == null || S.b == null) return toast("Set A and B first");
      else S.c = (S.a + S.b) / 2;
      update();
    });
    $("btn-fit").addEventListener("click", fitSelection);
    document.addEventListener("tracker:units-changed", () => { S.scale?.setUnit(Units.metric ? "metric" : "imperial"); renderRouteList(); update(); });
    // Tap the badge: switch between online and "offline view" (only saved maps).
    $("net").addEventListener("click", () => {
      if (!navigator.onLine) return toast("No signal: already showing only the maps saved on this phone");
      S.preview = !S.preview;
      setNet();
      if (S.ride) setBasemap();
      toast(S.preview ? "Offline view: only maps saved on this phone. Tap the badge again to go back." : "Back online");
    });
    new ResizeObserver(() => drawProfile()).observe($("profile"));

    $("ride").addEventListener("change", (e) => openRide(e.target.value));
    await openRides();
  }

  const openRide = (id) => loadRide(id).catch((e) => { if (S.want === id) toast(navigator.onLine ? `Couldn't open the ride (${e.message})` : "This ride isn't stored on this phone yet", 5000); });

  async function openRides() {
    const saved = await savedJson(`${S.api}/rides`);
    let list = saved;
    if (!list) {
      try { list = await fetchAndStore(`${S.api}/rides`, FIRST_MS); }
      catch (e) {
        $("hint").textContent = "No rides stored on this phone yet. Open the planner once with signal.";
        return;
      }
    }
    fillRides(list);
    if (saved) refreshRides();
    if (list.length) await openRide(pickDefault(list));
  }

  // The ride list as it is on the server now.
  async function refreshRides() {
    if (!navigator.onLine) return;
    try {
      const had = S.rides;
      const list = await fetchAndStore(`${S.api}/rides`, BEHIND_MS);
      fillRides(list);
      // Opened from a link to a ride this phone hadn't heard of, or the open ride is gone.
      const linked = LINK?.ride && list.some((r) => r.id === LINK.ride) && !had.some((r) => r.id === LINK.ride);
      if (list.length && (linked || !list.some((r) => r.id === S.want))) openRide(linked ? LINK.ride : pickDefault(list));
    } catch (e) { /* the saved list stays */ }
  }

  function fillRides(list) {
    S.rides = list;
    const sel = $("ride");
    sel.replaceChildren(...list.map((r) => new Option(r.name, r.id)));
    sel.value = list.some((r) => r.id === S.want) ? S.want : pickDefault(list) || "";
  }

  window.__plan = S; // for debugging
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
    // The planner opened from its saved copy, and sw.js has since fetched a newer one.
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data?.type === "plan-updated") toast("The planner has an update. Tap here to load it.", 12000, () => location.reload());
    });
    navigator.serviceWorker.startMessages();
  }
  start();
})();
