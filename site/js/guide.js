/**
 * guide.js — the setup guide's pages (site/guide/): the menu on the left
 * (a "Guide menu" button on a phone), Back / Next at the bottom of each page,
 * and the screenshot carousels on "Everything in Ride Studio".
 *
 * The page list lives here only: add a page to PAGES and every page's menu
 * shows it.
 */
(function () {
  "use strict";
  const PAGES = [
    ["Start", [["index.html", "Start here"]]],
    ["Setup", [
      ["copy.html", "Your own copy of Ride Studio", 1],
      ["device.html", "Your tracking device", 2],
      ["map.html", "Map and Google key", 3],
      ["worker.html", "Cloudflare: Worker and storage", 4],
      ["connect.html", "Let GitHub finish the setup", 5],
      ["check.html", "Check everything", 6],
      ["first-ride.html", "Your first ride", 7],
    ]],
    // For riders who are set up: one job at a time, with ? pop-ups (how-to.js).
    ["Already set up", [
      ["how-to.html", "How to"],
    ]],
    // Step 5 already does this; the page is for copies set up by hand or earlier.
    ["Recommended", [
      ["one-tap.html", "One-tap maps and updates"],
    ]],
    // For riders who are set up: one job at a time, with ? pop-ups (how-to.js).
    ["Already set up", [
      ["how-to.html", "How to"],
    ]],
    ["Optional", [
      ["optional.html", "Optional extras at a glance"],
      ["recorded-tracks.html", "Recorded tracks by themselves"],
      ["private-map.html", "A private map"],
      ["planner-google.html", "Google's map in the planner"],
      ["album.html", "A photo album for your ride"],
    ]],
    ["Information", [
      ["everything.html", "Everything in Ride Studio"],
      ["updating.html", "Updating Ride Studio"],
      ["by-hand.html", "Set up the Worker by hand"],
      ["help.html", "Help and feedback"],
    ]],
  ];
  const here = (location.pathname.split("/").pop() || "index.html").toLowerCase();
  const keep = location.search; // ?worker=… from Base Camp travels with the menu
  const flat = PAGES.flatMap(([group, list]) => list.map(([file, title, n]) => ({ group, file, title, n })));
  const me = flat.find((p) => p.file === here) || flat[0];

  // ---------- menu ----------
  const side = document.getElementById("g-side");
  if (side) {
    const link = (p) => `<a href="${p.file}${keep}"${p.file === me.file ? ' aria-current="page"' : ""}>${p.n ? `<span class="gn">${p.n}</span>` : ""}<span>${p.title}</span></a>`;
    side.innerHTML = `<details class="g-menu"${matchMedia("(min-width: 900px)").matches ? " open" : ""}>
      <summary><span>Guide menu</span><span class="g-where">${me.title}</span></summary>
      <nav aria-label="Setup guide">
        ${PAGES.map(([group, list]) => `<div class="g-group"><h2>${group === "Start" ? "Ride Studio guide" : group}</h2>${list.map((f) => link({ file: f[0], title: f[1], n: f[2] })).join("")}</div>`).join("")}
        <a class="g-home" href="../studio.html">‹ Back to Ride Studio</a>
      </nav></details>`;
    // Keep it open on a wide screen, folded on a phone.
    const mq = matchMedia("(min-width: 900px)");
    const fit = () => { side.querySelector("details").open = mq.matches; };
    mq.addEventListener?.("change", fit);
  }

  // ---------- Back / Next ----------
  const foot = document.getElementById("g-next");
  if (foot) {
    const order = flat.filter((p) => p.file !== "how-to.html"); // not one to read through
    const i = order.indexOf(me), prev = order[i - 1], next = order[i + 1];
    foot.innerHTML = (prev ? `<a class="prev" href="${prev.file}${keep}"><small>Back</small><span>${prev.n ? `${prev.n}. ` : ""}${prev.title}</span></a>` : "<span></span>")
      + (next ? `<a class="next" href="${next.file}${keep}"><small>Next${next.group !== me.group ? ` · ${next.group}` : ""}</small><span>${next.n ? `${next.n}. ` : ""}${next.title}</span></a>` : "");
  }

  // ---------- screenshots (Everything in Ride Studio) ----------
  const zoom = document.getElementById("zoom");
  const view = document.querySelector("[data-view-root]");
  if (view) {
    const store = { get() { try { return localStorage.getItem("tour.view"); } catch (e) { return null; } }, set(v) { try { localStorage.setItem("tour.view", v); } catch (e) { /* fine */ } } };
    const setView = (v) => {
      view.dataset.view = v;
      document.querySelectorAll(".view-pick button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === v)));
      document.querySelectorAll(".pager").forEach((pg) => pg.nextElementSibling.dispatchEvent(new Event("scroll")));
    };
    setView(store.get() || (matchMedia("(max-width: 700px), (pointer: coarse)").matches ? "phone" : "computer"));
    document.querySelectorAll(".view-pick button").forEach((b) => b.addEventListener("click", () => { store.set(b.dataset.view); setView(b.dataset.view); }));
    // A link to a section of the other kind switches to it.
    const jump = () => {
      const t = location.hash ? document.getElementById(location.hash.slice(1)) : null;
      const want = t?.dataset?.in;
      if (want && want !== "both" && view.dataset.view !== "all" && want !== view.dataset.view) setView(want);
      if (t) t.scrollIntoView();
    };
    window.addEventListener("hashchange", jump);
    jump();
  }
  document.addEventListener("click", (e) => {
    const z = e.target.closest("[data-zoom]");
    if (z && zoom) { zoom.querySelector("img").src = z.dataset.zoom; zoom.querySelector("img").alt = (z.getAttribute("aria-label") || "").replace("Enlarge: ", ""); zoom.showModal(); }
  });
  zoom?.addEventListener("click", () => zoom.close());
  document.querySelectorAll(".pager").forEach((pg) => {
    const box = pg.nextElementSibling, figs = [...box.children], count = pg.querySelector(".count");
    const [prev, next] = pg.querySelectorAll("button");
    const at = () => { let i = 0; figs.forEach((f, k) => { if (f.offsetLeft - box.offsetLeft <= box.scrollLeft + 8) i = k; }); return i; };
    const show = () => { const i = box.scrollLeft + box.clientWidth >= box.scrollWidth - 4 ? figs.length - 1 : at(); count.textContent = `${i + 1} of ${figs.length}`; prev.disabled = i === 0; next.disabled = i === figs.length - 1; };
    const go = (d) => { const i = Math.max(0, Math.min(figs.length - 1, at() + d)); box.scrollTo({ left: figs[i].offsetLeft - box.offsetLeft, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); };
    prev.addEventListener("click", () => go(-1));
    next.addEventListener("click", () => go(1));
    box.tabIndex = 0;
    box.addEventListener("keydown", (e) => { if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); } if (e.key === "ArrowRight") { e.preventDefault(); go(1); } });
    box.addEventListener("scroll", show, { passive: true });
    new ResizeObserver(show).observe(box);
    show();
  });
})();
