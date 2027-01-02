/**
 * weather.js — the weather on the planner's map: Studio's "Today at a glance"
 * weather, following the rider.
 *
 * A small button at the map's left edge shows the weather right now; a tap
 * opens the same card as in Studio (js/weather-card.js): the hours where the
 * rider is, then the hours where today's plan ends. Only for a ride under way.
 *
 *   now         the phone's own position while the planner is open, else the
 *               last ping. The phone is asked every few minutes; its permission
 *               is only asked for by a tap on the button.
 *   done        once the day's riding is over (tracking turned off, or the
 *               day's recorded ride arrived) it is tomorrow's weather instead,
 *               the card Studio's "Tomorrow at a glance" opens, with the
 *               hours starting now instead of in the morning
 *   day's end   from where today started and the daily plan, so it stays put
 *               while the rider moves (js/ride-glance.js, as in Studio).
 *
 * The last forecast is kept with the planner's other data, so it also opens
 * without signal. plan.js calls show() with each ride it draws, and here()
 * when its own "my location" buttons find the phone.
 */
window.PlanWeather = (function () {
  "use strict";
  const WX = window.WeatherCard, U = window.Units;
  const CHECK_MS = 5 * 60e3;      // where am I, any new pings
  const OLD_MS = 15 * 60e3;       // then the forecast is asked for again
  const MOVED_M = 5000;           // or sooner, this far from where it was for
  const FAR_M = 50000;            // a phone this far off the route isn't on the ride
  const $ = (id) => document.getElementById(id);
  const S = {};                   // what ride-glance.js reads, and where the phone is
  const G = window.RideGlance(S);
  let io = null;                  // plan.js: { api, savedJson, fetchText, store }
  let wx = null;                  // { at, todayKey, here: {lat, lon, m, words}, end: {m} | null, list: [forecast, …] }
  let wt = null;                  // tomorrow's: { at, key, a: {lat, lon, m}, b, list }
  let spot = null, gpsError = "", askedAt = 0, turn = 0, checking = null, dlg = null, asked = false;

  const apart = (a, b) => Math.hypot((a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 110540);
  const mile = (m) => `${U.distUnit() === "mi" ? "mile" : "km"} ${G.numD(m)}`;
  const mine = (id) => S.ride?.id === id;
  const wxKey = (id) => `${io.api}/rides/${id}/plan-weather`; // only a name in the cache
  const tomorrowKey = (id) => `${wxKey(id)}-tomorrow`;
  const live = (r) => !r.archived && !!r.startUtc && Date.parse(r.startUtc) <= Date.now();

  // ---------- the ride ----------
  async function show(ride, mains, use) {
    io = use;
    const again = mine(ride.id), me = ++turn;
    if (!again) { wx = wt = null; S.track = S.trail = S.ride = null; dlg?.close(); }
    if (!live(ride) || !mains.length) { S.ride = null; dlg?.close(); $("btn-wx").hidden = true; return; }
    Object.assign(S, { ride: { ...ride, status: "live" }, mains });
    // What's saved, first.
    const [track, trail, last, next] = await Promise.all([io.savedJson(trackUrl()), io.savedJson(trailKey()), again ? wx : io.savedJson(wxKey(ride.id)), again ? wt : io.savedJson(tomorrowKey(ride.id))].map((p) => Promise.resolve(p).catch(() => null)));
    if (me !== turn) return;
    S.track = S.track || track;
    S.trail = trail || S.trail;
    wx = wx || last;
    wt = wt || next;
    compute();
    draw();
    check(true);
  }
  const trackUrl = () => `${io.api}/rides/${S.ride.id}/track`;
  // The recorded points: { v, points }, saved under one name, so only the newest stays.
  const trailKey = () => `${io.api}/rides/${S.ride.id}/trail`;
  const trailVersion = () => (S.ride.trailPoints > 0 ? S.ride.trailVersion || S.ride.version : 0);

  // The days so far and the route, as Studio works them out.
  function compute() {
    const { ride, mains } = S;
    const pings = (S.track?.features || []).filter((f) => f.geometry?.type === "Point" && f.properties?.timestamp)
      .sort((a, b) => a.properties.timestamp.localeCompare(b.properties.timestamp));
    pings.forEach((f) => (f.properties.tz = Geo.tzAt(...f.geometry.coordinates.slice(0, 2))));
    const gapMin = Math.max(75, 4 * (ride.intervalMin || 10));
    const split = (list) => {
      const segs = [];
      list.forEach((f, i) => {
        const prev = list[i - 1];
        if (!prev || (Date.parse(f.properties.timestamp) - Date.parse(prev.properties.timestamp)) / 60000 > gapMin || /turned off/i.test(prev.properties.event || "")) segs.push([]);
        segs.at(-1).push(f);
      });
      return segs;
    };
    const st = ride.start && mains.find((x) => x.meta.id === ride.start.route);
    const days = Progress.build(pings, mains.flatMap((x) => x.geo.features || []), split, (trailVersion() && S.trail?.points) || [], st ? { features: st.geo.features, reverse: !!ride.start.reverse } : null);
    const R = days.route.lines.length ? G.routeModel(days.route) : null;
    const last = pings.at(-1) || null;
    S.tz = last ? last.properties.tz : R ? Geo.tzAt(R.pts[0].lon, R.pts[0].lat) : Intl.DateTimeFormat().resolvedOptions().timeZone;
    Object.assign(S, { days, R, last, phone: null, pos: R ? G.position(R, days, last) : null });
  }

  // ---------- where ----------
  // Now and the day's end: { here: {lat, lon, m, words}, end: {m, lat, lon} | null, over,
  // tomorrow: {key, a, b} once the day is over, with a plan and route left }, or null.
  function places() {
    const { R, last } = S;
    if (!R) return null;
    S.todayKey = Geo.dateKey(Date.now(), S.tz);
    S.startKey = S.ride.startDate || Geo.dateKey(Date.parse(S.ride.startUtc), S.tz);
    // The newer of the phone and the last ping.
    let phone = null;
    if (spot && !(last && Date.parse(last.properties.timestamp) > spot.t)) {
      // On from the last place known, for a route that passes here twice.
      const c = last?.geometry.coordinates;
      const sn = G.snap(R, spot.lon, spot.lat, S.pos != null && c ? S.pos + apart({ lon: c[0], lat: c[1] }, spot) : S.pos, 2000);
      if (sn && sn.d <= FAR_M) phone = { ...spot, m: sn.d <= 2000 ? sn.m : null };
    }
    // The day without the phone, so its end stays put while the phone moves.
    S.phone = null;
    let day = G.liveDay();
    // Riding on after tracking was turned off.
    if (day.over && phone?.m != null && S.pos != null && Math.abs(phone.m - S.pos) > 2000) { S.phone = phone; day = G.liveDay(); S.phone = null; }
    const here = phone ? { lat: phone.lat, lon: phone.lon, m: phone.m, words: "where you are" }
      : last ? { lon: last.geometry.coordinates[0], lat: last.geometry.coordinates[1], m: S.pos, words: "where you last pinged" } : null;
    if (!here) return null;
    const goes = day.end && !day.over && !day.rest && day.end.m - (here.m ?? day.now) > 2000;
    const more = day.over && day.next != null && day.next < R.totalM - 200;
    const tomorrow = more ? { key: G.keyAdd(S.todayKey, 1), a: G.pointAt(R, day.next), b: G.pointAt(R, G.dayEnd(R, S.ride.dayPlan, day.next).m) } : null;
    return { here, end: goes ? G.pointAt(R, day.end.m) : null, over: !!day.over, tomorrow };
  }

  // Asks the phone; quietly, unless a tap asked for it.
  async function locate(tapped) {
    if (!navigator.geolocation) return;
    if (!tapped && !asked) {
      try { if ((await navigator.permissions.query({ name: "geolocation" })).state !== "granted") return; } catch (e) { return; }
    }
    await new Promise((done) => navigator.geolocation.getCurrentPosition(
      (p) => { asked = true; here(p); done(); },
      (e) => { gpsError = e.code === 1 ? "To use where you are, allow location for this site in your phone's settings." : ""; if (S.ride && S.days) draw(); done(); },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 }, // rough is plenty for weather
    ));
  }
  function here(p) {
    spot = { lon: p.coords.longitude, lat: p.coords.latitude, t: p.timestamp || Date.now() };
    gpsError = "";
    if (S.ride && S.days) { draw(); forecast(); }
  }

  // ---------- news ----------
  function check(now, tapped) {
    if (!S.ride || document.hidden || (!now && Date.now() - askedAt < CHECK_MS)) return;
    askedAt = Date.now();
    locate(tapped);
    forecast();
    const id = S.ride.id;
    checking = checking || news().catch(() => {}).finally(() => { checking = null; if (S.ride && !mine(id)) check(true); });
  }
  async function news() {
    const id = S.ride.id, url = trackUrl(), v = trailVersion(), key = trailKey();
    if (!navigator.onLine) return;
    const text = await io.fetchText(url, 30000);
    const track = JSON.parse(text);
    const trail = v && S.trail?.v !== v ? await io.fetchText(`${key}?v=${v}`, 30000).then((t) => ({ v, points: JSON.parse(t) })).catch(() => null) : null;
    if (!mine(id)) return;
    const same = S.track && (S.track.features || []).length === track.features?.length && !trail;
    await io.store(url, text);
    if (trail) await io.store(key, JSON.stringify(trail));
    if (!mine(id) || same) return;
    S.track = track;
    if (trail) S.trail = trail;
    compute();
    draw();
    forecast();
  }

  async function ask(pts, vars) {
    const q = new URLSearchParams({ latitude: pts.map((p) => p.lat.toFixed(3)).join(","), longitude: pts.map((p) => p.lon.toFixed(3)).join(","), timezone: "auto", ...vars });
    return [JSON.parse(await io.fetchText(`https://api.open-meteo.com/v1/forecast?${q}`, 20000))].flat();
  }
  let asking = false;
  async function forecast() {
    const at = places(), id = S.ride?.id;
    if (!at || asking || !navigator.onLine || !(at.tomorrow ? staleTomorrow(at.tomorrow) : stale(at))) return;
    asking = true;
    try {
      const t = at.tomorrow;
      const list = await ask(t ? [t.a, t.b] : at.end ? [at.here, at.end] : [at.here], t ? { ...WX.VARS.day, forecast_days: "3" } : WX.VARS.now);
      if (!mine(id)) return;
      const spotOf = (p) => ({ m: p.m, lat: p.lat, lon: p.lon });
      if (t) wt = { at: Date.now(), key: t.key, a: spotOf(t.a), b: spotOf(t.b), list };
      else wx = { at: Date.now(), todayKey: S.todayKey, here: at.here, end: at.end && spotOf(at.end), list };
      io.store(t ? tomorrowKey(id) : wxKey(id), JSON.stringify(t ? wt : wx)).catch(() => {});
      draw();
    } catch (e) { /* the last one stays */ } finally { asking = false; }
    if (S.ride && !mine(id)) forecast();
  }
  const sameEnd = (at) => !!at.end === !!wx.end && (!at.end || Math.abs(at.end.m - wx.end.m) < 1000);
  const stale = (at) => !wx || Date.now() - wx.at > OLD_MS || apart(wx.here, at.here) > MOVED_M || !sameEnd(at);
  const fits = (t) => !!wt && wt.key === t.key && Math.abs(wt.a.m - t.a.m) < 1000 && Math.abs(wt.b.m - t.b.m) < 1000;
  const staleTomorrow = (t) => !fits(t) || Date.now() - wt.at > OLD_MS;

  // ---------- on the page ----------
  // What to draw: the forecast for now, and the later one where the day ends.
  function view() {
    const at = places(), t = at?.tomorrow;
    if (t && fits(t) && wt.list.length === 2 && wt.list.every((d) => WX.canDay(d) && d.daily.time.includes(t.key))) {
      const daily = (k) => wt.list.map((d) => d.daily[k][d.daily.time.indexOf(t.key)]);
      return { at, t, w: wt.list[0], words: G.keyLabel(t.key), tz: wt.list[0].timezone, icon: WX.code(Math.max(...daily("weather_code"))).icon, temp: Math.max(...daily("temperature_2m_max")) };
    }
    if (!at || !wx || !WX.canNow(wx.list[0])) return { at };
    let w = wx.list[0], m = at.here.m, words = at.here.words;
    const then = at.end && wx.end && sameEnd(at) ? wx.list[1] : null;
    // No signal since a good way back: the nearer of the two saved places, by its own name.
    if (apart(wx.here, at.here) > MOVED_M) {
      if (wx.end && wx.list[1] && apart(wx.end, at.here) < apart(wx.here, at.here)) { w = wx.list[1]; m = wx.end.m; } else m = wx.here.m;
      words = "the nearest forecast saved on this phone";
    }
    const parts = WX.ahead(w, then || w, Date.now());
    const c = w.current, hour = Date.now() - wx.at > 45 * 60e3 && parts?.hour;
    return {
      at, w, words, tz: w.timezone,
      icon: hour ? hour.icon : WX.code(c.weather_code, c.is_day).icon,
      temp: hour ? hour.temp : c.temperature_2m,
      title: `Now, ${m != null ? mile(m) : words}`,
      later: parts && then ? { title: `${parts.later.name}, ${mile(at.end.m)}`, forecast: then } : null,
    };
  }
  function draw() {
    const b = $("btn-wx");
    if (!S.ride || !S.R) { b.hidden = true; return; }
    const v = view();
    b.hidden = false;
    b.querySelector("i").textContent = v.w ? v.icon : "🌡️";
    b.querySelector("b").textContent = v.w ? WX.deg(v.temp) : "";
    b.querySelector("small").textContent = v.t ? "Tomorrow" : "";
    b.title = v.t ? "Tomorrow's weather" : "Today's weather";
    b.setAttribute("aria-label", v.t ? `Weather tomorrow: high ${WX.temp(v.temp)}. Show tomorrow's weather` : v.w ? `Weather now: ${WX.temp(v.temp)}. Show today's weather` : "Today's weather");
    if (dlg?.open) fill(v);
  }
  function fill(v) {
    const box = dlg.querySelector(".wx-card"), out = dlg.querySelector(".wx-local");
    dlg.querySelector("h2 span").textContent = v.t ? "Tomorrow's weather" : "Today's weather";
    dlg.querySelector("small").textContent = v.w ? v.words : "";
    const note = dlg.querySelector(".wx-note");
    note.textContent = gpsError;
    note.hidden = !gpsError || !!v.t;
    out.hidden = !v.w || !navigator.onLine;
    if (!v.w) {
      box.textContent = !navigator.onLine ? "No forecast saved yet. It needs signal." : v.at ? "Getting the forecast…" : "Finding where you are…";
      return;
    }
    if (v.t) {
      // As Studio's "Tomorrow at a glance" (studio-home.js), but the hours start now, at camp.
      WX.day(box, v.t.key, [
        { title: `From now to morning, ${mile(v.t.a.m)}`, forecast: wt.list[0], ride: [7, 12], show: [5, 12], from: Date.now() },
        { title: `Afternoon, ${mile(v.t.b.m)}`, forecast: wt.list[1], ride: [13, 18], show: [13, 23] },
      ], { at: wt.at });
    } else WX.now(box, v.w, { at: wx.at, stopped: v.at.over, from: Date.now(), title: v.title, later: v.later });
    const o = WX.local(v.t ? v.t.a : v.at.here, v.tz);
    Object.assign(out, { href: o.url, title: o.tip });
    out.querySelector("b").textContent = o.name;
  }
  function open() {
    if (!dlg) {
      dlg = document.createElement("dialog");
      dlg.className = "wx-dlg";
      dlg.setAttribute("aria-labelledby", "wx-h");
      dlg.innerHTML = '<header><h2 id="wx-h"><span>Today\'s weather</span><small></small></h2><button type="button" class="x" aria-label="Close weather">×</button></header>'
        + '<p class="wx-note" hidden></p><div class="wx-card"></div><a class="wx-local" target="_blank" rel="noopener" hidden>For severe weather info: <b></b></a>';
      dlg.addEventListener("click", (e) => { if (e.target === dlg || e.target.closest(".x")) dlg.close(); });
      document.body.appendChild(dlg);
    }
    dlg.showModal();
    dlg.scrollTop = 0;
    dlg.querySelectorAll(".wx-hours").forEach((s) => (s.scrollLeft = 0));
    const v = view();
    fill(v);
    check(true, !v.t); // tomorrow's doesn't need to know where the phone is
  }

  $("btn-wx").addEventListener("click", open);
  setInterval(() => { if (S.ride && S.days && !document.hidden) { draw(); check(); } }, 60e3);
  document.addEventListener("visibilitychange", () => { if (S.ride && S.days && !document.hidden) { draw(); check(); } });
  window.addEventListener("online", () => S.days && check(true));
  document.addEventListener("tracker:units-changed", () => S.days && draw());
  return { show, here };
})();
