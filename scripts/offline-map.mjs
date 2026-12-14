// offline-map.mjs — helpers for the "Offline map" GitHub workflow.
//
// One map per route file, so the planner can keep just the sections needed.
//
//   node scripts/offline-map.mjs which  <api> [all|<rideId>…]
//       prints "<rideId>:<routeId>" for every route whose map needs (re)building:
//       visible routes of rides that aren't archived, new or changed since their
//       last build (or every route of the given rides / all rides when asked)
//   node scripts/offline-map.mjs corridor <api> <rideId> <routeId> <cities1000.txt> <outDir>
//       writes <outDir>/region.geojson (area to extract) and <outDir>/meta.json
//
// The corridor: 5 km either side of the route, widened to a 10 km circle
// around towns (GeoNames population ≥ 1,000) and a 15 km circle around
// cities (≥ 50,000) that lie that close to it.
import fs from "node:fs";
import * as turf from "@turf/turf";

const ROUTE_KM = 5;
const TOWN_KM = 10, TOWN_POP = 1000;
const CITY_KM = 15, CITY_POP = 50000;
// this repository's "offline-maps" release (GITHUB_REPOSITORY is set by GitHub Actions)
const RELEASE = `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/offline-maps/`;

const [cmd, api, ...rest] = process.argv.slice(2);

async function getJson(url) {
  // private tracker: the viewer password, from the repository secret TRACKER_VIEW_PASSWORD
  const headers = { "Cache-Control": "no-cache", ...(process.env.VIEW_KEY ? { "X-View-Key": process.env.VIEW_KEY } : {}) };
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return res.json();
}


async function which() {
  const asked = rest.filter(Boolean);
  const rides = await getJson(`${api}/rides`);
  const out = [];
  for (const summary of rides) {
    const wanted = asked.includes("all") || asked.includes(summary.id);
    if (!wanted && summary.archived) continue;
    const ride = await getJson(`${api}/rides/${summary.id}`);
    for (const r of (ride.routes || []).filter((x) => x.visible !== false)) {
      if (!wanted) {
        const prev = await fetch(`${RELEASE}${ride.id}--${r.id}.json`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
        if (prev && prev.routeVersion === (r.version || 0)) continue;
      }
      out.push(`${ride.id}:${r.id}`);
    }
  }
  console.log(out.join(" "));
}

function lineFeatures(geo) {
  const lines = [];
  (geo.features || []).forEach((f) => {
    const g = f.geometry || {};
    const parts = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    parts.forEach((c) => {
      const xy = c.map((p) => [p[0], p[1]]);
      if (xy.length > 1) lines.push(turf.simplify(turf.lineString(xy), { tolerance: 0.0005, highQuality: false }));
    });
  });
  return lines;
}

async function corridor() {
  const [rideId, routeId, placesFile, outDir] = rest;
  const ride = await getJson(`${api}/rides/${rideId}`);
  const route = (ride.routes || []).find((r) => r.id === routeId);
  if (!route) throw new Error(`No route ${routeId} in ${rideId}`);
  const lines = lineFeatures(await getJson(`${api}/rides/${ride.id}/routes/${route.id}?v=${route.version || 0}`));
  if (!lines.length) throw new Error("Route has no lines");

  const polys = lines.map((l) => turf.buffer(l, ROUTE_KM, { units: "kilometers", steps: 8 }));

  // Towns and cities near the route get a wider circle.
  const [minX, minY, maxX, maxY] = turf.bbox(turf.featureCollection(lines));
  const pad = 0.25;
  const places = [];
  if (placesFile && fs.existsSync(placesFile)) {
    for (const row of fs.readFileSync(placesFile, "utf8").split("\n")) {
      const c = row.split("\t");
      if (c[6] !== "P") continue;
      const lat = +c[4], lon = +c[5], pop = +c[14];
      if (!(pop >= TOWN_POP) || lon < minX - pad || lon > maxX + pad || lat < minY - pad || lat > maxY + pad) continue;
      const km = pop >= CITY_POP ? CITY_KM : TOWN_KM;
      const pt = turf.point([lon, lat]);
      const near = lines.some((l) => turf.pointToLineDistance(pt, l, { units: "kilometers" }) <= km);
      if (!near) continue;
      places.push({ name: c[1], pop, kind: km === CITY_KM ? "city" : "town", lon, lat });
      polys.push(turf.circle(pt, km, { units: "kilometers", steps: 32 }));
    }
  }

  let region = polys[0];
  for (let i = 1; i < polys.length; i += 50) {
    region = turf.union(turf.featureCollection([region, ...polys.slice(i, i + 50)]));
  }
  region = turf.truncate(region, { precision: 5 });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(`${outDir}/region.geojson`, JSON.stringify(turf.featureCollection([region])));
  const meta = {
    rideId: ride.id,
    rideName: ride.name,
    routeId: route.id,
    routeName: route.fileName || route.name,
    routeVersion: route.version || 0,
    bbox: turf.bbox(region).map((v) => +v.toFixed(5)),
    areaKm2: Math.round(turf.area(region) / 1e6),
    corridor: { routeKm: ROUTE_KM, townKm: TOWN_KM, cityKm: CITY_KM },
    places: places.map(({ name, kind, pop }) => ({ name, kind, pop })),
  };
  fs.writeFileSync(`${outDir}/meta.json`, JSON.stringify(meta, null, 1));
  console.log(`${ride.name} / ${meta.routeName}: ${meta.areaKm2} km², ${places.filter((p) => p.kind === "town").length} towns, ${places.filter((p) => p.kind === "city").length} cities`);
}

if (cmd === "which") await which();
else if (cmd === "corridor") await corridor();
else {
  console.error("usage: offline-map.mjs which|corridor …");
  process.exit(2);
}
