/**
 * routes-page.js — Route workshop (routes.html).
 *
 * Load several GPX / KML / GeoJSON route or track files onto a Google map to
 * see how they join: ends that nearly meet are linked with a dashed line and
 * the gap distance, and stretches where two files run over the same ground
 * are shaded red (listed under Overlaps). Select a file to edit it: tap its
 * line to set A (and B), then delete before/after A, delete or keep A–B, or
 * split at A; reverse its direction; undo. Download the result as GPX.
 * Files stay in this browser only (IndexedDB), nothing is uploaded.
 */
(function () {
  const COLORS = ["#1e4fb4", "#e6194b", "#009e8e", "#ff9f00", "#7b2ff7", "#d6007c", "#3d8f2b", "#8a5a00"];
  const JOIN_MAX_M = 5000;      // ends closer than this are drawn as a join
  const OVERLAP_M = 25;         // closer than this counts as the same ground
  const OVERLAP_MIN_M = 150;    // shorter shared stretches are ignored
  const TAP_PX = 30;            // a tap this close to the selected line picks a point
  const W = { files: [], sel: null, a: null, b: null, map: null, objs: [], overlays: [], seq: 1, exports: {} };
  // Files per ride: the Ride picker at the top shows that ride's files plus
  // any not on a ride yet ("All rides" shows every file). Files added while a
  // ride is picked belong to it.
  const curRide = () => (document.getElementById("send-ride")?.value || "");
  const allRides = () => !!document.getElementById("all-rides")?.checked;
  const inRide = (f) => allRides() || !curRide() || !f.ride || f.ride === curRide();
  const on = (f) => f.visible && inRide(f);
  const rideName = (id) => (T.rides.find((r) => r.id === id)?.name) || "";
  const poiOn = (q) => { const f = W.files.find((x) => x.id === q.fileId); return !f || inRide(f); };
  const $ = (id) => document.getElementById(id);

  // ---------- geometry ----------

  function distM(a, b) {
    const R = 6371008.8, rad = Math.PI / 180;
    const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const lengthOf = (pts) => pts.reduce((s, p, i) => (i ? s + distM(pts[i - 1], p) : 0), 0);
  const fileLength = (f) => f.parts.reduce((s, p) => s + lengthOf(p), 0);
  const fmt = (m) => Units.fmtDist(m);
  const fmtGap = (m) => (m < 1000 ? `${Math.round(Units.metric ? m : m * 3.28084).toLocaleString("en-US")} ${Units.metric ? "m" : "ft"}` : fmt(m));

  function toast(msg, ms = 2600, undo) {
    const t = $("toast");
    t.textContent = msg;
    if (undo) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Undo";
      b.style.cssText = "margin-left:10px;min-height:30px;padding:2px 10px";
      b.addEventListener("click", () => { t.hidden = true; undo(); });
      t.appendChild(b);
    }
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.hidden = true), ms);
  }

  // ---------- storage (this browser only) ----------

  function db() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("route-workshop", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  // Each file belongs to a ride (f.ride, the ride's id) or to none yet.
  const packFiles = () => W.files.map(({ id, name, color, partColors, visible, parts, notesOnly, ride }) => ({ id, name, color, partColors, visible, parts, ...(notesOnly ? { notesOnly } : {}), ...(ride ? { ride } : {}) }));
  async function save() {
    try {
      const d = await db();
      const t = d.transaction("kv", "readwrite");
      const tx = t.objectStore("kv");
      tx.put(packFiles(), "files");
      tx.put(W.pois || [], "pois");
      // resolves once it's written (the POI card's Save button waits for this)
      await new Promise((res) => { t.oncomplete = t.onerror = t.onabort = res; });
    } catch (e) { /* private mode: works for this visit only */ }
  }
  async function restore() {
    try {
      const d = await db();
      const files = await new Promise((res) => {
        const r = d.transaction("kv").objectStore("kv").get("files");
        r.onsuccess = () => res(r.result || []);
        r.onerror = () => res([]);
      });
      W.files = files.map((f) => ({ ...f, history: [] }));
      W.files.forEach(ensurePartColors);
      W.seq = Math.max(1, ...W.files.map((f) => f.id + 1));
      W.pois = await new Promise((res) => {
        const r = d.transaction("kv").objectStore("kv").get("pois");
        r.onsuccess = () => res(r.result || []);
        r.onerror = () => res([]);
      });
      W.pois.forEach((q) => { if (q.fileId === undefined) q.fileId = nearestFileId(q); });
    } catch (e) { W.files = []; }
  }

  // Routes added to a ride on the Go page wait in "from-go": the Workshop takes
  // them in itself, so one that's already open never saves over them.
  async function takeFromGo() {
    let got = [];
    try {
      const d = await db();
      got = await new Promise((res) => {
        const s = d.transaction("kv", "readwrite").objectStore("kv"), r = s.get("from-go");
        r.onsuccess = () => { if (r.result) s.delete("from-go"); res(r.result || []); };
        r.onerror = () => res([]);
      });
    } catch (e) { /* private mode */ }
    if (!got.length) return;
    got.forEach(({ name, ride, parts }) => {
      const id = W.seq++;
      const f = { id, name, color: COLORS[(id - 1) % COLORS.length], visible: true, parts, history: [], ride };
      ensurePartColors(f);
      W.files.push(f);
    });
    await save();
    rideFacts();
    renderAll(false);
  }

  // ---------- loading files ----------

  async function addFiles(list) {
    for (const file of list) {
      try {
        const text = await file.text();
        let geo;
        try { geo = Geo.parseRoute(text, file.name); }
        catch (e) { if (/<wpt\b/i.test(text)) geo = { features: [] }; else throw e; } // waypoints only: a notes file
        const parts = [];
        geo.features.forEach((f) => {
          const g = f.geometry || {};
          if (g.type === "LineString") parts.push(g.coordinates);
          if (g.type === "MultiLineString") g.coordinates.forEach((c) => parts.push(c));
        });
        const usable = parts.filter((p) => p.length > 1);
        // Waypoints only (e.g. a notes file downloaded earlier): a notes file.
        const notesOnly = !usable.length && /<wpt\b/i.test(text);
        if (!usable.length && !notesOnly) throw new Error("no route or track lines (or waypoints) in it");
        const id = W.seq++;
        const nf = { id, name: file.name, color: COLORS[(id - 1) % COLORS.length], visible: true, parts: usable, history: [], ...(notesOnly ? { notesOnly: true } : {}), ...(curRide() ? { ride: curRide() } : {}) };
        importWaypoints(text, id);
        ensurePartColors(nf);
        W.files.push(nf);
      } catch (err) {
        toast(`${file.name}: ${err.message}`, 5000);
      }
    }
    save();
    renderAll(true);
  }

  // A notes file: no line, just a home for notes (waypoints) you add, so they
  // can be downloaded as "Notes only" without touching any route.
  function addNotesFile() {
    const id = W.seq++;
    const used = new Set(W.files.map((f) => baseName(f)));
    let n = 1;
    while (used.has(`POIs_${n}`)) n++;
    const f = { id, name: `POIs_${n}.gpx`, color: COLORS[(id - 1) % COLORS.length], visible: true, parts: [], history: [], notesOnly: true, ...(curRide() ? { ride: curRide() } : {}) };
    W.files.push(f);
    save();
    return f;
  }
  function newNotesFile() {
    const f = addNotesFile();
    select(f.id);
    toast(`${baseName(f)} is ready: right-click the map (long-press on a phone) to add POIs to it`, 6000);
  }
  // Where a POI far from every route goes: this ride's POI file (made if needed).
  const poiFile = () => W.files.find((f) => f.notesOnly && (f.ride || "") === curRide()) || addNotesFile();

  // ---------- drawing ----------

  function clearMap() {
    W.objs.forEach((o) => o.setMap(null));
    W.objs = [];
  }

  function renderAll(fit) {
    renderList();
    if (!W.map) return;
    clearMap();
    const ll = (c) => ({ lat: c[1], lng: c[0] });
    const shown = W.files.filter((f) => on(f));
    const overlaps = findOverlaps(shown);

    // Overlapping stretches under everything, red.
    overlaps.forEach((o) => W.objs.push(new google.maps.Polyline({ map: W.map, path: o.coords.map(ll), strokeColor: "#e0675a", strokeOpacity: 0.55, strokeWeight: 12, zIndex: 1, clickable: false })));

    shown.forEach((f) => {
      const isSel = W.sel === f.id;
      f.parts.forEach((part, pi) => {
        const pc = partColor(f, pi);
        const line = new google.maps.Polyline({ map: W.map, path: part.map(ll), strokeColor: pc, strokeOpacity: W.sel && !isSel ? 0.55 : 0.95, strokeWeight: isSel ? 5 : 3.5, zIndex: isSel ? 4 : 3 });
        line.addListener("click", (e) => (W.adding ? placePoi(e.latLng) : onLineClick(f, e.latLng)));
        line.addListener("contextmenu", (e) => quickPoi(e));
        W.objs.push(line);
        // Start: green dot; finish: checkered flag (shows which way it's drawn).
        const ic = Geo.startFinishIcons(isSel ? 1 : 0.8);
        [[part[0], false], [part[part.length - 1], true]].forEach(([c, end]) => W.objs.push(new google.maps.Marker({
          map: W.map, position: ll(c), zIndex: end ? 7 : 6, clickable: false, opacity: W.sel && !isSel ? 0.6 : 1,
          title: `${f.name}${f.parts.length > 1 ? ` (part ${pi + 1})` : ""}: ${end ? "finish" : "start"}`,
          icon: end ? ic.finish : ic.start,
        })));
      });
    });

    // Joins: each end to the nearest end of another part, if close.
    joins(shown).forEach((j) => {
      W.objs.push(new google.maps.Polyline({
        map: W.map, path: [ll(j.a), ll(j.b)], strokeOpacity: 0, zIndex: 5, clickable: false,
        icons: [{ icon: { path: "M 0,-1 0,1", strokeColor: "#ffffff", strokeOpacity: 1, strokeWeight: 2, scale: 3 }, offset: "0", repeat: "10px" }],
      }));
      if (j.d > 15) W.objs.push(new google.maps.Marker({
        map: W.map, position: ll([(j.a[0] + j.b[0]) / 2, (j.a[1] + j.b[1]) / 2]), zIndex: 7, clickable: false,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 0 },
        label: { text: `gap ${fmtGap(j.d)}`, color: "#ffffff", fontSize: "12px", fontWeight: "700" },
      }));
    });

    // Parts of the selected file: numbered at their starts; the chosen one stands out.
    const sf = W.files.find((x) => x.id === W.sel);
    if (sf && sf.parts.length > 1) {
      sf.parts.forEach((p, pi) => {
        W.objs.push(new google.maps.Marker({
          map: W.map, position: ll(p[0]), zIndex: 8, clickable: false,
          label: { text: String(pi + 1), color: "#ffffff", fontWeight: "700", fontSize: "12px" },
          icon: { path: google.maps.SymbolPath.CIRCLE, scale: 10, fillColor: partColor(sf, pi), fillOpacity: 1, strokeColor: "#ffffff", strokeWeight: 2 },
        }));
        if (W.part === pi) W.objs.push(new google.maps.Polyline({ map: W.map, path: p.map(ll), strokeColor: "#ffffff", strokeOpacity: 0.9, strokeWeight: 9, zIndex: 3, clickable: false }));
      });
    }

    // A / B on the selected file, and the stretch between them.
    const f = W.files.find((x) => x.id === W.sel);
    if (f && W.a) {
      if (W.b && W.b.part === W.a.part) {
        const [i, j] = [Math.min(W.a.idx, W.b.idx), Math.max(W.a.idx, W.b.idx)];
        W.objs.push(new google.maps.Polyline({ map: W.map, path: f.parts[W.a.part].slice(i, j + 1).map(ll), strokeColor: "#ff6a00", strokeWeight: 8, strokeOpacity: 0.9, zIndex: 8, clickable: false }));
      }
      [["A", W.a], ["B", W.b]].forEach(([label, p]) => p && W.objs.push(new google.maps.Marker({
        map: W.map, position: ll(f.parts[p.part][p.idx]), zIndex: 9, clickable: false,
        label: { text: label, color: "#ffffff", fontWeight: "700" },
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 11, fillColor: label === "A" ? "#ff6a00" : "#b4235a", fillOpacity: 1, strokeColor: "#ffffff", strokeWeight: 2 },
      })));
    }

    renderOverlaps(overlaps);
    renderEdit();
    renderDash();
    renderPois();
    renderProfile();
    if (fit) fitTo(shown);
  }

  function fitTo(files) {
    const b = new google.maps.LatLngBounds();
    let n = 0;
    files.forEach((f) => f.parts.forEach((p) => p.forEach((c, i) => { if (i % 10 === 0 || i === p.length - 1) { b.extend({ lat: c[1], lng: c[0] }); n++; } })));
    if (n) W.map.fitBounds(b, 40);
    return n > 0;
  }

  // Where the map opens: the picked ride's main route (as sent to its Public
  // Map), else its alternates, else this device's files for it. Files on no
  // ride show with every ride, so they only count when there's nothing else.
  function fitRide() {
    if (!W.map) return;
    const id = curRide();
    if (id && T.view?.id === id && fitTo(T.view.files)) return;
    if (id && fitTo(W.files.filter((f) => f.ride === id))) return;
    fitTo(W.files.filter(on));
  }
  async function focusRide(opening) {
    const ride = T.ride;
    if (!ride) return;
    const all = ride.routes || [], mains = all.filter((x) => x.role === "main");
    const got = await Promise.all((mains.length ? mains : all).map((x) => tapi("GET", `/rides/${encodeURIComponent(ride.id)}/routes/${encodeURIComponent(x.id)}`).catch(() => null)));
    if (curRide() !== ride.id) return; // another ride was picked meanwhile
    const parts = got.flatMap((g) => g?.features || []).flatMap(({ geometry: g }) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : []));
    T.view = { id: ride.id, files: [{ parts }] };
    if (!(opening && W.touched)) fitRide(); // already moving the map: leave it there
  }

  // Ends within JOIN_MAX_M of another part's end (each end once, nearest).
  function joins(files) {
    const ends = [];
    files.forEach((f) => f.parts.forEach((p, pi) => {
      ends.push({ f: f.id, pi, c: p[0] });
      ends.push({ f: f.id, pi, c: p[p.length - 1] });
    }));
    const out = [], seen = new Set();
    ends.forEach((e, i) => {
      let best = null;
      ends.forEach((o, k) => {
        if (k === i || (o.f === e.f && o.pi === e.pi)) return;
        const d = distM(e.c, o.c);
        if (d <= JOIN_MAX_M && (!best || d < best.d)) best = { d, k };
      });
      if (!best) return;
      const key = [Math.min(i, best.k), Math.max(i, best.k)].join("-");
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ a: e.c, b: ends[best.k].c, d: best.d });
    });
    return out;
  }

  // ---------- overlaps ----------

  // Every ~20 m along each part, remembering which point it came from.
  function samples(f) {
    const out = [];
    f.parts.forEach((p, pi) => {
      for (let i = 0; i < p.length - 1; i++) {
        const n = Math.max(1, Math.ceil(distM(p[i], p[i + 1]) / 20));
        for (let k = 0; k < n; k++) {
          const t = k / n;
          out.push({ c: [p[i][0] + (p[i + 1][0] - p[i][0]) * t, p[i][1] + (p[i + 1][1] - p[i][1]) * t], pi, seg: i, t });
        }
      }
      out.push({ c: p[p.length - 1], pi, seg: p.length - 2, t: 1 });
    });
    return out;
  }

  // Stretches of file G lying within OVERLAP_M of file F, for every pair.
  // Stretches of one part lying within OVERLAP_M of another part, for every
  // pair of parts: across files, and between parts of the same file (e.g. a
  // GPX holding both a route and a track of the same road).
  function findOverlaps(files) {
    const CELL = 0.0004;
    const units = [];
    files.forEach((f) => {
      const s = samples(f);
      f.parts.forEach((_, pi) => {
        const own = s.filter((q) => q.pi === pi);
        const g = new Map();
        own.forEach((q) => {
          const k = `${Math.floor(q.c[0] / CELL)},${Math.floor(q.c[1] / CELL)}`;
          if (!g.has(k)) g.set(k, []);
          g.get(k).push(q.c);
        });
        units.push({ f, pi, s: own, g });
      });
    });
    const near = (g, c) => {
      const cx = Math.floor(c[0] / CELL), cy = Math.floor(c[1] / CELL);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const o of g.get(`${cx + dx},${cy + dy}`) || []) if (distM(c, o) <= OVERLAP_M) return true;
      }
      return false;
    };
    const out = [];
    units.forEach((G) => units.forEach((F) => {
      if (F === G) return;
      let run = null;
      const flush = () => {
        if (run && run.len >= OVERLAP_MIN_M) out.push(run);
        run = null;
      };
      G.s.forEach((q) => {
        if (near(F.g, q.c)) {
          if (!run) run = { file: G.f.id, other: F.f.id, pi: G.pi, otherPi: F.pi, from: q, to: q, len: 0, coords: [q.c] };
          else { run.len += distM(run.coords[run.coords.length - 1], q.c); run.coords.push(q.c); run.to = q; }
        } else flush();
      });
      flush();
    }));
    return out;
  }

  // ---------- list + panels ----------

  // The list below the map is rebuilt after most changes. Keep its place:
  // note where a card (the one being worked on, or the top one in view) sits
  // before, and put it back there after, now and once the page has settled.
  let placeDepth = 0, broughtAt = 0, placeGen = 0;
  const touched = { el: null, at: 0 }; // what was last tapped in the list
  document.addEventListener("pointerdown", (e) => { if (e.target.closest?.(".panel")) Object.assign(touched, { el: e.target, at: Date.now() }); }, true);
  // The rider's own scrolling (finger, wheel, keys) is never undone.
  let scrolledAt = 0;
  ["touchmove", "wheel", "keydown"].forEach((ev) => document.addEventListener(ev, () => { scrolledAt = Date.now(); }, { capture: true, passive: true }));
  // Scroll a card into view on purpose (keepPlace leaves that alone).
  const bring = (el, o) => { if (!el) return; broughtAt = Date.now(); el.scrollIntoView(o); };
  function keepPlace(fn, args) {
    if (placeDepth) return fn(...args);
    const panel = document.querySelector(".panel");
    if (!panel) return fn(...args);
    const keyOf = (el) => (el.dataset?.id != null ? `.${el.classList[0]}[data-id="${CSS.escape(el.dataset.id)}"]` : el.id ? `#${CSS.escape(el.id)}` : null);
    const pick = () => {
      const hit = Date.now() - touched.at < 3000 && touched.el?.isConnected ? touched.el : null;
      const act = hit || document.activeElement;
      const own = act && panel.contains(act) ? act.closest(".poi[data-id], .file[data-id]") || (act.id ? act : null) : null;
      if (own && keyOf(own)) return own;
      const top = Math.max(panel.getBoundingClientRect().top, 0);
      for (const sel of [".file[data-id], .poi[data-id]", "[id]"]) { // cards first
        for (const el of panel.querySelectorAll(sel)) {
          const r = el.getBoundingClientRect();
          if (r.height && r.bottom > top && keyOf(el)) return el;
        }
      }
      return null;
    };
    const a = pick();
    const key = a && keyOf(a), y = a ? a.getBoundingClientRect().top : 0;
    const top0 = panel.scrollTop;
    placeDepth++;
    let out;
    try { out = fn(...args); } finally { placeDepth--; }
    const back = () => {
      const el = key && panel.querySelector(key);
      if (!el) { panel.scrollTop = top0; return; }
      const d = el.getBoundingClientRect().top - y;
      if (Math.abs(d) < 1) return;
      if (panel.scrollHeight > panel.clientHeight + 1) panel.scrollTop += d;
      else if (document.scrollingElement) document.scrollingElement.scrollTop += d;
    };
    back();
    // Again once the page settles (a phone can still jump after a list
    // closes), unless the rider scrolled since or a card was brought into
    // view on purpose (e.g. "Show").
    const t0 = Date.now(), gen = ++placeGen; // only the latest rebuild puts it back
    const later = () => { if (gen === placeGen && broughtAt < t0 - 1500 && scrolledAt < t0) back(); };
    requestAnimationFrame(later);
    setTimeout(later, 250);
    setTimeout(later, 600);
    return out;
  }

  function renderList(...a) { return keepPlace(renderListNow, a); }
  function renderListNow() {
    const box = $("files");
    box.textContent = "";
    $("intro").hidden = W.files.length > 0;
    if (!W.files.length) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = "No files yet.";
      box.appendChild(p);
    }
    W.files.filter(inRide).forEach((f) => {
      const row = document.createElement("div");
      row.className = "file" + (W.sel === f.id ? " sel" : "");
      row.dataset.id = f.id;
      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = "sw";
      sw.style.background = f.color;
      sw.title = "Change colour";
      sw.setAttribute("aria-label", `Change colour of ${f.name}`);
      sw.addEventListener("click", () => { W.palette = W.palette === f.id ? null : f.id; renderList(); });
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "pick";
      const nm = document.createElement("span");
      nm.className = "nm";
      nm.textContent = f.name;
      const sub = document.createElement("span");
      sub.className = "sub";
      const pts = f.parts.reduce((s, p) => s + p.length, 0);
      if (f.notesOnly) { const n = W.pois.filter((q) => q.fileId === f.id).length; sub.textContent = `POI file · ${n} POI${n === 1 ? "" : "s"}${W.sel === f.id ? " · adding POIs" : " · tap to add POIs"}`; }
      else sub.textContent = `${fmt(fileLength(f))} · ${pts.toLocaleString("en-US")} points${f.parts.length > 1 ? ` · ${f.parts.length} parts` : ""}${W.sel === f.id ? " · editing" : " · tap to edit"}`;
      pick.append(nm, sub);
      if (allRides() || (f.ride && !rideName(f.ride))) { const tg = document.createElement("span"); tg.className = "sub tag-ride"; tg.textContent = f.ride ? `Ride: ${rideName(f.ride) || "deleted ride"}` : "Not on a ride yet"; pick.append(tg); }
      pick.addEventListener("click", () => select(W.sel === f.id ? null : f.id));
      let toRide = null;
      if (curRide() && f.ride !== curRide() && (!f.ride || allRides())) {
        toRide = document.createElement("button");
        toRide.type = "button";
        toRide.className = "to-ride";
        toRide.textContent = "+ Ride";
        toRide.title = `Put ${f.name} on ${rideName(curRide()) || "this ride"}`;
        toRide.addEventListener("click", () => { f.ride = curRide(); save(); renderAll(false); toast(`${f.name} is on ${rideName(f.ride) || "this ride"} now`); });
      }
      const vis = document.createElement("input");
      vis.type = "checkbox";
      vis.checked = f.visible;
      vis.title = "Show on the map";
      vis.addEventListener("change", () => {
        f.visible = vis.checked;
        save();
        if (!f.visible && W.sel === f.id) select(null); // hidden: stop editing it
        else renderAll(false);
      });
      const x = document.createElement("button");
      x.type = "button";
      x.className = "x";
      x.textContent = "✕";
      x.title = "Remove from the workshop";
      x.addEventListener("click", () => {
        if (x.dataset.armed !== "1") { x.dataset.armed = "1"; x.textContent = "Remove?"; setTimeout(() => { x.dataset.armed = ""; x.textContent = "✕"; }, 2500); return; }
        const at = W.files.indexOf(f);
        const notes = W.pois.filter((q) => q.fileId === f.id);
        W.files = W.files.filter((o) => o !== f);
        W.pois = W.pois.filter((q) => q.fileId !== f.id);
        if (W.sel === f.id) select(null);
        save();
        renderAll(false);
        if (notes.length) toast(`Removed ${f.name} and its ${notes.length} POI${notes.length > 1 ? "s" : ""}`, 6000, () => { W.files.splice(at, 0, f); W.pois.push(...notes); save(); renderAll(false); });
      });
      row.append(...[sw, pick, toRide, vis, x].filter(Boolean));
      box.appendChild(row);
      if (W.palette === f.id) box.appendChild(palette(f.color, (c) => setColor(f, c, true)));
    });
    const checked = W.files.filter((f) => on(f));
    $("btn-export-sel").disabled = !checked.length;
    const kind = { route: "route", notes: "notes" }[fmtNow()] || "track";
    if (kind === "notes") {
      $("btn-export-sel").textContent = checked.length === 1 ? `${baseName(checked[0])}'s POIs` : "Each checked file's POIs";
      $("btn-export-all").textContent = "Checked files' POIs in one .gpx";
    } else {
      $("btn-export-sel").textContent = checked.length === 1 ? `${baseName(checked[0])} as a ${kind}` : `Each checked file as a ${kind}`;
      $("btn-export-all").textContent = `Checked files in one ${kind} .gpx`;
    }
    renderFmtInfo();
    fillNotes();
    $("btn-export-all").disabled = checked.length < 2;
    if (typeof updateSendButtons === "function" && $("send-target").options.length) updateSendButtons();
    if (typeof T !== "undefined" && T.ride) rideFacts(); // file count under the ride picker
  }

  // Colour choices for a file: a few strong colours that read on every map
  // style, plus any colour from the device's own picker.
  const PALETTE = ["#1e4fb4", "#00a3e0", "#009e8e", "#3d8f2b", "#9acd32", "#ffd400", "#ff9f00", "#e6194b", "#d6007c", "#7b2ff7", "#8a5a00", "#ffffff", "#111111"];
  // Parts of one file get their own colours so they're easy to tell apart.
  const AUTO = PALETTE.filter((c) => c !== "#ffffff" && c !== "#111111");
  function partColor(f, pi) {
    return (f.parts.length > 1 && f.partColors && f.partColors[pi]) || f.color;
  }
  function ensurePartColors(f) {
    if (f.parts.length < 2) { delete f.partColors; return; }
    const cols = f.parts.map((_, i) => (f.partColors && f.partColors[i]) || null);
    if (!cols[0]) cols[0] = f.color;
    const used = new Set(cols.filter(Boolean).map((c) => c.toLowerCase()));
    let k = AUTO.indexOf(String(f.color).toLowerCase()) + 1;
    cols.forEach((c, i) => {
      if (c) return;
      let pick = null;
      for (let n = 0; n < AUTO.length && !pick; n++) { const cand = AUTO[(k + n) % AUTO.length]; if (!used.has(cand)) pick = cand; }
      pick = pick || AUTO[(k + i) % AUTO.length];
      k = AUTO.indexOf(pick) + 1;
      used.add(pick);
      cols[i] = pick;
    });
    f.partColors = cols;
  }
  function setColor(f, c, done) {
    if (f.partColors && f.partColors[0] === f.color) f.partColors[0] = c;
    f.color = c;
    if (done) W.palette = null;
    save();
    renderAll(false);
  }
  function setPartColor(f, pi, c) {
    ensurePartColors(f);
    f.partColors[pi] = c;
    W.partPal = null;
    save();
    renderAll(false);
  }
  function palette(current, pick) {
    const pal = document.createElement("div");
    pal.className = "pal";
    PALETTE.forEach((c) => {
      const b = document.createElement("button");
      b.type = "button";
      b.style.background = c;
      b.title = c;
      if (c.toLowerCase() === String(current).toLowerCase()) b.className = "on";
      b.addEventListener("click", () => pick(c));
      pal.appendChild(b);
    });
    const lab = document.createElement("label");
    lab.textContent = "Any colour";
    const inp = document.createElement("input");
    inp.type = "color";
    inp.value = /^#[0-9a-f]{6}$/i.test(current) ? current : "#1e4fb4";
    inp.addEventListener("change", () => pick(inp.value));
    lab.appendChild(inp);
    pal.appendChild(lab);
    return pal;
  }

  function renderOverlaps(list) {
    const box = $("overlaps");
    box.textContent = "";
    if (!list.length) {
      box.innerHTML = '<p class="hint">None found.</p>';
      return;
    }
    const name = (id, pi) => {
      const f = W.files.find((x) => x.id === id);
      return f ? `${f.name}${f.parts.length > 1 ? ` (part ${pi + 1})` : ""}` : "?";
    };
    list.forEach((o) => {
      const row = document.createElement("div");
      row.className = "ov";
      const t = document.createElement("span");
      t.textContent = `${name(o.file, o.pi)} runs over ${name(o.other, o.otherPi)} for ${fmt(o.len)}`;
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Select";
      b.title = "Select this stretch of the first file (A–B), ready to delete";
      b.addEventListener("click", () => {
        W.sel = o.file;
        const f = W.files.find((x) => x.id === o.file);
        // Cut points exactly where the shared stretch starts and ends (adding a
        // point there if needed; the line's shape doesn't change). End first,
        // so the start's index isn't shifted.
        const end = pointAt(f.parts[o.pi], o.to.seg, o.to.t);
        const start = pointAt(f.parts[o.pi], o.from.seg, o.from.t);
        let bi = end, ai = start;
        if (end.insert) { f.parts[o.pi].splice(end.idx, 0, end.c); }
        if (start.insert) { f.parts[o.pi].splice(start.idx, 0, start.c); if (start.idx <= end.idx) bi = { ...end, idx: end.idx + 1 }; }
        W.a = { part: o.pi, idx: ai.idx };
        W.b = { part: o.pi, idx: bi.idx };
        renderAll(false);
        const bb = new google.maps.LatLngBounds();
        f.parts[o.pi].slice(W.a.idx, W.b.idx + 1).forEach((c) => bb.extend({ lat: c[1], lng: c[0] }));
        W.map.fitBounds(bb, 80);
      });
      row.append(t, b);
      box.appendChild(row);
    });
  }

  // Position t (0–1) along segment seg → an existing point's index, or where
  // a new point goes ({insert: true, idx, c}).
  function pointAt(part, seg, t) {
    seg = Math.max(0, Math.min(part.length - 2, seg));
    if (t <= 0.02) return { idx: seg };
    if (t >= 0.98) return { idx: seg + 1 };
    const a = part[seg], b = part[seg + 1];
    const c = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (Number.isFinite(a[2]) && Number.isFinite(b[2])) c.push(+(a[2] + (b[2] - a[2]) * t).toFixed(1));
    return { insert: true, idx: seg + 1, c };
  }

  function select(id) {
    W.sel = id;
    W.partPal = null;
    W.part = null;
    W.a = W.b = null;
    renderAll(false);
  }

  // ---------- editing ----------

  function onLineClick(f, latLng) {
    if (W.sel !== f.id) return select(f.id);
    // Nearest point of the selected file to the tap.
    const proj = W.map.getProjection(), scale = 2 ** W.map.getZoom();
    const px = (c) => { const p = proj.fromLatLngToPoint(new google.maps.LatLng(c[1], c[0])); return [p.x * scale, p.y * scale]; };
    // Nearest spot on the line (not just its stored points: long straight
    // stretches have few), adding a point there if needed.
    const t = px([latLng.lng(), latLng.lat()]);
    let best = null;
    f.parts.forEach((p, pi) => {
      for (let i = 0; i < p.length - 1; i++) {
        const a = px(p[i]), b = px(p[i + 1]);
        const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
        let u = len2 ? ((t[0] - a[0]) * dx + (t[1] - a[1]) * dy) / len2 : 0;
        u = Math.max(0, Math.min(1, u));
        const d = Math.hypot(a[0] + u * dx - t[0], a[1] + u * dy - t[1]);
        if (!best || d < best.d) best = { d, part: pi, seg: i, u };
      }
    });
    if (!best || best.d > TAP_PX * 2) return;
    const at = pointAt(f.parts[best.part], best.seg, best.u);
    if (at.insert) {
      f.parts[best.part].splice(at.idx, 0, at.c);
      // keep an existing A on the same part pointing at the same spot
      if (W.a && !W.b && W.a.part === best.part && W.a.idx >= at.idx) W.a = { ...W.a, idx: W.a.idx + 1 };
    }
    const pt = { part: best.part, idx: at.idx };
    if (!W.a || (W.a && W.b)) { W.a = pt; W.b = null; }
    else W.b = pt;
    renderAll(false);
  }

  function snapshot(f) {
    f.history.push(JSON.stringify({ parts: f.parts, partColors: f.partColors || null }));
    if (f.history.length > 30) f.history.shift();
  }

  function edit(fn, msg) {
    const f = W.files.find((x) => x.id === W.sel);
    if (!f) return;
    snapshot(f);
    // Remember which part each point came from, so colours follow their parts
    // (a part cut in two keeps its colour on the first piece; the rest get new ones).
    const owner = new Map();
    f.parts.forEach((p, i) => p.forEach((c) => owner.set(c, i)));
    const oldCols = f.parts.map((_, i) => partColor(f, i));
    fn(f);
    f.parts = f.parts.filter((p) => p.length > 1);
    const taken = new Set();
    f.partColors = f.parts.map((p) => {
      const o = owner.has(p[0]) ? owner.get(p[0]) : owner.get(p[p.length - 1]);
      if (o == null || taken.has(o)) return null;
      taken.add(o);
      return oldCols[o];
    });
    if (f.parts.length === 1 && f.partColors[0]) f.color = f.partColors[0];
    ensurePartColors(f);
    W.a = W.b = null;
    if (!f.parts.length) {
      W.files = W.files.filter((o) => o !== f);
      W.sel = null;
      toast(`${f.name}: nothing left, removed`);
    } else toast(msg);
    save();
    renderAll(false);
  }

  function renderParts(f) {
    $("parts").hidden = f.parts.length < 2;
    const box = $("part-list");
    box.textContent = "";
    if (f.parts.length < 2) return;
    f.parts.forEach((p, pi) => {
      const row = document.createElement("div");
      row.className = "part" + (W.part === pi ? " on" : "");
      const n = document.createElement("button");
      n.type = "button";
      n.className = "pn";
      n.style.background = partColor(f, pi);
      n.textContent = String(pi + 1);
      n.title = `Change the colour of part ${pi + 1}`;
      n.addEventListener("click", () => { W.partPal = W.partPal === pi ? null : pi; renderParts(f); });
      const t = document.createElement("span");
      t.className = "pt";
      t.textContent = `${fmt(lengthOf(p))} · ${hasEle(p) ? `${fmtUpDown(climb(p))} · ` : ""}${p.length.toLocaleString("en-US")} points`;
      const btn = (label, title, fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.title = title;
        b.addEventListener("click", fn);
        return b;
      };
      const show = btn("Show", "Highlight this part and zoom to it", () => {
        W.part = W.part === pi ? null : pi;
        renderAll(false);
        if (W.part != null) {
          const bb = new google.maps.LatLngBounds();
          p.forEach((c, i) => { if (i % 5 === 0 || i === p.length - 1) bb.extend({ lat: c[1], lng: c[0] }); });
          W.map.fitBounds(bb, 60);
        }
      });
      const own = btn("Own file", "Move this part out into a separate file", () => {
        snapshot(f);
        const col = partColor(f, pi);
        const [moved] = f.parts.splice(pi, 1);
        const newId = W.seq;
        W.pois.filter((q) => q.fileId === f.id).forEach((q) => {
          const dMoved = nearOnFile({ parts: [moved] }, q.lat, q.lng).d;
          const dRest = f.parts.length ? nearOnFile(f, q.lat, q.lng).d : Infinity;
          if (dMoved < dRest) q.fileId = newId;
        });
        if (f.partColors) { f.partColors.splice(pi, 1); if (f.parts.length === 1) f.color = f.partColors[0]; }
        ensurePartColors(f);
        const id = W.seq++;
        W.files.splice(W.files.indexOf(f) + 1, 0, { id, name: `${f.name.replace(/\.[^.]+$/, "")} part ${pi + 1}.gpx`, color: col, visible: true, parts: [moved], history: [], ...(f.ride ? { ride: f.ride } : {}) });
        W.part = null;
        W.a = W.b = null;
        save();
        renderAll(false);
        toast(`Part ${pi + 1} is now its own file`);
      });
      const del = btn("Delete", "Delete this part (Undo brings it back)", () => {
        if (del.dataset.armed !== "1") { del.dataset.armed = "1"; del.textContent = "Sure?"; setTimeout(() => { del.dataset.armed = ""; del.textContent = "Delete"; }, 2500); return; }
        W.part = null;
        edit((g) => g.parts.splice(pi, 1), `Deleted part ${pi + 1}`);
      });
      del.className = "danger";
      row.append(n, t, show, own, del);
      box.appendChild(row);
      if (W.partPal === pi) box.appendChild(palette(partColor(f, pi), (c) => setPartColor(f, pi, c)));
    });
  }

  function renderEdit(...a) { return keepPlace(renderEditNow, a); }
  function renderEditNow() {
    const f = W.files.find((x) => x.id === W.sel);
    $("edit").hidden = !f;
    if (!f) return;
    $("edit-name").textContent = f.name;
    renderMerge(f);
    const rn = $("edit-rename");
    if (document.activeElement !== rn) rn.value = f.name.replace(/\.(gpx|kml|geojson|json)$/i, "");
    $("btn-undo").disabled = !f.history.length;
    // A notes file has no line: only its name and the hint apply.
    $("edit").classList.toggle("notes-file", !!f.notesOnly);
    if (f.notesOnly) {
      $("edit-hint").textContent = "A POI file: right-click the map (long-press on a phone) to add points of interest to it. Download it with POIs only: just waypoints, so the routes on your Garmin stay as they are.";
      return;
    }
    renderParts(f);
    const box = $("edit-actions");
    box.textContent = "";
    const add = (label, fn, msg, danger) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      if (danger) b.className = "danger";
      b.addEventListener("click", () => edit(fn, msg));
      box.appendChild(b);
    };
    const a = W.a, b = W.b;
    const where = (p) => {
      const part = f.parts[p.part];
      const before = f.parts.slice(0, p.part).reduce((s, q) => s + lengthOf(q), 0) + lengthOf(part.slice(0, p.idx + 1));
      return fmt(before);
    };
    if (!a) {
      $("edit-hint").textContent = "Tap the selected file's line to set point A; tap again for B. Or use Select on an overlap below.";
      return;
    }
    if (!b) {
      $("edit-hint").textContent = `A at ${where(a)} along the file. Tap again for B, or:`;
      add("Delete before A", ...A1.before(), true);
      add("Delete after A", ...A1.after(), true);
      add("Split at A", ...A1.split());
      return;
    }
    if (a.part !== b.part) {
      $("edit-hint").textContent = "A and B are on different parts of this file; set both on the same part.";
      return;
    }
    const [i, j] = [Math.min(a.idx, b.idx), Math.max(a.idx, b.idx)];
    const len = lengthOf(f.parts[a.part].slice(i, j + 1));
    $("edit-hint").textContent = `A–B: ${fmt(len)} (${j - i + 1} points) selected.`;
    add("Delete A–B", ...AB.del(), true);
    add("Keep only A–B", ...AB.keep(), true);
  }

  // A–B edits, shared by the panel and the full-screen dashboard: [fn, msg],
  // or null when A and B aren't both set on the same part.
  const abRange = () => {
    const a = W.a, b = W.b;
    if (!a || !b || a.part !== b.part) return null;
    return { part: a.part, i: Math.min(a.idx, b.idx), j: Math.max(a.idx, b.idx) };
  };
  // Edits with only A placed, shared the same way: [fn, msg], or null.
  const A1 = {
    before() { const a = W.a; return a && [(g) => { g.parts[a.part] = g.parts[a.part].slice(a.idx); g.parts.splice(0, a.part); }, "Deleted everything before A"]; },
    after() { const a = W.a; return a && [(g) => { g.parts[a.part] = g.parts[a.part].slice(0, a.idx + 1); g.parts.splice(a.part + 1); }, "Deleted everything after A"]; },
    split() { const a = W.a; return a && [(g) => { const p = g.parts[a.part]; g.parts.splice(a.part, 1, p.slice(0, a.idx + 1), p.slice(a.idx)); }, "Split into two parts at A"]; },
  };
  const AB = {
    del() { const r = abRange(); return r && [(g) => { const p = g.parts[r.part]; g.parts.splice(r.part, 1, p.slice(0, r.i + 1), p.slice(r.j)); }, "Deleted A–B"]; },
    keep() { const r = abRange(); return r && [(g) => { g.parts = [g.parts[r.part].slice(r.i, r.j + 1)]; }, "Kept only A–B"]; },
  };
  const reverseSel = () => edit((f) => { f.parts = f.parts.reverse().map((p) => p.slice().reverse()); }, "Direction reversed");
  function undoSel() {
    const f = W.files.find((x) => x.id === W.sel);
    if (!f?.history.length) return;
    const h = JSON.parse(f.history.pop());
    f.parts = h.parts;
    f.partColors = h.partColors || undefined;
    ensurePartColors(f);
    W.a = W.b = null;
    save();
    renderAll(false);
  }
  const clearAB = () => { W.a = W.b = null; renderAll(false); };

  // Full screen: a small dashboard on the map with the A–B tools.
  function renderDash() {
    const dash = $("fs-dash");
    if (!dash) return;
    const full = document.body.classList.contains("map-full");
    const f = W.files.find((x) => x.id === W.sel);
    const poiOpen = !$("fs-poi").hidden;
    dash.hidden = !full || poiOpen || G.at >= 0;
    if (dash.hidden) return;
    const line = f && !f.notesOnly;
    const r = line && abRange();
    $("fs-del-ab").disabled = !r;
    $("fs-keep-ab").disabled = !r;
    // Only A placed: A's tools in the same spot.
    const aOnly = !!(line && W.a && !W.b);
    $("fs-set-a").classList.toggle("off", !aOnly);
    $("fs-set-ab").classList.toggle("off", aOnly);
    ["fs-del-before", "fs-del-after", "fs-split-a"].forEach((id) => { $(id).disabled = !aOnly; });
    $("fs-reverse").disabled = !line;
    $("fs-undo").disabled = !line || !f.history.length;
    $("fs-clear").disabled = !line || !W.a;
    // No A yet: no tools, just how to start (Undo stays while there's an edit to undo).
    const noA = !line || !W.a;
    dash.classList.toggle("no-a", noA);
    $("fs-undo").hidden = noA && $("fs-undo").disabled;
    $("fs-dash-hint").textContent = !line ? "Tap a route to edit it"
      : !W.a ? "Tap the route to place A, or A and B, to edit it"
      : !W.b ? "Tap the line again for B"
      : !r ? "A and B are on different parts"
      : `A–B: ${fmt(lengthOf(f.parts[r.part].slice(r.i, r.j + 1)))}`;
  }

  // ---------- export ----------

  const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

  function gpx(files, pois) {
    const wpt = (pois || []).map((q) => `  <wpt lat="${q.lat.toFixed(6)}" lon="${q.lng.toFixed(6)}"><name>${esc(q.title || KINDS[q.kind].label)}</name>${q.note ? `<desc>${esc(q.note)}</desc>` : ""}<sym>${KINDS[q.kind].sym}</sym><type>${esc(KINDS[q.kind].label)}</type></wpt>\n`).join("");
    const trk = files.map((f) => `  <trk><name>${esc(f.name.replace(/\.[^.]+$/, ""))}</name>\n${f.parts.map((p) =>
      `    <trkseg>\n${p.map((c) => `      <trkpt lat="${c[1].toFixed(6)}" lon="${c[0].toFixed(6)}">${Number.isFinite(c[2]) ? `<ele>${c[2].toFixed(1)}</ele>` : ""}</trkpt>`).join("\n")}\n    </trkseg>`).join("\n")}\n  </trk>`).join("\n");
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Route workshop" xmlns="http://www.topografix.com/GPX/1/1">\n${wpt}${trk}\n</gpx>\n`;
  }

  // exact: use the name as given (short names for GPS units), no _V number
  function download(text, base, exact) {
    const n = (W.exports[base] = (W.exports[base] || 0) + 1);
    const clean = base.replace(/[^A-Za-z0-9 ._-]+/g, "_");
    const name = exact ? `${clean}.gpx` : `${clean}_V${n}.gpx`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/gpx+xml" }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast(`Downloaded ${name}`);
  }

  // ---------- notes and points of interest ----------
  // Pins with a kind, a title and a note. They belong to the map, not to one
  // file; a download includes those within NEAR_M of the files in it.

  const KINDS = {
    note: { label: "Note", letter: "i", color: "#ffd400", sym: "Flag, Blue" },
    alt: { label: "Alternate / bypass", letter: "⇄", color: "#c084fc", sym: "Flag, Red" },
    water: { label: "Water", letter: "W", color: "#38bdf8", sym: "Drinking Water" },
    food: { label: "Food / shop", letter: "F", color: "#fb923c", sym: "Restaurant" },
    lodging: { label: "Lodging", letter: "H", color: "#f472b6", sym: "Lodging" },
    camp: { label: "Camp", letter: "C", color: "#4ade80", sym: "Campground" },
    hazard: { label: "Hazard / closure", letter: "!", color: "#f87171", sym: "Danger Area" },
    bike: { label: "Bike shop", letter: "B", color: "#a3e635", sym: "Bike Trail" },
    other: { label: "Other", letter: "•", color: "#e5e7eb", sym: "Pin, Blue" },
  };
  const SYM_KIND = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [v.sym.toLowerCase(), k]));
  const NEAR_M = 2000;
  W.pois = W.pois || [];
  W.poiObjs = [];

  // Phones: a POI pin brushed while panning the map used to move. Now a pin
  // moves only after press and hold, then "Move it" on the bar that comes up.
  // Computers keep plain dragging.
  const HOLD_MS = 500;
  const onPhone = () => matchMedia("(pointer: coarse)").matches;
  W.moving = null;
  const press = { down: false, moved: false, x: 0, y: 0, t: 0, ms: 0 };
  function watchPresses(el) {
    if (!el || el.dataset.presses) return;
    el.dataset.presses = "1";
    el.addEventListener("pointerdown", (e) => { Object.assign(press, { down: true, moved: false, x: e.clientX, y: e.clientY, t: Date.now(), ms: 0 }); }, true);
    el.addEventListener("pointermove", (e) => { if (press.down && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) press.moved = true; }, true);
    const up = () => { if (press.down) { press.down = false; press.ms = Date.now() - press.t; } };
    el.addEventListener("pointerup", up, true);
    el.addEventListener("pointercancel", () => { up(); press.moved = true; }, true);
  }
  function moveBar() {
    let bar = $("poi-move");
    if (bar) return bar;
    bar = document.createElement("div");
    bar.id = "poi-move";
    bar.className = "toast poi-move";
    bar.hidden = true;
    bar.innerHTML = '<span class="pm-text"></span><span class="pm-btns"><button type="button" class="pm-go">Move it</button><button type="button" class="pm-edit">Edit</button><button type="button" class="pm-del danger">Delete</button><button type="button" class="pm-no">Cancel</button></span>';
    document.body.appendChild(bar);
    bar.querySelector(".pm-no").addEventListener("click", () => {
      bar.hidden = true;
      if (W.moving != null) { W.moving = null; renderPins(); }
    });
    // Edit: in full screen a small panel on the map (name and file);
    // otherwise the POI's card in the list.
    bar.querySelector(".pm-edit").addEventListener("click", () => {
      const q = W.pois.find((x) => x.id === bar.dataset.id);
      bar.hidden = true;
      if (!q) return;
      if (document.body.classList.contains("map-full")) return openPoiPanel(q);
      W.poiOpen = q.id;
      renderPois();
      const t = document.querySelector(`.poi[data-id="${q.id}"] .poi-title`);
      if (t) { bring(t, { block: "center", behavior: "smooth" }); setTimeout(() => t.focus({ preventScroll: true }), 300); }
    });
    // Delete, with Undo on the toast.
    bar.querySelector(".pm-del").addEventListener("click", () => {
      const q = W.pois.find((x) => x.id === bar.dataset.id);
      bar.hidden = true;
      if (!q) return;
      const i = W.pois.indexOf(q);
      W.pois.splice(i, 1);
      if (W.poiOpen === q.id) W.poiOpen = null;
      save(); renderPois(); renderProfile();
      const back = dropSent(q);
      toast(`Deleted "${q.title || (KINDS[q.kind] || KINDS.note).label}"${back ? ", and from the planner" : ""}`, 6000, () => { W.pois.splice(i, 0, q); save(); renderPois(); renderProfile(); back?.(); });
    });
    bar.querySelector(".pm-go").addEventListener("click", () => {
      const q = W.pois.find((x) => x.id === bar.dataset.id);
      if (!q) { bar.hidden = true; return; }
      W.moving = q.id;
      renderPins();
      bar.querySelector(".pm-text").textContent = "Drag the pin to its new spot.";
      bar.querySelector(".pm-go").hidden = true;
      bar.querySelector(".pm-edit").hidden = true;
      bar.querySelector(".pm-del").hidden = true;
      bar.querySelector(".pm-no").textContent = "Done";
    });
    return bar;
  }
  function askMove(q) {
    if (Date.now() - (W.mapHeldAt || 0) < 1500) return; // the hold that just added this POI
    W.heldAt = Date.now(); // the same hold mustn't also add a new POI
    $("toast").hidden = true;
    if (W.moving != null && W.moving !== q.id) { W.moving = null; renderPins(); }
    const bar = moveBar();
    bar.dataset.id = q.id;
    bar.querySelector(".pm-text").textContent = `${q.title ? `"${q.title}"` : "This POI"}: move, edit or delete?`;
    bar.querySelector(".pm-go").hidden = false;
    bar.querySelector(".pm-edit").hidden = false;
    bar.querySelector(".pm-del").hidden = false;
    bar.querySelector(".pm-no").textContent = "Cancel";
    bar.hidden = false;
    navigator.vibrate?.(15);
  }

  // Full screen: a small panel on the map to name a POI and pick its file.
  function openPoiPanel(q) {
    const box = $("fs-poi");
    box.dataset.id = q.id;
    const name = $("fs-poi-name"), file = $("fs-poi-file");
    name.value = q.title || "";
    file.textContent = "";
    file.append(new Option("No route", ""));
    W.files.forEach((x) => file.append(new Option(x.name, String(x.id))));
    file.value = q.fileId == null || !fileOf(q) ? "" : String(q.fileId);
    // One-tap types (Evan's picks); tap the lit one again for a plain Note.
    const kinds = $("fs-poi-kinds");
    kinds.textContent = "";
    [["camp", "Camp"], ["lodging", "Lodging"], ["alt", "Alternate"], ["bike", "Bike shop"]].forEach(([key, text]) => {
      const k = KINDS[key];
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.kind = key;
      b.innerHTML = `<i style="background:${k.color}">${k.letter}</i>${text}`;
      b.setAttribute("aria-pressed", String(q.kind === key));
      b.addEventListener("click", () => {
        q.kind = W.lastKind = q.kind === key ? "note" : key;
        kinds.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.kind === q.kind)));
        save(); renderPins(); renderProfile();
      });
      kinds.append(b);
    });
    name.oninput = () => { q.title = name.value; save(); };
    name.onchange = () => { renderPois(); };
    file.onchange = () => { q.fileId = file.value === "" ? null : Number(file.value); save(); renderPois(); renderProfile(); };
    sendButton($("fs-poi-send"), q, closePoiPanel);
    box.hidden = false;
    W.poiOpen = q.id;
    renderPins();
    renderDash();
    setTimeout(() => { name.focus(); name.select(); }, 50);
  }
  function closePoiPanel() {
    const box = $("fs-poi");
    if (box.hidden) return;
    box.hidden = true;
    const q = W.pois.find((x) => x.id === box.dataset.id);
    W.poiOpen = null;
    save();
    renderPois(); renderProfile(); renderDash();
    if (q) toast(`Saved "${q.title || (KINDS[q.kind] || KINDS.note).label}"`);
  }

  // A long press on the map (phone) adds a POI there. Pins handle their own
  // hold (Move / Edit), which comes first.
  const MAP_HOLD_MS = 650;
  // Screen point on the map <-> map position (Google or free maps).
  function mapFrame() {
    if (W.map.l) return null;
    const proj = W.map.getProjection(), b = W.map.getBounds();
    if (!proj || !b) return null;
    const scale = 2 ** W.map.getZoom();
    const tl = proj.fromLatLngToPoint(new google.maps.LatLng(b.getNorthEast().lat(), b.getSouthWest().lng()));
    return { proj, scale, tl };
  }
  function pxToLatLng(el, x, y) {
    const r = el.getBoundingClientRect(), cx = x - r.left, cy = y - r.top;
    if (W.map.l) { const p = W.map.l.containerPointToLatLng([cx, cy]); return new google.maps.LatLng(p.lat, p.lng); } // free maps (Leaflet)
    const m = mapFrame();
    return m && m.proj.fromPointToLatLng(new google.maps.Point(m.tl.x + cx / m.scale, m.tl.y + cy / m.scale));
  }
  // Is there a POI pin under this screen point? (Its own hold asks Move / Edit.)
  function pinAt(el, x, y) {
    const r = el.getBoundingClientRect(), cx = x - r.left, cy = y - r.top;
    const m = mapFrame();
    if (!W.map.l && !m) return false;
    return W.pois.filter(poiOn).some((q) => {
      let px, py;
      if (W.map.l) { const p = W.map.l.latLngToContainerPoint([q.lat, q.lng]); px = p.x; py = p.y; }
      else { const p = m.proj.fromLatLngToPoint(new google.maps.LatLng(q.lat, q.lng)); px = (p.x - m.tl.x) * m.scale; py = (p.y - m.tl.y) * m.scale; }
      return Math.hypot(px - cx, py - cy) < 22;
    });
  }
  // A Google place's info card (tap a shop or park on the map). Presses there
  // are for selecting and copying its text, never for the map.
  const inCard = (t) => !!t?.closest?.(".gm-style-iw-c");
  function watchMapHold(el) {
    let t = null;
    const stop = () => { clearTimeout(t); t = null; };
    el.addEventListener("pointerdown", (e) => {
      stop();
      if (e.pointerType === "mouse" || !e.isPrimary) return; // a mouse right-clicks instead
      const x = e.clientX, y = e.clientY, at = Date.now();
      if (pinAt(el, x, y)) return;
      if (inCard(e.target)) return; // pressing a place card's text selects it
      t = setTimeout(() => {
        t = null;
        if (!press.down || press.moved || W.moving != null) return;
        if ((W.heldAt || 0) >= at) return; // a pin's hold: Move / Edit instead
        if (e.target.closest?.(".fs-dash, .fs-poi, .map-btn, .gm-style-mtc, .leaflet-control")) return;
        const ll = pxToLatLng(el, x, y);
        if (!ll) return;
        W.mapHeldAt = Date.now();
        navigator.vibrate?.(15);
        addPoiHere(ll);
      }, MAP_HOLD_MS);
    }, true);
    el.addEventListener("pointermove", (e) => { if (t && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) stop(); }, true);
    el.addEventListener("pointerup", stop, true);
    el.addEventListener("pointercancel", stop, true);
  }

  // Nearest spot on a file to a point: { d (m), x (m along the file) }.
  function nearOnFile(f, lat, lng) {
    let best = null, x = 0;
    f.parts.forEach((p) => p.forEach((c, i) => {
      if (i) x += distM(p[i - 1], c);
      const d = distM(c, [lng, lat]);
      if (!best || d < best.d) best = { d, x };
    }));
    return best;
  }
  // Every note belongs to one file (or to none). Downloads take a file's own
  // notes; "All shown files" takes the shown files' notes plus unattached ones.
  const fileOf = (q) => W.files.find((f) => f.id === q.fileId) || null;
  function nearestFileId(q) {
    let best = null;
    W.files.filter((f) => on(f)).forEach((f) => { const n = nearOnFile(f, q.lat, q.lng); if (n && (!best || n.d < best.d)) best = { d: n.d, id: f.id }; });
    return best && best.d <= NEAR_M ? best.id : null;
  }
  const poisFor = (files) => W.pois.filter((q) => files.some((f) => f.id === q.fileId));
  const poisForAll = (files) => W.pois.filter((q) => q.fileId == null || !fileOf(q) || files.some((f) => f.id === q.fileId));

  function setAdding(on) {
    W.adding = on;
    document.body.classList.toggle("adding-poi", on);
    $("btn-add-poi").classList.toggle("on", on);
    $("btn-add-poi").textContent = on ? "Cancel POI" : "+ POI on map";
    let ban = document.querySelector(".adding-banner");
    if (on && !ban && !G.mark) { ban = document.createElement("div"); ban.className = "adding-banner"; ban.textContent = "Tap the map where the POI goes"; document.querySelector(".map-wrap").appendChild(ban); }
    if (!on && ban) ban.remove();
    if (!on) G.mark = null;
    if (!on) G.pins.forEach((m) => m.setOptions({ clickable: true }));
    showFound();
  }

  function placePoi(latLng) {
    const mark = G.mark; // from a search: starts with the words you searched for
    const q = { id: `p${Date.now().toString(36)}`, lat: latLng.lat(), lng: latLng.lng(), kind: mark?.kind || W.lastKind || "note", title: mark?.title || "", note: "" };
    // the file being edited, otherwise the nearest shown file within 2 km
    q.fileId = W.sel != null ? W.sel : nearestFileId(q);
    if (mark && q.fileId == null) { q.fileId = poiFile().id; W.pois.push(q); renderList(); }
    else W.pois.push(q);
    W.poiOpen = q.id;
    setAdding(false);
    save();
    renderPois();
    renderProfile();
    if (document.body.classList.contains("map-full")) { openPoiPanel(q); return; }
    const t = document.querySelector(`.poi[data-id="${q.id}"] .poi-title`);
    if (t) { bring(t, { block: "center", behavior: "smooth" }); setTimeout(() => { t.focus({ preventScroll: true }); t.select(); }, 300); }
  }

  // ---------- find a place (Google search) ----------
  // Google only helps you find the spot. The POI itself is yours: you tap
  // where it goes and name it. Google's terms don't allow its names, addresses
  // or positions to be saved, so none of them go into a POI.

  const G = { list: [], pins: [], at: -1, q: "", mark: null, req: 0 };
  const WORDS = [
    ["bike", /\b(bike|bicycle|cycl\w*)\b/i],
    ["camp", /\b(camp\w*|rv park)\b/i],
    ["lodging", /\b(hotels?|motels?|hostels?|lodg\w*|inns?|b&b|cabins?)\b/i],
    ["water", /\b(water|fountain|spring|tap)\b/i],
    ["food", /\b(food|grocer\w*|supermarkets?|restaurants?|caf[eé]s?|coffee|pizza|diner|baker\w*|market|store|bar|pub|burgers?|breakfast|gas station)\b/i],
  ];
  const kindOf = (text) => (WORDS.find(([, re]) => re.test(text)) || ["note"])[0];

  function openFind(on) {
    $("find-bar").hidden = !on;
    $("btn-find").setAttribute("aria-pressed", String(on));
    if (on) { $("find-q").focus(); $("find-q").select(); return; }
    G.req++;
    if (G.mark) setAdding(false);
    clearFound();
  }
  function clearFound() {
    G.pins.forEach((m) => m.setMap(null));
    Object.assign(G, { list: [], pins: [], at: -1 });
    findMsg("");
    showFound();
  }
  const findMsg = (t) => { $("find-msg").textContent = t; $("find-msg").hidden = !t; };

  async function findPlaces() {
    const text = $("find-q").value.trim();
    if (!text || !W.map) return;
    $("find-q").blur();
    if (W.adding) setAdding(false);
    clearFound();
    const id = ++G.req;
    findMsg("Searching…");
    try {
      const { Place } = await google.maps.importLibrary("places");
      // Name, address and place only: more fields cost more (see Go somewhere).
      const ask = async (where) => ((await Place.searchByText({ textQuery: text, fields: ["displayName", "formattedAddress", "location"], maxResultCount: 10, ...where })).places || []).filter((p) => p.location);
      const b = W.map.getBounds();
      let places = await ask(b ? { locationBias: b } : {}); // around what's on the map now
      // Google can still answer from far away (the USA, with New Zealand on the
      // map): those are left out, and if that leaves nothing, only what's on the
      // map is asked for. The planner's search does the same (plan/find.js).
      if (b && places.length) {
        const at = (l) => [l.lng(), l.lat()], mid = at(b.getCenter()), reach = distM(mid, at(b.getNorthEast())) + 500000;
        const near = places.filter((p) => distM(mid, at(p.location)) <= reach);
        if (near.length) places = near;
        else if (id === G.req) {
          const here = await ask({ locationRestriction: b });
          if (here.length) places = here; // else a place by name, really that far away
        }
      }
      if (id !== G.req) return; // closed, or a newer search
      G.q = text;
      G.list = places.map((p) => ({ name: p.displayName || "Place", addr: p.formattedAddress || "", lat: p.location.lat(), lng: p.location.lng() }));
    } catch (err) {
      if (id !== G.req) return;
      console.warn(err);
      const why = String(err?.message || err || "").replace(/\s+/g, " ").slice(0, 160);
      findMsg(navigator.onLine === false ? "Search needs signal." : `Search isn't working. Google says: ${why || "no reason given"}.`);
      return;
    }
    if (!G.list.length) { findMsg("Nothing found. Try other words, or move the map and search again."); return; }
    findMsg("");
    W.touched = true;
    const box = new google.maps.LatLngBounds();
    G.list.forEach((p, i) => {
      const m = new google.maps.Marker({
        map: W.map, position: { lat: p.lat, lng: p.lng }, zIndex: 4, title: p.name, icon: foundIcon(false),
        label: { text: String(i + 1), color: "#fff", fontSize: "12px", fontWeight: "700" },
      });
      m.addListener("click", () => pickFound(i));
      G.pins.push(m);
      box.extend({ lat: p.lat, lng: p.lng });
    });
    if (G.list.length > 1) { const h = $("map").clientHeight; W.map.fitBounds(box, { top: Math.min(70, h * 0.2), bottom: Math.min(160, h * 0.45), left: 24, right: 60 }); }
    pickFound(0, G.list.length > 1);
  }
  const foundIcon = (lit) => ({ path: google.maps.SymbolPath.CIRCLE, scale: lit ? 14 : 11, fillColor: "#c0392b", fillOpacity: 1, strokeColor: lit ? "#ffd400" : "#fff", strokeWeight: lit ? 3 : 2 });

  // Centre on a place, a little high: the search bar covers the top of the
  // map and the result card more of the bottom.
  function lookAt(p, zoom) {
    const z = Math.max(zoom, W.map.getZoom());
    const perPx = (360 / (256 * 2 ** z)) * Math.cos((p.lat * Math.PI) / 180);
    const center = { lat: p.lat - 45 * perPx, lng: p.lng };
    if (W.map.moveCamera) return W.map.moveCamera({ center, zoom: z }); // both at once, even mid-move
    W.map.setCenter(center);
    if (z !== W.map.getZoom()) W.map.setZoom(z);
  }

  function pickFound(i, stay) {
    const n = G.list.length;
    G.at = (i + n) % n;
    const p = G.list[G.at];
    G.pins.forEach((m, k) => m.setOptions({ icon: foundIcon(k === G.at), zIndex: k === G.at ? 5 : 4 }));
    if (!stay) lookAt(p, 14);
    showFound();
  }

  // Metres from a place to a file's line (between its points too: long
  // straight stretches have few).
  function offLine(f, lat, lng) {
    const ky = 111195, kx = ky * Math.cos((lat * Math.PI) / 180);
    let best = Infinity;
    f.parts.forEach((pts) => pts.forEach((c, i) => {
      const a = pts[Math.max(0, i - 1)];
      const ax = (a[0] - lng) * kx, ay = (a[1] - lat) * ky, dx = (c[0] - a[0]) * kx, dy = (c[1] - a[1]) * ky;
      const t = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }));
    return best;
  }

  // The card under the map's results: one place at a time, or "tap the spot".
  function showFound() {
    const p = G.list[G.at], card = $("find-card");
    card.hidden = !p;
    document.body.classList.toggle("finding", !!p);
    renderDash();
    if (!p) return;
    const marking = !!G.mark;
    card.classList.toggle("marking", marking);
    $("find-name").textContent = marking ? "Tap the spot on the map" : p.name;
    let off = null;
    W.files.filter((f) => on(f)).forEach((f) => { const d = offLine(f, p.lat, p.lng); if (off == null || d < off) off = d; });
    $("find-addr").textContent = marking ? "Your POI goes where you tap. Then name it." : [off < Infinity && off != null ? `${fmt(off)} from your route` : "", p.addr].filter(Boolean).join(" · ");
    $("find-count").textContent = `${G.at + 1} of ${G.list.length}`;
    $("find-prev").disabled = $("find-next").disabled = G.list.length < 2;
    $("find-mark").textContent = marking ? "Cancel" : "Mark as POI";
  }

  function markFound() {
    if (G.mark) { setAdding(false); return; }
    const p = G.list[G.at];
    if (!p) return;
    lookAt(p, 17);
    G.mark = { title: G.q, kind: kindOf(G.q) };
    G.pins.forEach((m) => m.setOptions({ clickable: false })); // a tap on the red dot is a tap on the map
    setAdding(true);
  }

  function quickPoi(e) {
    if (!e || !e.latLng) return;
    if (inCard(e.domEvent?.target)) return; // the phone's Copy menu, not a POI
    e.domEvent?.preventDefault?.();
    // A hold on a pin asks "Move?" instead. Some maps only say so when the
    // finger lifts, so on a phone wait for that before adding a POI.
    if (press.down && onPhone()) {
      const go = () => { el.removeEventListener("pointerup", go, true); el.removeEventListener("pointercancel", go, true); setTimeout(() => quickPoi(e), 120); };
      const el = $("map");
      el.addEventListener("pointerup", go, true);
      el.addEventListener("pointercancel", go, true);
      return;
    }
    if (Date.now() - (W.heldAt || 0) < 1500) return;
    if (Date.now() - (W.mapHeldAt || 0) < 1500) return; // our own long press already added it
    addPoiHere(e.latLng);
  }
  function addPoiHere(latLng) {
    placePoi(latLng);
    const q = W.pois[W.pois.length - 1];
    const full = document.body.classList.contains("map-full");
    toast(full ? "POI added: name it and pick its file" : "POI added where you clicked: type its name below", 5000, () => {
      W.pois = W.pois.filter((x) => x.id !== q.id);
      if ($("fs-poi").dataset.id === q.id) { $("fs-poi").hidden = true; renderDash(); }
      save(); renderPois(); renderProfile();
    });
  }

  function importWaypoints(text, fileId) {
    if (!/<wpt\b/i.test(text)) return;
    const doc = new DOMParser().parseFromString(text, "application/xml");
    let n = 0;
    doc.querySelectorAll("wpt").forEach((w) => {
      const lat = parseFloat(w.getAttribute("lat")), lng = parseFloat(w.getAttribute("lon"));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      const get = (tag) => w.getElementsByTagName(tag)[0]?.textContent.trim() || "";
      const title = get("name"), note = get("desc") || get("cmt");
      if (W.pois.some((q) => Math.abs(q.lat - lat) < 1e-5 && Math.abs(q.lng - lng) < 1e-5 && q.title === title)) return;
      W.pois.push({ id: `p${Date.now().toString(36)}${n}`, lat, lng, kind: SYM_KIND[get("sym").toLowerCase()] || "note", title, note, fileId });
      n++;
    });
    if (n) toast(`${n} waypoint${n > 1 ? "s" : ""} added as POIs`);
  }

  function renderPois(...a) { return keepPlace(renderPoisNow, a); }
  function renderPoisNow() {
    if ($("send-target")?.options.length) updateSendButtons(); // note count on "Send notes"
    renderPins();
    fillNotes();
  }

  // Just the map pins (typing in a POI's card redraws these, not the card).
  function renderPins() {
    W.poiObjs.forEach((m) => m.setMap(null));
    W.poiObjs = [];
    if (W.map) W.pois.filter(poiOn).forEach((q) => {
      const k = KINDS[q.kind] || KINDS.note;
      // On a phone a pin only moves after press and hold, then "Move it".
      const phone = onPhone(), moving = W.moving === q.id;
      const m = new google.maps.Marker({
        map: W.map, position: { lat: q.lat, lng: q.lng }, zIndex: moving ? 10 : W.sel == null || q.fileId === W.sel ? 9 : 7, draggable: !phone || moving, title: q.title || k.label,
        opacity: W.sel == null || q.fileId === W.sel || moving ? 1 : 0.4,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: moving ? 15 : W.poiOpen === q.id ? 12 : 10, fillColor: k.color, fillOpacity: 1, strokeColor: moving || W.poiOpen === q.id ? "#ffffff" : "#14181a", strokeWeight: moving ? 3 : 2 },
        label: { text: k.letter, color: "#14181a", fontWeight: "700", fontSize: moving ? "14px" : "12px" },
      });
      let held = false, holdT = null;
      const hold = () => {
        clearTimeout(holdT); holdT = null;
        if (held || W.moving === q.id) return;
        held = true;
        askMove(q);
      };
      if (phone) {
        // Three ways a hold shows up, depending on the map and phone: the
        // pin's own press, the phone's long-press menu, or a long tap.
        m.addListener("mousedown", () => {
          held = false;
          clearTimeout(holdT);
          holdT = setTimeout(() => { if (press.down && !press.moved) hold(); }, HOLD_MS);
        });
        m.addListener("mouseup", () => clearTimeout(holdT));
        m.addListener("contextmenu", (e) => { e?.domEvent?.preventDefault?.(); if (!press.moved) hold(); });
      }
      m.addListener("click", () => {
        clearTimeout(holdT);
        if (held) { held = false; return; } // the hold already asked "Move?"
        if (phone && press.ms >= HOLD_MS && !press.moved && W.moving !== q.id) { hold(); held = false; return; }
        W.poiOpen = q.id;
        renderPois();
        bring(document.querySelector(`.poi[data-id="${q.id}"]`), { block: "nearest", behavior: "smooth" });
      });
      m.addListener("dragend", (e) => {
        const was = { lat: q.lat, lng: q.lng };
        q.lat = e.latLng.lat(); q.lng = e.latLng.lng();
        if (W.moving === q.id) {
          W.moving = null;
          $("poi-move").hidden = true;
          toast("POI moved", 5000, () => { q.lat = was.lat; q.lng = was.lng; save(); renderPois(); renderProfile(); });
        }
        save(); renderPois(); renderProfile();
      });
      W.poiObjs.push(m);
    });
  }

  // Notes in the files list: a fold-out under each file holding its notes,
  // one line each (tap a note for its details). Notes with no route stay in
  // the Notes section. Open / closed is remembered on this device.
  const notesOpen = new Set((() => { try { return JSON.parse(localStorage.getItem("workshop.notesOpen") || "[]"); } catch (e) { return []; } })());
  const keepOpen = () => { try { localStorage.setItem("workshop.notesOpen", JSON.stringify([...notesOpen])); } catch (e) { /* full */ } };
  function fillNotes(...a) { return keepPlace(fillNotesNow, a); }
  function fillNotesNow() {
    const sel = W.files.find((f) => f.id === W.sel);
    const opened = W.pois.find((q) => q.id === W.poiOpen);
    if (opened && opened.fileId != null && !notesOpen.has(opened.fileId)) { notesOpen.add(opened.fileId); keepOpen(); }
    const loose = $("poi-list");
    loose.textContent = "";
    document.querySelectorAll(".fnotes").forEach((d) => d.remove());
    const groups = new Map();
    W.pois.filter(poiOn).forEach((q) => {
      const o = fileOf(q);
      const key = o ? o.id : null;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ q, o, n: o ? nearOnFile(o, q.lat, q.lng) : null });
    });
    groups.forEach((list, key) => {
      list.sort((a, b2) => (a.n ? a.n.x : 0) - (b2.n ? b2.n.x : 0));
      let box = loose;
      if (key != null) {
        const row = document.querySelector(`.file[data-id="${key}"]`);
        if (!row) return;
        const d = document.createElement("details");
        d.className = "fnotes";
        d.open = notesOpen.has(key);
        const sum = document.createElement("summary");
        const dots = list.slice(0, 8).map(({ q }) => { const k = KINDS[q.kind] || KINDS.note; return `<i style="background:${k.color}">${k.letter}</i>`; }).join("");
        sum.innerHTML = `<span>POIs · ${list.length}</span><span class="mini">${dots}</span>`;
        d.addEventListener("toggle", () => { if (d.open) notesOpen.add(key); else notesOpen.delete(key); keepOpen(); });
        d.appendChild(sum);
        row.after(d);
        box = d;
      }
      list.forEach(({ q, o, n }) => {
        const k = KINDS[q.kind] || KINDS.note;
        const card = document.createElement("div");
        card.className = `poi${W.poiOpen === q.id ? " open" : ""}`;
        card.dataset.id = q.id;
        const row = document.createElement("div");
        row.className = "poi-row";
        const dot = document.createElement("span");
        dot.className = "pk";
        dot.style.background = k.color;
        dot.textContent = k.letter;
        const t = document.createElement("div");
        t.className = "pt";
        const b = document.createElement("b");
        b.textContent = q.title || k.label;
        const sub = document.createElement("span");
        sub.textContent = n ? `${fmt(n.x)}${n.d > 150 ? ` · ${fmtGap(n.d)} off` : ""}` : "";
        if (q.note) b.title = q.note;
        t.append(b, sub);
        t.addEventListener("click", () => { W.poiOpen = W.poiOpen === q.id ? null : q.id; renderPois(); });
        const show = document.createElement("button");
        show.type = "button";
        show.textContent = "Show";
        show.addEventListener("click", () => { W.map.panTo({ lat: q.lat, lng: q.lng }); if (W.map.getZoom() < 13) W.map.setZoom(13); W.poiOpen = q.id; renderPois(); });
        const del = document.createElement("button");
        del.type = "button";
        del.className = "x";
        del.textContent = "✕";
        del.title = "Delete this note";
        del.addEventListener("click", () => {
          const i = W.pois.indexOf(q);
          W.pois.splice(i, 1);
          save(); renderPois(); renderProfile();
          const back = dropSent(q);
          toast(`Deleted "${q.title || k.label}"${back ? ", and from the planner" : ""}`, 6000, () => { W.pois.splice(i, 0, q); save(); renderPois(); renderProfile(); back?.(); });
        });
        row.append(dot, t, show, del);
        card.appendChild(row);
        if (W.poiOpen === q.id) {
          const ed = document.createElement("div");
          ed.className = "poi-edit";
          const ks = document.createElement("select");
          Object.entries(KINDS).forEach(([key, v]) => ks.append(new Option(v.label, key)));
          ks.value = q.kind;
          ks.addEventListener("change", () => {
            // Update this card where it is (no rebuild), so the list doesn't jump.
            q.kind = W.lastKind = ks.value; save();
            const nk = KINDS[q.kind] || KINDS.note;
            dot.style.background = nk.color; dot.textContent = nk.letter;
            if (!q.title) b.textContent = nk.label;
            const mini = card.closest(".fnotes")?.querySelector("summary .mini");
            if (mini) mini.innerHTML = list.slice(0, 8).map(({ q }) => { const k = KINDS[q.kind] || KINDS.note; return `<i style="background:${k.color}">${k.letter}</i>`; }).join("");
            renderPins(); renderProfile();
          });
          const ti = document.createElement("input");
          ti.className = "poi-title";
          ti.placeholder = "Title, e.g. Gravel bypass around the closure";
          ti.value = q.title;
          ti.addEventListener("input", () => { q.title = ti.value; b.textContent = q.title || k.label; save(); });
          ti.addEventListener("change", () => renderPins());
          const no = document.createElement("textarea");
          no.placeholder = "Note to yourself";
          no.value = q.note;
          no.addEventListener("input", () => { q.note = no.value; b.title = q.note; save(); });
          const fs = document.createElement("select");
          fs.append(new Option("No route (only in All shown files)", ""));
          W.files.forEach((x) => fs.append(new Option(`Belongs to: ${x.name}`, String(x.id))));
          fs.value = q.fileId == null || !fileOf(q) ? "" : String(q.fileId);
          fs.addEventListener("change", () => { q.fileId = fs.value === "" ? null : Number(fs.value); save(); renderPois(); renderProfile(); });
          const h = document.createElement("p");
          h.className = "hint small";
          h.textContent = `${onPhone() ? "Press and hold the pin on the map, then tap Move it, to move it." : "Drag the pin on the map to move it."} It goes into the download of the route it belongs to.`;
          // Save: everything typed is already kept as you go; this closes the
          // card and says so. mousedown is held back so a field being typed in
          // doesn't lose focus (and redraw the card) before the tap lands.
          const sv = document.createElement("button");
          sv.type = "button";
          sv.className = "poi-save";
          sv.textContent = "Save";
          sv.addEventListener("mousedown", (e) => e.preventDefault());
          sv.addEventListener("click", async () => {
            W.poiOpen = null;
            renderPois(); renderProfile();
            await save();
            toast(`Saved "${q.title || (KINDS[q.kind] || KINDS.note).label}"`);
            const r = document.querySelector(`.poi[data-id="${q.id}"]`);
            if (r) { bring(r, { block: "nearest", behavior: "smooth" }); r.classList.add("saved"); setTimeout(() => r.classList.remove("saved"), 1200); }
          });
          const pl = document.createElement("button");
          pl.type = "button";
          pl.addEventListener("mousedown", (e) => e.preventDefault());
          sendButton(pl, q, () => { W.poiOpen = null; renderPois(); renderProfile(); });
          const btns = document.createElement("div");
          btns.className = "poi-btns";
          btns.append(pl, sv);
          ed.append(fs, ks, ti, no, h, btns);
          card.appendChild(ed);
        }
        box.appendChild(card);
      });
    });
    $("poi-hint").hidden = loose.children.length > 0; // the how-to, unless notes with no route are listed here
  }

  // ---------- download formats: track or route ----------
  // Track: every point, for the Garmin. Garmin keeps tracks of up to 10,000
  // points, so a longer file is cut into consecutive parts that share their
  // end points; past ASK_ABOVE parts you choose how many, and the line is
  // thinned evenly (straightest stretches first) to fit.
  // Route: for MapShare, which keeps up to 200 points per route; thinned the
  // same way, so bends and switchbacks keep their points.

  const TRACK_MAX = 10000, ROUTE_MAX = 200, ASK_ABOVE = 3;
  const fmtNow = () => document.querySelector('input[name="fmt"]:checked')?.value || "track";
  const baseName = (f) => f.name.replace(/\.[^.]+$/, "");
  const pointCount = (segs) => segs.reduce((n, p) => n + p.length, 0);

  // How much each point matters to the shape (Douglas–Peucker, metres),
  // capped by its parent so "keep the N largest" is always a clean
  // simplification. End points are kept always.
  function significance(pts) {
    const n = pts.length, sig = new Float64Array(n);
    if (!n) return sig;
    const lat0 = (pts[0][1] * Math.PI) / 180, kx = 111320 * Math.cos(lat0), ky = 110540;
    const xy = pts.map((c) => [c[0] * kx, c[1] * ky]);
    sig[0] = sig[n - 1] = Infinity;
    const st = [[0, n - 1, Infinity]];
    while (st.length) {
      const [a, b, cap] = st.pop();
      if (b - a < 2) continue;
      const [ax, ay] = xy[a], [bx, by] = xy[b];
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      let md = -1, mi = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = xy[i];
        let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(ax + t * dx - px, ay + t * dy - py);
        if (d > md) { md = d; mi = i; }
      }
      const v = Math.min(md, cap);
      sig[mi] = v;
      st.push([a, mi, v], [mi, b, v]);
    }
    return sig;
  }

  // Thin segments to at most `max` points in total. Returns the new segments
  // and roughly how far (m) the thinned line strays from the original.
  function thin(segs, max, sigs) {
    if (pointCount(segs) <= max) return { segs, dev: 0 };
    sigs = sigs || segs.map(significance);
    const ends = segs.reduce((n, p) => n + Math.min(2, p.length), 0);
    const all = [];
    sigs.forEach((sg) => sg.forEach((v) => { if (Number.isFinite(v)) all.push(v); }));
    all.sort((a, b) => b - a);
    const k = Math.max(0, max - ends);
    const thr = k > 0 ? all[k - 1] : Infinity;
    let budget = k - all.filter((v) => v > thr).length; // ties at the threshold
    const out = segs.map((p, si) => p.filter((c, i) => {
      const v = sigs[si][i];
      if (v > thr) return true;
      if (v === thr && budget > 0) { budget--; return true; }
      return false;
    }));
    return { segs: out, dev: all[k] || 0 };
  }

  // n consecutive pieces of about equal size; each starts where the last ended.
  function splitSegs(segs, n) {
    const per = Math.ceil((pointCount(segs) + n) / n);
    const pieces = [];
    let cur = [], count = 0;
    segs.forEach((seg) => {
      let i = 0;
      while (i < seg.length) {
        const take = seg.slice(i, i + (per - count));
        cur.push(take);
        count += take.length;
        i += take.length;
        if (count >= per && pieces.length < n - 1) {
          pieces.push(cur);
          cur = [];
          count = 0;
          if (i < seg.length) i -= 1; // share the join point
        }
      }
    });
    if (cur.length) pieces.push(cur);
    return pieces.map((pc) => pc.filter((p) => p.length > 1)).filter((pc) => pc.length);
  }

  const fmtDev = (m) => (Units.metric ? `${Math.round(m)} m` : `${Math.round(m * 3.28084).toLocaleString("en-US")} ft`);

  // Ask how many parts for a very long track. Resolves to a number or null.
  function askParts(f, P, n) {
    return new Promise((resolve) => {
      const dlg = $("parts-dlg"), inp = $("parts-n");
      const sigs = f.parts.map(significance);
      $("parts-title").textContent = `Split ${f.name}`;
      $("parts-text").textContent = `This track has ${P.toLocaleString("en-US")} points. Garmin keeps tracks of up to 10,000 points, so at full detail it needs ${n} parts. How many parts would you like? With fewer parts, each part keeps fewer points: the straightest stretches lose points first, bends keep theirs.`;
      inp.max = String(n);
      inp.value = String(n);
      const effect = () => {
        const k = Math.max(1, Math.min(n, Math.round(Number(inp.value) || 1)));
        if (k >= n) { $("parts-effect").textContent = `${n} parts at full detail, about ${Math.ceil(P / n).toLocaleString("en-US")} points each.`; return; }
        const t = thin(f.parts, k * (TRACK_MAX - 2), sigs);
        $("parts-effect").textContent = `${k} part${k > 1 ? "s" : ""} of about ${Math.ceil(pointCount(t.segs) / k).toLocaleString("en-US")} points; the line moves at most about ${fmtDev(t.dev)} from the original.`;
      };
      inp.oninput = effect;
      effect();
      dlg.onclose = () => {
        if (dlg.returnValue !== "ok") return resolve(null);
        resolve(Math.max(1, Math.min(n, Math.round(Number(inp.value) || 1))));
      };
      dlg.returnValue = "";
      dlg.showModal();
      inp.focus();
      inp.select();
    });
  }

  // A file as track pieces: [{ name, segs, i, of }], or null if cancelled.
  async function trackPieces(f) {
    const P = pointCount(f.parts);
    if (P <= TRACK_MAX) return [{ name: baseName(f), segs: f.parts, i: 1, of: 1 }];
    const n = Math.ceil(P / (TRACK_MAX - 2));
    let k = n;
    if (n > ASK_ABOVE) { k = await askParts(f, P, n); if (k == null) return null; }
    const segs = k < n ? thin(f.parts, k * (TRACK_MAX - 2)).segs : f.parts;
    const pieces = k > 1 ? splitSegs(segs, k) : [segs];
    return pieces.map((sg, i) => ({ name: pieces.length > 1 ? `${baseName(f)}_${i + 1}of${pieces.length}` : baseName(f), segs: sg, i: i + 1, of: pieces.length }));
  }

  // A file as routes: one per part, each at most 200 points.
  function routePieces(f) {
    let dev = 0;
    const rtes = f.parts.map((p, pi) => {
      const t = thin([p], ROUTE_MAX);
      dev = Math.max(dev, t.dev);
      return { name: f.parts.length > 1 ? `${baseName(f)}_${pi + 1}of${f.parts.length}` : baseName(f), pts: t.segs[0] };
    });
    return { rtes, dev };
  }

  const ptXml = (tag, c) => `<${tag} lat="${c[1].toFixed(6)}" lon="${c[0].toFixed(6)}">${Number.isFinite(c[2]) ? `<ele>${c[2].toFixed(1)}</ele>` : ""}</${tag}>`;
  function gpxDoc({ trks = [], rtes = [], pois = [] }) {
    const wpt = pois.map((q) => `  <wpt lat="${q.lat.toFixed(6)}" lon="${q.lng.toFixed(6)}"><name>${esc(q.title || KINDS[q.kind].label)}</name>${q.note ? `<desc>${esc(q.note)}</desc>` : ""}<sym>${KINDS[q.kind].sym}</sym><type>${esc(KINDS[q.kind].label)}</type></wpt>\n`).join("");
    const rte = rtes.map((r) => `  <rte><name>${esc(r.name)}</name>\n${r.pts.map((c) => `    ${ptXml("rtept", c)}`).join("\n")}\n  </rte>\n`).join("");
    const trk = trks.map((t) => `  <trk><name>${esc(t.name)}</name>\n${t.segs.map((p) => `    <trkseg>\n${p.map((c) => `      ${ptXml("trkpt", c)}`).join("\n")}\n    </trkseg>`).join("\n")}\n  </trk>\n`).join("");
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Route workshop" xmlns="http://www.topografix.com/GPX/1/1">\n${wpt}${rte}${trk}</gpx>\n`;
  }

  // Notes for one piece of a split file: those nearest to it.
  function notesForPiece(f, pieces, idx) {
    return poisFor([f]).filter((q) => {
      let best = 0, bd = Infinity;
      pieces.forEach((pc, i) => { const n = nearOnFile({ parts: pc.segs }, q.lat, q.lng); if (n && n.d < bd) { bd = n.d; best = i; } });
      return best === idx;
    });
  }

  // ---------- saving into a folder you choose ----------
  // Chrome and Edge on a computer can save into a folder: the Download button
  // opens the folder picker, starting in the folder used last time for that
  // format (tracks and routes are remembered separately). Android phones can do
  // it too, but their folder screen refuses the main storage and Downloads
  // folders, so phones are asked first: Downloads, or pick a folder. Elsewhere
  // the browser's own Downloads folder is used.
  const canPickFolder = typeof window.showDirectoryPicker === "function";
  async function kvGet(key) {
    const d = await db();
    return new Promise((res) => { const r = d.transaction("kv").objectStore("kv").get(key); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); });
  }
  async function kvPut(key, val) {
    const d = await db();
    d.transaction("kv", "readwrite").objectStore("kv").put(val, key);
  }
  // Where to save: a folder, null for the browser's Downloads, or "cancel".
  async function pickFolder(fmt) {
    if (!canPickFolder) return null;
    return onPhone() ? askWhere(fmt) : openFolderPicker(fmt);
  }
  // Phones: the question. Backing out of the folder screen returns to it.
  async function askWhere(fmt) {
    const dlg = $("where-dlg"), pick = $("where-pick");
    let last;
    try { last = await kvGet(`dir.${fmt}`); } catch (e) { /* none yet */ }
    $("where-last").textContent = last ? `Last folder you picked: "${last.name}".` : "";
    return new Promise((resolve) => {
      let dir = "cancel";
      $("where-downloads").onclick = () => { dir = null; dlg.close(); };
      $("where-cancel").onclick = () => dlg.close();
      pick.onclick = async () => { // opens from this tap, while it still counts
        pick.disabled = true;
        const d = await openFolderPicker(fmt);
        pick.disabled = false;
        if (d === "cancel" || !dlg.open) return;
        dir = d;
        dlg.close();
      };
      dlg.onclose = () => resolve(dir);
      dlg.showModal();
    });
  }
  async function openFolderPicker(fmt) {
    let start;
    try { start = await kvGet(`dir.${fmt}`); } catch (e) { /* none yet */ }
    const opts = { id: `workshop-${fmt}`, mode: "readwrite" };
    if (start) opts.startIn = start;
    try {
      const dir = await window.showDirectoryPicker(opts);
      try { await kvPut(`dir.${fmt}`, dir); } catch (e) { /* can't remember it */ }
      renderFolderInfo();
      return dir;
    } catch (e) {
      if (e.name === "AbortError") return "cancel";
      return null; // not allowed here: fall back to Downloads
    }
  }
  // files: [{ name, text }] → into dir, or the browser's Downloads
  async function saveFiles(dir, files) {
    if (!files.length) return 0;
    if (dir) {
      const exists = [];
      for (const f of files) { try { await dir.getFileHandle(f.name); exists.push(f.name); } catch (e) { /* new */ } }
      if (exists.length && !confirm(`${exists.length === 1 ? `${exists[0]} is` : `${exists.length} files are`} already in "${dir.name}":\n\n${exists.join("\n")}\n\nReplace ${exists.length === 1 ? "it" : "them"}?`)) return 0;
      for (const f of files) {
        const h = await dir.getFileHandle(f.name, { create: true });
        const w = await h.createWritable();
        await w.write(f.text);
        await w.close();
      }
      toast(`Saved ${files.length === 1 ? files[0].name : `${files.length} files`} to "${dir.name}"`, 5000);
      return files.length;
    }
    files.forEach((f, i) => setTimeout(() => download(f.text, f.name.replace(/\.gpx$/, ""), true), i * 400));
    return files.length;
  }
  async function renderFolderInfo() {
    const el = $("folder-info");
    if (!el) return;
    if (!canPickFolder) { el.textContent = "Saves to your browser's Downloads folder. (Choosing a folder works in Chrome or Edge on a computer.)"; return; }
    if (onPhone()) { el.textContent = "Each time, you'll be asked: save to Downloads, or pick a folder."; return; }
    let t, r;
    let w;
    try { [t, r, w] = await Promise.all([kvGet("dir.track"), kvGet("dir.route"), kvGet("dir.notes")]); } catch (e) { /* none */ }
    const nm = (d) => (d ? `"${d.name}"` : "not chosen yet");
    el.textContent = `You'll pick the folder each time, starting in the last one used. Tracks: ${nm(t)} · Routes: ${nm(r)} · Notes: ${nm(w)}.`;
  }

  async function downloadEach() {
    const fmt = fmtNow();
    const dir = await pickFolder(fmt); // first, while the click still counts
    if (dir === "cancel") return;
    const files = W.files.filter((f) => on(f));
    const out = []; // { name, text }
    const routeNotes = [];
    // Notes only: waypoints, no line, so the routes already on the GPS stay put.
    if (fmt === "notes") {
      files.forEach((f) => { const p = poisFor([f]); if (p.length) out.push({ text: gpxDoc({ pois: p }), name: `${baseName(f)}_wpt.gpx` }); });
      if (!out.length) return toast("The checked files have no POIs yet");
      return saveFiles(dir, out);
    }
    for (const f of files) {
      if (f.notesOnly) { // no line: its notes as waypoints, whatever the format
        const p = poisFor([f]);
        if (p.length) out.push({ text: gpxDoc({ pois: p }), name: `${baseName(f)}_wpt.gpx` });
        continue;
      }
      if (fmt === "route") {
        const { rtes, dev } = routePieces(f);
        out.push({ text: gpxDoc({ rtes, pois: poisFor([f]) }), name: `${baseName(f)}_rte.gpx` });
        if (dev > 0) routeNotes.push(`${baseName(f)}: within ${fmtDev(dev)}`);
      } else {
        const pieces = await trackPieces(f);
        if (!pieces) continue;
        pieces.forEach((pc, i) => out.push({
          text: gpxDoc({ trks: [pc], pois: pieces.length > 1 ? notesForPiece(f, pieces, i) : poisFor([f]) }),
          name: `${pc.name}_trk.gpx`,
        }));
      }
    }
    const n = await saveFiles(dir, out);
    if (n && routeNotes.length) setTimeout(() => toast(`Routes thinned to ${ROUTE_MAX} points (${routeNotes.join("; ")} of the original line)`, 6000), dir ? 5200 : out.length * 400);
  }

  async function downloadCombined() {
    const fmt = fmtNow();
    const dir = await pickFolder(fmt);
    if (dir === "cancel") return;
    const files = W.files.filter((f) => on(f));
    if (fmt === "notes") {
      const p = poisForAll(files);
      if (!p.length) return toast("The checked files have no POIs yet");
      return saveFiles(dir, [{ text: gpxDoc({ pois: p }), name: "POIs_wpt.gpx" }]);
    }
    if (fmt === "route") {
      const rtes = files.filter((f) => !f.notesOnly).flatMap((f) => routePieces(f).rtes);
      return saveFiles(dir, [{ text: gpxDoc({ rtes, pois: poisForAll(files) }), name: "Routes_rte.gpx" }]);
    }
    const trks = [];
    for (const f of files.filter((x) => !x.notesOnly)) {
      const pieces = await trackPieces(f);
      if (!pieces) return;
      trks.push(...pieces);
    }
    saveFiles(dir, [{ text: gpxDoc({ trks, pois: poisForAll(files) }), name: "Routes_trk.gpx" }]);
  }

  function renderFmtInfo() {
    const files = W.files.filter((f) => on(f));
    const el = $("fmt-info");
    if (!el) return;
    if (!files.length) { el.textContent = ""; return; }
    const route = fmtNow() === "route";
    if (fmtNow() === "notes") {
      el.textContent = files.map((f) => `${baseName(f)}: ${poisFor([f]).length} note${poisFor([f]).length === 1 ? "" : "s"}`).join(" · ") + " → waypoints only, no line.";
      return;
    }
    el.textContent = files.map((f) => {
      if (f.notesOnly) { const n = poisFor([f]).length; return `${baseName(f)}: ${n} note${n === 1 ? "" : "s"}, waypoints only`; }
      const P = pointCount(f.parts);
      if (route) return `${baseName(f)}: ${P.toLocaleString("en-US")} points → ${f.parts.length > 1 ? `${f.parts.length} routes` : "1 route"} of up to ${ROUTE_MAX}`;
      if (P <= TRACK_MAX) return `${baseName(f)}: ${P.toLocaleString("en-US")} points, 1 track`;
      const n = Math.ceil(P / (TRACK_MAX - 2));
      return `${baseName(f)}: ${P.toLocaleString("en-US")} points → ${n} parts${n > ASK_ABOVE ? " (you'll be asked how many)" : ""}`;
    }).join(" · ");
  }

  // ---------- joining and merging ----------

  // In the order listed, each part flipped if that makes its start nearer the
  // line so far. Returns the largest gap bridged (metres).
  function joinParts(f) {
    let line = f.parts[0].slice(), gap = 0;
    f.parts.slice(1).forEach((p) => {
      const end = line[line.length - 1];
      const flip = distM(end, p[p.length - 1]) < distM(end, p[0]);
      const q = flip ? p.slice().reverse() : p;
      gap = Math.max(gap, distM(end, q[0]));
      line = line.concat(distM(end, q[0]) < 1 ? q.slice(1) : q);
    });
    f.parts = [line];
    return gap;
  }

  function renderMerge(f) {
    const sel = $("merge-file");
    // Only the picked ride's own files: one not on a ride yet has to be put on
    // it first ("+ Ride" in Files). "All rides" offers every file.
    const routes = W.files.filter((x) => x.id !== f.id && !x.notesOnly);
    const others = allRides() || !curRide() ? routes : routes.filter((x) => x.ride === curRide());
    const keep = sel.value;
    sel.textContent = "";
    if (!others.length) sel.append(new Option(routes.length ? "No other files on this ride" : "Add another file first", ""));
    others.forEach((x) => sel.append(new Option(`${x.name} (${fmt(fileLength(x))})`, String(x.id))));
    if (others.some((x) => String(x.id) === keep)) sel.value = keep;
    $("btn-merge-after").disabled = $("btn-merge-before").disabled = !others.length;
  }

  function merge(where) {
    const f = W.files.find((x) => x.id === W.sel);
    const other = W.files.find((x) => String(x.id) === $("merge-file").value);
    if (!f || !other) return;
    const join = $("merge-join").checked;
    const added = JSON.parse(JSON.stringify(other.parts)); // its own copy: edits here don't touch the other file
    const addedCols = other.parts.map((_, i) => partColor(other, i));
    let gap = 0;
    edit((g) => {
      // Where the files meet, turn the added file round if it's drawn the other way.
      if (where === "after") {
        const end = g.parts[g.parts.length - 1].at(-1);
        if (distM(end, added.at(-1).at(-1)) < distM(end, added[0][0])) { added.reverse(); added.forEach((p) => p.reverse()); addedCols.reverse(); }
        g.parts.push(...added);
      } else {
        const start = g.parts[0][0];
        if (distM(start, added[0][0]) < distM(start, added.at(-1).at(-1))) { added.reverse(); added.forEach((p) => p.reverse()); addedCols.reverse(); }
        g.parts.unshift(...added);
      }
      if (join) gap = joinParts(g);
    }, "Merged");
    if (!join) {
      // the added parts keep the colours they had
      const at = where === "after" ? f.parts.length - added.length : 0;
      addedCols.forEach((c, i) => { if (f.partColors && f.partColors[at + i] != null) f.partColors[at + i] = c; });
    }
    const moved = W.pois.filter((q) => q.fileId === other.id);
    moved.forEach((q) => (q.fileId = f.id));
    other.visible = false;
    W.a = W.b = null;
    save();
    renderAll(false);
    const how = join ? `joined into one line${gap > 50 ? ` (gap bridged with a straight line: ${fmtGap(gap)})` : ""}` : `added as part${added.length > 1 ? "s" : ""}`;
    toast(`${other.name} ${how}. ${other.name} is now hidden.`, 5000);
  }

  // ---------- elevation profile ----------
  // The selected file's parts end to end, each in its own colour. Hover or
  // drag to see a spot on the map; tap to set A, tap again for B.

  const hasEle = (p) => p.filter((c) => Number.isFinite(c[2])).length >= p.length * 0.9;
  // Climb and descent, smoothed so GPS/DEM noise doesn't add up (see Geo.climbStats).
  const climb = (pts) => Geo.climbOfCoords(pts);
  const fmtUpDown = (c) => `↑ ${Units.fmtElev(c.up)} ↓ ${Units.fmtElev(c.down)}`;

  const P = { f: null, pts: [], total: 0, ro: null, hover: null, busy: false };

  function profileData(f) {
    const pts = [];
    let x = 0;
    f.parts.forEach((p, pi) => {
      const ok = hasEle(p);
      p.forEach((c, i) => {
        if (i) x += distM(p[i - 1], c);
        pts.push({ x, e: ok && Number.isFinite(c[2]) ? c[2] : null, part: pi, idx: i, c });
      });
    });
    return { pts, total: x };
  }

  function renderProfile() {
    const f = W.files.find((x) => x.id === W.sel);
    const box = $("wprof");
    box.hidden = !f;
    if (!f) { P.f = null; hideHover(); return; }
    P.f = f;
    Object.assign(P, profileData(f));
    const anyEle = P.pts.some((q) => q.e != null);
    const allEle = f.parts.every(hasEle);
    $("wprof-title").textContent = `Elevation · ${f.name}`;
    $("wprof-none").hidden = allEle && !P.busy;
    $("wprof-box").hidden = !anyEle;
    if (!P.busy) {
      $("wprof-none-text").textContent = anyEle ? "Some parts have no elevation." : "No elevation in this file.";
      $("btn-ele").hidden = false;
    }
    let stats = `${fmt(P.total)} · ${fmtUpDown(climb(f.parts.flat()))}`;
    if (W.a && W.b && W.a.part === W.b.part) {
      const [i, j] = [Math.min(W.a.idx, W.b.idx), Math.max(W.a.idx, W.b.idx)];
      const seg = f.parts[W.a.part].slice(i, j + 1);
      stats = `A–B ${fmt(lengthOf(seg))} · ${fmtUpDown(climb(seg))} · whole file ${fmt(P.total)}`;
    }
    $("wprof-stats").textContent = stats;
    if (anyEle) drawProfile();
  }

  function niceStep(span, n) {
    const raw = span / n, mag = 10 ** Math.floor(Math.log10(raw)), r = raw / mag;
    return (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10) * mag;
  }

  function drawProfile() {
    const el = $("wprof-box"), f = P.f;
    if (!f || el.hidden) return;
    const W_ = el.clientWidth, H = el.clientHeight;
    if (!W_ || !H) return;
    const L = 44, R = 8, T = 16, B = 18;
    const es = P.pts.filter((q) => q.e != null).map((q) => q.e);
    let lo = Math.min(...es), hi = Math.max(...es);
    const pad = Math.max(10, (hi - lo) * 0.08);
    lo -= pad; hi += pad;
    const X = (x) => L + (P.total ? (x / P.total) * (W_ - L - R) : 0);
    const Y = (e) => T + (1 - (e - lo) / (hi - lo)) * (H - T - B);
    P.X = X; P.L = L; P.R = R; P.W = W_;
    let svg = "";
    // grid + axes (in display units)
    const toU = (m) => Units.elev(m), fromU = (u) => (Units.metric ? u : u / 3.28084);
    const es0 = niceStep(toU(hi) - toU(lo), 3);
    for (let u = Math.ceil(toU(lo) / es0) * es0; u <= toU(hi); u += es0) {
      const y = Y(fromU(u));
      svg += `<line x1="${L}" x2="${W_ - R}" y1="${y}" y2="${y}" stroke="#2f383c"/><text x="${L - 4}" y="${y + 4}" text-anchor="end">${Math.round(u).toLocaleString("en-US")}</text>`;
    }
    const dU = Units.dist(P.total), ds = niceStep(dU || 1, Math.max(2, Math.floor((W_ - L) / 90)));
    for (let u = 0; u <= dU + 1e-9; u += ds) {
      const x = X((u / (dU || 1)) * P.total);
      svg += `<text x="${x}" y="${H - 3}" text-anchor="middle">${+u.toFixed(2)}</text>`;
    }
    svg += `<text x="${W_ - R}" y="${H - 3}" text-anchor="end">${Units.distUnit()}</text><text x="${L - 4}" y="${T - 5}" text-anchor="end">${Units.elevUnit()}</text>`;
    // A–B band
    if (W.a && W.b && W.a.part === W.b.part) {
      const q = (p) => P.pts.find((k) => k.part === p.part && k.idx === p.idx);
      const xa = X(q(W.a).x), xb = X(q(W.b).x);
      svg += `<rect x="${Math.min(xa, xb)}" y="${T}" width="${Math.abs(xb - xa)}" height="${H - T - B}" fill="#ff6a00" opacity="0.18"/>`;
    }
    // each part: filled area + line, in its colour
    f.parts.forEach((_, pi) => {
      const q = P.pts.filter((k) => k.part === pi && k.e != null);
      if (q.length < 2) return;
      const col = partColor(f, pi);
      const line = q.map((k, i) => `${i ? "L" : "M"}${X(k.x).toFixed(1)},${Y(k.e).toFixed(1)}`).join("");
      svg += `<path d="${line}L${X(q[q.length - 1].x).toFixed(1)},${H - B}L${X(q[0].x).toFixed(1)},${H - B}Z" fill="${col}" opacity="0.22"/>`;
      svg += `<path d="${line}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round"/>`;
      if (pi > 0) { const x = X(q[0].x); svg += `<line x1="${x}" x2="${x}" y1="${T}" y2="${H - B}" stroke="#9aa4a8" stroke-dasharray="3 3"/>`; }
      if (f.parts.length > 1) svg += `<text x="${X(q[0].x) + 4}" y="${T + 10}" style="fill:${col}">${pi + 1}</text>`;
    });
    // A / B
    [["A", W.a, "#ff6a00"], ["B", W.b, "#b4235a"]].forEach(([lab, p, col]) => {
      if (!p) return;
      const k = P.pts.find((q) => q.part === p.part && q.idx === p.idx);
      if (!k) return;
      const x = X(k.x);
      svg += `<line x1="${x}" x2="${x}" y1="${T}" y2="${H - B}" stroke="${col}" stroke-width="2"/><text x="${x}" y="${T - 4}" text-anchor="middle" class="read" style="fill:${col}">${lab}</text>`;
    });
    // notes near this file, at their spot along it
    W.pois.forEach((q) => {
      if (q.fileId !== f.id) return;
      const n = nearOnFile(f, q.lat, q.lng);
      if (!n) return;
      const k = KINDS[q.kind] || KINDS.note, x = X(n.x);
      svg += `<line x1="${x}" x2="${x}" y1="${T + 8}" y2="${H - B}" stroke="${k.color}" stroke-opacity="0.5" stroke-dasharray="1 3"/><circle cx="${x}" cy="${T + 2}" r="7" fill="${k.color}" stroke="#14181a" stroke-width="1.5"><title>${esc(q.title || k.label)}</title></circle><text x="${x}" y="${T + 6}" text-anchor="middle" style="fill:#14181a;stroke:none;font-weight:700;font-size:10px">${esc(k.letter)}</text>`;
    });
    // hover
    if (P.hover && P.hover.e != null) {
      const x = X(P.hover.x), y = Y(P.hover.e);
      const txt = `${fmt(P.hover.x)} · ${Units.fmtElev(P.hover.e)}`;
      const right = x > W_ * 0.6;
      svg += `<line x1="${x}" x2="${x}" y1="${T}" y2="${H - B}" stroke="#e7e9e5" stroke-dasharray="2 3"/><circle cx="${x}" cy="${y}" r="4" fill="#fff" stroke="#14181a" stroke-width="2"/>`;
      svg += `<text x="${right ? x - 6 : x + 6}" y="${T + 10}" text-anchor="${right ? "end" : "start"}" class="read">${txt}</text>`;
    }
    el.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg">${svg}</svg>`;
  }

  function nearestAt(clientX) {
    const r = $("wprof-box").getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - r.left - P.L) / (P.W - P.L - P.R)));
    const x = frac * P.total;
    let lo = 0, hi = P.pts.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (P.pts[m].x < x) lo = m; else hi = m; }
    return Math.abs(P.pts[lo].x - x) <= Math.abs(P.pts[hi].x - x) ? P.pts[lo] : P.pts[hi];
  }

  function showHover(k) {
    P.hover = k;
    drawProfile();
    if (!W.map) return;
    const pos = { lat: k.c[1], lng: k.c[0] };
    if (!W.hoverMarker) W.hoverMarker = new google.maps.Marker({ map: W.map, zIndex: 10, clickable: false, icon: { path: google.maps.SymbolPath.CIRCLE, scale: 7, fillColor: "#ffffff", fillOpacity: 1, strokeColor: "#14181a", strokeWeight: 3 } });
    W.hoverMarker.setPosition(pos);
    W.hoverMarker.setMap(W.map);
    if (!W.map.getBounds()?.contains(pos)) W.map.panTo(pos);
  }
  function hideHover() {
    P.hover = null;
    if (W.hoverMarker) W.hoverMarker.setMap(null);
    if (P.f) drawProfile();
  }

  function setABAt(k) {
    const pt = { part: k.part, idx: k.idx };
    if (!W.a || (W.a && W.b)) { W.a = pt; W.b = null; }
    else W.b = pt;
    renderAll(false);
  }

  // Elevation lookup for files without it (Copernicus DEM via Open-Meteo, as
  // on Base Camp): sampled along the line, then filled in between.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function lookUpElevation(f, onProgress) {
    const lines = f.parts.filter((p) => !hasEle(p));
    const cums = lines.map((line) => { const c = [0]; for (let i = 1; i < line.length; i++) c.push(c[i - 1] + distM(line[i - 1], line[i])); return c; });
    const totalM = cums.reduce((s, c) => s + c[c.length - 1], 0);
    const spacing = Math.max(150, totalM / 1500);
    const jobs = [];
    lines.forEach((line, li) => {
      let next = 0;
      line.forEach((c, i) => { if (cums[li][i] >= next || i === line.length - 1) { jobs.push({ line, i }); next = cums[li][i] + spacing; } });
    });
    const batches = [];
    for (let k = 0; k < jobs.length; k += 100) batches.push(jobs.slice(k, k + 100));
    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      const started = Date.now();
      onProgress(`Looking up elevation: ${b * 100} of ${jobs.length} points, about ${Math.ceil(((batches.length - b) * 12000) / 60000)} min left…`);
      let res;
      for (let attempt = 0; attempt < 4; attempt++) {
        res = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${batch.map((j) => j.line[j.i][1].toFixed(5)).join(",")}&longitude=${batch.map((j) => j.line[j.i][0].toFixed(5)).join(",")}`);
        if (res.status !== 429) break;
        onProgress("The elevation service asked us to slow down; retrying in a minute…");
        await sleep(65000);
      }
      if (!res.ok) throw new Error(res.status === 429 ? "the elevation service's free limit is used up for now; try again in an hour" : `elevation service returned ${res.status}`);
      const { elevation } = await res.json();
      batch.forEach((j, k) => (j.ele = elevation[k]));
      if (b < batches.length - 1) await sleep(Math.max(0, 12000 - (Date.now() - started)));
    }
    lines.forEach((line, li) => {
      const cum = cums[li], samples = jobs.filter((j) => j.line === line);
      let s = 0;
      line.forEach((c, i) => {
        while (s < samples.length - 2 && cum[samples[s + 1].i] < cum[i]) s++;
        const a = samples[s], b = samples[Math.min(s + 1, samples.length - 1)];
        const span = cum[b.i] - cum[a.i];
        const t = span > 0 ? Math.min(1, Math.max(0, (cum[i] - cum[a.i]) / span)) : 0;
        c[2] = Math.round((a.ele + (b.ele - a.ele) * t) * 10) / 10;
      });
    });
  }

  // ---------- send to Public Map ----------
  // Uses Base Camp's sign-in on this device (same site), so routes go
  // straight into a ride without downloading and re-uploading.

  const T = { api: "", pw: "", rides: [], ride: null };
  const read = (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };

  async function tapi(method, path, body, query) {
    const q = query ? `?${new URLSearchParams(query)}` : "";
    const res = await fetch(`${T.api}${path}${q}`, {
      method,
      headers: { Authorization: `Bearer ${T.pw}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(res.status === 401 ? "The admin sign-in on this device has expired. Sign in on Base Camp again." : data.error || `Error ${res.status}`);
    return data;
  }

  // ---------- your other devices ----------
  // One copy of the Workshop (files, POIs, colours, which ride each file is
  // on) kept by your Worker. Save sends this device's copy; Get replaces this
  // device's with it. Both ask first when they would replace something.
  const deviceName = () => { const u = navigator.userAgent; return /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android phone" : /Mac/.test(u) ? "Mac" : /Windows/.test(u) ? "Windows computer" : "computer"; };
  const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); };
  T.meta = undefined;
  async function syncState() {
    const el = $("sync-state");
    try {
      T.meta = await tapi("GET", "/admin/workshop", undefined, { meta: "1" });
      el.textContent = T.meta ? `Last export: ${ago(T.meta.savedAt)}, from a ${T.meta.device || "device"}: ${T.meta.files} file${T.meta.files === 1 ? "" : "s"}, ${T.meta.pois} POI${T.meta.pois === 1 ? "" : "s"}.` : "Nothing exported yet.";
      $("btn-sync-down").disabled = !T.meta;
    } catch (e) {
      T.meta = undefined;
      el.textContent = /not found/i.test(e.message) ? "Your Worker needs the latest update for this: paste the new worker.js in Cloudflare." : `Couldn't check: ${e.message}`;
      $("btn-sync-up").disabled = $("btn-sync-down").disabled = /not found/i.test(e.message);
    }
  }
  function armSync(btn, text) {
    if (btn.dataset.armed === "1") { btn.dataset.armed = ""; btn.textContent = btn.dataset.label; return true; }
    btn.dataset.label = btn.dataset.label || btn.textContent;
    btn.dataset.armed = "1";
    btn.textContent = text;
    setTimeout(() => { if (btn.dataset.armed === "1") { btn.dataset.armed = ""; btn.textContent = btn.dataset.label; } }, 5000);
    return false;
  }
  async function syncUp() {
    const btn = $("btn-sync-up"), msg = $("sync-msg");
    if (T.meta && !armSync(btn, `Replace the export from ${ago(T.meta.savedAt)}? Tap again`)) return;
    btn.disabled = true;
    msg.className = "hint";
    msg.textContent = "Exporting…";
    try {
      const body = JSON.stringify({ v: 1, files: packFiles(), pois: W.pois || [] });
      const res = await fetch(`${T.api}/admin/workshop?${new URLSearchParams({ device: deviceName(), files: W.files.length, pois: (W.pois || []).length })}`, { method: "PUT", headers: { Authorization: `Bearer ${T.pw}`, "Content-Type": "application/json" }, body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      msg.textContent = `✓ Exported ${W.files.length} file${W.files.length === 1 ? "" : "s"}. On your other device, open the Workshop and tap Import.`;
      await syncState();
    } catch (e) { msg.className = "hint bad"; msg.textContent = `Not exported: ${e.message}`; }
    btn.disabled = false;
  }
  async function syncDown() {
    const btn = $("btn-sync-down"), msg = $("sync-msg");
    if (W.files.length && !armSync(btn, `Replace the ${W.files.length} file${W.files.length === 1 ? "" : "s"} on this device? Tap again`)) return;
    btn.disabled = true;
    msg.className = "hint";
    msg.textContent = "Importing…";
    try {
      const res = await fetch(`${T.api}/admin/workshop`, { headers: { Authorization: `Bearer ${T.pw}` }, cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      if (!Array.isArray(data.files)) throw new Error("the saved copy isn't Workshop data");
      const before = { files: W.files, pois: W.pois, seq: W.seq };
      select(null);
      W.files = data.files.map((f) => ({ ...f, history: [] }));
      W.files.forEach(ensurePartColors);
      W.seq = Math.max(1, ...W.files.map((f) => f.id + 1));
      W.pois = Array.isArray(data.pois) ? data.pois : [];
      save();
      renderAll(true);
      rideFacts();
      msg.textContent = `✓ Imported ${W.files.length} file${W.files.length === 1 ? "" : "s"} (exported ${T.meta ? ago(T.meta.savedAt) : "earlier"}).`;
      toast("Imported: this device's files replaced", 6000, () => { W.files = before.files; W.pois = before.pois; W.seq = before.seq; save(); renderAll(true); rideFacts(); msg.textContent = "Put back what this device had."; });
    } catch (e) { msg.className = "hint bad"; msg.textContent = `Not imported: ${e.message}`; }
    btn.disabled = false;
  }

  async function initSend() {
    T.api = read("admin.api").replace(/\/$/, "");
    T.pw = read("admin.pw");
    const signedOut = () => { $("send-signin").hidden = false; $("send-form").hidden = true; $("ride-signin").hidden = false; $("ride-ui").hidden = true; $("sync-signin").hidden = false; $("sync-ui").hidden = true; $("all-rides-box").hidden = true; renderAll(false); };
    if (!T.api || !T.pw) return signedOut();
    try {
      await tapi("GET", "/admin/check");
      T.rides = await tapi("GET", "/rides");
    } catch (e) {
      return signedOut();
    }
    $("send-signin").hidden = true;
    $("send-form").hidden = false;
    $("ride-signin").hidden = true;
    $("ride-ui").hidden = false;
    $("sync-signin").hidden = true;
    $("sync-ui").hidden = false;
    fillRidePicker(new URLSearchParams(location.search).get("ride") || read("workshop.ride"));
    await loadSendRide();
    focusRide(true);
    syncState();
  }

  // Newest first: live, then planned by start date, then finished.
  function fillRidePicker(want) {
    const sel = $("send-ride");
    sel.textContent = "";
    const st = (r) => (r.archived ? 2 : r.startUtc && Date.parse(r.startUtc) <= Date.now() ? 0 : 1);
    const order = [...T.rides].sort((a, b) => st(a) - st(b) || (st(a) === 2 ? String(b.startDate || "").localeCompare(String(a.startDate || "")) : String(a.startDate || "9").localeCompare(String(b.startDate || "9"))));
    if (!order.length) sel.append(new Option("No rides yet: tap + New ride", ""));
    order.forEach((r) => sel.append(new Option(`${r.name || r.id}${st(r) === 0 ? " (live)" : st(r) === 2 ? " (finished)" : ""}`, r.id)));
    if (want && T.rides.some((r) => r.id === want)) sel.value = want;
    $("all-rides-box").hidden = !order.length;
  }

  function rideFacts() {
    const r = T.ride, box = $("ride-facts"), edit = $("ride-edit");
    edit.setAttribute("aria-disabled", r ? "false" : "true");
    if (!r) { box.textContent = T.rides.length ? "" : "Make your first ride: give it a name, then put routes on it from the files below."; return; }
    edit.href = `admin.html?from=workshop#ride=${encodeURIComponent(r.id)}`;
    const live = !r.archived && r.startUtc && Date.parse(r.startUtc) <= Date.now();
    const day = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
    const mains = (r.routes || []).filter((x) => x.role === "main").length, alts = (r.routes || []).length - mains;
    const mine = W.files.filter((f) => f.ride === r.id).length;
    box.textContent = [
      r.archived ? "Finished" : live ? "Live now" : "Planned",
      r.startDate ? `${live || r.archived ? "Started" : "Starts"} ${day(r.startDate)}` : "No start date yet",
      (r.routes || []).length ? `On the map: ${mains} main${alts ? `, ${alts} alternate` : ""} route${mains + alts === 1 ? "" : "s"}` : "No routes on the map yet",
      `${mine} file${mine === 1 ? "" : "s"} here`,
    ].join(" · ");
  }

  async function loadSendRide() {
    const id = $("send-ride").value;
    try { if (id) localStorage.setItem("workshop.ride", id); } catch (e) { /* private mode */ }
    T.ride = null;
    if (id) {
      try { T.ride = await tapi("GET", `/rides/${encodeURIComponent(id)}`); } catch (e) { $("send-msg").className = "hint bad"; $("send-msg").textContent = e.message; }
    }
    $("send-to-name").textContent = T.ride ? T.ride.name : "the ride picked at the top";
    rideFacts();
    if (W.sel != null && !inRide(W.files.find((f) => f.id === W.sel) || {})) select(null);
    renderAll(false);
    const tgt = $("send-target");
    const keep = tgt.value;
    tgt.textContent = "";
    tgt.append(new Option("New main route", "new:main"), new Option("New alternate route", "new:alt"));
    (T.ride?.routes || []).forEach((r) => tgt.append(new Option(`Replace: ${r.name}${r.role === "alt" ? " (alternate)" : ""}`, `rep:${r.id}`)));
    if ([...tgt.options].some((o) => o.value === keep)) tgt.value = keep;
    updateSendButtons();
  }

  // The Send button sends the files checked in the Files list.
  const sendFiles = () => W.files.filter((f) => on(f) && !f.notesOnly); // notes files never go to the tracker
  function updateSendButtons() {
    if (!$("send-form") || $("send-form").hidden) return;
    const files = sendFiles();
    const target = $("send-target").value;
    const rep = target.startsWith("rep:");
    const btn = $("btn-send");
    const what = files.length === 1 ? `"${routeName(files[0])}"` : `${files.length} files`;
    const old = rep ? T.ride?.routes.find((r) => r.id === target.slice(4)) : null;
    btn.textContent = !files.length ? "Check a file in the Files list to send it" : rep ? `Replace "${old?.name}" with ${what}` : `Send ${what} as new ${target === "new:alt" ? "alternate" : "main"} route${files.length > 1 ? "s" : ""}`;
    btn.disabled = !T.ride || !files.length || (rep && files.length > 1);
    btn.title = rep && files.length > 1 ? "Replace works with one file at a time: leave only one file checked" : "";
    const notes = notesToSend();
    $("btn-send-notes").disabled = !T.ride || !notes.length;
    $("btn-send-notes").textContent = notes.length ? `Send ${notes.length} POI${notes.length === 1 ? "" : "s"} to the planner` : "Send POIs to the planner (check a file with POIs)";
    // What each button does, for its "?" (hover on a computer, tap on a phone)
    $("tip-send").textContent = rep
      ? "Replaces the chosen route with the one checked file."
      : target === "new:alt"
        ? "Adds each checked file to this ride as an alternate: a side option, like a bypass."
        : "Adds each checked file to this ride as part of its main route.";
    $("tip-send-notes").textContent = "Sends the checked files' POIs to this ride's planner. Only you see them. Open the planner once with signal to keep them for offline.";
  }
  // "?" help: tap opens it (phones can't hover), tapping anywhere else closes it.
  document.querySelectorAll(".qtip").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const w = b.closest(".qwrap"), was = w.classList.contains("open");
    document.querySelectorAll(".qwrap.open").forEach((x) => x.classList.remove("open"));
    w.classList.toggle("open", !was);
  }));
  document.addEventListener("click", () => document.querySelectorAll(".qwrap.open").forEach((x) => x.classList.remove("open")));

  // Notes of the checked files (route files and notes files), for the planner.
  // They stay private: only the planner on a device signed in as admin shows them.
  function notesToSend() {
    const files = W.files.filter((f) => on(f));
    return poisFor(files).map(plannerNote);
  }
  const plannerNote = (q) => {
    const k = KINDS[q.kind] || KINDS.note;
    return { id: q.id, lat: q.lat, lng: q.lng, title: q.title || k.label, note: q.note || "", kind: q.kind, letter: k.letter, color: k.color, src: fileOf(q) ? baseName(fileOf(q)) : "" };
  };
  // One POI to a ride's planner (or out of it). The Worker swaps all POIs of a
  // file at once, so that file's others are sent back with it, as they were.
  let plannerJob = Promise.resolve();
  function putOne(rideId, note, remove) {
    const job = plannerJob.then(async () => {
      const path = `/admin/rides/${encodeURIComponent(rideId)}/notes`;
      const there = (await tapi("GET", path)).notes || [];
      const srcs = new Set(there.filter((n) => n.id === note.id).map((n) => n.src));
      if (!remove) srcs.add(note.src);
      if (!srcs.size) return;
      const notes = there.filter((n) => srcs.has(n.src) && n.id !== note.id);
      if (!remove) notes.push(note);
      await tapi("PUT", path, { notes, sources: [...srcs] });
    });
    plannerJob = job.catch(() => {});
    return job;
  }
  // "Send to planner" on a POI's own card and in the full-screen panel.
  function sendButton(b, q, done) {
    b.className = "poi-send primary";
    b.hidden = !T.ride;
    b.disabled = false;
    b.textContent = T.ride && q.sent === T.ride.id ? "Update in planner" : "Send to planner";
    b.onclick = async () => {
      const ride = T.ride;
      if (!ride) return;
      b.disabled = true;
      b.textContent = "Sending…";
      if (!fileOf(q)) { q.fileId = poiFile().id; renderList(); }
      try {
        await putOne(ride.id, plannerNote(q));
        q.sent = ride.id;
        await save();
        done();
        toast(`"${q.title || (KINDS[q.kind] || KINDS.note).label}" is in ${ride.name}'s planner`, 5000);
      } catch (err) {
        sendButton(b, q, done);
        toast(err instanceof TypeError ? "Couldn't send it: no signal. It's saved here, so try again later." : `Couldn't send it: ${err.message}`, 6000);
      }
    };
  }
  // A deleted POI that was sent from its card leaves the planner too.
  // Returns what Undo does, or null if it was never sent.
  function dropSent(q) {
    if (!q.sent || !T.pw) return null;
    const ride = q.sent, note = plannerNote(q);
    const failed = () => toast("Couldn't reach the planner, so nothing changed there.", 6000);
    putOne(ride, note, true).catch(failed);
    return () => putOne(ride, note).catch(failed);
  }

  async function sendNotes() {
    const msg = $("send-msg"), ride = T.ride;
    const notes = notesToSend();
    if (!ride || !notes.length) return;
    const sources = [...new Set(W.files.filter((f) => on(f)).map(baseName))];
    msg.className = "hint";
    msg.textContent = "Sending notes…";
    try {
      const r = await tapi("PUT", `/admin/rides/${ride.id}/notes`, { notes, sources });
      msg.className = "hint ok";
      msg.textContent = `Sent ${r.sent} note${r.sent === 1 ? "" : "s"} to ${ride.name}'s planner (${r.count} in all). Only you see them: in the planner, on devices signed in on Base Camp. Reopen the planner with signal to load them.`;
      toast(`${r.sent} note${r.sent === 1 ? "" : "s"} sent to the planner`);
    } catch (err) {
      msg.className = "hint bad";
      msg.textContent = /404|Not found/i.test(err.message) ? "Your Worker needs updating for notes: paste the new worker.js into Cloudflare, then try again." : err.message;
    }
  }

  // Route name as Base Camp makes it from a file name.
  const routeName = (f) => f.name.replace(/\.(gpx|kml|geojson|json)$/i, "").replace(/(_edited)?(_V\d+)?$/i, "").replace(/[_-]+/g, " ").trim() || "Route";

  async function send(files) {
    const msg = $("send-msg");
    const target = $("send-target").value;
    const ride = T.ride;
    msg.className = "hint";
    const done = [], noEle = [];
    try {
      for (const [i, f] of files.entries()) {
        msg.textContent = `Sending ${f.name} (${i + 1} of ${files.length})…`;
        const fileName = `${routeName(f)}.gpx`;
        const geo = Geo.parseRoute(gpx([f]), fileName); // same clean-up as an upload on Base Camp
        let rid, meta;
        if (target.startsWith("rep:")) {
          const old = ride.routes.find((r) => r.id === target.slice(4));
          rid = old.id;
          meta = { name: old.name, role: old.role, file: fileName };
        } else {
          rid = `r-${Date.now().toString(36)}${i}`;
          meta = { name: routeName(f), role: target === "new:alt" ? "alt" : "main", file: fileName };
        }
        T.ride = await tapi("PUT", `/admin/rides/${ride.id}/routes/${rid}`, geo, meta);
        done.push(meta.name);
        if (!Geo.hasElevation(geo)) noEle.push(meta.name);
      }
      await loadSendRide();
      msg.className = "hint ok";
      const adminLink = `admin.html?from=workshop#ride=${encodeURIComponent(ride.id)}`;
      msg.innerHTML = "";
      msg.append(`${target.startsWith("rep:") ? "Replaced" : "Sent"} ${done.map((n) => `"${n}"`).join(", ")} in ${ride.name}. `);
      if (noEle.length) msg.append(`No elevation in ${noEle.map((n) => `"${n}"`).join(", ")}: open `);
      const a = document.createElement("a");
      a.href = adminLink;
      a.textContent = "Edit this ride";
      msg.append(a, noEle.length ? " and tap Add elevation." : "");
      toast(`${done.length} route${done.length > 1 ? "s" : ""} sent to ${ride.name}`);
    } catch (err) {
      msg.className = "hint bad";
      msg.textContent = (done.length ? `Sent ${done.length}, then: ` : "") + err.message;
      if (done.length) loadSendRide();
    }
  }

  // ---------- start ----------

  window.initWorkshopMap = function () {
    W.map = new google.maps.Map($("map"), {
      center: { lat: 44, lng: -120 }, zoom: 6, mapTypeId: "terrain",
      streetViewControl: false, fullscreenControl: false, cameraControl: false, zoomControl: false, disableDoubleClickZoom: true, clickableIcons: true, // tap a place icon: Google's info card
      gestureHandling: "greedy", // one finger moves the map (never "use two fingers"), and the page never zooms under it
      mapTypeControlOptions: { mapTypeIds: ["roadmap", "terrain", "hybrid"] },
    });
    MapNames.above(W.map);
    W.map.addListener("click", (e) => {
      if (!W.adding) return; // a place icon opens Google's card by itself
      if (e.placeId) e.stop?.(); // adding a note: no card, the note goes there
      placePoi(e.latLng);
    });
    // Right-click (long-press on a phone): a note right there, e.g. on a shop
    // or campsite you can see on the map. You type its name.
    W.map.addListener("contextmenu", (e) => quickPoi(e));
    watchPresses($("map"));
    watchMapHold($("map"));
    $("btn-find").hidden = !google.maps.importLibrary; // Google's map only
    // Select-and-copy on a place card: the phone shows its Copy menu through
    // a contextmenu event, so keep the map (and Google) from swallowing it.
    $("map").addEventListener("contextmenu", (e) => { if (inCard(e.target)) e.stopPropagation(); }, true);
    // Two quick taps (A then B) or a tap then a hold mustn't zoom the map in.
    W.map.l?.doubleClickZoom?.disable(); // free maps (Leaflet)
    ["pointerdown", "wheel"].forEach((t) => $("map").addEventListener(t, () => { W.touched = true; }, { capture: true, passive: true }));
    renderAll(false);
    fitRide();
  };

  // Phone: drag bar between the map and the list below (like the Planner's).
  // The map's share is remembered on this device; double-tap to reset.
  function initSplit() {
    const bar = $("wsplit"), lay = document.querySelector(".wlayout");
    const col = document.querySelector(".mapcol"), wrap = document.querySelector(".map-wrap"), panel = document.querySelector(".panel");
    if (!bar || !lay || !col || !panel) return;
    const KEY = "workshop.split", MIN_MAP = 150, MIN_LIST = 90;
    const phone = () => !matchMedia("(min-width: 900px)").matches;
    const h = (el) => el.getBoundingClientRect().height;
    let share = null; // the map column's share of map + list; null = the page's own sizes
    try { const v = parseFloat(localStorage.getItem(KEY)); if (v > 0 && v < 1) share = v; } catch (e) { /* fine */ }
    const room = () => h(col) + h(panel);
    const setCol = (px) => {
      const t = room();
      const lo = h(col) - h(wrap) + MIN_MAP; // the map never under 150 px, the profile kept whole
      px = Math.max(lo, Math.min(t - MIN_LIST, px));
      lay.style.setProperty("--ws-map-h", `${Math.round(px)}px`);
      lay.classList.add("sized");
    };
    const apply = () => {
      if (share == null || !phone()) { lay.classList.remove("sized"); lay.style.removeProperty("--ws-map-h"); return; }
      setCol(room() * share);
    };
    const save = () => {
      share = h(col) / room();
      try { localStorage.setItem(KEY, share.toFixed(3)); } catch (e) { /* fine */ }
    };
    let drag = null;
    bar.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.classList.add("drag");
      drag = { y: e.clientY, m: h(col) };
    });
    bar.addEventListener("pointermove", (e) => { if (drag) setCol(drag.m + e.clientY - drag.y); });
    const end = () => {
      if (!drag) return;
      drag = null;
      bar.classList.remove("drag");
      save();
      window.dispatchEvent(new Event("resize")); // the map redraws for its new size
    };
    bar.addEventListener("pointerup", end);
    bar.addEventListener("pointercancel", end);
    bar.addEventListener("keydown", (e) => {
      const dy = { ArrowUp: -24, ArrowDown: 24, PageUp: -96, PageDown: 96 }[e.key];
      if (!dy) return;
      e.preventDefault();
      setCol(h(col) + dy);
      save();
    });
    bar.addEventListener("dblclick", () => {
      share = null;
      try { localStorage.removeItem(KEY); } catch (e) { /* fine */ }
      apply();
      window.dispatchEvent(new Event("resize"));
    });
    // Turning the phone, or the profile showing / hiding: same share again.
    let rz = 0;
    const again = () => { if (drag) return; cancelAnimationFrame(rz); rz = requestAnimationFrame(apply); };
    window.addEventListener("resize", again);
    const prof = $("wprof");
    if (prof) new ResizeObserver(again).observe(prof);
    apply();
  }

  document.addEventListener("DOMContentLoaded", async () => {
    initSplit();
    $("btn-new-notes").addEventListener("click", newNotesFile);
    // Full-screen map (the page's own, so it works on every phone); Esc or
    // the button again returns.
    const setFull = (on) => {
      document.body.classList.toggle("map-full", on);
      $("btn-full").setAttribute("aria-pressed", String(on));
      $("btn-full").title = on ? "Exit full screen" : "Full-screen map";
      $("btn-full").setAttribute("aria-label", on ? "Exit full screen" : "Full-screen map");
      if (!on) $("fs-poi").hidden = true;
      renderDash();
      requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
    };
    $("btn-full").addEventListener("click", () => setFull(!document.body.classList.contains("map-full")));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("map-full")) setFull(false); });
    $("btn-send-notes").addEventListener("click", sendNotes);
    $("file-in").addEventListener("change", (e) => { const fs = [...e.target.files]; e.target.value = ""; addFiles(fs); });
    $("btn-reverse").addEventListener("click", reverseSel);
    $("btn-undo").addEventListener("click", undoSel);
    $("btn-clear-ab").addEventListener("click", clearAB);
    $("fs-reverse").addEventListener("click", reverseSel);
    $("fs-undo").addEventListener("click", undoSel);
    $("fs-clear").addEventListener("click", clearAB);
    $("fs-del-ab").addEventListener("click", () => { const x = AB.del(); if (x) edit(...x); });
    $("fs-keep-ab").addEventListener("click", () => { const x = AB.keep(); if (x) edit(...x); });
    $("fs-del-before").addEventListener("click", () => { const x = A1.before(); if (x) edit(...x); });
    $("fs-del-after").addEventListener("click", () => { const x = A1.after(); if (x) edit(...x); });
    $("fs-split-a").addEventListener("click", () => { const x = A1.split(); if (x) edit(...x); });
    $("btn-find").addEventListener("click", () => openFind($("find-bar").hidden));
    $("find-close").addEventListener("click", () => openFind(false));
    $("find-bar").addEventListener("submit", (e) => { e.preventDefault(); findPlaces(); });
    $("find-prev").addEventListener("click", () => pickFound(G.at - 1));
    $("find-next").addEventListener("click", () => pickFound(G.at + 1));
    $("find-mark").addEventListener("click", markFound);
    $("fs-poi-done").addEventListener("click", closePoiPanel);
    $("fs-poi-name").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); closePoiPanel(); } });
    // Hide / show the elevation profile (remembered on this device).
    const setMin = (min) => {
      $("wprof").classList.toggle("min", min);
      const b = $("btn-wprof-min");
      b.setAttribute("aria-expanded", String(!min));
      b.title = min ? "Show the elevation profile" : "Hide the elevation profile";
      b.setAttribute("aria-label", b.title);
      try { localStorage.setItem("workshop.profileMin", min ? "1" : ""); } catch (e) { /* ignore */ }
      if (!min) renderProfile();
    };
    try { if (localStorage.getItem("workshop.profileMin") === "1") setMin(true); } catch (e) { /* ignore */ }
    $("btn-wprof-min").addEventListener("click", () => setMin(!$("wprof").classList.contains("min")));

    $("btn-split-all").addEventListener("click", () => {
      const f = W.files.find((x) => x.id === W.sel);
      if (!f || f.parts.length < 2) return;
      const base = f.name.replace(/\.[^.]+$/, "");
      const at = W.files.indexOf(f);
      const made = f.parts.map((p, pi) => { const id = W.seq++; return { id, name: `${base} part ${pi + 1}.gpx`, color: partColor(f, pi), visible: true, parts: [p], history: [], ...(f.ride ? { ride: f.ride } : {}) }; });
      W.pois.filter((q) => q.fileId === f.id).forEach((q) => {
        let best = null;
        made.forEach((m) => { const d = nearOnFile(m, q.lat, q.lng).d; if (!best || d < best.d) best = { d, id: m.id }; });
        q.fileId = best.id;
      });
      W.files.splice(at, 1, ...made);
      W.sel = null; W.part = null; W.a = W.b = null;
      save();
      renderAll(false);
      toast(`${f.name}: split into ${made.length} files`);
    });
    $("btn-join-parts").addEventListener("click", () => {
      let gap = 0;
      edit((f) => { gap = joinParts(f); }, "Parts joined into one line");
      if (gap > 50) toast(`Parts joined into one line (largest gap bridged with a straight line: ${fmtGap(gap)})`, 5000);
    });
    $("btn-merge-after").addEventListener("click", () => merge("after"));
    $("btn-merge-before").addEventListener("click", () => merge("before"));
    $("btn-export-sel").addEventListener("click", downloadEach);
    $("btn-export-all").addEventListener("click", downloadCombined);
    renderFolderInfo();
    try { const f0 = localStorage.getItem("workshop.fmt"); if (f0) document.querySelector(`input[name="fmt"][value="${f0}"]`).checked = true; } catch (e) { /* ignore */ }
    document.querySelectorAll('input[name="fmt"]').forEach((r) => r.addEventListener("change", () => {
      try { localStorage.setItem("workshop.fmt", fmtNow()); } catch (e) { /* ignore */ }
      renderAll(false);
    }));
    $("btn-done").addEventListener("click", () => select(null));
    $("btn-add-poi").addEventListener("click", () => setAdding(!W.adding));
    const pbox = $("wprof-box");
    let downAt = null;
    pbox.addEventListener("pointermove", (e) => { if (P.f && P.pts.length) showHover(nearestAt(e.clientX)); });
    pbox.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hideHover(); });
    pbox.addEventListener("pointerdown", (e) => { downAt = e.clientX; if (P.f && P.pts.length) showHover(nearestAt(e.clientX)); });
    pbox.addEventListener("pointerup", (e) => {
      if (downAt != null && Math.abs(e.clientX - downAt) < 6 && P.f && P.pts.length) setABAt(nearestAt(e.clientX));
      downAt = null;
    });
    P.ro = new ResizeObserver(() => drawProfile());
    P.ro.observe(pbox);
    $("btn-ele").addEventListener("click", async () => {
      const f = W.files.find((x) => x.id === W.sel);
      if (!f || P.busy) return;
      P.busy = true;
      $("btn-ele").hidden = true;
      $("wprof-none").hidden = false;
      const say = (t) => ($("wprof-none-text").textContent = t);
      try {
        snapshot(f);
        const copy = JSON.parse(JSON.stringify(f.parts));
        await lookUpElevation({ parts: copy }, say);
        f.parts = copy; // only the elevation changes, so A/B stay valid
        save();
        toast(`Elevation added to ${f.name}`);
      } catch (err) {
        f.history.pop();
        toast(`No elevation: ${err.message}`, 5000);
      } finally {
        P.busy = false;
        renderAll(false);
      }
    });
    const rename = () => {
      const f = W.files.find((x) => x.id === W.sel);
      const v = $("edit-rename").value.trim().replace(/[\\/:*?"<>|]+/g, "");
      if (!f || !v) { if (f) $("edit-rename").value = f.name.replace(/\.(gpx|kml|geojson|json)$/i, ""); return; }
      const name = `${v}.gpx`;
      if (name === f.name) return;
      f.name = name;
      save();
      renderAll(false);
      toast(`Renamed to ${name}`);
    };
    $("edit-rename").addEventListener("change", rename);
    $("edit-rename").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (e.target.id === "edit-rename") return;
      if (W.adding) { setAdding(false); return; }
      if (W.palette) { W.palette = null; renderList(); }
      else if (W.partPal != null) { W.partPal = null; renderAll(false); }
      else if (W.sel) select(null);
    });
    $("send-ride").addEventListener("change", async () => { await loadSendRide(); focusRide(); });
    $("send-target").addEventListener("change", updateSendButtons);
    $("all-rides").addEventListener("change", () => { if (W.sel != null && !inRide(W.files.find((f) => f.id === W.sel) || {})) select(null); renderAll(false); });
    $("btn-sync-up").addEventListener("click", syncUp);
    $("btn-sync-down").addEventListener("click", syncDown);
    $("btn-send").addEventListener("click", () => { const files = sendFiles(); if (files.length) send(files); });
    initSend();
    document.addEventListener("tracker:units-changed", () => renderAll(false));
    await restore();
    await takeFromGo();
    renderAll(false);
    if (!W.touched) fitRide();
    // Back on a Workshop that stayed open in the meantime.
    document.addEventListener("visibilitychange", () => { if (!document.hidden) takeFromGo(); });
    window.addEventListener("pageshow", (e) => { if (e.persisted) takeFromGo(); });
  });

  window.__workshop = W; // for debugging
})();
