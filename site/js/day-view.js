/**
 * day-view.js
 *
 * Draws the ride's progress over the planned route, one colour per day
 * (see progress.js). Tap a coloured line or a day in the list to focus on
 * that day: its GPS pings show as dots, other days fade, the map zooms in.
 * "Whole route" (zoom-controls.js) clears the focus.
 */

const CASING = { strokeColor: "#ffffff", strokeOpacity: 0.85, strokeWeight: 8 };
const FADED_OPACITY = 0.3;

function localDateKey(utcMs, tz) {
  return Geo.dateKey(typeof utcMs === "number" ? utcMs : Date.parse(utcMs), tz);
}

function dayLabel(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(Date.UTC(y, m - 1, d));
}

function fmtDist(meters) {
  return Units.fmtDist(meters);
}

// The start chosen on the admin page, if it's still a main route.
function rideStart() {
  const s = window.tracker.ride?.start;
  const r = s && (window.tracker.ride?.routes || []).find((x) => x.id === s.route && x.role === "main");
  return r ? { features: r.data.features, reverse: !!s.reverse } : null;
}

function mainRouteFeatures() {
  return (window.tracker.ride?.routes || [])
    .filter((r) => r.role === "main")
    .flatMap((r) => r.data.features);
}

// ---------- build + draw ----------

function buildDays() {
  const pings = sortedTrackFeatures(window.tracker.trackData.features);
  const days = Progress.build(pings, mainRouteFeatures(), splitIntoTrackSegments, window.tracker.trail, rideStart());
  // Days that only have photos (tracker off) still get a list entry.
  (window.tracker.photoDayKeys || []).forEach((k) => {
    if (!days.some((d) => d.key === k)) days.push({ key: k, color: "#888888", pings: [], paths: [], meters: 0 });
  });
  days.sort((a, b) => a.key.localeCompare(b.key));
  window.tracker.days = days;
  window.tracker.dayGroups = Object.fromEntries(days.map((d) => [d.key, d.pings]));
  return days;
}

function clearDayDrawing() {
  (window.tracker.teleportObjs || []).forEach((o) => o.obj.setMap(null));
  window.tracker.teleportObjs = [];
  (window.tracker.dayLines || []).forEach((l) => l.line.setMap(null));
  (window.tracker.dayDots || []).forEach((m) => m.setMap(null));
  (window.tracker.campObjs || []).forEach((o) => o.marker.setMap(null));
  window.tracker.campObjs = [];
  window.tracker.dayLines = [];
  window.tracker.dayDots = [];
}

function drawDays() {
  clearDayDrawing();
  const map = window.tracker.map;
  window.tracker.days.forEach((day) => {
    day.paths.forEach((p) => {
      const path = p.coords.map((c) => ({ lat: c[1], lng: c[0] }));
      const casing = new google.maps.Polyline({ path, ...CASING, zIndex: 3, map });
      const line = new google.maps.Polyline({ path, strokeColor: day.color, strokeOpacity: 1, strokeWeight: 4.5, zIndex: 4, map });
      [casing, line].forEach((l) => l.addListener("click", () => selectDay(day.key, true)));
      window.tracker.dayLines.push({ line: casing, day: day.key, casing: true, recorded: p.recorded });
      window.tracker.dayLines.push({ line, day: day.key, casing: false, recorded: p.recorded });
    });
  });
  drawTeleports(map);
  drawCamps(map);
  applyFocus();
}

// ---------- camps: where tracking was turned off for the day ----------
// A tent goes where "Tracking turned off from device" was sent, and only if it
// is the day's last word: turning tracking back on and moving off takes the
// tent away until the next "off" that day (a message sent from the same spot
// doesn't). Nights are numbered in order.

