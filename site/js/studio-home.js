/**
 * studio-home.js — the Ride Studio home: the current ride at a glance.
 *
 * Starts small and ends big:
 *   live ride:  Today at a glance · Your thoughts on the day · Tomorrow at a glance · Ride at a glance · Needs you
 *   planned:    Day 1 at a glance · Ride at a glance
 *   finished:   Day by day · the whole ride
 * Today, Tomorrow and Day 1 open the planner with A and B on that day's
 * start and end; Ride at a glance opens the live map.
 *
 * The daily plan (distance and climbing per day, rest days per week) is set on
 * the ride (Base Camp → Edit rides). Each day ends at the top distance or the top climbing, whichever
 * comes first. Riding past it gets a cheer; the cards don't move until the
 * day's riding is over (tracking turned off, or the day's recorded ride has
 * arrived). Then Today ends where the rider stopped and Tomorrow starts there.
 * Riding on the same day puts both back to the plan.
 *
 * Saved first: every answer is also kept on the phone (Cache Storage). The page
 * opens with those at once ("Saved at …, checking for news"), then asks the
 * Worker and changes only what's new. No answer: the saved ones stay, marked
 * Offline. Routes and recorded tracks are downloaded again only when their
 * version changes, and the little maps keep the pieces of map they use
 * (studio-maps-v1). Offline, "where am I" can
 * come from the phone's own GPS; sunrise and sunset are worked out here, so
 * they never need signal.
 */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const API = String(window.TRACKER_SETTINGS?.workerUrl || "").trim().replace(/\/+$/, "");
  const DATA = "studio-data-v1";
  const WAIT_MS = 4000;         // for an answer to start, with nothing on screen yet
  const WAIT_SHOWN_MS = 12000;  // the same, behind the saved ride
  const BODY_MS = 30000;        // then for the rest of it
  const MI = 1609.344;
  const KIT_RELEASE = "https://raw.githubusercontent.com/ProfB-1111/ride-studio/release/site/version.json";
  // Inside cards that are links themselves, so a span; the tap is caught below.
  const SET_PLAN = '<span class="to-plan" role="link" tabindex="0">Set a daily plan</span>';
  const ls = {
    get(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* full or blocked */ } },
  };
  const U = window.Units;
  // The ride on screen, and everything worked out from it. The Ride at a
  // glance card and its sums are shared with the live map (ride-glance.js).
  const S = {};
  const {
    fmtD, numD, fmtE, fmtE10, esc, routeModel, pointAt, climbBetween, snap, dayEnd, hasPlan, planText,
    keyAdd, keyDiff, keyLabel, position, restToday, liveDay, dayStats,
    mapLink, dayLink, tracked, rideCard, finishedDays, finishedCard,
  } = window.RideGlance(S, { picture, offline: () => net.offline });

  // ---------- data ----------
  // savedOnly: the first look, from what's on this phone. shown: a ride is on screen.
  const net = { offline: false, savedAt: 0, savedOnly: false, shown: false };

  async function getJson(url, opts = {}) {
    let cache = null;
    try { cache = await caches.open(DATA); } catch (e) { /* no Cache Storage (old browser, private mode) */ }
    const key = opts.key ? new URL(`__studio/${opts.key}`, location.href).href : url;
    // The address says which version it is: the same address always has the same answer.
    const versioned = !opts.key && /[?&]v=/.test(url);
    getJson.lastAt = 0;
    // anyVersion: an older one is better than nothing.
    const fromCache = async (anyVersion) => {
      const hit = cache && ((await cache.match(key)) || (anyVersion && versioned && (await cache.match(key, { ignoreSearch: true }))));
      if (!hit) return null;
      const at = Number(hit.headers.get("x-saved-at")) || 0;
      getJson.lastAt = at;
      if (!opts.key && !versioned) net.savedAt = Math.max(net.savedAt, at);
      return hit.json();
    };
    if (net.savedOnly || opts.savedOnly) {
      const saved = await fromCache(true);
      if (saved != null) return saved;
      throw new Error("Not saved on this phone yet");
    }
    if (versioned) {
      const saved = await fromCache();
      if (saved != null) return saved;
    }
    if (net.offline && !opts.retry) {
      const saved = await fromCache(true);
      if (saved != null) return saved;
      throw new Error("Not saved on this phone yet");
    }
    try {
      const ctl = new AbortController();
      let timer = setTimeout(() => ctl.abort(), opts.wait || (net.shown ? WAIT_SHOWN_MS : WAIT_MS));
      const res = await fetch(url, { signal: ctl.signal, cache: "no-store", headers: opts.headers });
      clearTimeout(timer);
      if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
      timer = setTimeout(() => ctl.abort(), BODY_MS);
      let text;
      try { text = await res.text(); } finally { clearTimeout(timer); }
      const data = JSON.parse(text);
      if (cache && !opts.noSave) keep(cache, key, text, versioned);
      return data;
    } catch (err) {
      if (err.status && err.status !== 503) throw err; // the Worker answered: a real error
      net.offline = true;
      const saved = await fromCache(true);
      if (saved != null) return saved;
      throw err;
    }
  }

  async function keep(cache, key, text, versioned) {
    try {
      await cache.put(key, new Response(text, { headers: { "Content-Type": "application/json", "x-saved-at": String(Date.now()) } }));
      // Its older versions aren't needed any more.
      if (versioned) for (const r of await cache.keys(key, { ignoreSearch: true })) if (r.url !== key) await cache.delete(r);
    } catch (e) { /* full, or closed on the way */ }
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
  const clock = (ms, tz) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });

  // ---------- weather (Open-Meteo, free, no key) ----------
  const WX = window.WeatherCard;
  const wmo = (c) => { const x = WX.code(c); return [x.label, x.icon]; };
  const { temp: tC, deg: tDeg, wind, from } = WX;
  const wxUrl = (pts, extra) => `https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ latitude: pts.map((p) => p.lat.toFixed(3)).join(","), longitude: pts.map((p) => p.lon.toFixed(3)).join(","), timezone: "auto", ...extra })}`;
  // Kept on the phone per card (not per place), so offline still shows the
  // last forecast for that card wherever the phone is now.
  const wxSavedAt = { t: 0 };
  async function weather(pts, extra, key, force, savedOnly) {
    const wasOff = net.offline;
    try {
      const r = await getJson(wxUrl(pts, extra), { retry: force || !wasOff, wait: force ? 10000 : 0, key: `${key}-${S.ride.id}`, savedOnly });
      wxSavedAt.t = getJson.lastAt; // 0 when fresh
      return Array.isArray(r) ? r : [r];
    } catch (e) {
      wxSavedAt.t = 0;
      return null;
    } finally {
      net.offline = wasOff; // a weather hiccup alone doesn't make the page offline
    }
  }
  // The official weather service of the country the spot is in, told from the
  // forecast's time zone. US and Canada open on the spot (warnings are on
  // that page), the others on their warnings page or front page. Anywhere else: the WMO's page of official warnings worldwide.
  const LOCAL = {
    NZ: ["MetService", "https://www.metservice.com/warnings/home"], AU: ["Bureau of Meteorology", "https://www.bom.gov.au/weather-and-climate/warnings-and-alerts"],
    US: ["National Weather Service", (p) => `https://forecast.weather.gov/MapClick.php?lat=${p.lat.toFixed(3)}&lon=${p.lon.toFixed(3)}`],
    CA: ["Environment Canada", (p) => `https://weather.gc.ca/en/location/index.html?coords=${p.lat.toFixed(3)}%2C${p.lon.toFixed(3)}`],
    GB: ["Met Office", "https://weather.metoffice.gov.uk/warnings-and-advice/uk-warnings"], IE: ["Met Éireann", "https://www.met.ie/warnings/today"], FR: ["Météo-France", "https://vigilance.meteofrance.fr/fr"], DE: ["DWD", "https://www.dwd.de/EN/"],
    AT: ["GeoSphere Austria", "https://www.geosphere.at/en"], CH: ["MeteoSwiss", "https://www.meteoswiss.admin.ch/"], IT: ["Meteo Aeronautica", "https://www.meteoam.it/"], ES: ["AEMET", "https://www.aemet.es/en/eltiempo/prediccion/avisos"],
    PT: ["IPMA", "https://www.ipma.pt/en/otempo/prev-sam/"], NL: ["KNMI", "https://www.knmi.nl/"], BE: ["RMI", "https://www.meteo.be/en/belgium"], DK: ["DMI", "https://www.dmi.dk/"], SE: ["SMHI", "https://www.smhi.se/en/weather/warnings-and-forecasts/warnings-and-advisories"], FI: ["FMI", "https://en.ilmatieteenlaitos.fi/"],
    IS: ["Icelandic Met Office", "https://en.vedur.is/"], CZ: ["CHMI", "https://www.chmi.cz/"], SI: ["ARSO", "https://meteo.arso.gov.si/met/en/"], HR: ["DHMZ", "https://meteo.hr/index_en.php"],
    JP: ["JMA", "https://www.jma.go.jp/jma/indexe.html"], ZA: ["South African Weather Service", "https://www.weathersa.co.za/"], CL: ["Meteochile", "https://www.meteochile.gob.cl/"], AR: ["SMN", "https://www.smn.gob.ar/"], MX: ["SMN", "https://smn.conagua.gob.mx/es"], NO: ["MET Norway", "https://www.yr.no/en/weather-warnings"],
  };
  const ZONES = {
    NZ: "Pacific/Auckland Pacific/Chatham",
    CA: "America/St_Johns America/Halifax America/Glace_Bay America/Moncton America/Goose_Bay America/Blanc-Sablon America/Toronto America/Montreal America/Nipigon America/Thunder_Bay America/Iqaluit America/Pangnirtung America/Atikokan America/Winnipeg America/Rainy_River America/Resolute America/Rankin_Inlet America/Regina America/Swift_Current America/Edmonton America/Cambridge_Bay America/Yellowknife America/Inuvik America/Vancouver America/Creston America/Dawson_Creek America/Fort_Nelson America/Whitehorse America/Dawson",
    US: "America/New_York America/Detroit America/Chicago America/Menominee America/Denver America/Boise America/Phoenix America/Los_Angeles America/Anchorage America/Juneau America/Sitka America/Metlakatla America/Yakutat America/Nome America/Adak America/Puerto_Rico Pacific/Honolulu",
    GB: "Europe/London", IE: "Europe/Dublin", FR: "Europe/Paris", DE: "Europe/Berlin Europe/Busingen", AT: "Europe/Vienna", CH: "Europe/Zurich", IT: "Europe/Rome", ES: "Europe/Madrid Africa/Ceuta Atlantic/Canary",
    PT: "Europe/Lisbon Atlantic/Madeira Atlantic/Azores", NL: "Europe/Amsterdam", BE: "Europe/Brussels", DK: "Europe/Copenhagen", SE: "Europe/Stockholm", FI: "Europe/Helsinki Europe/Mariehamn", IS: "Atlantic/Reykjavik", CZ: "Europe/Prague", SI: "Europe/Ljubljana", HR: "Europe/Zagreb",
    JP: "Asia/Tokyo", ZA: "Africa/Johannesburg", CL: "America/Santiago America/Coyhaique America/Punta_Arenas Pacific/Easter", NO: "Europe/Oslo",
    MX: "America/Mexico_City America/Cancun America/Merida America/Monterrey America/Matamoros America/Chihuahua America/Ciudad_Juarez America/Ojinaga America/Mazatlan America/Bahia_Banderas America/Hermosillo America/Tijuana",
  };
  function country(tz = "") {
    if (tz.startsWith("Australia/")) return "AU";
    if (tz.startsWith("America/Argentina/")) return "AR";
    if (/^America\/(Indiana|Kentucky|North_Dakota)\//.test(tz)) return "US";
    return Object.keys(ZONES).find((c) => ZONES[c].split(" ").includes(tz));
  }
  function localLink(p, w) {
    const c = country(w?.timezone);
    const [name, url] = LOCAL[c] || ["WMO world warnings", "https://severeweather.wmo.int/"];
    return `<div class="wx-local" data-out="${esc(typeof url === "function" ? url(p) : url)}" data-tip="${LOCAL[c] ? "The official weather service here" : "Official weather warnings from around the world"}">For severe weather info: <b>${name}</b></div>`;
  }
  const hasSignal = () => navigator.onLine && !net.offline;
  // Only links while there's signal; without it they're hidden.
  function markLinks() {
    const on = hasSignal();
    document.querySelectorAll("#cards [data-out]").forEach((el) => {
      if (on) { el.setAttribute("role", "link"); el.tabIndex = 0; el.title = el.dataset.tip; } else ["role", "tabindex", "title"].forEach((n) => el.removeAttribute(n));
    });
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

  // The picture on top of the ride's card: opens the live map on the whole
  // route, icons off (map-init.js).
  function picture(kind, now) {
    const { R } = S;
    const ends = [[0, "start"], [R.totalM, "end"]];
    const spec = { fit: [0, R.totalM], parts: [], dots: ends, tall: true };
    if (kind === "live") {
      if (now > 0) spec.parts = [[0, now, "ridden"]];
      spec.dots = [...ends, [now, "now"]];
    } else if (kind === "finished") {
      const days = S.days.filter((d) => d.ranges?.length);
      spec.parts = days.flatMap((d, i) => d.ranges.map((r) => [r.from, r.to, `day${i}`]));
      spec.days = days.map((d) => d.color);
    }
    const drawing = ridePicture(R, kind === "live" ? now : null, kind === "finished" ? S.days : undefined);
    return `<a class="pic" href="${mapLink()}&view=route" aria-label="See the whole route on the live map">${miniBox(drawing, spec)}</a>`;
  }

  // ---------- mini maps (real map tiles) ----------
  // The same map the planner uses: each route's map extract (.pmtiles), from
  // the copy the planner saved on this phone when there is one (so it works
  // with no signal), else straight from the Worker. No map library or no
  // map: the plain drawing stays.
  // Pieces read from the Worker are kept too (PIECES), so the same little map
  // is drawn from the phone next time.
  const MAPS = { list: [], archives: null, key: "", gen: 0 };
  const PIECES = "studio-maps-v1", PIECES_MAX = 600, MAP_CHECK_MS = 24 * 3600e3;
  const mapsOk = () => typeof maplibregl !== "undefined" && typeof pmtiles !== "undefined" && typeof basemaps !== "undefined";
  // Why the last try showed no map (shown as the drawing's tooltip on a
  // computer, to help find the cause).
  MAPS.why = [];
  // The map libraries load on the side, so the cards don't wait for them.
  const libsLoaded = () => (mapsOk() || document.readyState === "complete" ? Promise.resolve() : new Promise((ok) => window.addEventListener("load", ok, { once: true })));

  // A map file on the Worker, read in pieces that stay on this phone. All
  // pieces of a file carry the same ETag; when the map is built again it
  // changes, and that file's pieces are dropped.
  const pieceUrl = (url, from, to) => `${url}?bytes=${from}-${to}`;
  async function dropPieces(box, url) {
    for (const r of await box.keys(url, { ignoreSearch: true })) await box.delete(r);
  }
  function keptSource(url, box) {
    let tag = null;
    return {
      getKey: () => url,
      async getBytes(offset, length, signal, etag) {
        const key = pieceUrl(url, offset, offset + length - 1);
        const hit = await box.match(key);
        if (hit) { tag = hit.headers.get("x-etag") || undefined; return { data: await hit.arrayBuffer(), etag: tag }; }
        const res = await fetch(url, { signal, cache: "no-store", headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
        if (res.status !== 206) { res.body?.cancel().catch(() => {}); throw new Error(res.status === 404 ? "no map built for this route yet" : `no map pieces (${res.status})`); }
        tag = res.headers.get("ETag") || undefined;
        if (etag && tag && tag !== etag) { // built again since the first piece: start over
          await dropPieces(box, url);
          throw new pmtiles.EtagMismatch("map built again");
        }
        const data = await res.arrayBuffer();
        box.put(key, new Response(data.slice(0), { headers: { "x-etag": tag || "", "x-saved-at": String(Date.now()) } })).catch(() => {});
        return { data, etag: tag };
      },
    };
  }
  // Once a day, after the maps are drawn: has this file been built again? Costs one byte.
  async function checkPieces(box, url) {
    const first = await box.match(pieceUrl(url, 0, 16383));
    if (!first || Date.now() - (Number(first.headers.get("x-saved-at")) || 0) < MAP_CHECK_MS) return false;
    const res = await fetch(url, { cache: "no-store", headers: { Range: "bytes=0-0" } });
    const now = res.headers.get("ETag"), had = first.headers.get("x-etag");
    if (res.status !== 206) return false;
    if (now && now !== had) { await dropPieces(box, url); return true; }
    await box.put(pieceUrl(url, 0, 16383), new Response(await first.arrayBuffer(), { headers: { "x-etag": had || "", "x-saved-at": String(Date.now()) } }));
    return false;
  }
  async function tidyPieces() {
    if (net.offline || MAPS.tidied) return;
    MAPS.tidied = true;
    try {
      const box = await caches.open(PIECES);
      const all = await box.keys();
      for (const r of all.slice(0, Math.max(0, all.length - PIECES_MAX))) await box.delete(r); // oldest first
      let newer = false;
      for (const r of S.routes) newer = (await checkPieces(box, tileUrl(r))) || newer;
      if (newer) { MAPS.key = ""; MAPS.archives = null; }
    } catch (e) { /* next time */ }
  }
  // The kit's Worker serves maps from this copy's GitHub repo, at the same
  // address the planner uses (so the planner's saved copies are found here too).
  const TILES_REPO = /\.github\.io$/i.test(location.hostname) ? `${location.hostname.split(".")[0]}/${location.pathname.split("/").filter(Boolean)[0] || ""}` : "";
  const tileUrl = (r) => `${API}/tiles/${TILES_REPO}/${S.ride.id}--${r.meta.id}.pmtiles`;

  async function openArchive(url, name, cache) {
    const fromBlob = (blob) => new pmtiles.PMTiles(new pmtiles.FileSource(new File([blob], name)));
    const hit = cache && (await cache.match(url));
    if (hit) return fromBlob(await hit.blob());
    // Just the parts needed: from this phone, else the Worker (HTTP ranges).
    let box = null;
    try { box = await caches.open(PIECES); } catch (e) { /* no Cache Storage */ }
    if (net.offline && !(box && (await box.match(pieceUrl(url, 0, 16383))))) return null;
    try {
      const a = new pmtiles.PMTiles(box ? keptSource(url, box) : url);
      await a.getHeader();
      return a;
    } catch (e) {
      MAPS.why.push(`ranges: ${e.message}`);
      if (net.offline || /no map built/.test(e.message)) return null;
    }
    // Some connections and browsers refuse ranges through the Worker: fetch
    // the whole extract once instead, and keep it where the planner keeps its
    // maps (so the planner and the next visit use it too).
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status === 404 ? "no map built for this route yet" : `map file: error ${res.status}`);
    const blob = await res.blob();
    if (cache) cache.put(url, new Response(blob, { headers: { "Content-Type": "application/octet-stream" } })).catch(() => {});
    return fromBlob(blob);
  }
  function mapArchives() {
    const key = `${S.ride.id} ${S.routes.map((r) => `${r.meta.id}@${r.meta.version || ""}`).join(" ")}`;
    if (MAPS.key === key && MAPS.opening) return MAPS.opening;
    MAPS.key = key;
    MAPS.opening = openArchives().then((out) => {
      if (out.length < S.routes.length && MAPS.key === key) MAPS.key = ""; // some missing: look again next time
      return out;
    });
    return MAPS.opening;
  }
  async function openArchives() {
    let cache = null;
    try { cache = await caches.open("plan-data-v1"); } catch (e) { /* no Cache Storage */ }
    MAPS.why = [];
    const all = await Promise.all(S.routes.map(async (r) => {
      try {
        const a = await openArchive(tileUrl(r), `${S.ride.id}--${r.meta.id}.pmtiles`, cache);
        if (a) await a.getHeader();
        return a;
      } catch (e) { MAPS.why.push(`${r.meta.name || r.meta.id}: ${e.message}`); return null; }
    }));
    return (MAPS.archives = all.filter(Boolean));
  }
  // Could this map file have that square? (Its box touches the file's area.)
  async function reaches(a, z, x, y) {
    const n = 2 ** z, lon = (i) => (i / n) * 360 - 180, lat = (i) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * i) / n))) * 180) / Math.PI;
    const h = await a.getHeader();
    return !(lon(x) > h.maxLon || lon(x + 1) < h.minLon || lat(y + 1) > h.maxLat || lat(y) < h.minLat);
  }
  async function hasSquare(archives, z, x, y) {
    for (const a of archives) {
      try { if ((await reaches(a, z, x, y)) && (await a.getZxy(z, x, y))?.data) return true; } catch (e) { /* not from this one */ }
    }
    return false;
  }
  // A ride's map files hold only the squares around its routes, so a little map
  // that reaches past them had gray gaps. For each missing square: the zoom of
  // the nearest bigger square around it that is there, to draw underneath.
  async function zoomsBelow(map, archives, width, height) {
    const heads = await Promise.all(archives.map((a) => a.getHeader()));
    const z = Math.max(0, Math.min(Math.floor(map.getZoom()), Math.max(...heads.map((h) => h.maxZoom))));
    const c = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter()), px = 512 * 2 ** map.getZoom(), n = 2 ** z;
    const range = (mid, size) => { const at = (v) => Math.floor((mid + v / px) * n), out = []; for (let i = at(-size / 2); i <= at(size / 2); i++) out.push(i); return out; };
    const zooms = new Set();
    for (const y of range(c.y, height)) {
      if (y < 0 || y >= n) continue;
      for (const x0 of range(c.x, width)) {
        const x = ((x0 % n) + n) % n;
        if (await hasSquare(archives, z, x, y)) continue;
        for (let up = 1; up <= z; up++) if (await hasSquare(archives, z - up, x >> up, y >> up)) { zooms.add(z - up); break; }
      }
    }
    return [...zooms].sort((p, q) => p - q);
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
          bounds: undefined, // the first file's area; the ride's other files reach further
          minzoom: Math.min(...headers.map((h) => h.minZoom)),
          maxzoom: Math.max(...headers.map((h) => h.maxZoom)),
        },
      }));
    }
    const [z, x, y] = [m[2], m[3], m[4]].map(Number);
    return (async () => {
      for (const a of archives) {
        if (!(await reaches(a, z, x, y))) continue; // another route's area
        try { const r = await a.getZxy(z, x, y, abort.signal); if (r && r.data) return { data: new Uint8Array(r.data) }; } catch (e) { if (abort.signal.aborted) throw e; }
      }
      return { data: new Uint8Array() };
    })();
  }
  const lineOf = (R, m0, m1) => [pointAt(R, m0), ...R.pts.filter((p) => p.m > m0 && p.m < m1), pointAt(R, m1)].map((p) => [p.lon, p.lat]);
  // Fill every [data-minimap] box on the page with a little, still map.
  async function drawMiniMaps() {
    await libsLoaded();
    MAPS.list = MAPS.list.filter((m) => {
      if (m.getContainer().isConnected) return true;
      try { m.remove(); } catch (e) { /* gone */ }
      return false;
    });
    const todo = () => [...document.querySelectorAll("[data-minimap]")].filter((b) => !b.querySelector(".mm"));
    let boxes = todo();
    const noMap = (why) => boxes.forEach((b) => (b.title = `Map not shown: ${why}`));
    if (!boxes.length || !S.R) return;
    if (!mapsOk()) return noMap("the map library didn't load (blocked or no signal)");
    const archives = await mapArchives();
    if (!archives.length) return noMap(MAPS.why.join("; ") || (net.offline ? "offline, and the planner hasn't saved this route's map" : "no map for this ride's routes")); // keep the drawings
    boxes = todo(); // the page may have changed meanwhile
    if (!MAPS.proto) { maplibregl.addProtocol("studiomap", studioProtocol); MAPS.proto = true; }
    const gen = ++MAPS.gen;
    const R = S.R;
    for (const box of boxes) {
      if (!document.body.contains(box) || box.querySelector(".mm")) continue;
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
        const map = new maplibregl.Map({ container: holder, bounds: [[minX, minY], [maxX, maxY]], fitBoundsOptions: { padding: 22 }, interactive: false, attributionControl: false, fadeDuration: 0 });
        MAPS.list.push(map);
        const below = await zoomsBelow(map, archives, holder.clientWidth, 220).catch(() => []); // 220: a little over the tallest box
        if (!holder.isConnected) continue;
        const land = (source, prefix) => basemaps.layers(source, basemaps.namedFlavor("light"), { lang: "en" }).filter((l) => l.type !== "symbol" && !(prefix && l.type === "background")).map((l) => ({ ...l, id: prefix + l.id }));
        const [paper, ...main] = land("protomaps", "");
        const style = {
          // No labels or icons on these little maps, so no fonts or sprites to fetch: works offline.
          version: 8,
          sources: { protomaps: { type: "vector", url: `studiomap://g${gen}` }, ...Object.fromEntries(below.map((z) => [`below${z}`, { type: "vector", tiles: [`studiomap://g${gen}/{z}/{x}/{y}`], minzoom: 0, maxzoom: z }])), lines: { type: "geojson", data: { type: "FeatureCollection", features: lines } }, dots: { type: "geojson", data: { type: "FeatureCollection", features: dots } } },
          layers: [
            paper, ...below.flatMap((z) => land(`below${z}`, `below${z}-`)), ...main,
            { id: "casing", type: "line", source: "lines", filter: ["!=", ["get", "kind"], "route"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": 7 } },
            { id: "route", type: "line", source: "lines", filter: ["==", ["get", "kind"], "route"], layout: { "line-join": "round" }, paint: { "line-color": "#1e4fb4", "line-width": 2.5, "line-opacity": 0.75 } },
            { id: "ahead", type: "line", source: "lines", filter: ["==", ["get", "kind"], "ahead"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#8a949a", "line-width": 4 } },
            { id: "plan", type: "line", source: "lines", filter: ["==", ["get", "kind"], "plan"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffb347", "line-width": 4.5 } },
            { id: "ridden", type: "line", source: "lines", filter: ["==", ["get", "kind"], "ridden"], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ff6a2b", "line-width": 4.5 } },
            ...((spec.days || []).map((d, i) => ({ id: `day${i}`, type: "line", source: "lines", filter: ["==", ["get", "kind"], `day${i}`], layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": d, "line-width": 4.5 } }))),
            { id: "dots", type: "circle", source: "dots", paint: { "circle-radius": ["match", ["get", "kind"], "now", 7, 5.5], "circle-color": ["match", ["get", "kind"], "start", "#3ccb6a", "now", "#ffb347", "end", "#e0592a", "#ffffff"], "circle-stroke-color": ["match", ["get", "kind"], "now", "#ff6a2b", "#ffffff"], "circle-stroke-width": 2 } },
          ],
        };
        const credit = document.createElement("span");
        credit.className = "mm-credit";
        credit.textContent = "© OpenStreetMap · Protomaps";
        holder.append(credit);
        map.on("load", () => { box.classList.add("has-map"); box.removeAttribute("title"); });
        map.on("error", (e) => { (window.__studioMapErrors = window.__studioMapErrors || []).push(String(e && e.error && e.error.message || e)); });
        map.setStyle(style);
      } catch (e) { holder.remove(); } // no WebGL: the drawing stays
    }
  }

  // A drawing that a real map replaces once its tiles load.
  const miniBox = (svg, spec) => `<div class="minimap${spec.tall ? " tall" : ""}" data-minimap='${esc(JSON.stringify(spec))}'>${svg}</div>`;

  // ---------- load ----------
  let loadedAt = 0;

  async function load() {
    if (!API) return empty('Ride Studio isn\'t connected yet. Open the <a href="guide/">setup guide</a>.');
    let cfg = null;
    // Private maps (viewkey.js): only the Worker's /config says so.
    try { cfg = await getJson(`${API}/config`); } catch (e) { /* offline with nothing saved yet */ }
    if (cfg?.private && !net.offline && !net.savedOnly && window.trackerUnlock) await window.trackerUnlock(cfg);
    // The ride on screen is almost surely the one: ask for it along with the
    // list, not after it. The answers are used below if it still is.
    const ahead = {};
    if (S.ride && !net.savedOnly && !net.offline) {
      const u = `${API}/rides/${encodeURIComponent(S.ride.id)}`;
      ahead[u] = getJson(u);
      if (S.ride.status === "live") ahead[`${u}/track`] = getJson(`${u}/track`);
      Object.values(ahead).forEach((p) => p.catch(() => {}));
    }
    const ask = (u) => ahead[u] || getJson(u);
    let rides;
    try { rides = await getJson(`${API}/rides`); } catch (e) {
      if (net.savedOnly || net.shown) throw e;
      return empty(net.offline ? "No signal, and nothing saved on this phone yet. Open Ride Studio once with signal and it keeps the ride for offline use." : `Couldn't load your rides (${esc(e.message)}).`);
    }
    if (!rides.length && net.savedOnly) throw new Error("no rides saved");
    if (!rides.length) return empty('No rides yet. Make one in the <a href="routes.html">Workshop</a>: + New ride.');
    const st = (r) => (r.archived ? "archived" : r.startUtc && Date.parse(r.startUtc) <= Date.now() ? "live" : "planned");
    const want = new URLSearchParams(location.search).get("ride");
    if (net.savedOnly && want && !rides.some((r) => r.id === want)) throw new Error("another ride is saved");
    const pick = rides.find((r) => r.id === want)
      || rides.find((r) => st(r) === "live")
      || rides.filter((r) => st(r) === "planned").sort((a, b) => String(a.startUtc || a.startDate || "9").localeCompare(String(b.startUtc || b.startDate || "9")))[0]
      || rides.slice().sort((a, b) => String(b.startUtc).localeCompare(String(a.startUtc)))[0];
    const ride = await ask(`${API}/rides/${encodeURIComponent(pick.id)}`);
    ride.status = st(ride);
    const visible = (ride.routes || []).filter((r) => r.visible !== false && r.role !== "alt");
    let track = null, trail = null;
    // Together, not one after the other.
    const tracks = ride.status === "planned" ? [] : [
      ask(`${API}/rides/${ride.id}/track${ride.status === "archived" ? `?v=${ride.version}` : ""}`).then((t) => (track = t)).catch(() => {}), // none saved
      ride.trailPoints > 0 && getJson(`${API}/rides/${ride.id}/trail?v=${ride.trailVersion || ride.version}`).then((t) => (trail = t)).catch(() => {}),
    ];
    const routes = (await Promise.all(visible.map(async (r) => {
      try { return { meta: r, geo: await getJson(`${API}/rides/${ride.id}/routes/${r.id}?v=${r.version || ride.version}`) }; } catch (e) { return null; }
    }))).filter(Boolean);
    await Promise.all(tracks);
    // A first look with part of it missing would show wrong numbers: wait for the rest.
    if (net.savedOnly && (routes.length < visible.length || (ride.status !== "planned" && (!track || (ride.trailPoints > 0 && !trail))))) throw new Error("not all saved");
    if (!net.savedOnly) loadedAt = Date.now();
    Object.assign(S, { cfg, ride, routes, track: track || { features: [] }, trail: trail || [] });
    compute();
    render();
    net.shown = true;
    if (net.savedOnly) return loadWeather({ savedOnly: true });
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
    Object.assign(S, { pings, days, R, last, tz, todayKey, startKey, pos: R ? position(R, days, last) : null, phone: S.phone || null });
  }

  const hm = (s) => `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, "0")} m`;

  // ---------- render ----------
  function empty(html) {
    $("ride-name").textContent = "Ride Studio";
    paint(`<div class="empty">${html}</div>`);
  }

  // Puts the cards on the page. The same as what's there: nothing moves.
  // Otherwise little maps that haven't changed are kept, and so is the
  // thoughts card, where the rider may be typing.
  let painted = null;
  function paint(html) {
    const box = $("cards");
    if (html === painted) return;
    painted = html;
    const fresh = document.createElement("div");
    fresh.innerHTML = html;
    const drawn = new Map([...box.querySelectorAll(".has-map[data-minimap]")].map((b) => [b.dataset.minimap, b]));
    fresh.querySelectorAll("[data-minimap]").forEach((b) => {
      const old = drawn.get(b.dataset.minimap);
      if (old) { drawn.delete(b.dataset.minimap); b.replaceWith(old); }
    });
    const needs = $("needs"), slot = fresh.querySelector("#needs");
    if (needs?.childElementCount && slot && !net.offline) slot.replaceWith(needs); // until it's checked again
    const mine = TH.card?.parentElement === box ? TH.card : null;
    [...box.children].forEach((c) => c !== mine && c.remove());
    const parts = [...fresh.children];
    if (mine) { mine.before(parts.shift()); mine.after(...parts); } else box.append(...parts);
  }

  function setNet() {
    const el = $("net");
    el.hidden = false;
    markLinks();
    const at = net.savedAt ? `${clock(net.savedAt, Intl.DateTimeFormat().resolvedOptions().timeZone)}${Date.now() - net.savedAt > 20 * 3600e3 ? ` ${new Date(net.savedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}` : "";
    if (net.savedOnly) {
      el.className = "net wait";
      el.textContent = `Saved${at ? ` at ${at}` : ""} · checking for news`;
    } else if (net.offline || net.failed) {
      const t = at ? `saved data from ${at}` : "saved data";
      el.className = "net off";
      if (!net.offline) return void (el.textContent = `Couldn't update · ${t}`);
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
      paint(`<div class="empty">This ride has no route yet. Add one in the <a href="routes.html">Workshop</a> and Send to Public Map.</div>`);
      return;
    }
    if (ride.status === "live") renderLive();
    else if (ride.status === "planned") renderPlanned();
    else renderFinished();
    placeThoughts();
    drawMiniMaps().then(() => { if (!net.savedOnly) setTimeout(tidyPieces, 5000); }).catch(() => {});
    footer();
  }

  const planLink = (m0, m1) => {
    const a = pointAt(S.R, m0), b = pointAt(S.R, m1);
    return `plan/?ride=${encodeURIComponent(S.ride.id)}&a=${a.lat.toFixed(5)},${a.lon.toFixed(5)}&b=${b.lat.toFixed(5)},${b.lon.toFixed(5)}`;
  };
  function pill(text, cls) {
    const p = $("ride-pill");
    p.textContent = text;
    p.className = `pill ${cls || ""}`;
    p.hidden = false;
  }

  function renderLive() {
    const { R, ride, todayKey, startKey } = S;
    const plan = ride.dayPlan;
    const dayNum = keyDiff(todayKey, startKey) + 1;
    const { now, m0, end, next, over, rest } = liveDay();
    pill(rest ? `Day ${dayNum} · Rest day` : over ? `Day ${dayNum} · Done for today` : `Live · Day ${dayNum}`);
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
    if (!rest) t += `<div class="stats"><div><div class="k">Ridden</div><div class="v">${fmtD(today.meters, true)}</div></div><div><div class="k">Climbed</div><div class="v">${fmtE(today.up)}</div></div><div><div class="k">Moving</div><div class="v">${today.moving ? hm(today.moving) : "—"}</div></div></div>`;
    t += `<div class="wx wx-now"><div id="wx-today"><div class="wx-row"><span class="wx-ic">🌡️</span><div><b>Weather</b><small>${net.offline ? "Needs signal" : "Loading…"}</small></div></div></div>`
      + `<button type="button" class="wx-go${wxBusy ? " busy" : ""}" id="btn-wx" aria-label="Get the weather where I am now" title="Get the weather where I am now"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.5 3v5h-5"/></svg></button></div>`;
    if (sun) t += `<div class="sun"><span>Sunset <b>${clock(sun.set, S.tz)}</b></span></div>`;
    if (end) {
      const ext = Math.min(R.totalM, end.m + Math.max(200, (end.m - m0) * 0.15));
      t += miniBox(dayMap(R, m0, end.m), { fit: [m0, ext], parts: [[end.m, ext, "ahead"], [now, end.m, "plan"], [m0, now, "ridden"]], dots: [[now, "now"]] });
      t += dayProfile(R, m0, end.m, now, { fill: "#203a31", stroke: "#ffb347" });
    }
    const more = next != null && next < R.totalM - 200;
    if (rest) {
      t += `<div class="note"><b>Rest day.</b>${more ? " Tomorrow starts from here." : ""} Your map shows it too. If you ride more than ${fmtD(window.Progress.RIDING_DAY_M, true)}, today counts as a riding day again.</div>`;
    } else if (over) {
      t += `<div class="note">Done for today, stopped at ${clock(over.t, S.tz)}.${more && next === now ? " Tomorrow starts from here." : ""}${end ? "" : ` ${SET_PLAN} to see where tomorrow ends, and a finish date.`}</div>`;
    } else if (end) {
      const left = end.m - now;
      t += `<div class="note">${planText(plan)}${left > 300 ? ` About ${fmtD(left)} left in today's plan.` : ""}</div>`;
    } else t += `<div class="note">${SET_PLAN} to see where today and tomorrow end, and a finish date.</div>`;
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
    paint(out.join(""));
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
    paint(out.join(""));
  }

  function renderFinished() {
    const { stats, span } = finishedDays();
    const maxM = Math.max(1, ...stats.map((s) => s.meters));
    pill(`Finished · ${span} day${span === 1 ? "" : "s"}`, "done");
    let list = `<section class="card days"><h2>Day by day</h2>`;
    stats.forEach((s) => (list += `<div class="dayrow"><i style="background:${s.color}"></i><b>Day ${s.n}</b><span class="bar" style="background:${s.color};width:${Math.max(4, (s.meters / maxM) * 100).toFixed(0)}%"></span><span class="d">${fmtD(s.meters, true)}</span><span class="c">↑ ${fmtE(s.up)}</span></div>`));
    list += "</section>";
    const c = finishedCard();
    paint(list + c + `<div id="needs"></div>`);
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

  // The weather card, the same as the live map's, opened from a card's weather
  // box. Drawn from the forecast the box shows, so it opens without signal too.
  const wxCards = {}; // box id → { title, sub, draw(box, at), at }
  let wxDlg = null;
  function drawWx(id) {
    const c = wxCards[id];
    wxDlg.dataset.wx = id;
    wxDlg.querySelector("h2").innerHTML = `${c.title}<small>${esc(c.sub)}</small>`;
    c.draw(wxDlg.querySelector(".wx-card"), c.at);
  }
  function openWx(id) {
    if (!wxDlg) {
      wxDlg = document.createElement("dialog");
      wxDlg.className = "wx-dlg";
      wxDlg.setAttribute("aria-labelledby", "wx-h");
      wxDlg.innerHTML = '<header><h2 id="wx-h"></h2><button type="button" class="x" aria-label="Close weather">×</button></header><div class="wx-card"></div>';
      wxDlg.addEventListener("click", (e) => { if (e.target === wxDlg || e.target.closest(".x")) wxDlg.close(); });
      document.body.appendChild(wxDlg);
    }
    drawWx(id);
    if (!wxDlg.open) wxDlg.showModal();
    wxDlg.scrollTop = 0;
  }

  let wxTurn = 0; // only the newest load may write to the cards
  // force: try the network even when the page is showing saved data.
  // gpsError: why the refresh circle couldn't get the phone's position.
  // savedOnly: just the last forecast, while the page is still checking for news.
  async function loadWeather({ force = false, gpsError = "", savedOnly = false } = {}) {
    const turn = ++wxTurn;
    // The last forecast at once, then the new one.
    if (!force && !savedOnly && !net.offline) await fillWeather(turn, { savedOnly: true });
    await fillWeather(turn, { force, gpsError, savedOnly });
  }
  async function fillWeather(turn, { force = false, gpsError = "", savedOnly = false }) {
    const { R, ride, todayKey } = S;
    if (!R) return;
    const plan = ride.dayPlan;
    const asOf = () => (wxSavedAt.t ? `Forecast as of ${clock(wxSavedAt.t, Intl.DateTimeFormat().resolvedOptions().timeZone)} (${savedOnly ? "updating" : "needs signal to update"})` : null);
    // card: what tapping the box opens, if the forecast has enough in it.
    const put = (id, html, card = null) => {
      const el = $(id);
      if (!el || turn !== wxTurn || (savedOnly && !wxSavedAt.t)) return; // nothing saved: "Loading…" stays
      if (savedOnly && el.dataset.at >= wxSavedAt.t) return; // that one, or a newer one, is showing
      const at = wxSavedAt.t || Date.now();
      el.innerHTML = html;
      el.dataset.at = at;
      if (card) wxCards[id] = { ...card, at }; else delete wxCards[id];
      el.closest(".wx").classList.toggle("opens", !!card);
      const row = card && el.querySelector(".wx-row");
      if (row) { row.dataset.wx = id; row.setAttribute("role", "button"); row.tabIndex = 0; }
      markLinks();
      if (wxDlg?.open && wxDlg.dataset.wx === id && card) drawWx(id);
    };
    const noWx = (id) => put(id, `<div class="wx-row"><span class="wx-ic">🌡️</span><div><b>No forecast saved</b><small>Needs signal; open Ride Studio with signal to keep one</small></div></div>`);
    if (ride.status === "live") {
      const here = weatherPlace();
      const say = (icon, title, small, more = "", card = null) => put("wx-today", `<div class="wx-row"><span class="wx-ic">${icon}</span><div><b>${title}</b><small>${small}</small></div></div>${more}`, card);
      if (here) {
        const w = (await weather([here], WX.VARS.now, "wx-today", force, savedOnly))?.[0];
        if (w?.current) {
          const [label, icon] = wmo(w.current.weather_code);
          say(icon, `${tC(w.current.temperature_2m)} · ${label.toLowerCase()}`, (asOf() || `Wind ${wind(w.current.wind_speed_10m)} from the ${from(w.current.wind_direction_10m)}, ${here.words}`) + (gpsError ? `. ${gpsError}` : ""), localLink(here, w), WX.canNow(w) && { title: "Today's weather", sub: here.words, draw: (box, at) => WX.now(box, w, { at, stopped: !!liveDay().over, from: Date.now() }) });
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
    const ws = await weather([a, b], { ...WX.VARS.day, forecast_days: "16" }, id, force, savedOnly);
    if (savedOnly && !(ws?.length === 2 && ws.every((w) => w.daily?.time?.includes(key)))) return;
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
    const morning = `Morning, ${where2(m0)}`, afternoon = `Afternoon, ${where2(m1)}`;
    const card = am && pm && ws.every(WX.canDay) && {
      title: id === "wx-day1" ? "Day 1's weather" : "Tomorrow's weather", sub: keyLabel(key),
      draw: (box, at) => WX.day(box, key, [{ title: morning, forecast: wa, ride: [7, 12], show: [5, 12] }, { title: afternoon, forecast: wb, ride: [13, 18], show: [13, 23] }], { at }),
    };
    put(id, `<div class="wx-row"><span class="wx-ic">${icon}</span><div><b>${tDeg(lo)}–${tC(hi)} · ${label.toLowerCase()}</b><small>${rain}% chance of rain${asOf() ? ` · ${asOf()}` : ""}</small></div></div>`
      + (am && pm ? `<div class="wx-ends"><div><span>${morning}</span><b>${tC(am.t)}, ${wtxt(am)}</b></div><div><span>${afternoon}</span><b>${tC(pm.t)}, ${wtxt(pm)}</b></div></div>` : "") + localLink(a, wa), card);
  }

  // ---------- your thoughts on the day (signed in on this phone) ----------
  // thoughts.js draws it. One card for as long as the page is open, put back
  // under the first card (today, or the finished ride's days) on every render.
  const TH = { ride: "", card: null, data: null, at: 0 };
  const writing = () => !!TH.card && TH.card.contains(document.activeElement);
  const thoughtsCtx = {
    async api(method, path, body) {
      let res;
      try {
        res = await fetch(API + path, { method, cache: "no-store", signal: AbortSignal.timeout?.(20000), headers: { Authorization: `Bearer ${ls.get("admin.pw")}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      } catch (e) { throw new Error("No signal. Your words are kept on this phone: post them later."); }
      if (res.status === 401) throw new Error("Sign in on Base Camp again, then post. Your words are kept here.");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "That didn't work. Try again in a moment.");
      return data;
    },
    toast(text) { const p = TH.card.querySelector(".so-says"); if (p) p.textContent = text; },
    async busy(b, fn) {
      b.disabled = true;
      thoughtsCtx.toast("Posting…");
      try { await fn(); keepThoughts(); } catch (e) { thoughtsCtx.toast(e.message); } finally { b.disabled = false; }
    },
  };
  // The last answer, for opening with no signal.
  const keepThoughts = () => ls.set(`studio.thoughts.${TH.ride}`, JSON.stringify({ rider: TH.data.rider, messages: TH.data.messages.filter((m) => m.day) }));
  function placeThoughts() {
    const id = S.ride.id, first = $("cards").firstElementChild;
    if (!first || S.ride.status === "planned" || !ls.get("admin.pw")) return;
    if (TH.ride !== id) Object.assign(TH, { ride: id, card: null, data: null, at: 0 });
    if (TH.card && first.nextElementSibling !== TH.card) first.after(TH.card);
    const draw = (data) => {
      if (TH.ride !== id || !data?.messages) return;
      if (TH.card) { // the same card with newer words
        Object.assign(TH.data, data);
        if (!writing()) TH.card.dispatchEvent(new Event("so:refresh"));
        return;
      }
      TH.data = data;
      TH.card = window.Thoughts.card(thoughtsCtx, S.ride, data);
      if (!TH.card) return;
      const says = document.createElement("p");
      says.className = "so-says";
      says.setAttribute("role", "status");
      TH.card.append(says);
      TH.card.addEventListener("input", () => (says.textContent = ""));
      $("cards").firstElementChild.after(TH.card);
      TH.card.dispatchEvent(new Event("so:refresh"));
    };
    const saved = () => { try { return JSON.parse(ls.get(`studio.thoughts.${id}`) || "null"); } catch (e) { return null; } };
    if (!TH.card) draw(saved());
    if (net.offline || net.savedOnly || Date.now() - TH.at < 30000) return;
    TH.at = Date.now();
    // A Worker without messages answers 404: no card.
    fetch(`${API}/rides/${encodeURIComponent(id)}/social`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) { draw(d); if (TH.data) keepThoughts(); } }).catch(() => {});
  }

  // ---------- Needs you (signed in to Base Camp on this phone) ----------
  async function needsYou() {
    const box = $("needs");
    const pw = ls.get("admin.pw");
    if (!box || !pw || net.offline) return;
    const auth = { Authorization: `Bearer ${pw}` };
    const get = (u, h) => fetch(u, { headers: h, cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const repo = /\.github\.io$/i.test(location.hostname) ? `${location.hostname.split(".")[0]}/${location.pathname.split("/").filter(Boolean)[0] || ""}` : "";
    const [at, mine, latest, keys] = await Promise.all([
      get(`${API}/admin/autotrack`, auth), get("version.json"), get(KIT_RELEASE), KeyDates.load({ api: API, pw, repo }),
    ]);
    const items = [];
    // Straight to the ride's "Days and recorded tracks" in Base Camp, which adds them.
    const addTo = (list) => { const id = list.find((x) => x.ride)?.ride || S.ride?.id; return id ? `admin.html?to=tracks#ride=${encodeURIComponent(id)}` : "admin.html"; };
    if (at) Object.values(at).forEach((s) => {
      const n = (s.pending || []).length;
      if (n) items.push([`${n} recorded ${n === 1 ? "ride" : "rides"} from ${s.label} waiting to be added`, n === 1 ? "Add it ›" : "Add them ›", addTo(s.pending)]);
      if (s.error && s.connected !== false) items.push([`${s.label}: ${s.error}`, "How to fix ›", "guide/recorded-tracks.html"]);
    });
    const newer = (x, y) => { const a = String(x).split(".").map(Number), b = String(y).split(".").map(Number); for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); return false; };
    if (mine && latest && newer(latest.version, mine.version)) items.push([`Update available: version ${latest.version}`, "Open Base Camp ›", "admin.html"]);
    KeyDates.due(keys).forEach((x) => items.push([x.text, "How to renew ›", x.link]));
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
      f.textContent = ls.get("studio.ver") || "Ride Studio";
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
      const lon = p.coords.longitude, lat = p.coords.latitude;
      // On from the last place known, for a route that passes here twice.
      const c = S.last?.geometry.coordinates;
      const on = S.pos != null && c ? S.pos + Math.hypot((lon - c[0]) * 111320 * Math.cos((lat * Math.PI) / 180), (lat - c[1]) * 110540) : S.pos;
      const sn = snap(S.R, lon, lat, on, 2000);
      S.phone = { lon, lat, m: sn && sn.d <= 2000 ? sn.m : null };
      render(); loadWeather(); needsYou();
    }, () => {}, { enableHighAccuracy: true, timeout: 15000, maximumAge: 300000 });
  }
  document.addEventListener("click", (e) => { if (e.target.closest("#btn-gps")) { e.preventDefault(); e.stopPropagation(); phoneGps(true); } }, true);

  // "Set a daily plan": straight to it, in the ride's settings.
  const toPlan = (e) => {
    if (!e.target.closest?.(".to-plan") || (e.type === "keydown" && e.key !== "Enter")) return;
    e.preventDefault();
    e.stopPropagation();
    location.href = `admin.html?to=plan${S.ride ? `#ride=${encodeURIComponent(S.ride.id)}` : ""}`;
  };
  document.addEventListener("click", toPlan, true);
  document.addEventListener("keydown", toPlan, true);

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

  // The rest of the weather box (not its circle or "?"): the weather card, or the
  // local service on its own line. Inside a card that's a link too, so also in
  // the capture phase.
  const tapWx = (e) => {
    if ((e.type === "keydown" && e.key !== "Enter" && e.key !== " ") || !e.target.closest || e.target.closest("#btn-wx, .qa-wrap")) return;
    const out = hasSignal() && e.target.closest("[data-out]");
    const id = !out && e.target.closest(".wx")?.querySelector("[data-wx]")?.dataset.wx;
    if (!out && !wxCards[id]) return;
    e.preventDefault();
    e.stopPropagation();
    if (out) window.open(out.dataset.out, "_blank", "noopener"); else openWx(id);
  };
  document.addEventListener("click", tapWx, true);
  document.addEventListener("keydown", tapWx, true);
  window.addEventListener("online", markLinks);
  window.addEventListener("offline", markLinks);

  // ---------- today's square: rest day or riding day ----------
  let restDlg = null;
  async function askRest() {
    // Left open past midnight: today is another day now.
    if (Geo.dateKey(Date.now(), S.tz) !== S.todayKey) { try { await load(); } catch (e) { /* asks about the day on screen */ } }
    if (!restDlg) {
      restDlg = document.createElement("dialog");
      restDlg.className = "rest-dlg";
      restDlg.setAttribute("aria-labelledby", "rest-h");
      restDlg.addEventListener("click", (e) => { if (e.target === restDlg || e.target.closest("[data-close]")) restDlg.close(); });
      document.body.appendChild(restDlg);
    }
    const key = S.todayKey, rest = restToday();
    let text, act = "";
    if (!ls.get("admin.pw")) text = 'To mark rest days, sign in on <a href="admin.html">Base Camp</a> on this device first.';
    else if (rest) { text = "Today is marked as a rest day, here and on your map."; act = "Riding today after all"; }
    else { text = "Take today off? Everyone who opens your map will see it's a rest day, and tomorrow's plan starts from where you are."; act = "Make today a rest day"; }
    restDlg.innerHTML = `<h2 id="rest-h">Today, ${keyLabel(key)}</h2><p>${text}</p>${tracked(key) ? `<p><a href="${esc(dayLink(key))}">See today on the map</a></p>` : ""}<p class="err" role="alert" hidden></p><div class="btns">${act ? `<button type="button" class="go">${act}</button>` : ""}<button type="button" data-close>${act ? "Cancel" : "Close"}</button></div>`;
    const go = restDlg.querySelector(".go");
    if (go) go.addEventListener("click", async () => {
      go.disabled = true;
      go.textContent = "Saving…";
      try { await saveRest(key, !rest); restDlg.close(); } catch (e) {
        const err = restDlg.querySelector(".err");
        err.innerHTML = e.html || "Couldn't save it. Check your signal and try again.";
        err.hidden = false;
        go.disabled = false;
        go.textContent = act;
      }
    });
    if (!restDlg.open) restDlg.showModal();
  }
  async function saveRest(key, on) {
    const id = encodeURIComponent(S.ride.id);
    const call = async (url, opts) => {
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout?.(20000), ...opts });
      if (res.status === 401) throw Object.assign(new Error("password"), { html: 'Sign in on <a href="admin.html">Base Camp</a> again, then try once more.' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    // The ride as it is now: another device may have changed it.
    const fresh = await call(`${API}/rides/${id}`);
    const ride = await call(`${API}/admin/rides/${id}`, { method: "PUT", headers: { Authorization: `Bearer ${ls.get("admin.pw")}`, "Content-Type": "application/json" }, body: JSON.stringify({ excluded: window.Progress.withRest(fresh, key, on) }) });
    if (window.Progress.restKeys(ride).includes(key) !== on) throw new Error("not kept");
    S.ride = { ...ride, status: S.ride.status };
    // The copy kept for no signal.
    try { (await caches.open(DATA)).put(`${API}/rides/${id}`, new Response(JSON.stringify(ride), { headers: { "Content-Type": "application/json", "x-saved-at": String(Date.now()) } })); } catch (e) { /* no Cache Storage */ }
    render(); loadWeather(); needsYou();
  }
  document.addEventListener("click", (e) => { if (e.target.closest("#btn-today")) { e.preventDefault(); e.stopPropagation(); askRest(); } }, true);

  // ---------- go ----------
  // The ride as saved on this phone, then the news.
  async function start() {
    net.savedOnly = true;
    try { await load(); } catch (e) { /* nothing saved yet, or not all of it */ }
    net.savedOnly = false;
    const savedAt = net.savedAt;
    net.savedAt = 0;
    try { await load(); } catch (e) {
      console.error(e);
      if (!net.shown) empty(`Something went wrong loading your ride (${esc(e.message)}).`);
      else { net.failed = true; net.savedAt = savedAt; setNet(); net.failed = false; needsYou(); }
    }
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
  setInterval(() => { if (document.visibilityState === "visible" && S.ride?.status === "live" && !net.offline && !writing()) load().catch(() => {}).then(() => net.offline && retry()); }, 5 * 60 * 1000);
  // Coming back to the page (or the app) refreshes it too, if it's been a while.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && S.ride?.status === "live" && !net.offline && !writing() && Date.now() - loadedAt > 60000) load().catch(() => {});
  });
  // ---------- a newer Ride Studio has arrived (sw-app.js) ----------
  // This page opened from its saved copy. The message comes once the newer page
  // and all its files are saved, and lists them: the same as this one's, and
  // there's nothing to say. A tap opens the newer one, which then says so.
  const FILES = "studio.files", TAPPED = "studio.update-tapped";
  // Asked when needed: the page's last scripts come after this one.
  const myFiles = () => [...document.querySelectorAll("script[src], link[rel=stylesheet]")].map((x) => x.src || x.href).filter((u) => u.startsWith(location.origin));
  const tapped = { // for this tab only, and only until it has opened again
    set(on) { try { if (on) sessionStorage.setItem(TAPPED, "1"); else sessionStorage.removeItem(TAPPED); } catch (e) { /* private mode */ } },
    get() { try { return !!sessionStorage.getItem(TAPPED); } catch (e) { return false; } },
  };
  function updateNote(text, act) {
    let b = $("studio-new");
    if (!b) { b = document.createElement("button"); b.id = "studio-new"; b.type = "button"; $("net").after(b); }
    b.className = act ? "" : "says";
    b.disabled = !act;
    b.textContent = text;
    b.onclick = act || null;
    return b;
  }
  function openUpdate() {
    updateNote("Loading the update…");
    tapped.set(true);
    setTimeout(() => { tapped.set(false); updateNote("The update couldn't load. Tap here to try again.", openUpdate); }, 15000); // still this page
    location.reload();
  }
  let fileFailed = false;
  window.addEventListener("error", (e) => { if (e.target.tagName === "SCRIPT" && e.target.src.startsWith(location.origin)) fileFailed = true; }, true);
  // Everything has loaded: is this another Ride Studio than last time?
  function afterUpdate() {
    const asked = tapped.get(), now = myFiles().join(" "), before = ls.get(FILES);
    tapped.set(false);
    if (fileFailed || (asked && now === before)) {
      if (asked) updateNote("The update couldn't load. Tap here to try again.", openUpdate);
      return;
    }
    ls.set(FILES, now);
    // No list from last time, but used before: that was a version without this note.
    if (now === before || !(before || usedBefore)) return;
    const b = updateNote("✅ Ride Studio is up to date");
    setTimeout(() => { if (b.classList.contains("says")) b.remove(); }, 10000);
  }
  const usedBefore = !!ls.get("studio.ver");
  if (document.readyState === "complete") afterUpdate(); else window.addEventListener("load", afterUpdate, { once: true });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data?.type !== "studio-updated" || e.data.files.every((u) => myFiles().includes(u))) return;
      const b = $("studio-new");
      if (!b || b.classList.contains("says") && !tapped.get()) updateNote("Ride Studio has an update. Tap here to load it.", openUpdate);
    });
    navigator.serviceWorker.startMessages();
  }
  window.__studio = S; // for debugging
  window.__studioMaps = MAPS;
  start();
})();
