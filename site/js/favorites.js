/**
 * favorites.js — "Crowd favorites" on the live map: a row of the photos with
 * the most hearts, or the newest ones to vote on. On a finished ride the
 * "Photos of the trip" take its place: the rider's picks, else the three with the
 * most votes.
 */
(function () {
  const ROW_MAX = 12, ROW_MIN = 3; // topped up with new photos to vote on
  const box = document.getElementById("favorites");
  let sig = "";

  function albumHref(extra) {
    return `album.html?${new URLSearchParams({ ride: window.tracker.ride.id, ...extra })}`;
  }

  function picture(p, px) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.alt = p.name || "";
    retryWhenExpired(img, p, (q) => mediaUrl(q, px));
    img.src = mediaUrl(p, px);
    return img;
  }

  function head(title, right) {
    const h = document.createElement("div");
    h.className = "sc-head";
    const t = document.createElement("h2");
    t.textContent = title;
    h.append(t, right);
    return h;
  }
  function link(text, href) {
    const a = document.createElement("a");
    a.textContent = text;
    a.href = href;
    return a;
  }

  function row(photos, best) {
    const fresh = photos.slice().sort((a, b) => b.utcMs - a.utcMs).filter((p) => !best.includes(p));
    const list = best.length ? best.slice(0, ROW_MAX).concat(fresh.slice(0, Math.max(0, ROW_MIN - best.length))) : fresh.slice(0, ROW_MAX);
    const out = [head("Crowd favorites", best.length ? link(`See all ${best.length}`, albumHref({ show: "favorites" })) : link("Photo album", albumHref({})))];
    [RideSocial.reel(window.tracker.ride), best.length ? "" : "No votes yet. Tap a heart on any photo you like."].filter(Boolean).forEach((words) => {
      const p = document.createElement("p");
      p.className = "sc-note";
      p.textContent = words;
      out.push(p);
    });
    const line = document.createElement("div");
    line.className = "fav-row";
    list.forEach((p) => {
      const cell = document.createElement("div");
      cell.className = `fav${p.video ? " video" : ""}`;
      const open = document.createElement("button");
      open.type = "button";
      open.className = "fav-open";
      open.setAttribute("aria-label", `${p.video ? "Video" : "Photo"}, ${dayLabel(p.dayKey)}: show it on the map`);
      open.append(picture(p, 400));
      open.addEventListener("click", () => {
        window.tracker.map.panTo({ lat: p.lat, lng: p.lng });
        showPhoto(p);
        document.querySelector(".map-wrap").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      cell.append(open, RideSocial.heart(p));
      line.append(cell);
    });
    out.push(line);
    return out;
  }

  // The first one large; the second and third beside it.
  function trip({ list, picked }) {
    const says = document.createElement("span"), n = list.length;
    says.className = "sc-soft";
    says.textContent = picked ? `${RideSocial.data().rider || "The rider"}'s pick${n > 1 ? "s" : ""}` : n > 1 ? "Most votes so far" : `${RideSocial.plural(RideSocial.votesFor(list[0]))}, in the lead`;
    const pics = document.createElement("div");
    pics.className = `trio n${n}`;
    pics.append(...list.map((p, i) => {
      const a = link("", albumHref({ photo: p.id }));
      a.className = p.video ? "video" : "";
      a.setAttribute("aria-label", `${["First", "Second", "Third"][i]} photo${picked ? "" : `, ${RideSocial.plural(RideSocial.votesFor(p))}`}: see it large`);
      a.append(picture(p, i ? 500 : 1000));
      if (!picked && n > 1) {
        const c = document.createElement("span");
        c.innerHTML = RideSocial.HEART;
        c.append(RideSocial.votesFor(p).toLocaleString("en-US"));
        a.append(c);
      }
      return a;
    }));
    const vote = link("", albumHref({ show: "favorites" }));
    vote.className = "sc-go";
    vote.innerHTML = `${RideSocial.HEART}<span>Vote for your favorites</span>`;
    return [head(`Photo${n > 1 ? "s" : ""} of the trip`, says), pics, vote];
  }

  function render(tap) {
    const { ride, photos } = window.tracker;
    box.hidden = !(RideSocial.on && ride && photos?.length);
    if (box.hidden) { sig = ""; return; }
    const best = RideSocial.ranked(photos);
    const top = ride.status === "archived" ? RideSocial.winners(photos, ride.highlight) : null, pick = top?.list.length ? top : null;
    // The same photos in the same order: only the hearts change. Nor does the
    // row move under a finger: a tap's new order comes with the next news.
    const now = JSON.stringify([ride.id, ride.status, ride.highlight, pick && pick.list.map((p) => [p.id, RideSocial.votesFor(p)]), best.map((p) => p.id), photos.length, photos.reduce((t, p) => Math.max(t, p.utcMs), 0)]);
    if (now === sig || (tap && sig && !pick)) return;
    sig = now;
    const at = box.querySelector(".fav-row")?.scrollLeft || 0;
    box.replaceChildren(...(pick ? trip(pick) : row(photos, best)));
    const line = box.querySelector(".fav-row");
    if (line) line.scrollLeft = at;
  }

  document.addEventListener("social:changed", (e) => render(e.detail.tap));
  document.addEventListener("tracker:photos", () => render());
})();
