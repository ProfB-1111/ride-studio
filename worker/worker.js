/**
 * Ride Studio — Cloudflare Worker (backend for the live map, admin, planner and workshop)
 *
 * Stores rides and their GPX routes in Workers KV, serves them to the
 * public site, and proxies Garmin's MapShare feed (browsers can't read it
 * directly: no CORS header). Garmin keeps the full ping history, so a live
 * ride asks Garmin for everything since the ride's start on each request
 * (cached for a minute); nothing polls.
 *
 * Settings (Cloudflare → this Worker → Settings → Bindings / Runtime variables and secrets):
 *   RIDES             KV namespace binding (where rides are stored)
 *   ADMIN_PASSWORD    secret: the admin page's password
 *   MAPSHARE_ID       text: your MapShare name, the part after share.garmin.com/
 *   GOOGLE_MAPS_KEY   text: Google Maps browser key (public; restrict it to your site)
 *   GOOGLE_DRIVE_KEY  text: Google Drive browser key (public; restrict it to your site)
 *   MAPSHARE_PASSWORD secret, optional: only if your MapShare page has a password
 *
 *   SPOT instead of Garmin (beta): set SPOT_FEED_ID (text: the XML Feed ID from
 *   your SPOT account) instead of MAPSHARE_ID, plus SPOT_FEED_PASSWORD (secret)
 *   only if the feed is private. SPOT's feed only goes back 7 days, so the
 *   Worker saves SPOT positions in KV as they come (checking SPOT at most every
 *   3 minutes, as SPOT asks). Add a Cron Trigger (Settings → Trigger events →
 *   Cron, "every hour") so nothing is missed while nobody is looking.
 *
 * Private tracker (optional): turn on on the admin page. Then ride data and
 * offline maps need the viewer password (header X-View-Key, or ?k=); the
 * admin password works too. Stored hashed in KV ("viewer").
 *
 *   /config                         the public settings above, for the web pages
 *   /mapshare-check                 does Garmin answer for MAPSHARE_ID? (setup page)
 *   /spot-check                     does SPOT answer for SPOT_FEED_ID? (setup page, beta)
 *   /icloud-check/<token>           does this iCloud Shared Album have a public website? (admin page, beta)
 *   /tiles/<owner>/<repo>/<file>    offline planner map from that GitHub repo's "offline-maps" release
 *
 * Public (GET):
 *   /rides                          ride summaries, newest first
 *   /rides/<id>                     one ride, incl. route list
 *   /rides/<id>/routes/<rid>        a route as GeoJSON
 *   /rides/<id>/track               GPS pings as GeoJSON (live or archived)
 *   /rides/<id>/trail               recorded device track: [[unixSec, lon, lat, ele?], …] sorted by time
 *   /rides/<id>/icloud              the ride's iCloud Shared Album (beta; photosFolderId "icloud-<token>"):
 *                                   {name, items: [{id, name, video, utcTime, approxTime, thumb, big, play, width, height}]}
 *
 * Admin (Authorization: Bearer <ADMIN_PASSWORD>):
 *   GET    /admin/check
 *   POST   /admin/build-maps                  start the "Offline map" GitHub workflow now (needs the optional
 *                                             secret GITHUB_TOKEN: a fine-grained token for this repo with
 *                                             Actions read & write) {repo?}
 *   GET/PUT /admin/rides/:id/notes            private notes for the planner {notes, sources, clear?}
 *   POST/GET /admin/update                    same, for the "Get Ride Studio updates" workflow
 *   GET    /admin/build-maps                  latest run of that workflow {status, conclusion, created, url,
 *                                             tokenExpires (ISO or null), tokenProblem?}
 *   POST   /admin/rides                       create  {name, startDate, startUtc, intervalMin, photosFolderId, note}
 *   PUT    /admin/rides/<id>                  update  any of the above, endUtc, routes (order/name/role/visible),
 *                                             start {route, reverse} | null — where the ride starts,
 *                                             excluded [{from, to, label}] — removed time ranges: their pings,
 *                                             recorded-track points and photos are hidden everywhere (reversible)
 *                                             (role: "main" or "alt"; any number of each)
 *   DELETE /admin/rides/<id>
 *   PUT    /admin/rides/<id>/routes/<rid>     upload route GeoJSON  (?name=&role=main|alt&file=<original file name>)
 *   DELETE /admin/rides/<id>/routes/<rid>
 *   POST   /admin/rides/<id>/archive          freeze Garmin's pings into KV  {endUtc?}
 *   POST   /admin/rides/<id>/unarchive        back to live
 *   PUT    /admin/rides/<id>/track            upload track GeoJSON (?mode=merge|replace), e.g. a device GPX
 *   PUT    /admin/rides/<id>/trail            add a recorded track {points: [[unixSec, lon, lat, ele?], …]};
 *                                             replaces stored points inside the upload's time span
 *   DELETE /admin/rides/<id>/trail            remove all recorded tracks
 */

// Only this MapShare page can be read through the proxy (set from the
// MAPSHARE_ID variable on each request).
let MAPSHARE_ID = "";
// SPOT (beta): the XML Feed ID, and its password if the feed is private.
let SPOT_FEED_ID = "";
let SPOT_FEED_PASSWORD = "";
function device() {
  return SPOT_FEED_ID ? "spot" : "garmin";
}
function readDeviceSettings(env) {
  MAPSHARE_PASSWORD = String(env.MAPSHARE_PASSWORD || "");
  MAPSHARE_ID = String(env.MAPSHARE_ID || "").trim().replace(/^https?:\/\/share\.garmin\.com\//i, "").replace(/\/.*$/, "");
  // Accept the bare ID, or a feed or share-page address that contains it.
  const spot = String(env.SPOT_FEED_ID || "").trim();
  SPOT_FEED_ID = (/(?:feed\/|glId=)([A-Za-z0-9]{20,40})/.exec(spot) || [, spot])[1].replace(/[^A-Za-z0-9]/g, "");
  SPOT_FEED_PASSWORD = String(env.SPOT_FEED_PASSWORD || "");
}

// Short, so a viewer checking right after a scheduled ping sees it. Each
// viewer only asks once per GPS interval, so Garmin load stays tiny.
const LIVE_CACHE_SECONDS = 60;
const CHUNK_DAYS = 7;
const MAX_RANGE_DAYS = 120;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_TRAIL_POINTS = 400000; // ~12 MB in KV; far above a month of thinned riding

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders() });
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    readDeviceSettings(env);
    try {
      if (parts[0] === "admin") return await handleAdmin(request, env, url, parts.slice(1));
      if (parts[0] === "tiles" && parts.length === 4 && (request.method === "GET" || request.method === "HEAD")) {
        await requireViewer(request, env, url);
        return await offlineMap(request, parts[1], parts[2], parts[3]);
      }
      if (request.method !== "GET") throw httpError(405, "GET only");
      if (parts[0] === "config" && parts.length === 1) return json(await publicConfig(env), 200, { "Cache-Control": "no-store" });
      if (parts[0] === "mapshare-check" && parts.length === 1) return json(await mapshareCheck(), 200, { "Cache-Control": "no-store" });
      if (parts[0] === "icloud-check" && parts.length === 2) return json(await icloudCheck(parts[1], ctx), 200, { "Cache-Control": "no-store" });
      if (parts[0] === "spot-check" && parts.length === 1) return json(await spotCheck(), 200, { "Cache-Control": "no-store" });
      if (parts[0] === "rides") {
        const priv = await requireViewer(request, env, url);
        const res = await handlePublic(request, env, ctx, url, parts.slice(1));
        if (!priv) return res;
        // private tracker: nothing kept in shared caches
        const out = new Response(res.body, res);
        out.headers.set("Cache-Control", (res.headers.get("Cache-Control") || "").replace("public", "private") || "private, no-store");
        return out;
      }
      throw httpError(404, "Not found");
    } catch (err) {
      return json({ error: String(err.message || err) }, err.status || 500);
    }
  },

  // Cron Trigger (only needed for SPOT): keep saving SPOT positions while
  // nobody is looking at the map, since SPOT forgets them after 7 days.
  async scheduled(event, env, ctx) {
    readDeviceSettings(env);
    if (device() !== "spot" || !env.RIDES) return;
    for (const r of await getIndex(env)) {
      if (r.archived || !r.startUtc || Date.parse(r.startUtc) > Date.now()) continue;
      if (r.endUtc && Date.parse(r.endUtc) < Date.now() - 86400000) continue;
      const ride = await getRide(env, r.id).catch(() => null);
      if (ride) ctx.waitUntil(spotRefresh(env, ride).catch(() => {}));
      break; // one feed: one live ride at a time is refreshed (SPOT's rate limit)
    }
  },
};

