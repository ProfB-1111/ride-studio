// "?" help icons: hover (computer) or tap (phone) shows a few plain words on
// what a button or section does. One list per page below; the icons are added
// to whatever matches, also when a page redraws its cards later.
// (Workshop's two Send buttons have their own ? in routes.html.)
(function () {
  const page = (() => {
    const p = location.pathname;
    if (/\/plan\/(index\.html)?$/.test(p)) return "plan";
    const f = p.split("/").pop() || "index.html";
    return f.replace(/\.html$/, "");
  })();

  // [selector, text, { match: words the element starts with, where: "in" | "after", first: only the first match }]
  const TIPS = {
    studio: [
      ["#cards h2", "Today's riding so far and where today should end, based on the distance and climbing you set in <a href=\"admin.html?to=plan\">Edit rides</a>. Tap for the planner.", { match: /^Today at a glance/ }],
      ["#cards h2", "Your estimated day, based on the daily distance and climbing you set in <a href=\"admin.html?to=plan\">Edit rides</a>. Tap for the planner.", { match: /^(Tomorrow|Day \d+) at a glance/ }],
      ["#cards h2", "The whole route: done and left. Tap the picture for the live map.", { match: /^Ride at a glance/ }],
      [".daycount b", "Your estimated day and days left, based on the daily distance and climbing you set in <a href=\"admin.html?to=plan\">Edit rides</a>.", { first: true }],
      ["#needs > h2, #needs > b", "The things that need your attention, like an update or an expired key. Only you see this."],
      ["#wx-today .wx-row > div > small", "The weather from where you last checked in to where today's plan ends. Tap the circle to start from where you are now. Saved, so you still see it with no signal."],
      ["#btn-gps", "No signal? Shows where you are using your phone's GPS.", { where: "after" }],
      ["#cards h2", "Each day's distance, climbing and riding time.", { match: /^Day by day/ }],
    ],
    admin: [
      ["#follow b", "Anyone with this link or QR code can see your live map.", { match: /^Follow my ride/ }],
      ["#day-plan b", "How far and how much climbing you plan per day. Used to guess where each day ends.", { match: /^Distance per day/ }],
      ["#day-plan b", "Days off per week. Ignored when calculating days left in the ride.", { match: /^Rest days per week/ }],
      ["label", "Set this to match your Garmin's tracking interval. (You can change this later if you have a different tracking interval.)", { match: /^GPS update interval/ }],
      ["label", "Link to your photo folder. Share it as 'Anyone with the link'. <a href=\"guide/album.html\">How to set it up</a>", { match: /^(Google Drive photo folder|Photo folder)/ }],
      ["label", "A short message followers see on your map.", { match: /^Note on the map/ }],
      ["#view-ride h2", "Blue is the main route, brown an alternate. (Click 'Preview on map' to show a mini map.)", { match: /^Routes$/ }],
      ["#view-ride h2", "Recorded tracks swap straight lines for the real roads you rode. Add them here, or have them added by themselves (below). Tap a day to hide it.", { match: /^Days and recorded tracks$/ }],
      [".rwgps-head .tag", "Adds those same recorded tracks for you, from Ride with GPS or Garmin Connect.", { where: "after" }],
      ["#view-ride h2", "Goes live on the start date. Archive it when you're done.", { match: /^Ride status$/ }],
      [".acct-key[data-key=cloudflare] .acct-date", "This key lets GitHub update your Worker (one-tap updates).<p>You'll get a reminder 30 and 5 days before it runs out.</p><p><a href=\"guide/how-to.html#cloudflare-key\">Renew it or change the date</a></p>", { where: "after" }],
      [".acct-key[data-key=github] .acct-date", "This key makes two buttons work:<ul><li><b>Update</b> in Base Camp</li><li><b>Build maps now</b> in the planner</li></ul><p>You'll get a reminder 30 and 5 days before it runs out.</p><p><a href=\"guide/how-to.html#github-key\">How to renew it</a></p>", { where: "after" }],
      ["h3.tools-sub", "Where each part of Ride Studio lives. Only needed for changes or fixes.", { match: /^Your accounts$/ }],
    ],
    routes: [
      ["label.add", "Add route files. They stay on this device until you send them.", { where: "after" }],
      ["#btn-add-poi", "Add a stop like water, food or camp. Tap this, then the map.", { where: "after" }],
      ["#btn-ele", "Adds hills to a file that has none.", { where: "after" }],
      ["button", "Moves this part out into its own file.", { match: /^Own file$/, where: "after", first: true }],
      ["h3", "Adds another route to this one's start or end.", { match: /^Merge another file into this one/ }],
      ["h2", "Where two routes cover the same ground. You can also see them on the map, highlighted in red.", { match: /^Overlaps$/ }],
      ["h2", "Track: high detail. Route: course details for MapShare. POIs only: just the stops.", { match: /^Download$/ }],
      ["h2", "For syncing your devices (computer to phone, phone to computer). Export here, then Import on the other device.", { match: /^Your other devices$/ }],
    ],
    plan: [
      ["#net", "Tap to preview the planner with no signal."],
      ["summary", "Select all routes you want to be available offline.", { match: /^Offline map$/ }],
      ["#btn-build", "Download all selected routes to be available offline.", { where: "after" }],
    ],
    index: [
      ["#status-line", "Shows what the rider is doing, by itself: starting soon, waiting for the first ping, riding, no recent update, done for today, not riding, or ride finished.", { where: "after" }],
      ["#legend-camp", "Tracking turned off for the night."],
      ["#legend-teleport", "Car, bus, train or ferry. Not counted as ridden."],
      [".wx-title", "The weather at the rider's last position."],
    ],
    go: [
      ["label.prof", "Which roads to prefer: quiet, fast, or gravel.", { match: /^Ride style/ }],
      ["#add-role", "Alternate: a side trip, your ride's miles stay the same. Main: counts as part of the ride. Followers see both on your map.", { where: "after" }],
      ["#dl-rte", "Track: every turn. Route: shorter, for your Garmin's turn prompts.", { where: "after" }],
    ],
  };
  const list = TIPS[page];
  if (!list) return;

  const css = document.createElement("style");
  css.textContent = `
.qa-wrap { position: relative; display: inline-flex; align-items: center; vertical-align: middle; margin: 0 6px; font-weight: 400; text-transform: none; letter-spacing: normal; }
.qa-btn { display: inline-grid; place-items: center; flex: 0 0 auto; box-sizing: border-box; width: 22px; height: 22px; border-radius: 50%; font: 700 12px/1 var(--font, Arial, sans-serif); color: var(--muted, #9aa4a8); background: none; border: 1px solid var(--line, #3a4448); cursor: pointer; user-select: none; -webkit-user-select: none; }
.qa-wrap.open .qa-btn { color: var(--text, #e7e9e5); border-color: var(--text, #e7e9e5); }
.qa-pop { display: none; position: absolute; left: 0; top: calc(100% + 6px); z-index: 1000; width: max-content; max-width: min(300px, 85vw); padding: 8px 10px; border-radius: 8px; background: #2a3034; border: 1px solid var(--line, #3a4448); color: var(--text, #e7e9e5); font: 400 0.84rem/1.4 var(--font, Arial, sans-serif); text-align: left; white-space: normal; box-shadow: 0 4px 14px rgba(0,0,0,.4); cursor: default; }
.qa-pop::before { content: ""; position: absolute; left: 0; right: 0; top: -8px; height: 8px; }
.qa-pop a { color: var(--alt, #9cc3e6); }
.qa-pop p { margin: 8px 0 0; }
.qa-pop ul { margin: 4px 0 0; padding-left: 18px; }
.qa-wrap.open .qa-pop { display: block; }
@media (hover: hover) { .qa-btn:hover { color: var(--text, #e7e9e5); border-color: var(--text, #e7e9e5); } .qa-wrap:hover .qa-pop { display: block; } }`;
  document.head.appendChild(css);

  let n = 0;
  function make(text) {
    const id = `qa-pop-${++n}`;
    const w = document.createElement("span");
    w.className = "qa-wrap";
    // A span, not a button: some ? sit inside a button, link or summary.
    w.innerHTML = `<span class="qa-btn" role="button" tabindex="0" aria-label="What is this?" aria-describedby="${id}">?</span><span class="qa-pop" role="tooltip" id="${id}"></span>`;
    w.lastChild.innerHTML = text;
    w.addEventListener("mouseenter", () => place(w));
    return w;
  }
  // Keep the bubble on screen: open it leftwards when the ? is near the right edge.
  // Set once, never by way of 0: a box that sticks out for a moment widens a
  // phone's page, everything shifts, and the tap lands on a link behind the box.
  function place(w) {
    const page = document.documentElement.clientWidth, left = w.getBoundingClientRect().left;
    const over = left + Math.min(300, page * 0.85) + 8 - page;
    w.querySelector(".qa-pop").style.left = `${over > 0 ? -Math.min(over, left - 8) : 0}px`;
  }
  const own = (el) => [...el.childNodes].filter((c) => !(c.classList && c.classList.contains("qa-wrap"))).map((c) => c.textContent).join("").trim();

  function apply() {
    for (const [sel, text, opt = {}] of list) {
      let els = [...document.querySelectorAll(sel)].filter((el) => !opt.match || opt.match.test(own(el)));
      if (opt.first) els = els.slice(0, 1);
      for (const el of els) {
        if (el.dataset.qa) continue;
        el.dataset.qa = "1";
        if (opt.where === "after") el.after(make(text)); else el.appendChild(make(text));
      }
    }
  }

  const close = (which = ".qa-wrap.open, .qwrap.open") => document.querySelectorAll(which).forEach((x) => x.classList.remove("open")); // .qwrap: the Workshop's Send buttons

  // While a box is open, a tap outside it only closes it: nothing behind it (a
  // link, the tab bar, the map) hears that tap. Scrolling and pinching the page
  // are the browser's own and carry on. Another ? opens straight away. On
  // window, so it comes before every other listener.
  let eat = false, timer;
  const eats = (e) => {
    if (!e.isTrusted) return;
    if (e.type === "pointerdown" && e.isPrimary) {
      clearTimeout(timer);
      eat = !!document.querySelector(".qa-wrap.open, .qwrap.open") && !(e.target.closest && e.target.closest(".qa-btn, .qa-pop, .qtip, .qpop"));
    }
    if (!eat) return;
    e.stopImmediatePropagation();
    // mousedown: no focus (keyboard) and no drop-down either. A press on the page's own scroll bar is left alone.
    if (/^(mousedown|click|dblclick|contextmenu)$/.test(e.type) && e.target !== document.documentElement) e.preventDefault();
    if (e.type === "pointerup") close(); // a scroll ends in pointercancel: the box stays
    if (e.type === "pointerup" || e.type === "touchend") { clearTimeout(timer); timer = setTimeout(() => (eat = false), 500); } // the click comes just after
  };
  for (const t of ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "touchend", "touchcancel"]) addEventListener(t, eats, { capture: true, passive: true });
  for (const t of ["mousedown", "mouseup", "click", "dblclick", "contextmenu"]) addEventListener(t, eats, true);

  // Capture phase: the ? may sit inside a card link, a summary or a label; tapping it only opens the bubble.
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest(".qa-btn");
    const pop = e.target.closest && e.target.closest(".qa-pop");
    if (b) {
      e.preventDefault();
      e.stopPropagation();
      const w = b.closest(".qa-wrap"), was = w.classList.contains("open");
      close();
      if (!was) { place(w); w.classList.add("open"); }
      return;
    }
    if (pop) {
      e.stopPropagation();
      const a = e.target.closest("a");
      e.preventDefault();
      if (a) location.href = a.href;
      return;
    }
    close(e.target.closest && e.target.closest(".qwrap") ? ".qa-wrap.open" : undefined); // those ? open and close by themselves
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return close();
    if ((e.key === "Enter" || e.key === " ") && e.target.classList && e.target.classList.contains("qa-btn")) { e.preventDefault(); e.target.click(); }
  });

  let queued = false;
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; apply(); }); } };
  const start = () => { apply(); new MutationObserver(later).observe(document.body, { childList: true, subtree: true }); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
