/**
 * studio-home.js — the Ride Studio home: the current ride at a glance.
 *
 * Starts small and ends big:
 *   live ride:  Today at a glance · Tomorrow at a glance · Ride at a glance · Needs you
 *   planned:    Day 1 at a glance · Ride at a glance
 *   finished:   Day by day · the whole ride
 * Today, Tomorrow and Day 1 open the planner with A and B on that day's
 * start and end; Ride at a glance opens the live map.
 *
 * The daily plan (distance and climbing per day, rest days per week) is set on
 * Base Camp. Each day ends at the top distance or the top climbing, whichever
 * comes first. Riding past it gets a cheer; the cards don't move until the
 * day's riding is over (tracking turned off, or the day's recorded ride has
 * arrived). Then Today ends where the rider stopped and Tomorrow starts there.
 * Riding on the same day puts both back to the plan.
 *
 * Online first: every answer is also kept on the phone (Cache Storage). If the
 * Worker doesn't answer within 4 s, the saved answers are shown at once (and
 * replaced if fresh ones arrive), marked Offline. Offline, "where am I" can
 * come from the phone's own GPS; sunrise and sunset are worked out here, so
 * they never need signal.
 */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const API = String(window.TRACKER_SETTINGS?.workerUrl || "").trim().replace(/\/+$/, "");
  const DATA = "studio-data-v1";
  const WAIT_MS = 4000;
  const MI = 1609.344;
  const KIT_RELEASE = "https://raw.githubusercontent.com/ProfB-1111/ride-studio/release/site/version.json";
  const ls = {
    get(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* full or blocked */ } },
  };
  const U = window.Units;
  const fmtD = (m, dec) => { const v = U.dist(m); return `${dec && v < 1000 ? v.toFixed(1) : Math.round(v).toLocaleString("en-US")} ${U.distUnit()}`; };
  const numD = (m) => Math.round(U.dist(m)).toLocaleString("en-US");
  const fmtE = (m) => `${Math.round(U.elev(m)).toLocaleString("en-US")} ${U.elevUnit()}`;
  const fmtE10 = (m) => `${(Math.round(U.elev(m) / 10) * 10).toLocaleString("en-US")} ${U.elevUnit()}`; // plan numbers
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ---------- data: network first, saved copy when there's no signal ----------
  const net = { offline: false, savedAt: 0 };

  async function getJson(url, opts = {}) {
    let cache = null;
    try { cache = await caches.open(DATA); } catch (e) { /* no Cache Storage (old browser, private mode) */ }
    const key = opts.key ? new URL(`__studio/${opts.key}`, location.href).href : url;
    getJson.lastAt = 0;
    const fromCache = async () => {
      const hit = cache && (await cache.match(key));
      if (!hit) return null;
      const at = Number(hit.headers.get("x-saved-at")) || 0;
      getJson.lastAt = at;
      if (!opts.key) net.savedAt = Math.max(net.savedAt, at);
      return hit.json();
    };
    if (net.offline && !opts.retry) {
      const saved = await fromCache();
      if (saved != null) return saved;
      throw new Error("Not saved on this phone yet");
    }
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), opts.wait || WAIT_MS);
      const res = await fetch(url, { signal: ctl.signal, cache: "no-store", headers: opts.headers });
      clearTimeout(timer);
      if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
      const text = await res.text();
      if (cache && !opts.noSave) cache.put(key, new Response(text, { headers: { "Content-Type": "application/json", "x-saved-at": String(Date.now()) } })).catch(() => {});
      return JSON.parse(text);
    } catch (err) {
      if (err.status && err.status !== 503) throw err; // the Worker answered: a real error
      net.offline = true;
      const saved = await fromCache();
      if (saved != null) return saved;
      throw err;
    }
  }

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

  // Nearest point on the route to (lon, lat): {m, d (metres away)}.
  function snap(R, lon, lat) {
    const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
    let best = null;
    for (let i = 0; i < R.pts.length - 1; i++) {
      const a = R.pts[i], b = R.pts[i + 1];
      if (b.m === a.m) continue;
      const ax = (a.lon - lon) * kx, ay = (a.lat - lat) * ky, dx = (b.lon - a.lon) * kx, dy = (b.lat - a.lat) * ky;
      const len2 = dx * dx + dy * dy;
      let t = len2 ? -(ax * dx + ay * dy) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + t * dx, ey = ay + t * dy, d2 = ex * ex + ey * ey;
      if (!best || d2 < best.d2) best = { d2, m: a.m + t * (b.m - a.m) };
    }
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

  // ---------- sun ----------
  // Sunrise and sunset for a date at a place (NOAA's simplified formula,
  // good to a minute or two): {rise, set} in UTC ms, or null (midnight sun).
  function sunTimes(dateKey, lat, lon) {
    const [y, mo, d] = dateKey.split("-").map(Number);
    const rad = Math.PI / 180;
    const J = Date.UTC(y, mo - 1, d, 12) / 86400000 + 2440587.5;
    const n = Math.round(J - 2451545.0 + 0.0008);
    const Js = n - lon / 360;
    const M = (357.5291 + 0.98560028 * Js) % 360;
    const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
    const L = (M + C + 180 + 102.9372) % 360;
    const Jt = 2451545.0 + Js + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
    const dec = Math.asin(Math.sin(L * rad) * Math.sin(23.4397 * rad));
    const cosW = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec));
    if (cosW < -1 || cosW > 1) return null;
    const w = Math.acos(cosW) / rad / 360;
    const ms = (j) => (j - 2440587.5) * 86400000;
    return { rise: ms(Jt - w), set: ms(Jt + w) };
  }

  // ---------- dates ----------
  const dayMs = 86400000;
  const keyAdd = (key, n) => new Date(Date.parse(key + "T12:00:00Z") + n * dayMs).toISOString().slice(0, 10);
  const keyDiff = (a, b) => Math.round((Date.parse(a + "T12:00:00Z") - Date.parse(b + "T12:00:00Z")) / dayMs);
  const keyLabel = (key) => new Date(key + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).replace(",", "");
  const clock = (ms, tz) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
  function ago(ms) {
    const min = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (min < 2) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
  }

  // ---------- weather (Open-Meteo, free, no key) ----------
  const WMO = { 0: ["Clear", "☀️"], 1: ["Mostly clear", "🌤️"], 2: ["Partly cloudy", "⛅"], 3: ["Overcast", "☁️"], 45: ["Fog", "🌫️"], 48: ["Freezing fog", "🌫️"], 51: ["Light drizzle", "🌦️"], 53: ["Drizzle", "🌦️"], 55: ["Heavy drizzle", "🌧️"], 56: ["Freezing drizzle", "🌧️"], 57: ["Freezing drizzle", "🌧️"], 61: ["Light rain", "🌦️"], 63: ["Rain", "🌧️"], 65: ["Heavy rain", "🌧️"], 66: ["Freezing rain", "🌧️"], 67: ["Freezing rain", "🌧️"], 71: ["Light snow", "🌨️"], 73: ["Snow", "🌨️"], 75: ["Heavy snow", "❄️"], 77: ["Snow grains", "🌨️"], 80: ["Showers", "🌦️"], 81: ["Showers", "🌧️"], 82: ["Violent showers", "⛈️"], 85: ["Snow showers", "🌨️"], 86: ["Snow showers", "🌨️"], 95: ["Thunderstorm", "⛈️"], 96: ["Thunderstorm, hail", "⛈️"], 99: ["Thunderstorm, hail", "⛈️"] };
  const wmo = (c) => WMO[c] || ["—", "🌡️"];
  const tC = (c) => (U.metric ? `${Math.round(c)}°C` : `${Math.round((c * 9) / 5 + 32)}°F`);
  const tDeg = (c) => (U.metric ? `${Math.round(c)}°` : `${Math.round((c * 9) / 5 + 32)}°`);
  const wind = (kmh) => (U.metric ? `${Math.round(kmh)} km/h` : `${Math.round(kmh * 0.621371)} mph`);
  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const from = (d) => COMPASS[Math.round(((((d % 360) + 360) % 360) / 22.5)) % 16];
  const wxUrl = (pts, extra) => `https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ latitude: pts.map((p) => p.lat.toFixed(3)).join(","), longitude: pts.map((p) => p.lon.toFixed(3)).join(","), timezone: "auto", ...extra })}`;
  // Kept on the phone per card (not per place), so offline still shows the
  // last forecast for that card wherever the phone is now.
  const wxSavedAt = { t: 0 };
  async function weather(pts, extra, key, force) {
    const wasOff = net.offline;
    try {
      const r = await getJson(wxUrl(pts, extra), { retry: force || !wasOff, wait: force ? 10000 : 0, key: `${key}-${S.ride.id}` });
      wxSavedAt.t = getJson.lastAt; // 0 when fresh
      return Array.isArray(r) ? r : [r];
    } catch (e) {
      return null;
    } finally {
      net.offline = wasOff; // a weather hiccup alone doesn't make the page offline
    }
  }
  const hourIdx = (w, key, hh) => (w?.hourly?.time || []).indexOf(`${key}T${String(hh).padStart(2, "0")}:00`);

  // ---------- drawings ----------
  const BIKE = (x, y, s = 0.5) => `<g transform="translate(${(x - 23 * s).toFixed(1)} ${(y - 30 * s).toFixed(1)}) scale(${s})"><g fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="23" r="7.5"/><circle cx="35" cy="23" r="7.5"/><path d="M11 23 L18 11 L30 11 L35 23 M18 11 L23 23 L11 23 M23 23 L30 11 M15 7 L21 7 M30 11 L28.5 6 L33 6"/></g><g fill="none" stroke="#ff6a00" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="23" r="7.5"/><circle cx="35" cy="23" r="7.5"/><path d="M11 23 L18 11 L30 11 L35 23 M18 11 L23 23 L11 23 M23 23 L30 11 M15 7 L21 7 M30 11 L28.5 6 L33 6"/></g></g>`;
  const FLAG = (x, y) => `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><path d="M0 0V-15" stroke="#eef0ea" stroke-width="1.2"/><path d="M0 -15h9v6h-9z" fill="#eef0ea"/></g>`;
  // Elevation profile between m0 and m1 as an SVG path builder.
  function profileScale(R, m0, m1, W, H, padTop, padBot) {
    const pts = R.pts.filter((p) => p.m >= m0 && p.m <= m1 && p.es != null);
    const ends = [pointAt(R, m0), pointAt(R, m1)].filter((p) => p.e != null);
    const es = pts.map((p) => p.es).concat(ends.map((p) => p.e));
    let lo = Math.min(...es), hi = Math.max(...es);
    if (!es.length) { lo = 0; hi = 1; }
    if (hi - lo < 60) { const mid = (hi + lo) / 2; lo = mid - 30; hi = mid + 30; }
    const x = (m) => ((m - m0) / Math.max(1, m1 - m0)) * W;
    const y = (e) => padTop + (1 - (e - lo) / (hi - lo)) * (H - padTop - padBot);
    const line = (a, b) => {
      const seg = [pointAt(R, a), ...R.pts.filter((p) => p.m > a && p.m < b), pointAt(R, b)].filter((p) => (p.es ?? p.e) != null);
      // thin out to ~1 point per 1.5 px
      const out = []; let lastX = -9;
      seg.forEach((p, i) => { const px = x(p.m); if (px - lastX >= 1.5 || i === seg.length - 1) { out.push([px, y(p.es ?? p.e)]); lastX = px; } });
      return out;
    };
    const path = (pp) => pp.map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join("");
    const area = (pp) => (pp.length ? `${path(pp)}V${H}H${pp[0][0].toFixed(1)}Z` : "");
    return { x, y, line, path, area, ok: es.length > 1 };
  }

  // Day profile: ridden part (orange), the rest of the plan (dashed), and ~15%
  // past the day's end in grey, with a dashed line at the end.
  function dayProfile(R, m0, mEnd, mNow, colors) {
    const W = 326, H = 70;
    const ext = Math.min(R.totalM, mEnd + Math.max(200, (mEnd - m0) * 0.15));
    const P = profileScale(R, m0, ext, W, H, 8, 4);
    if (!P.ok) return "";
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Elevation of the day's stretch, and a little past its end in grey">`;
    const day = P.line(m0, mEnd), past = ext > mEnd + 1 ? P.line(mEnd, ext) : [];
    s += `<path d="${P.area(day)}" fill="${colors.fill}"/>`;
    if (past.length) s += `<path d="${P.area(past)}" fill="#232b2e"/><path d="${P.path(past)}" fill="none" stroke="#6b7a74" stroke-width="1.8"/>`;
    if (mNow != null && mNow > m0) {
      const done = P.line(m0, Math.min(mNow, mEnd)), rest = mNow < mEnd ? P.line(mNow, mEnd) : [];
      s += `<path d="${P.path(done)}" fill="none" stroke="#ff6a2b" stroke-width="2.2"/>`;
      if (rest.length) s += `<path d="${P.path(rest)}" fill="none" stroke="#cfd8d3" stroke-width="1.6" stroke-dasharray="3 3"/>`;
      const q = pointAt(R, Math.min(mNow, ext));
      if (q.e != null) s += `<circle cx="${P.x(q.m).toFixed(1)}" cy="${P.y(q.e).toFixed(1)}" r="4.5" fill="#ffb347" stroke="#ff6a2b" stroke-width="1.5"/>`;
    } else s += `<path d="${P.path(day)}" fill="none" stroke="${colors.stroke}" stroke-width="2"/>`;
    if (ext > mEnd + 1) s += `<path d="M${P.x(mEnd).toFixed(1)} 4V${H}" stroke="#ff6a2b" stroke-width="1.2" stroke-dasharray="3 3"/>`;
    return s + "</svg>";
  }

  // Faint contour lines behind the drawings: the business card's background,
  // measured from its main summit, which is put at (x, y).
  const TOPO = "M11 77 -1 77.8 -13 76 -26 71.5 -38 65.1 -53 54.3 -78 33.1 -91 21 -107 3.6 -110.1 1 -114 -1.3 -119 -2.8 -125 -3.1 -147 0.7 -153 0.9 -158 0.5 -165 -1.3 -171 -3.8 -178 -7.8 -185 -12.6 -197 -22.5 -206.5 -32 -213.2 -41 -216.9 -49 -218.4 -58 -217.3 -67 -213.8 -77 -207.9 -87 -201 -94.4 -193 -99.7 -186 -102.9 -162 -111.7 -138 -124.3 -132 -126.5 -126 -127.9 -120 -128.5 -113 -128.4 -103 -126.7 -94 -123.8 -85 -119.4 -78 -114.3 -72.6 -109 -68.3 -103 -58.9 -83 -56.5 -80 -53 -77.4 -46 -74.5 -36 -72.3 -26 -71 -18 -71.1 -10 -73 -3 -77 3 -82.5 16.2 -98 23.1 -105 32 -111.5 42 -116.3 51 -119.3 59 -121.3 67 -122.5 74 -122.9 80 -122.5 86 -121.2 92 -118.8 97 -115.7 102.9 -110 107 -103 109.1 -95 109.4 -86 108.1 -77 105.6 -68 95.1 -44 92.2 -34 91.3 -23 92.4 7 91.3 15 88.9 22 86.7 26 83.6 30 76 36.7 53 51.1 28 70.3 20 74.5 11 77ZM8 67.2 3 67.8 -3 67.8 -14 65.8 -25 61.3 -36 54.5 -50 42.9 -74.2 20 -85.8 7 -98.1 -10 -101.1 -13 -105 -15.5 -110 -16.8 -117 -16.9 -125 -15.9 -144 -12.1 -155 -11.6 -161 -12.5 -167 -14.4 -173 -17.3 -180 -21.8 -188 -28.3 -195.3 -36 -200.8 -44 -203.7 -51 -204.9 -58 -204.4 -66 -201.8 -74 -198 -80.6 -192.1 -87 -184.6 -92 -177 -95.3 -155.8 -103 -132 -114.9 -127 -116.7 -121 -118.1 -116 -118.6 -110 -118.4 -102 -116.8 -94 -113.7 -87 -109.2 -81.6 -104 -78.1 -99 -75.8 -94 -73.9 -87 -71.6 -72 -70 -68.5 -67.4 -66 -64 -64.7 -60 -64 -43 -62.8 -20 -60 -11 -59.9 -2 -61.8 5 -65.9 11 -71.8 22.7 -87 29 -94 36 -99.8 44 -104.3 50 -106.5 56 -108 68 -109 74 -108.5 79 -107.3 83 -105.8 87 -103.4 91.5 -99 94.4 -94 96.2 -87 96.3 -80 95.2 -74 93.2 -68 82.9 -48 79.1 -37 77.8 -25 78.2 3 77.2 10 74.9 17 69.6 25 61 32.7 45 44.1 24 60.3 16 64.7 8 67.2ZM0 61 -6 60.7 -12 59.5 -18 57.4 -25 53.9 -38 44.6 -54.6 29 -70.7 12 -79.7 0 -84.8 -10 -87.2 -17 -90 -28.2 -92 -31.1 -94 -31.5 -97 -31 -116 -25.7 -133 -21.8 -148 -19.8 -155 -20 -162 -21.4 -169 -24.3 -176 -28.6 -182.5 -34 -187.9 -40 -191.8 -46 -194.3 -52 -195.4 -58 -195.1 -65 -193.4 -71 -190.1 -77 -184.4 -83 -177 -87.6 -150 -97.9 -127 -108.6 -121 -110.4 -115 -111.2 -109 -111 -103 -109.7 -96 -106.6 -90 -102 -86.1 -97 -83.4 -91 -82.3 -85 -82.3 -78 -85.9 -49 -85 -44.2 -83 -43.2 -79 -44.3 -63 -52.1 -57 -53.9 -51 -55 -38 -55.2 -9 -52 -2 -52.2 4 -53.5 9.5 -56 14.6 -60 19 -65.2 28.7 -79 33.5 -85 39 -90.3 45 -94.4 54 -97.9 63 -99.1 72 -98 79 -94.6 82.6 -91 84.8 -87 86 -82 85.8 -77 83.5 -69 73 -50 69.6 -40 68.3 -28 69.3 -7 69.2 1 68.2 8 65.7 15 61.8 21 56 27 23 52.4 17 56.2 12 58.6 6 60.3 0 61ZM-137 -26.9 -148 -26.1 -158 -27.3 -167 -30.8 -175.7 -37 -182.6 -45 -186.5 -53 -187.5 -58 -187.6 -62 -187 -66 -185.7 -70 -183.4 -74 -180.9 -77 -177.5 -80 -173 -82.8 -166 -86 -145 -93.9 -127 -101.8 -120 -103.9 -114 -104.6 -108 -104.1 -102 -102.2 -97 -99.1 -93.3 -95 -90.7 -90 -89.5 -84 -89.7 -77 -91.1 -69 -94.3 -58 -97.5 -50 -100.3 -45 -103.4 -41 -106.6 -38 -111 -35 -122 -30.3 -137 -26.9ZM2 55 -4 55.2 -11 54.1 -18 51.6 -24 48.3 -30.3 44 -37.4 38 -55.1 20 -66.8 6 -70.7 0 -73.7 -6 -75.6 -12 -76.1 -17 -75.6 -23 -73.9 -28 -69.6 -35 -63.6 -41 -57 -45.3 -49 -48.1 -42 -49.1 -35 -49.1 -9 -46 0 -45.5 8 -46.1 14.7 -48 20 -51 24.3 -55 38.8 -76 43 -80.7 46.9 -84 52.1 -87 58 -88.7 63 -88.8 68 -87.5 71 -85.6 73.2 -83 74.4 -80 74.6 -76 72.4 -69 63 -52 60 -42 59.5 -31 61.8 -10 62.1 -2 61.4 5 59.3 12 55.7 18 50.3 24 25 44 13 51.7 8 53.7 2 55ZM-136 -32 -146 -31.4 -155 -32.5 -163 -35.5 -170 -40.2 -176.1 -47 -179.5 -54 -180.4 -58 -180.5 -62 -178.6 -69 -174.1 -75 -166.9 -80 -160 -83.1 -130 -94.5 -123 -96.8 -117 -98 -111 -97.9 -106 -96.4 -102.1 -94 -99.3 -91 -97.2 -87 -96.2 -82 -96.2 -76 -97.4 -69 -99.8 -61 -102.6 -54 -108 -45.4 -115 -39.2 -124 -34.9 -136 -32ZM-2 50 -7 49.7 -13 48.2 -19 45.6 -25 41.9 -37 31.7 -52.3 15 -61.1 3 -65.9 -7 -67 -12 -67.2 -17 -66.3 -22 -64.8 -26 -61 -32 -56 -37.1 -50 -40.7 -43 -42.9 -37 -43.6 -30 -43.6 -1 -40.1 11 -39.6 23 -41.1 38 -46 42 -45.8 44.8 -43 47 -38.3 52 -23.5 54.7 -13 55.7 -6 55.8 0 54.9 6 53.1 11 49.5 17 43.8 23 21 40.9 15 44.8 9 47.7 3 49.5 -2 50ZM-134 -36.8 -143 -36.1 -151 -36.9 -158 -39.2 -164.2 -43 -170 -49 -172.9 -55 -173.8 -61 -172.3 -67 -169.7 -71 -165.1 -75 -159.9 -78 -152 -81.2 -132 -88.2 -123 -90.7 -116 -91.3 -110 -89.8 -107.2 -88 -105 -85.4 -103.4 -82 -102.7 -78 -102.8 -73 -103.5 -68 -107.1 -57 -111.1 -50 -117 -44 -125 -39.4 -134 -36.8ZM4 44.1 -2 44.9 -9 44.2 -15.6 42 -22 38.4 -28.8 33 -36 26 -44.7 16 -51.4 7 -55 1 -57.6 -5 -59 -11 -59.1 -16 -58 -21 -55.7 -26 -52 -30.8 -48.1 -34 -44.3 -36 -40 -37.5 -35 -38.3 -29 -38.6 -20 -38 5 -34.6 26 -32.6 32 -31.4 36 -29.7 40 -26.7 43.8 -22 48.1 -13 50.1 -3 49.4 5 48.1 9 46 13 39 21.2 25 32.4 13 40.4 4 44.1ZM-137 -40.9 -144 -40.8 -150 -41.8 -155.6 -44 -160.1 -47 -163.9 -51 -166.4 -56 -167 -61 -165.5 -66 -162.5 -70 -158.6 -73 -152.8 -76 -145 -79 -134 -82.2 -126 -83.9 -120 -84.2 -115 -82.8 -112.5 -81 -111 -79 -109.4 -73 -110 -65 -113.4 -56 -117.6 -50 -123 -45.6 -130 -42.4 -137 -40.9ZM3 39.2 -3 39.9 -8 39.3 -14 37.4 -20 34 -26 29.3 -32 23.4 -38.3 16 -44 8 -47.5 2 -49.7 -3 -51 -8 -51.4 -13 -50.6 -18 -48.5 -23 -45.3 -27 -42 -29.6 -38 -31.6 -34 -32.8 -24 -33.7 -11 -32.6 13 -28.8 23 -26.7 30.1 -24 36 -20 40.2 -15 43.5 -8 44.6 -1 43.6 6 40.1 13 33.8 20 22 29.3 12 35.7 3 39.2ZM-136 -45.8 -141 -45.6 -146 -46.2 -151 -48 -154.2 -50 -157.2 -53 -159.3 -57 -159.6 -61 -158.7 -64 -156.7 -67 -153.1 -70 -149 -72.2 -143 -74.5 -136 -76.3 -130 -77.2 -125 -77.1 -121.2 -76 -118 -73.1 -116.5 -69 -116.6 -64 -118.6 -58 -121.1 -54 -125.4 -50 -130 -47.5 -136 -45.8ZM2 34.1 -3 34.6 -8 34 -13 32.2 -17.1 30 -22 26.3 -27 21.5 -32 15.6 -36.6 9 -40 3 -42.1 -2 -43.3 -7 -43.6 -11 -43.1 -15 -41.6 -19 -39 -22.5 -36 -25 -29 -27.9 -21 -28.8 -9 -28.1 6 -25.7 17 -23.1 25.3 -20 31.4 -16 35.7 -11 38.4 -5 39.1 1 37.7 7 34.2 13 28 19.4 18 26.8 9 31.9 2 34.1ZM-136 -52 -142 -51.9 -147.2 -54 -149.3 -56 -150.3 -58 -150.5 -60 -150.1 -62 -148.9 -64 -146.6 -66 -141 -68.7 -134 -69.9 -129 -69 -126.3 -67 -125.4 -65 -125.1 -63 -125.7 -60 -127.4 -57 -129.4 -55 -132.7 -53 -136 -52ZM4 28.2 -4 28.9 -8 28.1 -12 26.6 -16 24.2 -20 20.9 -27.7 12 -33.4 2 -35 -3 -35.6 -7 -35.4 -11 -34.6 -14 -32.9 -17 -29.8 -20 -25 -22.4 -18 -23.7 -9 -23.7 2 -22.2 12 -19.9 19.9 -17 26 -13.3 30.2 -9 32.7 -4 33.4 1 32.4 6 29.6 11 25 16 18 21.4 11 25.5 4 28.2ZM4 22.2 -3 22.6 -9 21 -15.2 17 -21.4 10 -25.7 2 -27.1 -5 -26.9 -8 -25.9 -11 -24 -13.8 -22 -15.5 -17 -17.7 -11 -18.6 -4 -18.5 4 -17.3 11 -15.4 17 -12.8 21.3 -10 25 -6 26.7 -2 27 2 26 6 24 9.4 20 13.7 15 17.4 9 20.5 4 22.2ZM4 15.1 -1 15.3 -6 14 -10.5 11 -14.1 7 -16.6 2 -17.4 -3 -16.3 -7 -13.5 -10 -10 -11.6 -6 -12.4 3 -11.9 11.6 -9 15 -6.8 17.7 -4 18.7 -2 19.4 1 18.9 4 17.3 7 15 9.6 11.8 12 8 13.9 4 15.1Z";
  const topo = (x, y) => `<path d="${TOPO}" transform="translate(${x.toFixed(0)} ${y.toFixed(0)})" fill="none" stroke="#1d3a31" stroke-width="0.9" stroke-linejoin="round"/>`;

  // Small map of a day's stretch (top-down), on faint contour lines.
  function dayMap(R, m0, m1) {
    const W = 326, H = 110, pad = 18;
    const ext = Math.min(R.totalM, m1 + Math.max(200, (m1 - m0) * 0.15));
    const seg = [pointAt(R, m0), ...R.pts.filter((p) => p.m > m0 && p.m < ext), pointAt(R, ext)];
    const lat0 = seg[0].lat, kx = Math.cos((lat0 * Math.PI) / 180);
    const xs = seg.map((p) => p.lon * kx), ys = seg.map((p) => -p.lat);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const k = Math.min((W - 2 * pad) / Math.max(1e-9, maxX - minX), (H - 2 * pad) / Math.max(1e-9, maxY - minY));
    const ox = (W - (maxX - minX) * k) / 2, oy = (H - (maxY - minY) * k) / 2;
    const P = (p) => [ox + (p.lon * kx - minX) * k, oy + (-p.lat - minY) * k];
    const path = (list) => { const out = []; let last = null; list.forEach((p, i) => { const q = P(p); if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > 1.2 || i === list.length - 1) { out.push(q); last = q; } }); return out.map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(""); };
    const day = seg.filter((p) => p.m <= m1).concat([pointAt(R, m1)]), past = [pointAt(R, m1), ...seg.filter((p) => p.m > m1)];
    const a = P(seg[0]), b = P(pointAt(R, m1));
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Map of the day's stretch" style="border-radius:10px;background:#0f1a17">
      ${topo(W * 0.78, H * 0.4)}
      <path d="${path(past)}" fill="none" stroke="#6b7a74" stroke-width="2" stroke-linecap="round"/>
      <path d="${path(day)}" fill="none" stroke="#ffb347" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${a[0].toFixed(1)}" cy="${a[1].toFixed(1)}" r="5" fill="#ff6a2b" stroke="#fff" stroke-width="1.6"/>
      <circle cx="${b[0].toFixed(1)}" cy="${b[1].toFixed(1)}" r="6" fill="#e0592a" stroke="#fff" stroke-width="1.6"/><path d="M${(b[0] - 2.5).toFixed(1)} ${b[1].toFixed(1)}l1.8 1.8 3.4-3.6" fill="none" stroke="#fff" stroke-width="1.5"/>
    </svg>`;
  }

  // The whole ride: elevation silhouette with the ridden part in orange (or in
  // day colours once finished), the bike at the position, start and finish.
  function ridePicture(R, mNow, dayRanges) {
    const W = 358, H = 170;
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="The whole route${mNow != null ? `, ${Math.round((mNow / R.totalM) * 100)} percent ridden` : ""}"><rect width="${W}" height="${H}" fill="#0e1714"/>${topo(268, 46)}`;
    // back ridges for depth
    s += `<path d="M0 170V112L30 104 58 110 92 92 124 100 160 80 196 92 230 74 262 86 298 70 330 82 358 76V170Z" fill="#16302a"/>`;
    const P = profileScale(R, 0, R.totalM, W - 28, H, 60, 14);
    const shift = (d) => d.replace(/([ML])([\d.]+)/g, (_, c, x) => `${c}${(Number(x) + 14).toFixed(1)}`).replace(/H([\d.]+)Z/, (_, x) => `H${(Number(x) + 14).toFixed(1)}Z`);
    if (!P.ok) {
      // no elevation: a flat line
      const y = 130, x0 = 14, x1 = W - 14, xp = mNow != null ? x0 + (x1 - x0) * (mNow / R.totalM) : null;
      s += `<path d="M0 ${H}V${y}H${W}V${H}Z" fill="#0b1310"/><path d="M${x0} ${y}H${x1}" stroke="#eef0ea" stroke-opacity="0.55" stroke-width="1.6" stroke-dasharray="4 4"/>`;
      if (xp != null) s += `<path d="M${x0} ${y}H${xp.toFixed(1)}" stroke="#ff6a2b" stroke-width="3" stroke-linecap="round"/>` + BIKE(xp, y);
      return s + `<circle cx="${x0}" cy="${y}" r="4.5" fill="#3ccb6a" stroke="#0b1310" stroke-width="1.4"/>${FLAG(x1, y)}</svg>`;
    }
    const all = P.line(0, R.totalM);
    s += `<path d="${shift(P.area(all))}" fill="#12271f"/>`;
    if (dayRanges) {
      s += `<path d="${shift(P.path(all))}" fill="none" stroke="#eef0ea" stroke-opacity="0.35" stroke-width="1.4"/>`;
      dayRanges.forEach((d) => d.ranges.forEach((r) => { const pp = P.line(r.from, r.to); if (pp.length > 1) s += `<path d="${shift(P.path(pp))}" fill="none" stroke="${d.color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`; }));
    } else if (mNow != null && mNow > 0) {
      const done = P.line(0, mNow), rest = P.line(mNow, R.totalM);
      s += `<path d="${shift(P.path(rest))}" fill="none" stroke="#eef0ea" stroke-opacity="0.55" stroke-width="1.6" stroke-dasharray="4 4"/>`;
      s += `<path d="${shift(P.path(done))}" fill="none" stroke="#ff6a2b" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
    } else s += `<path d="${shift(P.path(all))}" fill="none" stroke="#eef0ea" stroke-opacity="0.75" stroke-width="1.8" stroke-dasharray="4 4"/>`;
    const p0 = all[0], p1 = all[all.length - 1];
    s += `<circle cx="${(p0[0] + 14).toFixed(1)}" cy="${p0[1].toFixed(1)}" r="4.5" fill="#3ccb6a" stroke="#0b1310" stroke-width="1.4"/>${FLAG(p1[0] + 14, p1[1])}`;
    if (mNow != null && !dayRanges) { const q = pointAt(R, mNow); if (q.e != null) s += BIKE(P.x(q.m) + 14, P.y(q.e)); }
    return s + "</svg>";
  }

  // ---------- mini maps (real map tiles) ----------
  // The same map the planner uses: each route's map extract (.pmtiles), from
  // the copy the planner saved on this phone when there is one (so it works
  // with no signal), else straight from the Worker. No map library or no
  // map: the plain drawing stays.
  const MAPS = { list: [], archives: null, gen: 0 };
  const mapsOk = () => typeof maplibregl !== "undefined" && typeof pmtiles !== "undefined" && typeof basemaps !== "undefined";
  // Why the last try showed no map (shown as the drawing's tooltip on a
  // computer, to help find the cause).
  MAPS.why = [];
  async function openArchive(url, name, cache) {
    const fromBlob = (blob) => new pmtiles.PMTiles(new pmtiles.FileSource(new File([blob], name)));
    const hit = cache && (await cache.match(url));
    if (hit) return fromBlob(await hit.blob());
    if (net.offline) return null;
    // Online: read just the parts needed (HTTP ranges).
    try { const a = new pmtiles.PMTiles(url); await a.getHeader(); return a; } catch (e) { MAPS.why.push(`ranges: ${e.message}`); }
    // Some connections and browsers refuse ranges through the Worker: fetch
    // the whole extract once instead, and keep it where the planner keeps its
    // maps (so the planner and the next visit use it too).
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status === 404 ? "no map built for this route yet" : `map file: error ${res.status}`);
    const blob = await res.blob();
    if (cache) cache.put(url, new Response(blob, { headers: { "Content-Type": "application/octet-stream" } })).catch(() => {});
    return fromBlob(blob);
  }
  // The kit's Worker serves maps from this copy's GitHub repo, at the same
  // address the planner uses (so the planner's saved copies are found here too).
  const TILES_REPO = /\.github\.io$/i.test(location.hostname) ? `${location.hostname.split(".")[0]}/${location.pathname.split("/").filter(Boolean)[0] || ""}` : "";
  async function mapArchives() {
    if (MAPS.archives) return MAPS.archives;
    let cache = null;
    try { cache = await caches.open("plan-data-v1"); } catch (e) { /* no Cache Storage */ }
    const out = [];
    MAPS.why = [];
    for (const r of S.routes) {
      const url = `${API}/tiles/${TILES_REPO}/${S.ride.id}--${r.meta.id}.pmtiles`;
      try {
        const a = await openArchive(url, `${S.ride.id}--${r.meta.id}.pmtiles`, cache);
        if (a) { await a.getHeader(); out.push(a); }
      } catch (e) { MAPS.why.push(`${r.meta.name || r.meta.id}: ${e.message}`); }
    }
    return (MAPS.archives = out);
  }
  function studioProtocol(params, abort) {
    const m = /^studiomap:\/\/g(\d+)(?:\/(\d+)\/(\d+)\/(\d+))?/.exec(params.url);
    const archives = MAPS.archives || [];
    if (!m || !archives.length) return Promise.reject(new Error("No map"));
    if (m[2] === undefined) {
      return Promise.all(archives.map((a) => a.getHeader())).then(async (headers) => ({
        data: {
          ...(await archives[0].getTileJson(`studiomap://g${m[1]}`)),
          tiles: [`studiomap://g${m[1]}/{z}/{x}/{y}`],
          minzoom: Math.min(...headers.map((h) => h.minZoom)),
          maxzoom: Math.max(...headers.map((h) => h.maxZoom)),
        },
      }));
    }
    const [z, x, y] = [m[2], m[3], m[4]].map(Number);
    return (async () => {
      for (const a of archives) {
        try { const r = await a.getZxy(z, x, y, abort.signal); if (r && r.data) return { data: new Uint8Array(r.data) }; } catch (e) { if (abort.signal.aborted) throw e; }
      }
      return { data: new Uint8Array() };
    })();
  }
  const lineOf = (R, m0, m1) => [pointAt(R, m0), ...R.pts.filter((p) => p.m > m0 && p.m < m1), pointAt(R, m1)].map((p) => [p.lon, p.lat]);
  // Fill every [data-minimap] box on the page with a little, still map.
  async function drawMiniMaps() {
    MAPS.list.forEach((m) => { try { m.remove(); } catch (e) { /* gone */ } });
    MAPS.list = [];
    const boxes = [...document.querySelectorAll("[data-minimap]")];
    const noMap = (why) => boxes.forEach((b) => (b.title = `Map not shown: ${why}`));
    if (!boxes.length || !S.R) return;
    if (!mapsOk()) return noMap("the map library didn't load (blocked or no signal)");
    const archives = await mapArchives();
    if (!archives.length) return noMap(MAPS.why.join("; ") || (net.offline ? "offline, and the planner hasn't saved this route's map" : "no map for this ride's routes")); // keep the drawings
    if (!MAPS.proto) { maplibregl.addProtocol("studiomap", studioProtocol); MAPS.proto = true; }
    const gen = ++MAPS.gen;
    const R = S.R;
    for (const box of boxes) {
      if (!document.body.contains(box)) continue;
      const spec = JSON.parse(box.dataset.minimap);
      const lines = [];
      const add = (m0, m1, kind) => { if (m1 > m0 + 1) lines.push({ type: "Feature", properties: { kind }, geometry: { type: "LineString", coordinates: lineOf(R, m0, m1) } }); };
      add(0, R.totalM, "route");
      (spec.parts || []).forEach(([m0, m1, kind]) => add(m0, m1, kind));
      const dots = (spec.dots || []).map(([m, kind]) => { const q = pointAt(R, m); return { type: "Feature", properties: { kind }, geometry: { type: "Point", coordinates: [q.lon, q.lat] } }; });
      const fit = lineOf(R, spec.fit[0], spec.fit[1]);
      let minX = 180, minY = 90, maxX = -180, maxY = -90;
      fit.forEach(([x, y]) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); });
      const holder = document.createElement("div");
      holder.className = "mm";
      box.appendChild(holder);
      try {
        const style = {
          // No labels or icons on these little maps, so no fonts or sprites to fetch: works offline.
          version: 8,
          sources: { protomaps: { type: "vector", url: `studiomap://g${gen}`, attribution: "© OpenStreetMap · Protomaps" }, lines: { type: "geojson", data: { type: "FeatureCollection", features: lines } }, dots: { type: "geojson", data: { type: "FeatureCollection", features: dots } } },
          layers: [
            ...basemaps.layers("protomaps", basemaps.namedFlavor("light"), { lang: "en" }).filter((l) => l.type !== "symbol"),
            { id: "casing", type: "line", source: "lines", filter: ["!=", ["get", "kind"], "route"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": 7 } },
            { id: "route", type: "line", source: "lines", filter: ["==", ["get", "kind"], "route"], layout: { "line-join": "round" }, paint: { "line-color": "#1e4fb4", "line-width": 2.5, "line-opacity": 0.75 } },
            { id: "ahead", type: "line", source: "lines", filter: ["==", ["get", "kind"], "ahead"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#8a949a", "line-width": 4 } },
            { id: "plan", type: "line", source: "lines", filter: ["==", ["get", "kind"], "plan"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffb347", "line-width": 4.5 } },
            { id: "ridden", type: "line", source: "lines", filter: ["==", ["get", "kind"], "ridden"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ff6a2b", "line-width": 4.5 } },
            ...((spec.days || []).map((d, i) => ({ id: `day${i}`, type: "line", source: "lines", filter: ["==", ["get", "kind"], `day${i}`], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": d, "line-width": 4.5 } }))),
            { id: "dots", type: "circle", source: "dots", paint: { "circle-radius": ["match", ["get", "kind"], "now", 7, 5.5], "circle-color": ["match", ["get", "kind"], "start", "#3ccb6a", "now", "#ffb347", "end", "#e0592a", "#ffffff"], "circle-stroke-color": ["match", ["get", "kind"], "now", "#ff6a2b", "#ffffff"], "circle-stroke-width": 2 } },
          ],
        };
        const map = new maplibregl.Map({ container: holder, style, bounds: [[minX, minY], [maxX, maxY]], fitBoundsOptions: { padding: 22 }, interactive: false, attributionControl: { compact: true }, fadeDuration: 0 });
        map.on("load", () => { box.classList.add("has-map"); box.removeAttribute("title"); });
        map.on("error", (e) => { (window.__studioMapErrors = window.__studioMapErrors || []).push(String(e && e.error && e.error.message || e)); });
        MAPS.list.push(map);
      } catch (e) { holder.remove(); } // no WebGL: the drawing stays
    }
  }

  // A drawing that a real map replaces once its tiles load.
  const miniBox = (svg, spec) => `<div class="minimap${spec.tall ? " tall" : ""}" data-minimap='${esc(JSON.stringify(spec))}'>${svg}</div>`;

  function ring(pct) {
    const r = 30, c = 2 * Math.PI * r, on = Math.max(0, Math.min(1, pct)) * c;
    return `<svg viewBox="0 0 76 76" role="img" aria-label="${Math.round(pct * 100)} percent of the ride's distance done"><circle cx="38" cy="38" r="${r}" fill="none" stroke="#26352f" stroke-width="8"/>${on > 0.5 ? `<circle cx="38" cy="38" r="${r}" fill="none" stroke="#ff6a2b" stroke-width="8" stroke-linecap="${pct >= 0.02 ? "round" : "butt"}" stroke-dasharray="${on.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 38 38)"/>` : ""}<text x="38" y="44" text-anchor="middle" fill="#eef0ea" font-size="17" font-weight="700" font-family="system-ui,sans-serif">${Math.round(pct * 100)}%</text></svg>`;
  }

  // Days as a calendar: a week per row, starting on the week start chosen in
  // Base Camp (or this phone's usual one), weekday letters on top, the first
  // ride day under its weekday. Past rest days, today, and the days still to
  // come (rest days at the end). Very long rides show the weeks around now.
  function weekStartDay() {
    const w = S.ride?.dayPlan?.weekStart;
    return Number.isInteger(w) ? w : U.weekStartAuto ? U.weekStartAuto() : 1;
  }
  function strip(tiles, todayIdx, firstKey) {
    const ws = weekStartDay();
    const dow = firstKey ? new Date(firstKey + "T12:00:00Z").getUTCDay() : ws;
    const lead = (dow - ws + 7) % 7;
    const cells = Array(lead).fill(null).concat(tiles);
    const weeks = Math.ceil(cells.length / 7);
    let first = 0, last = weeks - 1, note = "";
    if (weeks > 6) {
      const w = Math.floor((lead + Math.max(0, todayIdx)) / 7);
      first = Math.max(0, w - 1); last = Math.min(weeks - 1, first + 2);
      const hidden = weeks - (last - first + 1);
      note = `<div class="more-weeks">Weeks ${first + 1}–${last + 1} of ${weeks} shown (${hidden} more week${hidden === 1 ? "" : "s"})</div>`;
    }
    const lang = navigator.language || "en-US";
    const names = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 0, 4 + ((ws + i) % 7))).toLocaleDateString(lang, { weekday: "narrow", timeZone: "UTC" }));
    const head = `<div class="strip-head" aria-hidden="true">${names.map((n) => `<span>${esc(n)}</span>`).join("")}</div>`;
    const row = cells.slice(first * 7, (last + 1) * 7);
    while (row.length % 7) row.push(null);
    const html = row.map((t) => (t ? `<div class="${t.cls}"${t.title ? ` title="${esc(t.title)}"` : ""}><span>${t.label}</span>${t.sub ? `<small>${t.sub}</small>` : ""}</div>` : `<div class="blank"></div>`)).join("");
    return `${head}<div class="strip" role="img" aria-label="${esc(tiles.map((t) => t.title).join(", "))}">${html}</div>${note}`;
  }

  // ---------- load ----------
  const S = {};
  let loadedAt = 0;

  async function load() {
    if (!API) return empty('Ride Studio isn\'t connected yet. Open the <a href="guide/">setup guide</a>.');
    let cfg = null;
    try { cfg = await getJson(`${API}/config`); } catch (e) { /* offline with nothing saved yet */ }
    if (cfg?.private && !net.offline && window.trackerUnlock) await window.trackerUnlock(cfg);
    let rides;
    try { rides = await getJson(`${API}/rides`); } catch (e) {
      return empty(net.offline ? "No signal, and nothing saved on this phone yet. Open Ride Studio once with signal and it keeps the ride for offline use." : `Couldn't load your rides (${esc(e.message)}).`);
    }
    if (!rides.length) return empty('No rides yet. Make one in the <a href="routes.html">Workshop</a>: + New ride.');
    const st = (r) => (r.archived ? "archived" : r.startUtc && Date.parse(r.startUtc) <= Date.now() ? "live" : "planned");
    const want = new URLSearchParams(location.search).get("ride");
    const pick = rides.find((r) => r.id === want)
      || rides.find((r) => st(r) === "live")
      || rides.filter((r) => st(r) === "planned").sort((a, b) => String(a.startUtc || a.startDate || "9").localeCompare(String(b.startUtc || b.startDate || "9")))[0]
      || rides.slice().sort((a, b) => String(b.startUtc).localeCompare(String(a.startUtc)))[0];
    const ride = await getJson(`${API}/rides/${encodeURIComponent(pick.id)}`);
    ride.status = st(ride);
    const visible = (ride.routes || []).filter((r) => r.visible !== false && r.role !== "alt");
    const routes = (await Promise.all(visible.map(async (r) => {
      try { return { meta: r, geo: await getJson(`${API}/rides/${ride.id}/routes/${r.id}?v=${r.version || ride.version}`) }; } catch (e) { return null; }
    }))).filter(Boolean);
    let track = { features: [] }, trail = [];
    if (ride.status !== "planned") {
      try { track = await getJson(`${API}/rides/${ride.id}/track${ride.status === "archived" ? `?v=${ride.version}` : ""}`); } catch (e) { /* none saved */ }
      if (ride.trailPoints > 0) try { trail = await getJson(`${API}/rides/${ride.id}/trail?v=${ride.trailVersion || ride.version}`); } catch (e) { /* none saved */ }
    }
    loadedAt = Date.now();
    Object.assign(S, { cfg, ride, routes, track, trail });
    compute();
    render();
    if (!net.offline) ls.set(`studio.fresh.${ride.id}`, String(Date.now()));
    loadWeather();
    needsYou();
    if (net.offline) phoneGps(false);
  }

  function compute() {
    const { ride, routes, track, trail } = S;
    const savedTz = ls.get(`studio.tz.${ride.id}`);
    const haveTz = typeof tzlookup === "function";
    const tzOf = (lon, lat) => (haveTz ? Geo.tzAt(lon, lat) : savedTz || Intl.DateTimeFormat().resolvedOptions().timeZone);
    const pings = (track.features || []).filter((f) => f.geometry?.type === "Point" && f.properties?.timestamp)
      .sort((a, b) => a.properties.timestamp.localeCompare(b.properties.timestamp));
    pings.forEach((f) => (f.properties.tz = tzOf(f.geometry.coordinates[0], f.geometry.coordinates[1])));
    const gapMin = Math.max(75, 4 * (ride.intervalMin || 10));
    const split = (list) => {
      const segs = []; let cur = [];
      list.forEach((f, i) => {
        if (i) {
          const prev = list[i - 1];
          if ((Date.parse(f.properties.timestamp) - Date.parse(prev.properties.timestamp)) / 60000 > gapMin || /turned off/i.test(prev.properties.event || "")) { segs.push(cur); cur = []; }
        }
        cur.push(f);
      });
      if (cur.length) segs.push(cur);
      return segs;
    };
    const st = ride.start && routes.find((x) => x.meta.id === ride.start.route);
    const start = st ? { features: st.geo.features, reverse: !!ride.start.reverse } : null;
    const mains = routes.flatMap((x) => x.geo.features || []);
    const days = Progress.build(pings, mains, split, trail, start);
    const R = days.route.lines.length ? routeModel(days.route) : null;
    const last = pings[pings.length - 1] || null;
    const first = R ? R.pts[0] : null;
    const tz = last ? last.properties.tz : first ? tzOf(first.lon, first.lat) : savedTz || Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (haveTz && tz) ls.set(`studio.tz.${ride.id}`, tz);
    const todayKey = Geo.dateKey(Date.now(), tz);
    const startKey = ride.startDate || (ride.startUtc ? Geo.dateKey(Date.parse(ride.startUtc), tz) : todayKey);
    // Position along the route: the latest ping or recorded point on it.
    let pos = R ? placeOn(R, days.ridden) : null;
    if (pos == null && last && R) { const sn = snap(R, ...last.geometry.coordinates.slice(0, 2)); if (sn && sn.d < 3000) pos = sn.m; }
    Object.assign(S, { pings, days, R, last, tz, todayKey, startKey, pos, phone: S.phone || null });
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
    if (rec && (!ping || rec.t > ping.t)) { const sn = snap(R, rec.c[0], rec.c[1]); if (sn && sn.d <= 500) return sn.m; }
    return ping ? ping.f.properties.routeMeters : null;
  }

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
    const over = dayOver();
    const now = (over ? S.pos : where()) ?? 0;
    // Today starts where the riding before today ended.
    let m0 = placeOn(R, S.days.ridden.filter((p) => p.key < todayKey));
    if (m0 == null) m0 = keyDiff(todayKey, startKey) <= 0 ? 0 : now;
    m0 = Math.min(m0, now);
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
  const hm = (s) => `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, "0")} m`;

  // ---------- render ----------
  function empty(html) {
    $("ride-name").textContent = "Ride Studio";
    $("cards").innerHTML = `<div class="empty">${html}</div>`;
  }

  function setNet() {
    const el = $("net");
    el.hidden = false;
    if (net.offline) {
      const t = net.savedAt ? `saved data from ${clock(net.savedAt, Intl.DateTimeFormat().resolvedOptions().timeZone)}${Date.now() - net.savedAt > 20 * 3600e3 ? ` ${new Date(net.savedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}` : "saved data";
      el.className = "net off";
      el.textContent = `Offline · ${t}${S.phone ? ", position from your phone" : ""}`;
    } else {
      el.className = "net";
      el.textContent = "Online · updated just now";
    }
  }

  function render() {
    const { ride } = S;
    $("ride-name").textContent = ride.name;
    document.title = `${ride.name} · Ride Studio`;
    setNet();
    if (!S.R) {
      $("ride-pill").hidden = true;
      $("cards").innerHTML = `<div class="empty">This ride has no route yet. Add one in the <a href="routes.html">Workshop</a> and Send to Public Map.</div>`;
      return;
    }
    if (ride.status === "live") renderLive();
    else if (ride.status === "planned") renderPlanned();
    else renderFinished();
    drawMiniMaps().catch(() => {});
    footer();
  }

  const planLink = (m0, m1) => {
    const a = pointAt(S.R, m0), b = pointAt(S.R, m1);
    return `plan/?ride=${encodeURIComponent(S.ride.id)}&a=${a.lat.toFixed(5)},${a.lon.toFixed(5)}&b=${b.lat.toFixed(5)},${b.lon.toFixed(5)}`;
  };
  const mapLink = () => `./?ride=${encodeURIComponent(S.ride.id)}`;

  function pill(text, cls) {
    const p = $("ride-pill");
    p.textContent = text;
    p.className = `pill ${cls || ""}`;
    p.hidden = false;
  }

  // Current position: the phone's GPS (offline, when on the route) or the last ping.
  const where = () => (S.phone && S.phone.m != null ? S.phone.m : S.pos);

  function renderLive() {
    const { R, ride, todayKey, startKey } = S;
    const plan = ride.dayPlan;
    const dayNum = keyDiff(todayKey, startKey) + 1;
    const { now, m0, end, next, over } = liveDay();
    pill(over ? `Day ${dayNum} · Done for today` : `Live · Day ${dayNum}`);
    const today = dayStats(todayKey);
    const out = [];

    // ----- Today at a glance -----
    const past = hasPlan(plan) && today.meters > 500 && ((plan.dist?.[1] && today.meters > plan.dist[1]) || (plan.climb?.[1] && today.up > plan.climb[1]));
    const sunLoc = S.phone || (S.last ? { lon: S.last.geometry.coordinates[0], lat: S.last.geometry.coordinates[1] } : pointAt(R, now));
    const sun = sunTimes(todayKey, sunLoc.lat, sunLoc.lon);
    let t = `<a class="card" href="${end ? planLink(m0, end.m) : mapLink()}"><div class="card-h"><h2>Today at a glance</h2><span class="when">Day ${dayNum} · ${keyLabel(todayKey)}</span></div>`;
    if (past) {
      const over = plan.dist?.[1] && today.meters > plan.dist[1] ? `That's ${fmtD(today.meters - plan.dist[1], true)} beyond your ${numD(plan.dist[1])} ${U.distUnit()} day.` : `That's ${fmtE(today.up - plan.climb[1])} more climbing than your ${fmtE10(plan.climb[1])} day.`;
      t += `<div class="fanfare"><svg class="star" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 3l4.6 10.2 11.1 1.2-8.3 7.5 2.4 10.9L20 27.2l-9.8 5.6 2.4-10.9-8.3-7.5 11.1-1.2z" fill="#ffb347" stroke="#ff6a2b" stroke-width="1.5" stroke-linejoin="round"/></svg><b>Past your plan! ${fmtD(today.meters, true)} today</b><span>${over} Huge effort!</span></div>`;
    }
    t += `<div class="stats"><div><div class="k">Ridden</div><div class="v">${fmtD(today.meters, true)}</div></div><div><div class="k">Climbed</div><div class="v">${fmtE(today.up)}</div></div><div><div class="k">Moving</div><div class="v">${today.moving ? hm(today.moving) : "—"}</div></div></div>`;
    t += `<div class="wx wx-now"><div id="wx-today"><div class="wx-row"><span class="wx-ic">🌡️</span><div><b>Weather</b><small>${net.offline ? "Needs signal" : "Loading…"}</small></div></div></div>`
      + `<button type="button" class="wx-go${wxBusy ? " busy" : ""}" id="btn-wx" aria-label="Get the weather where I am now" title="Get the weather where I am now"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.5 3v5h-5"/></svg></button></div>`;
    if (sun) t += `<div class="sun"><span>Sunset <b>${clock(sun.set, S.tz)}</b></span></div>`;
    if (end) {
      const ext = Math.min(R.totalM, end.m + Math.max(200, (end.m - m0) * 0.15));
      t += miniBox(dayMap(R, m0, end.m), { fit: [m0, ext], parts: [[end.m, ext, "ahead"], [now, end.m, "plan"], [m0, now, "ridden"]], dots: [[now, "now"]] });
      t += dayProfile(R, m0, end.m, now, { fill: "#203a31", stroke: "#ffb347" });
    }
    const more = next != null && next < R.totalM - 200;
    if (over) {
      t += `<div class="note">Done for today, stopped at ${clock(over.t, S.tz)}.${more && next === now ? " Tomorrow starts from here." : ""}${end ? "" : " Set a daily plan in Base Camp to see where tomorrow ends, and a finish date."}</div>`;
    } else if (end) {
      const left = end.m - now;
      t += `<div class="note">${planText(plan)}${left > 300 ? ` About ${fmtD(left)} left in today's plan.` : ""}</div>`;
    } else t += `<div class="note">Set a daily plan in Base Camp to see where today and tomorrow end, and a finish date.</div>`;
    out.push(t + "</a>");

    // ----- Tomorrow at a glance -----
    if (more) {
      const tKey = keyAdd(todayKey, 1);
      const e2 = dayEnd(R, plan, next);
      out.push(dayCard("Tomorrow at a glance", `Day ${dayNum + 1} · ${keyLabel(tKey)}`, next, e2, tKey, "wx-tomorrow"));
    }

    // ----- Ride at a glance -----
    out.push(rideCard(now, dayNum, next));

    // ----- Needs you (signed in only) -----
    out.push(`<div id="needs"></div>`);
    $("cards").innerHTML = out.join("");
  }

  // Tomorrow / Day 1: map, numbers, profile, weather at both ends, sun.
  function dayCard(title, when, m0, end, key, wxId) {
    const { R, ride } = S;
    const cl = climbBetween(R, m0, end.m);
    const a = pointAt(R, m0), b = pointAt(R, end.m);
    const sr = sunTimes(key, a.lat, a.lon), ss = sunTimes(key, b.lat, b.lon);
    let c = `<a class="card" href="${planLink(m0, end.m)}"><div class="card-h"><h2>${title}</h2><span class="when">${when}</span></div>`;
    const ext = Math.min(R.totalM, end.m + Math.max(200, (end.m - m0) * 0.15));
    c += miniBox(dayMap(R, m0, end.m), { fit: [m0, ext], parts: [[end.m, ext, "ahead"], [m0, end.m, "plan"]], dots: [[m0, "start"], [end.m, "end"]] });
    c += `<div class="stats"><div><div class="k">Distance</div><div class="v">${fmtD(end.m - m0)}</div></div><div><div class="k">Climb</div><div class="v">↑ ${fmtE(cl.up)}</div></div><div><div class="k">Descent</div><div class="v">↓ ${fmtE(cl.down)}</div></div></div>`;
    c += dayProfile(R, m0, end.m, null, { fill: "#3a2a14", stroke: "#ffb347" });
    c += `<div class="wx" id="${wxId}"><div class="wx-row"><span class="wx-ic">🌡️</span><div><b>Forecast</b><small>${net.offline ? "Needs signal" : "Loading…"}</small></div></div></div>`;
    if (sr && ss) {
      const light = ss.set - sr.rise;
      c += `<div class="sun"><span>Sunrise <b>${clock(sr.rise, S.tz)}</b></span><span>Sunset <b>${clock(ss.set, S.tz)}</b></span><span class="muted">${Math.floor(light / 3600e3)} h ${Math.round((light % 3600e3) / 60000)} m of light</span></div>`;
    }
    const plan = ride.dayPlan;
    const why = end.by === "dist" ? `Ends at ${fmtD(end.m - m0)}, the top of your distance plan${plan.climb?.[1] ? `, which comes before ${fmtE10(plan.climb[1])} of climbing` : ""}.`
      : end.by === "climb" ? `Ends at ${fmtE10(plan.climb[1])} of climbing, the top of your climbing plan${plan.dist?.[1] ? `, which comes before ${fmtD(plan.dist[1])}` : ""}.`
      : "That's the finish!";
    return c + `<div class="note">${why}</div></a>`;
  }

  // next: where tomorrow starts (live, with a plan), else null.
  function rideCard(now, dayNum, next) {
    const { R, ride, todayKey, startKey } = S;
    const plan = ride.dayPlan;
    const live = ride.status === "live";
    const pct = R.totalM ? Math.min(1, now / R.totalM) : 0;
    const toGo = Math.max(0, R.totalM - now);
    const climbLeft = now > 0 ? climbBetween(R, now, R.totalM).up : R.totUp;
    // Totals ridden so far.
    const ridden = S.days.reduce((s, d) => s + (d.meters || 0), 0);
    const cl = Geo.climbStats(S.days.ridden.map((p) => ({ d: p.m, e: p.e })));
    let c = `<a class="card ride" href="${mapLink()}"><div class="pic">${miniBox(ridePicture(R, live ? now : null), { fit: [0, R.totalM], parts: live && now > 0 ? [[0, now, "ridden"]] : [], dots: live ? [[0, "start"], [R.totalM, "end"], [now, "now"]] : [[0, "start"], [R.totalM, "end"]], tall: true })}</div><div class="body">`;
    c += `<div class="card-h"><h2>Ride at a glance</h2><span class="when"></span></div>`;
    if (live) c += `<div class="tally"><b>${U.dist(ridden).toFixed(1)}</b><span> of ${fmtD(R.totalM)} ridden</span></div><div class="pair"><div><div class="k">Climbed</div><div class="v">↑ ${fmtE(cl.up)}</div></div><div><div class="k">Descended</div><div class="v">↓ ${fmtE(cl.down)}</div></div></div>`;
    else {
      const tot = { up: R.totUp, down: R.totDown };
      c += `<div class="tally"><b>${numD(R.totalM)}</b><span> ${U.distUnit()} planned${ride.startDate ? ` · ${keyLabel(ride.startDate)}` : ""}</span></div><div class="pair"><div><div class="k">Climb</div><div class="v">↑ ${fmtE(tot.up)}</div></div><div><div class="k">Descent</div><div class="v">↓ ${fmtE(tot.down)}</div></div></div>`;
      if (hasPlan(plan)) c += `<div class="note">${planText(plan)}</div>`;
    }
    // Days: done, rest days taken, today, and what's left by the plan.
    let whenTxt = "";
    if (hasPlan(plan)) {
      const restPerWeek = plan.rest || 0;
      const done = [];
      if (live) for (let k = startKey; k < todayKey; k = keyAdd(k, 1)) { const s = S.days.find((d) => d.key === k); done.push(s && s.meters > 2000 ? "ride" : "rest"); }
      const leftAfterToday = live ? (next != null ? daysFrom(R, plan, next) : 0) : 0;
      const ridingTotal = live ? done.filter((x) => x === "ride").length + 1 + leftAfterToday : daysFrom(R, plan, 0);
      const restPlanned = Math.round((ridingTotal * restPerWeek) / 7);
      const restTaken = done.filter((x) => x === "rest").length;
      const restLeft = Math.max(0, restPlanned - restTaken);
      const totalDays = live ? done.length + 1 + leftAfterToday + restLeft : ridingTotal + restLeft;
      const finishKey = live ? keyAdd(todayKey, leftAfterToday + restLeft) : keyAdd(ride.startDate || todayKey, totalDays - 1);
      whenTxt = `about ${totalDays} day${totalDays === 1 ? "" : "s"}`;
      const head = live ? `Day ${dayNum} of about ${totalDays}` : `About ${totalDays} day${totalDays === 1 ? "" : "s"}`;
      const sub = live
        ? [`${fmtD(toGo)} and ${fmtE(climbLeft)} of climbing to go`, leftAfterToday ? `About ${leftAfterToday} more riding day${leftAfterToday === 1 ? "" : "s"} after today${restLeft ? `, plus ${restLeft} rest day${restLeft === 1 ? "" : "s"}` : ""}` : restLeft ? `Plus ${restLeft} rest day${restLeft === 1 ? "" : "s"}` : "Today is the last day!", `Finish around ${keyLabel(finishKey)}`]
        : [`${ridingTotal} riding day${ridingTotal === 1 ? "" : "s"}${restLeft ? ` + ${restLeft} rest day${restLeft === 1 ? "" : "s"}` : ""}`, ride.startDate ? `Finish around ${keyLabel(finishKey)}` : ""];
      c += `<div class="ringrow">${ring(pct)}<div><b>${head}</b>${sub.filter(Boolean).map((x) => `<small>${x}</small>`).join("")}</div></div>`;
      const tiles = [];
      done.forEach((x, i) => tiles.push(x === "ride" ? { cls: "done", label: i + 1, title: `Day ${i + 1}: ridden` } : { cls: "rest past", label: "R", sub: "rest", title: `Day ${i + 1}: rest day` }));
      if (live) tiles.push({ cls: "today", label: dayNum, sub: "today", title: `Day ${dayNum}: today` });
      // The calendar grows a day at a time: days so far and today, no future tiles.
      const firstKey = live ? startKey : ride.startDate || null;
      if (firstKey) tiles.forEach((t, i) => (t.title = `${t.title}, ${keyLabel(keyAdd(firstKey, i))}`));
      if (live) c += strip(tiles, done.length, firstKey);
      if (live) c += `<div class="note">From your plan and ${restPerWeek} rest day${restPerWeek === 1 ? "" : "s"} a week. Take a rest day whenever you like; the finish date moves with it.</div>`;
      else {
        const dOnly = plan.dist?.[1] ? Math.ceil(R.totalM / plan.dist[1]) : 0, cOnly = plan.climb?.[1] && R.hasEle ? Math.ceil(R.totUp / plan.climb[1]) : 0;
        if (dOnly && cOnly) c += `<div class="note">${dOnly >= cOnly ? "Distance" : "Climbing"} sets the pace on this route: ${fmtD(R.totalM)} at up to ${fmtD(plan.dist[1])} a day takes ${dOnly} day${dOnly === 1 ? "" : "s"}, while ${fmtE(R.totUp)} at up to ${fmtE10(plan.climb[1])} a day would take ${cOnly}.</div>`;
      }
    } else {
      c += `<div class="ringrow">${ring(pct)}<div><b>${live ? `Day ${dayNum}` : "Not started"}</b><small>${fmtD(toGo)} and ${fmtE(climbLeft)} of climbing to go</small><small>Set a daily plan in Base Camp for a finish date</small></div></div>`;
    }
    if (live) {
      const lp = S.last ? Date.parse(S.last.properties.timestamp) : null;
      const posTxt = (m) => `near ${U.distUnit() === "mi" ? "mile" : "km"} ${numD(m)}${pointAt(R, m).e != null ? ` · ${fmtE(pointAt(R, m).e)}` : ""}`;
      let line = "";
      if (S.phone && S.phone.m != null) line = `Your phone: ${posTxt(S.phone.m)}${lp ? ` (last ping ${ago(lp)})` : ""}`;
      else if (lp) line = `Last ping ${ago(lp)}${S.pos != null ? ` · ${posTxt(S.pos)}` : " · off the planned route"}`;
      if (net.offline && !S.phone) line += ` · <button type="button" class="gps" id="btn-gps">Use my phone's GPS</button>`;
      if (S.phone && S.phone.m == null) line += " · your phone is more than 2 km from the route";
      c += `<div class="note">${line}</div>`;
    }
    c += "</div></a>";
    return c.replace('<span class="when"></span>', `<span class="when">${whenTxt}</span>`);
  }

  function renderPlanned() {
    const { R, ride } = S;
    const plan = ride.dayPlan;
    const startKey = ride.startDate || null;
    const daysTo = startKey ? keyDiff(startKey, Geo.dateKey(Date.now(), S.tz)) : null;
    pill(daysTo == null ? "Planned" : daysTo <= 0 ? "Starts today" : daysTo === 1 ? "Starts tomorrow" : `Starts in ${daysTo} days`, "planned");
    const out = [];
    if (hasPlan(plan)) out.push(dayCard("Day 1 at a glance", startKey ? keyLabel(startKey) : "", 0, dayEnd(R, plan, 0), startKey || Geo.dateKey(Date.now(), S.tz), "wx-day1"));
    out.push(rideCard(0, 1, null));
    out.push(`<div id="needs"></div>`);
    $("cards").innerHTML = out.join("");
  }

  function renderFinished() {
    const { R, ride } = S;
    const rideDays = S.days.filter((d) => d.meters > 500);
    // Days numbered by date from the start, so a rest day leaves its gap.
    const k0 = S.startKey && rideDays[0] && S.startKey <= rideDays[0].key ? S.startKey : rideDays[0]?.key;
    const stats = rideDays.map((d) => ({ d, n: keyDiff(d.key, k0) + 1, ...dayStats(d.key) }));
    const span = stats.length ? stats[stats.length - 1].n : 0;
    const maxM = Math.max(1, ...stats.map((s) => s.meters));
    pill(`Finished · ${span} day${span === 1 ? "" : "s"}`, "done");
    let list = `<section class="card days"><h2>Day by day</h2>`;
    stats.forEach((s) => (list += `<div class="dayrow"><i style="background:${s.color}"></i><b>Day ${s.n}</b><span class="bar" style="background:${s.color};width:${Math.max(4, (s.meters / maxM) * 100).toFixed(0)}%"></span><span class="d">${fmtD(s.meters, true)}</span><span class="c">↑ ${fmtE(s.up)}</span></div>`));
    list += "</section>";
    const ridden = stats.reduce((x, s) => x + s.meters, 0);
    const cl = Geo.climbStats(S.days.ridden.map((p) => ({ d: p.m, e: p.e })));
    const longest = stats.reduce((a, s) => (s.meters > (a?.meters || 0) ? s : a), null);
    const climby = stats.reduce((a, s) => (s.up > (a?.up || 0) ? s : a), null);
    const first = stats[0]?.d.key, last = stats[stats.length - 1]?.d.key;
    const dayCols = S.days.filter((d) => d.ranges?.length).map((d) => d.color);
    const dayParts = [];
    S.days.filter((d) => d.ranges?.length).forEach((d, i) => d.ranges.forEach((r) => dayParts.push([r.from, r.to, `day${i}`])));
    let c = `<a class="card ride" href="${mapLink()}"><div class="pic">${miniBox(ridePicture(R, null, S.days), { fit: [0, R.totalM], parts: dayParts, days: dayCols, dots: [[0, "start"], [R.totalM, "end"]], tall: true })}</div><div class="body">`;
    c += `<div class="card-h"><h2>The whole ride</h2><span class="when">${first ? `${keyLabel(first).replace(/^\w+, /, "")}–${keyLabel(last).replace(/^\w+, /, "")}` : ""}</span></div>`;
    c += `<div class="tally"><b>${numD(ridden)}</b><span> ${U.distUnit()} in ${stats.length} riding day${stats.length === 1 ? "" : "s"}${span > stats.length ? ` (${span - stats.length} rest)` : ""}</span></div>`;
    c += `<div class="pair"><div><div class="k">Climbed</div><div class="v">↑ ${fmtE(cl.up)}</div></div><div><div class="k">Descended</div><div class="v">↓ ${fmtE(cl.down)}</div></div></div>`;
    if (longest) c += `<div class="note">Longest day ${fmtD(longest.meters, true)} (Day ${longest.n})${climby ? ` · biggest climb ${fmtE(climby.up)} (Day ${climby.n})` : ""}</div>`;
    c += "</div></a>";
    $("cards").innerHTML = list + c + `<div id="needs"></div>`;
  }

  // ---------- weather into the cards ----------
  // The phone's position from the last tap on the card's refresh circle, kept
  // on this phone for the day so the card still works before the first ping.
  // Only used for the weather: it never moves the rider along the route.
  const HERE_MS = 24 * 3600e3;
  function tappedHere() {
    try {
      const h = JSON.parse(ls.get(`studio.here.${S.ride.id}`) || "null");
      return h && Date.now() - h.t < HERE_MS ? h : null;
    } catch (e) { return null; }
  }
  // Where today's weather is for: the phone (offline GPS), else the newer of
  // the last tap and the last ping. {lon, lat, words}, or null for neither.
  function weatherPlace() {
    if (S.phone) return { lon: S.phone.lon, lat: S.phone.lat, words: "where you are" };
    const h = tappedHere(), last = S.last;
    if (h && (!last || h.t > Date.parse(last.properties.timestamp))) {
      const recent = Date.now() - h.t < 30 * 60000;
      return { lon: h.lon, lat: h.lat, words: recent ? "where you are" : `where you were at ${clock(h.t, Intl.DateTimeFormat().resolvedOptions().timeZone)}` };
    }
    return last ? { lon: last.geometry.coordinates[0], lat: last.geometry.coordinates[1], words: "where you last pinged" } : null;
  }

  let wxTurn = 0; // only the newest load may write to the cards
  // force: try the network even when the page is showing saved data.
  // gpsError: why the refresh circle couldn't get the phone's position.
  async function loadWeather({ force = false, gpsError = "" } = {}) {
    const turn = ++wxTurn;
    const { R, ride, todayKey } = S;
    const plan = ride.dayPlan;
    const asOf = () => (wxSavedAt.t ? `Forecast as of ${clock(wxSavedAt.t, Intl.DateTimeFormat().resolvedOptions().timeZone)} (needs signal to update)` : null);
    const put = (id, html) => { const el = $(id); if (el && turn === wxTurn) el.innerHTML = html; };
    const noWx = (id) => put(id, `<div class="wx-row"><span class="wx-ic">🌡️</span><div><b>No forecast saved</b><small>Needs signal; open Ride Studio with signal to keep one</small></div></div>`);
    if (ride.status === "live") {
      const here = weatherPlace();
      const say = (icon, title, small) => put("wx-today", `<div class="wx-row"><span class="wx-ic">${icon}</span><div><b>${title}</b><small>${small}</small></div></div>`);
      if (here) {
        const w = (await weather([here], { current: "temperature_2m,weather_code,wind_speed_10m,wind_direction_10m", daily: "temperature_2m_max,temperature_2m_min", forecast_days: "1" }, "wx-today", force))?.[0];
        if (w?.current) {
          const [label, icon] = wmo(w.current.weather_code);
          say(icon, `${tC(w.current.temperature_2m)} · ${label.toLowerCase()}`, (asOf() || `Wind ${wind(w.current.wind_speed_10m)} from the ${from(w.current.wind_direction_10m)}, ${here.words}`) + (gpsError ? `. ${gpsError}` : ""));
        } else say("🌡️", "No forecast saved", "Needs signal; tap the circle when you have some");
      } else say("🌡️", "No weather yet", gpsError || "Tap the circle for the weather where you are");
    }
    // Tomorrow (live) or Day 1 (planned): both ends of the day.
    const id = ride.status === "live" ? "wx-tomorrow" : "wx-day1";
    if (!$(id) || !hasPlan(plan)) return;
    let m0, key;
    if (ride.status === "live") {
      m0 = liveDay().next;
      key = keyAdd(todayKey, 1);
    } else {
      m0 = 0;
      key = ride.startDate || Geo.dateKey(Date.now(), S.tz);
      if (keyDiff(key, Geo.dateKey(Date.now(), S.tz)) > 7) return put(id, `<div class="wx-row"><span class="wx-ic">📅</span><div><b>Forecast</b><small>Fills in about a week before the start</small></div></div>`);
    }
    const m1 = dayEnd(R, plan, m0).m;
    const a = pointAt(R, m0), b = pointAt(R, m1);
    const ws = await weather([a, b], { hourly: "temperature_2m,wind_speed_10m,wind_direction_10m", daily: "temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max", forecast_days: "16" }, id, force);
    if (!ws || ws.length < 2) return noWx(id);
    const di = (w) => (w.daily?.time || []).indexOf(key);
    const [wa, wb] = ws, ia = di(wa), ib = di(wb);
    if (ia < 0 || ib < 0) return put(id, `<div class="wx-row"><span class="wx-ic">📅</span><div><b>Forecast</b><small>${asOf() || "Not out yet for that day"}</small></div></div>`);
    const lo = Math.min(wa.daily.temperature_2m_min[ia], wb.daily.temperature_2m_min[ib]), hi = Math.max(wa.daily.temperature_2m_max[ia], wb.daily.temperature_2m_max[ib]);
    const code = Math.max(wa.daily.weather_code[ia], wb.daily.weather_code[ib]);
    const rain = Math.max(wa.daily.precipitation_probability_max?.[ia] ?? 0, wb.daily.precipitation_probability_max?.[ib] ?? 0);
    const [label, icon] = wmo(code);
    const at = (w, hh) => { const i = hourIdx(w, key, hh); return i < 0 ? null : { t: w.hourly.temperature_2m[i], ws: w.hourly.wind_speed_10m[i], wd: w.hourly.wind_direction_10m[i] }; };
    const am = at(wa, 8), pm = at(wb, 15);
    const wtxt = (h) => (h.ws < 5 ? "calm" : `${from(h.wd)} ${wind(h.ws)}`);
    const where2 = (m) => `${U.distUnit() === "mi" ? "mile" : "km"} ${numD(m)}`;
    put(id, `<div class="wx-row"><span class="wx-ic">${icon}</span><div><b>${tDeg(lo)}–${tC(hi)} · ${label.toLowerCase()}</b><small>${rain}% chance of rain${asOf() ? ` · ${asOf()}` : ""}</small></div></div>`
      + (am && pm ? `<div class="wx-ends"><div><span>Morning, ${where2(m0)}</span><b>${tC(am.t)}, ${wtxt(am)}</b></div><div><span>Afternoon, ${where2(m1)}</span><b>${tC(pm.t)}, ${wtxt(pm)}</b></div></div>` : ""));
  }

  // ---------- Needs you (signed in to Base Camp on this phone) ----------
  async function needsYou() {
    const box = $("needs");
    const pw = ls.get("admin.pw");
    if (!box || !pw || net.offline) return;
    const auth = { Authorization: `Bearer ${pw}` };
    const get = (u, h) => fetch(u, { headers: h, cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const repo = /\.github\.io$/i.test(location.hostname) ? `${location.hostname.split(".")[0]}/${location.pathname.split("/").filter(Boolean)[0] || ""}` : "";
    const [at, mine, latest, maps] = await Promise.all([
      get(`${API}/admin/autotrack`, auth), get("version.json"), get(KIT_RELEASE), get(`${API}/admin/build-maps?repo=${encodeURIComponent(repo)}`, auth),
    ]);
    const items = [];
    if (at) Object.values(at).forEach((s) => {
      const n = (s.pending || []).length;
      if (n) items.push([`${n} recorded ${n === 1 ? "ride" : "rides"} from ${s.label} waiting to be added`, "Open Base Camp ›", "admin.html"]);
      if (s.error && s.connected !== false) items.push([`${s.label}: ${s.error}`, "How to fix ›", "guide/recorded-tracks.html"]);
    });
    const newer = (x, y) => { const a = String(x).split(".").map(Number), b = String(y).split(".").map(Number); for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); return false; };
    if (mine && latest && newer(latest.version, mine.version)) items.push([`Update available: version ${latest.version}`, "Open Base Camp ›", "admin.html"]);
    if (maps?.tokenExpires) {
      const left = Math.ceil((Date.parse(maps.tokenExpires) - Date.now()) / 86400000);
      if (left <= 30) items.push([left > 0 ? `GitHub token expires in ${left} day${left === 1 ? "" : "s"}` : "GitHub token has expired", "Open Base Camp ›", "admin.html"]);
    }
    box.outerHTML = items.length
      ? `<section class="card needs" id="needs"><h2>Needs you</h2>${items.map(([t, act, href]) => `<a href="${href}"><span>${esc(t)}</span><b>${act}</b></a>`).join("")}</section>`
      : `<div class="allgood" id="needs"><b>Needs you</b><span>Nothing right now · updates, recorded rides and keys checked just now</span></div>`;
  }

  // ---------- version, at the very bottom ----------
  let versionText = null;
  async function footer() {
    let f = $("studio-ver");
    if (!f) { f = document.createElement("p"); f.id = "studio-ver"; f.className = "ver"; $("home").appendChild(f); }
    if (versionText == null) {
      versionText = "";
      try { const v = await (await fetch("version.json", { cache: "no-cache" })).json(); versionText = v.version ? `Ride Studio ${v.version}` : ""; } catch (e) { /* offline the first time, or no version file */ }
      if (versionText) ls.set("studio.ver", versionText); else versionText = ls.get("studio.ver");
    }
    f.textContent = versionText || "Ride Studio";
  }

  // ---------- the phone's own GPS (offline) ----------
  async function phoneGps(ask) {
    if (!navigator.geolocation || !S.R) return;
    if (!ask) {
      try { const p = await navigator.permissions?.query({ name: "geolocation" }); if (!p || p.state !== "granted") return; } catch (e) { return; }
    }
    navigator.geolocation.getCurrentPosition((p) => {
      const lon = p.coords.longitude, lat = p.coords.latitude, sn = snap(S.R, lon, lat);
      S.phone = { lon, lat, m: sn && sn.d <= 2000 ? sn.m : null };
      render(); loadWeather(); needsYou();
    }, () => {}, { enableHighAccuracy: true, timeout: 15000, maximumAge: 300000 });
  }
  document.addEventListener("click", (e) => { if (e.target.closest("#btn-gps")) { e.preventDefault(); e.stopPropagation(); phoneGps(true); } }, true);

  // ---------- the weather card's refresh circle ----------
  let wxBusy = false;
  async function refreshWeather() {
    if (wxBusy || !S.R) return;
    const busy = (on) => { wxBusy = on; $("btn-wx")?.classList.toggle("busy", on); };
    busy(true);
    let gpsError = "";
    try {
      // A rough position is plenty for weather, and comes quickly indoors too.
      const p = await new Promise((ok, no) => {
        if (!navigator.geolocation) return no(new Error("no location"));
        navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
      });
      ls.set(`studio.here.${S.ride.id}`, JSON.stringify({ lon: p.coords.longitude, lat: p.coords.latitude, t: Date.now() }));
    } catch (e) {
      gpsError = e.code === 1 ? "To use where you are, allow location for this site in your phone's settings" : "Couldn't find where you are; try again in a moment";
    }
    try { await loadWeather({ force: true, gpsError }); } finally { busy(false); }
  }
  // Capture phase: the circle sits inside a card that's a link.
  document.addEventListener("click", (e) => { if (e.target.closest("#btn-wx")) { e.preventDefault(); e.stopPropagation(); refreshWeather(); } }, true);

  // ---------- go ----------
  async function start() {
    try { await load(); } catch (e) { console.error(e); empty(`Something went wrong loading your ride (${esc(e.message)}).`); }
    // Shown from saved data: keep trying, and swap in fresh data when it comes.
    if (net.offline) retry();
  }
  let retrying = false;
  async function retry() {
    if (retrying) return;
    retrying = true;
    for (let i = 0; i < 40 && net.offline; i++) {
      await new Promise((ok) => setTimeout(ok, i < 3 ? 8000 : 30000));
      if (!navigator.onLine) continue;
      try {
        const r = await fetch(`${API}/rides`, { cache: "no-store" }); // every Worker has /rides
        if (r.ok) { net.offline = false; net.savedAt = 0; S.phone = null; await load(); }
      } catch (e) { /* still no signal */ }
    }
    retrying = false;
  }
  window.addEventListener("online", () => net.offline && retry());
  document.addEventListener("tracker:units-changed", () => S.R && (render(), loadWeather(), needsYou()));
  // A live ride: quietly refresh every 5 minutes while the page is open.
  setInterval(() => { if (document.visibilityState === "visible" && S.ride?.status === "live" && !net.offline) load().catch(() => {}); }, 5 * 60 * 1000);
  // Coming back to the page (or the app) refreshes it too, if it's been a while.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && S.ride?.status === "live" && !net.offline && Date.now() - loadedAt > 60000) load().catch(() => {});
  });
  window.__studio = S; // for debugging
  window.__studioMaps = MAPS;
  start();
})();
