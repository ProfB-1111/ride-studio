/**
 * map-init.js
 *
 * Loads the list of rides, picks one (?ride=<id>, else as ride-list.js says:
 * the live ride, the next planned one or the most recent), and draws its
 * routes and GPS track. Live rides refresh every few minutes.
 *
 * Rides come from the backend Worker, whose address is in settings.js
 * (loaded by boot.js).
 *
 * Shared state lives on window.tracker for day-view.js, zoom-controls.js
 * and photos.js.
 */

window.tracker = {
  config: null,
  rides: [],            // ride summaries
  ride: null,           // the ride being shown (normalised, see loadRide)
  map: null,
  routeData: null,      // GeoJSON of all visible routes (for bounds)
  trackData: null,      // GeoJSON of GPS pings, each with properties.tz
  trail: [],            // recorded device track [[unixSec, lon, lat], …] (uploaded on Base Camp)
  routePolylines: [],
  dayPolylines: [],
  latestMarker: null,
};

const DATA_BASE_PATH = "../data";

// Live rides: the page checks for a new position once per GPS interval
// (set per ride on Base Camp), timed from the last ping, plus a
// little grace for the satellite message to reach Garmin.
const DEFAULT_INTERVAL_MIN = 10;
const GRACE_MS = 2 * 60 * 1000;
const PAUSED_CHECK_MS = 30 * 60 * 1000; // after "tracking turned off"

// Gaps longer than this split the track into separate segments. The main
// split signal is Garmin's "Tracking turned off from device." event; the
// time gap catches breaks without one (dead battery, no sky view).
function gapThresholdMinutes() {
  return Math.max(75, 4 * (window.tracker.ride?.intervalMin || DEFAULT_INTERVAL_MIN));
}


async function loadJSON(url, cache = "no-store") {
  const res = await fetch(url, { cache });
  if (!res.ok) {
    let msg = `${res.status}`;
    try { msg = (await res.json()).error || msg; } catch (e) { /* not JSON */ }
    throw new Error(`Couldn't load data (${msg})`);
  }
  return res.json();
}

// Routes and recorded days never change under the same ?v=<version>, so the
// copy the phone kept is used without asking again. A version is the time it
// was saved: for its first ten minutes nothing is kept, because the Worker's
// storage can still hand out the one before.
const SETTLED_MS = 10 * 60 * 1000;
function loadKept(url, version) {
  return loadJSON(`${url}?v=${version}`, Date.now() - version > SETTLED_MS ? "force-cache" : "no-store");
}

// What the last visit opened, so this one can ask for the ride at the same
// time as the list, instead of after it. Only the questions are remembered:
// every answer is new.
const LAST_KEY = "map.last"; // { api, id, status }
const ahead = new Map(); // address → answer on its way
function askAhead() {
  let last = null;
  try { last = JSON.parse(localStorage.getItem(LAST_KEY)); } catch (e) { /* private window */ }
  if (!last?.api || !last.id) return;
  const params = new URLSearchParams(location.search);
  const id = params.get("ride") || params.get("trip") || last.id;
  const ride = `${last.api}/rides/${encodeURIComponent(id)}`;
  const urls = [`${last.api}/rides`, ride];
  if (id === last.id && last.status === "live") urls.push(`${ride}/track`);
  urls.forEach((url) => {
    const answer = loadJSON(url);
    answer.catch(() => {}); // whoever takes it sees the error
    ahead.set(url, answer);
  });
}
function takeJSON(url) {
  const answer = ahead.get(url);
  ahead.delete(url);
  // Refused (a private tracker, before the password) or lost: ask again.
  return answer ? answer.catch(() => loadJSON(url)) : loadJSON(url);
}

// state: "riding" | "stopped" | "quiet" | "waiting" | "" (styles the dot)
function setStatus(text, state) {
  const el = document.getElementById("status-line");
  if (!el) return;
  el.textContent = text;
  el.dataset.state = state || "";
}

function updateStatus() {
  const { ride, trackData } = window.tracker;
  if (ride.status === "live") {
    const s = liveState(ride, trackData);
    setStatus(s.text, s.state);
  } else {
    setStatus(statusText(ride, trackData), "");
  }
}

function apiBase() {
  return (window.tracker.config?.feedProxy || "").replace(/\/$/, "");
}

// ---------- rides ----------

