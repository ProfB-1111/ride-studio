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
 *   ADMIN_PASSWORD    secret: Base Camp's password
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
 * Recorded tracks by themselves (beta, optional): finished rides become
 * recorded tracks (same as "Add GPX files" on Base Camp), from
 *   Garmin Connect: GARMIN_CONNECT_KEY (secret), a Personal API key, or
 *   Ride with GPS: RWGPS_API_KEY and RWGPS_CLIENT_ID (text), RWGPS_CLIENT_SECRET
 *   and RWGPS_API_SECRET (secrets), then "Connect Ride with GPS" on Base Camp.
 * See "Recorded tracks by themselves" further down.
 *
 * Private tracker (optional): turn on on Base Camp. Then ride data and
 * offline maps need the viewer password (header X-View-Key, or ?k=); the
 * admin password works too. Stored hashed in KV ("viewer").
 *
 *   /config                         the public settings above, for the web pages
 *   /mapshare-check                 does Garmin answer for MAPSHARE_ID? (setup page)
 *   /spot-check                     does SPOT answer for SPOT_FEED_ID? (setup page, beta)
 *   /icloud-check/<token>           does this iCloud Shared Album have a public website? (Base Camp, beta)
 *   /tiles/<owner>/<repo>/<file>    offline planner map from that GitHub repo's "offline-maps" release
 *   POST /rwgps/webhook             Ride with GPS change notices (signed with RWGPS_API_SECRET; beta)
 *   /rwgps/callback                 where Ride with GPS sends you back after "Connect" (beta)
 *
 * Public (GET):
 *   /rides                          ride summaries, newest first
 *   /rides/<id>                     one ride, incl. route list
 *   /rides/<id>/routes/<rid>        a route as GeoJSON
 *   /rides/<id>/track               GPS pings as GeoJSON (live or archived)
 *   /rides/<id>/trail               recorded device track: [[unixSec, lon, lat, ele?], …] sorted by time
 *   /rides/<id>/icloud              the ride's iCloud Shared Album (beta; photosFolderId "icloud-<token>"):
 *                                   {name, items: [{id, name, video, utcTime, approxTime, thumb, big, play, width, height}]}
 *   /rides/<id>/social              messages, kudos per day and votes per photo (see "Messages, kudos
 *                                   and photo votes" further down);  /rides/<id>/votes: the votes alone
 *
 * Public (POST), for everyone following:
 *   /rides/<id>/messages            {device, name, text}
 *   /rides/<id>/messages/<mid>      {device, text} changes it, {device, remove: true} takes it away;
 *                                   only from the browser that wrote it
 *   /rides/<id>/kudos               {device, day}      one per browser per day, live rides only
 *   /rides/<id>/votes               {device, photos}   all the photos this browser has a heart on
 *
 * Admin (Authorization: Bearer <ADMIN_PASSWORD>):
 *   GET    /admin/check
 *   GET    /admin/friends     friends' map links for the Map tab;  PUT /admin/friends  [{ name, url }]
 *   GET    /admin/key-dates   when the rider's keys run out;  PUT /admin/key-dates  {key: "cloudflare"|"garmin", date: "2027-12-30" | ""}
 *   GET    /admin/workshop[?meta=1]   the Route workshop's saved files and POIs (or when/where they were saved)
 *   PUT    /admin/workshop?device=&files=&pois=   save them (replaces the saved copy)
 *   POST   /admin/build-maps                  start the "Offline map" GitHub workflow now (needs the optional
 *                                             secret GITHUB_TOKEN: a fine-grained token for this repo with
 *                                             Actions read & write) {repo?}
 *   GET/PUT /admin/rides/:id/notes            private notes for the planner {notes, sources, clear?}
 *   POST/GET /admin/update                    same, for the "Get Ride Studio updates" workflow
 *   POST   /admin/update-worker {what: "update"|"undo"|"check", repo?}   start the "Update Worker" workflow
 *   GET    /admin/update-worker               its latest run, plus {id, title}; status "off" (no GITHUB_TOKEN)
 *                                             or "missing" (this copy has no such workflow yet)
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
 *   GET    /admin/autotrack                   recorded tracks by themselves (beta): {garmin, rwgps}, each
 *                                             {configured, connected, checked, error, log, unmatched, pending}
 *   POST   /admin/autotrack/<src>/check       ask Garmin Connect / Ride with GPS for new activities now
 *   GET    /admin/autotrack/<src>/file/<id>   the activity's file (ZIP or GPX), passed through
 *   POST   /admin/autotrack/<src>/done/<id> {ride, points, raw}   Base Camp added it: log it
 *   POST   /admin/rwgps/connect {back}        → {url} to send the browser to Ride with GPS's sign-in
 *   POST   /admin/rwgps/disconnect            forget (and revoke) the Ride with GPS connection
 *   GET/PUT /admin/rider {name}               the rider's name on messages, thoughts and picks
 *   POST   /admin/rides/<id>/messages         the rider's own message {text}
 *   PUT    /admin/rides/<id>/thoughts         the rider's thoughts on a day {day, text}; no text removes them
 *   PUT    /admin/rides/<id>/messages/<mid>   change one of the rider's own {text}
 *   DELETE /admin/rides/<id>/messages/<mid>   take any message away
 *   PUT    /admin/rides/<id> also takes hidden (not in Rides), highlight ([up to 3 photo ids, first one largest] | null) and
 *                                             card (what the Rides page draws)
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
      // Ride with GPS (beta): signed webhook, and the OAuth return address.
      if (parts[0] === "rwgps" && parts.length === 2) {
        requireKv(env);
        if (parts[1] === "webhook" && request.method === "POST") return await rwgpsWebhook(request, env, ctx);
        if (parts[1] === "callback" && request.method === "GET") return await rwgpsCallback(env, ctx, url);
      }
      if (parts[0] === "rides" && (parts.length === 3 || parts.length === 4) && request.method === "POST") {
        requireKv(env);
        await requireViewer(request, env, url); // a private tracker: only with the password
        return await socialPost(request, env, await getRide(env, parts[1]), parts[2], parts[3]);
      }
      if (request.method !== "GET") throw httpError(405, "GET only");
      if (parts[0] === "config" && parts.length === 1) return json(await publicConfig(env), 200, { "Cache-Control": "no-store" });
      if (parts[0] === "mapshare-check" && parts.length === 1) return json(await mapshareCheck(), 200, { "Cache-Control": "no-store" });
      if (parts[0] === "icloud-check" && parts.length === 2) return json(await icloudCheck(parts[1], ctx), 200, { "Cache-Control": "no-store" });
      if (parts[0] === "spot-check" && parts.length === 1) return json(await spotCheck(), 200, { "Cache-Control": "no-store" });
      if (parts[0] === "rides") {
        if (env.RIDES) ctx.waitUntil(atMaybeSync(env).catch(() => {}));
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

  // Cron Trigger (needed for SPOT): keep saving SPOT positions while
  // nobody is looking at the map, since SPOT forgets them after 7 days.
  // Also checks Garmin Connect / Ride with GPS (beta) for finished rides, if set up.
  async scheduled(event, env, ctx) {
    readDeviceSettings(env);
    if (env.RIDES) ctx.waitUntil(atSyncAll(env).catch(() => {})); // recorded tracks by themselves (beta), if set up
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
  if ((p[1] === "social" || p[1] === "votes") && p.length === 2) {
    return json(await socialPublic(env, ride, p[1] === "votes"), 200, { "Cache-Control": "no-store" });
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
  // Same, for the "Get Ride Studio updates" workflow (Base Camp's Update button).
  if (p[0] === "update" && p.length === 1) return json(await buildMaps(request, env, url, m, "update.yml"), 200, { "Cache-Control": "no-store" });
  if (p[0] === "update-worker" && p.length === 1) return json(await updateWorker(request, env, url, m), 200, { "Cache-Control": "no-store" });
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
  // The rider's name on messages.
  if (p[0] === "rider" && p.length === 1) {
    if (m === "PUT") {
      const name = oneLine((await readJson(request)).name);
      if ([...name].length > NAME_MAX) throw httpError(400, `Keep the name under ${NAME_MAX} letters`);
      if (name) await env.RIDES.put("rider", name); else await env.RIDES.delete("rider");
      return json({ name });
    }
    return json({ name: (await env.RIDES.get("rider")) || "" });
  }
  // Recorded tracks by themselves (beta): Garmin Connect / Ride with GPS.
  if (p[0] === "autotrack") return await atAdmin(request, env, url, p, m);
  if (p[0] === "rwgps" && p.length === 2 && m === "POST") {
    if (p[1] === "connect") return json(await rwgpsConnect(env, url, await readJson(request)));
    if (p[1] === "disconnect") { await rwgpsDisconnect(env); return json(await atStatusAll(env)); }
  }
  // The Route workshop's files and POIs, to move them between your devices:
  // one saved copy, replaced each time. Stored as sent (not parsed), so big
  // files don't use up the Worker's time.
  if (p[0] === "workshop" && p.length === 1) {
    if (m === "GET") {
      const meta = JSON.parse((await env.RIDES.get("workshop:meta")) || "null");
      if (url.searchParams.get("meta") === "1") return json(meta || null, 200, { "Cache-Control": "no-store" });
      const body = await env.RIDES.get("workshop");
      if (!body) throw httpError(404, "Nothing saved yet");
      return new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...corsHeaders() } });
    }
    if (m === "PUT") {
      const body = await request.text();
      if (body.length > 20 * 1024 * 1024) throw httpError(413, "Too big to save (over 20 MB)");
      if (!/^\s*\{/.test(body)) throw httpError(400, "Not workshop data");
      const meta = { savedAt: new Date().toISOString(), device: String(url.searchParams.get("device") || "").slice(0, 60), files: Number(url.searchParams.get("files")) || 0, pois: Number(url.searchParams.get("pois")) || 0, bytes: body.length };
      await env.RIDES.put("workshop", body);
      await env.RIDES.put("workshop:meta", JSON.stringify(meta));
      return json(meta);
    }
  }
  // Friends' maps: other riders' map links, shown in this Ride Studio's Map
  // tab for the rider (never on the public map). [{ name, url }], at most 30.
  if (p[0] === "friends" && p.length === 1) {
    if (m === "GET") return json(JSON.parse((await env.RIDES.get("friends")) || "[]"), 200, { "Cache-Control": "no-store" });
    if (m === "PUT") {
      const list = await readJson(request);
      if (!Array.isArray(list) || list.length > 30) throw httpError(400, "Send a list of up to 30 friends");
      const clean = list.map((f) => {
        const name = String(f?.name || "").trim().slice(0, 40);
        let url;
        try { url = new URL(String(f?.url || "")); } catch (e) { throw httpError(400, `"${name || "?"}": that isn't a web address`); }
        if (url.protocol !== "https:") throw httpError(400, `"${name || url.host}": the map link must start with https://`);
        if (!name) throw httpError(400, "Every friend needs a name");
        return { name, url: url.href };
      });
      await env.RIDES.put("friends", JSON.stringify(clean));
      return json(clean);
    }
  }
  // When the rider's keys run out, for the reminders. Only the dates: the keys
  // themselves never come here.
  if (p[0] === "key-dates" && p.length === 1) {
    const dates = JSON.parse((await env.RIDES.get("key-dates")) || "{}");
    if (m === "PUT") {
      const { key, date } = (await readJson(request)) || {};
      if (!["cloudflare", "garmin"].includes(key)) throw httpError(400, "Unknown key");
      const ok = /^20\d\d-\d\d-\d\d$/.test(date || "") && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
      if (date !== "" && !ok) throw httpError(400, "That isn't a date");
      if (date) dates[key] = date; else delete dates[key];
      await env.RIDES.put("key-dates", JSON.stringify(dates));
    } else if (m !== "GET") throw httpError(405, "GET or PUT");
    return json(dates, 200, { "Cache-Control": "no-store" });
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
        socialDelete(env, ride),
      ]);
      await writeIndex(env, (await getIndex(env)).filter((r) => r.id !== ride.id));
      return json({ ok: true });
    }
  }

  if (p[2] === "thoughts" && p.length === 3 && m === "PUT") return json(await saveThoughts(env, ride, await readJson(request)));
  if (p[2] === "messages" && p.length === 3 && m === "POST") return json(await riderMessage(env, ride, await readJson(request)), 201);
  if (p[2] === "messages" && p.length === 4 && m === "PUT") return json(await changeRiderMessage(env, ride, p[3], await readJson(request)));
  if (p[2] === "messages" && p.length === 4 && m === "DELETE") return json(await deleteMessage(env, ride, p[3]));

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
    ride.card = null;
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
    ride.card = null;
    await saveRide(env, ride);
    return json(publicRide(ride));
  }

  if (p[2] === "trail" && p.length === 3 && m === "PUT") {
    return json(publicRide(await addTrail(env, ride, (await readJson(request)).points)));
  }

  if (p[2] === "trail" && p.length === 3 && m === "DELETE") {
    await env.RIDES.delete(`trail:${ride.id}`);
    ride.trailPoints = 0;
    ride.card = null;
    ride.trailVersion = Date.now();
    await saveRide(env, ride);
    return json(publicRide(ride));
  }

  throw httpError(404, "Not found");
}

