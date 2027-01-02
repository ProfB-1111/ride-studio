/**
 * ride-glance.js — the "Ride at a glance" card ("Ride stats" on the live map), and the sums behind it (the
 * route, the daily plan, the day in progress, days and records). One copy for
 * the two pages that show it: the Studio home and the live map.
 *
 *   const glance = RideGlance(S, opts);
 *     S:    the page's own object, filled in before each call: { ride (with
 *           status), days (Progress.build), R (routeModel, or null without a
 *           route), last (latest ping), tz, todayKey, startKey, pos, phone }
 *     opts: picture(kind, now): what goes on top of the card (Studio)
 *           offline(): showing saved data (Studio)
 *           map: { photos(key), selected() } on the live map, see "the card"
 *
 * Styles: css/ride-glance.css.
 */
window.RideGlance = function (S, opts = {}) {
  const U = window.Units;
  const fmtD = (m, dec) => { const v = U.dist(m); return `${dec && v < 1000 ? v.toFixed(1) : Math.round(v).toLocaleString("en-US")} ${U.distUnit()}`; };
  const numD = (m) => Math.round(U.dist(m)).toLocaleString("en-US");
  const fmtE = (m) => `${Math.round(U.elev(m)).toLocaleString("en-US")} ${U.elevUnit()}`;
  const fmtE10 = (m) => `${(Math.round(U.elev(m) / 10) * 10).toLocaleString("en-US")} ${U.elevUnit()}`; // plan numbers
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);


  // ---------- route geometry ----------
  // pts: [{m, lon, lat, e}] along the chained main route; up/down: cumulative
  // climb and descent at each point (smoothed, 4 m band, like everywhere else).
  function routeModel(route) {
    const pts = [];
    route.lines.forEach((l) => l.coords.forEach((c, i) => pts.push({ m: l.offset + l.cum[i], lon: c[0], lat: c[1], e: Number.isFinite(c[2]) ? c[2] : null })));
    const sm = Geo.smoothElevations(pts.map((p) => ({ d: p.m, e: p.e })));
    pts.forEach((p, i) => (p.es = sm[i]));
    const up = [0], down = [0];
    let ref = null, u = 0, d = 0;
    pts.forEach((p, i) => {
      if (i && p.es != null) {
        if (ref == null) ref = p.es;
        const k = p.es - ref;
        if (k >= 4) { u += k; ref = p.es; } else if (k <= -4) { d -= k; ref = p.es; }
      } else if (p.es != null && ref == null) ref = p.es;
      if (i) { up.push(u); down.push(d); }
    });
    // Totals the same way as the map's elevation profile (Geo.climbStats on the
    // route's own elevations), so both pages show the same numbers.
    const tot = Geo.climbStats(pts.map((p) => ({ d: p.m, e: p.e })));
    return { lines: route.lines, totalM: route.totalM, pts, up, down, totUp: tot.up, totDown: tot.down, hasEle: pts.some((p) => p.e != null) };
  }

  // Index of the last point at or before m (binary search).
  function idxAt(R, m) {
    let lo = 0, hi = R.pts.length - 1;
    if (m <= R.pts[0].m) return 0;
    while (lo < hi - 1) { const mid = (lo + hi) >> 1; if (R.pts[mid].m <= m) lo = mid; else hi = mid; }
    return R.pts[hi].m <= m ? hi : lo;
  }
  function pointAt(R, m) {
    m = Math.max(0, Math.min(R.totalM, m));
    const i = idxAt(R, m), a = R.pts[i], b = R.pts[Math.min(i + 1, R.pts.length - 1)];
    const t = b.m > a.m ? (m - a.m) / (b.m - a.m) : 0;
    const e = a.es != null && b.es != null ? a.es + (b.es - a.es) * t : a.es ?? b.es;
    return { m, lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t, e };
  }
  const upAt = (R, m) => R.up[idxAt(R, m)];
  const downAt = (R, m) => R.down[idxAt(R, m)];
  function climbBetween(R, m0, m1) {
    const pts = R.pts.filter((p) => p.m >= m0 && p.m <= m1).map((p) => ({ d: p.m, e: p.e }));
    return pts.length > 1 ? Geo.climbStats(pts) : { up: Math.max(0, upAt(R, m1) - upAt(R, m0)), down: Math.max(0, downAt(R, m1) - downAt(R, m0)) };
  }

  // Nearest point on the route to (lon, lat): {m, d (metres away)}. Where the
  // route passes there more than once (a loop's start and finish), the pass
  // closest to `expect` metres along it (Progress.placeFinder).
  function snap(R, lon, lat, expect, within) {
    const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
    const find = window.Progress.placeFinder(expect, within);
    let reach = Infinity;
    for (let i = 0; i < R.pts.length - 1; i++) {
      const a = R.pts[i], b = R.pts[i + 1];
      if (b.m === a.m) continue;
      const ax = (a.lon - lon) * kx, ay = (a.lat - lat) * ky, dx = (b.lon - a.lon) * kx, dy = (b.lat - a.lat) * ky;
      const len2 = dx * dx + dy * dy;
      let t = len2 ? -(ax * dx + ay * dy) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + t * dx, ey = ay + t * dy;
      const d2 = ex * ex + ey * ey;
      if (d2 <= reach) reach = find.add(i, d2, a.m + t * (b.m - a.m), ax * ax + ay * ay);
    }
    const best = find.place();
    return best && { m: best.m, d: Math.sqrt(best.d2) };
  }

  // ---------- the daily plan ----------
  // Where a day that starts at m0 ends: the top distance or the top climbing,
  // whichever comes first (or the finish).
  function dayEnd(R, plan, m0) {
    let end = R.totalM, by = "finish";
    const dHi = plan?.dist?.[1], cHi = plan?.climb?.[1];
    if (dHi && m0 + dHi < end) { end = m0 + dHi; by = "dist"; }
    if (cHi && R.hasEle) {
      const target = upAt(R, m0) + cHi;
      const i = R.up.findIndex((u, k) => R.pts[k].m > m0 && u >= target);
      if (i > 0 && R.pts[i].m < end) { end = R.pts[i].m; by = "climb"; }
    }
    return { m: end, by };
  }
  // Riding days from m0 to the finish, following the plan.
  function daysFrom(R, plan, m0) {
    let n = 0, m = m0;
    while (m < R.totalM - 200 && n < 400) { const e = dayEnd(R, plan, m).m; if (e <= m + 1) break; m = e; n++; }
    return n;
  }
  const hasPlan = (p) => !!(p && (p.dist?.[1] || p.climb?.[1]));
  function planText(p) {
    const r = (x, f, unit) => (x ? `${x[0] ? f(x[0]) + "–" : "up to "}${f(x[1])} ${unit}` : "");
    const parts = [r(p.dist, (m) => numD(m), U.distUnit()), r(p.climb, (m) => (Math.round(U.elev(m) / 10) * 10).toLocaleString("en-US"), U.elevUnit())].filter(Boolean);
    return `Your plan: ${parts.join(" or ")} a day.`;
  }


  const dayMs = 86400000;
  const keyAdd = (key, n) => new Date(Date.parse(key + "T12:00:00Z") + n * dayMs).toISOString().slice(0, 10);
  const keyDiff = (a, b) => Math.round((Date.parse(a + "T12:00:00Z") - Date.parse(b + "T12:00:00Z")) / dayMs);
  const keyLabel = (key) => new Date(key + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).replace(",", "");

  function ago(ms) {
    const min = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (min < 2) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
  }


  function ring(pct) {
    const r = 40, c = 2 * Math.PI * r, on = Math.max(0, Math.min(1, pct)) * c;
    return `<svg viewBox="0 0 96 96" role="img" aria-label="${Math.round(pct * 100)} percent of the ride's distance done"><defs><linearGradient id="ring-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff6a2b"/><stop offset="1" stop-color="#ffb347"/></linearGradient></defs><circle cx="48" cy="48" r="${r}" fill="none" stroke="#26352f" stroke-width="10"/>${on > 0.5 ? `<circle cx="48" cy="48" r="${r}" fill="none" stroke="url(#ring-g)" stroke-width="10" stroke-linecap="${pct >= 0.02 ? "round" : "butt"}" stroke-dasharray="${on.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 48 48)"/>` : ""}<text x="48" y="56" text-anchor="middle" fill="#eef0ea" font-size="24" font-weight="700" font-family="Barlow Condensed,Arial Narrow,sans-serif">${Math.round(pct * 100)}%</text></svg>`;
  }

  // ---------- the ride's records and averages ----------
  const ICON = {
    peak: '<path d="M2.5 19.5 9.5 6l4 7.5 2-3.5 6 9.5z"/><path d="M7.4 10l2.1 1.8L11.7 10"/>',
    far: '<circle cx="5.5" cy="18" r="2.5"/><circle cx="18.5" cy="6" r="2.5"/><path d="M8 18h7a3.5 3.5 0 0 0 0-7H9a3 3 0 0 1 0-5h7"/>',
    climb: '<path d="M3 19 9.5 12.5l3.5 3.5L21 8"/><path d="M15 7.5h6v6"/>',
  };
  const icon = (k) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
  const tile = (k, label, value, sub) => `<div class="rec ${k}">${icon(k)}<div class="k">${label}</div><div class="v">${value}</div><div class="s">${sub}</div></div>`;

  // Highest point ridden so far: {e, key}, or null without elevations.
  // Smoothed like the profiles, so one bad GPS height doesn't win.
  function highest() {
    const pts = S.days.ridden, es = Geo.smoothElevations(pts.map((p) => ({ d: p.m, e: p.e })));
    let best = null;
    es.forEach((e, i) => { if (e != null && (!best || e > best.e)) best = { e, key: pts[i].key }; });
    return best;
  }

  // days: [{key, meters, up}], the riding days so far. The records count all of
  // them; the averages leave out openKey, a day that is still being ridden.
  // name(key): what to call a day.
  function recordsHtml(days, name, openKey) {
    if (!days.length) return "";
    const most = (f) => days.reduce((a, d) => (f(d) > f(a) ? d : a));
    const high = highest(), far = most((d) => d.meters), climb = most((d) => d.up);
    const tiles = [
      high ? tile("peak", "Highest point", fmtE(high.e), name(high.key)) : "",
      tile("far", "Longest day", fmtD(far.meters, true), name(far.key)),
      high ? tile("climb", "Most climbing", fmtE(climb.up), name(climb.key)) : "",
    ].filter(Boolean);
    let h = `<div class="recs" data-n="${tiles.length}">${tiles.join("")}</div>`;
    const full = days.filter((d) => d.key !== openKey), n = full.length;
    const avg = (f) => full.reduce((x, d) => x + f(d), 0) / n;
    h += `<div class="avg"><div class="avg-h"><b>Average day</b><span>${n ? `${n} riding day${n === 1 ? "" : "s"}${n < days.length ? ", not counting today yet" : ""}` : "Fills in when today's riding is done"}</span></div>`;
    if (n) h += `<div class="avg-v"><div>${icon("far")}<div><b>${fmtD(avg((d) => d.meters), true)}</b><small>distance</small></div></div>${high ? `<div>${icon("climb")}<div><b>${fmtE(avg((d) => d.up))}</b><small>climbing</small></div></div>` : ""}</div>`;
    return h + "</div>";
  }

  // Days as a calendar: a week per row, starting on the week start chosen in
  // Base Camp (or this phone's usual one), weekday letters on top, the first
  // ride day under its weekday. Past rest days, today, and the days still to
  // come (rest days at the end). Very long rides show the weeks around now.
  function weekStartDay() {
    const w = S.ride?.dayPlan?.weekStart;
    return Number.isInteger(w) ? w : U.weekStartAuto ? U.weekStartAuto() : 1;
  }
  function textOn(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return 1.05 / (l + 0.05) >= (l + 0.05) / 0.056 ? "#ffffff" : "#1a0f08";
  }
  function strip(tiles, todayIdx, firstKey) {
    const ws = weekStartDay();
    const dow = firstKey ? new Date(firstKey + "T12:00:00Z").getUTCDay() : ws;
    const lead = (dow - ws + 7) % 7;
    const cells = Array(lead).fill(null).concat(tiles);
    const weeks = Math.ceil(cells.length / 7);
    let first = 0, last = weeks - 1, note = "";
    if (weeks > 6 && !opts.map) {
      const w = Math.floor((lead + Math.max(0, todayIdx)) / 7);
      first = Math.max(0, w - 1); last = Math.min(weeks - 1, first + 2);
      const hidden = weeks - (last - first + 1);
      note = `<div class="more-weeks">Weeks ${first + 1}–${last + 1} of ${weeks} shown (${hidden} more week${hidden === 1 ? "" : "s"})</div>`;
    }
    const lang = navigator.language || "en-US";
    const names = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 0, 4 + ((ws + i) % 7))).toLocaleDateString(lang, { weekday: "narrow", timeZone: "UTC" }));
    const head = `<div class="strip-head" aria-hidden="true">${names.map((n) => `<span>${esc(n)}</span>`).join("")}</div>`;
    let row = cells.slice(first * 7, (last + 1) * 7);
    while (row.length % 7) row.push(null);
    if (opts.map) {
      // Every week is there, except those with nothing in them (a ride left open for months).
      const all = Array.from({ length: weeks }, (_, w) => row.slice(w * 7, w * 7 + 7)), full = all.filter((w) => w.some((t) => t && (t.busy || /today/.test(t.cls))));
      if (full.length < weeks) note = `<div class="more-weeks">${weeks - full.length} week${weeks - full.length === 1 ? "" : "s"} without riding not shown</div>`;
      row = full.flat();
    }
    const face = (t) => (t.rode ? `<i>${t.rode.n}</i><b>${t.rode.d} ${U.distUnit()}</b>${t.rode.up != null ? `<em>↑${t.rode.up}</em>` : ""}` : `<span>${t.label}</span>${t.sub ? `<small>${t.sub}</small>` : ""}`);
    const sel = opts.map?.selected();
    // Its colour on the map, with whichever of dark or white text reads better on it.
    const paint = (t) => (opts.map && t.color ? ` style="--day:${t.color};--on-day:${textOn(t.color)}"` : "");
    const square = (t) => {
      const say = esc(t.title);
      if (t.tap) return `<button type="button" id="btn-today" class="${t.cls}" aria-label="${say}. Rest day or riding day?" title="${say}">${face(t)}</button>`;
      if (t.pick) return `<button type="button" class="${t.cls}" data-day-key="${t.key}"${t.rest ? " data-rest" : ""} aria-pressed="${t.key === sel}" aria-label="${say}. See it on the map" title="${say}"${paint(t)}>${face(t)}</button>`;
      if (t.href) return `<a class="${t.cls}" href="${esc(t.href)}" aria-label="${say}. See it on the map" title="${say}">${face(t)}</a>`;
      return `<div class="${t.cls}" title="${say}"${paint(t)}>${face(t)}</div>`;
    };
    const html = row.map((t) => (t ? square(t) : `<div class="blank"></div>`)).join("");
    return `${head}<div class="strip" role="${tiles.some((t) => t.tap || t.href || t.pick) ? "group" : "img"}" aria-label="${esc(tiles.map((t) => t.title).join(", "))}">${html}</div>${note}`;
  }

  // Where a list of ridden points (pings and recorded points, in time order)
  // got to along the route: the last ping on the route, or the last recorded
  // point if that is newer and on the route. Null when neither is.
  function placeOn(R, ridden) {
    let ping = null, rec = null;
    for (let i = ridden.length - 1; i >= 0 && !ping; i--) {
      const p = ridden[i];
      if (!p.f) rec = rec || p;
      else if (p.f.properties.routeMeters != null) ping = p;
    }
    if (rec && (!ping || rec.t > ping.t)) {
      const sn = snap(R, rec.c[0], rec.c[1], ping ? ping.f.properties.routeMeters + rec.m - ping.m : rec.m);
      if (sn && sn.d <= 500) return sn.m;
    }
    return ping ? ping.f.properties.routeMeters : null;
  }

  // The rider's place along the route: the latest ping or recorded point on it.
  function position(R, days, last) {
    let pos = placeOn(R, days.ridden);
    if (pos == null && last) { const sn = snap(R, ...last.geometry.coordinates.slice(0, 2), days.ridden.at(-1)?.m ?? 0, 3000); if (sn && sn.d < 3000) pos = sn.m; }
    return pos;
  }

  // Current position: the phone's GPS (offline, when on the route) or the last ping.
  const where = () => (S.phone && S.phone.m != null ? S.phone.m : S.pos);

  // Marked as a rest day, and not ridden after all.
  const restToday = () => S.ride.status === "live" && window.Progress.isRestDay(S.ride, S.days, S.todayKey);

  // Is today's riding over? {t: when it stopped}, or null. Garmin says so in
  // two ways: "Tracking turned off", or the finished ride's recorded track
  // arriving. Tracking turned on again, or a later ping away from that spot,
  // means riding again (the same idea as the live map's camp tents).
  function dayOver() {
    const pts = S.days.ridden.filter((p) => p.key === S.todayKey);
    let i = pts.length - 1;
    while (i >= 0 && pts[i].f && !/turned off/i.test(pts[i].f.properties.event || "")) i--;
    if (i < 0 || dayStats(S.todayKey).meters < 1000) return null; // nothing ridden yet, or just a test
    const stop = pts[i], near = stop.f ? 300 : 1000; // a recording often stops a little before camp
    const kx = 111320 * Math.cos((stop.c[1] * Math.PI) / 180);
    const again = pts.slice(i + 1).some((p) => /turned on/i.test(p.f.properties.event || "")
      || Math.hypot((p.c[0] - stop.c[0]) * kx, (p.c[1] - stop.c[1]) * 110540) > near);
    if (again) return null;
    // Offline, the phone's own GPS can show the rider has moved on.
    if (S.phone && S.phone.m != null && S.pos != null && Math.abs(S.phone.m - S.pos) > 2000) return null;
    return { t: stop.t };
  }

  // A live ride's day along the route, for the cards and their weather:
  // now, m0 (where today started), end (of today's card, null without a plan),
  // next (where tomorrow starts, null without a plan), over (see dayOver).
  function liveDay() {
    const { R, ride, todayKey, startKey } = S;
    const rest = restToday();
    const over = rest ? null : dayOver();
    const now = (over || rest ? S.pos ?? where() : where()) ?? 0;
    // Today starts where the riding before today ended.
    let m0 = placeOn(R, S.days.ridden.filter((p) => p.key < todayKey));
    if (m0 == null) m0 = keyDiff(todayKey, startKey) <= 0 ? 0 : now;
    m0 = Math.min(m0, now);
    // A rest day: nothing planned today, and tomorrow starts from here.
    if (rest) return { now, m0, end: null, next: hasPlan(ride.dayPlan) ? now : null, over, rest };
    if (!hasPlan(ride.dayPlan)) return { now, m0, end: null, next: null, over };
    let end = dayEnd(R, ride.dayPlan, m0);
    // Over with no place on the route: nothing better than the plan to go by.
    const stopped = over && S.pos != null;
    // Hardly any headway along the route (a day off it): keep the plan's stretch on the map.
    if (stopped && now - m0 > 500) end = { m: now, by: "stopped" };
    return { now, m0, end, next: stopped ? now : end.m, over };
  }

  // Ridden today (or on a day key): distance, climb, descent, moving time.
  function dayStats(key) {
    const d = S.days.find((x) => x.key === key);
    const pts = S.days.ridden.filter((p) => p.key === key);
    const cl = Geo.climbStats(pts.map((p) => ({ d: p.m, e: p.e })));
    let moving = 0;
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].brk) continue;
      const dt = (pts[i].t - pts[i - 1].t) / 1000, dm = pts[i].m - pts[i - 1].m;
      if (dt > 0 && dt < 1800 && dm / dt > 0.8 && dm / dt < 25) moving += dt;
    }
    return { meters: d ? d.meters : 0, up: cl.up, down: cl.down, moving, color: d?.color };
  }

  const mapLink = () => `./?ride=${encodeURIComponent(S.ride.id)}`;

  // The live map opened on one whole day (see openDay in day-view.js).
  const dayLink = (key) => `${mapLink()}&day=${key}`;
  // Any tracking data that day: a ping or a recorded track.
  const tracked = (key) => S.days.some((d) => d.key === key && (d.pings.length > 0 || d.trailPoints > 0));

  // ---------- the card ----------
  // On the live map (opts.map) the card has no picture (the map is right
  // there), the squares wear their day's colour and pick the day on that same
  // map, the calendar comes first and shows every week, and nothing asks for
  // Base Camp: followers see this one. opts.map = { photos(key): how many that
  // day, selected(): the day picked, or null }.
  const cardTop = (kind, now, title, when) =>
    `<div class="card ride${opts.map ? " on-map" : ""}">${opts.picture ? opts.picture(kind, now) : ""}<div class="body"><div class="card-h"><h2>${title}</h2><span class="when">${when}</span></div>`;

  // A ridden day's square: day number, distance, climbing (units in the title
  // and the line below).
  function riddenTile(key, n, word) {
    const s = dayStats(key), up = S.days.ridden.some((p) => p.key === key && p.e != null);
    return { rode: { n, d: numD(s.meters), up: up ? Math.round(U.elev(s.up)).toLocaleString("en-US") : null }, color: s.color, title: `Day ${n}: ${word ? `${word}, ` : ""}${fmtD(s.meters, true)}${up ? `, ${fmtE(s.up)} climbed` : ""}` };
  }
  // tiles: one per day from firstKey. Adds the dates and what a tap does.
  function calendar(tiles, todayIdx, firstKey) {
    tiles.forEach((t, i) => {
      const key = keyAdd(firstKey, i);
      t.title = `${t.title}, ${keyLabel(key)}`;
      if (opts.map) {
        t.key = key;
        const n = opts.map.photos(key);
        t.busy = tracked(key) || n > 0;
        t.pick = t.busy || (!t.rode && t.rest && !!window.Progress.restSpot(S.days, key));
        if (n) t.title += `, ${n} photo${n === 1 ? "" : "s"}`;
      }
    });
    let c = strip(tiles, todayIdx, firstKey);
    const says = [];
    if (tiles.some((x) => x.rode)) says.push(`Each day: ${U.distUnit() === "mi" ? "miles" : "km"} ridden${tiles.some((x) => x.rode?.up != null) ? `, <span>↑ ${U.elevUnit() === "ft" ? "feet" : "metres"} climbed</span>` : ""}`);
    if (opts.map && tiles.some((x) => x.pick)) says.push("Colors match the map. Tap a day to see it there.");
    if (says.length) c += `<div class="strip-key">${says.join("<br>")}</div>`;
    if (opts.map) c += `<div class="day-photos-here"></div>`;
    return c;
  }

  // The ride under way, or still to come. next: where tomorrow starts (live,
  // with a plan), else null.
  function rideCard(now, dayNum, next) {
    const { R, ride, todayKey, startKey } = S;
    const plan = ride.dayPlan, planned = hasPlan(plan);
    const live = ride.status === "live";
    const totalM = R ? R.totalM : 0;
    const toGo = Math.max(0, totalM - now);
    const climbLeft = !R ? 0 : now > 0 ? climbBetween(R, now, totalM).up : R.totUp;
    // Totals ridden so far.
    const ridden = S.days.reduce((s, d) => s + (d.meters || 0), 0);
    // The ride's length as it turns out: ridden plus still to go. A stretch
    // skipped (ferry, lift) or added (detour) changes it, so the ring, the
    // miles ridden and the miles to go always agree, and the finish is 100%.
    const rideM = ridden + toGo;
    const pct = rideM > 0 ? ridden / rideM : 0;
    const cl = Geo.climbStats(S.days.ridden.map((p) => ({ d: p.m, e: p.e })));
    let hero = "", records = "", count = "", cal = "", line = "", whenTxt = "";
    if (live) hero = `<div class="hero">${R ? ring(pct) : ""}<div class="tally"><b>${U.dist(ridden).toFixed(1)}</b><span> ${R ? `of ${fmtD(rideM)}` : U.distUnit()} ridden</span><div class="ud"><span class="up">↑ ${fmtE(cl.up)}<small>climbed</small></span><span class="dn">↓ ${fmtE(cl.down)}<small>descended</small></span></div></div></div>`;
    else {
      hero = `<div class="tally"><b>${numD(totalM)}</b><span> ${U.distUnit()} planned${ride.startDate ? ` · ${keyLabel(ride.startDate)}` : ""}</span></div><div class="pair"><div><div class="k">Climb</div><div class="v">↑ ${fmtE(R.totUp)}</div></div><div><div class="k">Descent</div><div class="v">↓ ${fmtE(R.totDown)}</div></div></div>`;
      if (planned && !opts.map) hero += `<div class="note">${planText(plan)}</div>`;
    }
    if (live) {
      const open = dayOver() ? null : todayKey;
      const rode = S.days.filter((d) => d.meters > 2000).map((d) => ({ key: d.key, meters: d.meters, up: dayStats(d.key).up }));
      const name = (k) => (k === todayKey ? "Today" : k >= startKey ? `Day ${keyDiff(k, startKey) + 1}` : keyLabel(k));
      records = recordsHtml(rode, name, open);
    } else if (R.hasEle) {
      const top = R.pts.reduce((a, p) => (p.es != null && (!a || p.es > a.es) ? p : a), null);
      if (top) records = `<div class="recs" data-n="1">${tile("peak", "Highest point", fmtE(top.es), `${U.distUnit() === "mi" ? "Mile" : "Km"} ${numD(top.m)}`)}</div>`;
    }

    // Days: done, rest days taken, today, and what's left by the plan.
    const rest = live && restToday();
    const done = [];
    if (live) for (let k = startKey; k < todayKey; k = keyAdd(k, 1)) { const s = S.days.find((d) => d.key === k); done.push(s && s.meters > window.Progress.RIDING_DAY_M ? "ride" : "rest"); }
    // The calendar grows a day at a time: days so far and today, no future tiles.
    const tiles = [];
    if (live && (planned || opts.map)) {
      done.forEach((x, i) => tiles.push(x === "ride" ? { cls: "done rode", ...riddenTile(keyAdd(startKey, i), i + 1) } : { cls: "rest past", rest: true, label: "R", sub: "rest", title: `Day ${i + 1}: rest day` }));
      if (dayStats(todayKey).meters > window.Progress.RIDING_DAY_M) tiles.push({ cls: "today rode", ...riddenTile(todayKey, dayNum, "today") });
      else tiles.push({ cls: `today${rest ? " rest" : ""}`, label: rest ? "R" : dayNum, sub: "today", title: `Day ${dayNum}: today${rest ? ", rest day" : ""}` });
      // A day with tracking data opens on the map; today only once it's a
      // riding day (RIDING_DAY_M): until then its square asks "rest day?".
      if (!opts.map) tiles.forEach((x, i) => {
        const key = keyAdd(startKey, i);
        if (key === todayKey && !x.rode) x.tap = true;
        // A past rest day: where the riding before it stopped.
        else if (!x.rode && window.Progress.restSpot(S.days, key)) x.href = `${mapLink()}&rest=${key}`;
        else if (tracked(key)) x.href = dayLink(key);
      });
      cal = calendar(tiles, done.length, startKey);
    }
    if (planned && R) {
      const restPerWeek = plan.rest || 0;
      const leftAfterToday = live ? (next != null ? daysFrom(R, plan, next) : 0) : 0;
      const ridingTotal = live ? done.filter((x) => x === "ride").length + (rest ? 0 : 1) + leftAfterToday : daysFrom(R, plan, 0);
      const restPlanned = Math.round((ridingTotal * restPerWeek) / 7);
      const restTaken = done.filter((x) => x === "rest").length + (rest ? 1 : 0);
      const restLeft = Math.max(0, restPlanned - restTaken);
      const totalDays = live ? done.length + 1 + leftAfterToday + restLeft : ridingTotal + restLeft;
      const finishKey = live ? keyAdd(todayKey, leftAfterToday + restLeft) : keyAdd(ride.startDate || todayKey, totalDays - 1);
      whenTxt = `Estimated ${totalDays} day${totalDays === 1 ? "" : "s"} from ${opts.map ? "the daily" : "your"} plan`;
      const head = live ? `Day ${dayNum} of about ${totalDays}` : `About ${totalDays} day${totalDays === 1 ? "" : "s"}`;
      const sub = live
        ? [`${fmtD(toGo)} and ${fmtE(climbLeft)} of climbing to go`, leftAfterToday ? `About ${leftAfterToday} more riding day${leftAfterToday === 1 ? "" : "s"} after today${restLeft ? `, plus ${restLeft} rest day${restLeft === 1 ? "" : "s"}` : ""}` : restLeft ? `Plus ${restLeft} rest day${restLeft === 1 ? "" : "s"}` : rest ? "" : "Today is the last day!", `Finish around ${keyLabel(finishKey)}`]
        : [`${ridingTotal} riding day${ridingTotal === 1 ? "" : "s"}${restLeft ? ` + ${restLeft} rest day${restLeft === 1 ? "" : "s"}` : ""}`, ride.startDate ? `Finish around ${keyLabel(finishKey)}` : ""];
      count = `<div class="daycount"><div><b>${head}</b>${sub.filter(Boolean).map((x) => `<small>${x}</small>`).join("")}</div></div>`;
      const every = `${restPerWeek} rest day${restPerWeek === 1 ? "" : "s"} a week.`;
      if (opts.map) count += `<div class="note">An estimate, from the rider's daily plan and ${every}</div>`;
      else if (live) cal += `<div class="note">From your plan and ${every}${tiles.some((x) => x.href) ? " Tap a day to see it on the map." : ""}${tiles.some((x) => x.tap) && !rest ? " Resting today? Tap today's square." : ""}</div>`;
      else {
        const dOnly = plan.dist?.[1] ? Math.ceil(totalM / plan.dist[1]) : 0, cOnly = plan.climb?.[1] && R.hasEle ? Math.ceil(R.totUp / plan.climb[1]) : 0;
        if (dOnly && cOnly) cal = `<div class="note">${dOnly >= cOnly ? "Distance" : "Climbing"} sets the pace on this route: ${fmtD(totalM)} at up to ${fmtD(plan.dist[1])} a day takes ${dOnly} day${dOnly === 1 ? "" : "s"}, while ${fmtE(R.totUp)} at up to ${fmtE10(plan.climb[1])} a day would take ${cOnly}.</div>`;
      }
    } else if (live || !opts.map) {
      count = `<div class="daycount"><div><b>${live ? `Day ${dayNum}` : "Not started"}</b>${R ? `<small>${fmtD(toGo)} and ${fmtE(climbLeft)} of climbing to go</small>` : ""}${opts.map ? "" : `<small><span class="to-plan" role="link" tabindex="0">Set a daily plan</span> for a finish date</small>`}</div></div>`;
    }
    if (live && R) {
      const lp = S.last ? Date.parse(S.last.properties.timestamp) : null;
      const posTxt = (m) => `near ${U.distUnit() === "mi" ? "mile" : "km"} ${numD(m)} of the route${pointAt(R, m).e != null ? ` · ${fmtE(pointAt(R, m).e)}` : ""}`;
      if (opts.map) line = lp ? `Last position ${S.pos != null ? posTxt(S.pos) : "off the planned route"}` : "";
      else {
        const offline = opts.offline?.();
        if (S.phone && S.phone.m != null) line = `Your phone: ${posTxt(S.phone.m)}${lp ? ` (last ping ${ago(lp)})` : ""}`;
        else if (lp) line = `Last ping ${ago(lp)}${S.pos != null ? ` · ${posTxt(S.pos)}` : " · off the planned route"}`;
        if (offline && !S.phone) line += ` · <button type="button" class="gps" id="btn-gps">Use my phone's GPS</button>`;
        if (S.phone && S.phone.m == null) line += " · your phone is more than 2 km from the route";
      }
      line = line || !opts.map ? `<div class="note">${line}</div>` : "";
    }
    const parts = opts.map ? [hero, cal, records, count, line] : [hero, records, count, cal, line];
    return `${cardTop(live ? "live" : "planned", now, opts.map ? "Ride stats" : "Ride at a glance", whenTxt)}${parts.join("")}</div></div>`;
  }

  // A finished ride's riding days, numbered by date from the start, so a rest
  // day leaves its gap: { stats: [{ d, n, meters, up … }], span (days in all), k0 }.
  function finishedDays() {
    const rideDays = S.days.filter((d) => d.meters > 500);
    const k0 = S.startKey && rideDays[0] && S.startKey <= rideDays[0].key ? S.startKey : rideDays[0]?.key;
    const stats = rideDays.map((d) => ({ d, n: keyDiff(d.key, k0) + 1, ...dayStats(d.key) }));
    return { stats, span: stats.length ? stats[stats.length - 1].n : 0, k0 };
  }

  function finishedCard() {
    const { stats, span, k0 } = finishedDays();
    const ridden = stats.reduce((x, s) => x + s.meters, 0);
    const cl = Geo.climbStats(S.days.ridden.map((p) => ({ d: p.m, e: p.e })));
    const first = stats[0]?.d.key, last = stats[stats.length - 1]?.d.key;
    const short = (k) => keyLabel(k).replace(/^\w+, /, "");
    let c = cardTop("finished", null, opts.map ? "Ride stats" : "The whole ride", first ? `${short(first)}–${short(last)}` : "");
    c += `<div class="tally"><b>${numD(ridden)}</b><span> ${U.distUnit()} in ${stats.length} riding day${stats.length === 1 ? "" : "s"}${span > stats.length ? ` (${span - stats.length} rest)` : ""}</span></div>`;
    c += `<div class="pair"><div><div class="k">Climbed</div><div class="v">↑ ${fmtE(cl.up)}</div></div><div><div class="k">Descended</div><div class="v">↓ ${fmtE(cl.down)}</div></div></div>`;
    if (opts.map) {
      // Every day with something to show, photos taken around the ride too.
      const keys = S.days.map((d) => d.key).filter((k) => tracked(k) || opts.map.photos(k)).concat(k0 || []).sort();
      const from = keys[0], byKey = new Map(stats.map((s) => [s.d.key, s]));
      const tiles = [];
      if (from) for (let k = from; k <= keys[keys.length - 1]; k = keyAdd(k, 1)) {
        const n = keyDiff(k, k0 || from) + 1;
        if (byKey.has(k)) tiles.push({ cls: "done rode", ...riddenTile(k, n) });
        else if (first && k >= k0 && k < last) tiles.push({ cls: "rest past", rest: true, label: "R", sub: "rest", title: `Day ${n}: rest day` });
        else tiles.push({ cls: "other", label: Number(k.slice(8)), sub: opts.map.photos(k) ? "photos" : "", title: "Not a riding day" });
      }
      if (tiles.length) c += calendar(tiles, 0, from);
    }
    c += recordsHtml(stats.map((x) => ({ key: x.d.key, meters: x.meters, up: x.up })), (k) => `Day ${keyDiff(k, k0) + 1}`, null);
    return c + "</div></div>";
  }

  return {
    fmtD, numD, fmtE, fmtE10, esc, routeModel, pointAt, climbBetween, snap, dayEnd, hasPlan, planText,
    keyAdd, keyDiff, keyLabel, position, where, restToday, dayOver, liveDay, dayStats,
    mapLink, dayLink, tracked, rideCard, finishedDays, finishedCard,
  };
};
