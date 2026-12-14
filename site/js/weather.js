/**
 * weather.js — weather at the rider's latest position (live rides only).
 *
 * A pill in the header ("⛅ 68°F · 9 mph NW") opens a card over the map:
 * conditions, feels-like, wind and gusts, rain chance, the next 6 hours,
 * today's high/low and sunset, and tonight's low once the rider has
 * stopped or it's evening. Data: Open-Meteo forecast API (free, no key;
 * CC BY 4.0, credited in the card). Refreshed when the position moves,
 * at most every 15 minutes, and every 30 minutes regardless.
 */
{
  const REFRESH_MS = 15 * 60 * 1000;
  const POLL_MS = 30 * 60 * 1000;
  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const W = { data: null, at: 0, pos: null, timer: null };
  const $ = (id) => document.getElementById(id);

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

  const temp = (c) => (Units.metric ? `${Math.round(c)}°C` : `${Math.round((c * 9) / 5 + 32)}°F`);
  const deg = (c) => (Units.metric ? `${Math.round(c)}°` : `${Math.round((c * 9) / 5 + 32)}°`);
  const wind = (kmh) => (Units.metric ? `${Math.round(kmh)} km/h` : `${Math.round(kmh * 0.621371)} mph`);
  const from = (d) => COMPASS[Math.round(((((d % 360) + 360) % 360) / 22.5)) % 16];

  function latestPing() {
    return sortedTrackFeatures(window.tracker.trackData?.features || []).at(-1) || null;
  }

  async function refresh(force) {
    const ride = window.tracker.ride;
    const last = latestPing();
    if (!ride || ride.status !== "live" || !last) return hide();
    const [lon, lat] = last.geometry.coordinates;
    const moved = !W.pos || Math.hypot((lon - W.pos[0]) * 80, (lat - W.pos[1]) * 111) > 5; // > ~5 km
    if (!force && W.data && !moved && Date.now() - W.at < REFRESH_MS) return render();

    const params = new URLSearchParams({
      latitude: lat.toFixed(4),
      longitude: lon.toFixed(4),
      current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,is_day",
      hourly: "temperature_2m,precipitation_probability,weather_code,is_day",
      daily: "temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max",
      timezone: "auto",
      forecast_days: "2",
    });
    try {
      const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
      if (!res.ok) throw new Error(`weather ${res.status}`);
      W.data = await res.json();
      W.at = Date.now();
      W.pos = [lon, lat];
      render();
    } catch (err) {
      console.error(err); // keep showing the previous forecast, if any
      if (W.data) render();
    }
  }

  function hide() {
    $("weather-pill").hidden = true;
    $("weather-card").hidden = true;
  }

  // Open-Meteo returns local wall-clock times plus the zone's UTC offset.
  function toMs(localIso) {
    return Date.parse(`${localIso}Z`) - W.data.utc_offset_seconds * 1000;
  }

  function render() {
    const d = W.data;
    if (!d) return;
    const tz = d.timezone;
    const c = d.current;
    const now = code(c.weather_code, c.is_day);

    const pill = $("weather-pill");
    pill.hidden = false;
    pill.textContent = `${now.icon} ${temp(c.temperature_2m)} · ${wind(c.wind_speed_10m)} ${from(c.wind_direction_10m)}`;
    pill.setAttribute("aria-label", `Weather at the latest position: ${now.label}, ${temp(c.temperature_2m)}. Show details`);

    // next 6 hours from the current hour
    const nowMs = toMs(c.time);
    const h = d.hourly;
    let i0 = h.time.findIndex((t) => toMs(t) >= nowMs - 30 * 60 * 1000);
    if (i0 < 0) i0 = 0;
    const next = h.time.slice(i0, i0 + 6).map((t, k) => ({
      ms: toMs(t),
      temp: h.temperature_2m[i0 + k],
      rain: h.precipitation_probability[i0 + k],
      ...code(h.weather_code[i0 + k], h.is_day[i0 + k]),
    }));

    // tonight: from now until 8 am tomorrow (local)
    const tomorrow8 = toMs(`${d.daily.time[1]}T08:00`);
    const tonight = h.time
      .map((t, k) => ({ ms: toMs(t), temp: h.temperature_2m[k] }))
      .filter((x) => x.ms >= nowMs && x.ms <= tomorrow8);
    const tonightLow = tonight.length ? Math.min(...tonight.map((x) => x.temp)) : null;
    const stopped = isTrackingOffEvent(latestPing());
    const localHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(nowMs));
    const showTonight = tonightLow != null && (stopped || localHour >= 16);

    const card = $("weather-card-body");
    card.innerHTML = "";
    const el = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    };

    const head = el("div", "wx-now");
    head.append(el("span", "wx-icon", now.icon));
    const headText = el("div");
    headText.append(el("div", "wx-temp", temp(c.temperature_2m)), el("div", "wx-label", `${now.label} · feels ${temp(c.apparent_temperature)}`));
    head.append(headText);
    card.append(head);

    const rows = [
      ["Wind", `${wind(c.wind_speed_10m)} from ${from(c.wind_direction_10m)}, gusts ${wind(c.wind_gusts_10m)}`],
      ["Rain", c.precipitation > 0 ? `Raining now (${Units.metric ? `${c.precipitation} mm` : `${(c.precipitation / 25.4).toFixed(2)} in`} last hour)` : `${next[0]?.rain ?? 0}% chance this hour`],
      ["Today", `High ${deg(d.daily.temperature_2m_max[0])} · low ${deg(d.daily.temperature_2m_min[0])}`],
      ["Sunset", `${Geo.clock(toMs(d.daily.sunset[0]), tz)} · sunrise ${Geo.clock(toMs(d.daily.sunrise[1]), tz)}`],
    ];
    if (showTonight) rows.splice(3, 0, ["Tonight", `Low ${temp(tonightLow)}`]);
    const dl = el("dl", "wx-rows");
    rows.forEach(([k, v]) => dl.append(el("dt", null, k), el("dd", null, v)));
    card.append(dl);

    const strip = el("div", "wx-hours");
    next.forEach((x) => {
      const cell = el("div", "wx-hour");
      cell.append(
        el("span", "wx-h-time", Geo.clock(x.ms, tz).replace(":00", "")),
        el("span", "wx-h-icon", x.icon),
        el("span", "wx-h-temp", deg(x.temp)),
        el("span", "wx-h-rain", x.rain ? `${x.rain}%` : ""),
      );
      strip.append(cell);
    });
    card.append(strip);

    const foot = el("p", "wx-foot", `Updated ${Geo.clock(W.at, tz)} · `);
    const a = el("a", null, "Weather data by Open-Meteo.com");
    a.href = "https://open-meteo.com/";
    a.target = "_blank";
    a.rel = "noopener";
    foot.append(a);
    card.append(foot);
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("weather-pill").addEventListener("click", () => {
      const card = $("weather-card");
      card.hidden = !card.hidden;
      if (!card.hidden) refresh(false);
    });
    $("weather-close").addEventListener("click", () => ($("weather-card").hidden = true));
  });

  document.addEventListener("tracker:data-loaded", () => {
    refresh(true);
    clearInterval(W.timer);
    if (window.tracker.ride?.status === "live") W.timer = setInterval(() => refresh(false), POLL_MS);
  });
  document.addEventListener("tracker:track-updated", () => refresh(false));
  document.addEventListener("tracker:units-changed", render);
}