function cleanDayPlan(x) {
  if (!x || typeof x !== "object") return null;
  const range = (r, max) => {
    const lo = Math.round(Number(r?.[0]) * 10) / 10, hi = Math.round(Number(r?.[1]) * 10) / 10; // 0.1 m: whole feet and miles survive the round trip
    if (!(hi > 0 && hi <= max)) return null;
    return [lo > 0 && lo <= hi ? lo : null, hi];
  };
  const dist = range(x.dist, 1000000), climb = range(x.climb, 20000);
  const rest = Math.round(Number(x.rest));
  if (!dist && !climb) return null;
  const ws = Number(x.weekStart); // 0 = Sunday … 6 = Saturday; null = from the phone's region
  return { dist, climb, rest: rest >= 0 && rest <= 3 ? rest : 0, weekStart: Number.isInteger(ws) && ws >= 0 && ws <= 6 && x.weekStart !== null ? ws : null };
}

function applyRideFields(ride, body) {
  if ("name" in body) ride.name = cleanText(body.name, 80) || ride.name;
  if ("note" in body) ride.note = cleanText(body.note, 300);
  // Where the ride starts: a main route and which end (null = work it out).
  if ("start" in body) {
    const s = body.start;
    ride.start = s && typeof s.route === "string" && ride.routes.some((r) => r.id === s.route) ? { route: s.route, reverse: !!s.reverse } : null;
  }
  // Daily plan, for the Studio home's "at a glance" cards only: distance and
  // climbing per day as ranges (metres), and rest days per week. null clears it.
  if ("dayPlan" in body) ride.dayPlan = cleanDayPlan(body.dayPlan);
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
    ride.card = null;
  }
  if ("photosFolderId" in body) {
    const id = String(body.photosFolderId || "");
    if (id && !/^[A-Za-z0-9_-]{10,130}$/.test(id)) throw httpError(400, "Bad Drive folder or iCloud album id");
    ride.photosFolderId = id || null;
  }
  // The Rides page: left out of it, the photo chosen for its card, and what the card draws.
  if ("hidden" in body) ride.hidden = body.hidden === true;
  if ("highlight" in body) {
    const picks = (Array.isArray(body.highlight) ? body.highlight : []).filter((id, i, all) => typeof id === "string" && /^[\w;:.+\/=-]{4,100}$/.test(id) && all.indexOf(id) === i).slice(0, 3);
    ride.highlight = picks.length ? picks : null;
  }
  if ("card" in body) ride.card = cleanCard(body.card);
}

// A finished ride's card, worked out by the rider's browser so that followers
// don't load the whole ride for it: {m: metres ridden, from, to: first and last
// riding day, line: [[[lon, lat], …], …]}. Dropped when what was ridden changes.
function cleanCard(c) {
  const day = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || "") ? d : null);
  if (!c || !(c.m >= 0 && c.m < 1e9) || !Array.isArray(c.line)) return null;
  let n = 0;
  const line = c.line.map((part) => (Array.isArray(part) ? part : [])
    .filter((q) => Array.isArray(q) && Math.abs(q[0]) <= 180 && Math.abs(q[1]) <= 90 && ++n <= 400)
    .map((q) => [Math.round(q[0] * 1e4) / 1e4, Math.round(q[1] * 1e4) / 1e4])).filter((part) => part.length > 1);
  return { m: Math.round(c.m), from: day(c.from), to: day(c.to), line };
}

// Only lets Base Camp reorder, rename, re-role or hide existing routes.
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

// ---------- viewer password (optional; set on Base Camp) ----------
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
    // for the Rides page
    hidden: !!ride.hidden,
    photosFolderId: ride.photosFolderId || null,
    highlight: ride.highlight || null,
    card: (ride.archived && ride.card) || null,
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
// Add recorded-track points to a ride (admin "Add GPX files", and Ride with GPS imports).
async function addTrail(env, ride, points) {
  const upload = validateTrail({ points });
  const lo = upload[0][0], hi = upload[upload.length - 1][0];
  const stored = JSON.parse((await env.RIDES.get(`trail:${ride.id}`)) || "[]");
  // A re-upload of the same day (or the same ride from Strava and Garmin)
  // replaces what was there instead of interleaving two versions.
  const trail = stored.filter((q) => q[0] < lo || q[0] > hi).concat(upload).sort((x, y) => x[0] - y[0]);
  if (trail.length > MAX_TRAIL_POINTS) throw httpError(413, "Too many recorded-track points for one ride");
  await env.RIDES.put(`trail:${ride.id}`, JSON.stringify(trail));
  ride.trailPoints = trail.length;
  ride.card = null;
  ride.trailVersion = Date.now();
  await saveRide(env, ride);
  return ride;
}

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

// ---------- Messages, kudos and photo votes ----------
//
// KV can't add one to a number: two people tapping together would both read 5
// and both write 6. So nothing here is a stored number. Each message, each
// browser's kudos for a day and each browser's list of votes is a record of its
// own, which nobody else writes, and the totals are counted from the records:
//
//   s:<ride>:m:<id>             a message      metadata {n: name, x: text, t: ms, h: who, scrambled, o: the
//                                              browser that wrote it, scrambled; changed: e: ms, d, w}
//                                              taken away by its writer: no n and x, gone after two days
//   s:<ride>:k:<day>:<device>   kudos          metadata {d, w}
//   s:<ride>:v:<device>:<n>     votes          metadata {p: "photo photo …", d, w}, VOTES_PER_KEY in each
//   posts:<ride>                the rider's own messages and thoughts, and ids taken away (one writer)
//   social:<ride>               everything counted up, which is what the pages read
//
// Everything sits in the metadata, so one list() reads up to 1,000 records.
// Pages only read the count, however many people look. It is made again at most
// every PACE.recount while people tap. A record can take a minute to be seen
// elsewhere in the world: once things have been quiet for PACE.settle the next
// visitor's page counts again, and a missed one is picked up then. A tap can
// show late, never be lost.
//
// Cloudflare's free plan allows 1,000 writes and 1,000 lists a day for the whole
// Worker (from 00:00 UTC). The live track writes nothing, but recorded tracks by
// themselves (up to about 300 writes on a riding day) and Base Camp do, so all of
// this together stops at DAY_WRITES and DAY_LISTS. The records say how often
// each was written today (d, w), the count how often it was made (today).
const NO_NAME = "The rider"; // on the rider's own messages until Base Camp has a name (KV "rider")
const DAY_WRITES = 350, DAY_LISTS = 450;
const PACE = { recount: 30 * 1000, settle: 100 * 1000 };
const SLOW = { recount: 5 * 60 * 1000, settle: 5 * 60 * 1000 };       // after SLOW_AFTER lists in a day
const SLOWEST = { recount: 15 * 60 * 1000, settle: 15 * 60 * 1000 };  // when the day is full
const SLOW_AFTER = 100;
const CHANGE_KEPT_MS = 5 * 60 * 1000; // by then a changed record is seen everywhere
const REFRESH_MS = { live: 3600 * 1000, other: 24 * 3600 * 1000 }; // count again now and then in any case
const VOTES_PER_KEY = 70; // 13 bytes each, in 1,024 bytes of metadata
const MAX_VOTES = 560;
const MESSAGE_MAX = 300, NAME_MAX = 30, THOUGHTS_MAX = 1000;
const MESSAGES_PER_HOUR = 12;        // from one connection
const RIDE_MESSAGES_PER_HOUR = 80;   // from everyone
const CHANGES_PER_HOUR = 40;         // edits and deletes of messages, from one connection
const TAPS_PER_HOUR = 60;            // saves of votes or kudos, from one connection
const LINK = /https?:|www\.|[a-z0-9-]\.(com|net|org|info|biz|ru|cn|xyz|top|shop|site|online|club|link|live|io|co|me|ly|gg|app|dev)(?![a-z0-9])/i;

// What this running copy of the Worker remembers (it may be restarted at any
// time, and there are several): the newest count, who has been busy, and what
// was written since the last count ([ride, ms]).
const socialMem = { counts: new Map(), busy: new Map(), writes: [] };
const dayNo = (t = Date.now()) => Math.floor(t / 86400000); // the free plan's day, UTC

