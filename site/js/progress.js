/**
 * progress.js — turns GPS pings into per-day progress along the planned route.
 *
 *   Progress.build(pings, mainRoutes, splitSegments, trail, start) → days[]
 *     pings:         sorted GeoJSON Point features with properties.timestamp + tz
 *     mainRoutes:    GeoJSON features (LineString / MultiLineString) of main routes
 *     splitSegments: fn(sortedPoints) → arrays of points with no gap/tracking-off break
 *     trail:         optional recorded device track [[unixSec, lon, lat], …]
 *     start:         optional { features, reverse }: the main route the ride starts
 *                    on (its first line; with reverse, its last line from the end).
 *                    Without it the start is guessed (see chainOrder).
 *
 *   day = { key, color, pings[], trailPoints, paths[{coords:[[lon,lat]…], recorded}],
 *           meters, ranges[{from, to}] }   ← stretches of the planned route ridden
 *                                            that day, in metres along the whole route
 *   days.route = { lines[{coords, cum, offset}], totalM }  main routes chained
 *                start→finish (files drawn backwards are reversed)
 *   days.ridden = [{m, e, c, key, f, brk}]  pings + recorded points in order
 *                (see the end of build) — the elevation profile's "as ridden" part
 *   days.teleports = [{from, to, meters, m, fromT, toT, fromTz, toTz, fromKey, toKey}]
 *                jumps between breaks in the track (car, bus, train, ferry; not counted as ridden)
 *   Each ping also gets properties.rideMeters / dayMeters (distance actually
 *   ridden so far: whole ride / today) and routeMeters (position along the
 *   planned route, or null when off it).
 *
 * The line is drawn straight from point to point in time order. Where a
 * recorded device track covers the time, its dense points sit between the
 * pings, so the line follows the roads actually ridden and its distance is
 * exact. Elsewhere consecutive pings are joined by a straight line (planned
 * routes are often rough course lines, so lines are never drawn along them);
 * the distance between two pings still uses the planned route when both sit
 * on it and that distance could have been ridden in the time between them,
 * since a straight line undercounts winding roads.
 */
