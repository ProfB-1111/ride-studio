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

  // Each page keeps its place: the list whenever you come back to it, a job
  // when you come back with the Back button. A job you tap opens at its top.
  history.scrollRestoration = "manual";
  const here = () => jobs.find((j) => j.id === location.hash.slice(1))?.id || "";
  let places = {}, open = here(), tapped = false;
  try { places = JSON.parse(sessionStorage.getItem("howto.places")) || {}; } catch (e) { /* private window */ }
  const keep = () => { places[open] = scrollY; try { sessionStorage.setItem("howto.places", JSON.stringify(places)); } catch (e) { /* private window */ } };
  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (a && a.hash !== location.hash) { keep(); tapped = true; }
  }, true);
  addEventListener("popstate", () => { if (!tapped) keep(); });
  addEventListener("pagehide", keep);

  function show(e) {
    if (pop.open) pop.close();
    const job = jobs.find((j) => j.id === location.hash.slice(1));
    const back = e ? !job || !tapped : performance.getEntriesByType("navigation")[0]?.type !== "navigate"; // e: moved within the page
    open = job?.id || "";
    tapped = false;
    list.hidden = !!job;
    jobs.forEach((j) => (j.hidden = j !== job));
    keyDate(job?.querySelector(".key-date"));
    document.title = job ? `${job.querySelector("h1").textContent.trim()} · Ride Studio` : title;
    scrollTo(0, back ? places[open] || 0 : 0);
  }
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

  // ---------- pictures of buttons (.look, css/looks.css) ----------
  addEventListener("load", () => document.querySelectorAll(".look[data-tab]").forEach((el) => {
    const d = window.RSIcons?.[el.dataset.tab];
    if (d) el.insertAdjacentHTML("afterbegin", `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`);
  }));
  // Someone who taps one learns that it's only a picture.
  document.addEventListener("click", (e) => {
    const el = e.target.closest("b.look"), t = $("toast");
    if (!el || !t) return;
    t.textContent = "This one only shows what to look for.";
    t.hidden = false;
    clearTimeout(t.timer);
    t.timer = setTimeout(() => (t.hidden = true), 2500);
  });

  // ---------- straight to this rider's own Worker and MapShare ----------
  const s = window.TRACKER_SETTINGS || {};
  const name = (/^https:\/\/([^./]+)\.[^/]*workers\.dev/i.exec(s.workerUrl || "") || [])[1];
  if (name) document.querySelectorAll("a[data-cf]").forEach((a) => (a.href = `https://dash.cloudflare.com/?to=/:account/workers/services/view/${encodeURIComponent(name)}/production`));
  if (s.mapshareId) document.querySelectorAll("a[data-mapshare]").forEach((a) => (a.href = `https://share.garmin.com/${encodeURIComponent(s.mapshareId)}`));

  // ---------- a key's end date, for the reminders (key-dates.js) ----------
  const K = window.KeyDates;
  const read = (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };
  const at = {
    api: (read("admin.api") || s.workerUrl || "").replace(/\/$/, ""), pw: read("admin.pw"),
    repo: /\.github\.io$/i.test(location.hostname) ? `${location.hostname.split(".")[0]}/${location.pathname.split("/").filter(Boolean)[0] || ""}` : "",
  };
  let info = null; // what KeyDates.load said, once per visit
  async function keyDate(el) {
    if (!el || !K) return;
    const key = el.dataset.key;
    if (!at.pw || !at.api) return line(el, `To ${key === "github" ? "see its end date" : "set a reminder"}, sign in to <a class="bc" href="../admin.html">Base Camp</a> on this device first.`);
    if (!info) {
      line(el, "Looking up the end date…");
      info = await K.load(at);
    }
    draw(el);
  }
  const line = (el, html) => (el.innerHTML = html ? `<p class="key-line">${html}</p>` : "");
  const reminders = (date) => {
    const n = K.left(date), next = [K.FIRST, K.LAST].filter((d) => n > d).map((d) => K.show(K.shift(date, -d), false));
    return next.length ? ` Reminder${next.length > 1 ? "s" : ""}: ${next.join(" and ")}.` : "";
  };
  function draw(el) {
    const key = el.dataset.key, date = info.dates[key];
    const when = date && `${K.left(date) < 0 ? "Ran out" : "Runs out"} ${K.show(date)}.${reminders(date)}`;
    if (key === "github") return line(el, info.stopped ? "GitHub no longer accepts this key." : date ? `${when} This date comes from GitHub, so it changes by itself when you renew.` : "Couldn't read this key's end date from GitHub.");
    if (info.old) return line(el, `Reminders need the latest <a href="#update">update</a>.`);
    if (info.failed) return line(el, info.status === 401 || info.status === 403 ? `To set a reminder, sign in to <a class="bc" href="../admin.html">Base Camp</a> again.` : "Couldn't look up the end date. Check your signal, then reload this page.");
    if (!date) return form(el);
    line(el, `${when} <button type="button" class="linklike" data-change>Change the date</button>`);
    el.querySelector("[data-change]").addEventListener("click", () => { form(el); el.querySelector("input").focus(); });
  }
  function form(el) {
    const key = el.dataset.key, date = info.dates[key] || "", today = K.iso(new Date());
    el.innerHTML = `<form class="key-form">
      <label for="kd-${key}"><b>When does this key run out?</b> (optional)</label>
      <p class="key-line">Ride Studio reminds you 30 days and 5 days before, on every device you're signed in on.</p>
      <div class="key-row"><input id="kd-${key}" type="date" min="${K.shift(today, 1)}" value="${date}" required /><button type="button" data-year>1 year from today</button></div>
      <div class="key-row"><button type="submit" class="primary">Save the date</button>${date ? `<button type="button" data-remove>Remove the reminder</button><button type="button" data-cancel>Cancel</button>` : ""}</div>
      <p class="key-line" role="status"></p></form>`;
    const f = el.firstElementChild, input = f.querySelector("input"), say = f.querySelector("[role=status]");
    const put = async (value) => {
      f.querySelectorAll("button").forEach((b) => (b.disabled = true));
      say.textContent = "Saving…";
      try {
        const saved = await K.save(at, key, value);
        info.dates[key] = saved[key];
        draw(el);
      } catch (e) {
        f.querySelectorAll("button").forEach((b) => (b.disabled = false));
        say.textContent = e.status === 401 ? "It wasn't saved. Sign in to Base Camp again, then come back." : "It wasn't saved. Check your signal and try again.";
      }
    };
    f.querySelector("[data-year]").addEventListener("click", () => { const d = new Date(); d.setFullYear(d.getFullYear() + 1); input.value = K.iso(d); });
    f.querySelector("[data-remove]")?.addEventListener("click", () => put(""));
    f.querySelector("[data-cancel]")?.addEventListener("click", () => draw(el));
    f.addEventListener("submit", (e) => { e.preventDefault(); put(input.value); });
  }

  addEventListener("hashchange", show);
  show();
})();