const socialPrefix = (ride) => `s:${ride.id}:`;
const newId = () => `${Date.now().toString(36).padStart(9, "0")}${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;

const riderName = async (env) => (await env.RIDES.get("rider")) || NO_NAME;

async function socialPosts(env, ride) {
  return JSON.parse((await env.RIDES.get(`posts:${ride.id}`)) || "null") || { posts: [], gone: [] };
}

async function socialCount(env, ride) {
  const kept = JSON.parse((await env.RIDES.get(`social:${ride.id}`)) || "null");
  const mine = socialMem.counts.get(ride.id);
  return mine && (!kept || mine.at > kept.at) ? mine : kept;
}

// Today's use by all rides together, as of each one's last count.
async function socialToday(env) {
  const out = { writes: 0, lists: 0 };
  for (const r of await getIndex(env)) {
    const count = await socialCount(env, r), t = count?.today;
    if (t?.day === dayNo()) { out.writes += t.saves + t.counts; out.lists += t.lists; }
    out.writes += socialMem.writes.filter(([id, at]) => id === r.id && at > (count?.at || 0) && dayNo(at) === dayNo()).length;
  }
  out.full = out.writes >= DAY_WRITES || out.lists >= DAY_LISTS;
  out.pace = out.full ? SLOWEST : out.lists >= SLOW_AFTER ? SLOW : PACE;
  return out;
}

// Every record of the ride: Map key → metadata.
async function socialRecords(env, ride) {
  const out = new Map();
  out.lists = 0;
  let cursor;
  for (let page = 0; page < 20; page++) {
    const r = await env.RIDES.list({ prefix: socialPrefix(ride), ...(cursor ? { cursor } : {}) });
    out.lists++;
    r.keys.forEach((k) => out.set(k.name, k.metadata || {}));
    if (r.list_complete || !r.cursor) break;
    cursor = r.cursor;
  }
  return out;
}

async function socialRecount(env, ride, records, settled) {
  const now = Date.now(), at = socialPrefix(ride).length;
  const votes = {}, kudos = {}, messages = [];
  const old = await socialCount(env, ride), before = old?.today?.day === dayNo(now) ? old.today : { counts: 0, lists: 0 };
  const today = { day: dayNo(now), saves: 0, counts: before.counts + 1, lists: before.lists + records.lists };
  // Changed a moment ago: the records listed here may still be the ones from before.
  const changes = (old?.changes || []).filter((c) => now - c.e < CHANGE_KEPT_MS), changed = new Map(changes.map((c) => [c.id, c]));
  const have = new Set();
  records.forEach((meta, key) => {
    if ((meta.d ?? dayNo(meta.t || 0)) === today.day) today.saves += meta.w || 1;
    const [kind, a] = key.slice(at).split(":");
    if (kind === "v") String(meta.p || "").split(" ").filter(Boolean).forEach((p) => (votes[p] = (votes[p] || 0) + 1));
    else if (kind === "k") kudos[a] = (kudos[a] || 0) + 1;
    else if (kind === "m") {
      have.add(a);
      const c = changed.get(a), newer = c && c.e > (meta.e || 0), text = newer ? c.x : meta.x;
      if (text) messages.push({ id: a, t: meta.t, name: meta.n, text, ...(newer || meta.e ? { edited: true } : {}) });
    }
  });
  // A message sent a moment ago somewhere else may not be listed here yet.
  (old?.messages || []).forEach((m) => { if (now - m.t < PACE.settle && !have.has(m.id) && changed.get(m.id)?.x !== "") messages.push(m); });
  messages.sort((a, b) => b.t - a.t);
  const count = { at: now, settled, today, votes, kudos, messages: messages.slice(0, 2000), ...(changes.length ? { changes } : {}) };
  socialMem.counts.set(ride.id, count);
  // Refused (a second write within a second, or the day's writes used up): the next one gets it.
  await env.RIDES.put(`social:${ride.id}`, JSON.stringify(count)).catch(() => {});
  return count;
}

async function socialPublic(env, ride, votesOnly) {
  let count = await socialCount(env, ride);
  const age = count ? Date.now() - count.at : Infinity;
  if (age > REFRESH_MS[rideStatus(ride) === "live" ? "live" : "other"] || (!count.settled && age > PACE.settle && age > (await socialToday(env)).pace.settle)) {
    try {
      count = await socialRecount(env, ride, await socialRecords(env, ride), true);
    } catch (e) {
      if (!count) throw e; // the day's lists used up: the last count will do
    }
  }
  if (votesOnly) return { votes: count.votes };
  const { posts, gone } = await socialPosts(env, ride);
  const away = new Set(gone), rider = await riderName(env);
  const messages = count.messages.filter((m) => !away.has(m.id))
    .concat(posts.map((p) => ({ ...p, name: rider, rider: true })))
    .sort((a, b) => b.t - a.t);
  return { rider, votes: count.votes, kudos: count.kudos, messages, edit: true };
}

// Who is writing, as a scrambled code of their connection's address: only for
// the hourly limit, never sent to anyone.
async function whoIs(request, env) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`who:${env.ADMIN_PASSWORD || ""}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(request.headers.get("CF-Connecting-IP") || "")));
  return [...sig.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The hourly limit per connection, kept in memory: rough, but it costs nothing.
function brake(who, kind, perHour) {
  const now = Date.now(), mem = socialMem;
  if (mem.busy.size > 5000) mem.busy.clear();
  const key = `${kind}:${who}`;
  const recent = (mem.busy.get(key) || []).filter((t) => now - t < 3600000);
  if (recent.length >= perHour) throw httpError(429, "That's a lot in one hour. Try again a little later.");
  mem.busy.set(key, [...recent, now]);
}

// A public write: a full store says so in plain words.
async function socialPut(env, key, metadata, more) {
  socialMem.writes = [...socialMem.writes.slice(-DAY_WRITES), [key.split(":")[1], Date.now()]];
  try {
    await env.RIDES.put(key, "1", { metadata, ...more });
  } catch (e) {
    throw httpError(503, "Couldn't save that just now. Try again in a minute.");
  }
}

async function socialPost(request, env, ride, what, id) {
  if (!["messages", "kudos", "votes"].includes(what) || (id && what !== "messages")) throw httpError(405, "GET only");
  if (Number(request.headers.get("Content-Length") || 0) > 20000) throw httpError(413, "Too long");
  const body = await readJson(request);
  if (!body || typeof body !== "object") throw httpError(400, "Nothing to save");
  const device = String(body.device || "");
  if (!/^[a-z0-9]{8,24}$/.test(device)) throw httpError(400, "Reload the page and try again");
  const who = await whoIs(request, env);
  // "website" is a box people don't see. Whoever fills it in is a program: let it think it worked.
  if (what === "messages" && body.website) return json({ ok: true, message: null }, 201);
  if (id && body.remove) return await changeMessage(env, ride, id, device, who, null); // always, also on a full day
  const today = await socialToday(env);
  if (today.full) throw httpError(503, "So many people joined in today that this is full. Please come back tomorrow!");
  if (id) return await changeMessage(env, ride, id, device, who, body.text);
  if (what === "messages") return await postMessage(env, ride, body, who, device);

  // A record written again today says how many times.
  const again = async (key) => {
    const { value, metadata } = await env.RIDES.getWithMetadata(key);
    return { had: value !== null, meta: { d: dayNo(), w: metadata?.d === dayNo() ? (metadata.w || 1) + 1 : 1 } };
  };

  const fresh = new Map(), dropped = [];
  if (what === "kudos") {
    if (rideStatus(ride) !== "live") throw httpError(409, "Kudos are for rides under way");
    const day = String(body.day || "");
    // Noon that day is never more than about a day and a half from now, wherever the rider is.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !(Math.abs(Date.parse(`${day}T12:00:00Z`) - Date.now()) < 38 * 3600000)) throw httpError(400, "Kudos are for today");
    const key = `${socialPrefix(ride)}k:${day}:${device}`, { had, meta } = await again(key);
    if (had) return json({ ok: true });
    fresh.set(key, meta);
  } else {
    const photos = [...new Set((Array.isArray(body.photos) ? body.photos : []).map(String))];
    if (photos.length > MAX_VOTES || photos.some((p) => !/^[A-Za-z0-9_-]{1,12}$/.test(p))) throw httpError(400, "Couldn't read those votes");
    const parts = Math.max(1, Math.ceil(photos.length / VOTES_PER_KEY));
    for (let n = 0; n < parts; n++) {
      const key = `${socialPrefix(ride)}v:${device}:${n}`;
      fresh.set(key, { p: photos.slice(n * VOTES_PER_KEY, (n + 1) * VOTES_PER_KEY).join(" "), ...(await again(key)).meta });
    }
    // Fewer than last time: the records left over.
    for (let n = parts; n * VOTES_PER_KEY < MAX_VOTES; n++) {
      const key = `${socialPrefix(ride)}v:${device}:${n}`;
      if ((await env.RIDES.get(key)) === null) break;
      dropped.push(key);
    }
  }
  brake(who, "tap", TAPS_PER_HOUR);
  for (const [key, meta] of fresh) await socialPut(env, key, meta);
  for (const key of dropped) await env.RIDES.delete(key);

  // Counted a moment ago, and due to be counted again: leave it to that.
  const count = await socialCount(env, ride);
  if (!count || count.settled || Date.now() - count.at > today.pace.recount) {
    try {
      const records = await socialRecords(env, ride);
      fresh.forEach((meta, key) => records.set(key, meta));
      dropped.forEach((key) => records.delete(key));
      await socialRecount(env, ride, records, false);
    } catch (e) { /* saved; it's counted later */ }
  }
  return json({ ok: true });
}

// U+200D stays: it holds emojis such as a cyclist or a family together. Nothing visible counts as empty.
const oneLine = (v) => {
  const s = typeof v === "string" ? v.replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, " ").replace(/ {2,}/g, " ").trim() : "";
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(s) ? s : "";
};

// The text of a follower's message, or why not.
function messageText(v) {
  const text = oneLine(v);
  if (!text) throw httpError(400, "Write a message first");
  if ([...text].length > MESSAGE_MAX) throw httpError(400, `Keep it under ${MESSAGE_MAX} letters`);
  if (LINK.test(text)) throw httpError(400, "Web links can't be posted here");
  return text;
}
const fitsRecord = (meta) => { if (new TextEncoder().encode(JSON.stringify(meta)).length > 1000) throw httpError(400, "That message is a bit too long"); };

