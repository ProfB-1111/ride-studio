// sw.js — keeps the ride planner working offline.
//
// App files (this folder, the shared site scripts) are fetched fresh when
// there's signal and served from the cache when there isn't. Map libraries,
// fonts and map icons from the CDNs are cached once and reused. Rides,
// routes and the downloaded map are stored by plan.js itself ("plan-data").
const APP_CACHE = "plan-app-v52";
const LIB_CACHE = "plan-lib-v1";
const NET_TIMEOUT_MS = 3500;

const APP_FILES = ["./", "index.html", "plan.js", "plan.css", "manifest.webmanifest", "icon-192.png", "icon-512.png",
  "../js/units.js", "../js/geo.js", "../js/progress.js", "../js/viewkey.js", "../settings.js", "../js/app.js", "../js/qtip.js"];

const FONT_BASE = "https://protomaps.github.io/basemaps-assets/fonts/";
const FONTS = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic"];
const RANGES = ["0-255", "256-511", "8192-8447"];
const SPRITE = "https://protomaps.github.io/basemaps-assets/sprites/v4/light";
const LIB_FILES = [
  "https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.0/dist/maplibre-gl.js",
  "https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.0/dist/maplibre-gl.css",
  "https://cdn.jsdelivr.net/npm/pmtiles@4.5.0/dist/pmtiles.js",
  "https://cdn.jsdelivr.net/npm/@protomaps/basemaps@5.7.2/dist/basemaps.js",
  `${SPRITE}.json`, `${SPRITE}.png`, `${SPRITE}@2x.json`, `${SPRITE}@2x.png`,
  ...FONTS.flatMap((f) => RANGES.map((r) => `${FONT_BASE}${encodeURIComponent(f)}/${r}.pbf`)),
];
const LIB_HOSTS = ["cdn.jsdelivr.net", "protomaps.github.io"];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const app = await caches.open(APP_CACHE);
    const lib = await caches.open(LIB_CACHE);
    // One by one, so a single failure doesn't stop the rest.
    await Promise.all([
      ...APP_FILES.map((u) => app.add(u).catch(() => {})),
      ...LIB_FILES.map((u) => lib.match(u).then((hit) => hit || lib.add(u)).catch(() => {})),
    ]);
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = [APP_CACHE, LIB_CACHE, "plan-data-v1"];
    // Only the planner's own caches: the site app (sw-app.js) keeps its own.
    for (const k of await caches.keys()) if (k.startsWith("plan-") && !keep.includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (LIB_HOSTS.includes(url.hostname)) return event.respondWith(cacheFirst(req));
  if (url.origin === self.location.origin) return event.respondWith(networkFirst(req));
  // Everything else (the ride API, the online map) is handled by the page.
});

async function cacheFirst(req) {
  const cache = await caches.open(LIB_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

async function networkFirst(req) {
  const cache = await caches.open(APP_CACHE);
  try {
    const res = await Promise.race([
      // Always ask the server ("no-cache": a quick "not modified" if unchanged),
      // so the planner never mixes an old page with new scripts.
      fetch(req.mode === "navigate" ? new Request(req, { cache: "no-cache" }) : req, req.mode === "navigate" ? undefined : { cache: "no-cache" }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), NET_TIMEOUT_MS)),
    ]);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = (await cache.match(req)) || (await cache.match(req, { ignoreSearch: true }));
    if (hit) return hit;
    throw err;
  }
}
