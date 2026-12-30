/**
 * how-to.js — the guide's How to page (site/guide/how-to.html): a list of
 * jobs, one job at a time (how-to.html#password), and the "?" pop-ups.
 *
 * To add a job: an <article class="how" id="…"> and a line in the list. The
 * long explanations live once in #how-pops and any step can open them.
 */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const list = $("how-list"), jobs = [...document.querySelectorAll(".how")];
  const pop = $("how-pop"), body = $("how-pop-body"), store = $("how-pops");
  const title = document.title;

  function show() {
    if (pop.open) pop.close();
    const job = jobs.find((j) => j.id === location.hash.slice(1));
    list.hidden = !!job;
    jobs.forEach((j) => (j.hidden = j !== job));
    document.title = job ? `${job.querySelector("h1").textContent.trim()} · Ride Studio` : title;
    scrollTo(0, 0);
  }
  addEventListener("hashchange", show);
  show();

  // ---------- the ? pop-ups ----------
  // The explanation itself is moved in and out, so setup.js's links into the
  // rider's own copy on GitHub work there too.
  const putBack = () => { while (body.firstChild) store.append(body.firstChild); };
  document.addEventListener("click", (e) => {
    const q = e.target.closest("[data-pop]");
    if (q) {
      putBack();
      const what = $(q.dataset.pop);
      $("how-pop-title").textContent = what.dataset.title;
      body.append(what);
      pop.showModal();
      pop.scrollTop = 0;
      return;
    }
    // The page's "Copied" note sits behind an open pop-up, so the button says it.
    const c = e.target.closest("#how-pop .copy");
    if (c) { c.textContent = "✓ Copied"; setTimeout(() => (c.textContent = "Copy"), 2000); }
  });
  pop.addEventListener("click", (e) => { if (e.target === pop) pop.close(); }); // outside it
  pop.addEventListener("close", putBack);
  $("how-pop-x").addEventListener("click", () => pop.close());

  // ---------- straight to this rider's own Worker and MapShare ----------
  const s = window.TRACKER_SETTINGS || {};
  const name = (/^https:\/\/([^./]+)\.[^/]*workers\.dev/i.exec(s.workerUrl || "") || [])[1];
  if (name) document.querySelectorAll("a[data-cf]").forEach((a) => (a.href = `https://dash.cloudflare.com/?to=/:account/workers/services/view/${encodeURIComponent(name)}/production`));
  if (s.mapshareId) document.querySelectorAll("a[data-mapshare]").forEach((a) => (a.href = `https://share.garmin.com/${encodeURIComponent(s.mapshareId)}`));
})();