// There are no accounts: a message belongs to the browser that wrote it, which
// alone knows its device code. The message keeps that code scrambled, and it is
// never sent to anyone. Messages from before this have none: nobody can prove
// those are theirs (the rider can still take them away).
async function writerOf(ride, device) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`writer:${ride.id}:${device}`)));
  return [...d.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// A writer changes their message, or takes it away (text null).
async function changeMessage(env, ride, id, device, who, text) {
  if (!/^[a-z0-9]{8,24}$/.test(id)) throw httpError(404, "No such message");
  const key = `${socialPrefix(ride)}m:${id}`, { metadata: was } = await env.RIDES.getWithMetadata(key);
  const isGone = !was?.t || (!was.x && text !== null) || (await socialPosts(env, ride)).gone.includes(id);
  if (isGone) throw httpError(404, "That message isn't there any more");
  if (!was.o || was.o !== (await writerOf(ride, device))) throw httpError(403, "Only the person who wrote it can change it, on the same device");
  if (!was.x) return json({ ok: true }); // taken away already
  const x = text === null ? "" : messageText(text);
  brake(who, "change", CHANGES_PER_HOUR);
  const e = Date.now(), d = dayNo(), w = (was.d ?? dayNo(was.t)) === d ? (was.w || 1) + 1 : 1;
  const meta = x ? { ...was, x, e, d, w } : { t: was.t, h: was.h, o: was.o, e, d, w };
  fitsRecord(meta);
  await socialPut(env, key, meta, x ? undefined : { expirationTtl: 2 * 86400 });

  // Straight into the count, so every page has it at the next look.
  const count = await socialCount(env, ride);
  if (count) {
    const messages = x ? count.messages.map((m) => (m.id === id ? { ...m, text: x, edited: true } : m)) : count.messages.filter((m) => m.id !== id);
    const changes = [...(count.changes || []).filter((c) => c.id !== id && e - c.e < CHANGE_KEPT_MS), { id, x, e }];
    const t = count.today?.day === d ? count.today : { day: d, saves: 0, counts: 0, lists: 0 };
    const now = { ...count, at: Math.max(e, count.at + 1), settled: false, messages, changes, today: { ...t, saves: t.saves + 1, counts: t.counts + 1 } };
    socialMem.counts.set(ride.id, now);
    await env.RIDES.put(`social:${ride.id}`, JSON.stringify(now)).catch(() => {});
  }
  return json({ ok: true });
}

async function postMessage(env, ride, body, who, device) {
  const name = oneLine(body.name);
  if (!name) throw httpError(400, "Add your name first");
  const text = messageText(body.text);
  if ([...name].length > NAME_MAX) throw httpError(400, `Keep the name under ${NAME_MAX} letters`);
  if (LINK.test(name)) throw httpError(400, "Web links can't be posted here");
  const rider = await riderName(env), plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  if (plain(name) === plain(rider)) throw httpError(400, rider === NO_NAME ? "Use your own name" : `${rider} is the rider. Add a last initial?`);
  const id = newId(), t = Date.now();
  const meta = { n: name, x: text, t, h: who, o: await writerOf(ride, device) };
  fitsRecord(meta);

  brake(who, "message", MESSAGES_PER_HOUR);
  const records = await socialRecords(env, ride).catch(() => { throw httpError(503, "Couldn't save that just now. Try again in a minute."); });
  const lately = [...records].filter(([key, m]) => key.startsWith(`${socialPrefix(ride)}m:`) && t - m.t < 3600000);
  if (lately.filter(([, m]) => m.h === who).length >= MESSAGES_PER_HOUR || lately.length >= RIDE_MESSAGES_PER_HOUR) throw httpError(429, "That's a lot of messages in one hour. Try again a little later.");
  const key = `${socialPrefix(ride)}m:${id}`;
  await socialPut(env, key, meta);
  records.set(key, meta);
  await socialRecount(env, ride, records, false).catch(() => {});
  return json({ ok: true, message: { id, t, name, text }, yours: true }, 201); // yours: this Worker lets you change it
}

// ---------- the rider's side ----------

const manyLines = (v, max) => (typeof v === "string" ? [...v.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim()].slice(0, max).join("") : ""); // whole emojis

async function savePosts(env, ride, all) {
  await env.RIDES.put(`posts:${ride.id}`, JSON.stringify(all));
  return { ok: true };
}

async function riderMessage(env, ride, body) {
  const text = manyLines(body.text, THOUGHTS_MAX);
  if (!text) throw httpError(400, "Write a message first");
  const all = await socialPosts(env, ride);
  const post = { id: newId(), t: Date.now(), text };
  all.posts.push(post);
  await savePosts(env, ride, all);
  return { ok: true, message: { ...post, name: await riderName(env), rider: true } };
}

async function changeRiderMessage(env, ride, id, body) {
  const text = manyLines(body.text, THOUGHTS_MAX);
  if (!text) throw httpError(400, "Write a message first");
  const all = await socialPosts(env, ride), post = all.posts.find((p) => p.id === id && !p.day);
  if (!post) throw httpError(404, "That message isn't there any more");
  if (post.text !== text) Object.assign(post, { text, edited: true });
  return await savePosts(env, ride, all);
}

// One per day; saving again changes it and keeps its first time.
async function saveThoughts(env, ride, body) {
  const day = String(body.day || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw httpError(400, "Which day?");
  const text = manyLines(body.text, THOUGHTS_MAX);
  const all = await socialPosts(env, ride);
  const old = all.posts.find((p) => p.day === day);
  all.posts = all.posts.filter((p) => p.day !== day);
  if (text) all.posts.push({ id: old?.id || newId(), t: old?.t || Date.now(), day, text });
  return await savePosts(env, ride, all);
}

async function deleteMessage(env, ride, id) {
  if (!/^[a-z0-9]{8,24}$/.test(id)) throw httpError(404, "No such message");
  const all = await socialPosts(env, ride);
  if (all.posts.some((p) => p.id === id)) all.posts = all.posts.filter((p) => p.id !== id);
  else {
    // Off every page at once, also where the record is still seen for a minute.
    all.gone = [...all.gone.filter((x) => x !== id), id].slice(-500);
    await env.RIDES.delete(`${socialPrefix(ride)}m:${id}`);
  }
  return await savePosts(env, ride, all);
}

async function socialDelete(env, ride) {
  socialMem.counts.delete(ride.id);
  await Promise.all([env.RIDES.delete(`social:${ride.id}`), env.RIDES.delete(`posts:${ride.id}`)]);
  // As many as one visit may delete; any left over belong to no ride and show nowhere.
  const keys = [...(await socialRecords(env, ride).catch(() => new Map())).keys()].slice(0, 500);
  await Promise.all(keys.map((k) => env.RIDES.delete(k).catch(() => {})));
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
    // Recorded tracks by themselves (beta): Garmin Connect key set; Ride with GPS
    // "off", "partial" (names of the missing settings in rwgpsMissing) or "ready"
    garminConnect: !!gcKey(env),
    rwgps: rwgpsConfig(env).ready ? "ready" : rwgpsConfig(env).missing.length < 4 ? "partial" : "off",
    rwgpsMissing: rwgpsConfig(env).ready ? [] : rwgpsConfig(env).missing,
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

// ---------- Recorded tracks by themselves (beta): Garmin Connect or Ride with GPS ----------
//
// A finished ride's file becomes a recorded track exactly as "Add GPX files"
// on Base Camp would make it. Two sources, either or both:
//
//   Garmin Connect  GARMIN_CONNECT_KEY (secret): a Personal API key from
//                   connect.garmin.com/app/settings/personalApiToken. Garmin
//                   only answers when asked, so the Worker asks: at most every
//                   15 minutes when someone opens the map, on the Cron Trigger
//                   if there is one, and whenever Base Camp opens.
//   Ride with GPS   RWGPS_API_KEY, RWGPS_CLIENT_ID (text), RWGPS_CLIENT_SECRET,
//                   RWGPS_API_SECRET (secrets) from your API client at
//                   ridewithgps.com/api/api_clients, then "Connect" on the admin
//                   page. Ride with GPS tells the Worker about new rides (webhook);
//                   the same checks as above catch anything missed.
//
// New activities are queued ("pending") as soon as they're heard of, then
// turned into tracks a few at a time. A free Worker gets 10 ms of CPU per run,
// about an hour of 1-second points from a GPX (a few hours from a FIT file):
// bigger files, and anything a run couldn't finish, are added by the admin
// page the next time it's opened, with the same code as "Add GPX files".
// KV: "gc:state", "gc:token", "rwgps:state", "rwgps:auth".

const AT_CHECK_SECONDS = 900;
const AT_WINDOW_MS = 12 * 3600 * 1000; // an activity may start up to 12 h before or end 12 h after the ride
const AT_LOG = 30;
const AT_TRIES = 2;              // Worker attempts per activity before leaving it to Base Camp
const AT_RUN_GPX_BYTES = 400000; // GPX one run reads (about 1 hour of 1-second points)
const AT_RUN_FIT_BYTES = 300000; // FIT one run reads (FIT is quicker to read than GPX)
const AT_ZIP_MAX = 8000000;      // never download more than this

const AT_SOURCES = {}; // filled in below: garmin, rwgps

const atState = async (env, src) => JSON.parse((await env.RIDES.get(src.stateKey)) || "null") || { since: null, log: [], unmatched: [], pending: [], seen: [] };
const atSave = (env, src, s) => env.RIDES.put(src.stateKey, JSON.stringify(s));

function atSpan(x) {
  const from = Date.parse(x.departed);
  return [from, from + 1000 * Math.max(Number(x.durationS) || 0, 0)];
}

// Which of your rides an activity belongs to: the one its time overlaps most.
function atMatch(x, rides) {
  const [a, b] = atSpan(x);
  if (!Number.isFinite(a)) return null;
  let best = null, bestOverlap = 0;
  for (const r of rides) {
    const lo = Date.parse(r.startUtc) - AT_WINDOW_MS;
    const hi = (r.endUtc ? Date.parse(r.endUtc) : Date.now()) + AT_WINDOW_MS;
    const overlap = Math.min(b, hi) - Math.max(a, lo);
    if (overlap >= 0 && (overlap > bestOverlap || !best)) { best = r; bestOverlap = overlap; }
  }
  return best;
}

// Log of the last imports, and activities that didn't fit any ride (the admin
// page offers "Add to this ride" for those).
async function atRemember(env, src, entry, unmatched) {
  const s = await atState(env, src);
  entry.at = new Date().toISOString();
  s.log = [entry, ...(s.log || []).filter((x) => x.id !== entry.id)].slice(0, AT_LOG);
  s.unmatched = (s.unmatched || []).filter((x) => x.id !== entry.id);
  if (entry.result === "added") s.pending = (s.pending || []).filter((x) => x.id !== entry.id);
  if (unmatched) s.unmatched = [entry, ...s.unmatched].slice(0, AT_LOG);
  await atSave(env, src, s);
}

async function atMark(env, src, id, fields) {
  const s = await atState(env, src);
  s.pending = (s.pending || []).map((x) => (x.id === id ? { ...x, ...fields } : x));
  await atSave(env, src, s);
}

// Queue new activities (summaries, already in our shape) that fall within one
// of your rides, all at once, before any file is read: a run that stops early
// loses nothing. Others are listed with "Add to this ride".
async function atQueue(env, src, list) {
  if (!list.length) return;
  const rides = [];
  for (const r of await getIndex(env)) if (r.startUtc) rides.push(r);
  const queue = [];
  for (const info of list) {
    const ride = atMatch(info, rides);
    if (!info.ridden || !ride) {
      await atRemember(env, src, { ...info, result: ride ? "skipped" : "no ride", why: ride ? info.why : "outside every ride's dates" }, true);
    } else queue.push({ ...info, why: undefined, ride: ride.id, rideName: ride.name });
  }
  const s = await atState(env, src);
  s.seen = [...new Set([...list.map((x) => x.id), ...(s.seen || [])])].slice(0, 400);
  if (queue.length) {
    const old = new Map((s.pending || []).map((x) => [x.id, x]));
    const done = new Map((s.log || []).filter((x) => x.result === "added").map((x) => [x.id, x]));
    const now = new Date().toISOString();
    // Heard of twice (webhook, then the catch-up check): nothing new to do. An
    // activity edited at the source (cropped, say) is read again and replaces
    // its old version, as a re-upload would.
    const same = (a, b) => a && (a.updated || null) === (b.updated || null);
    queue.forEach((x) => {
      if (same(done.get(x.id), x) || same(old.get(x.id), x)) return;
      old.set(x.id, { ...x, tries: 0, big: false, at: now });
    });
    s.pending = [...old.values()].slice(-AT_LOG);
    s.unmatched = (s.unmatched || []).filter((x) => !old.has(x.id));
  }
  await atSave(env, src, s);
}

// Turn queued activities into recorded tracks, oldest first, while this run's
// CPU allows. A file too big for one run is left ("big") for Base Camp.
async function atWork(env, src) {
  const out = [];
  let budget = 1;
  const todo = ((await atState(env, src)).pending || [])
    .filter((x) => !x.big && (x.tries || 0) < AT_TRIES)
    .sort((a, b) => String(a.departed).localeCompare(String(b.departed)));
  for (const x of todo) {
    if (budget <= 0) break;
    try {
      const ride = await getRide(env, x.ride);
      const file = await atReadFile(await src.file(env, x.id), budget);
      if (file === "big") { await atMark(env, src, x.id, { big: true }); out.push({ id: x.id, result: "left for Base Camp (long recording)" }); continue; }
      if (file === "later") break;
      budget -= file.cost;
      // Counted first: if this run runs out of CPU, the next one (or Base Camp) knows.
      await atMark(env, src, x.id, { tries: (x.tries || 0) + 1 });
      const { points, raw } = file.kind === "fit" ? trailFromFitRecords(fitRecords(file.bytes), `${x.id}.fit`) : trailFromGpxText(file.text, `${x.id}.gpx`);
      const saved = await addTrail(env, ride, points);
      const entry = { ...x, ride: ride.id, rideName: ride.name, result: "added", by: "worker", points: points.length, raw };
      for (const k of ["tries", "big", "error"]) delete entry[k];
      await atRemember(env, src, entry);
      out.push({ id: x.id, result: "added", ride: ride.id, points: points.length, rideTrail: saved.trailPoints });
    } catch (e) {
      await atMark(env, src, x.id, { tries: (x.tries || 0) + 1, error: String(e.message || e) });
      out.push({ id: x.id, result: `error: ${e.message || e}` });
    }
  }
  return out;
}

// Read a source's file response: GPX text, or a ZIP holding a FIT (or GPX).
// "big" when it's more than one run can process; "later" when it would fit
// a run but not what's left of this one. budget is the share of a run left (0–1).
async function atReadFile(res, budget) {
  if (!res.ok) throw httpError(502, `The file download returned ${res.status}`);
  const len = Number(res.headers.get("Content-Length"));
  if (len > AT_ZIP_MAX) { res.body?.cancel(); return "big"; }
  const reader = res.body.getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > AT_ZIP_MAX) { reader.cancel(); return "big"; }
    parts.push(value);
  }
  let bytes = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  ({ bytes } = await unzipFirst(bytes));
  const fit = isFitFile(bytes);
  const cost = bytes.length / (fit ? AT_RUN_FIT_BYTES : AT_RUN_GPX_BYTES);
  if (cost > 1) return "big";
  if (cost > budget) return "later";
  return fit ? { kind: "fit", bytes, cost } : { kind: "gpx", text: new TextDecoder().decode(bytes), cost };
}

// Ask the source what's new (and do the work), at most every 15 minutes when
// someone has the map open.
async function atMaybeSync(env) {
  const gate = new Request("https://ride-studio.invalid/autotrack-gate");
  if (await caches.default.match(gate)) return;
  await caches.default.put(gate, new Response("1", { headers: { "Cache-Control": `max-age=${AT_CHECK_SECONDS}` } }));
  for (const src of Object.values(AT_SOURCES)) {
    if (!(await src.connected(env))) continue;
    const s = await atState(env, src);
    if (s.paused) continue; // switched off in Base Camp
    const last = Math.max(Date.parse(s.checked || 0) || 0, Date.parse(s.tried || 0) || 0);
    if (Date.now() - last < AT_CHECK_SECONDS * 1000) continue;
    s.tried = new Date().toISOString(); // even if the source is down, don't ask again for 15 minutes
    await atSave(env, src, s);
    await src.sync(env).catch(() => {});
  }
}

async function atSyncAll(env) {
  for (const src of Object.values(AT_SOURCES)) if ((await src.connected(env)) && !(await atState(env, src)).paused) await src.sync(env).catch(() => {});
}

// The Base Camp added an activity itself (pending, or "Add to this ride"): log it.
async function atDone(env, src, id, body) {
  const s = await atState(env, src);
  const info = [...(s.pending || []), ...(s.unmatched || []), ...(s.log || [])].find((x) => x.id === id) || { id, name: `${src.label} ${id}`, url: src.url(id) };
  const ride = await getRide(env, String(body.ride || ""));
  const entry = { ...info, id, ride: ride.id, rideName: ride.name, result: "added", by: "Base Camp", points: Number(body.points) || 0, raw: Number(body.raw) || 0 };
  for (const k of ["why", "tries", "big", "error"]) delete entry[k];
  await atRemember(env, src, entry);
  return atStatusAll(env);
}

async function atStatus(env, src) {
  const s = await atState(env, src);
  return {
    label: src.label,
    ...(await src.status(env)),
    checked: s.checked || null,
    paused: !!s.paused,
    error: s.error || null,
    log: s.log || [],
    unmatched: s.unmatched || [],
    // Left for Base Camp: no Worker attempt is still due.
    pending: (s.pending || []).filter((x) => x.big || (x.tries || 0) >= AT_TRIES || Date.now() - Date.parse(x.at) > 120000),
  };
}

async function atStatusAll(env) {
  const out = {};
  for (const [k, src] of Object.entries(AT_SOURCES)) out[k] = await atStatus(env, src);
  return out;
}

// Admin routes: /admin/autotrack[/<source>/check|file/<id>|done/<id>]
async function atAdmin(request, env, url, p, m) {
  if (p.length === 1 && m === "GET") return json(await atStatusAll(env), 200, { "Cache-Control": "no-store" });
  const src = AT_SOURCES[p[1]];
  if (!src) throw httpError(404, "Not found");
  // On/off switch per source (Base Camp), e.g. to compare Garmin Connect and
  // Ride with GPS one at a time. Off: not checked by the Worker or by Base Camp.
  if (p.length === 3 && p[2] === "switch" && m === "POST") {
    const s = await atState(env, src);
    s.paused = !(await readJson(request)).on;
    await atSave(env, src, s);
    return json(await atStatusAll(env));
  }
  if (p.length === 3 && p[2] === "check" && m === "POST") {
    if (!(await src.connected(env))) throw httpError(400, `${src.label} isn't connected`);
    const r = await src.sync(env);
    return json({ ...(await atStatusAll(env)), result: r.result || [] });
  }
  if (p.length === 4) {
    const id = Number(p[3]);
    if (!Number.isInteger(id) || id <= 0) throw httpError(400, "Bad activity id");
    if (p[2] === "file" && m === "GET") {
      // Passed straight through (no reading here): Base Camp adds it like a file.
      const res = await src.file(env, id);
      if (!res.ok) throw httpError(res.status === 404 ? 404 : 502, `${src.label} returned ${res.status}`);
      return new Response(res.body, { headers: { "Content-Type": res.headers.get("Content-Type") || "application/octet-stream", "Cache-Control": "no-store", ...corsHeaders() } });
    }
    if (p[2] === "done" && m === "POST") return json(await atDone(env, src, id, await readJson(request)));
  }
  throw httpError(404, "Not found");
}

// ----- Garmin Connect (Personal API) -----

const GC_API = "https://personal.connectapi.garmin.com";
const gcKey = (env) => String(env.GARMIN_CONNECT_KEY || "").trim();

// Garmin's activity type keys: road_biking, gravel_cycling, mountain_biking, e_bike_mountain, …
const gcRidden = (type) => /cycl|bik|ride|bmx/i.test(type || "") && !/indoor|virtual|spin/i.test(type || "");
function gcKindText(type) {
  const t = String(type || "");
  if (/indoor|virtual|spin/i.test(t)) return "an indoor ride";
  if (/walk|hik|trek|mountaineer/i.test(t)) return "a walk or hike";
  if (/run/i.test(t)) return "a run";
  if (/swim|paddl|row|kayak|sup|surf|boat|sail/i.test(t)) return "on the water";
  if (/ski|snow/i.test(t)) return "snow sports";
  if (/driv|motor|car/i.test(t)) return "a drive";
  return "not marked as a ride";
}

// A token lasts 24 hours and can't be refreshed: swap the key for a new one when needed.
async function gcToken(env, force) {
  const key = gcKey(env);
  if (!key) throw httpError(400, "GARMIN_CONNECT_KEY isn't set");
  const fp = (await sha256Hex(key)).slice(0, 16);
  const cached = JSON.parse((await env.RIDES.get("gc:token")) || "null");
  if (!force && cached && cached.fp === fp && cached.exp - Date.now() > 3600e3) return cached.token;
  const res = await fetch(`${GC_API}/personalapitoken-service/personal-api/personal-api-key/token`, {
    method: "POST",
    headers: { Accept: "*/*", Authorization: `ApiKey ${key}`, "User-Agent": "ride-studio-worker" },
  });
  if (!res.ok) {
    const s = await atState(env, AT_SOURCES.garmin);
    s.error = res.status === 401 || res.status === 403
      ? "Garmin didn't accept the key. It may have expired: make a new one in Garmin Connect and replace GARMIN_CONNECT_KEY."
      : `Garmin's sign-in returned ${res.status}`;
    await atSave(env, AT_SOURCES.garmin, s);
    throw httpError(502, s.error);
  }
  const token = (await res.text()).trim();
  let exp = Date.now() + 23 * 3600e3;
  try { exp = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).exp * 1000 || exp; } catch {}
  await env.RIDES.put("gc:token", JSON.stringify({ token, exp, fp }));
  return token;
}

