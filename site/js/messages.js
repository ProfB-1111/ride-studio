/**
 * messages.js — the Messages box on the live map: everyone's messages, the
 * rider's own (and thoughts on the day) in orange, and kudos for today.
 *
 * Phone: a card under the map with the newest five (or the picked day's), so a
 * swipe always moves the page; all of them open full screen. Computer: a bar
 * over the map's right side that folds out, with everything in it; it and the
 * weather card take turns.
 */
(function () {
  const LAST = 5; // on the phone's card
  const $ = (id) => document.getElementById(id);
  const box = $("messages"), list = $("msgs-list"), form = $("msgs-form"), kudos = $("msgs-kudos"), more = $("msgs-more"), all = $("msgs-all"), allList = $("msgs-all-list");
  const wide = matchMedia("(min-width: 900px)");
  const COLORS = ["#7cc7ff", "#9ff0b8", "#d3b8ff", "#ff9d7a", "#ffd166", "#8fe3dc", "#ffb3d1"];
  const BIKE = '<svg viewBox="0 0 46 34" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="23" r="7.5"/><circle cx="35" cy="23" r="7.5"/><path d="M11 23 18 11h12l5 12M18 11l5 12H11m12 0 7-12M15 7h6m9 4-1.5-5H33"/></g></svg>';
  const BELL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 17h14c-1.6-1.6-2-3.2-2-6.5a5 5 0 0 0-10 0c0 3.3-.4 4.9-2 6.5zM10 20.2h4M12 5.5V3.8"/></svg>';
  let open = false, sig = "", wantDay = null, picked = null, asked = location.hash === "#messages";

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const S = () => glanceState; // the ride's days as Ride at a glance has them (day-view.js)
  const live = () => window.tracker.ride?.status === "live";

  // ---------- which day ----------
  // The rider's time zone at that moment.
  function zoneAt(t) {
    const pings = window.tracker.trackData?.features || [];
    let tz = null, best = -Infinity;
    pings.forEach((f) => { const at = Date.parse(f.properties.timestamp); if (at <= t && at > best) { best = at; tz = f.properties.tz; } });
    return tz || S().tz;
  }
  // "Day 12", or nothing outside the ride.
  function dayName(key) {
    const ride = window.tracker.ride;
    if (ride.status === "planned") return "";
    const done = ride.status === "archived" ? glance.finishedDays() : null;
    const first = done ? done.k0 : S().startKey;
    const n = first ? glance.keyDiff(key, first) + 1 : 0;
    return n >= 1 && n <= (done ? done.span : glance.keyDiff(S().todayKey, first) + 1) ? `Day ${n}` : "";
  }

  // ---------- drawing ----------
  // The first letter, or a whole emoji (a flag is several characters).
  const firstOf = (s) => (window.Intl?.Segmenter ? [...new Intl.Segmenter().segment(s)][0].segment : [...s][0]);
  function one(m) {
    const row = el("div", `msg${m.rider ? " rider" : ""}`);
    const face = el("span", "msg-face");
    if (m.rider) face.innerHTML = BIKE;
    else {
      face.textContent = firstOf(m.name).toUpperCase();
      face.style.background = COLORS[[...m.name.toLowerCase()].reduce((a, c) => (a * 31 + c.codePointAt(0)) >>> 0, 7) % COLORS.length];
    }
    const body = el("div", "msg-body"), top = el("div", "msg-top");
    top.append(el("b", "", m.day ? `${m.name} · thoughts on the day` : m.name));
    const tz = zoneAt(m.t), sameDay = Geo.dateKey(m.t, tz) === m.key;
    const when = el("time", "", sameDay ? Geo.clock(m.t, tz) : "");
    when.title = Geo.clockBoth(m.t, tz);
    top.append(when);
    if (m.edited) top.insertBefore(el("small", "msg-edited", "edited"), when);
    const mine = RideSocial.mine(m);
    if (mine && editing?.id === m.id) body.append(top, editing.form);
    else body.append(top, el("p", "", m.text), ...(mine ? [own(m)] : []));
    row.append(face, body);
    return row;
  }

  // ---------- your own: Edit and Delete ----------
  let editing = null; // { id, form }: the same box stays while messages come in around it
  const redraw = () => { sig = ""; render(); };
  const small = (text, fn) => { const b = el("button", "", text); b.type = "button"; b.addEventListener("click", fn); return b; };
  function own(m) {
    const row = el("div", "msg-own"), says = el("span", "msg-own-says");
    says.setAttribute("role", "status");
    let sure = 0;
    const del = small("Delete", async () => {
      if (!sure) {
        del.textContent = "Tap again to delete";
        sure = setTimeout(() => { sure = 0; del.textContent = "Delete"; }, 4000);
        return;
      }
      clearTimeout(sure);
      del.disabled = true;
      try { await RideSocial.removeMessage(m); }
      catch (err) { sure = 0; del.disabled = false; del.textContent = "Delete"; says.textContent = err.message; }
    });
    row.append(small("Edit", () => edit(m)), del, says);
    return row;
  }
  function edit(m) {
    const form = el("form", "msg-edit"), text = el("textarea"), says = el("p", "msgs-says"), save = el("button", "msgs-send", "Save");
    const done = () => { editing = null; redraw(); };
    form.noValidate = true;
    text.value = m.text;
    text.maxLength = m.rider ? 1000 : 300; // as in the Worker
    text.setAttribute("aria-label", "Edit your message");
    text.enterKeyHint = "send";
    says.setAttribute("aria-live", "polite");
    form.append(text, save, small("Cancel", done), says);
    RideSocial.growing(text, true);
    form.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(); } });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (save.disabled) return;
      says.textContent = "";
      if (!text.value.trim()) { says.textContent = "Write something, or cancel and tap Delete."; return text.focus(); }
      if (text.value.trim() === m.text) return done();
      save.disabled = true;
      try { await RideSocial.changeMessage(m, text.value); done(); }
      catch (err) { says.textContent = err.message; }
      finally { save.disabled = false; }
    });
    editing = { id: m.id, form };
    redraw();
    RideSocial.fit(text);
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
  }

  function dayLine(key, n) {
    const d = (window.tracker.days || []).find((x) => x.key === key);
    const row = el("div", "msg-day");
    row.dataset.day = key;
    const dot = el("i");
    dot.style.background = d?.color || "#5d6d66";
    const name = dayName(key);
    row.append(dot);
    if (name) row.append(el("b", "", name));
    row.append(el("span", "", dayLabel(key)));
    if (n) {
      const k = el("em");
      k.innerHTML = BELL;
      k.append(String(n));
      k.title = `${n} kudos`;
      row.append(k);
    }
    return row;
  }

  function render() {
    const ride = window.tracker.ride;
    box.hidden = !(RideSocial.on && ride && S().todayKey);
    document.querySelector(".map-wrap").classList.toggle("has-msgs", !box.hidden);
    if (box.hidden) return;
    const d = RideSocial.data(), today = S().todayKey;

    $("msgs-n").textContent = d.messages.length || "";
    kudos.hidden = !live();
    const given = RideSocial.gaveKudos(today);
    kudos.setAttribute("aria-pressed", String(given));
    kudos.innerHTML = `${BELL}<span>Kudos today · ${(d.kudos[today] || 0).toLocaleString("en-US")}</span>`;
    kudos.title = given ? "You gave kudos today" : "Cheer for today's ride";

    // The folded bar: the newest message, and how many are new here.
    const seen = RideSocial.seen(), fresh = seen ? d.messages.filter((m) => m.t > seen).length : 0;
    const badge = $("msgs-new"), last = d.messages[0];
    badge.hidden = !(fresh || (!seen && d.messages.length));
    badge.textContent = fresh ? `${fresh} new` : d.messages.length;
    $("msgs-last").textContent = last ? `${last.name}: ${last.text}` : "Post the first message";

    who(d.rider);
    const now = JSON.stringify([wide.matches, picked, !!RideSocial.admin(), d.messages.map((m) => [m, RideSocial.mine(m)]), d.kudos, today, S().startKey, (window.tracker.days || []).map((x) => [x.key, x.color])]);
    if (now !== sig && !editing?.form.contains(document.activeElement)) { // not while you type in it
      sig = now;
      const days = new Map();
      d.messages.forEach((m) => {
        const key = m.day || Geo.dateKey(m.t, zoneAt(m.t));
        if (!days.has(key)) days.set(key, []);
        days.get(key).push({ ...m, key });
      });
      Object.keys(d.kudos).forEach((k) => { if (!days.has(k)) days.set(k, []); });
      byDay = days;
      fill(list, wide.matches ? days : few(days));
      if (all.open) fill(allList, days);
      if (wide.matches) list.tabIndex = 0; else list.removeAttribute("tabindex"); // only where it scrolls
      list.setAttribute("aria-label", wide.matches ? "All messages, newest first" : "Newest messages");
      more.hidden = wide.matches || !d.messages.length;
      $("msgs-all-n").textContent = d.messages.length || "";
    }
    if (looking()) markSeen();
    toDay();
    if (asked) { asked = false; setTimeout(openUp, 300); }
  }

  let byDay = new Map(); // day → its messages
  function fill(l, days) {
    const was = l.scrollHeight, top = l.scrollTop;
    l.replaceChildren(...rows(days, RideSocial.data().kudos));
    if (!l.children.length) l.append(el("p", "sc-note", "No messages yet. Be the first!"));
    if (top > 10) l.scrollTop = top + l.scrollHeight - was; // reading further down: stay there
  }
  const rows = (days, given) => [...days].sort((a, b) => b[0].localeCompare(a[0]))
    .flatMap(([key, msgs]) => [dayLine(key, given[key]), ...(msgs.length || key !== picked ? msgs.map(one) : [el("p", "sc-note", "No messages for this day.")])]);
  // The phone's card: the picked day's newest, else the newest of all.
  function few(days) {
    if (picked) return new Map([[picked, (days.get(picked) || []).slice(0, LAST)]]);
    const newest = [...days.values()].flat().sort((a, b) => b.t - a.t).slice(0, LAST), out = new Map();
    newest.forEach((m) => out.set(m.key, [...(out.get(m.key) || []), m]));
    return out;
  }

  const looking = () => !box.hidden && (open || !wide.matches);
  function markSeen() {
    const newest = RideSocial.data().messages[0]?.t || 1;
    if (newest > RideSocial.seen()) RideSocial.seen(newest);
  }

  // A day picked in the calendar or on the map: its line, or the nearest before it.
  function toDay() {
    if (!wantDay || !open || !wide.matches) return;
    scrollToDay(list, wantDay);
    wantDay = null;
  }
  function scrollToDay(l, day) {
    const lines = [...l.querySelectorAll(".msg-day")];
    const line = lines.find((x) => x.dataset.day <= day) || lines[lines.length - 1];
    if (line) l.scrollTop += line.getBoundingClientRect().top - l.getBoundingClientRect().top;
  }

  // ---------- all of them, full screen (phones) ----------
  // The phone's back button closes it too.
  const back = () => { if (all.open) all.close(); };
  const closeAll = () => { if (history.state?.msgsAll) history.back(); else back(); };
  more.addEventListener("click", () => {
    all.showModal();
    allList.scrollTop = 0;
    fill(allList, byDay);
    if (picked) scrollToDay(allList, picked);
    history.pushState({ msgsAll: true }, "");
    window.addEventListener("popstate", back);
  });
  $("msgs-all-close").addEventListener("click", closeAll);
  all.addEventListener("cancel", (e) => { e.preventDefault(); closeAll(); });
  all.addEventListener("close", () => { window.removeEventListener("popstate", back); allList.replaceChildren(); redraw(); });

  // ---------- who is writing ----------
  let renaming = false;
  function who(rider) {
    const signedIn = !!RideSocial.admin(), name = signedIn ? rider : RideSocial.name();
    const ask = !name || renaming;
    $("msgs-name").hidden = !ask;
    $("msgs-as").hidden = ask;
    $("msgs-as-name").textContent = name;
    // The rider gives their name in Base Camp.
    $("msgs-change").hidden = signedIn && rider !== "The rider";
    $("msgs-text").maxLength = signedIn ? 1000 : 300; // as in the Worker
  }
  $("msgs-change").addEventListener("click", () => {
    if (RideSocial.admin()) return location.assign("admin.html");
    renaming = true;
    $("msgs-name").value = RideSocial.name();
    who();
    $("msgs-name").focus();
  });

  // ---------- the box grows; near the limit it says how much is left ----------
  RideSocial.growing($("msgs-text"), true);
  // Past one line it takes the whole width, until it's empty again.
  $("msgs-text").addEventListener("input", () => {
    const t = $("msgs-text"), long = !!t.value && (form.classList.contains("long") || t.offsetHeight > 50);
    if (form.classList.toggle("long", long) || !t.value) RideSocial.fit(t);
  });
  function left() {
    const t = $("msgs-text"), n = t.maxLength - t.value.length;
    $("msgs-left").hidden = n > 50;
    $("msgs-left").textContent = n > 0 ? `${n} character${n === 1 ? "" : "s"} left` : `That's the limit: ${t.maxLength} characters`;
  }
  $("msgs-text").addEventListener("input", left);

  // ---------- emojis (computers) ----------
  const emojis = $("msgs-emojis"), emojiBtn = $("msgs-emoji");
  function showEmojis(on) {
    emojis.hidden = !on;
    emojiBtn.setAttribute("aria-expanded", String(on));
  }
  emojis.append(...["🚴", "🚵", "⛰️", "🏕️", "🌧️", "☀️", "💨", "🔥", "💪", "👏", "👍", "🎉", "❤️", "😂", "🤩", "😮", "🍕", "☕"].map((x) => {
    const b = el("button", "", x);
    b.type = "button";
    b.addEventListener("click", () => {
      const t = $("msgs-text"), from = t.selectionStart, to = t.selectionEnd;
      if (t.value.length - (to - from) + x.length <= t.maxLength) {
        t.setRangeText(x, from, to, "end");
        t.dispatchEvent(new Event("input"));
      }
      t.focus();
    });
    return b;
  }));
  emojiBtn.addEventListener("click", () => showEmojis(emojis.hidden));
  form.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || emojis.hidden) return;
    e.stopPropagation();
    showEmojis(false);
    $("msgs-text").focus();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("msgs-text"), nameBox = $("msgs-name"), says = $("msgs-says"), send = $("msgs-send");
    says.textContent = "";
    if (!nameBox.hidden) {
      const name = nameBox.value.trim();
      if (!name) { says.textContent = "Add your name first."; return nameBox.focus(); }
      RideSocial.name(name);
    }
    if (!text.value.trim()) { says.textContent = "Write a message first."; return text.focus(); }
    send.disabled = true;
    try {
      await RideSocial.sendMessage(text.value, form.elements.website.value);
      text.value = "";
      text.dispatchEvent(new Event("input"));
      showEmojis(false);
      renaming = false;
      picked = null; // yours is with the newest
      list.scrollTop = 0;
      render();
      list.scrollTop = 0;
    } catch (err) {
      if (/name|rider/i.test(err.message) && !RideSocial.admin()) { renaming = true; nameBox.value = RideSocial.name(); }
      render();
      says.textContent = err.message;
    } finally { send.disabled = false; }
  });

  kudos.addEventListener("click", () => RideSocial.giveKudos(S().todayKey));

  // ---------- where it sits ----------
  function place() {
    const spot = wide.matches ? document.querySelector(".map-wrap") : $("messages-here");
    if (box.parentElement !== spot) spot.append(box);
    fold(false);
  }
  function fold(out) {
    open = out;
    box.classList.toggle("open", out);
    $("msgs-bar").setAttribute("aria-expanded", String(out));
    if (out) $("weather-card").hidden = true;
    render();
    RideSocial.fit($("msgs-text"));
  }
  $("msgs-bar").addEventListener("click", () => fold(true));
  $("msgs-close").addEventListener("click", () => { fold(false); $("msgs-bar").focus(); });
  // From the "New" strip, or a link to #messages: unfolded, ready to write.
  function openUp() {
    if (box.hidden) return;
    if (wide.matches) fold(true);
    else box.scrollIntoView({ behavior: "smooth", block: "start" });
    ($("msgs-name").hidden ? $("msgs-text") : $("msgs-name")).focus({ preventScroll: true });
  }
  document.addEventListener("messages:open", openUp);
  wide.addEventListener("change", place);
  document.addEventListener("DOMContentLoaded", () => {
    // Once weather.js has opened or closed its card.
    $("weather-pill").addEventListener("click", () => setTimeout(() => { if (!$("weather-card").hidden && open && wide.matches) fold(false); }));
  });

  document.addEventListener("tracker:data-loaded", () => {
    place();
    if (window.tracker.ride.source === "api") RideSocial.init(apiBase(), window.tracker.ride.id);
  });
  document.addEventListener("social:changed", render);
  document.addEventListener("tracker:days-drawn", render);
  document.addEventListener("tracker:day-selected", (e) => { wantDay = picked = e.detail.dayKey; if (window.tracker.ride) render(); });
})();
