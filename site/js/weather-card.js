/**
 * weather-card.js — the weather card's contents, shared by the live map
 * (weather.js) and Studio home (studio-home.js). Drawn from an Open-Meteo
 * forecast asked for with WeatherCard.VARS and timezone "auto". Styles:
 * css/weather-card.css; the box drawn into needs the class "wx-card".
 *
 *   WeatherCard.now(box, forecast, {at, stopped, from})   right now, the next 24 hours
 *   WeatherCard.day(box, key, [{title, forecast, ride, show}], {at})   one day, at one or more places
 *
 * ride, show: [first, last] hour, 0–23: the hours the summary is about, and the
 * ones in the band. The bands scroll sideways.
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
    ...code(d.hourly.weather_code[i0 + k], d.hourly.is_day[i0 + k]),
  }));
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

  function now(box, d, { at, stopped = false, from: start = 0 }) {
    const tz = d.timezone, c = d.current, h = d.hourly;
    const seen = code(c.weather_code, c.is_day);
    // From the current hour on; from the forecast's own hour if it doesn't reach that far.
    const hourAt = (ms) => h.time.findIndex((t) => toMs(d, t) >= ms - 30 * 60 * 1000);
    let nowMs = Math.max(start, toMs(d, c.time)), i0 = hourAt(nowMs);
    if (i0 < 0 || i0 + 6 > h.time.length) { nowMs = toMs(d, c.time); i0 = Math.max(0, hourAt(nowMs)); }
    const next = hoursOf(d, i0, 24);
    const day = Math.max(0, d.daily.time.indexOf(Geo.dateKey(nowMs, tz)));

    // tonight: from now until 8 am tomorrow (local)
    const tomorrow = d.daily.time[day + 1];
    const until = tomorrow ? toMs(d, `${tomorrow}T08:00`) : Infinity;
    const tonight = h.time.map((t, k) => ({ ms: toMs(d, t), temp: h.temperature_2m[k] })).filter((x) => x.ms >= nowMs && x.ms <= until);
    const localHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(nowMs));

    const rows = [
      ["Wind", `${wind(c.wind_speed_10m)} from ${from(c.wind_direction_10m)}, gusts ${wind(c.wind_gusts_10m)}`],
      ["Rain", c.precipitation > 0 ? `Raining now (${metric() ? `${c.precipitation} mm` : `${(c.precipitation / 25.4).toFixed(2)} in`} last hour)` : `${next[0]?.rain ?? 0}% chance this hour`],
      ["Today", `High ${deg(d.daily.temperature_2m_max[day])} · low ${deg(d.daily.temperature_2m_min[day])}`],
    ];
    if (tonight.length && (stopped || localHour >= 16)) rows.push(["Tonight", `Low ${temp(Math.min(...tonight.map((x) => x.temp)))}`]);
    rows.push(["Sunset", `${Geo.clock(toMs(d, d.daily.sunset[day]), tz)} · sunrise ${Geo.clock(toMs(d, d.daily.sunrise[tomorrow ? day + 1 : day]), tz)}`]);
    fill(box, [head(seen.icon, temp(c.temperature_2m), `${seen.label} · feels ${temp(c.apparent_temperature)}`), table(rows), strip(next, tz, "The next 24 hours"), foot(at, tz)]);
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
    all.forEach((p) => parts.push(el("div", "wx-place", p.title), strip(hoursOf(p.d, p.hour(p.show[0]), p.show[1] - p.show[0] + 1), p.d.timezone, p.title)));
    fill(box, [...parts, foot(at, first.d.timezone)]);
  }

  const HOURLY = "temperature_2m,precipitation_probability,weather_code,is_day";
  window.WeatherCard = {
    code, temp, deg, wind, from, now, day,
    VARS: {
      now: {
        current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,is_day",
        hourly: HOURLY,
        daily: "temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max",
        forecast_days: "3",
      },
      day: {
        hourly: `${HOURLY},apparent_temperature,wind_speed_10m,wind_direction_10m,wind_gusts_10m`,
        daily: "temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,sunrise,sunset",
      },
    },
    // Saved before this card existed: too little in it to draw one.
    canNow: (d) => !!(d?.current?.apparent_temperature != null && d.hourly?.is_day && d.daily?.sunset),
    canDay: (d) => !!(d?.hourly?.apparent_temperature && d.daily?.sunset),
  };
})();
