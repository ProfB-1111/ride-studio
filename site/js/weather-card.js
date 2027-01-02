/**
 * weather-card.js — the weather card's contents, shared by the live map
 * (weather.js), Studio home (studio-home.js) and the planner (plan/weather.js). Drawn from an Open-Meteo
 * forecast asked for with WeatherCard.VARS and timezone "auto". Styles:
 * css/weather-card.css; the box drawn into needs the class "wx-card".
 *
 *   WeatherCard.now(box, forecast, {at, stopped, from})   right now, the next 24 hours
 *       and with title, later: {title, forecast}   the later hours at another place
 *   WeatherCard.ahead(forecast, later forecast, ms)   the rest of the day in short, for Studio's box
 *   WeatherCard.local({lat, lon}, tz)   {name, url, tip}: the official weather service there
 *   WeatherCard.day(box, key, [{title, forecast, ride, show}], {at})   one day, at one or more places
 *
 * ride, show: [first, last] hour, 0–23: the hours the summary is about, and the
 * ones in the band. The bands scroll sideways. from (ms) in a place: its band
 * starts at that hour instead, if that is earlier (at camp: now, the evening before).
 * at: when the forecast came in. from: start the hours here instead of when
 * the forecast was made (an older, saved one).
 */
(() => {
  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

  // WMO weather code → [label, day icon, night icon]
  const CODES = {
    0: ["Clear", "☀️", "🌙"], 1: ["Mostly clear", "🌤️", "🌙"], 2: ["Partly cloudy", "⛅", "☁️"], 3: ["Overcast", "☁️", "☁️"],
    45: ["Fog", "🌫️", "🌫️"], 48: ["Freezing fog", "🌫️", "🌫️"],
    51: ["Light drizzle", "🌦️", "🌧️"], 53: ["Drizzle", "🌦️", "🌧️"], 55: ["Heavy drizzle", "🌧️", "🌧️"],
    56: ["Freezing drizzle", "🌧️", "🌧️"], 57: ["Freezing drizzle", "🌧️", "🌧️"],
    61: ["Light rain", "🌦️", "🌧️"], 63: ["Rain", "🌧️", "🌧️"], 65: ["Heavy rain", "🌧️", "🌧️"],
    66: ["Freezing rain", "🌧️", "🌧️"], 67: ["Freezing rain", "🌧️", "🌧️"],
    71: ["Light snow", "🌨️", "🌨️"], 73: ["Snow", "🌨️", "🌨️"], 75: ["Heavy snow", "❄️", "❄️"], 77: ["Snow grains", "🌨️", "🌨️"],
    80: ["Rain showers", "🌦️", "🌧️"], 81: ["Rain showers", "🌧️", "🌧️"], 82: ["Violent showers", "⛈️", "⛈️"],
    85: ["Snow showers", "🌨️", "🌨️"], 86: ["Snow showers", "🌨️", "🌨️"],
    95: ["Thunderstorm", "⛈️", "⛈️"], 96: ["Thunderstorm, hail", "⛈️", "⛈️"], 99: ["Thunderstorm, hail", "⛈️", "⛈️"],
  };
  const code = (c, isDay = 1) => {
    const e = CODES[c] || ["—", "🌡️", "🌡️"];
    return { label: e[0], icon: isDay ? e[1] : e[2] };
  };

  const metric = () => window.Units.metric;
  const temp = (c) => (metric() ? `${Math.round(c)}°C` : `${Math.round((c * 9) / 5 + 32)}°F`);
  const deg = (c) => (metric() ? `${Math.round(c)}°` : `${Math.round((c * 9) / 5 + 32)}°`);
  const wind = (kmh) => (metric() ? `${Math.round(kmh)} km/h` : `${Math.round(kmh * 0.621371)} mph`);
  const from = (d) => COMPASS[Math.round(((((d % 360) + 360) % 360) / 22.5)) % 16];

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  // Open-Meteo returns local wall-clock times plus the zone's UTC offset.
  const toMs = (d, localIso) => Date.parse(`${localIso}Z`) - d.utc_offset_seconds * 1000;

  function head(icon, big, label) {
    const h = el("div", "wx-now"), t = el("div");
    t.append(el("div", "wx-temp", big), el("div", "wx-label", label));
    h.append(el("span", "wx-icon", icon), t);
    return h;
  }
  function table(rows) {
    const dl = el("dl", "wx-rows");
    rows.forEach(([k, v]) => dl.append(el("dt", null, k), el("dd", null, v)));
    return dl;
  }
  // n hours from the i0th on.
  const hoursOf = (d, i0, n) => d.hourly.time.slice(i0, i0 + n).map((t, k) => ({
    ms: toMs(d, t),
    temp: d.hourly.temperature_2m[i0 + k],
    rain: d.hourly.precipitation_probability[i0 + k],
    wind: d.hourly.wind_speed_10m?.[i0 + k], // not in forecasts saved before the band showed wind
    dir: d.hourly.wind_direction_10m?.[i0 + k],
    sky: d.hourly.weather_code[i0 + k],
    ...code(d.hourly.weather_code[i0 + k], d.hourly.is_day[i0 + k]),
  }));
  // An arrow the way the wind blows, and its speed.
  function windCell(x) {
    const w = el("span", "wx-h-wind");
    const calm = parseInt(wind(x.wind), 10) === 0;
    if (!calm) w.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true" style="transform: rotate(${Math.round(x.dir + 180) % 360}deg)"><path d="M8 14V3M3.8 7.2 8 3l4.2 4.2"/></svg>`;
    w.append(el("span", null, wind(x.wind)));
    if (!calm) w.append(el("span", "wx-sr", ` from ${from(x.dir)}`));
    w.title = calm ? "No wind" : `Wind ${wind(x.wind)} from ${from(x.dir)}`;
    return w;
  }
  function strip(hours, tz, label) {
    const s = el("div", "wx-hours");
    s.tabIndex = 0; // arrow keys scroll it
    s.setAttribute("role", "group");
    s.setAttribute("aria-label", label);
    hours.forEach((x) => {
      const cell = el("div", "wx-hour");
      cell.append(
        el("span", "wx-h-time", Geo.clock(x.ms, tz).replace(":00", "")),
        el("span", "wx-h-icon", x.icon),
        el("span", "wx-h-temp", deg(x.temp)),
        el("span", "wx-h-rain", x.rain ? `${x.rain}%` : ""),
      );
      if (x.wind != null && x.dir != null) cell.append(windCell(x));
      s.append(cell);
    });
    return s;
  }
  // New contents; the bands stay where they were scrolled to.
  function fill(box, parts) {
    const was = [...box.querySelectorAll(".wx-hours")].map((s) => s.scrollLeft);
    box.replaceChildren(...parts);
    box.querySelectorAll(".wx-hours").forEach((s, i) => { if (was[i]) s.scrollLeft = was[i]; });
  }
  function foot(at, tz) {
    const old = Geo.dateKey(at, tz) !== Geo.dateKey(Date.now(), tz);
    const day = old ? `${new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: tz })}, ` : "";
    const f = el("p", "wx-foot", `Updated ${day}${Geo.clock(at, tz)} · `);
    const a = el("a", null, "Weather data by Open-Meteo.com");
    a.href = "https://open-meteo.com/";
    a.target = "_blank";
    a.rel = "noopener";
    f.append(a);
    return f;
  }

  const localHour = (ms, tz) => Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(ms));
  const hourAt = (d, ms) => d.hourly.time.findIndex((t) => toMs(d, t) >= ms - 30 * 60 * 1000);
  // The hour the place changes from "now" to "later on": 1 PM, as on
  // tomorrow's card, and from noon on three hours ahead.
  const turnAt = (hourMs, tz) => { const h = localHour(hourMs, tz); return hourMs + (h < 12 ? 13 - h : 3) * 3600e3; };

  // From the hour at ms: { hour, later: {name, …}, sky, rain, lo, hi }, or null
  // when the forecast doesn't reach that far.
  function ahead(d, d2, ms) {
    const tz = d.timezone, i0 = hourAt(d, ms);
    const day = d.daily.time.indexOf(Geo.dateKey(ms, tz)), day2 = d2.daily.time.indexOf(Geo.dateKey(ms, tz));
    if (i0 < 0 || day < 0 || day2 < 0) return null;
    const hourMs = toMs(d, d.hourly.time[i0]), turn = turnAt(hourMs, tz), h = localHour(hourMs, tz);
    const thenMs = h < 12 ? hourMs + (15 - h) * 3600e3 : turn, i2 = hourAt(d2, thenMs), j = hourAt(d2, turn);
    if (i2 < 0 || j < 0 || !d.hourly.wind_speed_10m || !d2.hourly.wind_speed_10m) return null;
    const midnight = hourMs + (24 - h) * 3600e3;
    const rest = [...hoursOf(d, i0, (turn - hourMs) / 3600e3), ...hoursOf(d2, j, Math.max(1, (midnight - turn) / 3600e3))];
    const th = localHour(thenMs, tz);
    return {
      hour: hoursOf(d, i0, 1)[0],
      later: { ...hoursOf(d2, i2, 1)[0], name: th >= 12 && th < 17 ? "Afternoon" : th >= 17 && th < 21 ? "Evening" : "Tonight" },
      sky: Math.max(...rest.map((x) => x.sky)),
      rain: Math.max(...rest.map((x) => x.rain ?? 0)),
      lo: Math.min(d.daily.temperature_2m_min[day], d2.daily.temperature_2m_min[day2]),
      hi: Math.max(d.daily.temperature_2m_max[day], d2.daily.temperature_2m_max[day2]),
    };
  }

  function now(box, d, { at, stopped = false, from: start = 0, title = "", later = null }) {
    const tz = d.timezone, c = d.current, h = d.hourly;
    const seen = code(c.weather_code, c.is_day);
    // From the current hour on; from the forecast's own hour if it doesn't reach that far.
    let nowMs = Math.max(start, toMs(d, c.time)), i0 = hourAt(d, nowMs);
    if (i0 < 0 || i0 + 6 > h.time.length) { nowMs = toMs(d, c.time); i0 = Math.max(0, hourAt(d, nowMs)); }
    const next = hoursOf(d, i0, 24);
    const day = Math.max(0, d.daily.time.indexOf(Geo.dateKey(nowMs, tz)));
    // Where the day ends, for tonight and the later hours.
    const e = later?.forecast || d, eh = e.hourly;
    const turn = turnAt(next[0].ms, tz), j = later ? hourAt(e, turn) : -1;
    const lows = [d, e].map((x) => x.daily.temperature_2m_min[day] ?? Infinity), highs = [d, e].map((x) => x.daily.temperature_2m_max[day] ?? -Infinity);

    // tonight: from now until 8 am tomorrow (local)
    const tomorrow = d.daily.time[day + 1];
    const until = tomorrow ? toMs(d, `${tomorrow}T08:00`) : Infinity;
    const tonight = eh.time.map((t, k) => ({ ms: toMs(e, t), temp: eh.temperature_2m[k] })).filter((x) => x.ms >= nowMs && x.ms <= until);

    const rows = [
      ["Wind", `${wind(c.wind_speed_10m)} from ${from(c.wind_direction_10m)}, gusts ${wind(c.wind_gusts_10m)}`],
      ["Rain", c.precipitation > 0 ? `Raining now (${metric() ? `${c.precipitation} mm` : `${(c.precipitation / 25.4).toFixed(2)} in`} last hour)` : `${next[0]?.rain ?? 0}% chance this hour`],
      ["Today", `High ${deg(Math.max(...highs))} · low ${deg(Math.min(...lows))}`],
    ];
    if (tonight.length && (stopped || localHour(nowMs, tz) >= 16)) rows.push(["Tonight", `Low ${temp(Math.min(...tonight.map((x) => x.temp)))}`]);
    rows.push(["Sunset", `${Geo.clock(toMs(d, d.daily.sunset[day]), tz)} · sunrise ${Geo.clock(toMs(d, d.daily.sunrise[tomorrow ? day + 1 : day]), tz)}`]);
    const n = (turn - next[0].ms) / 3600e3;
    const bands = j < 0 ? [strip(next, tz, "The next 24 hours")] : [
      el("div", "wx-place", title), strip(next.slice(0, n), tz, title),
      el("div", "wx-place", later.title), strip(hoursOf(e, j, 24 - n), tz, later.title),
    ];
    fill(box, [head(seen.icon, temp(c.temperature_2m), `${seen.label} · feels ${temp(c.apparent_temperature)}`), table(rows), ...bands, foot(at, tz)]);
  }

  function day(box, key, places, { at }) {
    const all = places.map((p) => {
      const d = p.forecast, di = d.daily.time.indexOf(key);
      const hour = (h) => d.hourly.time.indexOf(`${key}T${String(h).padStart(2, "0")}:00`);
      const of = (k) => d.hourly[k].slice(hour(p.ride[0]), hour(p.ride[1]) + 1);
      return { ...p, d, di, hour, of };
    });
    const flat = (k) => all.flatMap((p) => p.of(k));
    const daily = (k) => all.map((p) => p.d.daily[k]?.[p.di] ?? 0);
    const first = all[0], last = all.at(-1);
    const sky = code(Math.max(...daily("weather_code")));
    const winds = flat("wind_speed_10m"), top = winds.indexOf(Math.max(...winds));
    const feels = flat("apparent_temperature");
    const parts = [
      head(sky.icon, `${deg(Math.min(...daily("temperature_2m_min")))}–${temp(Math.max(...daily("temperature_2m_max")))}`, sky.label),
      table([
        ["Feels like", `${deg(Math.min(...feels))} to ${temp(Math.max(...feels))} while riding`],
        ["Wind", `Up to ${wind(winds[top])} from ${from(flat("wind_direction_10m")[top])}, gusts ${wind(Math.max(...flat("wind_gusts_10m")))}`],
        ["Rain", `${Math.max(...daily("precipitation_probability_max"))}% chance`],
        ["Sunrise", `${Geo.clock(toMs(first.d, first.d.daily.sunrise[first.di]), first.d.timezone)} · sunset ${Geo.clock(toMs(last.d, last.d.daily.sunset[last.di]), last.d.timezone)}`],
      ]),
    ];
    const band = (p) => {
      const last = p.hour(p.show[1]), i = p.from ? hourAt(p.d, p.from) : -1, first = i >= 0 ? Math.min(i, p.hour(p.show[0])) : p.hour(p.show[0]);
      return hoursOf(p.d, first, last - first + 1);
    };
    all.forEach((p) => parts.push(el("div", "wx-place", p.title), strip(band(p), p.d.timezone, p.title)));
    fill(box, [...parts, foot(at, first.d.timezone)]);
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
  function local(p, tz) {
    const c = country(tz), [name, url] = LOCAL[c] || ["WMO world warnings", "https://severeweather.wmo.int/"];
    return { name, url: typeof url === "function" ? url(p) : url, tip: LOCAL[c] ? "The official weather service here" : "Official weather warnings from around the world" };
  }

  const HOURLY = "temperature_2m,precipitation_probability,weather_code,is_day,wind_speed_10m,wind_direction_10m";
  window.WeatherCard = {
    code, temp, deg, wind, from, now, ahead, day, local,
    VARS: {
      now: {
        current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,is_day",
        hourly: HOURLY,
        daily: "temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max",
        forecast_days: "3",
      },
      day: {
        hourly: `${HOURLY},apparent_temperature,wind_gusts_10m`,
        daily: "temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,sunrise,sunset",
      },
    },
    // Saved before this card existed: too little in it to draw one.
    canNow: (d) => !!(d?.current?.apparent_temperature != null && d.hourly?.is_day && d.daily?.sunset),
    canDay: (d) => !!(d?.hourly?.apparent_temperature && d.daily?.sunset),
  };
})();