// ---------- public ----------

async function handlePublic(request, env, ctx, url, p) {
  requireKv(env);
  if (p.length === 0) return json(await getIndex(env), 200, { "Cache-Control": "public, max-age=30" });

  const ride = await getRide(env, p[0]);
  if (p.length === 1) return json(publicRide(ride), 200, { "Cache-Control": "public, max-age=30" });

  if (p[1] === "routes" && p[2] && p.length === 3) {
    const data = await env.RIDES.get(`route:${ride.id}:${p[2]}`);
    if (!data) throw httpError(404, "No such route");
    return new Response(data, { headers: { "Content-Type": "application/json", ...corsHeaders(), "Cache-Control": "public, max-age=86400" } });
  }

  // The site asks for ?v=<trailVersion>, so a long browser cache is safe.
  if (p[1] === "trail" && p.length === 2) {
    const data = (await env.RIDES.get(`trail:${ride.id}`)) || "[]";
    const ranges = excludedRanges(ride);
    const body = ranges.length ? JSON.stringify(JSON.parse(data).filter((q) => !inRanges(q[0] * 1000, ranges))) : data;
    return new Response(body, { headers: { "Content-Type": "application/json", ...corsHeaders(), "Cache-Control": "public, max-age=86400" } });
  }

  if (p[1] === "icloud" && p.length === 2) {
    const folder = String(ride.photosFolderId || "");
    if (!folder.startsWith(ICLOUD_PREFIX)) throw httpError(404, "This ride's photos aren't an iCloud album");
    return cached(new Request(`https://cache.local/icloud/${folder}`), ctx, async () => ({ body: await icloudAlbum(folder.slice(ICLOUD_PREFIX.length)), maxAge: ICLOUD_CACHE_SECONDS }));
  }

  if (p[1] === "track" && p.length === 2) {
    if (ride.archived) {
      const stored = JSON.parse((await env.RIDES.get(`track:${ride.id}`)) || "null") || emptyCollection();
      // The site asks for ?v=<ride version>, so edits (e.g. removed ranges) show at once.
      return json(withoutExcluded(stored, ride), 200, { "Cache-Control": "public, max-age=3600" });
    }
    if (!ride.startUtc || Date.parse(ride.startUtc) > Date.now()) return json(emptyCollection());
    // Cache per ride version so an admin edit (e.g. new start date) shows at once.
    const cacheKey = new Request(`https://cache.local/track/${ride.id}/${ride.version}`);
    return cached(cacheKey, ctx, async () => ({
      body: withoutExcluded(await deviceTrack(env, ride, new Date(ride.startUtc), ride.endUtc ? new Date(ride.endUtc) : new Date()), ride),
      maxAge: LIVE_CACHE_SECONDS,
    }));
  }
  throw httpError(404, "Not found");
}

function publicRide(ride) {
  return { ...ride, status: rideStatus(ride) };
}

function rideStatus(ride) {
  if (ride.archived) return "archived";
  if (ride.startUtc && Date.parse(ride.startUtc) <= Date.now()) return "live";
  return "planned";
}

// ---------- admin ----------

