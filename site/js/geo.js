/**
 * geo.js — shared by the public site and Base Camp.
 *
 *   Geo.parseRoute(text, fileName)  GPX / KML / GeoJSON → GeoJSON lines (simplified),
 *                                   keeping elevation as a 3rd coordinate when the file has it
 *   Geo.hasElevation(geo)           true if a parsed route carries elevation
 *   Geo.parseTrack(text, fileName)  GPX / Garmin KML / GeoJSON → timestamped points
 *   Geo.tzAt(lon, lat)              IANA timezone at a position (needs tz-lookup)
 *   Geo.dateKey(utcMs, tz)          "YYYY-MM-DD" in that timezone
 *   Geo.clock(utcMs, tz)            "6:42 PM" in that timezone
 *   Geo.tzLabel(utcMs, tz)          "MDT", "PDT", "NZDT", "KST", … (else "GMT+9")
 *   Geo.clockBoth(utcMs, tz)        "5:54 AM NZDT (12:45 PM your time)"
 *   Geo.startFinishIcons(scale, {bold}) marker icons: green start dot, checkered finish flag
 *   Geo.zonedToUtc(fields, tz)      wall-clock time in tz → UTC ms
 *
 * Timezones come from position, so day grouping and photo times follow the
 * rider across timezone lines and daylight-saving changes automatically.
 */
