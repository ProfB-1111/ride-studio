/* Ride Studio app: a small service worker for the whole site.
 * Pages always come from the network (so updates show at once); with no
 * connection, a page falls back to offline.html, which points to the
 * offline planner. It only handles page loads on this site: maps, photos and
 * the Worker are never touched. The planner (plan/) has its own, more
 * specific service worker that keeps it working offline.
 */
const CACHE = "rs-app-v2";
const OFFLINE = new URL("offline.html", self.registration.scope).href;
const KEEP = [OFFLINE, new URL("js/app.js", self.registration.scope).href, new URL("icons/rider-192.png", self.registration.scope).href];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(KEEP)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("rs-app-") && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (new URL(req.url).origin !== self.location.origin) return;
  // Pages and the app script are always checked with the server ("no-cache":
  // a quick "not modified" when nothing changed), so every tab shows the same,
  // current version instead of a copy the phone kept from earlier.
  if (req.mode === "navigate") {
    event.respondWith(fetch(new Request(req, { cache: "no-cache" })).catch(async () => (await caches.match(OFFLINE)) || Response.error()));
  } else if (KEEP.includes(req.url.split("?")[0])) {
    // The app script and what the offline page itself needs.
    event.respondWith(fetch(req, { cache: "no-cache" }).catch(async () => (await caches.match(req.url.split("?")[0])) || Response.error()));
  }
});
