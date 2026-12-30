/**
 * change-log.js — the Change log page: what each version of Ride Studio
 * brought, newest first, split into its Web update and its Worker update (the
 * middle number goes up when there is one).
 *
 * The newest version's notes come from version.json, the earlier ones from
 * changes.json (scripts/keep-notes.mjs adds to it at a release). Both are read
 * from the kit's latest release, so a copy that is behind also sees what is
 * waiting; without that, from this copy. A note that version.json carries over
 * from an earlier version, word for word, shows only where it was new.
 */
(function () {
  "use strict";
  const KIT_SITE = "https://raw.githubusercontent.com/ProfB-1111/ride-studio/release/site/";
  const $ = (id) => document.getElementById(id);
  const get = (u) => fetch(u, { cache: "no-cache", signal: AbortSignal.timeout(10000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const el = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const day = (d) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(Date.parse(`${d}T12:00:00Z`));
  const order = (a, b) => {
    const x = a.version.split(".").map(Number), y = b.version.split(".").map(Number);
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  };
  const middle = (v) => Number(v.version.split(".")[1]);
  const list = (name, notes) => {
    if (!notes?.length) return [];
    const ul = el("ul");
    ul.append(...notes.map((n) => el("li", n)));
    return name ? [el("h3", name), ul] : [ul];
  };

  async function load() {
    const [mine, own, kit, kitOld] = await Promise.all([get("version.json"), get("changes.json"), get(`${KIT_SITE}version.json`), get(`${KIT_SITE}changes.json`)]);
    const all = new Map();
    for (const v of [...(kitOld || []), ...(own || [])]) if (!all.has(v.version)) all.set(v.version, v);
    // Evan's own tracker has no date: its version.json isn't a list of news.
    for (const v of [kit, mine]) {
      if (!v?.date || all.has(v.version)) continue;
      const older = [...all.values()].filter((x) => order(v, x) < 0).sort(order);
      const before = new Set(older.flatMap((x) => [...x.notes, ...(x.workerNotes || [])]));
      const fresh = (list) => (list || []).filter((n) => !before.has(n));
      const worker = !older.length || middle(v) > middle(older[0]);
      all.set(v.version, { version: v.version, date: v.date, notes: fresh(v.notes), workerNotes: worker ? fresh(v.workerNotes) : [] });
    }
    if (!all.size) return ($("msg").textContent = "Couldn't load the change log. Check your signal, then reload this page.");
    $("msg").hidden = true;
    $("log").replaceChildren(...[...all.values()].sort(order).map((v) => {
      const s = el("section"), h = el("h2", v.version), time = el("time", day(v.date)), first = v.version === "1.0.0";
      time.dateTime = v.date;
      h.append(time);
      if (v.version === mine?.version) h.append(el("span", "Your version", "mine"));
      s.append(h, ...list(first ? "" : "Web update", v.notes), ...list("Worker update", v.workerNotes));
      return s;
    }));
  }
  load();
})();
