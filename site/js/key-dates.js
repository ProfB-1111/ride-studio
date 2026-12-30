/**
 * key-dates.js — when the rider's keys run out, for the reminders 30 and 5
 * days before: Base Camp's note, Studio's "Needs you", and the date under
 * each key's job on How to.
 *
 * The rider types the Cloudflare and Garmin Connect dates (GET/PUT
 * /admin/key-dates on their own Worker: dates only, never a key). GitHub's
 * comes from GitHub itself, with /admin/build-maps. A Worker that doesn't
 * know key dates yet answers 404: `old` is true and GitHub's still works.
 */
(function () {
  "use strict";
  const KEYS = {
    github: { name: "GitHub key", job: "github-key" },
    cloudflare: { name: "Cloudflare key", job: "cloudflare-key" },
    garmin: { name: "Garmin Connect key", job: "garmin-connect" },
  };
  const FIRST = 30, LAST = 5; // days before
  const ls = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private window */ } } };
  const pad = (n) => String(n).padStart(2, "0");
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const day = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const shift = (s, days) => { const d = day(s); d.setDate(d.getDate() + days); return iso(d); };
  const left = (s) => Math.round((day(s) - day(iso(new Date()))) / 86400000);
  const show = (s, year = true) => day(s).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });

  async function ask(at, path, init) {
    const res = await fetch(at.api + path, { cache: "no-store", ...init, headers: { Authorization: `Bearer ${at.pw}`, ...(init?.body ? { "Content-Type": "application/json" } : {}) } });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(body?.error || `The Worker answered ${res.status}`), { status: res.status });
    return body;
  }

  // at: {api, pw, repo}. dates: {github?, cloudflare?, garmin?} as YYYY-MM-DD;
  // stopped: GitHub no longer takes its key; failed: no answer about the saved dates.
  async function load(at, maps) {
    const out = { dates: {}, old: false, stopped: false, failed: false, status: 0 };
    const [saved, gh] = await Promise.all([
      ask(at, "/admin/key-dates").catch((e) => { out.old = e.status === 404; out.failed = !out.old; out.status = e.status || 0; return {}; }),
      maps !== undefined ? maps : ask(at, `/admin/build-maps?repo=${encodeURIComponent(at.repo || "")}`).catch(() => null),
    ]);
    for (const k of ["cloudflare", "garmin"]) if (/^\d{4}-\d\d-\d\d$/.test(saved?.[k] || "")) out.dates[k] = saved[k];
    if (gh?.tokenExpires && !Number.isNaN(Date.parse(gh.tokenExpires))) out.dates.github = iso(new Date(gh.tokenExpires));
    out.stopped = !!gh?.tokenProblem;
    return out;
  }
  const save = (at, key, date) => ask(at, "/admin/key-dates", { method: "PUT", body: JSON.stringify({ key, date }) });

  // The reminders to show now, soonest first. One put away at 30 days comes
  // back at 5 (on this device), and a new date starts over.
  const hidden = () => { try { return JSON.parse(ls.get("keys.hidden") || "{}"); } catch (e) { return {}; } };
  function due(info) {
    const away = hidden(), out = [];
    for (const [key, k] of Object.entries(KEYS)) {
      const date = info.dates[key], n = date ? left(date) : null;
      const stopped = key === "github" && info.stopped;
      if (!stopped && (n == null || n > FIRST)) continue;
      if (!stopped && n > LAST && away[key] === date) continue;
      const text = stopped ? `Your ${k.name} has stopped working` : n < 0 ? `Your ${k.name} ran out on ${show(date)}` : n === 0 ? `Your ${k.name} runs out today` : `Your ${k.name} runs out in ${n} day${n === 1 ? "" : "s"}`;
      out.push({ key, date, left: stopped ? -1 : n, text, link: `guide/how-to.html#${k.job}`, canHide: !stopped && n > LAST });
    }
    return out.sort((a, b) => a.left - b.left);
  }
  const hide = (item) => ls.set("keys.hidden", JSON.stringify({ ...hidden(), [item.key]: item.date }));

  window.KeyDates = { KEYS, FIRST, LAST, load, save, due, hide, left, show, shift, iso };
})();
