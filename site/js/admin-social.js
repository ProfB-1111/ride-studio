/**
 * admin-social.js — Base Camp's side of messages, a finished ride's thoughts
 * on the day (thoughts.js), "Show in Rides" and the highlight photos. admin.js calls it:
 *
 *   AdminSocial.home(ctx, rides)   the front page: the ride being ridden (or last ridden)
 *   AdminSocial.editor(ctx, ride)  the ride editor
 *
 * ctx = { api(method, path, body), toast, busy, armThen, saved(ride) }.
 * A Worker without these parts answers 404 to /social: nothing shows then.
 */
window.AdminSocial = (function () {
  const $ = (id) => document.getElementById(id);
  const { el, button, path, keyOf, nice } = Thoughts;
  const social = (ctx, ride) => ctx.api("GET", `/rides/${encodeURIComponent(ride.id)}/social`).catch(() => null);
  function ago(t) {
    const min = Math.round((Date.now() - t) / 60000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
    return new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  // ---------- messages ----------
  function feed(ctx, ride, data) {
    const card = el("section", "so-card"), head = el("div", "so-head"), count = el("span", "so-soft"), list = el("div");
    head.append(el("h3", "", "Messages"), count);
    const form = el("form", "so-reply"), input = el("textarea"), send = el("button", "small", "Send");
    input.maxLength = 1000;
    input.placeholder = "Write to everyone";
    input.setAttribute("aria-label", "Your message");
    form.append(input, send);
    RideSocial.growing(input, true);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return input.focus();
      ctx.busy(send, async () => {
        const out = await ctx.api("POST", `${path(ride)}/messages`, { text });
        data.messages.unshift(out.message);
        input.value = "";
        RideSocial.fit(input);
        draw();
      });
    });
    const all = button("so-all", "See or delete all messages", () => everything(ctx, ride, data, dels, changed));
    const dels = deletions(ctx, ride, data, (error) => { changed(); if (error) ctx.toast(error, true); });
    function draw() {
      const there = newestFirst(data).filter((m) => !dels.has(m)), n = there.length;
      const kudos = data.kudos[keyOf(Date.now())] || 0, sum = Object.values(data.kudos).reduce((a, b) => a + b, 0);
      count.textContent = `${n} message${n === 1 ? "" : "s"} · ${RideList.status(ride) === "live" ? `${kudos} kudos today` : `${sum} kudos`}`;
      list.replaceChildren(...there.slice(0, LAST).map(message));
      if (!n) list.append(el("p", "hint", "No messages yet."));
      all.hidden = !data.messages.length;
    }
    function changed() {
      draw();
      card.parentElement?.querySelectorAll(".so-card").forEach((c) => c.dispatchEvent(new Event("so:refresh")));
    }
    card.redraw = draw;
    draw();
    card.append(head, form, riderLine(ctx, data, draw), list, all);
    return card;
  }

  // The name on the rider's own messages, thoughts and picks: asked for once, then "change".
  function riderLine(ctx, data, draw) {
    const box = el("form", "so-name");
    box.hidden = true;
    let name = "";
    const show = (asking) => {
      if (!asking) {
        box.replaceChildren(el("span", "so-soft", "You post as "), el("b", "", name), button("small", "Change", () => show(true)));
        return;
      }
      const label = el("label", "", "Your name, as followers see it"), input = el("input"), save = el("button", "small", "Save");
      input.type = "text"; // Base Camp styles text boxes by their type
      input.maxLength = 30;
      input.value = name;
      input.placeholder = "First name";
      input.autocomplete = "given-name";
      label.append(input);
      box.replaceChildren(label, save);
    };
    box.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = box.querySelector("input");
      if (!input?.value.trim()) return input?.focus();
      ctx.busy(box.querySelector("button"), async () => {
        name = (await ctx.api("PUT", "/admin/rider", { name: input.value })).name;
        data.rider = name;
        data.messages.forEach((m) => { if (m.rider) m.name = name; });
        show(false);
        draw();
        ctx.toast("Saved");
      });
    });
    ctx.api("GET", "/admin/rider").then((r) => { name = r.name; show(!name); box.hidden = false; }).catch(() => {});
    return box;
  }

  const LAST = 5; // on Base Camp itself; the rest are in the window with all of them
  const newestFirst = (data) => data.messages.slice().sort((a, b) => b.t - a.t);
  function message(m) {
    const row = el("div", `so-msg${m.rider ? " rider" : ""}`), body = el("div"), top = el("div");
    top.append(el("b", "", m.day ? `${m.name} · thoughts, ${nice(m.day)}` : m.name), el("time", "", ago(m.t)));
    body.append(top, el("p", "", m.text));
    row.append(body);
    return row;
  }

  // ---------- deleting, with Undo ----------
  // The Worker can't bring a message back, so a delete waits here first: for
  // UNDO_MS, or until the window is closed or the page is left. It is noted on
  // this device meanwhile: one that was cut off is finished on the next visit.
  const UNDO_MS = 30000;
  function deletions(ctx, ride, data, done) {
    const waiting = new Map(), KEY = `rs.deleting.${ride.id}`; // message → timer
    let queue = Promise.resolve(); // one at a time: the Worker keeps them in one list
    const note = () => { try { if (waiting.size) localStorage.setItem(KEY, JSON.stringify([...waiting.keys()].map((m) => m.id))); else localStorage.removeItem(KEY); } catch (e) { /* private window */ } };
    function send(m) {
      clearTimeout(waiting.get(m));
      queue = queue.then(async () => {
        if (!waiting.has(m)) return;
        let error = "";
        try {
          if (m.day) await ctx.api("PUT", `${path(ride)}/thoughts`, { day: m.day, text: "" });
          else await ctx.api("DELETE", `${path(ride)}/messages/${encodeURIComponent(m.id)}`);
          data.messages = data.messages.filter((x) => x !== m);
        } catch (e) { error = `Not deleted: ${e.message}`; }
        waiting.delete(m);
        note();
        done(error);
      });
    }
    const flush = () => [...waiting.keys()].forEach(send);
    document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
    window.addEventListener("pagehide", flush);
    const out = {
      has: (m) => waiting.has(m),
      add(m) { waiting.set(m, setTimeout(send, UNDO_MS, m)); note(); },
      undo(m) { clearTimeout(waiting.get(m)); waiting.delete(m); note(); },
      flush,
    };
    let left = [];
    try { left = JSON.parse(localStorage.getItem(KEY) || "[]"); } catch (e) { /* nothing noted */ }
    data.messages.filter((m) => left.includes(m.id)).forEach((m) => { waiting.set(m, 0); send(m); });
    return out;
  }

  // ---------- the window with every message ----------
  function everything(ctx, ride, data, dels, changed) {
    const box = el("dialog", "so-window"), head = el("header"), title = el("h2"), list = el("div", "so-list"), says = el("p", "so-soft");
    const x = button("so-x", "", close);
    x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    x.setAttribute("aria-label", "Close and go back to Base Camp");
    head.append(title, x);
    const name = () => {
      const n = data.messages.filter((m) => !dels.has(m)).length;
      title.textContent = n ? `All messages · ${n}` : "No messages";
    };
    function draw(row, m) {
      const gone = dels.has(m), b = button(gone ? "small" : "small danger", gone ? "Undo" : "Delete", () => {
        if (!data.messages.includes(m)) return;
        if (dels.has(m)) dels.undo(m); else dels.add(m);
        draw(row, m).focus();
        name();
        changed();
      });
      b.setAttribute("aria-label", `${gone ? "Bring back" : "Delete"} the message from ${m.name}`);
      const fresh = message(m);
      if (gone) fresh.firstChild.replaceChildren(el("p", "so-soft", `Message from ${m.name} deleted`));
      row.className = `${fresh.className}${gone ? " gone" : ""}`;
      row.replaceChildren(...fresh.childNodes, b);
      return b;
    }
    const rows = new Map(newestFirst(data).map((m) => { const row = el("div"); draw(row, m); return [m, row]; }));
    // Once it's really deleted the row goes; one that couldn't be comes back.
    const check = setInterval(() => rows.forEach((row, m) => {
      if (!data.messages.includes(m)) { row.remove(); rows.delete(m); } else if (row.classList.contains("gone") && !dels.has(m)) { draw(row, m); name(); says.textContent = "One message couldn't be deleted. Check your signal and try again."; }
    }), 500);
    list.append(...rows.values());
    says.setAttribute("role", "status");
    says.textContent = "After a delete you have 30 seconds to undo it. Closing this page makes it final.";
    box.append(head, says, list);
    document.body.append(box);
    box.showModal();
    name();
    // The phone's back button closes it too.
    history.pushState({ soAll: true }, "");
    const back = () => { if (box.open) box.close(); };
    window.addEventListener("popstate", back);
    function close() { if (history.state?.soAll) history.back(); else box.close(); }
    box.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    box.addEventListener("close", () => {
      window.removeEventListener("popstate", back);
      clearInterval(check);
      dels.flush();
      box.remove();
    });
  }

  // The rider writes the thoughts on the day on Ride Studio's home (studio-home.js).
  // Only a finished ride has them here too, since that page shows one ride.
  async function both(ctx, ride, box, still, withThoughts) {
    const data = await social(ctx, ride);
    if (!still()) return null;
    box.replaceChildren();
    if (!data?.messages) return null;
    const top = withThoughts && Thoughts.card(ctx, ride, data), msgs = feed(ctx, ride, data);
    if (top) {
      top.addEventListener("so:changed", msgs.redraw);
      box.append(top);
    }
    box.append(msgs);
    return data;
  }

  // ---------- Base Camp's front page ----------
  let homeRun = 0;
  async function home(ctx, rides) {
    const box = $("social-home"), run = ++homeRun, ride = RideList.pick(rides, null);
    box.replaceChildren();
    if (ride) await both(ctx, ride, box, () => run === homeRun);
    if (box.firstChild) box.prepend(el("h2", "so-ride", ride.name));
  }

  // ---------- the ride editor ----------
  let shown = "", editRun = 0;
  function editor(ctx, ride, again) {
    const key = JSON.stringify([ride.id, ride.photosFolderId, ride.status, ride.endUtc, ride.startDate]);
    if (key === shown && !again) return;
    shown = key;
    const run = ++editRun, done = RideList.status(ride) === "archived", look = $("social-look"), box = $("social-ride");
    look.replaceChildren();
    box.replaceChildren();
    both(ctx, ride, box, () => run === editRun, done).then((data) => {
      if (!data || run !== editRun) return;
      box.prepend(el("h2", "", done ? "Messages and thoughts" : "Messages"));
      look.append(el("h2", "", "Rides page"), inRides(ctx, ride));
      const pick = highlight(ctx, ride, data);
      if (pick) look.append(pick);
    });
  }

  function inRides(ctx, ride) {
    const card = el("section", "so-card"), row = el("label", "switch so-switch"), box = el("input");
    box.type = "checkbox";
    box.checked = !ride.hidden;
    row.append(box, el("b", "", "Show in Rides"));
    box.addEventListener("change", async () => {
      box.disabled = true;
      try {
        const saved = await ctx.api("PUT", path(ride), { hidden: !box.checked });
        ride.hidden = !!saved.hidden;
        ctx.saved(saved);
        ctx.toast(saved.hidden ? "Hidden from Rides" : "Shown in Rides");
      } catch (e) { box.checked = !ride.hidden; ctx.toast(e.message, true); }
      box.disabled = false;
    });
    card.append(row, el("p", "hint", "Off hides the ride from followers without deleting it. A direct link still opens it."));
    return card;
  }

  // Up to three photos: the most votes, or the rider's own in the order tapped.
  function highlight(ctx, ride, data) {
    if (!ride.photosFolderId) return null;
    const card = el("section", "so-card so-high"), top = el("div", "trio"), grid = el("div", "so-grid"), hint = el("p", "hint", "Loading your photos…");
    let photos = [], mine = !!ride.highlight?.length, chosen = (ride.highlight || []).slice();
    const n = (p) => data.votes[RideSocial.photoKey(p)] || 0;
    const radio = (name, words, on) => {
      const l = el("label", "so-opt"), r = el("input"), t = el("span");
      r.type = "radio";
      r.name = "so-high";
      r.checked = on;
      t.append(el("b", "", name), el("small", "", words));
      l.append(r, t);
      return l;
    };
    const auto = radio("Most votes", "Changes by itself as people vote.", !mine), own = radio("My picks", "Up to three. They stay until you change them; votes still count.", mine);
    const save = button("so-go", "Save", (b) => ctx.busy(b, async () => {
      const saved = await ctx.api("PUT", path(ride), { highlight: mine ? chosen : null });
      ride.highlight = saved.highlight || null;
      chosen = (saved.highlight || chosen).slice();
      ctx.saved(saved);
      ctx.toast("Saved");
    }).then(draw));
    [auto, own].forEach((l) => l.addEventListener("change", () => { mine = own.firstChild.checked; draw(); }));
    function draw() {
      chosen = photos.length ? chosen.filter((id) => photos.some((p) => p.id === id)) : chosen; // taken out of the folder since
      const lead = photos.filter((p) => n(p) > 0).slice(0, RideSocial.TOP), show = mine ? chosen.map((id) => photos.find((p) => p.id === id)).filter(Boolean) : lead;
      auto.querySelector("small").textContent = `Changes by itself as people vote. ${lead.length ? `In the lead: ${lead.map(n).join(", ").replace(/, (\d+)$/, " and $1")} vote${lead.length === 1 && n(lead[0]) === 1 ? "" : "s"}.` : "No votes yet."}`;
      const ids = show.map((p) => p.id).join(" ");
      top.hidden = !show.length;
      if (top.dataset.ids !== ids) {
        top.dataset.ids = ids;
        top.className = `trio n${show.length}`;
        top.replaceChildren(...show.map((p, i) => { const box = el("div"), img = el("img"); img.alt = ""; img.src = mediaUrl(p, i ? 500 : 1000); box.append(img); return box; }));
      }
      grid.hidden = !mine;
      hint.hidden = !mine && photos.length > 0;
      if (photos.length) hint.textContent = !chosen.length ? "Tap up to three photos. The first one shows largest." : chosen.length < RideSocial.TOP ? "The first one shows largest. Tap a photo again to take it off." : "That's three. Tap one to take it off.";
      grid.querySelectorAll("button").forEach((b) => {
        const at = chosen.indexOf(b.dataset.id);
        b.setAttribute("aria-pressed", String(at >= 0));
        b.dataset.n = at + 1;
      });
      save.disabled = JSON.stringify(mine ? chosen : []) === JSON.stringify(ride.highlight || []) || (mine && !chosen.length);
    }
    card.append(el("h3", "", "Highlight photos"), top, auto, own, hint, grid, save);
    draw();
    (async () => {
      window.tracker.ride = ride; // an iCloud album is read by ride
      const files = dedupeFiles(isICloud(ride.photosFolderId) ? await fetchICloudFiles() : await fetchDriveFiles(ride.photosFolderId));
      const when = (f) => String(f.imageMediaMetadata?.time || f.modifiedTime || "").replace(/:/g, "-");
      photos = files.sort((a, b) => n(b) - n(a) || (n(a) ? String(a.id).localeCompare(String(b.id)) : when(b).localeCompare(when(a)))).map(photoFields);
      if (!photos.length) hint.textContent = "No photos in the folder yet.";
      grid.append(...photos.map((p, i) => {
        const b = button("so-pic", null, () => {
          if (chosen.includes(p.id)) chosen = chosen.filter((id) => id !== p.id);
          else if (chosen.length < RideSocial.TOP) chosen.push(p.id);
          draw();
        }), img = el("img");
        b.dataset.id = p.id;
        b.setAttribute("aria-label", `${p.name || `Photo ${i + 1}`}${n(p) ? `, ${RideSocial.plural(n(p))}` : ""}`);
        img.loading = "lazy";
        img.alt = "";
        img.src = mediaUrl(p, 400);
        b.append(img);
        if (n(p)) b.append(el("span", "", `♥ ${n(p)}`));
        return b;
      }));
      draw();
    })().catch((e) => { console.error(e); hint.hidden = false; hint.textContent = "Can't read the photo folder just now."; });
    return card;
  }

  return { home, editor };
})();
