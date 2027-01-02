// sw.js — keeps the ride planner working offline.
//
// Saved copy first: the page and its scripts open from the cache at once, with
// or without signal (a weak signal can leave a request hanging). A few seconds
// later the page and everything it loads are fetched again, and replace the
// saved ones only when all of them arrived, so an old page never runs with new
// scripts. If something changed, the open page is told (plan.js offers to
// reload). Map libraries, fonts and map icons from the CDNs are cached once.
// Rides, routes and the downloaded map are stored by plan.js ("plan-data").
const APP_CACHE = "plan-app-v56";
const LIB_CACHE = "plan-lib-v1";
const NET_TIMEOUT_MS = 3500;
const REFRESH_WAIT_MS = 3000; // let the ride and the map load first
const REFRESH_MAX_MS = 30000;

const INDEX = new URL("index.html", self.registration.scope).href;
// Besides the page and every file it loads (read from index.html itself):
const APP_FILES = ["icon-512.png"];

const FONT_BASE = "https://protomaps.github.io/basemaps-assets/fonts/";
const FONTS = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic"];
const RANGES = ["0-255", "256-511", "8192-8447"];
const SPRITE = "https://protomaps.github.io/basemaps-assets/sprites/v4/light";
const LIB_FILES = [
  "https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.0/dist/maplibre-gl.js",
  "https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.0/dist/maplibre-gl.css",
  "https://cdn.jsdelivr.net/npm/pmtiles@4.5.0/dist/pmtiles.js",
  "https://cdn.jsdelivr.net/npm/@protomaps/basemaps@5.7.2/dist/basemaps.js",
  "https://cdn.jsdelivr.net/npm/@photostructure/tz-lookup@11.8.0/tz.js",
  `${SPRITE}.json`, `${SPRITE}.png`, `${SPRITE}@2x.json`, `${SPRITE}@2x.png`,
  ...FONTS.flatMap((f) => RANGES.map((r) => `${FONT_BASE}${encodeURIComponent(f)}/${r}.pbf`)),
];
const LIB_HOSTS = ["cdn.jsdelivr.net", "protomaps.github.io"];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    // Without the whole planner this version isn't installed: the one before stays.
    const files = await fetchApp();
    await saveApp(await caches.open(APP_CACHE), files);
    const lib = await caches.open(LIB_CACHE);
    // One by one, so a single failure doesn't stop the rest.
    await Promise.all(LIB_FILES.map((u) => lib.match(u).then((hit) => hit || lib.add(u)).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = [APP_CACHE, LIB_CACHE, "plan-data-v1"];
    // Only the planner's own caches: the site app (sw-app.js) keeps its own.
    const old = (await caches.keys()).filter((k) => k.startsWith("plan-") && !keep.includes(k));
    // Every saved copy of the page (up to v59 each address had its own).
    const pages = async (name) => {
      const cache = await caches.open(name);
      const hits = [...await cache.matchAll(INDEX, { ignoreSearch: true }), ...await cache.matchAll(self.registration.scope, { ignoreSearch: true })];
      return Promise.all(hits.map((r) => r.text()));
    };
    const [now] = await pages(APP_CACHE);
    let changed = false;
    for (const k of old) {
      const was = await pages(k);
      if (was.length && !was.includes(now)) changed = true;
      await caches.delete(k);
    }
    await self.clients.claim();
    if (changed) await tellPages();
  })());
});

// The page and everything it loads from this site, straight from the server.
// All or nothing: throws if any of it doesn't arrive.
async function fetchApp() {
  const signal = AbortSignal.timeout(REFRESH_MAX_MS);
  const get = async (url) => {
    const res = await fetch(url, { cache: "no-cache", signal });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return { url, type: res.headers.get("Content-Type") || "", body: await res.arrayBuffer() };
  };
  const page = await get(INDEX);
  const html = new TextDecoder().decode(page.body);
  const loads = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)]
    .map((m) => new URL(m[1], INDEX).href)
    .filter((u) => u.startsWith(self.location.origin));
  if (!loads.some((u) => u.includes("/plan.js"))) throw new Error("not the planner page"); // e.g. a Wi-Fi sign-in page
  const urls = [...new Set([...loads, ...APP_FILES.map((f) => new URL(f, INDEX).href)])];
  return [...await Promise.all(urls.map(get)), page]; // the page last
}

// Saves them; true if anything differs from what was saved.
async function saveApp(cache, files) {
  let changed = false;
  for (const f of files) {
    const hit = await cache.match(f.url);
    if (hit && same(await hit.arrayBuffer(), f.body)) continue;
    changed = true;
    await cache.put(f.url, new Response(f.body, { headers: { "Content-Type": f.type } }));
  }
  return changed;
}

function same(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  return x.every((v, i) => v === y[i]);
}

async function refreshApp() {
  try {
    await new Promise((ok) => setTimeout(ok, REFRESH_WAIT_MS));
    if (await saveApp(await caches.open(APP_CACHE), await fetchApp())) await tellPages();
  } catch (e) { /* no signal, or not enough: next time */ }
}

async function tellPages() {
  for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage({ type: "plan-updated" });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (LIB_HOSTS.includes(url.hostname)) return event.respondWith(cacheFirst(req));
  if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate" && (url.pathname.endsWith("/plan/") || url.pathname.endsWith("/plan/index.html"))) {
    event.respondWith(caches.match(INDEX, { cacheName: APP_CACHE }).then((hit) => hit || networkFirst(req)));
    return event.waitUntil(refreshApp());
  }
  event.respondWith(savedFirst(req, url));
  // Everything else (the ride API, the online map) is handled by the page.
});

// The planner's own files as saved; anything else (or not saved yet) from the
// network. version.json is for the feedback form, which wants today's answer.
async function savedFirst(req, url) {
  if (!url.pathname.endsWith("/version.json") && req.cache !== "no-store") {
    const hit = await caches.match(req, { cacheName: APP_CACHE });
    if (hit) return hit;
  }
  return networkFirst(req);
}

async function cacheFirst(req) {
  const cache = await caches.open(LIB_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const font = req.url.endsWith(".pbf");
  try {
    const res = await fetch(req, font ? { signal: AbortSignal.timeout(NET_TIMEOUT_MS) } : undefined);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (e) {
    // Letters this phone doesn't have: leave them out, rather than the whole map square.
    if (font) return new Response(new ArrayBuffer(0));
    throw e;
  }
}

async function networkFirst(req) {
  const cache = await caches.open(APP_CACHE);
  try {
    const res = await Promise.race([
      // Always ask the server ("no-cache": a quick "not modified" if unchanged).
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
