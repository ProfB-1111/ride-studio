/**
 * ride-list.js — which ride a page shows, and loading one ride in full.
 * Shared by the live map, the photo album, the Rides page and Base Camp.
 *
 *   RideList.status(r)          "live" | "planned" | "archived"
 *   RideList.pick(rides, id)    the ride asked for; else the live one (started last),
 *                               else the next planned one, else the newest finished one.
 *                               Rides switched off in Base Camp ("Show in Rides") only
 *                               when asked for.
 *   RideList.load(api, id)      { ride, status, routes, track, trail, days }
 */
window.RideList = (function () {
  function status(r) {
    if (r.archived) return "archived";
    return r.startUtc && Date.parse(r.startUtc) <= Date.now() ? "live" : "planned";
  }
  const start = (r) => String(r.startUtc || r.startDate || "");
  const newest = (a, b) => start(b).localeCompare(start(a));
  const soonest = (a, b) => (start(a) || "9").localeCompare(start(b) || "9"); // no date yet: last
  const shown = (rides, st) => rides.filter((r) => !r.hidden && status(r) === st).sort(st === "planned" ? soonest : newest);

  function pick(rides, wanted) {
    return (wanted && rides.find((r) => r.id === wanted)) || shown(rides, "live")[0] || shown(rides, "planned")[0] || shown(rides, "archived")[0] || null;
  }

  async function json(url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`Couldn't load ${url.split("/").slice(-2).join("/")} (${res.status})`);
    return res.json();
  }

  // Pings → stretches without a long gap or "tracking off" between them.
  const splitter = (ride) => (pts) => {
    const gapMin = Math.max(75, 4 * (ride.intervalMin || 10)), out = [];
    let cur = [];
    pts.forEach((f, i) => {
      const prev = pts[i - 1];
      if (prev && ((Date.parse(f.properties.timestamp) - Date.parse(prev.properties.timestamp)) / 60000 > gapMin || /turned off/i.test(prev.properties.event || ""))) {
        out.push(cur);
        cur = [];
      }
      cur.push(f);
    });
    if (cur.length) out.push(cur);
    return out;
  };

  async function load(api, id) {
    const ride = await json(`${api}/rides/${encodeURIComponent(id)}`);
    const st = (ride.status = status(ride)), base = `${api}/rides/${ride.id}`;
    const [routes, track, trail] = await Promise.all([
      Promise.all((ride.routes || []).filter((r) => r.visible !== false).map(async (r) => ({ id: r.id, role: r.role, data: await json(`${base}/routes/${r.id}?v=${r.version || ride.version}`).catch(() => null) }))),
      st === "planned" ? { features: [] } : json(`${base}/track${st === "archived" ? `?v=${ride.version}` : ""}`),
      ride.trailPoints > 0 ? json(`${base}/trail?v=${ride.trailVersion || ride.version}`).catch(() => []) : [],
    ]);
    track.features.forEach((f) => (f.properties.tz = Geo.tzAt(f.geometry.coordinates[0], f.geometry.coordinates[1])));
    track.features.sort((a, b) => a.properties.timestamp.localeCompare(b.properties.timestamp));
    const have = routes.filter((r) => r.data);
    const mains = have.filter((r) => r.role !== "alt").flatMap((r) => r.data.features);
    const from = ride.start && have.find((r) => r.id === ride.start.route && r.role !== "alt");
    const days = Progress.build(track.features, mains, splitter(ride), trail, from ? { features: from.data.features, reverse: !!ride.start.reverse } : null);
    return { ride, status: st, routes: have, track, trail, days };
  }

  return { status, pick, shown, load, json };
})();
