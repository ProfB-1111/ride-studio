/**
 * album-page.js — the photo album page (album.html).
 *
 * The ride's photos and videos one at a time, in time order. The Day menu
 * starts at a day's first one; stepping past its edge goes on into the next or
 * previous day, and the menu follows. Below each: the map centred on where it was
 * taken (ringed), and the elevation profile of that day with the spot marked.
 * ‹ › buttons (or ← → keys) step; the address keeps ?ride=&day=&photo= so a
 * view can be shared or reloaded.
 *
 * "Favorites" in the same menu shows every photo with a vote in a grid instead,
 * most votes first (?show=favorites). The heart under a photo votes for it.
 *
 * Reuses photos.js for listing the Drive folder and placing photos, so the
 * album shows exactly what the map page does.
 */

// photos.js calls these from the map page; the album has its own.
function dayLabel(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(Date.UTC(y, m - 1, d));
}

window.tracker = { ride: null, trail: [], trackData: null };

(function () {
  const A = { api: "", rides: [], days: [], photos: [], i: 0, map: null, ring: null, dots: [], ready: false };
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  // Inside a friend's Ride Studio: less room, and the bar above has Map and the notch.
  if (window.top !== window) document.documentElement.classList.add("framed");

  async function getJson(url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`Couldn't load ${url.split("/").slice(-2).join("/")} (${res.status})`);
    return res.json();
  }

  function message(text) {
    $("stage").innerHTML = "";
    const p = document.createElement("p");
    p.className = "msg";
    p.textContent = text;
    $("stage").appendChild(p);
  }

  // ---------- data ----------

  async function loadAll() {
    const cfg = await window.trackerReady;
    if (cfg.problem) throw new Error("Ride Studio is not connected yet: open the setup guide (guide/)");
    A.api = cfg.workerUrl;
    A.rides = await getJson(`${A.api}/rides`);
    const pick = RideList.pick(A.rides, params.get("ride")); // the same ride as the map
    if (!pick) return message("No rides yet.");
    await loadRide(pick.id);
  }

  async function loadRide(id) {
    const { ride, routes, track, trail, days } = await RideList.load(A.api, id);
    $("ride-name").textContent = ride.name;
    document.title = `${ride.name} · Photo album`;
    $("back-link").href = `./?ride=${encodeURIComponent(ride.id)}`;
    Object.assign(window.tracker, { ride, trackData: track, trail });
    A.routes = routes;
    A.days = days;
    A.colorOf = new Map(A.days.map((d) => [d.key, d.color]));

    // Photos, exactly as the map page places them.
    const folder = ridePhotoFolderId();
    if (!folder) return routeOnly("No photo folder is linked to this ride yet.");
    const files = dedupeFiles(await fetchAllPhotoFiles(folder));
    const sorted = buildSortedTrack(track, trail);
    const zones = [...new Set(track.features.map((f) => f.properties.tz))];
    if (!zones.length) zones.push(Intl.DateTimeFormat().resolvedOptions().timeZone);
    A.photos = [];
    files.forEach((file) => {
      const video = (file.mimeType || "").startsWith("video/");
      const placed = placeFile(file, sorted, zones);
      if (!placed || !inRideWindow(placed.utcMs) || isRemoved(placed.utcMs)) return;
      A.photos.push({
        video, ...photoFields(file),
        utcMs: placed.utcMs, tz: placed.tz, dayKey: Geo.dateKey(placed.utcMs, placed.tz),
        lat: placed.location.lat, lng: placed.location.lng, approximate: placed.location.approximate,
      });
    });
    A.photos.sort((a, b) => a.utcMs - b.utcMs);
    window.tracker.photos = A.photos;
    document.dispatchEvent(new Event("tracker:photos"));
    if (!A.photos.length) return routeOnly("No photos for this ride yet.");

    // Day menu: all days, or one day that has photos.
    const daySel = $("day-select");
    const counts = {};
    A.photos.forEach((p) => (counts[p.dayKey] = (counts[p.dayKey] || 0) + 1));
    daySel.innerHTML = "";
    const all = document.createElement("option");
    all.value = "";
    all.textContent = `All days · ${A.photos.length}`;
    daySel.appendChild(all);
    const fav = document.createElement("option");
    fav.id = "fav-option";
    fav.value = FAVORITES;
    fav.hidden = fav.disabled = true; // until the votes are in
    daySel.appendChild(fav);
    Object.keys(counts).sort().forEach((k) => {
      const o = document.createElement("option");
      o.value = k;
      o.textContent = `${dayLabel(k)} · ${counts[k]}`;
      daySel.appendChild(o);
    });
    daySel.value = counts[params.get("day")] ? params.get("day") : "";
    daySel.addEventListener("change", () => (daySel.value === FAVORITES ? favorites() : open(null)));

    await RideSocial.init(A.api, ride.id);
    if (RideSocial.on && params.get("show") === FAVORITES) {
      A.ready = true;
      drawMapData();
      return favorites();
    }
    const want = A.photos.find((p) => p.id === params.get("photo"));
    open(want);
    A.ready = true;
    drawMapData();
  }

  // ---------- favorites ----------
  const FAVORITES = "favorites";
  let favSig = "";
  function favorites(quiet) {
    $("day-select").value = FAVORITES;
    document.body.classList.add("show-favs");
    $("favs").hidden = false;
    if (!quiet) history.replaceState(null, "", `?${new URLSearchParams({ ride: window.tracker.ride.id, show: FAVORITES })}`);
    const best = RideSocial.ranked(A.photos), sig = best.map((p) => p.id).join(" ");
    $("favs-reel").textContent = RideSocial.reel(window.tracker.ride);
    $("favs-note").textContent = best.length ? "Most votes first. Tap a photo to see it large. " : "No votes yet. Tap the heart under any photo you like. ";
    const all = document.createElement("button");
    all.type = "button";
    all.textContent = best.length ? "See all the photos to vote for more" : "See all the photos";
    all.addEventListener("click", () => { $("day-select").value = ""; open(null); });
    $("favs-note").append(all);
    if (sig === favSig) return;
    favSig = sig;
    $("favs-grid").replaceChildren(...best.map((p) => {
      const cell = document.createElement("div"), b = document.createElement("button"), img = document.createElement("img");
      cell.className = `fav${p.video ? " video" : ""}`;
      b.type = "button";
      b.className = "fav-open";
      b.setAttribute("aria-label", `${p.video ? "Video" : "Photo"}, ${dayLabel(p.dayKey)}: see it large`);
      img.loading = "lazy";
      img.alt = p.name || "";
      retryWhenExpired(img, p, (q) => mediaUrl(q, 800));
      img.src = mediaUrl(p, 800);
      b.append(img);
      b.addEventListener("click", () => {
        history.pushState(null, "", location.href); // the back button returns to the favorites
        $("day-select").value = "";
        open(p);
      });
      cell.append(b, RideSocial.heart(p));
      return cell;
    }));
  }
  window.addEventListener("popstate", () => {
    if (!A.photos.length) return;
    const q = new URLSearchParams(location.search);
    if (q.get("show") === FAVORITES) return favorites(true);
    $("day-select").value = q.get("day") || "";
    open(A.photos.find((p) => p.id === q.get("photo")));
  });
  document.addEventListener("social:changed", (e) => {
    const opt = $("fav-option");
    if (!opt) return;
    opt.hidden = opt.disabled = !RideSocial.on;
    opt.textContent = `♥ Favorites · ${RideSocial.ranked(A.photos).length}`;
    document.querySelector(".nav").classList.toggle("votes-on", RideSocial.on && A.photos.length > 0);
    // A tap in the grid only changes its heart; the order follows with the next news.
    if (document.body.classList.contains("show-favs") && !e.detail.tap) favorites(true);
  });

  // One photo; or else, with all days, the newest (‹ goes back in time), and
  // with one day, its first.
  function open(photo) {
    document.body.classList.remove("show-favs");
    $("favs").hidden = true;
    const day = $("day-select").value;
    A.i = photo ? A.photos.indexOf(photo) : day ? A.photos.findIndex((p) => p.dayKey === day) : A.photos.length - 1;
    show();
  }

  // ---------- viewer ----------

  function show() {
    const p = A.photos[A.i];
    if (!p) return;
    const daySel = $("day-select");
    if (daySel.value && daySel.value !== p.dayKey) daySel.value = p.dayKey; // stepped into another day
    const same = daySel.value ? A.photos.filter((q) => q.dayKey === p.dayKey) : A.photos; // what the count is of
    const stage = $("stage");
    stage.innerHTML = "";
    const big = mediaUrl(p, 1600);
    if (p.video) {
      const v = document.createElement("video");
      v.src = playUrl(p);
      retryWhenExpired(v, p, playUrl);
      v.poster = big;
      v.muted = true; // wind noise; unmute from the controls
      v.controls = true;
      v.playsInline = true;
      v.preload = "metadata";
      v.addEventListener("error", () => {
        if (p.playUrl) return; // iCloud: no Drive player to fall back to
        const f = document.createElement("iframe");
        f.src = `https://drive.google.com/file/d/${encodeURIComponent(p.id)}/preview`;
        f.allow = "autoplay; fullscreen";
        f.allowFullscreen = true;
        f.title = p.name;
        v.replaceWith(f);
      }, { once: true });
      stage.appendChild(v);
    } else {
      const a = document.createElement("a");
      a.href = openUrl(p);
      a.target = "_blank";
      a.rel = "noopener";
      a.title = "Open full size";
      const img = document.createElement("img");
      img.src = big;
      retryWhenExpired(img, p, (q) => mediaUrl(q, 1600));
      img.alt = p.name;
      a.appendChild(img);
      stage.appendChild(a);
    }
    [A.photos[A.i - 1], A.photos[A.i + 1]].forEach((n) => { if (n && !n.video) new Image().src = mediaUrl(n, 1600); });

    const dur = p.video && p.durationMs ? ` · ${fmtDuration(p.durationMs)}` : "";
    $("when").textContent = `${dayLabel(p.dayKey)} · ${photoTimeLabel(p)}${dur}${p.approximate ? " · approximate spot" : ""}`;
    $("count").textContent = `${same.indexOf(p) + 1} / ${same.length}`;
    $("prev").disabled = A.i === 0;
    $("next").disabled = A.i === A.photos.length - 1;
    $("vote").replaceChildren(RideSocial.heart(p, true));
    const q = new URLSearchParams({ ride: window.tracker.ride.id, ...(daySel.value ? { day: daySel.value } : {}), photo: p.id });
    history.replaceState(null, "", `?${q}`);
    followOnMap(p);
    drawProfile(p);
  }

  function step(d) {
    const n = A.i + d;
    if (n < 0 || n >= A.photos.length) return;
    A.i = n;
    show();
  }

  // No photos (yet): still show the ride on the map, its planned route and
  // whatever has been ridden, instead of an empty map.
  function routeOnly(text) {
    message(text);
    A.photos = [];
    A.i = 0;
    A.ready = true;
    drawMapData();
  }

  function fitRide() {
    const b = new google.maps.LatLngBounds();
    let n = 0;
    const add = (c) => { b.extend({ lat: c[1], lng: c[0] }); n++; };
    A.routes.forEach((r) => r.data.features.forEach((f) => {
      const g = f.geometry;
      (g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : []).forEach((c) => c.forEach(add));
    }));
    A.days.forEach((d) => (d.paths || []).forEach((p) => p.coords.forEach(add)));
    if (n) A.map.fitBounds(b, 24);
  }

  // ---------- map ----------

  window.initAlbumMap = function () {
    A.map = new google.maps.Map($("map"), {
      center: { lat: 44, lng: -120 }, zoom: 6, mapTypeId: "terrain",
      streetViewControl: false, fullscreenControl: false, mapTypeControl: false, clickableIcons: false,
    });
    MapNames.above(A.map);
    drawMapData();
  };

  function drawMapData() {
    if (!A.map || !A.ready || A.drawn) return;
    A.drawn = true;
    const ll = (c) => ({ lat: c[1], lng: c[0] });
    A.routes.forEach((r) => r.data.features.forEach((f) => {
      const g = f.geometry;
      const parts = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
      parts.forEach((c) => new google.maps.Polyline({ path: c.map(ll), map: A.map, ...Geo.routeLineOptions(r.role === "alt" ? "alt" : "main", 0.7) }));
    }));
    A.days.forEach((d) => (d.paths || []).forEach((p) => new google.maps.Polyline({ path: p.coords.map(ll), map: A.map, strokeColor: d.color, strokeWeight: 3.5, strokeOpacity: 0.95, zIndex: 3 })));
    A.photos.forEach((p) => {
      const m = new google.maps.Marker({
        position: { lat: p.lat, lng: p.lng }, map: A.map, zIndex: 10, title: `${dayLabel(p.dayKey)} ${photoTimeLabel(p)}`,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 5, fillColor: "#ffffff", fillOpacity: 1, strokeColor: A.colorOf.get(p.dayKey) || "#888", strokeWeight: 3 },
      });
      m.addListener("click", () => open(p));
    });
    if (A.photos[A.i]) followOnMap(A.photos[A.i]);
    else fitRide();
  }

  function followOnMap(p) {
    if (!A.map) return;
    if (!A.ring) {
      A.ring = new google.maps.Marker({
        map: A.map, clickable: false, zIndex: 60,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 13, fillColor: "#ff6a00", fillOpacity: 0.25, strokeColor: "#ff6a00", strokeWeight: 4 },
      });
    }
    A.ring.setPosition({ lat: p.lat, lng: p.lng });
    if ((A.map.getZoom() || 0) < 11) A.map.setZoom(12);
    A.map.panTo({ lat: p.lat, lng: p.lng });
  }

  // ---------- profile of the photo's day ----------

  function drawProfile(p) {
    const svg = $("pf");
    const W = svg.clientWidth || 360, H = svg.clientHeight || 110;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const pts = (A.days.ridden || []).filter((r) => r.key === p.dayKey && r.e != null);
    if (pts.length < 2) {
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" class="pf-axis">No elevation for this day</text>`;
      $("pf-title").textContent = dayLabel(p.dayKey);
      $("pf-stats").textContent = "";
      return;
    }
    const m0 = pts[0].m, m1 = Math.max(pts[pts.length - 1].m, m0 + 1);
    const es = pts.map((q) => q.e);
    let e0 = Math.min(...es), e1 = Math.max(...es);
    const pad = Math.max(15, (e1 - e0) * 0.12);
    e0 -= pad; e1 += pad;
    const L = 42, R = 8, T = 8, B = 16;
    const X = (m) => L + ((m - m0) / (m1 - m0)) * (W - L - R);
    const Y = (e) => T + (1 - (e - e0) / (e1 - e0)) * (H - T - B);
    const col = A.colorOf.get(p.dayKey) || "#4a90e2";
    const step = Math.max(1, Math.floor(pts.length / (W * 1.5)));
    const thin = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    const line = thin.map((q, i) => `${i ? "L" : "M"}${X(q.m).toFixed(1)},${Y(q.e).toFixed(1)}`).join("");
    let out = "";
    const niceStep = (range, n) => { const raw = Math.max(range, 1e-6) / n, mag = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw); };
    const eS = niceStep(Units.elev(e1) - Units.elev(e0), 3);
    for (let v = Math.ceil(Units.elev(e0) / eS) * eS; v <= Units.elev(e1); v += eS) {
      const y = Y(Units.metric ? v : v / 3.28084);
      out += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" class="pf-grid"/><text x="${L - 5}" y="${y + 3}" text-anchor="end" class="pf-axis">${(Math.round(v) || 0).toLocaleString("en-US")}</text>`;
    }
    const dS = niceStep(Units.dist(m1 - m0), Math.max(3, Math.floor(W / 90)));
    for (let v = 0; v <= Units.dist(m1 - m0) + 1e-9; v += dS) {
      const m = m0 + (Units.metric ? v * 1000 : v * 1609.344);
      out += `<text x="${X(m)}" y="${H - 3}" text-anchor="middle" class="pf-axis">${+v.toFixed(1)}</text>`;
    }
    out += `<path d="${line}L${X(thin[thin.length - 1].m)},${H - B}L${X(thin[0].m)},${H - B}Z" fill="${col}" fill-opacity="0.22"/><path d="${line}" fill="none" stroke="${col}" stroke-width="2.5"/>`;
    // The photo's spot: the ridden point nearest its time.
    const near = pts.reduce((best, q) => (Math.abs(q.t - p.utcMs) < Math.abs(best.t - p.utcMs) ? q : best), pts[0]);
    const x = X(near.m);
    out += `<line x1="${x}" x2="${x}" y1="${T}" y2="${H - B}" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="3 2"/><circle cx="${x}" cy="${Y(near.e)}" r="6" fill="#ffffff" stroke="#14181a" stroke-width="2.5"/>`;
    svg.innerHTML = out;
    $("pf-title").textContent = `${dayLabel(p.dayKey)} · ${Units.fmtDist(m1 - m0)} ridden`;
    $("pf-stats").textContent = `here: ${Units.fmtDist(near.m - m0)} into the day · ${Units.fmtElev(near.e)}`;
  }

  // ---------- the bar between the photo and the map + profile ----------
  // Phone: up and down; the map gives up its room first, then the profile, down
  // to nothing but the photo. Computer: left and right. Each keeps its own size
  // on this device; double-tap goes back to the page's own.
  function initSplit() {
    const bar = $("asplit"), lay = document.querySelector(".alayout"), stage = $("stage");
    const body = $("wbody"), where = document.querySelector(".where"), viewer = document.querySelector(".viewer"), prof = document.querySelector(".profile");
    const MIN_PHOTO = 120, MIN_MAP = 60, MIN_SIDE = 260;
    const wideQ = matchMedia("(min-width: 900px)");
    const wide = () => wideQ.matches;
    const key = () => (wide() ? "album.split.wide" : "album.split");
    const box = (el) => el.getBoundingClientRect();
    // The size of map + profile: its width on a computer, its height on a phone.
    const size = () => (wide() ? box(where).width : box(body).height);
    const room = () => (wide() ? box(where).width + box(viewer).width : box(body).height + box(stage).height);
    let share = null; // map + profile's share of the room; null = the page's own sizes
    const load = () => {
      share = null;
      try { const v = parseFloat(localStorage.getItem(key())); if (v >= 0 && v < 1) share = v; } catch (e) { /* fine */ }
    };
    const set = (px) => {
      const t = room();
      const max = Math.max(0, t - (wide() ? 400 : MIN_PHOTO));
      px = Math.min(max, Math.max(wide() ? MIN_SIDE : 0, px));
      lay.style.setProperty("--al-where", `${Math.round(px)}px`);
      lay.classList.add("sized");
    };
    // Phone: never leave half a profile or a sliver of map.
    const settle = () => {
      if (wide()) return;
      const p = box(prof).height, s = size();
      if (s < p / 2) set(0);
      else if (s < p + MIN_MAP / 2) set(p);
      else if (s < p + MIN_MAP) set(p + MIN_MAP);
    };
    const plain = () => { lay.classList.remove("sized"); lay.style.removeProperty("--al-where"); };
    // Phone. A short screen (an iPhone, most of all showing this inside a friend's
    // Ride Studio) gets a lower profile. And until the bar is dragged, the photo is
    // at least nearly as wide as the screen (an ordinary landscape one): the map
    // makes room first, then the profile.
    const fitPhone = () => {
      const usual = size();
      set(0); // only now is the stage the whole room: before, too much may stick out below
      const rest = room() - box(stage).width * 0.7;
      lay.classList.toggle("short", rest < usual);
      if (share != null) { set(room() * share); return settle(); }
      const p = box(prof).height;
      if (rest >= usual) plain();
      else if (rest >= p + 50) set(rest);
      else if (rest >= p) set(p);
    };
    const apply = () => {
      plain();
      lay.classList.remove("short");
      if (!wide()) return fitPhone();
      if (share != null) set(room() * share);
    };
    const save = () => {
      share = size() / room();
      try { localStorage.setItem(key(), share.toFixed(3)); } catch (e) { /* fine */ }
    };
    // The map keeps its middle; one that was put away comes back on the photo.
    const mapNow = () => ({ c: A.map?.getCenter?.(), gone: $("map").clientHeight < 1 });
    const mapAfter = (was) => requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!A.map || $("map").clientHeight < 1) return;
      if (was.gone && A.photos[A.i]) followOnMap(A.photos[A.i]);
      else if (was.c) A.map.setCenter(was.c);
    }));
    // The free map (Leaflet) has to be told its new size; Google sees it itself.
    new ResizeObserver(() => A.map?.l?.invalidateSize?.({ animate: false })).observe($("map"));
    let drag = null;
    bar.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.classList.add("drag");
      drag = { at: wide() ? e.clientX : e.clientY, size: size(), map: mapNow(), moved: false };
    });
    bar.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const d = (wide() ? e.clientX : e.clientY) - drag.at;
      if (!drag.moved && Math.abs(d) < 3) return;
      drag.moved = true;
      set(drag.size - d);
    });
    const end = () => {
      if (!drag) return;
      const was = drag;
      drag = null;
      bar.classList.remove("drag");
      if (!was.moved) return; // only a tap
      settle();
      save();
      mapAfter(was.map);
    };
    bar.addEventListener("pointerup", end);
    bar.addEventListener("pointercancel", end);
    bar.addEventListener("keydown", (e) => {
      const d = (wide() ? { ArrowLeft: 24, ArrowRight: -24 } : { ArrowUp: 24, ArrowDown: -24, PageUp: 96, PageDown: -96 })[e.key];
      if (!d) return;
      e.preventDefault();
      e.stopPropagation(); // ← → would step the photos
      const was = mapNow();
      set(size() + d);
      save();
      mapAfter(was);
    });
    bar.addEventListener("dblclick", () => {
      const was = mapNow();
      try { localStorage.removeItem(key()); } catch (e) { /* fine */ }
      share = null;
      apply();
      mapAfter(was);
    });
    const mode = () => { bar.setAttribute("aria-orientation", wide() ? "vertical" : "horizontal"); load(); apply(); };
    wideQ.addEventListener("change", mode);
    // Turning the phone, or the tab bar, Feedback button or captions arriving:
    // same share again.
    let rz = 0;
    const again = () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { if (!drag) apply(); }); };
    const ro = new ResizeObserver(again);
    [lay, document.querySelector(".nav"), prof].forEach((el) => ro.observe(el));
    mode();
  }

  // ---------- start ----------

  document.addEventListener("DOMContentLoaded", () => {
    initSplit();
    $("prev").addEventListener("click", () => step(-1));
    $("next").addEventListener("click", () => step(1));
    document.addEventListener("keydown", (e) => {
      if (e.target.closest?.("select, input") || document.body.classList.contains("show-favs")) return;
      if (e.key === "ArrowLeft") step(-1);
      if (e.key === "ArrowRight") step(1);
    });
    document.addEventListener("tracker:units-changed", () => A.photos[A.i] && drawProfile(A.photos[A.i]));
    new ResizeObserver(() => A.photos[A.i] && drawProfile(A.photos[A.i])).observe($("pf"));
    loadAll().catch((err) => { console.error(err); message(err.message); });
  });
})();