async function gcFetch(env, path, accept = "application/json") {
  let res;
  for (const force of [false, true]) {
    res = await fetch(`${GC_API}${path}`, { headers: { Authorization: `Bearer ${await gcToken(env, force)}`, Accept: accept, "User-Agent": "ride-studio-worker" } });
    if (res.status !== 401) break;
  }
  return res;
}

function gcSummary(a) {
  const id = Number(a.activityId);
  const type = a.activityType?.typeKey || "";
  // startTimeGMT is "2026-12-10 15:00:00" (UTC); beginTimestamp is ms.
  const departed = a.startTimeGMT ? new Date(String(a.startTimeGMT).replace(" ", "T") + "Z").toISOString() : Number.isFinite(a.beginTimestamp) ? new Date(a.beginTimestamp).toISOString() : null;
  return {
    id,
    name: cleanText(a.activityName || "Activity", 80),
    type,
    ridden: gcRidden(type),
    why: gcKindText(type),
    departed,
    durationS: Number(a.elapsedDuration ?? a.duration) || 0,
    km: Math.round((Number(a.distance) || 0) / 100) / 10,
    url: `https://connect.garmin.com/modern/activity/${id}`,
    updated: null,
  };
}

AT_SOURCES.garmin = {
  label: "Garmin Connect",
  stateKey: "gc:state",
  url: (id) => `https://connect.garmin.com/modern/activity/${id}`,
  connected: async (env) => !!gcKey(env) && !!env.RIDES,
  status: async (env) => ({ configured: !!gcKey(env), connected: !!gcKey(env) }),
  file: (env, id) => gcFetch(env, `/download-service/files/activity/${id}`, "application/zip, application/x-zip-compressed, application/octet-stream"),
  async sync(env) {
    const s = await atState(env, this);
    // First time: the last 30 days, so a ride that's already underway is filled in.
    const since = s.since || new Date(Date.now() - 30 * 86400000).toISOString();
    const res = await gcFetch(env, `/activitylist-service/activities/search/activities?start=0&limit=40&startDate=${since.slice(0, 10)}`);
    if (!res.ok) throw httpError(502, `Garmin Connect returned ${res.status}`);
    const seen = new Set(s.seen || []);
    const fresh = ((await res.json()) || []).map(gcSummary).filter((x) => Number.isInteger(x.id) && x.departed && !seen.has(x.id));
    await atQueue(env, this, fresh);
    const s2 = await atState(env, this);
    s2.since = s2.since || since;
    s2.checked = new Date().toISOString();
    s2.error = null;
    await atSave(env, this, s2);
    return { result: await atWork(env, this) };
  },
};