async function handleAdmin(request, env, url, p) {
  await requireAdmin(request, env);
  requireKv(env);
  const m = request.method;

  if (p[0] === "check" && m === "GET") return json({ ok: true });
  if (p[0] === "build-maps" && p.length === 1) return json(await buildMaps(request, env, url, m), 200, { "Cache-Control": "no-store" });
  // Same, for the "Get Ride Studio updates" workflow (admin page's Update button).
  if (p[0] === "update" && p.length === 1) return json(await buildMaps(request, env, url, m, "update.yml"), 200, { "Cache-Control": "no-store" });
  // Viewer password: GET → { private }, PUT { password } turns it on (or
  // changes it), PUT { password: null } turns it off.
  if (p[0] === "viewer" && p.length === 1) {
    if (m === "GET") return json({ private: !!(await getViewer(env)) });
    if (m === "PUT") {
      const body = await readJson(request);
      if (body.password == null || body.password === "") {
        await env.RIDES.delete("viewer");
        return json({ private: false });
      }
      const pw = String(body.password);
      if (pw.length < 4 || pw.length > 100) throw httpError(400, "Use 4 to 100 characters");
      const salt = crypto.randomUUID();
      await env.RIDES.put("viewer", JSON.stringify({ salt, hash: await sha256Hex(salt + pw) }));
      return json({ private: true });
    }
  }
  if (p[0] !== "rides") throw httpError(404, "Not found");

  if (p.length === 1 && m === "POST") {
    const body = await readJson(request);
    const name = cleanText(body.name, 80);
    if (!name) throw httpError(400, "Name is required");
    const ride = {
      id: `${slug(name)}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      intervalMin: 10,
      routes: [],
      archived: false,
      created: new Date().toISOString(),
    };
    applyRideFields(ride, body);
    await saveRide(env, ride);
    return json(publicRide(ride), 201);
  }

  const ride = await getRide(env, p[1]);

  // Private notes for this ride, sent from the route workshop. Only the
  // planner on a device signed in as admin shows them; never the public map.
  if (p[2] === "notes" && p.length === 3) {
    const key = `notes:${ride.id}`;
    const stored = JSON.parse((await env.RIDES.get(key)) || "[]");
    if (m === "GET") return json({ notes: stored }, 200, { "Cache-Control": "no-store" });
    if (m === "PUT") {
      // Notes from the files sent (sources) replace those files' earlier
      // notes; notes from other files stay. clear: true empties the list.
      const body = await readJson(request);
      const sources = new Set((Array.isArray(body.sources) ? body.sources : []).map((x) => cleanText(x, 120)));
      const fresh = cleanNotes(body.notes);
      const notes = body.clear ? fresh : stored.filter((n) => !sources.has(n.src)).concat(fresh).slice(0, 3000);
      await env.RIDES.put(key, JSON.stringify(notes));
      return json({ ok: true, count: notes.length, sent: fresh.length });
    }
    throw httpError(405, "GET or PUT");
  }

  if (p.length === 2) {
    if (m === "PUT") {
      const body = await readJson(request);
      applyRideFields(ride, body);
      if (Array.isArray(body.routes)) ride.routes = mergeRouteMeta(ride.routes, body.routes);
      await saveRide(env, ride);
      return json(publicRide(ride));
    }
    if (m === "DELETE") {
      await Promise.all([
        ...ride.routes.map((r) => env.RIDES.delete(`route:${ride.id}:${r.id}`)),
        env.RIDES.delete(`track:${ride.id}`),
        env.RIDES.delete(`trail:${ride.id}`),
        env.RIDES.delete(`ride:${ride.id}`),
        env.RIDES.delete(`notes:${ride.id}`),
      ]);
      await writeIndex(env, (await getIndex(env)).filter((r) => r.id !== ride.id));
      return json({ ok: true });
    }
  }

  if (p[2] === "routes" && p[3] && p.length === 4) {
    const rid = p[3];
    if (!/^[a-z0-9-]{1,60}$/.test(rid)) throw httpError(400, "Bad route id");
    if (m === "PUT") {
      const geo = validateLines(await readJson(request));
      await env.RIDES.put(`route:${ride.id}:${rid}`, JSON.stringify(geo));
      const existing = ride.routes.find((r) => r.id === rid);
      const role = url.searchParams.get("role") === "alt" ? "alt" : "main"; // any number of main routes
      const meta = existing || { id: rid, visible: true };
      meta.name = cleanText(url.searchParams.get("name"), 80) || meta.name || rid;
      const fileName = cleanText(url.searchParams.get("file"), 120);
      if (fileName) meta.fileName = fileName;
      meta.role = url.searchParams.get("role") ? role : meta.role || role;
      meta.points = countPoints(geo);
      meta.firstPoint = firstPoint(geo);
      meta.lastPoint = lastPoint(geo);
      meta.hasEle = hasEle(geo);
      meta.version = Date.now();
      if (!existing) ride.routes.push(meta);
      await saveRide(env, ride);
      return json(publicRide(ride));
    }
    if (m === "DELETE") {
      await env.RIDES.delete(`route:${ride.id}:${rid}`);
      ride.routes = ride.routes.filter((r) => r.id !== rid);
      if (ride.start && ride.start.route === rid) ride.start = null;
      await saveRide(env, ride);
      return json(publicRide(ride));
    }
  }

  if (p[2] === "archive" && m === "POST") {
    const body = await readJson(request, true);
    if (!ride.startUtc) throw httpError(400, "Set a start date first");
    const end = body.endUtc ? parseDate(body.endUtc, "endUtc") : new Date();
    const garmin = await deviceTrack(env, ride, new Date(ride.startUtc), end, true);
    const stored = JSON.parse((await env.RIDES.get(`track:${ride.id}`)) || "null");
    const track = stored ? mergeTracks(stored, garmin) : garmin; // keep any uploaded GPX points
    await env.RIDES.put(`track:${ride.id}`, JSON.stringify(track));
    ride.archived = true;
    ride.endUtc = end.toISOString();
    ride.trackPoints = track.features.length;
    await saveRide(env, ride);
    return json(publicRide(ride));
  }

  if (p[2] === "unarchive" && m === "POST") {
    ride.archived = false;
    await saveRide(env, ride);
    return json(publicRide(ride));
  }

  if (p[2] === "track" && m === "PUT") {
    const upload = validatePoints(await readJson(request));
    const stored = JSON.parse((await env.RIDES.get(`track:${ride.id}`)) || "null");
    const track = stored && url.searchParams.get("mode") !== "replace" ? mergeTracks(stored, upload) : upload;
    await env.RIDES.put(`track:${ride.id}`, JSON.stringify(track));
    ride.trackPoints = track.features.length;
    await saveRide(env, ride);
    return json(publicRide(ride));
  }

  if (p[2] === "trail" && p.length === 3 && m === "PUT") {
    const upload = validateTrail(await readJson(request));
    const lo = upload[0][0], hi = upload[upload.length - 1][0];
    const stored = JSON.parse((await env.RIDES.get(`trail:${ride.id}`)) || "[]");
    // A re-upload of the same day (or the same ride from Strava and Garmin)
    // replaces what was there instead of interleaving two versions.
    const trail = stored.filter((q) => q[0] < lo || q[0] > hi).concat(upload).sort((x, y) => x[0] - y[0]);
    if (trail.length > MAX_TRAIL_POINTS) throw httpError(413, "Too many recorded-track points for one ride");
    await env.RIDES.put(`trail:${ride.id}`, JSON.stringify(trail));
    ride.trailPoints = trail.length;
    ride.trailVersion = Date.now();
    await saveRide(env, ride);
    return json(publicRide(ride));
  }

  if (p[2] === "trail" && p.length === 3 && m === "DELETE") {
    await env.RIDES.delete(`trail:${ride.id}`);
    ride.trailPoints = 0;
    ride.trailVersion = Date.now();
    await saveRide(env, ride);
    return json(publicRide(ride));
  }

  throw httpError(404, "Not found");
}

function applyRideFields(ride, body) {
  if ("name" in body) ride.name = cleanText(body.name, 80) || ride.name;
  if ("note" in body) ride.note = cleanText(body.note, 300);
  // Where the ride starts: a main route and which end (null = work it out).
  if ("start" in body) {
    const s = body.start;
    ride.start = s && typeof s.route === "string" && ride.routes.some((r) => r.id === s.route) ? { route: s.route, reverse: !!s.reverse } : null;
  }
  if ("startDate" in body) ride.startDate = /^\d{4}-\d{2}-\d{2}$/.test(body.startDate || "") ? body.startDate : null;
  if ("startUtc" in body) ride.startUtc = body.startUtc ? parseDate(body.startUtc, "startUtc").toISOString() : null;
  if ("endUtc" in body) ride.endUtc = body.endUtc ? parseDate(body.endUtc, "endUtc").toISOString() : null;
  if ("intervalMin" in body) {
    const n = Math.round(Number(body.intervalMin));
    if (!(n >= 1 && n <= 240)) throw httpError(400, "Update interval must be 1–240 minutes");
    ride.intervalMin = n;
  }
  if ("excluded" in body) {
    const list = Array.isArray(body.excluded) ? body.excluded : [];
    if (list.length > 300) throw httpError(400, "Too many removed ranges");
    ride.excluded = list
      .map((r) => {
        const from = parseDate(r?.from, "from"), to = parseDate(r?.to, "to");
        if (to <= from) throw httpError(400, "A removed range must end after it starts");
        return { from: from.toISOString(), to: to.toISOString(), label: cleanText(r.label, 120) };
      })
      .sort((a, b) => a.from.localeCompare(b.from));
    ride.trailVersion = Date.now(); // recorded tracks are filtered too
  }
  if ("photosFolderId" in body) {
    const id = String(body.photosFolderId || "");
    if (id && !/^[A-Za-z0-9_-]{10,80}$/.test(id)) throw httpError(400, "Bad Drive folder or iCloud album id");
    ride.photosFolderId = id || null;
  }
}

// Only lets the admin page reorder, rename, re-role or hide existing routes.
function mergeRouteMeta(current, incoming) {
  const byId = new Map(current.map((r) => [r.id, r]));
  const out = [];
  incoming.forEach((r) => {
    const cur = byId.get(r.id);
    if (!cur) return;
    cur.name = cleanText(r.name, 80) || cur.name;
    cur.role = r.role === "main" ? "main" : "alt";
    cur.visible = r.visible !== false;
    out.push(cur);
    byId.delete(r.id);
  });
  byId.forEach((r) => out.push(r));
  return out;
}

// ---------- viewer password (optional; set on the admin page) ----------
// KV "viewer" = { salt, hash } when the tracker is private. Viewers send the
// password as X-View-Key (or ?k= for links); the admin password works too.

async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function getViewer(env) {
  if (!env.RIDES) return null;
  return JSON.parse((await env.RIDES.get("viewer")) || "null");
}
// → true if the tracker is private (and the viewer got in); throws 401 if not allowed.
async function requireViewer(request, env, url) {
  const v = await getViewer(env);
  if (!v) return false;
  const given = request.headers.get("X-View-Key") || url.searchParams.get("k") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (given && env.ADMIN_PASSWORD && given === env.ADMIN_PASSWORD) return true;
  if (given && (await sha256Hex(v.salt + given)) === v.hash) return true;
  throw httpError(401, given ? "Wrong password" : "This tracker is private");
}

async function requireAdmin(request, env) {
  if (!env.ADMIN_PASSWORD) throw httpError(500, "ADMIN_PASSWORD secret is not set on the Worker");
  const given = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(env.ADMIN_PASSWORD)),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  if (diff !== 0 || !given) throw httpError(401, "Wrong password");
}

// ---------- storage ----------

function requireKv(env) {
  if (!env.RIDES) throw httpError(500, "KV binding RIDES is not set on the Worker");
}

async function getIndex(env) {
  return JSON.parse((await env.RIDES.get("rides")) || "[]");
}

async function writeIndex(env, list) {
  list.sort((a, b) => String(b.startUtc || b.created).localeCompare(String(a.startUtc || a.created)));
  await env.RIDES.put("rides", JSON.stringify(list));
}

async function getRide(env, id) {
  if (!id || !/^[a-z0-9-]{1,100}$/.test(id)) throw httpError(404, "No such ride");
  const ride = JSON.parse((await env.RIDES.get(`ride:${id}`)) || "null");
  if (!ride) throw httpError(404, "No such ride");
  return ride;
}

async function saveRide(env, ride) {
  ride.version = Date.now();
  await env.RIDES.put(`ride:${ride.id}`, JSON.stringify(ride));
  const summary = {
    id: ride.id,
    name: ride.name,
    startDate: ride.startDate || null,
    startUtc: ride.startUtc || null,
    endUtc: ride.endUtc || null,
    archived: !!ride.archived,
    created: ride.created,
  };
  const list = (await getIndex(env)).filter((r) => r.id !== ride.id);
  list.push(summary);
  await writeIndex(env, list);
}

// ---------- GeoJSON validation ----------

function validateLines(geo) {
  const features = (geo?.features || []).filter((f) =>
    ["LineString", "MultiLineString", "Point"].includes(f?.geometry?.type),
  );
  if (!features.some((f) => f.geometry.type !== "Point")) throw httpError(400, "Route has no lines");
  features.forEach((f) => checkCoords(f.geometry.coordinates));
  return { type: "FeatureCollection", features: features.map((f) => ({ type: "Feature", properties: { name: f.properties?.name || null }, geometry: f.geometry })) };
}

function validatePoints(geo) {
  const features = (geo?.features || []).filter(
    (f) => f?.geometry?.type === "Point" && !Number.isNaN(Date.parse(f.properties?.timestamp)),
  );
  if (!features.length) throw httpError(400, "Track has no timestamped points");
  features.forEach((f) => checkCoords(f.geometry.coordinates));
  return { type: "FeatureCollection", features };
}

// [[unixSec, lon, lat, ele?], …] → validated, rounded, sorted, one point per second.
// Elevation (metres) is kept when present.
function validateTrail(body) {
  const pts = Array.isArray(body?.points) ? body.points : [];
  const out = new Map();
  pts.forEach((q) => {
    if (!Array.isArray(q)) return;
    const [t, lon, lat, ele] = q.map((v) => (v === null || v === undefined ? NaN : Number(v)));
    if (!(Number.isInteger(t) && t > 946684800 && Math.abs(lon) <= 180 && Math.abs(lat) <= 90)) return;
    const p = [t, Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5];
    if (Number.isFinite(ele) && Math.abs(ele) < 9000) p.push(Math.round(ele * 10) / 10);
    out.set(t, p);
  });
  if (!out.size) throw httpError(400, "Recorded track has no timestamped points");
  return [...out.values()].sort((x, y) => x[0] - y[0]);
}

function checkCoords(c) {
  if (typeof c[0] === "number") {
    if (!(Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90)) throw httpError(400, "Coordinates out of range");
    return;
  }
  c.forEach(checkCoords);
}

function countPoints(geo) {
  const n = (c) => (typeof c[0] === "number" ? 1 : c.reduce((s, x) => s + n(x), 0));
  return geo.features.reduce((s, f) => s + n(f.geometry.coordinates), 0);
}

// Coordinates may carry elevation in metres as a 3rd value.
function hasEle(geo) {
  const line = geo.features.find((f) => f.geometry.type === "LineString");
  return !!line && Number.isFinite(line.geometry.coordinates[0][2]);
}

function lastPoint(geo) {
  const lines = geo.features.filter((f) => f.geometry.type !== "Point");
  let c = lines[lines.length - 1].geometry.coordinates;
  while (typeof c[c.length - 1][0] !== "number") c = c[c.length - 1];
  const p = c[c.length - 1];
  return [p[0], p[1]];
}

function firstPoint(geo) {
  const line = geo.features.find((f) => f.geometry.type !== "Point");
  let c = line.geometry.coordinates;
  while (typeof c[0] !== "number") c = c[0];
  return [c[0], c[1]];
}

// Garmin can log two events in the same second, so key on its event id;
// uploaded GPX points have no id and key on time + position instead.
function pointKey(f) {
  return f.properties.id || `${f.properties.timestamp}|${f.geometry.coordinates.join(",")}`;
}

function mergeTracks(a, b) {
  const seen = new Map();
  [...a.features, ...b.features].forEach((f) => seen.set(pointKey(f), f)); // later wins
  const features = [...seen.values()].sort((x, y) => x.properties.timestamp.localeCompare(y.properties.timestamp));
  return { type: "FeatureCollection", features };
}

// ---------- setup helpers ----------

// What the web pages need, all public (Google browser keys are protected by
// their website restriction, not by secrecy). Also says what's missing.
async function publicConfig(env) {
  const v = (k) => String(env[k] || "").trim();
  const priv = !!(env.RIDES && (await getViewer(env)));
  return {
    private: priv,
    device: device(), // "garmin" or "spot" (beta)
    mapshareId: priv || device() !== "garmin" ? "" : MAPSHARE_ID, // a private tracker doesn't hand out its MapShare name
    mapshareSet: !!MAPSHARE_ID,
    spotSet: !!SPOT_FEED_ID,
    googleMapsKey: v("GOOGLE_MAPS_KEY"),
    googleDriveKey: v("GOOGLE_DRIVE_KEY"),
    storage: !!env.RIDES,
    adminPassword: !!env.ADMIN_PASSWORD,
    workerVersion: WORKER_VERSION,
  };
}

// Ask Garmin for this MapShare's latest point (setup page check).
async function mapshareCheck() {
  if (!MAPSHARE_ID) return { ok: false, problem: "no-id" };
  const res = await garminFetch(`https://share.garmin.com/Feed/Share/${encodeURIComponent(MAPSHARE_ID)}`);
  if (res.status === 401 || res.status === 403) return { ok: false, problem: "password", status: res.status };
  if (!res.ok) return { ok: false, problem: "not-found", status: res.status };
  const text = await res.text();
  if (!/<kml/i.test(text)) return { ok: false, problem: "not-found", status: res.status };
  const pts = parseGarminKml(text);
  const last = pts.sort((a, b) => b.properties.timestamp.localeCompare(a.properties.timestamp))[0];
  return { ok: true, points: pts.length, last: last ? last.properties.timestamp : null };
}

// ---------- removed time ranges ----------

function excludedRanges(ride) {
  return (ride.excluded || []).map((r) => [Date.parse(r.from), Date.parse(r.to)]);
}

function inRanges(ms, ranges) {
  return ranges.some(([a, b]) => ms >= a && ms <= b);
}

function withoutExcluded(track, ride) {
  const ranges = excludedRanges(ride);
  if (!ranges.length) return track;
  return { ...track, features: track.features.filter((f) => !inRanges(Date.parse(f.properties.timestamp), ranges)) };
}

function emptyCollection() {
  return { type: "FeatureCollection", features: [] };
}

// ---------- Garmin ----------

// The ride's pings from whichever device is set up.
async function deviceTrack(env, ride, d1, d2, force = false) {
  if (device() === "spot") return spotTrack(env, ride, d1, d2, force);
  return garminTrack(d1, d2);
}

async function garminTrack(d1, d2) {
  if (d2 <= d1) return emptyCollection();
  // A ride is capped at its first MAX_RANGE_DAYS (keeps Garmin requests
  // well under the Workers subrequest limit). Archive rides when done.
  const end = Math.min(d2.getTime(), d1.getTime() + MAX_RANGE_DAYS * 86400000);
  const chunks = [];
  for (let s = d1.getTime(); s < end; s += CHUNK_DAYS * 86400000) {
    chunks.push([new Date(s), new Date(Math.min(s + CHUNK_DAYS * 86400000, end))]);
  }
  const results = await Promise.all(chunks.map(([a, b]) => fetchGarmin(a, b)));
  const seen = new Set();
  const features = [];
  results.forEach((kml) =>
    parseGarminKml(kml).forEach((f) => {
      const key = f.properties.id || f.properties.timestamp;
      if (!seen.has(key)) {
        seen.add(key);
        features.push(f);
      }
    }),
  );
  features.sort((a, b) => a.properties.timestamp.localeCompare(b.properties.timestamp));
  return { type: "FeatureCollection", features };
}

function garminDate(d) {
  return d.toISOString().slice(0, 16) + "z"; // 2026-07-04T00:00z
}

// A MapShare with a password: Garmin's feed takes it as Basic auth. The user
// name isn't documented, so try a blank one, then the MapShare name, and
// remember which worked.
let MAPSHARE_PASSWORD = "";
let garminUser = null; // "" or the MapShare name, once one has worked
let lastAuthUser = null; // user name the latest garminFetch got in with (null: none)
async function garminFetch(url) {
  const plain = { "User-Agent": "ride-tracker" };
  lastAuthUser = null;
  if (!MAPSHARE_PASSWORD) return fetch(url, { headers: plain });
  const users = garminUser != null ? [garminUser] : ["", MAPSHARE_ID];
  let res;
  for (const u of users) {
    res = await fetch(url, { headers: { ...plain, Authorization: `Basic ${btoa(`${u}:${MAPSHARE_PASSWORD}`)}` } });
    if (res.status !== 401 && res.status !== 403) { garminUser = u; lastAuthUser = u; return res; }
  }
  garminUser = null;
  return res;
}

async function fetchGarmin(d1, d2) {
  const u = `https://share.garmin.com/Feed/Share/${MAPSHARE_ID}?d1=${garminDate(d1)}&d2=${garminDate(d2)}`;
  const res = await garminFetch(u);
  if (!res.ok) throw httpError(502, `Garmin returned ${res.status}`);
  return res.text();
}

// Garmin field → output property. Everything else (name, IMEI…) stays private.
const GARMIN_FIELDS = {
  Id: "id",
  Event: "event",
  Text: "text",
  Elevation: "elevation",
  Velocity: "velocity",
  Course: "course",
  "Valid GPS Fix": "validFix",
  "Device Type": "device",
};
const NUMERIC_FIELDS = new Set(["elevation", "velocity", "course"]); // metres, km/h, degrees

export function parseGarminKml(kml) {
  const out = [];
  for (const pm of blocks(kml, "Placemark")) {
    const when = inner(pm, "when");
    const coords = inner(inner(pm, "Point") || "", "coordinates");
    if (!when || !coords) continue;
    const [lon, lat] = coords.trim().split(",").map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const props = { timestamp: normalizeTimestamp(when.trim()) };
    const re = /<Data\s+name="([^"]+)"\s*>\s*<value>([\s\S]*?)<\/value>/g;
    let m;
    while ((m = re.exec(pm))) {
      const key = GARMIN_FIELDS[m[1]];
      const value = decodeXml(m[2]).trim();
      if (!key || !value) continue;
      props[key] = NUMERIC_FIELDS.has(key) ? parseFloat(value) : value;
    }
    out.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [lon, lat] } });
  }
  return out;
}

