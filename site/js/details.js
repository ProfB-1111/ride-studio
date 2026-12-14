/**
 * details.js — popup for a GPS dot (focused day, or picked on the profile):
 * time, elevation, speed + heading, distance ridden today and so far, stop
 * notes and any device message. Units follow the mi/km toggle (units.js).
 */
{
  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  let pingWindow = null;
  let shown = null; // { f, day } so a units change can refresh the open popup

  function heading(deg) {
    return COMPASS[Math.round(((((deg % 360) + 360) % 360) / 22.5)) % 16];
  }

  function noteFor(f, day) {
    const ev = f.properties.event || "";
    const isLast = day.pings[day.pings.length - 1] === f;
    if (/turned off/i.test(ev)) return isLast ? "Stopped here for the day" : "Tracking paused here";
    if (/turned on/i.test(ev)) return "Started riding here";
    return "";
  }

  function distAt(m) {
    const v = Units.dist(m);
    return `${v.toFixed(1)}`;
  }

  function pingContent(f, day) {
    const p = f.properties;
    const t = Date.parse(p.timestamp);
    const wrap = document.createElement("div");
    wrap.className = "ping-info";

    const head = document.createElement("div");
    head.className = "ping-head";
    head.style.setProperty("--day", day.color);
    head.textContent = `${Geo.clock(t, p.tz)} ${Geo.tzLabel(t, p.tz)} · ${dayLabel(day.key)}`;
    wrap.appendChild(head);

    const u = Units.distUnit();
    const rows = [];
    if (Number.isFinite(p.elevation)) rows.push(["Elevation", Units.fmtElev(p.elevation)]);
    if (Number.isFinite(p.velocity)) {
      rows.push(["Speed", p.velocity < 0.8 ? "Stopped" : `${Units.fmtSpeed(p.velocity)}${Number.isFinite(p.course) ? ` heading ${heading(p.course)}` : ""}`]);
    }
    if (Number.isFinite(p.dayMeters)) rows.push(["Today", `${u === "mi" ? "mile" : "km"} ${distAt(p.dayMeters)}`]);
    if (Number.isFinite(p.rideMeters)) rows.push(["Ridden so far", `${distAt(p.rideMeters)} ${u}`]);
    const dl = document.createElement("dl");
    rows.forEach(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    });
    wrap.appendChild(dl);

    const note = noteFor(f, day);
    if (note) {
      const n = document.createElement("p");
      n.className = "ping-note";
      n.textContent = note;
      wrap.appendChild(n);
    }
    if (p.text) {
      const m = document.createElement("p");
      m.className = "ping-msg";
      m.textContent = `“${p.text}”`;
      wrap.appendChild(m);
    }
    return wrap;
  }

  // Called by dots (day-view.js) and by the elevation profile (profile.js).
  window.showPingInfo = function (f, day) {
    if (!day) day = (window.tracker.days || []).find((d) => d.pings.includes(f));
    if (!day) return;
    const marker = window.tracker.dotByFeature?.get(f);
    if (!pingWindow) pingWindow = new google.maps.InfoWindow({ maxWidth: 260 });
    pingWindow.setContent(pingContent(f, day));
    window.Profile?.hold(); // the popup may pan the map; the profile shouldn't jump
    if (marker) pingWindow.open({ map: window.tracker.map, anchor: marker });
    else {
      pingWindow.setPosition({ lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] });
      pingWindow.open({ map: window.tracker.map });
    }
    shown = { f, day };
    window.Profile?.markPing(f);
  };

  // ← / → step through the selected day's dots.
  document.addEventListener(
    "keydown",
    (e) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
      const key = window.tracker.currentDayKey;
      const day = key && (window.tracker.days || []).find((d) => d.key === key);
      if (!day || !day.pings.length) return;
      const fwd = e.key === "ArrowRight";
      let i = shown && shown.day === day ? day.pings.indexOf(shown.f) : -1;
      i = i < 0 ? (fwd ? 0 : day.pings.length - 1) : i + (fwd ? 1 : -1);
      e.preventDefault();
      e.stopPropagation(); // the map would pan instead
      if (i < 0 || i >= day.pings.length) return;
      window.showPingInfo(day.pings[i], day);
    },
    true,
  );

  window.closePingInfo = function () {
    if (pingWindow) pingWindow.close();
    shown = null;
  };

  document.addEventListener("tracker:units-changed", () => {
    if (shown && pingWindow) pingWindow.setContent(pingContent(shown.f, shown.day));
  });
  document.addEventListener("tracker:day-selected", () => window.closePingInfo());
}
