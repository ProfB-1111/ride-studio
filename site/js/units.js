/**
 * units.js — imperial / metric display, remembered per viewer.
 *
 * Everything is stored in metres and km/h (as Garmin sends it); only what's
 * shown changes. Toggling fires "tracker:units-changed" so lists, popups
 * and the profile redraw.
 */
(function () {
  const KEY = "rideTracker.units";
  let metric = false;
  try { metric = localStorage.getItem(KEY) === "metric"; } catch (e) { /* storage blocked */ }

  const Units = {
    get metric() { return metric; },
    set(isMetric) {
      metric = !!isMetric;
      try { localStorage.setItem(KEY, metric ? "metric" : "imperial"); } catch (e) { /* ignore */ }
      syncToggle();
      document.dispatchEvent(new CustomEvent("tracker:units-changed"));
    },
    // distance: metres → mi or km
    dist(m) { return metric ? m / 1000 : m / 1609.344; },
    distUnit() { return metric ? "km" : "mi"; },
    // "4.2 mi" under 10, "42 mi" above
    fmtDist(m, decimalsBelow10 = true) {
      const v = Units.dist(m);
      return `${decimalsBelow10 && v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("en-US")} ${Units.distUnit()}`;
    },
    // elevation: metres → ft or m
    elev(m) { return metric ? m : m * 3.28084; },
    elevUnit() { return metric ? "m" : "ft"; },
    fmtElev(m) { return `${(Math.round(Units.elev(m)) || 0).toLocaleString("en-US")} ${Units.elevUnit()}`; },
    // speed: km/h → mph or km/h
    fmtSpeed(kmh) { return metric ? `${kmh.toFixed(1)} km/h` : `${(kmh * 0.621371).toFixed(1)} mph`; },
  };

  function syncToggle() {
    document.querySelectorAll("[data-units]").forEach((b) => {
      const on = (b.dataset.units === "metric") === metric;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll("[data-units]").forEach((b) =>
      b.addEventListener("click", () => Units.set(b.dataset.units === "metric")),
    );
    syncToggle();
  });

  // First day of the week for this phone's language and region (0 = Sunday …
  // 6 = Saturday): Intl's week info where the browser has it, else a short
  // list of regions that start on Sunday, Saturday or Friday; Monday otherwise.
  Units.weekStartAuto = function () {
    const lang = (navigator.languages && navigator.languages[0]) || navigator.language || "en-US";
    try {
      const loc = new Intl.Locale(lang);
      const info = typeof loc.getWeekInfo === "function" ? loc.getWeekInfo() : loc.weekInfo;
      if (info && info.firstDay) return info.firstDay % 7;
    } catch (e) { /* older browser */ }
    const region = (lang.split(/[-_]/)[1] || "").toUpperCase();
    if (/^(US|CA|MX|BR|JP|KR|TW|HK|IL|PH|IN|ZA|SA|PE|CO|VE|GT|HN|SV|NI|PA|DO|PR|BZ|BS|JM|TT|KE|ET|ZW|TH|ID|PK|BD|NP|KH|LA|MM|MO|SG|YE|BT|BW|MZ|MT|PY|AS|GU|UM|VI|WS|AG|DM|LK)$/.test(region)) return 0;
    if (/^(AE|AF|BH|DJ|DZ|EG|IQ|IR|JO|KW|LY|OM|QA|SD|SY)$/.test(region)) return 6;
    if (region === "MV") return 5;
    return 1;
  };

  window.Units = Units;
})();