// ----- Ride with GPS -----

const RWGPS = "https://ridewithgps.com";
// Riding only; a walk around camp or a drive to the start stays out
// (it can still be added by hand from Base Camp's list).
const rwgpsRidden = (type) => /^(cycling|e_biking):/.test(type || "") && !/:(indoor|virtual)$/.test(type || "");
function rwgpsKindText(type) {
  const [k, sub] = String(type || "").split(":");
  if (k === "cycling" || k === "e_biking") return sub === "virtual" ? "a virtual ride" : "an indoor ride";
  return { walking: "a walk or hike", running: "a run", driving: "a drive", motorcycling: "a motorbike ride", swimming: "a swim", snow: "snow sports", training: "a workout" }[k] || "not marked as a ride";
}

function rwgpsConfig(env) {
  const v = (k) => String(env[k] || "").trim();
  const c = { apiKey: v("RWGPS_API_KEY"), clientId: v("RWGPS_CLIENT_ID"), clientSecret: v("RWGPS_CLIENT_SECRET"), apiSecret: v("RWGPS_API_SECRET") };
  c.ready = !!(c.apiKey && c.clientId && c.clientSecret && c.apiSecret);
  c.missing = Object.entries({ RWGPS_API_KEY: c.apiKey, RWGPS_CLIENT_ID: c.clientId, RWGPS_CLIENT_SECRET: c.clientSecret, RWGPS_API_SECRET: c.apiSecret })
    .filter(([, x]) => !x).map(([k]) => k);
  return c;
}
const rwgpsAuth = async (env) => JSON.parse((await env.RIDES.get("rwgps:auth")) || "null");
const rwgpsHeaders = (env, auth, accept) => ({ Authorization: `Bearer ${auth.token}`, "x-rwgps-api-key": rwgpsConfig(env).apiKey, Accept: accept, "User-Agent": "ride-studio-worker" });

async function rwgpsFetch(env, auth, path) {
  const res = await fetch(`${RWGPS}${path}`, { headers: rwgpsHeaders(env, auth, "application/json") });
  if (res.status === 401) {
    // Disconnected on Ride with GPS's side: forget the token so Base Camp says so.
    await env.RIDES.delete("rwgps:auth");
    throw httpError(401, "Ride with GPS no longer accepts the connection: connect again on Base Camp");
  }
  if (!res.ok) throw httpError(502, `Ride with GPS returned ${res.status}`);
  return res.json();
}

function rwgpsSummary(trip) {
  return {
    id: trip.id,
    name: cleanText(trip.name || "Ride", 80),
    type: trip.activity_type || "",
    ridden: rwgpsRidden(trip.activity_type),
    why: rwgpsKindText(trip.activity_type),
    departed: trip.departed_at || null,
    durationS: Number(trip.duration) || 0,
    km: Math.round((Number(trip.distance) || 0) / 100) / 10,
    url: trip.html_url || `${RWGPS}/trips/${trip.id}`,
    updated: trip.updated_at || null,
  };
}

// Look trips up in the user's recent list (no track points: cheap).
async function rwgpsSummaries(env, auth, ids) {
  const want = new Set(ids);
  const found = [];
  for (let page = 1; page <= 5 && found.length < want.size; page++) {
    const list = await rwgpsFetch(env, auth, `/api/v1/trips.json?page=${page}&page_size=100`);
    (list.trips || []).forEach((t) => want.has(t.id) && found.push(rwgpsSummary(t)));
    if ((list.trips || []).length < 100) break;
  }
  return found;
}

AT_SOURCES.rwgps = {
  label: "Ride with GPS",
  stateKey: "rwgps:state",
  url: (id) => `${RWGPS}/trips/${id}`,
  connected: async (env) => !!env.RIDES && rwgpsConfig(env).ready && !!(await env.RIDES.get("rwgps:auth")),
  async status(env) {
    const c = rwgpsConfig(env);
    const auth = c.ready ? await rwgpsAuth(env) : null;
    return { configured: c.ready, missing: c.missing, connected: !!auth, name: auth?.name || "", connectedAt: auth?.at || null };
  },
  async file(env, id) {
    const auth = await rwgpsAuth(env);
    if (!auth) throw httpError(400, "Connect Ride with GPS first");
    return fetch(`${RWGPS}/api/v1/trips/${id}.gpx`, { headers: rwgpsHeaders(env, auth, "application/gpx+xml") });
  },
  // Ask Ride with GPS what changed since last time (webhooks aren't retried).
  async sync(env) {
    const auth = await rwgpsAuth(env);
    if (!auth || !rwgpsConfig(env).ready) return { result: [] };
    const s = await atState(env, this);
    const since = s.since || new Date(Date.now() - 30 * 86400000).toISOString();
    const data = await rwgpsFetch(env, auth, `/api/v1/sync.json?since=${encodeURIComponent(since)}&assets=trips`);
    const ids = [...new Set((data.items || [])
      .filter((x) => x.item_type === "trip" && (x.action === "created" || x.action === "updated"))
      .map((x) => Number(x.item_id)).filter(Number.isInteger))];
    if (ids.length) await atQueue(env, this, await rwgpsSummaries(env, auth, ids));
    // Every new trip is queued now, so the cursor can move on before any GPX work.
    const s2 = await atState(env, this);
    s2.since = data.meta?.rwgps_datetime || new Date().toISOString();
    s2.checked = new Date().toISOString();
    await atSave(env, this, s2);
    return { result: await atWork(env, this) };
  },
};

// The Base Camp's "Connect" button: send the browser to Ride with GPS.
async function rwgpsConnect(env, url, body) {
  const c = rwgpsConfig(env);
  if (!c.ready) throw httpError(400, `Add ${c.missing.join(", ")} to the Worker first`);
  const back = String(body.back || "");
  if (!/^https:\/\/[^\s]+$/.test(back)) throw httpError(400, "back must be Base Camp's https address");
  const state = crypto.randomUUID();
  await env.RIDES.put(`rwgps:oauth:${state}`, back, { expirationTtl: 600 });
  const q = new URLSearchParams({ client_id: c.clientId, redirect_uri: `${url.origin}/rwgps/callback`, response_type: "code", state });
  return { url: `${RWGPS}/oauth/authorize?${q}` };
}

// Ride with GPS sends the browser back here with a one-time code.
async function rwgpsCallback(env, ctx, url) {
  const state = url.searchParams.get("state") || "";
  const back = state && (await env.RIDES.get(`rwgps:oauth:${state}`));
  if (!back) throw httpError(400, "This sign-in link has expired: start again from Base Camp");
  await env.RIDES.delete(`rwgps:oauth:${state}`);
  const go = (result) => Response.redirect(`${back.split("#")[0]}#rwgps=${result}`, 302);
  const code = url.searchParams.get("code");
  if (!code) return go("declined");
  const c = rwgpsConfig(env);
  const res = await fetch(`${RWGPS}/oauth/token.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: `${url.origin}/rwgps/callback` }),
  });
  const tok = res.ok ? await res.json().catch(() => null) : null;
  if (!tok?.access_token) return go("failed");
  const auth = { token: tok.access_token, userId: tok.user_id, at: new Date().toISOString(), name: "" };
  try {
    const me = await rwgpsFetch(env, auth, "/api/v1/users/current.json");
    auth.name = cleanText(me?.user?.name || me?.user?.display_name || "", 80);
  } catch {}
  await env.RIDES.put("rwgps:auth", JSON.stringify(auth));
  // Start from the last 30 days, so a ride that's already underway is filled in.
  const s = await atState(env, AT_SOURCES.rwgps);
  s.since = new Date(Date.now() - 30 * 86400000).toISOString();
  await atSave(env, AT_SOURCES.rwgps, s);
  ctx.waitUntil(AT_SOURCES.rwgps.sync(env).catch(() => {}));
  return go("connected");
}

async function rwgpsDisconnect(env) {
  const auth = await rwgpsAuth(env);
  if (auth) {
    const c = rwgpsConfig(env);
    await fetch(`${RWGPS}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: auth.token, client_id: c.clientId, client_secret: c.clientSecret }),
    }).catch(() => {});
  }
  await env.RIDES.delete("rwgps:auth");
}