// ---------- SPOT (beta) ----------
// SPOT's public feed API: https://www.findmespot.com/en-us/Support/SPOT-Gen4/Get-Help/General/SPOT-API-Support
// Newest 50 messages per page (?start=51 for the next 50), only the last 7
// days, and "allow at least 2.5 minutes between calls of the same feed".
// So the Worker keeps what it has seen in KV (spot:<rideId>) and asks again
// at most every SPOT_MIN_SECONDS.
const SPOT_MIN_SECONDS = 180;
const SPOT_PAGE = 50;
const SPOT_EVENTS = {
  TRACK: "Tracking message",
  "EXTREME-TRACK": "Tracking message",
  "UNLIMITED-TRACK": "Tracking message",
  NEWMOVEMENT: "Started moving",
  STOP: "Tracking turned off from device (SPOT stop)", // a camp tent, like Garmin's
  OK: "OK check-in",
  CUSTOM: "Custom message",
  HELP: "Help message",
  "HELP-CANCEL": "Help cancelled",
  POI: "Point of interest",
};

async function spotFetch(file, params = {}) {
  const q = new URLSearchParams(params);
  if (SPOT_FEED_PASSWORD) q.set("feedPassword", SPOT_FEED_PASSWORD);
  const qs = q.toString();
  const res = await fetch(`https://api.findmespot.com/spot-main-web/consumer/rest-api/2.0/public/feed/${encodeURIComponent(SPOT_FEED_ID)}/${file}${qs ? `?${qs}` : ""}`, {
    headers: { "User-Agent": "ride-studio", Accept: "application/json" },
  });
  if (!res.ok) throw httpError(502, `SPOT returned ${res.status}`);
  let body;
  try { body = await res.json(); } catch (e) { throw httpError(502, "SPOT sent something unexpected"); }
  const r = body.response || {};
  if (r.errors) {
    const e = [].concat(r.errors.error || [])[0] || {};
    return { messages: [], error: { code: String(e.code || ""), text: String(e.text || e.description || "") } };
  }
  return { messages: [].concat(r.feedMessageResponse?.messages?.message || []) };
}

