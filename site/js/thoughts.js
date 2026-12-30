/**
 * thoughts.js — the box where the rider writes the thoughts on the day.
 * On Ride Studio's home under the card about today (studio-home.js), and for a
 * finished ride in Base Camp (admin-social.js). Followers read them among the
 * messages on the live map.
 *
 *   Thoughts.card(ctx, ride, data)   ctx = { api(method, path, body), toast(text, bad), busy(button, fn) }
 *                                    data = { rider, messages } from /rides/<id>/social
 *
 * What is typed is kept on this device until it's posted. The card sends
 * "so:changed" after a save; send it "so:refresh" when data has changed.
 */
window.Thoughts = (function () {
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const button = (cls, text, fn) => {
    const b = el("button", cls, text);
    b.type = "button";
    b.addEventListener("click", () => fn(b));
    return b;
  };
  const path = (ride) => `/admin/rides/${encodeURIComponent(ride.id)}`;
  const keyOf = (t) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
  const nice = (key) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(Date.parse(`${key}T12:00:00Z`));
  const draft = {
    get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* private window */ } },
  };

  // The ride's days so far, newest first (the phone's own date for today).
  function daysOf(ride) {
    const status = ride.status || RideList.status(ride), first = ride.startDate || (ride.startUtc ? keyOf(Date.parse(ride.startUtc)) : "");
    if (status === "planned" || !first) return [];
    const now = status === "archived" && ride.endUtc ? keyOf(Date.parse(ride.endUtc)) : keyOf(Date.now()), out = [];
    const last = now < first ? first : now; // under way, but the date here is still the day before: Day 1
    for (let t = Date.parse(`${last}T12:00:00Z`), stop = Date.parse(`${first}T12:00:00Z`); t >= stop && out.length < 400; t -= 86400000) out.push(new Date(t).toISOString().slice(0, 10));
    return out.map((key, i) => ({ key, name: status === "live" ? `Day ${out.length - i} · ${nice(key)}` : nice(key) }));
  }

  function card(ctx, ride, data) {
    let newest = daysOf(ride)[0]?.key;
    if (!newest) return null;
    const box = el("section", "so-card so-thoughts"), pick = el("select"), text = el("textarea"), post = button("so-go", "Post", save);
    const written = () => new Map(data.messages.filter((m) => m.day).map((m) => [m.day, m.text]));
    const draftOf = (day) => `rs.thoughts.${ride.id}.${day}`;
    pick.setAttribute("aria-label", "Day");
    text.setAttribute("aria-label", "Your thoughts on the day");
    text.maxLength = 1000;
    RideSocial.growing(text);
    text.rows = 3;
    text.placeholder = "How was the day?";
    const options = () => {
      const have = written(), days = daysOf(ride);
      let now = pick.value || days[0].key;
      if (now === newest && draft.get(draftOf(now)) == null) now = days[0].key; // a new day has begun
      newest = days[0].key;
      pick.replaceChildren(...days.map((d) => { const o = el("option", "", d.name + (draft.get(draftOf(d.key)) != null ? " · not posted" : have.has(d.key) ? " · posted" : "")); o.value = d.key; return o; }));
      pick.value = now;
    };
    function label() {
      const old = written().get(pick.value), now = text.value.trim();
      post.textContent = !old ? "Post" : now ? "Save the change" : "Remove";
      post.disabled = now === (old || "");
    }
    function fill() {
      const words = draft.get(draftOf(pick.value)) ?? written().get(pick.value) ?? "";
      if (text.value !== words) text.value = words;
      label();
      requestAnimationFrame(() => RideSocial.fit(text));
    }
    async function save(b) {
      const day = pick.value, words = text.value.trim(), had = written().has(day);
      await ctx.busy(b, async () => {
        await ctx.api("PUT", `${path(ride)}/thoughts`, { day, text: words });
        draft.set(draftOf(day), null);
        const old = data.messages.find((m) => m.day === day);
        data.messages = data.messages.filter((m) => m !== old);
        if (words) data.messages.push({ id: old?.id || "", t: old?.t || Date.now(), name: data.rider, rider: true, day, text: words });
        ctx.toast(!words ? "Removed" : had ? "Changed" : "Posted");
        box.dispatchEvent(new Event("so:changed", { bubbles: true }));
      });
      options();
      label();
    }
    pick.addEventListener("change", fill);
    text.addEventListener("input", () => { draft.set(draftOf(pick.value), text.value === (written().get(pick.value) || "") ? null : text.value); label(); });
    options();
    fill();
    box.addEventListener("so:refresh", () => { options(); fill(); });
    box.append(el("h3", "", "Your thoughts on the day"), pick, text, post);
    return box;
  }

  return { card, el, button, path, keyOf, nice };
})();