async function loadRideList(config) {
  const api = apiBase();
  if (api) {
    try {
      const list = await takeJSON(`${api}/rides`);
      if (list.length) return list.map((r) => ({ ...r, source: "api", status: RideList.status(r) }));
    } catch (err) {
      console.error(err); // backend unreachable: fall back to the static archive below
    }
  }
  // Legacy static trips: before any ride is in the backend, or if it's down.
  return (config.trips || []).map((t) => ({
    id: t.id,
    name: t.name,
    startUtc: new Date(t.start).toISOString(),
    endUtc: t.end ? new Date(t.end).toISOString() : null,
    archived: true,
    status: "archived",
    source: "legacy",
    legacy: t,
  }));
}

function pickRide(rides) {
  const params = new URLSearchParams(location.search);
  return RideList.pick(rides, params.get("ride") || params.get("trip"));
}

// Returns { ...summary, photosFolderId, note, routes: [{name, role, data}], track }
async function loadRide(summary) {
  if (summary.source === "legacy") {
    const t = summary.legacy;
    const [route, track] = await Promise.all([
      t.route?.file ? loadJSON(`${DATA_BASE_PATH}/${t.route.file}`) : emptyCollection(),
      t.track?.file ? loadJSON(`${DATA_BASE_PATH}/${t.track.file}`) : emptyCollection(),
    ]);
    return {
      ...summary,
      note: t.note || "",
      photosFolderId: t.photosFolderId || null,
      legacyDefaultPhotos: true,
      routes: [{ name: t.name, role: "main", data: route }],
      track,
    };
  }

  const base = `${apiBase()}/rides/${encodeURIComponent(summary.id)}`;
  const ride = await takeJSON(base);
  tellRide(ride);
  const visible = (ride.routes || []).filter((r) => r.visible !== false);
  const [routes, track, trail] = await Promise.all([
    Promise.all(
      visible.map(async (r) => ({
        id: r.id,
        name: r.name,
        role: r.role,
        data: await loadKept(`${base}/routes/${r.id}`, r.version || ride.version).catch((e) => {
          console.error(e);
          return emptyCollection();
        }),
      })),
    ),
    ride.status === "planned" ? emptyCollection() : ride.status === "archived" ? loadKept(`${base}/track`, ride.version) : takeJSON(`${base}/track`),
    ride.trailPoints > 0
      ? loadKept(`${base}/trail`, ride.trailVersion || ride.version).catch((e) => {
          console.error(e);
          return [];
        })
      : [],
  ]);
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ api: apiBase(), id: ride.id, status: ride.status })); } catch (e) { /* private window */ }
  return { ...summary, ...ride, source: "api", routes, track, trail };
}

function emptyCollection() {
  return { type: "FeatureCollection", features: [] };
}

// Timezone from each ping's own position (handles crossings and DST).
function addTimezones(track) {
  track.features.forEach((f) => {
    const [lon, lat] = f.geometry.coordinates;
    f.properties.tz = Geo.tzAt(lon, lat);
  });
  return track;
}

// Timezone at the start of the main route; used before any ping exists.
function routeTimezone(ride) {
  const chosen = ride.start && ride.routes.find((r) => r.id === ride.start.route && r.role === "main");
  const main = chosen || ride.routes.find((r) => r.role === "main") || ride.routes[0];
  const lines = (main?.data.features || []).filter((f) => f.geometry.type !== "Point");
  if (!lines.length) return Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fromEnd = !!(chosen && ride.start.reverse);
  let c = (fromEnd ? lines[lines.length - 1] : lines[0]).geometry.coordinates;
  if (fromEnd) { while (typeof c[c.length - 1][0] !== "number") c = c[c.length - 1]; c = c[c.length - 1]; }
  else { while (typeof c[0] !== "number") c = c[0]; }
  return Geo.tzAt(c[0], c[1]);
}

// ---------- drawing ----------

function renderRoutes(map, routes) {
  const lines = [];
  routes.forEach((r) => {
    const style = Geo.routeLineOptions(r.role === "main" ? "main" : "alt");
    r.data.features.forEach((f) => {
      const { type, coordinates } = f.geometry;
      const paths = type === "LineString" ? [coordinates] : type === "MultiLineString" ? coordinates : [];
      paths.forEach((p) => {
        const line = new google.maps.Polyline({ path: p.map((c) => ({ lat: c[1], lng: c[0] })), ...style });
        line.setMap(map);
        lines.push(line);
      });
    });
  });
  return lines;
}