// A SPOT message → the same point shape as a Garmin ping. The device's name
// and ID stay private, as with Garmin.
function spotFeature(m) {
  const lat = Number(m.latitude), lon = Number(m.longitude), t = Number(m.unixTime) * 1000;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(t) || (lat === 0 && lon === 0)) return null;
  if (m.hidden === 1 || m.hidden === true || m.hidden === "1") return null;
  const props = { timestamp: normalizeTimestamp(new Date(t).toISOString()), id: `spot-${m.id}`, event: SPOT_EVENTS[m.messageType] || String(m.messageType || "") };
  if (m.messageContent) props.text = String(m.messageContent).slice(0, 500);
  const alt = Number(m.altitude);
  if (Number.isFinite(alt) && alt !== 0) props.elevation = alt;
  return { type: "Feature", properties: props, geometry: { type: "Point", coordinates: [lon, lat] } };
}

// Ask SPOT for new messages (not more often than SPOT allows) and add them to
// what's saved for this ride.
async function spotRefresh(env, ride, force = false) {
  const key = `spot:${ride.id}`;
  const st = JSON.parse((await env.RIDES.get(key)) || "null") || { fetchedAt: 0, nextStart: null, features: [] };
  if (!force && Date.now() - st.fetchedAt < SPOT_MIN_SECONDS * 1000) return st;
  // One check per feed at a time, across all visitors near this data centre.
  const gate = new Request(`https://cache.local/spot-gate/${SPOT_FEED_ID}`);
  if (!force && (await caches.default.match(gate))) return st;
  await caches.default.put(gate, new Response("1", { headers: { "Cache-Control": `max-age=${SPOT_MIN_SECONDS}` } }));
  st.fetchedAt = Date.now();
  const got = await spotFetch("message.json", st.nextStart ? { start: String(st.nextStart) } : {});
  st.error = got.error && !/no displayable/i.test(got.error.text) ? got.error : null;
  const startMs = Date.parse(ride.startUtc || 0) || 0;
  const have = new Set(st.features.map((f) => f.properties.id));
  const overlap = got.messages.some((m) => have.has(`spot-${m.id}`));
  for (const m of got.messages) {
    const f = spotFeature(m);
    if (!f || have.has(f.properties.id) || Date.parse(f.properties.timestamp) < startMs) continue;
    have.add(f.properties.id);
    st.features.push(f);
  }
  st.features.sort((a, b) => a.properties.timestamp.localeCompare(b.properties.timestamp));
  if (st.features.length > MAX_TRAIL_POINTS) st.features = st.features.slice(-MAX_TRAIL_POINTS);
  // A full page with nothing already saved means older messages are waiting
  // (the first check, or a long time with nobody looking): read the next page
  // of 50 at the next check, until it joins up or reaches the ride's start.
  const oldest = Math.min(...got.messages.map((m) => Number(m.unixTime) * 1000).filter(Number.isFinite));
  const more = got.messages.length >= SPOT_PAGE && !overlap && oldest > startMs && oldest > Date.now() - 7 * 86400000;
  st.nextStart = more ? (st.nextStart || 1) + SPOT_PAGE : null;
  await env.RIDES.put(key, JSON.stringify(st));
  return st;
}

