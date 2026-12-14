/**
 * zoom-controls.js
 *
 * Wires up the "Whole route" and "Latest position" buttons.
 * "Whole route" also clears a focused day. Day zoom lives in day-view.js.
 */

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

  fitTodayBtn.addEventListener("click", () => {
    const { map, latestMarker } = window.tracker;
    if (!map || !latestMarker) return;
    map.setCenter(latestMarker.getPosition());
    map.setZoom(12);
  });
});