function sortedTrackFeatures(features) {
  return features
    .slice()
    .sort((a, b) => a.properties.timestamp.localeCompare(b.properties.timestamp));
}

function featuresToPath(features) {
  return features.map((f) => ({ lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] }));
}

function isTrackingOffEvent(feature) {
  const event = feature?.properties?.event;
  return typeof event === "string" && /turned off/i.test(event);
}

// Splits sorted pings into segments at long gaps or "tracking off" events,
// so separate rides aren't joined by a straight line.
function splitIntoTrackSegments(sortedFeatures) {
  const segments = [];
  let current = [];
  sortedFeatures.forEach((f, i) => {
    if (i > 0) {
      const prev = sortedFeatures[i - 1];
      const gapMinutes = (Date.parse(f.properties.timestamp) - Date.parse(prev.properties.timestamp)) / 60000;
      if (gapMinutes > gapThresholdMinutes() || isTrackingOffEvent(prev)) {
        segments.push(current);
        current = [];
      }
    }
    current.push(f);
  });
  if (current.length) segments.push(current);
  return segments;
}

// Orange bicycle with a white outline (an emoji can't be recoloured and
// looks different on every phone).
const BIKE_ICON_URL = (() => {
  const shape =
    '<circle cx="11" cy="23" r="7.5"/><circle cx="35" cy="23" r="7.5"/>' +
    '<path d="M11 23 L18 11 L30 11 L35 23 M18 11 L23 23 L11 23 M23 23 L30 11 M15 7 L21 7 M30 11 L28.5 6 L33 6"/>';
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="46" height="34" viewBox="0 0 46 34">' +
    `<g fill="none" stroke="#ffffff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">${shape}</g>` +
    `<g fill="none" stroke="#ff6a00" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${shape}</g>` +
    '<circle cx="23" cy="23" r="2.2" fill="#ff6a00"/></svg>';
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
})();

// The coloured day lines are drawn by day-view.js; this only places the
// current-position bike.
function renderTrack(map, trackData) {
  if (window.tracker.latestMarker) window.tracker.latestMarker.setMap(null);
  const last = sortedTrackFeatures(trackData.features).at(-1);
  if (!last) {
    window.tracker.latestMarker = null;
    return;
  }
  // Tracking turned off: the camp tent marks the spot instead of the bike.
  if (isTrackingOffEvent(last)) {
    window.tracker.latestMarker = null;
    return;
  }
  const t = Date.parse(last.properties.timestamp);
  window.tracker.latestMarker = new google.maps.Marker({
    position: { lat: last.geometry.coordinates[1], lng: last.geometry.coordinates[0] },
    map: window.tracker.iconsHidden ? null : map, // "Hide photos" (photos.js)
    title: `Last position ${Geo.dateKey(t, last.properties.tz)} ${Geo.clock(t, last.properties.tz)} ${Geo.tzLabel(t, last.properties.tz)}`,
    zIndex: 30,
    icon: {
      url: BIKE_ICON_URL,
      scaledSize: new google.maps.Size(46, 34),
      anchor: new google.maps.Point(23, 30),
    },
  });
}

// fitBounds() on a single point zooms to building level; clamp it.
function fitBoundsClamped(map, bounds, maxZoom) {
  const listener = google.maps.event.addListenerOnce(map, "bounds_changed", () => {
    if (map.getZoom() > maxZoom) map.setZoom(maxZoom);
  });
  map.fitBounds(bounds);
  return listener;
}

function boundsFromRouteAndTrack(routeData, trackData) {
  const bounds = new google.maps.LatLngBounds();
  let hasPoints = false;
  const extend = (c) => {
    if (typeof c[0] === "number") {
      bounds.extend({ lat: c[1], lng: c[0] });
      hasPoints = true;
    } else c.forEach(extend);
  };
  (routeData?.features || []).forEach((f) => extend(f.geometry.coordinates));
  (trackData?.features || []).forEach((f) => extend(f.geometry.coordinates));
  return { bounds, hasPoints };
}

function fitToAllData(map, routeData, trackData) {
  const { bounds, hasPoints } = boundsFromRouteAndTrack(routeData, trackData);
  if (hasPoints) fitBoundsClamped(map, bounds, 15);
}

