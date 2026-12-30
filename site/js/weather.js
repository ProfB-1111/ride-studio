/**
 * weather.js — weather at the rider's latest position (live rides only).
 *
 * A pill in the header ("⛅ 68°F · 9 mph NW") opens a card over the map:
 * conditions, feels-like, wind and gusts, rain chance, the next 6 hours,
 * today's high/low and sunset, and tonight's low once the rider has
 * stopped or it's evening. Data: Open-Meteo forecast API (free, no key;
 * CC BY 4.0, credited in the card). Refreshed when the position moves,
 * at most every 15 minutes, and every 30 minutes regardless. The card itself
 * is drawn by weather-card.js, shared with Studio home.
 */
{
  const REFRESH_MS = 15 * 60 * 1000;
  const POLL_MS = 30 * 60 * 1000;
  const W = { data: null, at: 0, pos: null, timer: null };
  const $ = (id) => document.getElementById(id);

  const { code, temp, wind, from } = window.WeatherCard;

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
      timezone: "auto",
      ...window.WeatherCard.VARS.now,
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

  function render() {
    const d = W.data;
    if (!d) return;
    const c = d.current;
    const now = code(c.weather_code, c.is_day);

    const pill = $("weather-pill");
    pill.hidden = false;
    pill.textContent = `${now.icon} ${temp(c.temperature_2m)} · ${wind(c.wind_speed_10m)} ${from(c.wind_direction_10m)}`;
    pill.setAttribute("aria-label", `Weather at the latest position: ${now.label}, ${temp(c.temperature_2m)}. Show details`);

    window.WeatherCard.now($("weather-card-body"), d, { at: W.at, stopped: isTrackingOffEvent(latestPing()) });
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