(function () {
  const ON_ROUTE_M = 500;        // ping within this of a main route's line counts as on it
  // Where the route comes back to a place (a loop's start and finish, an
  // out-and-back road), stretches this much farther away than the nearest one
  // still count as the same place; the ride so far says which one it is.
  const SAME_PLACE_M = 150;
  const SAME_ROAD_M = 25;        // the same, within one stretch that turns back on itself
  // Distance along the route between two pings must be plausible:
  const MAX_SPEED_KMH = 50;      //   coverable in the time between them (fast descents included)
  const SPEED_SLACK_M = 1500;
  const MAX_WIND_RATIO = 10;     //   and ≤ 10× the straight-line distance + 2 km (switchbacks)
  const WIND_SLACK_M = 2000;
  const FILE_GAP_M = 2000;       // consecutive route files whose ends are this close are joined
  // A break in the track counts as a "teleport" (car, bus, train, ferry) when the
  // rider reappears ≥ 10 km away and either turned tracking off first, was
  // gone more than 6 h, or would have needed > 30 km/h to ride it.
  const TELEPORT_MIN_M = 10000;
  const TELEPORT_GAP_H = 6;
  const TELEPORT_KMH = 30;

  // Picked to stand out on terrain maps (tans, greens, greys) and from the
  // blue planned route; every day line also gets a white casing. Seven, so
  // a colour repeats only after a week and neighbouring days always differ
  // (including the wrap from the last colour back to the first).
  const DAY_COLORS = ["#e6194b", "#7b2ff7", "#ff6d00", "#009e8e", "#d6007c", "#3d2b8f", "#ff9f00"];

  function build(pings, mainRoutes, splitSegments, trail, start) {
    let lines = prepareLines(mainRoutes);
    const proj = projection(lines, pings);
    lines.forEach((l) => (l.xy = l.coords.map(proj)));
    let fixed = null;
    if (start && start.features) {
      const mine = new Set(prepareLines(start.features).map((l) => l.coords));
      const idx = lines.map((l, i) => (mine.has(l.coords) ? i : -1)).filter((i) => i >= 0);
      if (idx.length) fixed = { i: start.reverse ? idx[idx.length - 1] : idx[0], which: start.reverse ? 1 : 0 };
    }
    lines = chainOrder(lines, fixed);
    let offset = 0;
    lines.forEach((l) => {
      l.cum = [0];
      for (let i = 1; i < l.xy.length; i++) l.cum.push(l.cum[i - 1] + dist(l.xy[i - 1], l.xy[i]));
      l.offset = offset;
      offset += l.cum[l.cum.length - 1];
    });

    const snaps = new Map();
    // Each ping in turn, expected a little past the last one on the route (the
    // first: at the route's start), so a loop's finish isn't taken for its start.
    let from = null;
    pings.forEach((p) => {
      const xy = proj(p.geometry.coordinates);
      const sn = snap(xy, lines, from ? from.m + dist(from.xy, xy) : 0);
      snaps.set(p, sn);
      if (sn && sn.d <= ON_ROUTE_M) from = { xy, m: lines[sn.li].offset + sn.m };
    });

    // The planned-route stretch between two pings, if both sit on the route
    // and it could have been ridden in the time between them; else null.
    const alongCache = new Map();
    const plausibleAlong = (a, b, straight) => {
      const key = `${a.properties.timestamp}|${b.properties.timestamp}`;
      if (alongCache.has(key)) return alongCache.get(key);
      const sa = snaps.get(a), sb = snaps.get(b);
      let piece = null;
      if (sa && sb && sa.d <= ON_ROUTE_M && sb.d <= ON_ROUTE_M) {
        const hours = Math.max(0, Date.parse(b.properties.timestamp) - Date.parse(a.properties.timestamp)) / 3.6e6;
        const limit = Math.min(hours * MAX_SPEED_KMH * 1000 + SPEED_SLACK_M, MAX_WIND_RATIO * straight + WIND_SLACK_M);
        const p = alongRoute(lines, sa, sb);
        if (p && p.along <= limit) piece = p;
      }
      alongCache.set(key, piece);
      return piece;
    };

    const byKey = new Map();
    const dayOf = (p) => Geo.dateKey(Date.parse(p.properties.timestamp), p.properties.tz);
    const getDay = (key) => {
      if (!byKey.has(key)) byKey.set(key, { key, pings: [], trailPoints: 0, pieces: [], meters: 0, ranges: [] });
      return byKey.get(key);
    };
    pings.forEach((p) => getDay(dayOf(p)).pings.push(p));

    // Recorded track points join the pings in time order (they are not dots).
    const trailPts = (trail || []).map((q) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [q[1], q[2]] },
      properties: { timestamp: new Date(q[0] * 1000).toISOString(), tz: Geo.tzAt(q[1], q[2]), trail: true, ele: q[3] },
    }));
    trailPts.forEach((p) => getDay(dayOf(p)).trailPoints++);
    const all = trailPts.length ? mergeByTime(pings, trailPts) : pings;

    // Distance ridden so far at each ping. Nothing is added across a break
    // (gap or tracking off), so driving between rides isn't counted.
    const rideM = new Map();
    let running = 0;
    const segs = splitSegments(all);
    segs.forEach((seg) => {
      rideM.set(seg[0], running);
      for (let i = 1; i < seg.length; i++) {
        const a = seg[i - 1], b = seg[i];
        const day = getDay(dayOf(b)); // a pair crossing midnight counts for the later day
        const recorded = !!(a.properties.trail || b.properties.trail);
        const straight = dist(proj(a.geometry.coordinates), proj(b.geometry.coordinates));
        let metres = straight;
        if (!recorded) {
          const piece = plausibleAlong(a, b, straight);
          if (piece) metres = Math.max(straight, piece.along);
        }
        day.pieces.push({ coords: [a.geometry.coordinates, b.geometry.coordinates], recorded });
        day.meters += metres;
        running += metres;
        rideM.set(b, running);
      }
    });

    // Stretches of the planned route covered each day (elevation-profile
    // colours): from consecutive pings, whether or not a recorded track
    // lies between them.
    splitSegments(pings).forEach((seg) => {
      for (let i = 1; i < seg.length; i++) {
        const a = seg[i - 1], b = seg[i];
        const piece = plausibleAlong(a, b, dist(proj(a.geometry.coordinates), proj(b.geometry.coordinates)));
        if (piece) piece.ranges.forEach((r) => getDay(dayOf(b)).ranges.push(r));
      }
    });

    // Per ping: rideMeters (ridden so far) and dayMeters (ridden so far today,
    // measured from the last ping before the day began, matching day.meters).
    pings.forEach((p) => {
      p.properties.rideMeters = rideM.get(p) ?? 0;
      const sn = snaps.get(p);
      p.properties.routeMeters = sn && sn.d <= ON_ROUTE_M ? lines[sn.li].offset + sn.m : null;
    });
    const firstIndex = new Map();
    pings.forEach((p, i) => { const k = dayOf(p); if (!firstIndex.has(k)) firstIndex.set(k, i); });
    pings.forEach((p) => {
      const i0 = firstIndex.get(dayOf(p));
      const base = i0 > 0 ? pings[i0 - 1].properties.rideMeters : pings[i0].properties.rideMeters;
      p.properties.dayMeters = Math.max(0, p.properties.rideMeters - base);
    });

    const days = [...byKey.values()].sort((x, y) => x.key.localeCompare(y.key));
    days.forEach((d, i) => {
      d.color = DAY_COLORS[i % DAY_COLORS.length];
      d.paths = mergePieces(d.pieces);
      delete d.pieces;
    });
    days.route = { lines: lines.map(({ coords, cum, offset }) => ({ coords, cum, offset })), totalM: offset };
    // The ride as ridden, for the elevation profile: every ping and recorded
    // point in order, with distance ridden so far (m), elevation (e, metres or
    // null), position (c), day key, the ping itself (f, null for recorded
    // points) and brk = first point after a gap / tracking off.
    days.teleports = [];
    for (let i = 1; i < segs.length; i++) {
      const a = segs[i - 1][segs[i - 1].length - 1], b = segs[i][0];
      const metres = dist(proj(a.geometry.coordinates), proj(b.geometry.coordinates));
      const fromT = Date.parse(a.properties.timestamp), toT = Date.parse(b.properties.timestamp);
      const hours = Math.max(1e-6, (toT - fromT) / 3.6e6);
      // Tracking off, going by the last ping before the jump: a recorded track
      // often runs on a little after it, so a itself can be a recorded point.
      const lastPing = pings.filter((p) => Date.parse(p.properties.timestamp) <= fromT).pop();
      const off = /turned off/i.test(lastPing?.properties.event || "");
      if (metres >= TELEPORT_MIN_M && (off || hours > TELEPORT_GAP_H || metres / 1000 / hours > TELEPORT_KMH)) {
        days.teleports.push({
          from: a.geometry.coordinates, to: b.geometry.coordinates, meters: metres, m: rideM.get(b) ?? 0,
          fromT, toT, fromTz: a.properties.tz, toTz: b.properties.tz, fromKey: dayOf(a), toKey: dayOf(b),
        });
      }
    }
    days.ridden = [];
    segs.forEach((seg) => seg.forEach((p, i) => {
      const trailPt = !!p.properties.trail;
      // Where a recorded track surrounds a ping, use only the track's
      // elevations: mixing two sources makes a saw-tooth profile.
      const inTrail = !trailPt && seg[i - 1]?.properties.trail && seg[i + 1]?.properties.trail && Number.isFinite(seg[i - 1].properties.ele);
      const e = trailPt ? p.properties.ele : inTrail ? null : p.properties.elevation;
      days.ridden.push({
        m: rideM.get(p) ?? 0,
        e: Number.isFinite(e) ? e : null,
        c: p.geometry.coordinates,
        key: dayOf(p),
        t: Date.parse(p.properties.timestamp),
        f: trailPt ? null : p,
        brk: i === 0,
      });
    }));
    return days;
  }

  // Orders the main-route lines start→finish: the route's start is the line
  // end farthest from every other line's ends (or the one chosen on the admin
  // page: fixed = { i, which }); then each next line is the one with an end
  // nearest the current finish, reversed if drawn the other way.
  function chainOrder(lines, fixed) {
    const reverse1 = (l) => ({ coords: l.coords.slice().reverse(), xy: l.xy.slice().reverse(), flipped: !l.flipped });
    if (lines.length < 2) return fixed && fixed.which === 1 ? lines.map(reverse1) : lines;
    const ends = (l) => [l.xy[0], l.xy[l.xy.length - 1]];
    const reverse = (l) => ({ coords: l.coords.slice().reverse(), xy: l.xy.slice().reverse(), flipped: !l.flipped });
    let start = fixed ? { ...fixed } : null;
    if (!fixed) lines.forEach((l, i) => {
      ends(l).forEach((pt, which) => {
        let near = Infinity;
        lines.forEach((o, j) => { if (j !== i) ends(o).forEach((q) => (near = Math.min(near, dist(pt, q)))); });
        if (!start || near > start.near) start = { i, which, near };
      });
    });
    const rest = lines.slice();
    let cur = rest.splice(start.i, 1)[0];
    if (start.which === 1) cur = reverse(cur);
    const out = [cur];
    while (rest.length) {
      const tip = cur.xy[cur.xy.length - 1];
      let best = null;
      rest.forEach((l, i) => ends(l).forEach((q, which) => {
        const d = dist(tip, q);
        if (!best || d < best.d) best = { i, which, d };
      }));
      cur = rest.splice(best.i, 1)[0];
      if (best.which === 1) cur = reverse(cur);
      out.push(cur);
    }
    // Both ends of a point-to-point route look alike; ride it the way most
    // files are drawn (so climbs stay climbs).
    const flipped = out.filter((l) => l.flipped).length;
    if (!fixed && flipped * 2 > out.length) return out.reverse().map(reverse);
    return out;
  }

  // Two time-sorted point lists → one.
  function mergeByTime(a, b) {
    const t = (p) => (p._t ??= Date.parse(p.properties.timestamp));
    const out = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (j >= b.length || (i < a.length && t(a[i]) <= t(b[j]))) out.push(a[i++]);
      else out.push(b[j++]);
    }
    return out;
  }

  // Joins pieces that continue each other into longer polylines (fewer map objects).
  function mergePieces(pieces) {
    const paths = [];
    pieces.forEach((p) => {
      const last = paths[paths.length - 1];
      const end = last && last.coords[last.coords.length - 1];
      if (last && last.recorded === p.recorded && end[0] === p.coords[0][0] && end[1] === p.coords[0][1]) {
        last.coords.push(...p.coords.slice(1));
      } else {
        paths.push({ coords: p.coords.slice(), recorded: p.recorded });
      }
    });
    return paths;
  }

  function prepareLines(features) {
    const lines = [];
    (features || []).forEach((f) => {
      const g = f.geometry || {};
      if (g.type === "LineString") lines.push({ coords: g.coordinates });
      if (g.type === "MultiLineString") g.coordinates.forEach((c) => lines.push({ coords: c }));
    });
    return lines.filter((l) => l.coords.length > 1);
  }

  // Local flat projection in metres, centred on the data.
  function projection(lines, pings) {
    let sum = 0, n = 0;
    pings.forEach((p) => { sum += p.geometry.coordinates[1]; n++; });
    if (!n) lines.forEach((l) => { sum += l.coords[0][1]; n++; });
    const lat0 = ((n ? sum / n : 0) * Math.PI) / 180;
    const kx = 111320 * Math.cos(lat0), ky = 110540;
    return (c) => [c[0] * kx, c[1] * ky];
  }

  // Nearest point on any main-route line (projection onto each segment, so
  // long straight stretches with few stored points still match).
  // expect: about how far along the whole route it should be (see placeFinder).
  // → { li, si (segment), t (0–1 along it), d (metres away), m (metres along line), pt [lon,lat(,ele)] }
  function snap(xy, lines, expect) {
    const find = placeFinder(expect);
    let n = 0, reach = Infinity;
    lines.forEach((l, li) => {
      const pts = l.xy;
      for (let si = 0; si < pts.length - 1; si++) {
        const ax = pts[si][0], ay = pts[si][1];
        const dx = pts[si + 1][0] - ax, dy = pts[si + 1][1] - ay;
        const len2 = dx * dx + dy * dy;
        let t = len2 ? ((xy[0] - ax) * dx + (xy[1] - ay) * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = ax + t * dx - xy[0], ey = ay + t * dy - xy[1];
        const d2 = ex * ex + ey * ey;
        n++;
        if (d2 <= reach) reach = find.add(n, d2, l.offset + l.cum[si] + t * (l.cum[si + 1] - l.cum[si]), (ax - xy[0]) ** 2 + (ay - xy[1]) ** 2, li, si, t);
      }
    });
    const best = find.place();
    if (!best) return null;
    const l = lines[best.li];
    best.d = Math.sqrt(best.d2);
    best.m = l.cum[best.si] + best.t * (l.cum[best.si + 1] - l.cum[best.si]);
    best.pt = lerp(l.coords[best.si], l.coords[best.si + 1], best.t);
    return best;
  }

  // Picks a spot's place on the route. add() gets the nearest point of every
  // segment, in route order: n (its number), d2 (metres away, squared), m along the whole route,
  // and a2 (how far the segment's start is, squared). place() is the nearest
  // one, except where separate stretches of the route pass the same place, or
  // the route turns back on itself: then the one closest to `expect` (metres
  // along the route; leave it out for simply the nearest). `within`: how far
  // from the route the spot may be.
  function placeFinder(expect, within = ON_ROUTE_M) {
    const passes = []; // each: the segments of one stretch that stays in range
    const max = within * within;
    let best = null, prev = NaN;
    return {
      // Returns how far away (squared) the next segment may be to matter: the
      // callers skip the rest, which keeps this quick on long routes.
      add(n, d2, m, a2, li, si, t) {
        const q = { d2, m, li, si, t };
        if (!best || d2 < best.d2) best = q;
        const reach = Math.max(best.d2, max);
        if (expect == null || d2 > max) return reach;
        if (n !== prev + 1 || a2 > max) passes.push([]);
        passes[passes.length - 1].push(q);
        prev = n;
        return reach;
      },
      place() {
        if (!passes.length) return best;
        const far = Math.sqrt(best.d2) + SAME_PLACE_M;
        let pick = null;
        passes.forEach((p) => {
          const least = Math.sqrt(p.reduce((x, q) => Math.min(x, q.d2), Infinity));
          if (least > far) return;
          p.forEach((q, i) => {
            const dip = q.d2 <= (p[i - 1]?.d2 ?? Infinity) && q.d2 <= (p[i + 1]?.d2 ?? Infinity);
            if (dip && Math.sqrt(q.d2) <= least + SAME_ROAD_M && (!pick || Math.abs(q.m - expect) < Math.abs(pick.m - expect))) pick = q;
          });
        });
        return pick || best;
      },
    };
  }

  function lerp(a, b, t) {
    const out = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (Number.isFinite(a[2]) && Number.isFinite(b[2])) out.push(a[2] + (b[2] - a[2]) * t);
    return out;
  }

  // The stretch of route between two snapped pings: same line, or continuing
  // into the next/previous route file (if their ends meet). Returns
  // { coords, along (m), ranges [{from, to} in metres along the whole route] }, or null.
  function alongRoute(lines, sa, sb) {
    if (sa.li === sb.li) {
      const l = lines[sa.li];
      return {
        coords: cut(l, sa, sb),
        along: Math.abs(sb.m - sa.m),
        ranges: [{ from: l.offset + Math.min(sa.m, sb.m), to: l.offset + Math.max(sa.m, sb.m) }],
      };
    }
    if (Math.abs(sa.li - sb.li) !== 1) return null;
    const forward = sb.li > sa.li;
    const la = lines[sa.li], lb = lines[sb.li];
    const aEnd = forward ? endOf(la) : startOf(la);
    const bStart = forward ? startOf(lb) : endOf(lb);
    const gap = dist(la.xy[forward ? la.xy.length - 1 : 0], lb.xy[forward ? 0 : lb.xy.length - 1]);
    if (gap > FILE_GAP_M) return null;
    const lenA = la.cum[la.cum.length - 1], lenB = lb.cum[lb.cum.length - 1];
    const alongA = forward ? lenA - sa.m : sa.m;
    const alongB = forward ? sb.m : lenB - sb.m;
    return {
      coords: [...cut(la, sa, aEnd), ...cut(lb, bStart, sb)],
      along: alongA + gap + alongB,
      ranges: [
        { from: la.offset + Math.min(sa.m, aEnd.m), to: la.offset + Math.max(sa.m, aEnd.m) },
        { from: lb.offset + Math.min(bStart.m, sb.m), to: lb.offset + Math.max(bStart.m, sb.m) },
      ],
    };
  }

  function startOf(l) {
    return { si: 0, t: 0, m: 0, pt: l.coords[0] };
  }
  function endOf(l) {
    const n = l.coords.length;
    return { si: n - 2, t: 1, m: l.cum[n - 1], pt: l.coords[n - 1] };
  }

  // Route coordinates from snapped point a to snapped point b, in travel order.
  function cut(l, a, b) {
    const out = [a.pt];
    if (a.si + a.t <= b.si + b.t) {
      for (let i = a.si + 1; i <= b.si; i++) out.push(l.coords[i]);
    } else {
      for (let i = a.si; i >= b.si + 1; i--) out.push(l.coords[i]);
    }
    out.push(b.pt);
    return out;
  }

  function dist(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  }

  // ---------- rest days ----------
  // A day the rider marked as a rest day (Studio home, today's square). It is
  // kept on the ride as a removed time range one millisecond long, between two
  // whole seconds, so it never hides a ping, a recorded point or a photo, and
  // every Worker can already store it. Its label carries the date.
  const REST = /^Rest day (\d{4}-\d{2}-\d{2})$/;
  // Ridden further than this: a riding day, marked or not.
  const RIDING_DAY_M = 2000;
  const isRestMark = (x) => REST.test(x?.label || "");
  const restKeys = (ride) => (ride?.excluded || []).filter(isRestMark).map((x) => x.label.match(REST)[1]);
  // The ride's removed ranges with that day marked (on) or not.
  function withRest(ride, key, on) {
    const list = (ride?.excluded || []).filter((x) => x.label !== `Rest day ${key}`);
    if (on) list.push({ from: `${key}T12:00:00.500Z`, to: `${key}T12:00:00.501Z`, label: `Rest day ${key}` });
    return list;
  }
  // Marked, and not ridden after all (days: from build).
  const isRestDay = (ride, days, key) => restKeys(ride).includes(key) && !((days || []).find((d) => d.key === key)?.meters > RIDING_DAY_M);

  // Where a rest day was spent: the last point of the last riding day before
  // it ({c, t, key …}, from days.ridden), or null when there was none.
  function restSpot(days, key) {
    const last = days.filter((d) => d.key < key && d.meters > RIDING_DAY_M).map((d) => d.key).sort().pop();
    return (last && (days.ridden || []).filter((p) => p.key === last).pop()) || null;
  }

  window.Progress = { build, placeFinder, DAY_COLORS, RIDING_DAY_M, isRestMark, withRest, restKeys, isRestDay, restSpot };
})();