async function spotTrack(env, ride, d1, d2, force = false) {
  requireKv(env);
  let st;
  try {
    st = await spotRefresh(env, ride, force);
  } catch (e) {
    st = JSON.parse((await env.RIDES.get(`spot:${ride.id}`)) || "null"); // SPOT unreachable: show what's saved
    if (!st) throw e;
  }
  const a = d1.getTime(), b = d2.getTime();
  const features = st.features.filter((f) => { const t = Date.parse(f.properties.timestamp); return t >= a && t <= b; });
  return { type: "FeatureCollection", features };
}

// Setup page check: does SPOT answer for this feed, and what's the latest message?
async function spotCheck() {
  if (!SPOT_FEED_ID) return { ok: false, problem: "no-id" };
  const gate = new Request(`https://cache.local/spot-check/${SPOT_FEED_ID}`);
  const hit = await caches.default.match(gate);
  if (hit) return hit.json();
  let out;
  try {
    const got = await spotFetch("latest.json");
    if (got.error && /no displayable/i.test(got.error.text)) out = { ok: true, points: 0, last: null };
    else if (got.error) out = { ok: false, problem: /password|auth/i.test(got.error.text) ? "password" : "not-found", detail: got.error.text };
    else {
      const last = got.messages.map((m) => Number(m.unixTime) * 1000).filter(Number.isFinite).sort((x, y) => y - x)[0];
      out = { ok: true, points: got.messages.length, last: last ? new Date(last).toISOString() : null };
    }
  } catch (e) {
    out = { ok: false, problem: "unreachable", detail: String(e.message || e) };
  }
  await caches.default.put(gate, new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${SPOT_MIN_SECONDS}` } }));
  return out;
}

// ---------- iCloud Shared Album (beta) ----------
// Apple has no public API for shared albums, so this reads an album the way
// its own web page does. Two kinds of link:
//   photos.icloud.com/shared/album/<token>  (iOS / macOS 26 and later): CloudKit.
//     public/records/resolve swaps the link for a short-lived anonymous pass
//     and the album's database partition; shared/changes/zone then lists the
//     album (photo records with signed download links, ~20 min).
//   www.icloud.com/sharedalbum/#<token>   (older "Public Website" albums):
//     the sharedstreams webstream + webasseturls calls.
// Either could change without notice: hence "beta". Download links expire,
// so the list is cached for 10 minutes only.
const ICLOUD_PREFIX = "icloud-";
const ICLOUD_CACHE_SECONDS = 600;
const CK_BASE = "https://ckdatabasews.icloud.com/database/1/com.apple.photos.cloud/production";
// [field prefix, which record has it]: JPEG renditions for pictures, then video renditions.
const CK_STILLS = ["resJPEGThumb", "resJPEGMed", "resJPEGFull"];
const CK_CLIPS = ["resVidSmall", "resVidMed", "resVidFull"];
const CK_KEYS = ["itemType", "resOriginalRes", "resOriginalFileType", "resOriginalWidth", "resOriginalHeight", "originalCreationDate",
  "masterRef", "assetDate", "addedDate", "isHidden", "isDeleted", "duration"]
  .concat(...[...CK_STILLS, ...CK_CLIPS].map((k) => [`${k}Res`, `${k}Width`, `${k}Height`, `${k}FileType`]));

// The kind of link from its token: old sharedstreams tokens start with A or B
// and are plain letters and digits; CloudKit "short GUIDs" may hold - and _.
const icloudKind = (token) => (/^[AB][A-Za-z0-9]{10,20}$/.test(token) ? "streams" : "cloudkit");

async function icloudPost(host, token, path, body) {
  const res = await fetch(`https://${host}/${token}/sharedstreams/${path}`, {
    method: "POST",
    headers: { "Content-Type": "text/plain", Origin: "https://www.icloud.com", "User-Agent": "ride-studio" },
    body: JSON.stringify(body),
  });
  return res;
}

async function ckPost(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain", Origin: "https://www.icloud.com", "User-Agent": "ride-studio" }, body: JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch (e) { /* not JSON */ }
  return { status: res.status, data };
}

