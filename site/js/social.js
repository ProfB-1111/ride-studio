/**
 * social.js — messages, kudos and photo votes: talking to the Worker, and what
 * this browser remembers. The pages draw it (messages.js, favorites.js,
 * album-page.js).
 *
 *   RideSocial.init(api, rideId)   loads, then keeps up while the page is looked at
 *   RideSocial.on                  the Worker has this (an older one doesn't: show nothing)
 *   RideSocial.data()              { rider, votes, kudos, messages }, with this browser's own
 *                                  taps in it at once (the Worker's count can run behind a little)
 *   RideSocial.mine(m)             a message this browser may change (changeMessage, removeMessage)
 *   RideSocial.heart(photo, words) a vote button that keeps itself up to date
 *
 * "social:changed" is sent on document: detail.tap is true for a tap here,
 * false for news from the Worker.
 */
window.RideSocial = (function () {
  const POLL_MS = 60 * 1000, LATE_MS = 150 * 1000; // the Worker's count has caught up by then
  const SEND_AFTER_MS = 1500; // several quick taps go together
  let api = "", ride = "", data = null, on = false, timer = 0, sendTimer = 0, sending = false;

  const mem = {}; // for a browser that won't store anything
  const get = (k, none) => { try { const v = localStorage.getItem(k); return v == null ? mem[k] ?? none : JSON.parse(v); } catch (e) { return mem[k] ?? none; } };
  const set = (k, v) => { mem[k] = v; try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private window */ } };
  const at = (what) => `rs.${what}.${ride}`;

  function device() {
    let d = get("rs.device");
    if (!/^[a-z0-9]{16}$/.test(d || "")) {
      d = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
      set("rs.device", d);
    }
    return d;
  }

  const changed = (tap) => {
    document.querySelectorAll("[data-heart]").forEach(paint);
    document.dispatchEvent(new CustomEvent("social:changed", { detail: { tap: !!tap } }));
  };

  // A short line at the bottom of the screen, for when something wasn't saved.
  function say(text) {
    let el = document.getElementById("rs-say");
    if (!el) {
      el = document.createElement("div");
      el.id = "rs-say";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.hidden = false;
    clearTimeout(say.t);
    say.t = setTimeout(() => (el.hidden = true), 5000);
  }

  // ---------- the Worker ----------

  async function load() {
    if (!api || !ride) return;
    const mine = ride;
    try {
      const res = await fetch(`${api}/rides/${encodeURIComponent(ride)}/social`, { cache: "no-store" });
      if (mine !== ride) return;
      if (res.status === 404) { on = false; clearInterval(timer); return changed(); } // an older Worker
      if (!res.ok) return;
      data = await res.json();
      on = true;
      changed();
      if (get(at("unsent"))) sendVotes();
    } catch (e) { /* no signal: next time */ }
  }

  // Sent as plain text, so the browser doesn't ask the Worker for permission first.
  async function post(what, body, last) {
    let res;
    try {
      res = await fetch(`${api}/rides/${encodeURIComponent(ride)}/${what}`, { method: "POST", body: JSON.stringify({ device: device(), ...body }), keepalive: !!last });
    } catch (e) {
      throw Object.assign(new Error("No connection. Try again in a moment."), { offline: true });
    }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || "That didn't work. Try again in a moment.");
    return out;
  }

  // ---------- counts ----------
  // After a tap, the number it made here stands until the Worker has it too.
  const overs = () => { const o = get(at("taps"), {}), now = Date.now(); Object.keys(o).forEach((k) => { if (now - o[k].t > LATE_MS) delete o[k]; }); return o; };
  function counted(key, n, o) {
    const mine = o[key];
    return !mine ? n : mine.d > 0 ? Math.max(n, mine.n) : Math.max(0, Math.min(n, mine.n));
  }
  function tapped(key, now, d) {
    const o = overs();
    o[key] = { t: Date.now(), d, n: Math.max(0, now + d) };
    set(at("taps"), o);
  }

  function shownData() {
    const d = data || { rider: "", votes: {}, kudos: {}, messages: [] }, o = overs();
    const out = { rider: d.rider, votes: { ...d.votes }, kudos: { ...d.kudos }, messages: d.messages.slice() };
    Object.keys(o).forEach((k) => {
      const [kind, id] = [k.slice(0, 1), k.slice(2)], list = kind === "v" ? out.votes : out.kudos;
      const n = counted(k, list[id] || 0, o);
      if (n) list[id] = n; else delete list[id];
    });
    const have = new Set(out.messages.map((m) => m.id));
    get(at("sent"), []).forEach((m) => { if (Date.now() - m.t < LATE_MS && !have.has(m.id)) out.messages.unshift(m); });
    const ch = changes();
    out.messages = out.messages.filter((m) => ch[m.id]?.text !== null).map((m) => (ch[m.id] ? { ...m, text: ch[m.id].text, edited: true } : m));
    out.messages.sort((a, b) => b.t - a.t);
    return out;
  }

  // ---------- votes ----------
  // A photo is known by the last 12 signs of its id: plenty to tell them apart.
  const photoKey = (p) => String(p.id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(-12);
  const myVotes = () => get(at("votes"), []);
  const voted = (p) => myVotes().includes(photoKey(p));
  const votesFor = (p) => { const k = photoKey(p); return counted(`v:${k}`, data?.votes?.[k] || 0, overs()); };

  function toggle(p) {
    const k = photoKey(p), had = voted(p), n = votesFor(p);
    if (!get(at("unsent"))) set(at("safe"), myVotes()); // what the Worker has, to go back to
    set(at("votes"), had ? myVotes().filter((x) => x !== k) : [...myVotes(), k]);
    set(at("unsent"), 1);
    tapped(`v:${k}`, n, had ? -1 : 1);
    changed(true);
    clearTimeout(sendTimer);
    sendTimer = setTimeout(sendVotes, SEND_AFTER_MS);
  }

  async function sendVotes(last) {
    clearTimeout(sendTimer);
    if (!get(at("unsent")) || (sending && !last)) return;
    sending = true;
    const photos = myVotes();
    try {
      await post("votes", { photos }, last);
      if (JSON.stringify(photos) === JSON.stringify(myVotes())) set(at("unsent"), 0);
      else { set(at("safe"), photos); sendTimer = setTimeout(sendVotes, SEND_AFTER_MS); }
    } catch (e) {
      if (!e.offline) { // refused: back to how it was
        set(at("votes"), get(at("safe"), []));
        set(at("unsent"), 0);
        set(at("taps"), Object.fromEntries(Object.entries(overs()).filter(([k]) => !k.startsWith("v:"))));
        say(e.message);
        changed();
      }
    } finally { sending = false; }
  }

  // Most votes first; a tie always falls the same way.
  function ranked(photos, votes = shownData().votes) {
    return photos.map((p) => ({ p, n: votes[photoKey(p)] || 0 })).filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n || String(a.p.id).localeCompare(String(b.p.id))).map((x) => x.p);
  }

  // The ride's highlight photos, up to three: the rider's own picks, else the most votes.
  const TOP = 3;
  function winners(photos, picks, votes = shownData().votes) {
    const own = (picks || []).map((id) => photos.find((p) => p.id === id)).filter(Boolean);
    return own.length ? { list: own, picked: true } : { list: ranked(photos, votes).slice(0, TOP), picked: false };
  }

  // A message box as tall as its text (CSS sets the most, then it scrolls).
  // Enter sends, as it did on one line; Shift+Enter starts a new one.
  function fit(box) {
    if (!box.offsetParent) return; // folded away: when it's shown
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
  }
  function growing(box, sends) {
    box.rows = 1;
    box.classList.add("growing");
    box.addEventListener("input", () => fit(box));
    window.addEventListener("resize", () => fit(box));
    if (sends) box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      box.form.requestSubmit();
    });
  }

  // What the votes are for; nothing when the rider has picked the photos.
  const reel = (ride) => (ride.highlight?.length ? "" : "Vote for your favorites! The top three become this ride's highlight reel.");

  const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3C5.4 15.7 2.8 12.3 2.8 8.7a4.9 4.9 0 0 1 9.2-2.3 4.9 4.9 0 0 1 9.2 2.3c0 3.6-2.6 7-9.2 11.6z"/></svg>';
  const plural = (n) => `${n.toLocaleString("en-US")} vote${n === 1 ? "" : "s"}`;
  function paint(b) {
    const p = { id: b.dataset.heart }, n = votesFor(p), mine = voted(p);
    b.hidden = !on;
    b.setAttribute("aria-pressed", String(mine));
    b.setAttribute("aria-label", `${mine ? "Take back your vote" : "Vote for this photo"}, ${plural(n)}`);
    b.querySelector("span").textContent = b.dataset.words ? plural(n) : n.toLocaleString("en-US");
  }
  function heart(photo, words) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "heart";
    b.dataset.heart = photo.id;
    if (words) b.dataset.words = "1";
    b.innerHTML = `${HEART}<span></span>`;
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); toggle({ id: b.dataset.heart }); });
    paint(b);
    return b;
  }

  // ---------- kudos ----------
  const gaveKudos = (day) => get(at("kudos"), []).includes(day);
  async function giveKudos(day) {
    if (gaveKudos(day)) return;
    const before = get(at("kudos"), []);
    set(at("kudos"), [...before, day]);
    tapped(`k:${day}`, shownData().kudos[day] || 0, 1);
    changed(true);
    try { await post("kudos", { day }); }
    catch (e) {
      set(at("kudos"), before);
      const o = overs();
      delete o[`k:${day}`];
      set(at("taps"), o);
      say(e.message);
      changed(true);
    }
  }

  // ---------- messages ----------
  // Signed in to Base Camp of this same Ride Studio: posts as the rider.
  function admin() {
    try {
      const pw = localStorage.getItem("admin.pw"), to = (localStorage.getItem("admin.api") || "").replace(/\/$/, "");
      return pw && to === api ? pw : "";
    } catch (e) { return ""; }
  }
  async function sendMessage(text, website) {
    let out;
    if (admin()) {
      const res = await fetch(`${api}/admin/rides/${encodeURIComponent(ride)}/messages`, { method: "POST", headers: { Authorization: `Bearer ${admin()}`, "Content-Type": "application/json" }, body: JSON.stringify({ text }) })
        .catch(() => { throw new Error("No connection. Try again in a moment."); });
      out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || "That didn't work. Try again in a moment.");
    } else out = await post("messages", { name: name(), text, website });
    if (out.yours) set(at("mine"), [...get(at("mine"), []), out.message.id].slice(-500));
    if (out.message) set(at("sent"), [...get(at("sent"), []).filter((m) => Date.now() - m.t < LATE_MS), out.message]);
    changed(true);
  }
  // Your own messages: the ones this browser wrote (the Worker checks it too), or
  // the rider's own. Thoughts on the day are changed on Ride Studio's home.
  const mine = (m) => !!data?.edit && (m.rider ? !m.day && !!admin() : get(at("mine"), []).includes(m.id));
  // As with the counts: a change made here stands until the Worker has it everywhere.
  const changes = () => { const c = get(at("changes"), {}); Object.keys(c).forEach((k) => { if (Date.now() - c[k].t > LATE_MS) delete c[k]; }); return c; };
  async function change(m, text) {
    if (m.rider) {
      const res = await fetch(`${api}/admin/rides/${encodeURIComponent(ride)}/messages/${m.id}`, { method: text === null ? "DELETE" : "PUT", headers: { Authorization: `Bearer ${admin()}`, "Content-Type": "application/json" }, ...(text === null ? {} : { body: JSON.stringify({ text }) }) })
        .catch(() => { throw new Error("No connection. Try again in a moment."); });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "That didn't work. Try again in a moment.");
    } else await post(`messages/${m.id}`, text === null ? { remove: true } : { text });
    set(at("changes"), { ...changes(), [m.id]: { t: Date.now(), text } });
    changed(true);
  }
  const changeMessage = (m, text) => change(m, text.trim());
  const removeMessage = (m) => change(m, null);
  const name = (v) => { if (v !== undefined) set("rs.name", v); return get("rs.name", ""); };
  const seen = (t) => { if (t !== undefined) set(at("seen"), t); return get(at("seen"), 0); };

  // ---------- start ----------
  function init(toApi, rideId) {
    api = String(toApi || "").replace(/\/$/, "");
    ride = rideId;
    data = null;
    on = false;
    clearInterval(timer);
    timer = setInterval(() => { if (!document.hidden) load(); }, POLL_MS);
    return load();
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) sendVotes(true); else load(); });
  window.addEventListener("pagehide", () => sendVotes(true));

  return { init, load, data: shownData, get on() { return on; }, photoKey, voted, votesFor, toggle, ranked, winners, reel, TOP, fit, growing, heart, plural, gaveKudos, giveKudos, sendMessage, mine, changeMessage, removeMessage, name, seen, admin, HEART };
})();
