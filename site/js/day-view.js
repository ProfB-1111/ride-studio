/**
 * day-view.js
 *
 * Draws the ride's progress over the planned route, one colour per day
 * (see progress.js). Tap a coloured line or a day in the calendar to focus on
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

// The start chosen on Base Camp, if it's still a main route.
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
  // Days that only have photos (tracker off) can still be picked.
  (window.tracker.photoDayKeys || []).forEach((k) => {
    if (!days.some((d) => d.key === k)) days.push({ key: k, color: "#888888", pings: [], paths: [], meters: 0 });
  });
  // Days marked as rest days, unless they were ridden after all.
  Progress.restKeys(window.tracker.ride).filter((k) => Progress.isRestDay(window.tracker.ride, days, k)).forEach((k) => {
    const day = days.find((d) => d.key === k);
    if (day) day.rest = true;
    else days.push({ key: k, color: "#5b82c9", pings: [], paths: [], meters: 0, rest: true });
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
window.tracker.closeIconWindows = () => { campWindow?.close(); teleportWindow?.close(); };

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
  p1.textContent = `${dayLabel(c.day.key)} · tracking off at ${Geo.clockBoth(ms, tz)}`;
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
      map: window.tracker.iconsHidden ? null : map, // "Hide photos" (photos.js)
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

// ---------- teleports (car / bus / train / ferry between two stretches of riding) ----------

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
  const when = (ms, tz) => `${dayLabel(Geo.dateKey(ms, tz)).replace(/^\w+, /, "")} ${Geo.clockBoth(ms, tz)}`;
  const p1 = document.createElement("div");
  p1.textContent = `${when(t.fromT, t.fromTz)} → ${when(t.toT, t.toTz)}`;
  const p2 = document.createElement("div");
  p2.className = "teleport-note";
  p2.textContent = "By car, bus, train, ferry (or a very fast bike). These miles aren't counted as ridden.";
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
      if (window.tracker.iconsHidden) teleportWindow.setPosition(ll(t.to)); // no portal to hang on
      teleportWindow.open(window.tracker.iconsHidden ? { map } : { map, anchor });
    };
    const ends = [t.from, t.to].map((c, i) => {
      const m = new google.maps.Marker({
        position: ll(c),
        map: window.tracker.iconsHidden ? null : map,
        zIndex: 18,
        title: i ? "Teleport arrival" : "Teleport departure",
        icon: { url: PORTAL_URL, scaledSize: new google.maps.Size(30, 30), anchor: new google.maps.Point(15, 15) },
      });
      m.addListener("click", () => open(m));
      return m;
    });
    line.addListener("click", () => open(ends[1]));
    window.tracker.teleportObjs.push({ obj: line, t }, { obj: ends[0], t, end: true }, { obj: ends[1], t, end: true });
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

// ---------- Ride at a glance ----------
// The same card as on the Studio home (ride-glance.js), for everyone: its
// calendar wears the days' colours and picks a day on this map.

const glanceState = {};
const glance = RideGlance(glanceState, {
  map: {
    photos: (key) => window.tracker.photoCountsByDay?.[key] || 0,
    selected: () => window.tracker.currentDayKey,
  },
});

function renderGlance() {
  const { ride, days, trackData } = window.tracker;
  const box = document.getElementById("glance");
  if (!ride || !days) return;
  const S = glanceState;
  if (S.days !== days) S.R = days.route.lines.length ? glance.routeModel(days.route) : null;
  const last = sortedTrackFeatures(trackData.features).at(-1) || null;
  const tz = last?.properties.tz || routeTimezone(ride);
  const todayKey = Geo.dateKey(Date.now(), tz);
  Object.assign(S, {
    ride, days, last, tz, todayKey,
    startKey: ride.startDate || (ride.startUtc ? Geo.dateKey(Date.parse(ride.startUtc), tz) : todayKey),
    pos: S.R ? glance.position(S.R, days, last) : null,
  });
  // The photos live under the calendar: out of the way while the card is redrawn.
  const photos = document.getElementById("day-photos"), row = document.getElementById("photo-list");
  const at = [row.scrollLeft, row.scrollTop];
  box.after(photos);
  if (ride.status === "live") {
    const { now, next } = S.R ? glance.liveDay() : { now: 0, next: null };
    box.innerHTML = glance.rideCard(now, glance.keyDiff(todayKey, S.startKey) + 1, next);
  } else if (ride.status === "planned") {
    box.innerHTML = S.R ? glance.rideCard(0, 1, null) : "";
  } else {
    box.innerHTML = days.length ? glance.finishedCard() : '<p class="muted">No GPS points for this ride.</p>';
  }
  box.querySelector(".day-photos-here")?.append(photos);
  [row.scrollLeft, row.scrollTop] = at;
}

document.getElementById("glance").addEventListener("click", (e) => {
  const square = e.target.closest(".strip [data-day-key]");
  if (!square) return;
  const key = square.dataset.dayKey;
  if (key === window.tracker.currentDayKey) selectDay(null, true);
  // A rest day: its photos, and the spot where the riding before it stopped.
  else if (!("rest" in square.dataset) || !openRestDay(key)) selectDay(key, true);
  // On a phone the calendar sits below the map: bring the map back.
  const map = document.querySelector(".map-wrap"), r = map.getBoundingClientRect();
  if (Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0) < r.height * 0.6) map.scrollIntoView({ behavior: "smooth", block: "start" });
});

// key = null shows the whole ride again.
function selectDay(key, fit) {
  window.tracker.currentDayKey = key;
  restWindow?.close();
  document.querySelectorAll("#glance [data-day-key]").forEach((el) => el.setAttribute("aria-pressed", String(el.dataset.dayKey === key)));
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

// ?day=YYYY-MM-DD: open the map on that whole day. False when the ride has no such day.
function openDay(key) {
  if (!key || !window.tracker.days.some((d) => d.key === key && (d.pings.length || d.paths.length))) return false;
  selectDay(key, true);
  return true;
}

// ?rest=YYYY-MM-DD, a rest day: open the map close in on where the riding
// before it stopped, with a note there. False when there was none.
let restWindow = null;
function openRestDay(key) {
  const spot = key && Progress.restSpot(window.tracker.days, key);
  if (!spot) return false;
  selectDay(key, false); // its square, and any photos taken that day
  const map = window.tracker.map, at = { lat: spot.c[1], lng: spot.c[0] };
  const near = new google.maps.LatLngBounds(), up = 0.01, side = up / Math.cos((at.lat * Math.PI) / 180); // about 1 km each way
  near.extend({ lat: at.lat - up, lng: at.lng - side });
  near.extend({ lat: at.lat + up, lng: at.lng + side });
  fitBoundsClamped(map, near, 15);
  const box = document.createElement("div");
  box.className = "teleport-info";
  const h = document.createElement("div");
  h.className = "teleport-title";
  h.textContent = "Rest day";
  const p = document.createElement("div");
  p.textContent = `${dayLabel(key)} · where ${dayLabel(spot.key)}'s ride ended`;
  box.append(h, p);
  if (!restWindow) restWindow = new google.maps.InfoWindow({ maxWidth: 260 });
  restWindow.setContent(box);
  restWindow.setPosition(at);
  restWindow.open({ map });
  return true;
}

function rebuildDays() {
  buildDays();
  if (window.tracker.currentDayKey && !window.tracker.days.some((d) => d.key === window.tracker.currentDayKey)) {
    window.tracker.currentDayKey = null;
  }
  drawDays();
  renderGlance();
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
  else renderGlance();
};

document.addEventListener("tracker:units-changed", () => window.tracker.days && renderGlance());