const CAMP_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#2f5d3a" stroke="#ffffff" stroke-width="2"/><path d="M5 17.5 12 6l7 11.5z" fill="#f4b942" stroke="#ffffff" stroke-width="1.2" stroke-linejoin="round"/><path d="M12 9.5 9.6 17.5h4.8z" fill="#2f5d3a"/></svg>';
const CAMP_URL = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(CAMP_SVG)}`;
const CAMP_STAY_M = 300; // later pings this close still count as "at camp"
let campWindow = null;

function campsOf(days) {
  const out = [];
  days.forEach((day) => {
    const pings = day.pings || [];
    let off = -1;
    pings.forEach((p, i) => { if (isTrackingOffEvent(p)) off = i; });
    if (off < 0) return;
    const at = pings[off].geometry.coordinates;
    const near = (p) => {
      const c = p.geometry.coordinates, k = Math.cos((at[1] * Math.PI) / 180);
      return Math.hypot((c[0] - at[0]) * 111320 * k, (c[1] - at[1]) * 110540) <= CAMP_STAY_M;
    };
    if (pings.slice(off + 1).some((p) => !near(p) || /turned on/i.test(p.properties.event || ""))) return;
    out.push({ day, ping: pings[off] });
  });
  out.forEach((c, i) => (c.night = i + 1));
  return out;
}

function campContent(c) {
  const wrap = document.createElement("div");
  wrap.className = "teleport-info";
  const h = document.createElement("div");
  h.className = "teleport-title";
  h.textContent = `Camp · night ${c.night}`;
  const ms = Date.parse(c.ping.properties.timestamp), tz = c.ping.properties.tz;
  const p1 = document.createElement("div");
  p1.textContent = `${dayLabel(c.day.key)} · tracking off at ${Geo.clock(ms, tz)} ${Geo.tzLabel(ms, tz)}`;
  wrap.append(h, p1);
  if (Number.isFinite(c.ping.properties.elevation)) {
    const p2 = document.createElement("div");
    p2.className = "teleport-note";
    p2.textContent = `Elevation ${Units.fmtElev(c.ping.properties.elevation)}`;
    wrap.appendChild(p2);
  }
  return wrap;
}

function drawCamps(map) {
  const camps = campsOf(window.tracker.days);
  window.tracker.camps = camps;
  const legend = document.getElementById("legend-camp");
  if (legend) legend.hidden = !camps.length;
  camps.forEach((c) => {
    const [lon, lat] = c.ping.geometry.coordinates;
    const marker = new google.maps.Marker({
      position: { lat, lng: lon },
      map,
      zIndex: 17,
      title: `Camp, night ${c.night}`,
      icon: { url: CAMP_URL, scaledSize: new google.maps.Size(30, 30), anchor: new google.maps.Point(15, 15) },
    });
    marker.addListener("click", () => {
      if (!campWindow) campWindow = new google.maps.InfoWindow({ maxWidth: 260 });
      campWindow.setContent(campContent(c));
      campWindow.open({ map, anchor: marker });
    });
    window.tracker.campObjs.push({ marker, day: c.day.key });
  });
}

// ---------- teleports (car / bus / train between two stretches of riding) ----------

const PORTAL_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24">' +
  '<defs><radialGradient id="p"><stop offset="0" stop-color="#ffffff"/><stop offset="0.4" stop-color="#7ee8fa"/><stop offset="1" stop-color="#7b2ff7"/></radialGradient></defs>' +
  '<circle cx="12" cy="12" r="10.5" fill="url(#p)" stroke="#ffffff" stroke-width="2"/>' +
  '<path d="M12 12a1.4 1.4 0 0 1 2.8 0a2.8 2.8 0 0 1-5.6 0a4.2 4.2 0 0 1 8.4 0a5.6 5.6 0 0 1-11.2 0" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round"/></svg>';
const PORTAL_URL = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(PORTAL_SVG)}`;
let teleportWindow = null;

function teleportContent(t) {
  const wrap = document.createElement("div");
  wrap.className = "teleport-info";
  const h = document.createElement("div");
  h.className = "teleport-title";
  h.textContent = `✨ Teleported ≈ ${Units.fmtDist(t.meters)}`;
  const when = (ms, tz) => `${dayLabel(Geo.dateKey(ms, tz)).replace(/^\w+, /, "")} ${Geo.clock(ms, tz)} ${Geo.tzLabel(ms, tz)}`;
  const p1 = document.createElement("div");
  p1.textContent = `${when(t.fromT, t.fromTz)} → ${when(t.toT, t.toTz)}`;
  const p2 = document.createElement("div");
  p2.className = "teleport-note";
  p2.textContent = "By car, bus, train (or a very fast bike). These miles aren't counted as ridden.";
  wrap.append(h, p1, p2);
  return wrap;
}