// POST from Ride with GPS. Only trusted when signed with the API secret.
async function rwgpsWebhook(request, env, ctx) {
  const c = rwgpsConfig(env);
  if (!c.ready) throw httpError(404, "Not found");
  const raw = await request.text();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(c.apiSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const given = (request.headers.get("x-rwgps-signature") || "").trim().toLowerCase();
  if (!given || given.length !== sig.length || !timingSafeEqualHex(given, sig)) throw httpError(401, "Bad signature");
  const auth = await rwgpsAuth(env);
  const notes = JSON.parse(raw || "{}").notifications || [];
  const trips = [...new Set(notes
    .filter((n) => n.item_type === "trip" && (n.action === "created" || n.action === "updated") && auth && String(n.user_id ?? n.item_user_id) === String(auth.userId))
    .map((n) => Number(n.item_id)).filter(Number.isInteger))];
  if (notes.some((n) => n.item_type === "authorization")) ctx.waitUntil(env.RIDES.delete("rwgps:auth"));
  const src = AT_SOURCES.rwgps;
  if (auth && trips.length && !(await atState(env, src)).paused) ctx.waitUntil(rwgpsSummaries(env, auth, trips).then((l) => atQueue(env, src, l)).then(() => atWork(env, src)).catch(() => {}));
  return json({ ok: true, trips: trips.length });
}

function timingSafeEqualHex(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ----- FIT and ZIP (as site/js/fit.js; keep the two in step) -----

const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z in Unix seconds
const FIT_SEMI = 180 / 2147483648; // semicircles → degrees
const isFitFile = (u8) => u8.length >= 12 && u8[8] === 0x2e && u8[9] === 0x46 && u8[10] === 0x49 && u8[11] === 0x54;

// First .fit / .gpx file in a ZIP (Garmin Connect's "original file" download).
async function unzipFirst(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length < 4 || dv.getUint32(0, true) !== 0x04034b50) return { name: "", bytes: u8 }; // not a ZIP
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Damaged ZIP file");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let k = 0; k < count && dv.getUint32(p, true) === 0x02014b50; k++) {
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    entries.push({ method, csize, local, name });
    p += 46 + nlen + xlen + clen;
  }
  const e = entries.find((x) => /\.fit$/i.test(x.name)) || entries.find((x) => /\.gpx$/i.test(x.name)) || entries[0];
  if (!e) throw new Error("Empty ZIP file");
  const start = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
  const data = u8.subarray(start, start + e.csize);
  if (e.method === 0) return { name: e.name, bytes: data };
  if (e.method !== 8) throw new Error("Unsupported ZIP compression");
  const out = new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")));
  return { name: e.name, bytes: new Uint8Array(await out.arrayBuffer()) };
}

// Track points of a FIT file: [{ t: Unix seconds, lat, lon, ele? }], in file order.
function fitRecords(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [];
  let pos = 0;
  while (pos + 12 <= u8.length && isFitFile(u8.subarray(pos))) { // chained FIT files, one after another
    const hsize = u8[pos];
    const dsize = dv.getUint32(pos + 4, true);
    const end = Math.min(pos + hsize + dsize, u8.length);
    const defs = new Array(16);
    let last = 0; // last full timestamp, for compressed timestamp headers
    let p = pos + hsize;
    while (p < end) {
      const h = u8[p++];
      let local, ts = null;
      if (h & 0x80) { // compressed timestamp header: a data message
        local = (h >> 5) & 3;
        const off = h & 0x1f;
        ts = (last & ~0x1f) + off + (off < (last & 0x1f) ? 0x20 : 0);
        ts >>>= 0;
        last = ts;
      } else if (h & 0x40) { // definition message
        local = h & 0x0f;
        const le = u8[p + 1] === 0;
        const num = dv.getUint16(p + 2, le);
        const n = u8[p + 4];
        p += 5;
        const fields = [];
        let size = 0;
        for (let i = 0; i < n; i++, p += 3) { fields.push([u8[p], u8[p + 1], size]); size += u8[p + 1]; }
        if (h & 0x20) { const nd = u8[p++]; for (let i = 0; i < nd; i++, p += 3) size += u8[p + 1]; }
        defs[local] = { le, num, fields, size };
        continue;
      } else local = h & 0x0f;
      const d = defs[local];
      if (!d) throw new Error("Damaged FIT file");
      const at = p;
      p += d.size;
      if (p > end) break;
      let lat = null, lon = null, alt = null, ealt = null;
      for (const [f, s, o] of d.fields) {
        const q = at + o;
        if (f === 253 && s === 4) { const v = dv.getUint32(q, d.le); if (v !== 0xffffffff) { ts = v; last = v; } }
        else if (d.num !== 20) continue;
        else if (f === 0 && s === 4) { const v = dv.getInt32(q, d.le); if (v !== 0x7fffffff) lat = v; }
        else if (f === 1 && s === 4) { const v = dv.getInt32(q, d.le); if (v !== 0x7fffffff) lon = v; }
        else if (f === 2 && s === 2) { const v = dv.getUint16(q, d.le); if (v !== 0xffff) alt = v; }
        else if (f === 78 && s === 4) { const v = dv.getUint32(q, d.le); if (v !== 0xffffffff) ealt = v; }
      }
      if (d.num !== 20 || ts === null || lat === null || lon === null) continue;
      const r = { t: ts + FIT_EPOCH, lat: lat * FIT_SEMI, lon: lon * FIT_SEMI };
      const a = ealt !== null ? ealt : alt;
      if (a !== null) r.ele = a / 5 - 500;
      out.push(r);
    }
    pos = end + 2; // CRC
  }
  return out;
}


// FIT points → recorded track: the same steps Base Camp takes after
// turning them into a GPX (FitFile.fitToGpx then trailFromGpx).
function trailFromFitRecords(recs, name) {
  const feats = [];
  for (const r of recs) {
    const c = [r.lon, r.lat];
    if (r.ele !== undefined && Number.isFinite(r.ele)) c.push(r.ele);
    if (gpxValidLonLat(c)) feats.push({ c: gpxRound(c), ms: r.t * 1000, ts: null });
  }
  if (!feats.length) throw new Error("No timestamped points found in this file");
  return trailFromFeats(feats, false, name);
}

// ----- GPX → recorded track, step for step as Base Camp does it -----
// Geo.parseTrack (GPX branch) then trailFromGpx in site/js/admin.js; keep in step with those.

const TRAIL_SIMPLIFY_M = 5;    // drop points within 5 m of the line through their neighbours
const TRAIL_MAX_GAP_S = 300;   // but keep at least one point every 5 minutes

function trailFromGpxText(text, name) {
  // Each point: [lon, lat, ele?] rounded, and its time in ms (from the ISO
  // string the browser would build). "odd" marks a time the fast path
  // didn't handle; then the sort falls back to the browser's string order.
  const feats = [];
  let odd = false;
  for (const { attrs, body } of gpxTrkpts(text)) {
    const t = gpxText1(body, "time");
    const c = [Number(gpxAttr(attrs, "lon")), Number(gpxAttr(attrs, "lat"))];
    const ele = parseFloat(gpxText1(body, "ele"));
    if (Number.isFinite(ele)) c.push(ele);
    if (!t || !gpxValidLonLat(c)) continue;
    let ms = gpxFastMs(t), ts = null;
    if (ms === null) { ts = gpxIsoZ(t); ms = Date.parse(ts); odd = true; }
    feats.push({ c: gpxRound(c), ms, ts });
  }
  if (!feats.length) throw new Error("No timestamped points found in this file");
  return trailFromFeats(feats, odd, name);
}

// Shared tail: order the points, thin them like Geo.simplify, keep one every 5 minutes.
function trailFromFeats(feats, odd, name) {
  let sorted = true;
  for (let i = 1; i < feats.length && sorted; i++) if (!(feats[i - 1].ms <= feats[i].ms)) sorted = false;
  if (odd) {
    // Browser order exactly: sort the ISO strings (localeCompare).
    feats.forEach((f) => { if (f.ts === null) f.ts = new Date(f.ms).toISOString().replace(".000Z", "Z"); });
    feats.sort((a, b) => a.ts.localeCompare(b.ts));
  } else if (!sorted) {
    // All plain ISO times: string order is time order (ties keep file order).
    feats.sort((a, b) => a.ms - b.ms);
  }
  const pts = [];
  for (const f of feats) {
    const sec = Math.round(f.ms / 1000);
    if (Number.isFinite(sec)) pts.push([f.c[0], f.c[1], sec, f.c[2]]);
  }
  let inOrder = true;
  for (let i = 1; i < pts.length && inOrder; i++) if (pts[i - 1][2] > pts[i][2]) inOrder = false;
  if (!inOrder) pts.sort((a, b) => a[2] - b[2]);
  if (!pts.length) throw new Error(`${name}: no timestamped track points (export the activity as GPX)`);
  const kept = simplifyKeep(pts, TRAIL_SIMPLIFY_M);
  const out = [];
  let last = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (kept[i] || p[2] - last >= TRAIL_MAX_GAP_S || i === pts.length - 1) {
      out.push(Number.isFinite(p[3]) ? [p[2], p[0], p[1], p[3]] : [p[2], p[0], p[1]]);
      last = p[2];
    }
  }
  return { points: out, raw: pts.length };
}

// "2026-07-04T15:02:09Z" (or with .123): its ms without building Dates,
// for times new Date() reads the same way. Anything else → null (slow path).
const GPX_ISO = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,3}))?Z$/;
function gpxFastMs(t) {
  const m = GPX_ISO.exec(t);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], s = +m[6];
  if (y < 1000 || mo < 1 || mo > 12 || d < 1 || d > 28 || h > 23 || mi > 59 || s > 59) return null;
  const frac = m[7] ? +(m[7] + "00").slice(0, 3) : 0;
  return Date.UTC(y, mo - 1, d, h, mi, s, frac);
}