// ---------- the view during a ride ----------
// From the first position until the ride is archived, the map opens on the
// rider instead of the whole route: the day's ride and the planned route coming
// up. On the move that's the last RIDING_BACK_M of today; at camp, or with no
// news for a while, the whole of the latest day. Before today has got going,
// the day before counts too. It moves along with each new position until
// someone moves the map themselves.

const RIDING_BACK_M = 40000;
const RIDING_AHEAD_M = [10000, 25000];      // shortest, longest stretch ahead
const RIDING_FRESH_MS = 3 * 60 * 60 * 1000; // no position for this long: not on the move
const SHORT_DAY_M = 5000;                   // a day shorter than this brings in the one before
const AWAY_MS = 30 * 60 * 1000;             // back to the page after this long: show the rider again
let followRider = true;

function hasRider() {
  const { ride, trackData } = window.tracker;
  return ride?.status === "live" && trackData.features.length > 0;
}

// The latest day's ride (all of it, or its last maxM), back to the last
// car / bus / train / ferry hop; with the day(s) before while it's still short.
// → { coords, meters }
function riddenLately(days, maxM) {
  const hop = Math.max(-Infinity, ...(days.teleports || []).map((t) => t.toT));
  const pts = (days.ridden || []).filter((p) => p.t >= hop);
  if (!pts.length) return { coords: [], meters: 0 };
  const end = pts[pts.length - 1].m;
  let i = pts.length - 1;
  while (i > 0 && (pts[i - 1].key === pts[i].key || end - pts[i].m < SHORT_DAY_M)) i--;
  const shown = pts.slice(i).filter((p) => end - p.m <= maxM);
  return { coords: shown.map((p) => p.c), meters: end - shown[0].m };
}

// The planned route from the rider's latest spot on it, for the next metres,
// in the direction their last dozen positions went.
function routeAhead(days, metres) {
  const onRoute = sortedTrackFeatures(window.tracker.trackData.features).filter((f) => f.properties.routeMeters != null);
  if (!days.route || !onRoute.length) return [];
  const here = onRoute[onRoute.length - 1].properties.routeMeters;
  const backwards = here < onRoute[Math.max(0, onRoute.length - 12)].properties.routeMeters - 1000;
  const [lo, hi] = backwards ? [here - metres, here] : [here, here + metres];
  return days.route.lines.flatMap((l) => l.coords.filter((c, i) => l.offset + l.cum[i] >= lo && l.offset + l.cum[i] <= hi));
}

// Shows that view if the ride is under way; false when it isn't.
function fitToRider() {
  const { map, days, trackData } = window.tracker;
  if (!map || !days || !hasRider()) return false;
  const last = sortedTrackFeatures(trackData.features).at(-1);
  const moving = !isTrackingOffEvent(last) && Date.now() - Date.parse(last.properties.timestamp) < RIDING_FRESH_MS;
  const behind = riddenLately(days, moving ? RIDING_BACK_M : Infinity);
  const ahead = routeAhead(days, Math.min(RIDING_AHEAD_M[1], Math.max(RIDING_AHEAD_M[0], behind.meters)));
  const bounds = new google.maps.LatLngBounds();
  [last.geometry.coordinates, ...behind.coords, ...ahead].forEach((c) => bounds.extend({ lat: c[1], lng: c[0] }));
  fitBoundsClamped(map, bounds, 13);
  return true;
}

// Moving the map or profile, or picking a day or photo, stops the following.
function watchForTouch() {
  const stop = (e) => { if (!e.target.closest?.("#btn-photos, #messages")) followRider = false; }; // these move nothing
  document.querySelectorAll(".map-wrap, #profile").forEach((el) =>
    ["pointerdown", "wheel", "keydown"].forEach((ev) => el.addEventListener(ev, stop, { capture: true, passive: true })));
  document.getElementById("glance").addEventListener("click", stop, true);
  // The installed app often comes back as it was left, hours ago.
  let left = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { left = Date.now(); return; }
    if (!left || Date.now() - left < AWAY_MS || window.tracker.currentDayKey) return;
    followRider = true;
    fitToRider();
  });
}

// ---------- status ----------

function statusText(ride, trackData) {
  if (ride.status === "planned") {
    if (!ride.startUtc) return "Planned";
    const tz = routeTimezone(ride);
    const d = new Date(ride.startUtc);
    const label = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(d);
    return `Starts ${label}`;
  }
  const n = trackData.features.length;
  if (ride.status === "archived") return n ? "Ride finished" : "No GPS points";
  return liveState(ride, trackData).text;
}