function drawTeleports(map) {
  const list = window.tracker.days.teleports || [];
  const legend = document.getElementById("legend-teleport");
  if (legend) legend.hidden = !list.length;
  list.forEach((t) => {
    const ll = (c) => ({ lat: c[1], lng: c[0] });
    const line = new google.maps.Polyline({
      path: [ll(t.from), ll(t.to)],
      geodesic: true,
      strokeOpacity: 0,
      zIndex: 5,
      icons: [{
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 2.6, fillColor: "#ffffff", fillOpacity: 1, strokeColor: "#7b2ff7", strokeWeight: 1.6 },
        offset: "0",
        repeat: "13px",
      }],
      map,
    });
    const open = (anchor) => {
      if (!teleportWindow) teleportWindow = new google.maps.InfoWindow({ maxWidth: 280 });
      teleportWindow.setContent(teleportContent(t));
      teleportWindow.open({ map, anchor });
    };
    const ends = [t.from, t.to].map((c, i) => {
      const m = new google.maps.Marker({
        position: ll(c),
        map,
        zIndex: 18,
        title: i ? "Teleport arrival" : "Teleport departure",
        icon: { url: PORTAL_URL, scaledSize: new google.maps.Size(30, 30), anchor: new google.maps.Point(15, 15) },
      });
      m.addListener("click", () => open(m));
      return m;
    });
    line.addListener("click", () => open(ends[1]));
    window.tracker.teleportObjs.push({ obj: line, t }, { obj: ends[0], t }, { obj: ends[1], t });
  });
}

// Fades other days. In a focused day the actual GPS pings are shown as dots;
// straight dot-to-dot lines are drawn thinner, a recorded device track full width.
function applyFocus() {
  const focus = window.tracker.currentDayKey;
  const map = window.tracker.map;
  (window.tracker.dayDots || []).forEach((m) => m.setMap(null));
  window.tracker.dayDots = [];

  window.tracker.dayLines.forEach(({ line, day, casing, recorded }) => {
    const isFocus = day === focus;
    const thin = isFocus && !recorded;
    line.setOptions({
      strokeOpacity: !focus || isFocus ? (casing ? 0.85 : 1) : casing ? 0.2 : FADED_OPACITY,
      strokeWeight: casing ? (thin ? 6 : isFocus ? 10 : 8) : thin ? 3 : isFocus ? 6 : 4.5,
      zIndex: (isFocus ? 6 : 3) + (casing ? 0 : 1),
    });
  });

  (window.tracker.campObjs || []).forEach(({ marker, day }) => marker.setOpacity?.(!focus || day === focus ? 1 : 0.4));

  (window.tracker.teleportObjs || []).forEach(({ obj, t }) => {
    const on = !focus || t.fromKey === focus || t.toKey === focus;
    if (obj instanceof google.maps.Marker) obj.setOpacity?.(on ? 1 : 0.35);
    else {
      const icons = obj.get?.("icons");
      if (icons) obj.setOptions({ icons: icons.map((ic) => ({ ...ic, icon: { ...ic.icon, fillOpacity: on ? 1 : 0.35, strokeOpacity: on ? 1 : 0.35 } })) });
    }
  });

  window.tracker.dotByFeature = new Map();
  if (!focus) return;
  const day = window.tracker.days.find((d) => d.key === focus);
  window.tracker.dayDots = (day?.pings || []).map((f) => {
    const t = Date.parse(f.properties.timestamp);
    const off = isTrackingOffEvent(f);
    const dot = new google.maps.Marker({
      position: { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] },
      map,
      zIndex: 8,
      title: `${Geo.clock(t, f.properties.tz)} ${Geo.tzLabel(t, f.properties.tz)}${off ? " · tracking off" : ""}`,
      icon: {
        path: google.maps.SymbolPath.CIRCLE,
        scale: off ? 6 : 4.5,
        fillColor: off ? "#ffffff" : day.color,
        fillOpacity: 1,
        strokeColor: off ? day.color : "#ffffff",
        strokeWeight: 2,
      },
    });
    dot.addListener("click", () => window.showPingInfo?.(f, day));
    dot.addListener("mouseover", (e) => window.Profile?.mapHover(e.latLng));
    window.tracker.dotByFeature.set(f, dot);
    return dot;
  });
}

