/**
 * go.js — "Go somewhere": find a place, get bike routes from BRouter
 * (OpenStreetMap), add the chosen one straight to a ride (when signed in on
 * Base Camp) or download it as GPX.
 *
 * Follows the map chosen in setup. With a Google Maps key: Google's map
 * (bike, traffic and satellite layers) and Google Places search, falling back
 * to Photon if Places isn't turned on for the key. Without one: the free map
 * (free-maps.js), CyclOSM as the bike layer, and Photon (OpenStreetMap)
 * search. The route line always comes from BRouter, so the GPX holds no
 * Google content.
 */
(function () {
  const BROUTER = "https://brouter.de/brouter";
  const ALTS = 3;                 // BRouter alternativeidx 0..2
  const ROUTE_MAX = 200;          // points in a GPX <rte> (same as the workshop)
  const COL_SEL = "#ff6a00", COL_ALT = "#5f6b70";
  const $ = (id) => document.getElementById(id);

  const PHOTON = "https://photon.komoot.io/api/";
  let map, bikeLayer, trafficLayer, info;
  let FREE = false;                        // free map (no Google Maps key)
  let me = null, meMarker = null;          // GPS position
  let from = null, to = null;              // {lat,lng,label}
  let fromMarker = null, toMarker = null;
  let resultMarkers = [], results = [];
  let routes = [], lines = [], sel = 0, reqId = 0;
  let saveOn = false;                      // a route is ready to add or download
  let searchFor = "to";                    // what the next search result sets: "to" or "from"

  const msg = (t, bad) => { const m = $("msg"); m.textContent = t; m.classList.toggle("bad", !!bad); };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const ll = (p) => ({ lat: typeof p.lat === "function" ? p.lat() : p.lat, lng: typeof p.lng === "function" ? p.lng() : p.lng });

  function metres(a, b) {
    const R = 6371000, r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // ---------- map ----------

  window.initGoMap = function () {
    FREE = !!google.maps.__free;
    map = new google.maps.Map($("map"), {
      center: { lat: -41.3, lng: 174.0 }, zoom: 6, mapTypeId: "roadmap",
      mapTypeControl: false, streetViewControl: false, fullscreenControl: false,
      clickableIcons: false, gestureHandling: "greedy",
    });
    MapNames.above(map);
    info = new google.maps.InfoWindow();
    if (FREE) {
      // Free map: CyclOSM (OpenStreetMap, made for cycling) is the bike layer.
      const cyclosm = L.tileLayer("https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png", {
        maxZoom: 20, subdomains: "abc",
        attribution: '<a href="https://www.cyclosm.org">CyclOSM</a> · Map data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      });
      bikeLayer = { setMap: (m) => (m ? cyclosm.addTo(map.l) : cyclosm.remove()) };
      document.querySelectorAll("[data-google]").forEach((b) => (b.hidden = true));
      $("credit-search").innerHTML = 'Search by <a href="https://photon.komoot.io" target="_blank" rel="noopener">Photon</a> (OpenStreetMap).';
      $("q").placeholder = "Search: town, address, campsite, shop name…";
    } else {
      if (google.maps.BicyclingLayer) bikeLayer = new google.maps.BicyclingLayer();
      if (google.maps.TrafficLayer) trafficLayer = new google.maps.TrafficLayer();
    }
    map.addListener("click", (e) => e.latLng && pickMenu(ll(e.latLng)));
    locate(true);
  };

  // Phone: drag bar between the map and the search and routes below (like the
  // Workshop's). The map's share is remembered on this device; double-tap to reset.
  function initSplit() {
    const bar = $("gsplit"), lay = document.querySelector(".glayout");
    const col = document.querySelector(".mapcol"), panel = document.querySelector(".panel");
    const KEY = "go.split", MIN_MAP = 150, MIN_LIST = 90;
    const phone = () => !matchMedia("(min-width: 900px)").matches;
    const h = (el) => el.getBoundingClientRect().height;
    let share = null; // the map's share of map + panel; null = the page's own sizes
    try { const v = parseFloat(localStorage.getItem(KEY)); if (v > 0 && v < 1) share = v; } catch (e) { /* fine */ }
    const room = () => h(col) + h(panel);
    const setCol = (px) => {
      px = Math.max(MIN_MAP, Math.min(room() - MIN_LIST, px));
      lay.style.setProperty("--go-map-h", `${Math.round(px)}px`);
      lay.classList.add("sized");
    };
    const apply = () => {
      if (share == null || !phone()) { lay.classList.remove("sized"); lay.style.removeProperty("--go-map-h"); return; }
      setCol(room() * share);
    };
    const save = () => {
      share = h(col) / room();
      try { localStorage.setItem(KEY, share.toFixed(3)); } catch (e) { /* fine */ }
    };
    const redraw = () => window.dispatchEvent(new Event("resize")); // the map draws for its new size
    let drag = null;
    bar.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.classList.add("drag");
      drag = { y: e.clientY, m: h(col), moved: false };
    });
    bar.addEventListener("pointermove", (e) => {
      if (!drag || (!drag.moved && Math.abs(e.clientY - drag.y) < 3)) return;
      drag.moved = true;
      setCol(drag.m + e.clientY - drag.y);
    });
    const end = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      bar.classList.remove("drag");
      if (moved) { save(); redraw(); } // a plain tap changes nothing
    };
    bar.addEventListener("pointerup", end);
    bar.addEventListener("pointercancel", end);
    bar.addEventListener("keydown", (e) => {
      const dy = { ArrowUp: -24, ArrowDown: 24, PageUp: -96, PageDown: 96 }[e.key];
      if (!dy) return;
      e.preventDefault();
      setCol(h(col) + dy);
      save();
      redraw();
    });
    bar.addEventListener("dblclick", () => {
      share = null;
      try { localStorage.removeItem(KEY); } catch (e) { /* fine */ }
      apply();
      redraw();
    });
    // Turning the phone, or the installed app's tab bar showing up: same share again.
    let rz = 0;
    new ResizeObserver(() => { if (drag) return; cancelAnimationFrame(rz); rz = requestAnimationFrame(apply); }).observe(lay);
    apply();
  }
  initSplit();

  function toggle(btn, on) { btn.setAttribute("aria-pressed", String(on)); }
  $("ly-bike").addEventListener("click", (e) => {
    const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
    toggle(e.currentTarget, on);
    if (bikeLayer) bikeLayer.setMap(on ? map : null);
  });
  $("ly-traffic").addEventListener("click", (e) => {
    const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
    toggle(e.currentTarget, on);
    if (trafficLayer) trafficLayer.setMap(on ? map : null);
  });
  $("ly-sat").addEventListener("click", (e) => {
    const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
    toggle(e.currentTarget, on);
    if (map.setMapTypeId) map.setMapTypeId(on ? "hybrid" : "roadmap");
  });
  $("btn-me").addEventListener("click", () => locate(false));

  function locate(first) {
    if (!navigator.geolocation) { msg("This browser can't share your location. Tap the map to set a start.", true); return; }
    navigator.geolocation.getCurrentPosition((p) => {
      me = { lat: p.coords.latitude, lng: p.coords.longitude, label: "My location" };
      const icon = { path: google.maps.SymbolPath.CIRCLE, scale: 8, fillColor: "#4285f4", fillOpacity: 1, strokeColor: "#fff", strokeWeight: 3 };
      if (!meMarker) meMarker = new google.maps.Marker({ map, position: me, icon, clickable: false, zIndex: 900, title: "You" });
      else meMarker.setPosition(me);
      if (!from || from.label === "My location") setFrom(me, true);
      if (first || !to) { map.setCenter(me); map.setZoom(14); }
      if (first) msg("Search for a place, or tap the map to pick a spot.");
    }, () => {
      msg("Couldn't get your location. Allow location for this page, or tap the map and choose \"Start here\".", true);
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }

  // Tap on the map: go here / start here.
  function pickMenu(p) {
    const box = document.createElement("div");
    box.className = "pick";
    const go = document.createElement("button");
    go.type = "button"; go.className = "go"; go.textContent = "Go here";
    go.onclick = () => { info.close(); setTo({ ...p, label: "Dropped pin" }, "Pin"); };
    const st = document.createElement("button");
    st.type = "button"; st.textContent = "Start here";
    st.onclick = () => { info.close(); setMode("to"); setFrom({ ...p, label: "Dropped pin" }); };
    box.append(go, st);
    info.setContent(box);
    info.setPosition(p);
    info.open({ map });
  }

  function setFrom(p, quiet) {
    from = p;
    $("from-txt").textContent = p.label;
    const icons = Geo.startFinishIcons(1, { bold: true });
    if (p.label === "My location") { if (fromMarker) fromMarker.setMap(null); fromMarker = null; }
    else if (!fromMarker) fromMarker = new google.maps.Marker({ map, position: p, icon: icons.start, clickable: false, zIndex: 950, title: "Start" });
    else { fromMarker.setPosition(p); fromMarker.setMap(map); }
    $("from-me").hidden = p.label === "My location";
    $("swap").disabled = !to;
    if (!quiet || to) route();
  }

  function setTo(p, name) {
    to = p;
    $("to-txt").textContent = p.label;
    const icons = Geo.startFinishIcons(1, { bold: true });
    if (!toMarker) toMarker = new google.maps.Marker({ map, position: p, icon: icons.finish, clickable: false, zIndex: 960, title: "Destination" });
    else { toMarker.setPosition(p); toMarker.setMap(map); }
    $("fname").value = shortName(name || p.label);
    $("plan").hidden = false;
    $("swap").disabled = !from;
    route();
  }

  // ---------- search: Google Places (new API), or Photon (OpenStreetMap) ----------

  function mapCenter() {
    if (FREE) { const c = map.l.getCenter(); return { lat: c.lat, lng: c.lng }; }
    return map.getCenter ? ll(map.getCenter()) : me;
  }

  async function googleSearch(q, c) {
    const { Place } = await google.maps.importLibrary("places");
    const req = { textQuery: q, fields: ["displayName", "formattedAddress", "location"], maxResultCount: 8 };
    if (c) req.locationBias = { center: c, radius: 20000 };
    const { places } = await Place.searchByText(req);
    return (places || []).map((pl) => ({ name: pl.displayName || "Place", addr: pl.formattedAddress || "", pos: ll(pl.location) }));
  }

  async function photonSearch(q, c) {
    const u = new URL(PHOTON);
    u.searchParams.set("q", q);
    u.searchParams.set("limit", "8");
    if (c) { u.searchParams.set("lat", c.lat.toFixed(4)); u.searchParams.set("lon", c.lng.toFixed(4)); }
    const r = await fetch(u);
    if (!r.ok) throw new Error(`Photon search error ${r.status}`);
    const j = await r.json();
    return (j.features || []).map((f) => {
      const p = f.properties || {};
      const street = p.street ? `${p.street}${p.housenumber ? ` ${p.housenumber}` : ""}` : "";
      const name = p.name || street || p.city || "Place";
      const addr = [street, p.city || p.town || p.village || p.district, p.state, p.country].filter((x) => x && x !== name).join(", ");
      return { name, addr, pos: { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] } };
    });
  }

  $("search").addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = $("q").value.trim();
    if (!q) return;
    $("q").blur();
    msg("Searching…");
    const c = mapCenter();
    let list = null, fellBack = false;
    if (!FREE) {
      try { list = await googleSearch(q, c); }
      catch (err) { console.warn("Google search:", err); fellBack = true; } // e.g. Places API (New) not turned on for this key
    }
    if (!list) {
      try { list = await photonSearch(q, c); }
      catch (err) {
        console.warn(err);
        msg("Search isn't working right now. You can still tap the map to pick a spot.", true);
        return;
      }
    }
    showResults(list);
    if (fellBack) $("credit-search").innerHTML = 'Map by Google. Search by <a href="https://photon.komoot.io" target="_blank" rel="noopener">Photon</a> (OpenStreetMap): turn on Places API (New) for your Google key to search with Google.';
  });

  function showResults(list) {
    resultMarkers.forEach((m) => m.setMap(null));
    resultMarkers = []; results = list;
    const ol = $("results");
    ol.innerHTML = "";
    if (!list.length) { msg("Nothing found nearby. Try other words, or move the map and search again."); return; }
    msg(`${list.length} found. ${searchFor === "from" ? "Tap one to start there." : "Tap one to get routes."}`);
    const b = new google.maps.LatLngBounds();
    const base = searchFor === "from" ? me : from || me;
    list.forEach((r, i) => {
      const li = document.createElement("li");
      li.innerHTML = `<span class="n">${i + 1}</span><span><span class="nm">${esc(r.name)}</span><br><span class="ad">${esc(r.addr)}</span></span><span class="d">${base ? esc(Units.fmtDist(metres(base, r.pos))) : ""}</span>`;
      li.onclick = () => choose(i);
      ol.appendChild(li);
      const m = new google.maps.Marker({
        map, position: r.pos, zIndex: 800, title: r.name,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 11, fillColor: "#c0392b", fillOpacity: 1, strokeColor: "#fff", strokeWeight: 2 },
        label: { text: String(i + 1), color: "#fff", fontSize: "12px", fontWeight: "700" },
      });
      m.addListener("click", () => choose(i));
      resultMarkers.push(m);
      b.extend(r.pos);
    });
    if (base) b.extend(base);
    map.fitBounds(b, 40);
  }

  function choose(i) {
    const r = results[i];
    [...$("results").children].forEach((li, k) => li.classList.toggle("on", k === i));
    if (searchFor === "from") { setMode("to"); setFrom({ ...r.pos, label: r.name }); clearResults(); msg(to ? "Start set." : "Start set. Now search for where you're going, or tap the map."); }
    else setTo({ ...r.pos, label: r.name }, r.name);
  }

  function clearResults() {
    resultMarkers.forEach((m) => m.setMap(null));
    resultMarkers = []; results = [];
    $("results").innerHTML = "";
  }

  // Start / destination controls.
  function setMode(m) {
    searchFor = m;
    $("mode").hidden = m !== "from";
    $("results").classList.toggle("start", m === "from");
    $("q").placeholder = m === "from" ? "Start: town, hotel…" : "Bike shop, hostel…";
  }
  $("from-search").addEventListener("click", () => { setMode("from"); clearResults(); $("q").value = ""; $("q").focus(); });
  $("mode-cancel").addEventListener("click", () => { setMode("to"); clearResults(); });
  $("from-me").addEventListener("click", () => { if (me) setFrom(me); else locate(false); });
  $("swap").addEventListener("click", () => {
    if (!from || !to) return;
    const a = from, b = to;
    to = null; from = null;
    setFrom({ lat: b.lat, lng: b.lng, label: b.label }, true);
    setTo({ lat: a.lat, lng: a.lng, label: a.label }, a.label === "My location" ? "Back" : a.label);
  });

  // ---------- routing (BRouter) ----------

  $("profile").addEventListener("change", () => route());

  async function route() {
    if (!from || !to) {
      if (to && !from) msg("Waiting for your location… or tap the map and choose \"Start here\".");
      return;
    }
    const id = ++reqId;
    clearLines();
    addMsg("");
    $("routes").innerHTML = '<p class="hint">Finding bike routes…</p>';
    $("prof").hidden = true;
    setSaveEnabled(false);
    const prof = $("profile").value;
    const lonlats = `${from.lng.toFixed(6)},${from.lat.toFixed(6)}|${to.lng.toFixed(6)},${to.lat.toFixed(6)}`;
    const got = await Promise.all([...Array(ALTS).keys()].map((k) =>
      fetch(`${BROUTER}?lonlats=${lonlats}&profile=${prof}&alternativeidx=${k}&format=geojson`)
        .then((r) => (r.ok ? r.json() : r.text().then((t) => { throw new Error(t.slice(0, 160)); })))
        .then(parseBrouter)
        .catch((e) => ({ error: e.message || "failed" })),
    ));
    if (id !== reqId) return;
    const ok = got.filter((r) => !r.error);
    // Drop alternatives that are basically the same line.
    routes = [];
    ok.forEach((r) => { if (!routes.some((q) => Math.abs(q.len - r.len) < Math.max(30, q.len * 0.01) && Math.abs(q.up - r.up) < 15)) routes.push(r); });
    if (!routes.length) {
      const why = got[0] && got[0].error ? ` (${got[0].error})` : "";
      $("routes").innerHTML = `<p class="hint bad">No route found${esc(why)}. Try another ride style, or move the pin onto a road.</p>`;
      return;
    }
    sel = 0;
    drawLines();
    renderCards();
    const b = new google.maps.LatLngBounds();
    routes.forEach((r) => { b.extend({ lat: r.pts[0][1], lng: r.pts[0][0] }); r.pts.forEach((p, i) => { if (i % 20 === 0) b.extend({ lat: p[1], lng: p[0] }); }); });
    b.extend(to);
    map.fitBounds(b, 40);
    setSaveEnabled(true);
    initAdd();
  }

  function parseBrouter(j) {
    const f = j && j.features && j.features[0];
    if (!f || !f.geometry || !f.geometry.coordinates || f.geometry.coordinates.length < 2) throw new Error("empty route");
    const pr = f.properties || {};
    return {
      pts: f.geometry.coordinates,                         // [lon, lat, ele]
      len: Number(pr["track-length"]) || 0,                // metres
      up: Number(pr["filtered ascend"]) || 0,              // metres
      secs: Number(pr["total-time"]) || 0,
    };
  }

  function clearLines() { lines.forEach((l) => l.forEach((p) => p.setMap(null))); lines = []; }

  function drawLines() {
    clearLines();
    routes.forEach((r, i) => {
      const path = r.pts.map((p) => ({ lat: p[1], lng: p[0] }));
      const on = i === sel;
      const halo = new google.maps.Polyline({ map, path, strokeColor: "#ffffff", strokeOpacity: on ? 0.9 : 0.6, strokeWeight: on ? 9 : 6, zIndex: on ? 60 : 20, clickable: false });
      const line = new google.maps.Polyline({ map, path, strokeColor: on ? COL_SEL : COL_ALT, strokeOpacity: 1, strokeWeight: on ? 5 : 4, zIndex: on ? 61 : 21 });
      line.addListener("click", () => select(i));
      lines.push([halo, line]);
    });
  }

  function select(i) { sel = i; drawLines(); renderCards(); addMsg(""); renderAdd(); }

  function fmtTime(s) {
    if (!s) return "";
    const m = Math.round(s / 60), h = Math.floor(m / 60);
    return h ? `${h} h ${m % 60} min` : `${m} min`;
  }

  function renderCards() {
    const box = $("routes");
    box.innerHTML = "";
    const shortest = Math.min(...routes.map((r) => r.len));
    routes.forEach((r, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "rcard" + (i === sel ? " on" : "");
      const extra = r.len > shortest + 50 ? ` · +${Units.fmtDist(r.len - shortest)}` : "";
      b.innerHTML = `<span class="sw"></span><span><b>${esc(Units.fmtDist(r.len))}</b> · ↑ ${esc(Units.fmtElev(r.up))}${r.secs ? ` · ~${esc(fmtTime(r.secs))}` : ""}<br><span class="sub">${i === 0 ? "Suggested" : `Option ${i + 1}`}${esc(extra)}</span></span>`;
      b.onclick = () => select(i);
      box.appendChild(b);
    });
    drawProfile(routes[sel]);
  }

  function drawProfile(r) {
    const svg = $("prof");
    const pts = r.pts.filter((p) => p.length > 2 && isFinite(p[2]));
    if (pts.length < 2) { svg.hidden = true; return; }
    svg.hidden = false;
    const W = svg.clientWidth || 360, H = 70, pad = 4;
    let d = 0; const xs = [0];
    for (let i = 1; i < pts.length; i++) { d += metres({ lat: pts[i - 1][1], lng: pts[i - 1][0] }, { lat: pts[i][1], lng: pts[i][0] }); xs.push(d); }
    const lo = Math.min(...pts.map((p) => p[2])), hi = Math.max(...pts.map((p) => p[2]));
    const span = Math.max(20, hi - lo);
    const X = (x) => pad + (x / (d || 1)) * (W - 2 * pad), Y = (e) => H - 14 - ((e - lo) / span) * (H - 24);
    const line = pts.map((p, i) => `${X(xs[i]).toFixed(1)},${Y(p[2]).toFixed(1)}`).join(" ");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = `<polygon points="${X(0)},${H - 14} ${line} ${X(d)},${H - 14}" fill="${COL_SEL}" fill-opacity="0.18"/>`
      + `<polyline points="${line}" fill="none" stroke="${COL_SEL}" stroke-width="2"/>`
      + `<text x="${pad}" y="${H - 2}" fill="#9aa4a8" font-size="11">${esc(Units.fmtElev(lo))}</text>`
      + `<text x="${W - pad}" y="10" fill="#9aa4a8" font-size="11" text-anchor="end">${esc(Units.fmtElev(hi))}</text>`;
  }

  document.addEventListener("tracker:units-changed", () => { if (routes.length) renderCards(); if (results.length) showResults(results); });

  // ---------- GPX ----------

  function shortName(s) {
    const w = String(s || "Route").normalize("NFKD").replace(/[^\w\s-]/g, "").trim().split(/[\s-]+/).filter(Boolean);
    let out = "";
    for (const part of w) { const next = out ? `${out}_${part}` : part; if (next.length > 16) break; out = next; }
    return out || w.join("").slice(0, 16) || "Route";
  }

  function setSaveEnabled(on) { saveOn = on; $("dl-trk").disabled = $("dl-rte").disabled = !on; renderAdd(); }

  const xml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Go somewhere (BRouter / OpenStreetMap)" xmlns="http://www.topografix.com/GPX/1/1">\n';
  const pt = (tag, p) => `<${tag} lat="${p[1].toFixed(6)}" lon="${p[0].toFixed(6)}">${p.length > 2 && isFinite(p[2]) ? `<ele>${p[2].toFixed(1)}</ele>` : ""}</${tag}>`;

  function download(text, file) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/gpx+xml" }));
    a.download = file;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  function nameNow() {
    const n = shortName($("fname").value || $("to-txt").textContent);
    $("fname").value = n;
    return n;
  }

  const trackGpx = (r, n) => `${head}<trk><name>${xml(n)}</name><trkseg>\n${r.pts.map((p) => pt("trkpt", p)).join("\n")}\n</trkseg></trk>\n</gpx>\n`;

  $("dl-trk").addEventListener("click", () => {
    const r = routes[sel]; if (!r) return;
    const n = nameNow();
    download(trackGpx(r, n), `${n}_trk.gpx`);
  });

  $("dl-rte").addEventListener("click", () => {
    const r = routes[sel]; if (!r) return;
    const n = nameNow();
    let tol = 2, pts = r.pts;
    while (pts.length > ROUTE_MAX && tol < 5000) { pts = Geo.simplify(r.pts, tol); tol *= 1.5; }
    download(`${head}<rte><name>${xml(n)}</name>\n${pts.map((p) => pt("rtept", p)).join("\n")}\n</rte>\n</gpx>\n`, `${n}_rte.gpx`);
  });

  // ---------- add to a ride ----------
  // Uses Base Camp's sign-in on this device (same site), like the Workshop's
  // Send, so the route goes on the ride without a download. Followers never
  // see this part.

  const T = { api: "", pw: "", rides: null, ride: null, busy: false };
  const read = (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };

  async function tapi(method, path, body, query) {
    const q = query ? `?${new URLSearchParams(query)}` : "";
    const res = await fetch(`${T.api}${path}${q}`, {
      method, cache: "no-store",
      headers: { Authorization: `Bearer ${T.pw}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(res.status === 401 ? "The sign-in on this device has expired. Sign in on Base Camp again." : data.error || `Error ${res.status}`);
    return data;
  }

  // Words, plus any links or buttons after them.
  function addMsg(text, cls, ...more) {
    const m = $("add-msg");
    m.className = `hint${cls ? ` ${cls}` : ""}`;
    m.replaceChildren(text, ...more.flatMap((x) => [" ", x]));
    m.hidden = !text;
  }
  function link(text, href) { const a = document.createElement("a"); a.textContent = text; a.href = href; return a; }

  // Runs when routes are found, until the rides are loaded (so a lost signal gets another try).
  async function initAdd() {
    if (T.rides || T.busy) return;
    T.api = read("admin.api").replace(/\/$/, "");
    T.pw = read("admin.pw");
    if (!T.api || !T.pw) return;
    $("add").hidden = false;
    T.busy = true;
    try {
      await tapi("GET", "/admin/check");
      const rides = await tapi("GET", "/rides");
      fillRides(rides);
      T.rides = rides;
      addMsg("");
    } catch (e) {
      addMsg(`Can't add to a ride right now: ${e.message}`, "bad", link("Base Camp", "admin.html"));
    }
    T.busy = false;
    if (T.rides) await loadRide();
  }

  // Same order as the Workshop: live, planned by start date, finished.
  // Starts on the ride picked in the Workshop, else the first.
  function fillRides(rides) {
    const box = $("add-ride");
    const st = (r) => (r.archived ? 2 : r.startUtc && Date.parse(r.startUtc) <= Date.now() ? 0 : 1);
    const order = [...rides].sort((a, b) => st(a) - st(b) || (st(a) === 2 ? String(b.startDate || "").localeCompare(String(a.startDate || "")) : String(a.startDate || "9").localeCompare(String(b.startDate || "9"))));
    box.replaceChildren(...order.map((r) => new Option(`${r.name || r.id}${st(r) === 0 ? " (live)" : st(r) === 2 ? " (finished)" : ""}`, r.id)));
    const want = read("workshop.ride");
    if (rides.some((r) => r.id === want)) box.value = want;
  }

  async function loadRide() {
    const id = $("add-ride").value;
    T.ride = null;
    renderAdd();
    if (!T.rides.length) { addMsg("No rides yet. Make one in the", "", link("Workshop", "routes.html")); return; }
    $("add-form").hidden = false;
    try {
      const ride = await tapi("GET", `/rides/${encodeURIComponent(id)}`);
      if ($("add-ride").value !== id) return; // another ride was picked meanwhile
      T.ride = ride;
      // A detour shouldn't change the ride's miles, so: alternate, unless the ride has no route yet.
      $("add-role").value = (ride.routes || []).some((r) => r.role !== "alt") ? "alt" : "main";
    } catch (e) {
      if ($("add-ride").value === id) addMsg(`Couldn't open that ride: ${e.message}`, "bad");
    }
    renderAdd();
  }

  function renderAdd() {
    const r = saveOn ? routes[sel] : null, btn = $("btn-add");
    const done = !!(r && T.ride && r.added && r.added.has(T.ride.id)); // no doubles from a second tap
    btn.textContent = T.busy ? "Adding…" : T.ride ? (done ? `Added to ${T.ride.name} ✓` : `Add to ${T.ride.name}`) : "Add to ride";
    btn.disabled = !r || !T.ride || T.busy || done;
    $("add-ride").disabled = $("add-role").disabled = T.busy;
  }

  // A copy for the Workshop's files on this device (its own storage), left in
  // "from-go" for the Workshop to take in. change(list) returns the new list;
  // resolves false if this browser can't store it.
  function workshopCopies(change) {
    return new Promise((resolve) => {
      const req = indexedDB.open("route-workshop", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onerror = () => resolve(false);
      req.onsuccess = () => {
        const t = req.result.transaction("kv", "readwrite"), s = t.objectStore("kv"), r = s.get("from-go");
        r.onsuccess = () => s.put(change(r.result || []), "from-go");
        t.oncomplete = () => { req.result.close(); resolve(true); };
        t.onerror = t.onabort = () => { req.result.close(); resolve(false); };
      };
    }).catch(() => false);
  }

  $("add-ride").addEventListener("change", () => { addMsg(""); loadRide(); });

  $("btn-add").addEventListener("click", async () => {
    const r = routes[sel], ride = T.ride;
    if (!r || !ride || T.busy) return;
    const n = nameNow(), name = n.replace(/[_-]+/g, " ").trim() || "Route"; // as the Workshop names a file
    const role = $("add-role").value, file = `${name}.gpx`, rid = `r-${Date.now().toString(36)}0`;
    T.busy = true;
    addMsg("");
    renderAdd();
    try {
      const geo = Geo.parseRoute(trackGpx(r, n), file); // same clean-up as a file from the Workshop
      await tapi("PUT", `/admin/rides/${ride.id}/routes/${rid}`, geo, { name, role, file });
      (r.added = r.added || new Set()).add(ride.id);
      const parts = geo.features.filter((f) => f.geometry.type === "LineString").map((f) => f.geometry.coordinates);
      const copied = await workshopCopies((list) => [...list, { rid, name: `${n}.gpx`, ride: ride.id, parts }]);
      const undo = document.createElement("button");
      undo.type = "button"; undo.className = "small"; undo.textContent = "Undo";
      undo.onclick = () => undoAdd(r, ride, rid, name, undo);
      addMsg(`"${name}" is on ${ride.name} as ${role === "alt" ? "an alternate" : "a main"} route${copied ? ", with a copy in the Workshop" : ". No copy in the Workshop: this browser wouldn't save it"}.`, "ok", link("Edit this ride", `admin.html?from=workshop#ride=${encodeURIComponent(ride.id)}`), undo);
    } catch (e) {
      addMsg(`Not added: ${e.message}`, "bad");
    }
    T.busy = false;
    renderAdd();
  });

  async function undoAdd(r, ride, rid, name, btn) {
    btn.disabled = true;
    try {
      await tapi("DELETE", `/admin/rides/${ride.id}/routes/${rid}`);
      r.added.delete(ride.id);
      let waiting = false; // false: a Workshop open elsewhere already took the copy in
      await workshopCopies((list) => { waiting = list.some((x) => x.rid === rid); return list.filter((x) => x.rid !== rid); });
      addMsg(`Took "${name}" off ${ride.name}.${waiting ? "" : " If a copy is in the Workshop's files, remove it there."}`);
    } catch (e) {
      btn.disabled = false;
      addMsg(`Couldn't undo: ${e.message}`, "bad", btn);
    }
    renderAdd();
  }
})();