// What the rider is doing right now, from the newest ping:
//   riding  – pings arriving on schedule
//   stopped – "Tracking turned off from device" (done for the day)
//   quiet   – pings overdue with no "off" event (no sky view, battery…)
//   rest    – the rider marked today as a rest day, and hasn't ridden after all
function liveState(ride, trackData) {
  const last = sortedTrackFeatures(trackData.features).at(-1);
  if (Progress.isRestDay(ride, window.tracker.days, Geo.dateKey(Date.now(), last?.properties.tz || routeTimezone(ride)))) {
    const min = last && Math.round((Date.now() - Date.parse(last.properties.timestamp)) / 60000);
    return { state: "rest", text: `Rest day today${last ? ` · last update ${min < 60 ? `${min} min` : min < 2880 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} days`} ago` : ""}` };
  }
  if (!last) return { state: "waiting", text: "Live · waiting for the first ping" };
  const t = Date.parse(last.properties.timestamp);
  const tz = last.properties.tz;
  const minutes = Math.round((Date.now() - t) / 60000);
  const age = minutes < 60 ? `${minutes} min` : minutes < 2880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`;
  const when = Geo.clockBoth(t, tz);

  if (isTrackingOffEvent(last)) {
    const today = Geo.dateKey(Date.now(), tz) === Geo.dateKey(t, tz);
    return {
      state: "stopped",
      text: today ? `Done riding for today · stopped ${when}` : `Not riding · tracking off since ${new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric" }).format(t)}, ${when}`,
    };
  }
  const iv = ride.intervalMin || DEFAULT_INTERVAL_MIN;
  if (minutes > 3 * iv + 2) return { state: "quiet", text: `No update for ${age} · last at ${when}` };
  return { state: "riding", text: `Riding · last update ${age} ago` };
}

function renderRideName(ride) {
  document.getElementById("ride-name").textContent = ride.name;
  document.title = `${ride.name} · Ride Studio`;
}

// ---------- boot ----------

// Everything about the ride is asked for while Google's map is still loading.
// → the ride (null when there are none yet)
let tellRide;
window.tracker.rideInfo = new Promise((ok) => (tellRide = ok)); // name, folder…, before its lines (photos.js)
async function openRide() {
  askAhead();
  const boot = await window.trackerReady; // a private tracker: after the password
  const config = { feedProxy: boot.workerUrl, trips: [] };
  window.tracker.config = config;
  const rides = await loadRideList(config);
  window.tracker.rides = rides;
  const summary = pickRide(rides);
  if (!summary) return null;
  renderRideName(summary);
  return loadRide(summary);
}
const opening = openRide();
opening.catch(() => {}); // initMap says what went wrong

async function initMap() {
  const map = new google.maps.Map(document.getElementById("map"), {
    center: { lat: 43, lng: -115 },
    zoom: 5,
    mapTypeId: "terrain",
    clickableIcons: true, // hotels, shops etc. open Google's info card
    fullscreenControl: true,
    streetViewControl: false,
    gestureHandling: "greedy", // one-finger panning on phones
  });
  window.tracker.map = map;
  MapNames.above(map);
  watchForTouch();
  setStatus("Loading ride…");

  try {
    const ride = await opening;
    if (!ride) {
      setStatus("No rides yet");
      return;
    }
    window.tracker.ride = ride;
    document.getElementById("ride-note").textContent = ride.note || "";

    const trackData = addTimezones(ride.track);
    window.tracker.trackData = trackData;
    window.tracker.trail = Array.isArray(ride.trail) ? ride.trail : [];
    window.tracker.routeData = { type: "FeatureCollection", features: ride.routes.flatMap((r) => r.data.features) };
    window.tracker.routePolylines = renderRoutes(map, ride.routes);
    // From the map on Studio's Ride at a glance: the whole route, icons off
    // (as "Hide photos" does), this once: a reload opens as usual.
    const asked = new URLSearchParams(location.search);
    const whole = asked.get("view") === "route";
    if (whole) {
      hidePhotos(true);
      asked.delete("view");
      history.replaceState(history.state, "", `${location.pathname}?${asked}${location.hash}`);
    }
    renderTrack(map, trackData);
    if (whole || !hasRider()) fitToAllData(map, window.tracker.routeData, trackData);
    updateStatus();

    document.dispatchEvent(new CustomEvent("tracker:data-loaded"));
    updateStatus(); // a rest day depends on what was ridden
    // Opened on one day (a square in Studio's calendar), else on the rider;
    // both need the days drawn by the event above.
    if (whole) followRider = false;
    else if (openDay(asked.get("day")) || openRestDay(asked.get("rest"))) followRider = false;
    else fitToRider();
    if (ride.status === "live") startLiveUpdates();
  } catch (err) {
    console.error(err);
    setStatus(err.message || "Error loading ride");
  }
}

// ---------- live updates, timed to the GPS interval ----------

const live = { timer: null, expected: 0, due: 0, checking: false, pending: false };

function lastPing() {
  return sortedTrackFeatures(window.tracker.trackData.features).at(-1) || null;
}

function startLiveUpdates() {
  scheduleNextCheck();
  setInterval(renderCountdown, 1000);
  // A hidden tab skips its check and catches up the moment it's viewed again.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && live.pending) runCheck();
  });
}