// ---------- list ----------

function renderDayList() {
  const container = document.getElementById("day-list");
  container.innerHTML = "";
  const days = window.tracker.days || [];
  const total = document.getElementById("days-total");

  if (!days.length) {
    if (total) total.textContent = "";
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = window.tracker.ride?.status === "planned" ? "Days appear once the ride starts." : "No GPS points for this ride.";
    container.appendChild(p);
    return;
  }

  // Riding days = days with GPS pings (photo-only days don't count).
  const totalMeters = days.reduce((s, d) => s + d.meters, 0);
  const ridingDays = days.filter((d) => d.pings.length || d.trailPoints).length;
  const parts = [];
  if (ridingDays) parts.push(`${ridingDays} day${ridingDays === 1 ? "" : "s"}`);
  if (totalMeters) parts.push(`≈ ${fmtDist(totalMeters)}`);
  if (total) total.textContent = parts.length ? ` · ${parts.join(" · ")}` : "";
  const photoCounts = window.tracker.photoCountsByDay || {};

  days.forEach((day) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "day-item" + (day.key === window.tracker.currentDayKey ? " active" : "");
    item.dataset.dayKey = day.key;
    item.style.setProperty("--day", day.color);

    const name = document.createElement("span");
    name.className = "day-name";
    name.textContent = dayLabel(day.key);
    const meta = document.createElement("span");
    meta.className = "pts";
    const n = photoCounts[day.key] || 0;
    const parts = [];
    if (day.meters) parts.push(`≈ ${fmtDist(day.meters)}`);
    if (n) parts.push(`${n} photo${n === 1 ? "" : "s"}`);
    meta.textContent = parts.join(" · ") || (day.pings.length ? "short stop" : "no GPS");
    item.append(name, meta);
    item.addEventListener("click", () => selectDay(day.key === window.tracker.currentDayKey ? null : day.key, true));
    container.appendChild(item);
  });
}

// key = null shows the whole ride again.
function selectDay(key, fit) {
  window.tracker.currentDayKey = key;
  document.querySelectorAll(".day-item").forEach((el) => el.classList.toggle("active", el.dataset.dayKey === key));
  const item = key && document.querySelector(`.day-item[data-day-key="${key}"]`);
  if (item) {
    const row = item.parentElement;
    if (row.scrollWidth > row.clientWidth) row.scrollLeft = item.offsetLeft - row.offsetLeft - 12;
  }
  applyFocus();

  if (fit && key) {
    const day = window.tracker.days.find((d) => d.key === key);
    const bounds = new google.maps.LatLngBounds();
    let any = false;
    day.pings.forEach((f) => { bounds.extend({ lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] }); any = true; });
    day.paths.forEach((p) => p.coords.forEach((c) => { bounds.extend({ lat: c[1], lng: c[0] }); any = true; }));
    (window.tracker.photos || []).filter((ph) => ph.dayKey === key).forEach((ph) => { bounds.extend({ lat: ph.lat, lng: ph.lng }); any = true; });
    if (any) fitBoundsClamped(window.tracker.map, bounds, 14);
  }
  document.dispatchEvent(new CustomEvent("tracker:day-selected", { detail: { dayKey: key, fit } }));
}

function rebuildDays() {
  buildDays();
  if (window.tracker.currentDayKey && !window.tracker.days.some((d) => d.key === window.tracker.currentDayKey)) {
    window.tracker.currentDayKey = null;
  }
  drawDays();
  renderDayList();
  document.dispatchEvent(new CustomEvent("tracker:days-drawn"));
}

window.tracker.clearDaySelection = () => selectDay(null, false);

document.addEventListener("tracker:data-loaded", rebuildDays);
document.addEventListener("tracker:track-updated", rebuildDays);

// Called by photos.js once photos are placed.
window.tracker.setPhotoDays = function (countsByDay) {
  window.tracker.photoCountsByDay = countsByDay;
  const keys = Object.keys(countsByDay);
  const missing = keys.some((k) => !(window.tracker.days || []).some((d) => d.key === k));
  window.tracker.photoDayKeys = keys;
  if (missing) rebuildDays();
  else renderDayList();
};

document.addEventListener("tracker:units-changed", () => window.tracker.days && renderDayList());