// A new-style (CloudKit) album: its title and every record in it.
async function ckAlbum(token) {
  const q = new URLSearchParams({ remapEnums: "true", getCurrentSyncToken: "true", sharing_url_key: token });
  const r = await ckPost(`${CK_BASE}/public/records/resolve?${q}`, { shortGUIDs: [{ value: token }] });
  const result = r.data?.results?.[0];
  const code = result?.serverErrorCode;
  if (r.status === 404 || !result || code === "NOT_FOUND" || code === "BAD_REQUEST") throw httpError(404, "iCloud doesn't know this album");
  if (r.status !== 200 || code) throw httpError(502, `iCloud returned ${code || r.status}`);
  const pass = result.anonymousPublicAccess;
  if (result.requireAppleLogin || !pass?.token || !pass?.databasePartition) throw httpError(403, "This album isn't open to anyone with the link");
  const host = String(pass.databasePartition).replace(/\/+$/, "");
  if (!/^https:\/\/p\d+-ckdatabasews\.icloud\.com(:443)?$/.test(host)) throw httpError(502, "iCloud sent an unexpected address");
  q.set("publicAccessAuthToken", pass.token);
  const records = [];
  let syncToken = null;
  for (let page = 0; page < 40; page++) {
    const zone = { zoneID: result.zoneID, resultsLimit: 200, desiredKeys: CK_KEYS };
    if (syncToken) zone.syncToken = syncToken;
    const z = (await ckPost(`${host}/database/1/com.apple.photos.cloud/production/shared/changes/zone?${q}`, { zones: [zone] })).data?.zones?.[0];
    if (!z || z.serverErrorCode) throw httpError(502, `iCloud returned ${z?.serverErrorCode || "nothing"} listing the album`);
    records.push(...(z.records || []));
    if (!z.moreComing || !z.syncToken) break;
    syncToken = z.syncToken;
  }
  return { title: String(result.share?.fields?.["cloudkit.title"]?.value || ""), records };
}

// CloudKit records → the album items the pages use. A photo or video is a
// CPLMaster (the file) plus a CPLAsset (date taken, hidden, edits).
function ckItems(records) {
  const assetOf = new Map();
  for (const r of records) {
    const m = r.recordType === "CPLAsset" && !r.deleted && r.fields?.masterRef?.value?.recordName;
    if (m) assetOf.set(m, r);
  }
  const items = [];
  for (const r of records) {
    // Only files that are an item in the album (a CPLAsset points at them);
    // the zone also holds extras such as comment posts and their previews.
    if (r.recordType !== "CPLMaster" || r.deleted || !assetOf.has(r.recordName)) continue;
    const mf = r.fields || {}, af = assetOf.get(r.recordName).fields || {};
    if (af.isHidden?.value || af.isDeleted?.value) continue;
    const pick = (k) => { // a rendition from the asset (edited) or the master (original)
      const res = af[`${k}Res`]?.value || mf[`${k}Res`]?.value;
      if (!res?.downloadURL) return null;
      const src = af[`${k}Res`] ? af : mf;
      const type = String(src[`${k}FileType`]?.value || "");
      const ext = /mpeg-4|mp4/i.test(type) ? "mp4" : /quicktime|movie/i.test(type) ? "mov" : "jpg";
      return { url: String(res.downloadURL).replace("${f}", encodeURIComponent(`file.${ext}`)), w: Number(src[`${k}Width`]?.value) || 0, h: Number(src[`${k}Height`]?.value) || 0 };
    };
    const kind = String(mf.itemType?.value || mf.resOriginalFileType?.value || "");
    // A video by its type or length. (Live Photos also carry short clips in
    // resVid*, but they're photos.)
    const video = /movie|video|mpeg-4|mp4/i.test(kind) || Number(af.duration?.value) > 0;
    const stills = CK_STILLS.map(pick).filter(Boolean);
    if (!stills.length && /jpeg|png/i.test(String(mf.resOriginalFileType?.value || ""))) stills.push(pick("resOriginal"));
    const clips = video ? CK_CLIPS.map(pick).filter(Boolean) : [];
    if (video && !clips.length && /mpeg-4|mp4|quicktime/i.test(String(mf.resOriginalFileType?.value || ""))) clips.push(pick("resOriginal"));
    if (!stills.length && !clips.length) continue;
    const taken = Number(af.assetDate?.value ?? mf.originalCreationDate?.value);
    const added = Number(af.addedDate?.value);
    const thumb = stills.find((d) => d.w >= 200) || stills[0] || { url: "" };
    const big = stills[stills.length - 1] || thumb;
    // The sharpest clip up to 720p (short side), else the smallest there is.
    const byShort = clips.slice().sort((a, b) => Math.min(b.w, b.h) - Math.min(a.w, a.h));
    const play = byShort.find((c) => Math.min(c.w, c.h) && Math.min(c.w, c.h) <= 720) || byShort[byShort.length - 1];
    items.push({
      id: r.recordName,
      name: "",
      video,
      utcTime: new Date(Number.isFinite(taken) && taken > 0 ? taken : added || Date.now()).toISOString(),
      approxTime: !(Number.isFinite(taken) && taken > 0),
      thumb: thumb.url,
      big: big.url,
      play: video && play ? play.url : "",
      width: Number(mf.resOriginalWidth?.value) || big.w,
      height: Number(mf.resOriginalHeight?.value) || big.h,
    });
  }
  return items;
}

async function icloudStream(token) {
  if (!/^[A-Za-z0-9]{6,40}$/.test(token)) throw httpError(400, "Bad iCloud album link");
  // The album lives on one of Apple's servers; the first one says which.
  let host = "p23-sharedstreams.icloud.com";
  let res = await icloudPost(host, token, "webstream", { streamCtag: null });
  if (res.status === 330) {
    host = (await res.json())["X-Apple-MMe-Host"] || host;
    res = await icloudPost(host, token, "webstream", { streamCtag: null });
  }
  if (res.status === 404 || res.status === 403) throw httpError(404, "iCloud doesn't know this album, or its Public Website is off");
  if (!res.ok) throw httpError(502, `iCloud returned ${res.status}`);
  return { host, stream: await res.json() };
}

async function icloudAlbum(token) {
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(token)) throw httpError(400, "Bad iCloud album link");
  if (icloudKind(token) === "cloudkit") {
    const { title, records } = await ckAlbum(token);
    return { name: title, items: ckItems(records) };
  }
  const { host, stream } = await icloudStream(token);
  const photos = Array.isArray(stream.photos) ? stream.photos : [];
  const urls = {};
  for (let i = 0; i < photos.length; i += 100) {
    const res = await icloudPost(host, token, "webasseturls", { photoGuids: photos.slice(i, i + 100).map((x) => x.photoGuid) });
    if (res.ok) Object.assign(urls, (await res.json()).items || {});
  }
  const link = (ck) => (urls[ck] ? `https://${urls[ck].url_location}${urls[ck].url_path}` : "");
  const items = [];
  for (const ph of photos) {
    const ds = Object.entries(ph.derivatives || {})
      .map(([key, d]) => ({ key, w: Number(d.width) || 0, h: Number(d.height) || 0, size: Number(d.fileSize) || 0, url: link(d.checksum) }))
      .filter((d) => d.url);
    if (!ds.length) continue;
    const video = ph.mediaAssetType === "video" || ds.some((d) => /^\d+p$/i.test(d.key));
    const stills = ds.filter((d) => (video ? d.key === "PosterFrame" : true)).sort((a, b) => a.w - b.w);
    const clips = ds.filter((d) => /^\d+p$/i.test(d.key)).sort((a, b) => parseInt(b.key, 10) - parseInt(a.key, 10));
    const thumb = stills.find((d) => d.w >= 200) || stills[stills.length - 1] || ds[0];
    const big = stills[stills.length - 1] || thumb;
    const made = Date.parse(ph.dateCreated || "");
    const batch = Date.parse(ph.batchDateCreated || "");
    items.push({
      id: String(ph.photoGuid || ""),
      name: String(ph.caption || "").slice(0, 200),
      video,
      utcTime: new Date(Number.isFinite(made) ? made : batch).toISOString(),
      approxTime: !Number.isFinite(made), // only the time it was added to the album
      thumb: thumb.url,
      big: big.url,
      play: video ? (clips.find((d) => parseInt(d.key, 10) <= 720) || clips[0] || {}).url || "" : "",
      width: Number(ph.width) || big.w,
      height: Number(ph.height) || big.h,
    });
  }
  return { name: String(stream.streamName || ""), items };
}