(function () {
  const SIMPLIFY_METRES = 5;

  // ---------- parsing ----------

  function parseXml(text) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("File is not valid XML");
    return doc;
  }

  const byTag = (el, tag) => Array.from(el.getElementsByTagNameNS("*", tag));
  const text1 = (el, tag) => byTag(el, tag)[0]?.textContent.trim() || "";

  function kind(text, fileName) {
    const t = text.trimStart();
    if (t.startsWith("{")) return "geojson";
    if (/<gpx[\s>]/i.test(t.slice(0, 2000)) || /\.gpx$/i.test(fileName || "")) return "gpx";
    if (/<kml[\s>]/i.test(t.slice(0, 2000)) || /\.kml$/i.test(fileName || "")) return "kml";
    throw new Error("Unrecognised file: use GPX, KML or GeoJSON");
  }

  function kmlCoords(s) {
    return s
      .trim()
      .split(/\s+/)
      .map((c) => c.split(",").slice(0, 3).map(Number))
      .filter((c) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]));
  }

  function parseRoute(text, fileName) {
    const k = kind(text, fileName);
    const lines = [];
    const points = [];

    if (k === "geojson") {
      const g = JSON.parse(text);
      (g.features || (g.type === "Feature" ? [g] : [])).forEach((f) => {
        const { type, coordinates } = f.geometry || {};
        if (type === "LineString") lines.push(coordinates.map((c) => c.slice(0, 2)));
        if (type === "MultiLineString") coordinates.forEach((l) => lines.push(l.map((c) => c.slice(0, 2))));
        if (type === "Point") points.push({ name: f.properties?.name || null, c: coordinates.slice(0, 2) });
      });
    } else if (k === "gpx") {
      const doc = parseXml(text);
      byTag(doc, "trkseg").forEach((seg) => lines.push(byTag(seg, "trkpt").map(gpxLonLatEle)));
      byTag(doc, "rte").forEach((rte) => lines.push(byTag(rte, "rtept").map(gpxLonLatEle)));
      byTag(doc, "wpt").forEach((w) => points.push({ name: text1(w, "name") || null, c: gpxLonLat(w) }));
    } else {
      const doc = parseXml(text);
      byTag(doc, "LineString").forEach((ls) => lines.push(kmlCoords(text1(ls, "coordinates"))));
      byTag(doc, "Track").forEach((tr) =>
        lines.push(byTag(tr, "coord").map((c) => c.textContent.trim().split(/\s+/).slice(0, 3).map(Number))),
      );
      byTag(doc, "Placemark").forEach((pm) => {
        const pt = byTag(pm, "Point")[0];
        if (pt && !byTag(pm, "when").length) {
          const c = kmlCoords(text1(pt, "coordinates"))[0];
          if (c) points.push({ name: text1(pm, "name") || null, c });
        }
      });
    }

    const good = lines
      .map((l) => dropFakeElevation(l.filter(validLonLat)))
      .map((l) => simplify(l, SIMPLIFY_METRES))
      .filter((l) => l.length > 1);
    if (!good.length) throw new Error("No route lines found in this file");
    const features = good.map((l) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: round(l) } }));
    points
      .filter((p) => validLonLat(p.c))
      .forEach((p) => features.push({ type: "Feature", properties: { name: p.name }, geometry: { type: "Point", coordinates: round(p.c) } }));
    return { type: "FeatureCollection", features };
  }

  function parseTrack(text, fileName) {
    const k = kind(text, fileName);
    const out = [];
    if (k === "geojson") {
      (JSON.parse(text).features || []).forEach((f) => {
        if (f.geometry?.type === "Point" && f.properties?.timestamp) out.push(f);
      });
    } else if (k === "gpx") {
      byTag(parseXml(text), "trkpt").forEach((p) => {
        const t = text1(p, "time");
        const c = gpxLonLatEle(p);
        if (t && validLonLat(c)) out.push(point(c, { timestamp: isoZ(t), source: "gpx" }));
      });
    } else {
      // Garmin MapShare export: Placemark with <when>, <Point> and ExtendedData.
      byTag(parseXml(text), "Placemark").forEach((pm) => {
        const t = text1(pm, "when");
        const pt = byTag(pm, "Point")[0];
        if (!t || !pt) return;
        const c = kmlCoords(text1(pt, "coordinates"))[0];
        if (!c || !validLonLat(c)) return;
        const props = { timestamp: isoZ(t) };
        byTag(pm, "Data").forEach((d) => {
          const v = text1(d, "value");
          const n = d.getAttribute("name");
          if (n === "Id" && v) props.id = v;
          if (n === "Event" && v) props.event = v;
          if (n === "Text" && v) props.text = v;
        });
        out.push(point(c, props));
      });
    }
    if (!out.length) throw new Error("No timestamped points found in this file");
    out.sort((a, b) => a.properties.timestamp.localeCompare(b.properties.timestamp));
    return { type: "FeatureCollection", features: out };
  }

  function gpxLonLat(el) {
    return [Number(el.getAttribute("lon")), Number(el.getAttribute("lat"))];
  }
  function gpxLonLatEle(el) {
    const c = gpxLonLat(el);
    const ele = parseFloat(text1(el, "ele"));
    return Number.isFinite(ele) ? [...c, ele] : c;
  }
  // Coordinates are [lon, lat] or [lon, lat, elevation in metres]. Google My
  // Maps writes 0 for every altitude; treat an all-zero line as "no elevation".
  function dropFakeElevation(line) {
    const withEle = line.filter((c) => Number.isFinite(c[2]));
    if (withEle.length < line.length * 0.9 || withEle.every((c) => c[2] === 0)) return line.map((c) => [c[0], c[1]]);
    return line;
  }
  function hasElevation(geo) {
    const line = (geo.features || []).find((f) => f.geometry.type === "LineString");
    return !!line && Number.isFinite(line.geometry.coordinates[0][2]);
  }
  function validLonLat(c) {
    return c && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90;
  }
  function point(c, props) {
    return { type: "Feature", properties: props, geometry: { type: "Point", coordinates: round(c) } };
  }
  function isoZ(t) {
    const d = new Date(t);
    return Number.isNaN(d.getTime()) ? t : d.toISOString().replace(".000Z", "Z");
  }
  function round(c) {
    if (typeof c[0] !== "number") return c.map(round);
    const out = [Math.round(c[0] * 1e5) / 1e5, Math.round(c[1] * 1e5) / 1e5];
    if (Number.isFinite(c[2])) out.push(Math.round(c[2] * 10) / 10);
    return out;
  }

  // Douglas–Peucker on a local flat projection (metres). Iterative, so
  // 100k-point GPX files don't blow the stack.
  function simplify(pts, tol) {
    if (pts.length < 3) return pts;
    const lat0 = (pts[0][1] * Math.PI) / 180;
    const kx = 111320 * Math.cos(lat0), ky = 110540;
    const xy = pts.map((p) => [p[0] * kx, p[1] * ky]);
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      let maxD = 0, idx = -1;
      const [ax, ay] = xy[a], [bx, by] = xy[b];
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = xy[i];
        let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const ex = ax + t * dx - px, ey = ay + t * dy - py;
        const d = ex * ex + ey * ey;
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (idx > 0 && maxD > tol * tol) {
        keep[idx] = 1;
        stack.push([a, idx], [idx, b]);
      }
    }
    return pts.filter((_, i) => keep[i]);
  }

  // ---------- time zones ----------

  const tzCache = new Map();
  function tzAt(lon, lat) {
    const key = `${lon.toFixed(2)},${lat.toFixed(2)}`;
    if (!tzCache.has(key)) {
      let tz = null;
      try { tz = typeof tzlookup === "function" ? tzlookup(lat, lon) : null; } catch (e) { tz = null; }
      tzCache.set(key, tz || Intl.DateTimeFormat().resolvedOptions().timeZone);
    }
    return tzCache.get(key);
  }

  const fmtCache = new Map();
  function fmt(tz, opts) {
    const key = tz + JSON.stringify(opts);
    const { locale = "en-CA", ...rest } = opts;
    if (!fmtCache.has(key)) fmtCache.set(key, new Intl.DateTimeFormat(locale, { timeZone: tz, ...rest }));
    return fmtCache.get(key);
  }
  function parts(utcMs, tz) {
    const o = {};
    fmt(tz, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(utcMs)
      .forEach((p) => (o[p.type] = p.value));
    return o;
  }
  // Asked for every recorded point, and slow to work out: remembered per quarter
  // of an hour (every zone's midnight falls on one).
  const dayCache = new Map();
  function dateKey(utcMs, tz) {
    const key = `${tz}|${Math.floor(utcMs / 900000)}`;
    let day = dayCache.get(key);
    if (!day) {
      const p = parts(utcMs, tz);
      dayCache.set(key, (day = `${p.year}-${p.month}-${p.day}`));
    }
    return day;
  }
  // "6:42 PM" (12-hour, for display)
  function clock(utcMs, tz) {
    return fmt(tz, { hour: "numeric", minute: "2-digit", hour12: true, locale: "en-US" })
      .format(utcMs)
      .replace(/\u202f/g, " ");
  }
  // Short zone name where the rider is: "PDT", "NZDT", "AEST", "KST"…
  // Browsers only give letters for a zone in a locale that uses it, so try
  // a few English locales, then a short list, then "GMT+9".
  const TZ_LOCALES = ["en-US", "en-NZ", "en-AU", "en-GB", "en-IE", "en-CA", "en-IN", "en-ZA", "en-SG"];
  const TZ_NAMES = {
    "Asia/Seoul": "KST", "Asia/Tokyo": "JST", "Asia/Shanghai": "CST", "Asia/Hong_Kong": "HKT", "Asia/Taipei": "CST",
    "Asia/Manila": "PHT", "Asia/Bangkok": "ICT", "Asia/Ho_Chi_Minh": "ICT", "Asia/Jakarta": "WIB", "Asia/Kathmandu": "NPT",
    "Europe/Berlin": "CET", "Europe/Paris": "CET", "Europe/Madrid": "CET", "Europe/Rome": "CET", "Europe/Amsterdam": "CET",
    "Europe/Zurich": "CET", "Europe/Vienna": "CET", "Europe/Prague": "CET", "Europe/Oslo": "CET", "Europe/Stockholm": "CET",
    "Europe/Copenhagen": "CET", "Europe/Brussels": "CET", "Europe/Athens": "EET", "Europe/Helsinki": "EET", "Europe/Istanbul": "TRT",
    "America/Mexico_City": "CST", "America/Bogota": "COT", "America/Lima": "PET", "America/Santiago": "CLT",
    "America/Argentina/Buenos_Aires": "ART", "America/Sao_Paulo": "BRT", "Atlantic/Reykjavik": "GMT",
  };
  const SUMMER = { CET: "CEST", EET: "EEST", CLT: "CLST" };
  const labelCache = new Map();
  function tzLabel(utcMs, tz) {
    const key = `${tz}|${Math.floor(utcMs / 3.6e6)}`;
    if (labelCache.has(key)) return labelCache.get(key);
    let out = null, gmt = tz;
    for (const loc of TZ_LOCALES) {
      try {
        const v = new Intl.DateTimeFormat(loc, { timeZone: tz, timeZoneName: "short" }).formatToParts(utcMs).find((p) => p.type === "timeZoneName").value;
        if (/^(GMT|UTC)[+−-]/.test(v)) { gmt = v.replace("UTC", "GMT"); continue; }
        out = v;
        break;
      } catch (e) { /* unknown zone */ }
    }
    if (!out && TZ_NAMES[tz]) {
      const base = TZ_NAMES[tz];
      // summer time where the zone has it: offset now above its January offset
      const jan = offsetMs(Date.UTC(new Date(utcMs).getUTCFullYear(), 0, 15), tz);
      out = SUMMER[base] && offsetMs(utcMs, tz) > jan ? SUMMER[base] : base;
    }
    out = out || gmt;
    labelCache.set(key, out);
    return out;
  }

  // "5:54 AM NZDT (12:45 PM your time)": the rider's clock where they are,
  // and the viewer's own, when the two differ (with the day if that differs).
  function clockBoth(utcMs, tz) {
    const here = `${clock(utcMs, tz)} ${tzLabel(utcMs, tz)}`;
    let mine;
    try { mine = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return here; }
    if (!mine || offsetMs(utcMs, mine) === offsetMs(utcMs, tz)) return here;
    const sameDay = dateKey(utcMs, mine) === dateKey(utcMs, tz);
    const day = sameDay ? "" : `${fmt(mine, { weekday: "short", locale: "en-US" }).format(utcMs)} `;
    return `${here} (${day}${clock(utcMs, mine)} your time)`;
  }
  function offsetMs(utcMs, tz) {
    const p = parts(utcMs, tz);
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(utcMs / 1000) * 1000;
  }
  // fields: [year, month(1-12), day, hour, minute, second]
  function zonedToUtc(fields, tz) {
    const [y, mo, d, h = 0, mi = 0, s = 0] = fields;
    const guess = Date.UTC(y, mo - 1, d, h, mi, s);
    let utc = guess - offsetMs(guess, tz);
    utc = guess - offsetMs(utc, tz); // second pass settles DST edges
    return utc;
  }


  // ---------- route styling (shared by the public map and admin preview) ----------

  // Main routes: deep blue. Alternates: solid brown, a little thinner.
  const ROUTE_COLORS = { main: "#1e4fb4", alt: "#8b4513" };

  // Google Maps Polyline options for a route; opacity < 1 fades it (hidden routes).
  function routeLineOptions(role, opacity = 1) {
    if (role === "main") {
      return { strokeColor: ROUTE_COLORS.main, strokeOpacity: 0.9 * opacity, strokeWeight: 4, zIndex: 2 };
    }
    // Solid, in its own colour (dash symbols didn't draw reliably).
    return { strokeColor: ROUTE_COLORS.alt, strokeOpacity: 0.85 * opacity, strokeWeight: 3.5, zIndex: 1 };
  }

  // Start and finish markers for a route line: a green dot where it starts,
  // a checkered flag where it ends (Google Maps marker options).
  const FLAG_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="26" viewBox="0 0 22 26"><rect x="2" y="2" width="2.2" height="22" rx="1" fill="#1c1c1c" stroke="#fff" stroke-width="0.8"/><rect x="4.2" y="2.5" width="15" height="10" fill="#fff" stroke="#1c1c1c" stroke-width="1"/><rect x="4.20" y="2.500" width="3.75" height="3.333" fill="#1c1c1c"/><rect x="11.70" y="2.500" width="3.75" height="3.333" fill="#1c1c1c"/><rect x="7.95" y="5.833" width="3.75" height="3.333" fill="#1c1c1c"/><rect x="15.45" y="5.833" width="3.75" height="3.333" fill="#1c1c1c"/><rect x="4.20" y="9.166" width="3.75" height="3.333" fill="#1c1c1c"/><rect x="11.70" y="9.166" width="3.75" height="3.333" fill="#1c1c1c"/></svg>';
  const FLAG_URL = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(FLAG_SVG)}`;
  // Bold versions for small maps (admin preview): a bigger green dot with a
  // thick white ring and dark rim, and a bigger flag on a white backing.
  const START_BOLD_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><circle cx="14" cy="15" r="12" fill="#000" opacity=".3"/><circle cx="14" cy="14" r="12.5" fill="#1c1c1c"/><circle cx="14" cy="14" r="11" fill="#fff"/><circle cx="14" cy="14" r="7.5" fill="#16a843"/></svg>';
  const FLAG_BOLD_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="34" height="40" viewBox="0 0 34 40"><path d="M3 2.5h27v18H7v17.5H3z" fill="#fff" stroke="#1c1c1c" stroke-width="1.6" stroke-linejoin="round"/><rect x="4.4" y="3.5" width="2.2" height="33.5" fill="#1c1c1c"/>'
    + [0, 1, 2, 3].map((r) => [0, 1, 2, 3, 4].map((c) => ((r + c) % 2 ? "" : `<rect x="${(7.6 + c * 4.3).toFixed(1)}" y="${(3.9 + r * 4.05).toFixed(2)}" width="4.3" height="4.05" fill="#1c1c1c"/>`)).join("")).join("")
    + "</svg>";
  const svgUrl = (svg) => `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
  const START_BOLD_URL = svgUrl(START_BOLD_SVG), FLAG_BOLD_URL = svgUrl(FLAG_BOLD_SVG);
  function startFinishIcons(scale = 1, opts = {}) {
    if (opts.bold) {
      const d = 28 * scale;
      return {
        start: { url: START_BOLD_URL, scaledSize: new google.maps.Size(d, d), anchor: new google.maps.Point(d / 2, d / 2) },
        finish: { url: FLAG_BOLD_URL, scaledSize: new google.maps.Size(34 * scale, 40 * scale), anchor: new google.maps.Point(5.5 * scale, 38 * scale) },
      };
    }
    return {
      start: { path: google.maps.SymbolPath.CIRCLE, scale: 7 * scale, fillColor: "#22b24c", fillOpacity: 1, strokeColor: "#ffffff", strokeWeight: 2 },
      finish: { url: FLAG_URL, scaledSize: new google.maps.Size(22 * scale, 26 * scale), anchor: new google.maps.Point(3 * scale, 24 * scale) },
    };
  }

  // Elevation along a line is often noisy (DEM spikes where a route hugs a
  // cliff or the sea, GPS jitter, dense points). smoothGrid resamples it every
  // 20 m, takes a 5-sample median (kills single spikes) and a ~140 m moving
  // average (kills jitter). pts: [{d: metres along the line, e: metres}].
  function cleanPts(pts) {
    let run = -Infinity;   // distances must not go backwards (pings can)
    return (pts || []).filter((q) => Number.isFinite(q.e) && Number.isFinite(q.d)).map((q) => ({ d: (run = Math.max(run, q.d)), e: q.e }));
  }
  function smoothGrid(p) {
    const d0 = p[0].d, span = p[p.length - 1].d - d0;
    const STEP = Math.max(20, span / 20000);
    if (span < STEP * 6) return null;                      // too short to smooth
    const n = Math.floor(span / STEP) + 1, grid = new Array(n);
    for (let k = 0, j = 0; k < n; k++) {
      const d = d0 + k * STEP;
      while (j < p.length - 2 && p[j + 1].d < d) j++;
      const a = p[j], b = p[j + 1], t = b.d > a.d ? Math.min(1, Math.max(0, (d - a.d) / (b.d - a.d))) : 0;
      grid[k] = a.e + (b.e - a.e) * t;
    }
    grid.push(p[p.length - 1].e);
    const w = [];
    const med = grid.map((_, k) => { // the middle one of up to five, sorted by hand (much quicker)
      const lo = Math.max(0, k - 2), len = Math.min(grid.length, k + 3) - lo;
      for (let i = 0; i < len; i++) {
        const v = grid[lo + i];
        let j = i;
        while (j > 0 && w[j - 1] > v) { w[j] = w[j - 1]; j--; }
        w[j] = v;
      }
      return w[len >> 1];
    });
    const R = Math.round(70 / STEP) || 1;
    let sum = 0; const pre = [0];
    med.forEach((v) => pre.push((sum += v)));
    const es = med.map((_, k) => {
      const lo = Math.max(0, k - R), hi = Math.min(med.length - 1, k + R);
      return (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
    });
    return { d0, STEP, es, dEnd: p[p.length - 1].d };
  }

  // Climb and descent: smoothed, then only rises/falls of 4 m or more count.
  // Real climbs keep their size; sawtooth noise stops adding up.
  function climbStats(pts) {
    const p = cleanPts(pts);
    if (p.length < 2) return { up: 0, down: 0 };
    const g = smoothGrid(p), es = g ? g.es : p.map((q) => q.e), BAND = 4;
    let up = 0, down = 0, ref = es[0];
    for (let k = 1; k < es.length; k++) {
      const d = es[k] - ref;
      if (d >= BAND) { up += d; ref = es[k]; }
      else if (d <= -BAND) { down -= d; ref = es[k]; }
    }
    return { up, down };
  }

  // Smoothed elevation at each input point (for drawing profiles); null where
  // the input had none. Input order and length are kept.
  function smoothElevations(pts) {
    const p = cleanPts(pts);
    const g = p.length >= 2 ? smoothGrid(p) : null;
    if (!g) return (pts || []).map((q) => (Number.isFinite(q.e) ? q.e : null));
    const last = g.es.length - 1;
    return pts.map((q) => {
      if (!Number.isFinite(q.e) || !Number.isFinite(q.d)) return null;
      const x = (q.d - g.d0) / g.STEP;
      if (x <= 0) return g.es[0];
      if (x >= last - 1) return g.es[last - 1] + (g.es[last] - g.es[last - 1]) * Math.min(1, Math.max(0, (q.d - (g.d0 + (last - 1) * g.STEP)) / Math.max(1e-6, g.dEnd - (g.d0 + (last - 1) * g.STEP))));
      const k = Math.floor(x), t = x - k;
      return g.es[k] + (g.es[k + 1] - g.es[k]) * t;
    });
  }

  // Same, for [lon, lat, ele] coordinates (distance worked out here).
  function climbOfCoords(coords) {
    let d = 0; const pts = [];
    (coords || []).forEach((c, i) => {
      if (i) {
        const a = coords[i - 1], r = Math.PI / 180;
        const x = (c[0] - a[0]) * r * Math.cos(((c[1] + a[1]) / 2) * r), y = (c[1] - a[1]) * r;
        d += 6371000 * Math.sqrt(x * x + y * y);
      }
      pts.push({ d, e: c[2] });
    });
    return climbStats(pts);
  }

  window.Geo = { climbStats, climbOfCoords, smoothElevations, startFinishIcons, parseRoute, parseTrack, simplify, hasElevation, tzAt, dateKey, clock, clockBoth, tzLabel, zonedToUtc, ROUTE_COLORS, routeLineOptions };
})();
