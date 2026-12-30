/**
 * rides-page.js — the Rides page: every ride under way or coming up, then a
 * postcard for each finished one: up to three photos (the rider's picks, else
 * the most votes), the line ridden, the distance and the dates.
 *
 * What a postcard draws is kept on the ride (card, see worker.js). When it isn't
 * there yet this page works it out from the whole ride, and the rider's own
 * browser saves it, so followers don't have to.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const S = { api: "", rides: [], cards: new Map() };
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const mapHref = (r) => `./?ride=${encodeURIComponent(r.id)}`;
  const ls = (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };
  const adminPw = () => (ls("admin.api").replace(/\/$/, "") === S.api ? ls("admin.pw") : "");

  // ---------- dates ----------
  const fmt = (key, o) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o }).format(Date.parse(`${key}T12:00:00Z`));
  const MD = { month: "short", day: "numeric" }, MDY = { ...MD, year: "numeric" };
  function dates(a, b) {
    if (!a) return "";
    if (!b || a === b) return fmt(a, MDY);
    return `${fmt(a, a.slice(0, 4) === b.slice(0, 4) ? MD : MDY)} to ${fmt(b, MDY)}`;
  }
  const startKey = (r) => r.startDate || (r.startUtc || "").slice(0, 10);

  // ---------- the card's own numbers ----------
  function thin(days) {
    const parts = [];
    days.forEach((d) => d.paths.forEach((p) => {
      const last = parts[parts.length - 1], end = last && last[last.length - 1], c = p.coords.map((q) => [q[0], q[1]]);
      if (end && end[0] === c[0][0] && end[1] === c[0][1]) last.push(...c.slice(1));
      else parts.push(c);
    }));
    let tol = 20, out = parts;
    do { out = parts.map((c) => (c.length > 2 ? Geo.simplify(c, tol) : c)); tol *= 2; } while (out.reduce((n, c) => n + c.length, 0) > 200 && tol < 1e5);
    return out.filter((c) => c.length > 1).slice(0, 60);
  }
  async function cardOf(r) {
    if (r.card) return r.card;
    const { ride, days } = await RideList.load(S.api, r.id);
    Object.assign(r, { photosFolderId: ride.photosFolderId, highlight: ride.highlight });
    const rode = days.filter((d) => d.meters > 500);
    const card = { m: rode.reduce((a, d) => a + d.meters, 0), from: rode[0]?.key || null, to: rode[rode.length - 1]?.key || null, line: thin(days) };
    if (adminPw() && "card" in r) fetch(`${S.api}/admin/rides/${ride.id}`, { method: "PUT", headers: { Authorization: `Bearer ${adminPw()}`, "Content-Type": "application/json" }, body: JSON.stringify({ card }) }).catch(() => {});
    return card;
  }

  // The photos on it, up to three: { list, picked, votes (the first one's) }, { none } or null.
  async function photoOf(r) {
    if (!r.photosFolderId) return null;
    const votes = await fetch(`${S.api}/rides/${r.id}/votes`, { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).then((x) => x?.votes || null).catch(() => null);
    if (!r.highlight?.length && !Object.keys(votes || {}).length) return votes ? { none: true } : null;
    window.tracker.ride = r; // an iCloud album is read by ride
    const photos = dedupeFiles(isICloud(r.photosFolderId) ? await fetchICloudFiles() : await fetchDriveFiles(r.photosFolderId));
    const top = RideSocial.winners(photos.map(photoFields), r.highlight, votes || {});
    return top.list.length ? { ...top, votes: votes?.[RideSocial.photoKey(top.list[0])] || 0 } : { none: true };
  }

  // ---------- drawing ----------
  const esc = (n) => n.toFixed(1);
  function lineSvg(line, big) {
    const all = line.flat();
    if (all.length < 2) return "";
    const k = Math.cos((all[0][1] * Math.PI) / 180);
    const lon0 = all[0][0], X = (c) => ((((c[0] - lon0 + 540) % 360) - 180) * k), Y = (c) => -c[1]; // also across the date line
    const xs = all.map(X), ys = all.map(Y);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0 || 1e-6, h = Math.max(...ys) - y0 || 1e-6;
    const f = 88 / Math.max(w, h), px = (c) => [6 + (X(c) - x0) * f, 6 + (Y(c) - y0) * f];
    const d = line.map((part) => part.map((c, i) => `${i ? "L" : "M"}${px(c).map(esc).join(" ")}`).join("")).join("");
    const a = px(all[0]), b = px(all[all.length - 1]), loop = Math.hypot(a[0] - b[0], a[1] - b[1]) < 6;
    const dot = (p, col) => `<circle cx="${esc(p[0])}" cy="${esc(p[1])}" r="${big ? 2.6 : 4.2}" fill="${col}" stroke="#fff" stroke-width="${big ? 0.9 : 1.6}"/>`;
    // Small, it keeps to its corner; big, it sits in the middle.
    return `<svg class="line ${big ? "big" : "small"}" viewBox="0 0 ${esc(w * f + 12)} ${esc(h * f + 12)}" preserveAspectRatio="${big ? "xMidYMid" : "xMaxYMin"} meet" aria-hidden="true"><path d="${d}" stroke="${big ? "#ff6a2b" : "#fff"}" stroke-width="${big ? 1.7 : 2.6}"/>${loop ? "" : dot(a, "#35c46a")}${dot(b, "#ff6a2b")}</svg>`;
  }
  // Contour lines, the same for a ride every time.
  function hills(seed) {
    let s = [...seed].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 11);
    const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
    const top = (cx, cy, r) => {
      const wob = [2, 3, 5].map((n) => [n, 0.05 + rnd() * 0.1, rnd() * 6.3]);
      return Array.from({ length: 8 }, (_, i) => {
        const pts = Array.from({ length: 40 }, (_, j) => {
          const t = (j / 40) * 2 * Math.PI, q = r * (1 - i / 8.6) * (1 + wob.reduce((a, [n, k, p]) => a + k * Math.sin(n * t + p + i * 0.12), 0));
          return `${(cx + q * Math.cos(t)).toFixed(0)} ${(cy + q * 0.86 * Math.sin(t)).toFixed(0)}`;
        });
        return `<path d="M${pts.join("L")}Z"/>`;
      }).join("");
    };
    return `<svg class="hills" viewBox="0 0 400 500" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${top(300 + rnd() * 60, 90 + rnd() * 40, 150)}${top(50 + rnd() * 40, 270 + rnd() * 50, 165)}${top(330 + rnd() * 40, 400 + rnd() * 40, 110)}</svg>`;
  }

  function post(r) {
    const box = el("article", "post"), a = el("a");
    a.href = mapHref(r);
    const words = el("div", "words"), meta = el("div", "meta"), left = el("span", "", dates(startKey(r), (r.endUtc || "").slice(0, 10))), right = el("span");
    meta.append(left, right);
    words.append(el("span", "name", r.name), meta);
    a.innerHTML = hills(r.id);
    a.append(words);
    box.append(a);
    if (adminPw()) {
      const e = el("a", "edit", "Edit");
      e.href = `admin.html#ride=${encodeURIComponent(r.id)}`;
      e.setAttribute("aria-label", `Edit ${r.name} in Base Camp`);
      box.append(e);
    }
    (async () => {
      const card = await cardOf(r);
      S.cards.set(r.id, card);
      totals();
      const text = () => (left.textContent = [Units.fmtDist(card.m), dates(card.from || startKey(r), card.to)].filter(Boolean).join(" · "));
      text();
      document.addEventListener("tracker:units-changed", text);
      const got = await photoOf(r).catch((e) => { console.error(e); return null; });
      words.insertAdjacentHTML("beforebegin", lineSvg(card.line, !got?.list));
      if (!got?.list) {
        words.classList.add("plain");
        if (got?.none) { right.className = "none"; right.textContent = "No votes yet"; }
        return;
      }
      const pics = el("div", "pics");
      const count = () => (box.dataset.pics = pics.children.length);
      pics.append(...got.list.map((p, i) => {
        const img = el("img");
        img.alt = "";
        img.src = mediaUrl(p, i ? 600 : 1000);
        img.addEventListener("error", () => { img.remove(); count(); });
        return img;
      }));
      count();
      a.querySelector(".hills").after(pics);
      if (got.picked) right.textContent = `${S.rider || "The rider"}'s pick${got.list.length > 1 ? "s" : ""}`;
      else {
        right.innerHTML = RideSocial.HEART;
        right.append(RideSocial.plural(got.votes));
      }
    })().catch((e) => console.error(e));
    return box;
  }

  function now(r) {
    const live = RideList.status(r) === "live", a = el("a", live ? "live" : ""), box = el("div");
    a.href = mapHref(r);
    const day = startKey(r);
    box.append(el("span", "kick", live ? "Live now" : "Coming up"), el("span", "name", r.name), el("span", "when", day ? `${live ? "Started" : "Starts"} ${fmt(day, { weekday: "short", ...MD })}` : "No date yet"));
    a.append(box);
    a.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>');
    return a;
  }

  function totals() {
    const done = RideList.shown(S.rides, "archived"), n = done.length;
    const all = done.every((r) => S.cards.has(r.id));
    $("sum").textContent = !n ? (S.rides.some((r) => !r.hidden) ? "Finished rides will appear here." : "No rides yet.")
      : `${n} finished ride${n === 1 ? "" : "s"}${all ? ` · ${Units.fmtDist(done.reduce((m, r) => m + S.cards.get(r.id).m, 0))}` : ""}`;
  }
  document.addEventListener("tracker:units-changed", totals);

  async function start() {
    const cfg = await window.trackerReady;
    if (cfg.problem) throw new Error("Not connected to the Worker");
    S.api = cfg.workerUrl;
    S.rides = await RideList.json(`${S.api}/rides`);
    const picked = S.rides.find((r) => r.highlight);
    if (picked) S.rider = await fetch(`${S.api}/rides/${picked.id}/social`, { cache: "no-store" }).then((x) => x.json()).then((x) => x.rider).catch(() => "");
    $("now").append(...RideList.shown(S.rides, "live").map(now), ...RideList.shown(S.rides, "planned").map(now));
    $("cards").append(...RideList.shown(S.rides, "archived").map(post));
    totals();
  }
  start().catch((e) => { console.error(e); $("sum").textContent = "Couldn't load the rides just now. Check your connection and reload the page."; });
})();