// Admin page check while typing the link: the album's name and how many items.
async function icloudCheck(token, ctx) {
  try {
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(token)) throw httpError(400, "Bad iCloud album link");
    if (icloudKind(token) === "cloudkit") {
      const { title, records } = await ckAlbum(token);
      return { ok: true, name: title, count: ckItems(records).length, kind: "new" };
    }
    const { stream } = await icloudStream(token);
    return { ok: true, name: String(stream.streamName || ""), count: Array.isArray(stream.photos) ? stream.photos.length : 0, kind: "old" };
  } catch (e) {
    return { ok: false, problem: e.status === 404 ? "not-found" : e.status === 403 ? "not-public" : e.status === 400 ? "bad-link" : "unreachable", detail: String(e.message || e) };
  }
}

// ---------- offline planner maps ----------
// /tiles/<owner>/<repo>/<rideId>--<routeId>.pmtiles|.json → that file in the
// "offline-maps" release of github.com/<owner>/<repo> (built there by the
// Offline map workflow). GitHub doesn't allow the browser to read release
// files directly, so the Worker passes them through. Only for the site that
// asks: a browser on <owner>.github.io can't use it for someone else's repo.

async function offlineMap(request, owner, repo, name) {
  if (!/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) throw httpError(404, "Not found");
  if (!/^[a-z0-9-]{1,100}\.(pmtiles|json)$/.test(name)) throw httpError(404, "Not found");
  const origin = request.headers.get("Origin");
  if (origin && !new RegExp(`^https://${owner}\\.github\\.io$`, "i").test(origin)) throw httpError(403, "Not for this site");
  /** @type {Record<string, string>} */
  const headers = {};
  const range = request.headers.get("Range");
  if (range) headers.Range = range;
  const base = `https://github.com/${owner}/${repo}/releases/download/offline-maps/`;
  const upstream = await fetch(base + name + (name.endsWith(".json") ? `?t=${Date.now()}` : ""), { method: request.method, headers, redirect: "follow" });
  if (upstream.status === 404) throw httpError(404, "No offline map for this route yet");
  if (!upstream.ok) throw httpError(502, `GitHub returned ${upstream.status}`);
  const out = new Headers(corsHeaders());
  ["Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"].forEach((h) => {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  });
  out.set("Content-Type", name.endsWith(".json") ? "application/json" : "application/octet-stream");
  out.set("Cache-Control", name.endsWith(".json") ? "no-store" : "public, max-age=3600");
  out.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified");
  return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers: out });
}

// ---------- helpers ----------

function blocks(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  const found = [];
  let m;
  while ((m = re.exec(xml))) found.push(m[1]);
  return found;
}

function inner(xml, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? m[1] : null;
}

function decodeXml(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function normalizeTimestamp(t) {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? t : d.toISOString().replace(".000Z", "Z");
}

function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "ride";
}

function cleanText(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function parseDate(value, name) {
  const d = new Date(value);
  if (!value || Number.isNaN(d.getTime())) throw httpError(400, `${name} is not a valid date`);
  return d;
}

async function readJson(request, optional = false) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > MAX_UPLOAD_BYTES) throw httpError(413, "Upload too large");
  const text = await request.text();
  if (text.length > MAX_UPLOAD_BYTES) throw httpError(413, "Upload too large");
  if (!text && optional) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, "Body must be JSON");
  }
}

async function cached(cacheKey, ctx, produce) {
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const { body, maxAge } = await produce();
  const res = json(body, 200, { "Cache-Control": `public, max-age=${maxAge}` });
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}

// ---------- offline maps: build now ----------

// Starts (POST) or reports on (GET) the repo's "Offline map" GitHub workflow,
// so the planner can get maps for routes added on the road without waiting
// for the daily run. Needs the GITHUB_TOKEN secret; without it the planner
// links to GitHub's own "Run workflow" button instead.
const DEFAULT_GITHUB_REPO = "";

// This Worker's version. A kit release that changes the Worker raises it (and
// "worker" in site/version.json), so the admin page knows to ask for the new
// code to be pasted into Cloudflare.
const WORKER_VERSION = 1;
async function buildMaps(request, env, url, method, workflow = "offline-map.yml") {
  const asked = method === "POST" ? (await readJson(request).catch(() => ({}))).repo : url.searchParams.get("repo");
  const repo = String(env.GITHUB_REPO || DEFAULT_GITHUB_REPO || asked || "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw httpError(400, "Unknown GitHub repository");
  if (!env.GITHUB_TOKEN) throw httpError(501, "One-tap GitHub actions aren't set up (no GITHUB_TOKEN secret on the Worker)");
  const gh = (path, init = {}) => fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ride-tracker-worker", ...(init.body ? { "Content-Type": "application/json" } : {}) },
  });
  if (method === "POST") {
    const res = await gh("/dispatches", { method: "POST", body: JSON.stringify({ ref: String(env.GITHUB_BRANCH || "main") }) });
    if (res.status !== 204) {
      const why = res.status === 401 ? "GitHub didn't accept the token (expired or mistyped?)" : res.status === 403 || res.status === 404 ? "the token can't run this repo's workflows (it needs Actions: read and write on this repo)" : `GitHub answered ${res.status}`;
      throw httpError(502, why);
    }
    return { ok: true, started: new Date().toISOString() };
  }
  if (method !== "GET") throw httpError(405, "GET or POST");
  const res = await gh("/runs?per_page=1");
  if (res.status === 401) return { status: "token", tokenProblem: "GitHub didn't accept the token (expired or revoked?)" };
  if (!res.ok) throw httpError(502, `GitHub answered ${res.status}`);
  // GitHub says when a fine-grained token expires, e.g. "2027-12-15 09:00:00 +0900" (absent: never).
  const exp = (res.headers.get("github-authentication-token-expiration") || "").trim()
    .replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ?(?:UTC|([+-]\d\d)(\d\d))$/, (_, d, t, h, m) => `${d}T${t}${h ? `${h}:${m}` : "Z"}`);
  const tokenExpires = exp && !Number.isNaN(Date.parse(exp)) ? new Date(exp).toISOString() : null;
  const run = ((await res.json()).workflow_runs || [])[0];
  return { tokenExpires, ...(run ? { status: run.status, conclusion: run.conclusion, created: run.created_at, url: run.html_url } : { status: "none" }) };
}

function cleanNotes(list) {
  const num = (v, lo, hi) => (Number.isFinite(+v) && +v >= lo && +v <= hi ? +v : null);
  return (Array.isArray(list) ? list : []).slice(0, 3000).map((n) => ({
    id: cleanText(n.id, 40),
    lat: num(n.lat, -90, 90),
    lng: num(n.lng, -180, 180),
    title: cleanText(n.title, 80),
    note: cleanText(n.note, 600),
    kind: cleanText(n.kind, 20),
    letter: cleanText(n.letter, 2),
    color: /^#[0-9a-f]{6}$/i.test(n.color || "") ? n.color : "#ffd400",
    src: cleanText(n.src, 120),
  })).filter((n) => n.lat != null && n.lng != null);
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Range, X-View-Key",
    "Access-Control-Max-Age": "86400",
  };
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(), ...extra },
  });
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
