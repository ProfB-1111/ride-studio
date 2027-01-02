/* Ride Studio app: a small service worker for the whole site.
 * Pages always come from the network (so updates show at once); with no
 * connection, a page falls back to offline.html, which points to the
 * offline planner. The Studio home is the exception: it opens from its saved
 * copy at once, with or without signal (like the planner). A few seconds
 * later the page and everything it loads are fetched again, and replace the
 * saved ones only when all of them arrived, so an old page never runs with
 * new scripts. If something changed, the open page is told (studio-home.js
 * offers to reload). It only handles page loads on this site: maps, photos
 * and the Worker are never touched. The planner (plan/) has its own, more
 * specific service worker that keeps it working offline.
 */
const CACHE = "rs-app-v24";
const LIB_CACHE = "rs-lib-v1"; // stays when CACHE gets a new name
const OFFLINE = new URL("offline.html", self.registration.scope).href;
const at = (p) => new URL(p, self.registration.scope).href;
const KEEP = [OFFLINE, at("js/app.js"), at("icons/rider-192.png")];
// The Studio home. What it loads from this site is read from the page itself.
const STUDIO = at("studio.html");
const REFRESH_WAIT_MS = 5000; // let the ride load first
const REFRESH_MAX_MS = 60000;
// What Studio loads from elsewhere, by exact version: the map libraries (same
// pinned copies as the planner), time zones, and the heading font.
const LIBS = [
  "https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.0/dist/maplibre-gl.js",
  "https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.0/dist/maplibre-gl.css",
  "https://cdn.jsdelivr.net/npm/pmtiles@4.5.0/dist/pmtiles.js",
  "https://cdn.jsdelivr.net/npm/@protomaps/basemaps@5.7.2/dist/basemaps.js",
  "https://cdn.jsdelivr.net/npm/@photostructure/tz-lookup@11.8.0/tz.js",
  "https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@700&display=swap",
];
const isLib = (url) => LIBS.includes(url) || url.startsWith("https://fonts.gstatic.com/s/barlowcondensed/");

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    // Without the whole Studio page this version isn't installed: the one before stays.
    const files = await fetchStudio();
    const c = await caches.open(CACHE);
    await c.addAll(KEEP);
    await saveStudio(c, files);
    await keepLibs();
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("rs-app-") && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
    await tellPages(); // a page that has these files already says nothing
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (isLib(req.url)) return event.respondWith(lib(req));
  if (new URL(req.url).origin !== self.location.origin) return;
  const bare = req.url.split("?")[0].split("#")[0];
  if (req.mode === "navigate" && bare === STUDIO) {
    event.respondWith(studioPage(req));
    return event.waitUntil(refreshStudio());
  }
  // Pages and the app script are always checked with the server ("no-cache":
  // a quick "not modified" when nothing changed), so every tab shows the same,
  // current version instead of a copy the phone kept from earlier.
  if (req.mode === "navigate") {
    event.respondWith(fetch(new Request(req, { cache: "no-cache" })).catch(async () => (await caches.match(OFFLINE)) || Response.error()));
  } else if (req.referrer.split("?")[0].split("#")[0] === STUDIO && ["script", "style", "manifest"].includes(req.destination)) {
    // Studio's own files, by the exact address its saved page uses.
    event.respondWith(studioFile(req, bare));
  } else if (KEEP.includes(bare)) {
    // The app script and what the offline page itself needs.
    event.respondWith(fetch(req, { cache: "no-cache" }).catch(async () => (await saved(bare)) || Response.error()));
  }
});

const saved = (url) => caches.match(url, { cacheName: CACHE });

async function studioFile(req, bare) {
  const hit = await saved(req.url);
  // Saved before the setup filled in settings.js: ask the server, or Studio
  // would still say it isn't connected.
  if (hit && (bare !== at("settings.js") || /workerUrl:\s*["']\s*http/.test(await hit.clone().text()))) return hit;
  return fetch(req, { cache: "no-cache" }).catch(() => hit || Response.error());
}

async function lib(req) {
  const hit = await caches.match(req.url);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") {
    const copy = res.clone();
    caches.open(LIB_CACHE).then((c) => c.put(req.url, copy)).catch(() => {});
  }
  return res;
}

// All of them, so the next visit doesn't wait for one. One by one: a failure
// doesn't stop the rest (the page then asks for it itself).
async function keepLibs() {
  const c = await caches.open(LIB_CACHE);
  await Promise.all(LIBS.map(async (u) => {
    if (await c.match(u)) return;
    const res = (await caches.match(u)) || (await fetch(u, { signal: AbortSignal.timeout(REFRESH_MAX_MS) }));
    if (res.ok || res.type === "opaque") await c.put(u, res);
  }).map((p) => p.catch(() => {})));
}

// The saved Studio page; the network the first time.
async function studioPage(req) {
  const hit = await saved(STUDIO);
  if (hit) return hit;
  try {
    return await fetch(new Request(req.url, { cache: "no-cache", credentials: "same-origin" }));
  } catch (e) {
    return (await saved(OFFLINE)) || Response.error();
  }
}

// The files a Studio page loads from this site, by their full address.
const loadsOf = (html) => [...new Set([...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)]
  .map((m) => new URL(m[1], STUDIO).href)
  .filter((u) => u.startsWith(self.location.origin) && /\.(js|css|webmanifest)(\?|$)/.test(u)))];

// The page and its files, straight from the server. All or nothing: throws if
// any of it doesn't arrive.
async function fetchStudio() {
  const signal = AbortSignal.timeout(REFRESH_MAX_MS);
  const get = async (url) => {
    const res = await fetch(url, { cache: "no-cache", signal });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return { url, type: res.headers.get("Content-Type") || "", body: await res.arrayBuffer() };
  };
  const page = await get(STUDIO);
  const loads = loadsOf(new TextDecoder().decode(page.body));
  if (!loads.some((u) => u.includes("/studio-home.js"))) throw new Error("not the Studio page"); // e.g. a Wi-Fi sign-in page
  return [...await Promise.all(loads.map(get)), page]; // the page last
}

// Saves them; true if anything differs from what was saved.
async function saveStudio(cache, files) {
  let changed = false;
  for (const f of files) {
    const hit = await cache.match(f.url);
    if (hit && same(await hit.arrayBuffer(), f.body)) continue;
    changed = true;
    await cache.put(f.url, new Response(f.body, { headers: { "Content-Type": f.type } }));
  }
  if (changed) { // files only the older page used
    const now = [...files.map((f) => f.url), ...KEEP];
    for (const r of await cache.keys()) if (!now.includes(r.url)) await cache.delete(r);
  }
  return changed;
}

function same(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  return x.every((v, i) => v === y[i]);
}

async function refreshStudio() {
  try {
    await new Promise((ok) => setTimeout(ok, REFRESH_WAIT_MS));
    const files = await fetchStudio();
    if (!(await caches.has(CACHE))) return; // a newer version of this file took over
    if (await saveStudio(await caches.open(CACHE), files)) await tellPages();
  } catch (e) { /* no signal, or not enough: next time */ }
}

async function tellPages() {
  const page = await saved(STUDIO);
  if (!page) return;
  const files = loadsOf(await page.text()).filter((u) => !/\.webmanifest/.test(u));
  for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage({ type: "studio-updated", files });
}
