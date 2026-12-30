/* Ride Studio app: a small service worker for the whole site.
 * Pages always come from the network (so updates show at once); with no
 * connection, a page falls back to offline.html, which points to the
 * offline planner. The Studio home is the exception: it and its scripts are
 * kept here every time they load, so it opens with no signal (after 4 s of
 * waiting on a weak one) and shows the ride from data it saved itself. It only handles page loads on this site: maps, photos and
 * the Worker are never touched. The planner (plan/) has its own, more
 * specific service worker that keeps it working offline.
 */
const CACHE = "rs-app-v22";
const OFFLINE = new URL("offline.html", self.registration.scope).href;
const at = (p) => new URL(p, self.registration.scope).href;
const KEEP = [OFFLINE, at("js/app.js"), at("icons/rider-192.png")];
// The Studio home: page and scripts, kept for use with no signal.
const STUDIO = at("studio.html");
const STUDIO_FILES = [STUDIO, at("settings.js"), at("js/viewkey.js"), at("js/units.js"), at("js/geo.js"), at("js/progress.js"), at("js/ride-glance.js"), at("css/ride-glance.css"), at("js/social.js"), at("js/thoughts.js"), at("js/key-dates.js"), at("js/studio-home.js"), at("js/qtip.js")];
const PAGE_WAIT_MS = 4000;
// The map libraries Studio's mini maps use (same pinned copies as the planner).
const MAP_LIBS = [
  "https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.0/dist/maplibre-gl.js",
  "https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.0/dist/maplibre-gl.css",
  "https://cdn.jsdelivr.net/npm/pmtiles@4.5.0/dist/pmtiles.js",
  "https://cdn.jsdelivr.net/npm/@protomaps/basemaps@5.7.2/dist/basemaps.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then(async (c) => {
    await c.addAll(KEEP);
    await Promise.all(STUDIO_FILES.map((u) => c.add(new Request(u, { cache: "no-cache" })).catch(() => {})));
  }).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("rs-app-") && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (MAP_LIBS.includes(req.url)) return event.respondWith(caches.match(req.url).then((hit) => hit || fetch(req).then(async (res) => { if (res.ok || res.type === "opaque") (await caches.open(CACHE)).put(req.url, res.clone()); return res; })));
  if (new URL(req.url).origin !== self.location.origin) return;
  // Pages and the app script are always checked with the server ("no-cache":
  // a quick "not modified" when nothing changed), so every tab shows the same,
  // current version instead of a copy the phone kept from earlier.
  const bare = req.url.split("?")[0].split("#")[0];
  if (req.mode === "navigate" && bare === STUDIO) return event.respondWith(studioPage(req));
  if (STUDIO_FILES.includes(bare) && bare !== STUDIO) return event.respondWith(kept(req, bare));
  if (req.mode === "navigate") {
    event.respondWith(fetch(new Request(req, { cache: "no-cache" })).catch(async () => (await caches.match(OFFLINE)) || Response.error()));
  } else if (KEEP.includes(req.url.split("?")[0])) {
    // The app script and what the offline page itself needs.
    event.respondWith(fetch(req, { cache: "no-cache" }).catch(async () => (await caches.match(req.url.split("?")[0])) || Response.error()));
  }
});

// Network (checked with the server), saved for later; the saved copy when
// there's no signal.
async function kept(req, bare) {
  try {
    const res = await fetch(new Request(req, { cache: "no-cache" }));
    if (res.ok) (await caches.open(CACHE)).put(bare, res.clone());
    return res;
  } catch (e) {
    return (await caches.match(bare)) || Response.error();
  }
}

// The Studio page: the network if it answers within 4 s, else the saved copy
// (the network answer still refreshes the saved copy when it comes).
async function studioPage(req) {
  const net = fetch(new Request(req.url, { cache: "no-cache", credentials: "same-origin" })).then(async (res) => {
    if (res.ok) await (await caches.open(CACHE)).put(STUDIO, res.clone());
    return res;
  });
  const saved = () => caches.match(STUDIO);
  const timer = new Promise((ok) => setTimeout(ok, PAGE_WAIT_MS, "slow"));
  try {
    const first = await Promise.race([net, timer]);
    if (first !== "slow") return first;
    return (await saved()) || (await net);
  } catch (e) {
    return (await saved()) || (await caches.match(OFFLINE)) || Response.error();
  }
}
