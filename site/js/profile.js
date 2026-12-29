/**
 * profile.js — elevation profile under the map.
 *
 * The x-axis is distance as ridden: the ride's own pings and any recorded
 * device tracks, coloured by day; then, for a ride still under way, the
 * planned route ahead from the furthest point reached, in blue. A ride that
 * hasn't started shows just the planned route; an archived ride just what
 * was ridden. (Planned routes are often rough course lines and the ride
 * leaves them for detours, so the ridden part never uses them.)
 *
 * The profile and the map follow each other: after every map pan or zoom
 * the profile shows just the stretch inside the view (of a picked day, only its
 * own miles); dragging, pinching or
 * scrolling the profile moves the map to the stretch it shows. Tap it for
 * details: the nearest GPS ping's popup, or a marker on the map.
 *
 * Hovering (mouse) works both ways too: over the profile, a dot follows on
 * the map; over the ride on the map, a dot follows on the profile.
 */
{
  const M = { l: 48, r: 12, t: 14, b: 22 };
  const NEAR_PING_M = 1500;
  const P = { mode: null, trk: [], future: [], rideEnd: 0, full: null, range: null, cross: null, crossMarker: null, listening: false, hold: 0 };
  const MIN_SPAN_M = 300;       // closest zoom on the profile
  const TAP_SLOP_PX = 6;        // movement below this is a tap, not a drag
  const HOLD_MS = 2500;         // ignore the map's next idle after the profile (or a popup) moved it
  const HOVER_PX = 30;          // map hover snaps to the ride within this many pixels

  const $ = (id) => document.getElementById(id);
  const fmt = (n) => (Math.round(n) || 0).toLocaleString("en-US");

  // ---------- data ----------

  function build() {
    const days = window.tracker.days || [];
    const route = days.route;
    P.colors = new Map(days.map((d) => [d.key, d.color]));
    P.trk = days.ridden || [];
    P.rideEnd = P.trk.length ? P.trk[P.trk.length - 1].m : 0;

    // Planned route ahead (not for archived rides).
    P.future = [];
    const status = window.tracker.ride?.status;
    if (route && status !== "archived") {
      let from = 0;
      P.trk.forEach((p) => { const rm = p.f?.properties.routeMeters; if (rm != null && rm > from) from = rm; });
      route.lines.forEach((l) =>
        l.coords.forEach((c, i) => {
          const rm = l.offset + l.cum[i], prev = l.offset + l.cum[i - 1];
          // start right at the rider, not at the route's next point
          if (i && prev < from && rm > from && Number.isFinite(c[2]) && Number.isFinite(l.coords[i - 1][2])) {
            const k = (from - prev) / (rm - prev);
            const here = c.map((v, j) => l.coords[i - 1][j] + (v - l.coords[i - 1][j]) * k);
            P.future.push({ m: P.rideEnd, e: here[2], c: here });
          }
          if (rm >= from && Number.isFinite(c[2])) P.future.push({ m: P.rideEnd + (rm - from), e: c[2], c });
        }),
      );
      if (P.future.length < 2) P.future = [];
      // Smoothed for drawing (noisy elevation data looks like a saw blade); eRaw for climb.
      const sm = Geo.smoothElevations(P.future.map((p) => ({ d: p.m, e: p.e })));
      P.future.forEach((p, i) => { p.eRaw = p.e; if (sm[i] != null) p.e = sm[i]; });
    }

    const elevated = P.trk.filter((p) => p.e != null);
    const end = Math.max(P.rideEnd, P.future.length ? P.future[P.future.length - 1].m : 0);
    P.mode = (elevated.length > 1 || P.future.length) && end > 0 ? (P.trk.length ? (P.future.length ? "both" : "ridden") : "planned") : null;
    P.full = [0, end];

    const panel = $("profile");
    panel.hidden = !P.mode;
    if (!P.mode) return;

    P.runs = riddenRuns();
    $("profile-title").textContent = { both: "Elevation · ridden, then the route ahead", ridden: "Elevation · as ridden", planned: "Elevation · planned route" }[P.mode];
    $("profile-foot").textContent =
      (P.trk.length ? "Each day in its colour" + (P.future.length ? "; blue: planned route ahead" : "") : "Planned route") +
      ". Drag or pinch to move the map; tap a day to select it, then tap for details" + (matchMedia("(hover: hover)").matches ? "; ← → step through a selected day's dots" : "") + ". Elevation: GPS, recorded tracks, route files or Copernicus DEM via Open-Meteo.";
    P.cross = null;
    P.hover = null;
    P.pool = null;
    hookMapHover();
    if (!P.listening && window.tracker.map) {
      window.tracker.map.addListener("idle", () => {
        const now = Date.now();
        if (P.hold && now - P.hold < HOLD_MS) { P.hold = 0; return; } // map moved by the profile
        // A popup's auto-pan keeps the zoom; a real move (Whole route, a day) usually doesn't.
        const pop = P.popupHold;
        P.hold = 0;
        P.popupHold = null;
        if (pop && now - pop.t < HOLD_MS && window.tracker.map.getZoom() === pop.zoom) return;
        P.range = rangeFromMap() || P.full;
        draw();
      });
      P.listening = true;
    }
    P.range = rangeFromMap() || P.full;
    draw();
  }

  // Ridden points with elevation, split by day and at gaps / tracking off.
  function riddenRuns() {
    const runs = [];
    let cur = null;
    P.trk.forEach((p) => {
      if (p.e == null) return;
      if (!cur || p.brk || cur.key !== p.key) {
        // keep the line continuous across midnight
        const carry = cur && !p.brk && cur.pts.length ? [cur.pts[cur.pts.length - 1]] : [];
        cur = { key: p.key, pts: carry };
        runs.push(cur);
      }
      cur.pts.push(p);
    });
    return runs.filter((r) => r.pts.length > 1);
  }

  // Index of the first point with m ≥ the given distance.
  function lowerBound(pts, m) {
    let lo = 0, hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].m < m) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function nearestIn(pts, m) {
    if (!pts.length) return null;
    const i = lowerBound(pts, m);
    const a = pts[Math.max(0, i - 1)], b = pts[i];
    return Math.abs(a.m - m) <= Math.abs(b.m - m) ? a : b;
  }

  // The points between two distances, with the line's own height at each end:
  // zoomed in close, the nearest points can lie outside the stretch shown.
  function between(pts, x0, x1) {
    if (pts.length < 2 || pts[pts.length - 1].m < x0 || pts[0].m > x1) return [];
    const cut = (m) => {
      const i = Math.max(1, lowerBound(pts, m)), a = pts[i - 1], b = pts[i];
      const k = b.m > a.m ? (m - a.m) / (b.m - a.m) : 1;
      const at = (f) => f(a) + (f(b) - f(a)) * k;
      return { m, e: at((p) => p.e), eRaw: at((p) => p.eRaw ?? p.e) };
    };
    const out = pts.filter((p) => p.m >= x0 && p.m <= x1);
    if (pts[0].m < x0) out.unshift(cut(x0));
    if (pts[pts.length - 1].m > x1) out.push(cut(x1));
    return out;
  }

  function eleAt(m) {
    const pts = m > P.rideEnd && P.future.length ? P.future : P.trk.filter((p) => p.e != null);
    return nearestIn(pts, m)?.e ?? null;
  }

  // Every point the profile can show, for map ↔ profile matching.
  function eachPoint(fn) {
    P.trk.forEach(fn);
    P.future.forEach(fn);
  }

  // Stretch of the profile inside the map view. A picked day: only that day's
  // own miles, wherever else the ride passes through the view.
  function rangeFromMap() {
    const bounds = window.tracker.map?.getBounds?.();
    if (!bounds || !P.mode) return null;
    const day = window.tracker.currentDayKey;
    return (day && inView(bounds, (p) => p.key === day, 0)) || inView(bounds, () => true, 0.03);
  }

  // The ride can enter the view more than once (a loop's start and end, an
  // out-and-back): take the stretch nearest the middle of the map, as the
  // planner does, not everything from the first to the last point in view.
  // Stretches with only a short way out of view between them count as one.
  function inView(bounds, mine, padShare) {
    const map = window.tracker.map, c = map.l ? map.l.getCenter() : map.getCenter().toJSON(); // l: the free map (Leaflet)
    const { lat, lng } = c, kx = Math.cos((lat * Math.PI) / 180);
    let runs = [], run = null;
    eachPoint((p) => {
      if (!mine(p) || !bounds.contains({ lat: p.c[1], lng: p.c[0] })) { run = null; return; }
      if (!run) runs.push((run = { lo: p.m, hi: p.m, near: Infinity }));
      run.hi = p.m;
      run.near = Math.min(run.near, ((p.c[0] - lng) * kx) ** 2 + (p.c[1] - lat) ** 2);
    });
    runs = runs.reduce((out, r) => {
      const last = out[out.length - 1];
      if (last && r.lo - last.hi <= Math.max(200, (last.hi - last.lo + r.hi - r.lo) / 2)) {
        last.hi = r.hi;
        last.near = Math.min(last.near, r.near);
      } else out.push(r);
      return out;
    }, []);
    const best = runs.filter((r) => r.hi > r.lo).sort((x, y) => x.near - y.near)[0];
    if (!best) return null;
    const pad = padShare && Math.max((best.hi - best.lo) * padShare, 200);
    return [Math.max(P.full[0], best.lo - pad), Math.min(P.full[1], best.hi + pad)];
  }

  // A day just picked: all of it at once, before the map has moved there.
  function wholeDay(key) {
    const pts = key ? P.trk.filter((p) => p.key === key) : [];
    return pts.length && pts[pts.length - 1].m > pts[0].m ? [pts[0].m, pts[pts.length - 1].m] : null;
  }

  // ---------- drawing ----------

  function draw() {
    const svg = $("profile-svg");
    if (!P.mode || !svg || $("profile").hidden) return;
    const W = svg.clientWidth || 600, H = svg.clientHeight || 140;
    const [x0, x1] = P.range;
    const focus = window.tracker.currentDayKey;

    const ridden = P.trk.filter((p) => p.e != null);
    let visible = [...P.runs.map((r) => r.pts), P.future].flatMap((pts) => between(pts, x0, x1));
    if (visible.length < 2) visible = ridden.concat(P.future);
    const es = visible.map((p) => p.e);
    let e0 = Math.min(...es), e1 = Math.max(...es);
    const pad = Math.max(20, (e1 - e0) * 0.12);
    e0 -= pad; e1 += pad;

    const X = (m) => M.l + ((m - x0) / (x1 - x0)) * (W - M.l - M.r);
    const Y = (e) => M.t + (1 - (e - e0) / (e1 - e0)) * (H - M.t - M.b);
    const thin = (pts) => {
      const step = Math.max(1, Math.floor(pts.length / (W * 1.5)));
      return pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    };
    const pathOf = (pts) => thin(pts).map((p, i) => `${i ? "L" : "M"}${X(p.m).toFixed(1)},${Y(p.e).toFixed(1)}`).join("");
    const areaOf = (pts, fill) => {
      const th = thin(pts);
      return `<path d="${pathOf(pts)}L${X(th[th.length - 1].m).toFixed(1)},${H - M.b}L${X(th[0].m).toFixed(1)},${H - M.b}Z" fill="${fill}" fill-opacity="0.18"/>`;
    };

    let out = "";
    // axes
    const eStep = niceStep(Units.elev(e1) - Units.elev(e0), 3);
    for (let v = Math.ceil(Units.elev(e0) / eStep) * eStep; v <= Units.elev(e1); v += eStep) {
      const y = Y(Units.metric ? v : v / 3.28084);
      out += `<line x1="${M.l}" x2="${W - M.r}" y1="${y}" y2="${y}" class="pf-grid"/><text x="${M.l - 6}" y="${y + 4}" text-anchor="end" class="pf-axis">${fmt(v)}</text>`;
    }
    out += `<text x="4" y="${M.t - 3}" class="pf-axis">${Units.elevUnit()}</text>`;
    const d0 = Units.dist(x0), d1 = Units.dist(x1);
    const dStep = niceStep(d1 - d0, Math.max(3, Math.floor(W / 110)));
    for (let v = Math.ceil(d0 / dStep) * dStep; v <= d1; v += dStep) {
      const m = Units.metric ? v * 1000 : v * 1609.344;
      const label = dStep < 1 ? v.toFixed(dStep < 0.1 ? 2 : 1) : fmt(v);
      if (X(m) + label.length * 3.5 > W - M.r - 16) continue; // room for "mi"
      out += `<text x="${X(m)}" y="${H - 6}" text-anchor="middle" class="pf-axis">${label}</text>`;
    }
    out += `<text x="${W - M.r}" y="${H - 6}" text-anchor="end" class="pf-axis">${Units.distUnit()}</text>`;

    out += `<defs><radialGradient id="pf-portal"><stop offset="0" stop-color="#ffffff"/><stop offset="0.4" stop-color="#7ee8fa"/><stop offset="1" stop-color="#7b2ff7"/></radialGradient></defs>`;
    out += `<clipPath id="pf-clip"><rect x="${M.l - 8}" y="0" width="${W - M.l - M.r + 16}" height="${H}"/></clipPath><g clip-path="url(#pf-clip)">`;

    // shaded ground under what was ridden, then the planned route ahead in blue
    P.runs.forEach((r) => {
      const pts = between(r.pts, x0, x1);
      if (pts.length > 1) out += areaOf(pts, "#9aa4a8");
    });
    const ahead = between(P.future, x0, x1);
    if (ahead.length > 1) {
      out += areaOf(ahead, Geo.ROUTE_COLORS.main);
      out += `<path d="${pathOf(ahead)}" fill="none" stroke="${Geo.ROUTE_COLORS.main}" stroke-width="1.5" stroke-opacity="0.9"/>`;
    }
    if (P.future.length && P.rideEnd > x0 && P.rideEnd < x1) {
      out += `<line x1="${X(P.rideEnd)}" x2="${X(P.rideEnd)}" y1="${M.t}" y2="${H - M.b}" stroke="#9aa4a8" stroke-dasharray="3 3" stroke-width="1"/>`;
    }

    // ridden days
    P.runs.forEach((r) => {
      const pts = between(r.pts, x0, x1);
      if (pts.length < 2) return;
      const faded = focus && r.key !== focus;
      out += `<path d="${pathOf(pts)}" fill="none" stroke="${P.colors.get(r.key) || "#888"}" stroke-width="${r.key === focus ? 4 : 3}" stroke-linejoin="round" stroke-opacity="${faded ? 0.3 : 1}"/>`;
    });

    // bike at the latest position
    const last = ridden[ridden.length - 1];
    if (last && P.trk.length && P.rideEnd >= x0 && P.rideEnd <= x1 && window.tracker.ride?.status !== "archived") {
      out += `<circle cx="${X(P.rideEnd)}" cy="${Y(last.e)}" r="6" fill="#ff6a00" stroke="#fff" stroke-width="2"/>`;
    }

    // teleports: a dashed jump where the rider reappeared somewhere else;
    // ones closer than ~90 px share one portal and label
    const groups = [];
    (window.tracker.days?.teleports || []).filter((t) => t.m >= x0 && t.m <= x1).forEach((t) => {
      const tx = X(t.m);
      const i = lowerBound(ridden, t.m);
      const before = ridden[i], after = ridden.filter((p) => p.m <= t.m + 1).pop();
      let top = M.t + 12;
      if (before && after) {
        // A dotted hop over the jump, a portal at the top of it and a few
        // twinkling sparkles: the profile's version of the map's portals.
        const y1 = Y(before.e), y2 = Y(after.e);
        top = Math.max(M.t + 12, Math.min(y1, y2) - 34);
        out += `<path d="M${tx} ${y1} C${tx - 22} ${top - 8} ${tx + 22} ${top - 8} ${tx} ${y2}" fill="none" stroke="#7b2ff7" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="0.1 5"/>`;
        out += `<g transform="translate(${tx},${top})"><circle r="7.5" fill="url(#pf-portal)" stroke="#fff" stroke-width="1.5"/>` +
          `<path d="M0 0a1 1 0 0 1 2 0a2 2 0 0 1-4 0a3 3 0 0 1 6 0" fill="none" stroke="#fff" stroke-width="1.1" stroke-linecap="round"/></g>`;
        const star = (x, y, s, d) => `<path class="pf-spark" style="animation-delay:${d}s" d="M${x} ${y - s}L${x + s * 0.28} ${y - s * 0.28}L${x + s} ${y}L${x + s * 0.28} ${y + s * 0.28}L${x} ${y + s}L${x - s * 0.28} ${y + s * 0.28}L${x - s} ${y}L${x - s * 0.28} ${y - s * 0.28}Z" fill="#ffd84d"/>`;
        out += star(tx + 13, top - 9, 4.5, 0) + star(tx - 14, top - 2, 3.2, 0.6) + star(tx + 10, top + 10, 2.6, 1.2);
      }
      const g = groups[groups.length - 1];
      if (g && tx - g.x < 90) { g.n++; g.metres += t.meters; }
      else groups.push({ x: tx, n: 1, metres: t.meters, top });
    });
    // label beside the portal at the top of the (first) hop
    groups.forEach((g) => {
      const right = g.x > W - 150;
      const text = g.n === 1 ? `${Units.fmtDist(g.metres)} teleport` : `${g.n} teleports · ${Units.fmtDist(g.metres)}`;
      out += `<text x="${right ? g.x - 20 : g.x + 20}" y="${g.top + 4}" text-anchor="${right ? "end" : "start"}" class="pf-axis pf-tp-label">${text}</text>`;
    });

    // hover dot (from the mouse on the profile or the map)
    if (P.hover && P.hover.m >= x0 && P.hover.m <= x1 && P.hover.e != null) {
      const hx = X(P.hover.m);
      out += `<line x1="${hx}" x2="${hx}" y1="${M.t}" y2="${H - M.b}" class="pf-hover"/><circle cx="${hx}" cy="${Y(P.hover.e)}" r="4" fill="#ff6a00" stroke="#fff" stroke-width="1.5"/>`;
    }

    // crosshair
    if (P.cross && P.cross.m >= x0 && P.cross.m <= x1) {
      const cx = X(P.cross.m), cy = Y(P.cross.e);
      out += `<line x1="${cx}" x2="${cx}" y1="${M.t}" y2="${H - M.b}" class="pf-cross"/><circle cx="${cx}" cy="${cy}" r="4.5" fill="#fff" stroke="#14181a" stroke-width="1.5"/>`;
    }
    out += "</g>";
    if (P.cross && P.cross.m >= x0 && P.cross.m <= x1) {
      const cx = X(P.cross.m);
      const ahead = P.trk.length && P.cross.m > P.rideEnd;
      const dist = ahead ? P.cross.m - P.rideEnd : P.cross.m;
      const where = ahead ? "ahead on route" : P.trk.length ? "ridden" : "along route";
      const label = `${Units.dist(dist).toFixed(1)} ${Units.distUnit()} ${where} · ${Units.fmtElev(P.cross.e)}`;
      const right = cx > W - 150;
      out += `<text x="${right ? cx - 6 : cx + 6}" y="${M.t + 10}" text-anchor="${right ? "end" : "start"}" class="pf-label">${label}</text>`;
    }

    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = out;
    P.X = X;
    P.scale = { x0, x1, W };

    // stats for what's in view
    const { up, down } = Geo.climbStats(visible.map((p) => ({ d: p.m, e: p.eRaw ?? p.e })));
    $("profile-stats").textContent = `In view: ${Units.fmtDist(x1 - x0)} · ↑ ${Units.fmtElev(up)} · ↓ ${Units.fmtElev(down)}`;
  }

  function niceStep(range, target) {
    const raw = Math.max(range, 1e-6) / target;
    const mag = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) || 10 * mag;
  }

  // ---------- interaction ----------

  function pick(ev) {
    if (!P.mode || !P.scale) return;
    const m = metresAt(ev.clientX);
    const { x0, x1 } = P.scale;

    if (P.trk.length && m <= P.rideEnd + (x1 - x0) * 0.01) {
      // On another day's coloured stretch → select that day (as in the day list).
      const at = nearestIn(P.trk.filter((p) => p.e != null), m);
      if (at && Math.abs(at.m - m) <= (x1 - x0) * 0.015 && at.key !== window.tracker.currentDayKey && typeof selectDay === "function") {
        selectDay(at.key, true);
        return;
      }
      // Within the selected day: nearest GPS ping → its popup.
      const pings = P.trk.filter((p) => p.f);
      const best = nearestIn(pings, m);
      if (best && Math.abs(best.m - m) <= Math.max(NEAR_PING_M, (x1 - x0) * 0.015)) {
        window.showPingInfo(best.f);
        return;
      }
    }
    // Otherwise: a marker on the map at that point.
    const pts = m > P.rideEnd && P.future.length ? P.future : P.trk;
    const p = nearestIn(pts, m);
    if (!p) return;
    window.closePingInfo?.();
    P.cross = { m: p.m, e: p.e ?? eleAt(p.m) };
    placeCrossMarker(p.c);
    draw();
  }

  function placeCrossMarker(c) {
    if (!P.crossMarker) {
      P.crossMarker = new google.maps.Marker({
        map: window.tracker.map,
        zIndex: 25,
        clickable: false,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 6, fillColor: "#ffffff", fillOpacity: 1, strokeColor: "#14181a", strokeWeight: 2 },
      });
    }
    P.crossMarker.setPosition({ lat: c[1], lng: c[0] });
    P.crossMarker.setMap(window.tracker.map);
  }

  function markPing(f) {
    if (!P.mode) return;
    if (P.crossMarker) P.crossMarker.setMap(null);
    const p = P.trk.find((q) => q.f === f);
    if (!p) { P.cross = null; draw(); return; }
    P.cross = { m: p.m, e: p.e ?? eleAt(p.m) };
    // Keep it in view (e.g. stepping through dots with the arrow keys).
    const [x0, x1] = P.range;
    if (p.m < x0 || p.m > x1) {
      const span = x1 - x0;
      setRange(p.m - span / 2, p.m + span / 2);
      return;
    }
    draw();
  }

  // ---------- hover ----------

  let hoverMarker = null;
  function showHoverMarker(c) {
    if (!window.tracker.map) return;
    if (!hoverMarker) {
      hoverMarker = new google.maps.Marker({
        zIndex: 30,
        clickable: false,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 6, fillColor: "#ff6a00", fillOpacity: 1, strokeColor: "#ffffff", strokeWeight: 2 },
      });
    }
    hoverMarker.setPosition({ lat: c[1], lng: c[0] });
    hoverMarker.setMap(window.tracker.map);
  }
  function clearHover() {
    if (hoverMarker) hoverMarker.setMap(null);
    if (P.hover) { P.hover = null; draw(); }
  }

  // Mouse over the profile → dot on the map.
  function profileHover(clientX) {
    if (!P.mode || !P.scale) return;
    const m = metresAt(clientX);
    const pts = m > P.rideEnd && P.future.length ? P.future : P.trk.length ? P.trk : P.future;
    const p = nearestIn(pts, m);
    if (!p) return;
    P.hover = { m: p.m, e: p.e ?? eleAt(p.m) };
    showHoverMarker(p.c);
    draw();
  }

  // Points the map hover can snap to: those in the profile's range, at most ~6000.
  function hoverPool() {
    const key = P.range.join(",");
    if (P.pool && P.pool.key === key) return P.pool.pts;
    const all = [];
    eachPoint((p) => { if (p.m >= P.range[0] && p.m <= P.range[1]) all.push(p); });
    const step = Math.max(1, Math.ceil(all.length / 6000));
    P.pool = { key, pts: all.filter((_, i) => i % step === 0) };
    return P.pool.pts;
  }

  // Mouse over the map (or over a line / dot on it) → dot on the profile.
  function mapHover(latLng) {
    const map = window.tracker.map;
    if (!P.mode || !latLng || !map) return;
    const lat = latLng.lat(), lng = latLng.lng();
    const mPerPx = (156543.03 * Math.cos((lat * Math.PI) / 180)) / 2 ** map.getZoom();
    const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
    let best = null, bd = (HOVER_PX * mPerPx) ** 2;
    hoverPool().forEach((p) => {
      const dx = (p.c[0] - lng) * kx, dy = (p.c[1] - lat) * ky;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = p; }
    });
    if (!best) return clearHover();
    if (P.hover && P.hover.m === best.m) return;
    P.hover = { m: best.m, e: best.e ?? eleAt(best.m) };
    if (hoverMarker) hoverMarker.setMap(null);
    draw();
  }

  // Lines and markers swallow the map's mousemove, so listen on them too.
  function hookMapHover() {
    const map = window.tracker.map;
    if (!map) return;
    let frame = 0, last = null;
    const queue = (ll) => {
      last = ll;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; mapHover(last); });
    };
    if (!P.mapHooked) {
      map.addListener("mousemove", (e) => queue(e.latLng));
      map.addListener("mouseout", clearHover);
      P.mapHooked = true;
      P.queueHover = queue;
    }
    [...(window.tracker.dayLines || []).map((d) => d.line), ...(window.tracker.routePolylines || [])].forEach((l) => {
      if (l._pfHover) return;
      l._pfHover = true;
      l.addListener("mousemove", (e) => P.queueHover(e.latLng));
    });
  }

  // A popup is about to pan the map: keep the profile where it is.
  function hold() {
    P.popupHold = { t: Date.now(), zoom: window.tracker.map?.getZoom?.() };
  }

  // ---------- profile → map ----------

  function plotW() {
    return Math.max(1, P.scale.W - M.l - M.r);
  }
  function metresAt(clientX) {
    const rect = $("profile-svg").getBoundingClientRect();
    const { x0, x1 } = P.scale;
    return x0 + ((clientX - rect.left - M.l) / plotW()) * (x1 - x0);
  }

  // New profile range, kept inside the route and no narrower than MIN_SPAN_M.
  function setRange(lo, hi) {
    const [f0, f1] = P.full;
    const span = Math.max(Math.min(MIN_SPAN_M, f1 - f0), Math.min(f1 - f0, hi - lo));
    const mid = (lo + hi) / 2;
    lo = mid - span / 2;
    hi = mid + span / 2;
    if (lo < f0) { hi += f0 - lo; lo = f0; }
    if (hi > f1) { lo -= hi - f1; hi = f1; }
    P.range = [Math.max(f0, lo), Math.min(f1, hi)];
    draw();
  }

  // "Latest position" (zoom-controls.js) picks the stretch; the map's own move
  // that follows leaves it alone.
  window.tracker.showOnProfile = (lo, hi) => {
    if (!P.mode) return;
    P.popupHold = null;
    setRange(lo, hi);
    P.hold = Date.now();
  };

  // Fit the map to the stretch the profile shows.
  function syncMap() {
    const map = window.tracker.map;
    if (!map || !P.mode) return;
    const [x0, x1] = P.range;
    const bounds = new google.maps.LatLngBounds();
    let n = 0;
    eachPoint((p) => { if (p.m >= x0 && p.m <= x1) { bounds.extend({ lat: p.c[1], lng: p.c[0] }); n++; } });
    if (!n) return;
    P.hold = Date.now();
    map.fitBounds(bounds, 24);
  }

  // One finger / mouse: drag to pan (a short press is a tap). Two fingers:
  // pinch to zoom. Mouse wheel / trackpad: zoom (or pan when swiping sideways).
  // A finger going up or down is scrolling the page past the profile (say, to
  // the Feedback button): that must leave the map and the profile alone.
  function attachGestures(svg) {
    const G = { pts: new Map(), start: null, pinch: null, moved: false, scroll: false, wheelTimer: null };
    const spread = () => { const xs = [...G.pts.values()]; return Math.abs(xs[0] - xs[1]); };
    const midX = () => { const xs = [...G.pts.values()]; return (xs[0] + xs[1]) / 2; };

    svg.addEventListener("pointerdown", (e) => {
      if (!P.mode || !P.scale || e.button > 0) return;
      try { svg.setPointerCapture(e.pointerId); } catch (_) {}
      G.pts.set(e.pointerId, e.clientX);
      if (G.pts.size === 1) {
        G.start = { x: e.clientX, y: e.clientY, range: P.range.slice() };
        G.moved = G.scroll = false;
      } else if (G.pts.size === 2) {
        G.scroll = false;
        G.pinch = { d: Math.max(10, spread()), range: P.range.slice(), m: metresAt(midX()) };
        G.moved = true;
      }
    });

    svg.addEventListener("pointermove", (e) => {
      if (!G.pts.size && e.pointerType === "mouse") {
        if (!G.hoverFrame) {
          const x = e.clientX;
          G.hoverFrame = requestAnimationFrame(() => { G.hoverFrame = 0; profileHover(x); });
        }
        return;
      }
      if (!G.pts.has(e.pointerId)) return;
      G.pts.set(e.pointerId, e.clientX);
      if (G.pinch && G.pts.size >= 2) {
        const [a, b] = G.pinch.range;
        const s = G.pinch.d / Math.max(10, spread());
        const frac = (G.pinch.m - a) / (b - a);
        const span = (b - a) * s;
        setRange(G.pinch.m - frac * span, G.pinch.m + (1 - frac) * span);
      } else if (G.start) {
        const dx = e.clientX - G.start.x, dy = e.clientY - G.start.y;
        if (G.scroll || (!G.moved && Math.hypot(dx, dy) < TAP_SLOP_PX)) return;
        if (!G.moved && e.pointerType === "touch" && Math.abs(dy) > Math.abs(dx)) { G.scroll = true; return; }
        if (!G.moved) svg.classList.add("dragging");
        G.moved = true;
        const [a, b] = G.start.range;
        const dm = (-dx * (b - a)) / plotW();
        setRange(a + dm, b + dm);
      }
    });

    const end = (e) => {
      if (!G.pts.has(e.pointerId)) return;
      G.pts.delete(e.pointerId);
      if (G.pts.size === 1) {
        // one finger lifted from a pinch: carry on as a drag from here
        const x = [...G.pts.values()][0];
        G.start = { x, y: 0, range: P.range.slice() };
        G.pinch = null;
        return;
      }
      if (G.pts.size) return;
      svg.classList.remove("dragging");
      if (!G.moved && !G.scroll && e.type === "pointerup") pick(e);
      else if (G.moved) syncMap();
      G.start = G.pinch = null;
      G.moved = G.scroll = false;
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointerleave", (e) => { if (!G.pts.size) clearHover(); });
    svg.addEventListener("pointercancel", end);

    svg.addEventListener("wheel", (e) => {
      if (!P.mode || !P.scale) return;
      e.preventDefault();
      const [a, b] = P.range;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const dm = (e.deltaX * (b - a)) / plotW();
        setRange(a + dm, b + dm);
      } else {
        const m = metresAt(e.clientX);
        const s = Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.002));
        setRange(m - (m - a) * s, m + (b - m) * s);
      }
      clearTimeout(G.wheelTimer);
      G.wheelTimer = setTimeout(syncMap, 250);
    }, { passive: false });
  }

  window.Profile = { markPing, hold, mapHover: (ll) => P.queueHover?.(ll) };

  document.addEventListener("DOMContentLoaded", () => {
    const svg = $("profile-svg");
    if (!svg) return;
    attachGestures(svg);
    new ResizeObserver(() => draw()).observe(svg);
  });
  document.addEventListener("tracker:days-drawn", build);
  document.addEventListener("tracker:day-selected", (e) => {
    P.cross = null;
    if (P.crossMarker) P.crossMarker.setMap(null);
    if (P.mode) P.range = (e.detail.fit && wholeDay(e.detail.dayKey)) || rangeFromMap() || P.range;
    P.hold = 0; // the map's move to that day counts
    draw();
  });
  document.addEventListener("tracker:units-changed", draw);

  // "✕ Show all days" above the profile while a day is selected.
  const syncClear = () => {
    const b = $("profile-clear");
    if (b) b.hidden = !window.tracker.currentDayKey;
  };
  document.addEventListener("tracker:day-selected", syncClear);
  document.addEventListener("tracker:days-drawn", syncClear);
  document.addEventListener("DOMContentLoaded", () => {
    $("profile-clear")?.addEventListener("click", () => window.tracker.clearDaySelection?.());
  });
}