// Every <trkpt> (any namespace prefix): its opening tag and what's inside.
// Plain string scanning, so a day of 1-second points stays light.
function* gpxTrkpts(text) {
  const prefixed = text.indexOf(":trkpt") >= 0 && /<[\w.-]+:trkpt[\s/>]/.test(text);
  const OPEN = /<(?:[\w.-]+:)?trkpt(?=[\s/>])/g;
  const CLOSE = /<\/(?:[\w.-]+:)?trkpt\s*>/g;
  let at = 0;
  for (;;) {
    let start, nameEnd;
    if (prefixed) {
      OPEN.lastIndex = at;
      const m = OPEN.exec(text);
      if (!m) return;
      start = m.index; nameEnd = m.index + m[0].length;
    } else {
      start = text.indexOf("<trkpt", at);
      if (start < 0) return;
      nameEnd = start + 6;
      const ch = text.charCodeAt(nameEnd);
      if (!(ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47 || ch === 62)) { at = nameEnd; continue; }
    }
    const tagEnd = text.indexOf(">", nameEnd);
    if (tagEnd < 0) return;
    const attrs = text.slice(nameEnd, tagEnd);
    if (text.charCodeAt(tagEnd - 1) === 47 /* "/" */) { yield { attrs, body: "" }; at = tagEnd + 1; continue; }
    let end = prefixed ? -1 : text.indexOf("</trkpt>", tagEnd);
    let after;
    if (end >= 0) after = end + 8;
    else {
      CLOSE.lastIndex = tagEnd;
      const c = CLOSE.exec(text);
      end = c ? c.index : text.length;
      after = c ? CLOSE.lastIndex : text.length;
    }
    yield { attrs, body: text.slice(tagEnd + 1, end) };
    at = after;
  }
}

// getAttribute: null when missing (Number(null) is 0, as in the browser).
const GPX_ATTR = { lat: /(?:^|\s)lat\s*=\s*(?:"([^"]*)"|'([^']*)')/, lon: /(?:^|\s)lon\s*=\s*(?:"([^"]*)"|'([^']*)')/ };
function gpxAttr(attrs, name) {
  const m = GPX_ATTR[name].exec(attrs);
  return m ? xmlUnescape(m[1] ?? m[2]) : null;
}
// First element of that name inside the point (any namespace prefix), its
// text trimmed: textContent.trim() in the browser.
const GPX_TAG = {
  time: /<(?:[\w.-]+:)?time(?=[\s/>])(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?time\s*>)/,
  ele: /<(?:[\w.-]+:)?ele(?=[\s/>])(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?ele\s*>)/,
};
function gpxText1(body, tag) {
  const open = tag === "time" ? "<time>" : "<ele>";
  const i = body.indexOf(open);
  // Fast path: the first such element is a plain <tag> with plain text.
  if (i >= 0 && body.indexOf("<" + tag) === i && body.indexOf(":" + tag) < 0) {
    const j = body.indexOf("</" + tag + ">", i);
    if (j >= 0) {
      const v = body.slice(i + open.length, j);
      if (v.indexOf("<") < 0 && v.indexOf("&") < 0) return v.trim();
    }
  }
  if (body.indexOf(tag) < 0) return "";
  const m = GPX_TAG[tag].exec(body);
  if (!m) return "";
  let v = m[1] || "";
  if (v.indexOf("<") >= 0) v = v.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, "");
  return (v.indexOf("&") >= 0 ? xmlUnescape(v) : v).trim();
}
function xmlUnescape(s) {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[e.toLowerCase()]);
}
function gpxValidLonLat(c) {
  return c && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90;
}
function gpxIsoZ(t) {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? t : d.toISOString().replace(".000Z", "Z");
}
function gpxRound(c) {
  const out = [Math.round(c[0] * 1e5) / 1e5, Math.round(c[1] * 1e5) / 1e5];
  if (Number.isFinite(c[2])) out.push(Math.round(c[2] * 10) / 10);
  return out;
}
// Douglas–Peucker on a local flat projection (metres): Geo.simplify, but
// returning which points it keeps (the same points).
function simplifyKeep(pts, tol) {
  const n = pts.length;
  const keep = new Uint8Array(n);
  if (n < 3) { keep.fill(1); return keep; }
  const lat0 = (pts[0][1] * Math.PI) / 180;
  const kx = 111320 * Math.cos(lat0), ky = 110540;
  const X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0; i < n; i++) { X[i] = pts[i][0] * kx; Y[i] = pts[i][1] * ky; }
  keep[0] = keep[n - 1] = 1;
  const stack = [0, n - 1];
  while (stack.length) {
    const b = stack.pop(), a = stack.pop();
    let maxD = 0, idx = -1;
    const ax = X[a], ay = Y[a], bx = X[b], by = Y[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      const px = X[i], py = Y[i];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - px, ey = ay + t * dy - py;
      const d = ex * ex + ey * ey;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (idx > 0 && maxD > tol * tol) {
      keep[idx] = 1;
      stack.push(a, idx, idx, b);
    }
  }
  return keep;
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
// New-style album ids have - or _ in them; old "Public Website" ids are only
// letters and numbers (short ones start A or B; newer iPhones make long ones,
// 70+ characters). When the shape doesn't settle it, the other kind is tried too.
const icloudKind = (token) => (/[-_]/.test(token) ? "cloudkit" : /^[AB][A-Za-z0-9]{10,20}$/.test(token) || token.length > 30 ? "streams" : "cloudkit");
async function icloudEither(token, fn) {
  const first = icloudKind(token);
  try { return await fn(first); } catch (e) {
    if (e.status !== 404 || /[-_]/.test(token)) throw e;
    return await fn(first === "cloudkit" ? "streams" : "cloudkit");
  }
}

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
  if (!/^[A-Za-z0-9]{6,120}$/.test(token)) throw httpError(400, "Bad iCloud album link");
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
  if (!/^[A-Za-z0-9_-]{6,120}$/.test(token)) throw httpError(400, "Bad iCloud album link");
  const got = await icloudEither(token, async (kind) => (kind === "cloudkit" ? { ck: await ckAlbum(token) } : await icloudStream(token)));
  if (got.ck) return { name: got.ck.title, items: ckItems(got.ck.records) };
  const { host, stream } = got;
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
    if (!/^[A-Za-z0-9_-]{6,120}$/.test(token)) throw httpError(400, "Bad iCloud album link");
    const got = await icloudEither(token, async (kind) => (kind === "cloudkit" ? { ck: await ckAlbum(token) } : await icloudStream(token)));
    if (got.ck) return { ok: true, name: got.ck.title, count: ckItems(got.ck.records).length, kind: "new" };
    const { stream } = got;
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
// "worker" in site/version.json), so Base Camp knows to ask for the new
// code to be pasted into Cloudflare.
const WORKER_VERSION = 6;
async function buildMaps(request, env, url, method, workflow = "offline-map.yml") {
  const asked = method === "POST" ? (await readJson(request).catch(() => ({}))).repo : url.searchParams.get("repo");
  const repo = githubRepo(env, asked);
  if (method === "POST") return startWorkflow(env, repo, workflow);
  if (method !== "GET") throw httpError(405, "GET or POST");
  return latestRun(env, repo, workflow);
}

// Starts (POST) or reports on (GET) the "Update Worker" workflow, which puts
// this copy's worker.js into Cloudflare. "missing": this copy doesn't have
// that workflow yet, or the token can't see it.
const UPDATE_WORKER = { update: "Update the Worker", undo: "Undo the last update", check: "Only check, change nothing" };
async function updateWorker(request, env, url, method) {
  const body = method === "POST" ? await readJson(request) : {};
  if (method === "GET" && !env.GITHUB_TOKEN) return { status: "off" };
  const repo = githubRepo(env, method === "POST" ? body.repo : url.searchParams.get("repo"));
  if (method !== "GET" && method !== "POST") throw httpError(405, "GET or POST");
  if (method === "POST" && !Object.hasOwn(UPDATE_WORKER, body.what)) throw httpError(400, "Unknown choice");
  const last = await latestRun(env, repo, "update-worker.yml", true);
  if (method === "GET") return last;
  if (last.tokenProblem) throw httpError(502, last.tokenProblem);
  if (last.status === "missing") throw httpError(502, "GitHub has no Update Worker file in your copy yet");
  if (last.status !== "none" && last.status !== "completed") throw httpError(409, "An update is already running");
  return { ...(await startWorkflow(env, repo, "update-worker.yml", { what: UPDATE_WORKER[body.what] })), after: last.id || 0 };
}

function githubRepo(env, asked) {
  const repo = String(env.GITHUB_REPO || DEFAULT_GITHUB_REPO || asked || "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw httpError(400, "Unknown GitHub repository");
  if (!env.GITHUB_TOKEN) throw httpError(501, "One-tap GitHub actions aren't set up (no GITHUB_TOKEN secret on the Worker)");
  return repo;
}

function github(env, repo, workflow, path, init = {}) {
  return fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ride-tracker-worker", ...(init.body ? { "Content-Type": "application/json" } : {}) },
  });
}

async function startWorkflow(env, repo, workflow, inputs) {
  const res = await github(env, repo, workflow, "/dispatches", { method: "POST", body: JSON.stringify({ ref: String(env.GITHUB_BRANCH || "main"), ...(inputs ? { inputs } : {}) }) });
  if (res.status !== 204) {
    const why = res.status === 401 ? "GitHub didn't accept the token (expired or mistyped?)" : res.status === 403 || res.status === 404 ? "the token can't run this repo's workflows (it needs Actions: read and write on this repo)" : `GitHub answered ${res.status}`;
    throw httpError(502, why);
  }
  return { ok: true, started: new Date().toISOString() };
}

async function latestRun(env, repo, workflow, missingOk) {
  const res = await github(env, repo, workflow, "/runs?per_page=1");
  if (res.status === 401) return { status: "token", tokenProblem: "GitHub didn't accept the token (expired or revoked?)" };
  if (res.status === 404 && missingOk) return { status: "missing" };
  if (!res.ok) throw httpError(502, `GitHub answered ${res.status}`);
  // GitHub says when a fine-grained token expires, e.g. "2027-12-15 09:00:00 +0900" (absent: never).
  const exp = (res.headers.get("github-authentication-token-expiration") || "").trim()
    .replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ?(?:UTC|([+-]\d\d)(\d\d))$/, (_, d, t, h, m) => `${d}T${t}${h ? `${h}:${m}` : "Z"}`);
  const tokenExpires = exp && !Number.isNaN(Date.parse(exp)) ? new Date(exp).toISOString() : null;
  const run = ((await res.json()).workflow_runs || [])[0];
  return { tokenExpires, ...(run ? { status: run.status, conclusion: run.conclusion, created: run.created_at, url: run.html_url, id: run.id, title: run.display_title } : { status: "none" }) };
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
