/**
 * zoom-controls.js
 *
 * Wires up the "Whole route" and "Latest position" buttons.
 * "Whole route" also clears a focused day. Day zoom lives in day-view.js.
 */

// "Latest position": the last few dots fill most of the elevation profile and
// the planned route coming up the rest, and the map fits that same stretch.
// Fast riding spreads the dots, so the view widens; at a stop they pile up,
// so it closes in on the rider.
const LATEST_DOTS = 3;
const LATEST_AHEAD = 0.2;     // share of the profile for the route ahead
const LATEST_MIN_M = 300;     // shortest stretch the profile shows
const LATEST_MAX_ZOOM = 17;   // streets and buildings, still with names around

function showLatest() {
  const { map, days, ride, trackData } = window.tracker;
  const pings = map && days ? sortedTrackFeatures(trackData?.features || []) : [];
  if (!pings.length) return;
  const last = pings[pings.length - 1];

  // Back to the third-last dot, but not across a car, bus, train or ferry hop.
  const hop = Math.max(-Infinity, ...(days.teleports || []).map((t) => t.toT));
  const dots = pings.slice(-LATEST_DOTS).filter((p) => Date.parse(p.properties.timestamp) >= hop);
  const since = Date.parse((dots[0] || last).properties.timestamp);
  const ridden = (days.ridden || []).filter((p) => p.t >= since);
  const end = ridden.length ? ridden[ridden.length - 1].m : 0;
  const share = LATEST_AHEAD / (1 - LATEST_AHEAD);
  const behind = Math.max(LATEST_MIN_M * (1 - LATEST_AHEAD), ridden.length ? end - ridden[0].m : 0);
  const ahead = behind * share;

  // A day picked earlier would fade the newest line.
  const sel = window.tracker.currentDayKey;
  if (sel && ridden.length && sel !== ridden[ridden.length - 1].key) window.tracker.clearDaySelection?.();

  const here = ridden.length ? ridden[ridden.length - 1].c : last.geometry.coordinates;
  const kx = 111320 * Math.cos((here[1] * Math.PI) / 180);
  const near = (c) => Math.hypot((c[0] - here[0]) * kx, (c[1] - here[1]) * 110540) <= ahead + 100; // off on a detour: leave the route out
  const next = ride.status === "archived" ? [] : routeAhead(days, ahead).filter(near);
  const bounds = new google.maps.LatLngBounds();
  [...dots.map((p) => p.geometry.coordinates), ...ridden.map((p) => p.c), here, ...next].forEach((c) => bounds.extend({ lat: c[1], lng: c[0] }));
  window.tracker.showOnProfile?.(end - behind, end + ahead);
  fitBoundsClamped(map, bounds, LATEST_MAX_ZOOM);
}

document.addEventListener("DOMContentLoaded", () => {
  const fitRouteBtn = document.getElementById("btn-fit-route");
  const fitTodayBtn = document.getElementById("btn-fit-today");

  fitRouteBtn.addEventListener("click", () => {
    const { map, routeData, trackData } = window.tracker;
    if (!map) return;
    window.tracker.clearDaySelection?.();

    const { bounds, hasPoints } = boundsFromRouteAndTrack(routeData, trackData);
    if (hasPoints) fitBoundsClamped(map, bounds, 15);
  });

  fitTodayBtn.addEventListener("click", showLatest);
});