function scheduleNextCheck() {
  clearTimeout(live.timer);
  const now = Date.now();
  const iv = (window.tracker.ride.intervalMin || DEFAULT_INTERVAL_MIN) * 60000;
  const last = lastPing();
  if (last && isTrackingOffEvent(last)) {
    live.expected = 0;
    live.due = now + PAUSED_CHECK_MS;
  } else {
    // Next ping = last ping + interval; skip slots that have already passed.
    let expected = last ? Date.parse(last.properties.timestamp) + iv : now + iv;
    while (expected + GRACE_MS <= now + 5000) expected += iv;
    live.expected = expected;
    live.due = expected + GRACE_MS;
  }
  live.timer = setTimeout(runCheck, live.due - now);
  renderCountdown();
}

async function runCheck() {
  if (document.hidden) {
    live.pending = true;
    return;
  }
  live.pending = false;
  live.checking = true;
  renderCountdown();
  await refreshLive();
  live.checking = false;
  scheduleNextCheck();
}

// The recorded activity can arrive (from Garmin Connect or Base Camp) while the
// page is open: load it then too, so the line and the photos settle on the
// road actually ridden. → true when it changed
async function refreshTrail() {
  const { ride } = window.tracker;
  const now = await loadJSON(`${apiBase()}/rides/${ride.id}`);
  if ((now.trailVersion || 0) === (ride.trailVersion || 0) && (now.trailPoints || 0) === (ride.trailPoints || 0)) return false;
  const trail = now.trailPoints > 0 ? await loadKept(`${apiBase()}/rides/${ride.id}/trail`, now.trailVersion || now.version) : [];
  window.tracker.trail = Array.isArray(trail) ? trail : [];
  Object.assign(ride, { trailVersion: now.trailVersion, trailPoints: now.trailPoints, excluded: now.excluded });
  return true;
}

async function refreshLive() {
  const { ride, map } = window.tracker;
  try {
    const [track, newTrail] = await Promise.all([
      loadJSON(`${apiBase()}/rides/${ride.id}/track`).then(addTimezones),
      refreshTrail().catch((err) => { console.error(err); return false; }),
    ]);
    const newPings = track.features.length !== window.tracker.trackData.features.length;
    if (newPings) {
      window.tracker.trackData = track;
      renderTrack(map, track);
    }
    if (newPings || newTrail) {
      document.dispatchEvent(new CustomEvent("tracker:track-updated"));
      if (followRider) fitToRider();
    } else renderGlance(); // a new day, or a rest day, moves the card on too
  } catch (err) {
    console.error(err);
  }
  updateStatus();
}

function mmss(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function renderCountdown() {
  const el = document.getElementById("next-update");
  if (!el) return;
  el.hidden = false;
  const now = Date.now();
  if (live.checking) el.textContent = "Checking for an update…";
  else if (!live.expected) el.textContent = `Next check ${mmss(live.due - now)}`;
  else if (now < live.expected) el.textContent = `Next update ~${mmss(live.expected - now)}`;
  else el.textContent = "Update due · checking shortly";
  // Keep "last ping N min ago" current without any network request.
  if (now % 30000 < 1000) updateStatus();
}

// Exposed globally for the Google Maps API callback in index.html
window.initMap = initMap;
