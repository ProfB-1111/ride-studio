/**
 * setup.js — the setup guide's pages (site/guide/*.html).
 *
 * Works out this copy's GitHub name and site address from where the page is
 * served, fills them into the instructions, builds the exact text to paste
 * into Google, Cloudflare and GitHub, and checks every piece ("Check my
 * setup"). The guide is split into pages, so what's typed on one (say, the
 * MapShare name in step 2) is remembered in this browser and used on the
 * others (the settings in step 5). Never the password.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const SITE = new URL("../", document.currentScript ? document.currentScript.src : location.href).href; // the site/ folder
  const PAGE = (location.pathname.split("/").pop() || "index.html").toLowerCase();
  // Old one-page guide sections → their pages now.
  const PAGE_OF = { s1: "copy.html", s2: "device.html", s3: "map.html", s4: "worker.html", s5: "by-hand.html#website", s6: "check.html", s7: "first-ride.html", autotrack: "recorded-tracks.html" };
  const KEY = "rideTrackerSetup.v1";
  const FIELDS = ["device", "mapshare", "spot", "gkey", "worker", "kv", "folder", "gh-user", "gh-repo", "autosrc"];
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) { saved = {}; }
  // A field's value: from this page if it's here, else as typed on another page.
  const val = (f) => ($(f) ? $(f).value : saved[f] || "");
  const remember = () => {
    const out = { ...saved };
    FIELDS.forEach((f) => ($(f) ? (out[f] = $(f).value.trim()) : null));
    out.maps = mapsChoice();
    saved = out;
    try { localStorage.setItem(KEY, JSON.stringify(out)); } catch (e) { /* private window */ }
  };

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.hidden = true), 2200);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied");
    } catch (e) {
      // Older browsers: select the text so it can be copied by hand.
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); toast("Copied"); } catch (err) { toast("Select the text and copy it"); }
      ta.remove();
    }
  }

  // ---------- where is this copy? ----------

  // Read on the template's own site (before someone has a copy), the feature
  // list's links would open empty pages, so show them as plain names.
  const ORIGINAL = /^profb-1111\.github\.io$/i.test(location.hostname) && /^\/ride-studio\//i.test(location.pathname);
  if (ORIGINAL) {
    document.querySelectorAll("#features a.own").forEach((a) => {
      const b = document.createElement("b");
      b.textContent = a.textContent;
      a.replaceWith(b);
    });
    const p = document.querySelector("#features > p");
    if (p) p.textContent = "What your copy will have once it's set up.";
  }

  function where() {
    const host = location.hostname;
    if (/\.github\.io$/i.test(host)) {
      const user = host.split(".")[0];
      const repo = location.pathname.split("/").filter(Boolean)[0] || "";
      // The template's own site (where new riders read this guide) is not a copy.
      const original = user.toLowerCase() === "profb-1111" && repo.toLowerCase() === "ride-studio";
      if (!original) return { user, repo, own: true };
    }
    return { user: val("gh-user").trim(), repo: val("gh-repo").trim(), own: false };
  }

  const siteBase = (w) => (w.user && w.repo ? `https://${w.user}.github.io/${w.repo}/site/` : "");
  const mapsChoice = () => document.querySelector('input[name="maps"]:checked')?.value || saved.maps || "free";

  // "share.garmin.com/Name", a full link, or just "Name" → "Name"
  function mapshareName(v) {
    return String(v || "").trim().replace(/^https?:\/\//i, "").replace(/^share\.garmin\.com\//i, "").replace(/[/?#].*$/, "");
  }
  // SPOT (beta): the XML Feed ID, from the bare ID or a feed / share-page address.
  function spotId(v) {
    const t = String(v || "").trim();
    return ((/(?:feed\/|glId=)([A-Za-z0-9]{20,40})/.exec(t) || [, t])[1] || "").replace(/[^A-Za-z0-9]/g, "");
  }
  const isSpot = () => (val("device") || "garmin") === "spot";
  const workerUrl = () => {
    let v = val("worker").trim().replace(/\/+$/, "");
    if (v && !/^https?:\/\//i.test(v)) v = `https://${v}`;
    return v;
  };

  // Step 5: what the "Set up Ride Studio" workflow reads (scripts/set-up.mjs).
  const workerName = () => (/^https:\/\/([a-z0-9_-]+)\.[a-z0-9-]+\.workers\.dev$/i.exec(workerUrl()) || [])[1] || "";
  // The storage's ID, alone or inside the address of its page in Cloudflare
  // (…/<account ID>/workers/kv/namespaces/<storage ID>). Never the account's ID.
  const storageId = () => {
    const v = val("kv").trim();
    return (/^([0-9a-f]{32})$/i.exec(v) || /\/namespaces\/([0-9a-f]{32})(?![0-9a-z])/i.exec(v) || [, ""])[1];
  };
  function rideSettings() {
    const spot = isSpot();
    const missing = [
      !(spot ? spotId(val("spot")) : mapshareName(val("mapshare"))) && `your ${spot ? "SPOT Feed ID" : "MapShare name"} (<a href="device.html">step 2</a>)`,
      !workerName() && `your Worker's address (<a href="worker.html">step 4</a>)`,
      !storageId() && `your storage's ID (<a href="worker.html">step 4</a>)`,
    ].filter(Boolean);
    const lines = [["worker", workerUrl()], ["name", workerName()], ["storage", storageId()], ["device", spot ? "spot" : "garmin"],
      spot ? ["spot", spotId(val("spot"))] : ["mapshare", mapshareName(val("mapshare"))], ["map", mapsChoice()], ["googlekey", val("gkey").trim()]];
    return { missing, text: lines.map(([k, x]) => `${k} = ${x}`).join("\n") };
  }

  function refresh() {
    const w = where();
    const base = siteBase(w);
    const set = (id, fn) => { const el = $(id); if (el) fn(el); };
    set("where-ok", (el) => (el.hidden = !w.own));
    set("where-not", (el) => (el.hidden = w.own));
    [["site-url", ""], ["studio-url", "studio.html"], ["site-url2", ""], ["studio-url2", "studio.html"], ["admin-url3", "admin.html"], ["admin-url4", "studio.html"]].forEach(([id, page]) => {
      const a = $(id);
      if (!a) return;
      a.href = base ? base + page : "#";
      if (id === "site-url" || id === "studio-url") a.textContent = base ? base + page : "(after step 1)";
    });
    set("referrer", (el) => (el.textContent = w.user ? `https://${w.user}.github.io/*` : "https://YOUR-GITHUB-NAME.github.io/*"));
    // Only a real link once we know whose copy it is; otherwise "#" would just
    // open this guide again in a new tab.
    set("edit-link", (edit) => {
      if (w.user && w.repo) {
        edit.href = `https://github.com/${w.user}/${w.repo}/edit/main/site/settings.js`;
        edit.removeAttribute("aria-disabled");
        edit.querySelector("b").textContent = "Open settings.js on GitHub";
      } else {
        edit.removeAttribute("href");
        edit.setAttribute("aria-disabled", "true");
        edit.querySelector("b").textContent = "Open settings.js on GitHub (type your GitHub name and copy name in step 1 first)";
      }
    });

    // Links into this rider's own copy on GitHub (one-tap.html).
    document.querySelectorAll("a[data-gh]").forEach((a) => {
      if (w.user && w.repo) a.href = `https://github.com/${w.user}/${w.repo}/${a.dataset.gh}`;
    });
    set("ot-worker", (el) => { const n = (/^https?:\/\/([^./]+)\.[^/]*workers\.dev/i.exec(workerUrl()) || [])[1]; el.textContent = n ? ` (${n})` : ""; });

    const google = mapsChoice() === "google";
    document.body.classList.toggle("free-maps", !google);
    set("v-gname", (el) => (el.textContent = google ? "GOOGLE_MAPS_KEY" : "GOOGLE_DRIVE_KEY"));
    set("v-gnote", (el) => (el.textContent = google ? "Google Maps (and photos)" : "Photos only. Leave out if you skipped step 3."));
    const spot = isSpot();
    document.querySelectorAll("[data-dev]").forEach((el) => (el.hidden = el.dataset.dev !== (spot ? "spot" : "garmin")));
    set("v-mapshare", (el) => (el.textContent = mapshareName(val("mapshare")) || "(fill in step 2)"));
    set("v-spot", (el) => (el.textContent = spotId(val("spot")) || "(fill in step 2)"));
    set("v-gkey", (el) => (el.textContent = val("gkey").trim() || "(fill in step 3)"));
    // Recorded tracks by themselves (beta): Garmin Connect or Ride with GPS.
    const src = val("autosrc") || (spot ? "rwgps" : "garmin");
    document.querySelectorAll("[data-src]").forEach((el) => (el.hidden = el.dataset.src !== src));
    // Ride with GPS: where its sign-in and notices go.
    const wu = workerUrl();
    set("v-rw-cb", (el) => (el.textContent = wu ? `${wu}/rwgps/callback` : "(fill in your Worker address in step 4)"));
    set("v-rw-hook", (el) => (el.textContent = wu ? `${wu}/rwgps/webhook` : "(fill in your Worker address in step 4)"));
    set("ride-settings", (el) => {
      const { missing, text } = rideSettings();
      el.textContent = text;
      $("copy-settings").disabled = !!missing.length;
      $("ride-missing").hidden = !missing.length;
      $("ride-missing").innerHTML = missing.length ? `Still missing: ${missing.join(", ")}.` : "";
    });
    set("settings-out", (el) => (el.textContent =
      `// Ride Studio's settings: the address of your Cloudflare Worker, and your\n` +
      `// MapShare name (used for the "Garmin MapShare" backup link on your map).\n` +
      `// The setup guide (site/guide/by-hand.html) writes this for you to paste in.\n` +
      `window.TRACKER_SETTINGS = {\n  workerUrl: "${workerUrl().replace(/"/g, "")}",\n  mapshareId: "${spot ? "" : mapshareName(val("mapshare")).replace(/"/g, "")}",\n};\n`));
    remember();
  }

  // ---------- checks ----------

  let LIST = "checks"; // where item() adds its line: step 6, or a step's own "Check this step"
  function item(title) {
    const li = document.createElement("li");
    li.innerHTML = '<div class="t"></div><div class="fix"></div>';
    li.querySelector(".t").textContent = `⏳ ${title}`;
    $(LIST).appendChild(li);
    return {
      ok(text, html) { li.className = "ok"; li.querySelector(".t").textContent = `✓ ${title}`; li.querySelector(".fix")[html ? "innerHTML" : "textContent"] = text || ""; },
      bad(text) { li.className = "bad"; li.querySelector(".t").textContent = `✗ ${title}`; li.querySelector(".fix").textContent = text; },
      busy(text) { li.querySelector(".fix").textContent = text; },
      warn(text, html) { li.className = "warn"; li.querySelector(".t").textContent = `! ${title}`; li.querySelector(".fix")[html ? "innerHTML" : "textContent"] = text; },
    };
  }

  // Optional page "Google's map in the planner": Check my Google key. Asks
  // Google's Map Tiles for a session from this site, the same request the
  // planner makes, and turns Google's answer into the step to fix.
  async function checkTiles() {
    const out = $("tiles-result");
    out.innerHTML = "";
    const li = document.createElement("li");
    out.appendChild(li);
    const say = (cls, title, html) => { li.className = cls; li.innerHTML = `<div class="t"></div><div class="fix">${html || ""}</div>`; li.querySelector(".t").textContent = title; };
    say("", "⏳ Asking Google…");
    let key = val("gkey").trim();
    if (!key && workerUrl()) {
      try { key = ((await getJson(`${workerUrl()}/config`)).body || {}).googleMapsKey || ""; if (key && $("gkey")) { $("gkey").value = key; remember(); } } catch (e) { /* no Worker answer */ }
    }
    if (!key) return say("warn", "! No Google key yet", 'Paste your Google key above (Google Cloud → <b>APIs &amp; Services</b> → <b>Credentials</b> → <b>Show key</b>), then check again.');
    const w = where();
    const site = w.user ? `https://${w.user}.github.io/*` : "https://YOUR-GITHUB-NAME.github.io/*";
    let res, j = {};
    try {
      res = await fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(key)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ mapType: "roadmap", language: navigator.language || "en-US", region: "US" }),
      });
      j = await res.json().catch(() => ({}));
    } catch (e) { return say("warn", "! Couldn't reach Google", "Check your signal and try again."); }
    if (res.ok && j.session) {
      return say("ok", "✓ Map Tiles is on for this key", w.own ? "The planner will show Google's map while you have signal." : "Note: this page isn't on your own copy, so the website setting wasn't tested. Open this page on your own Ride Studio to be sure.");
    }
    const e = j.error || {};
    const reason = ((e.details || []).find((d) => d && d.reason) || {}).reason || "";
    const msg = String(e.message || "");
    const step = (id, n) => `<a href="#${id}">step ${n} above</a>`;
    const wait = " If you changed something in the last few minutes, Google may still be catching up: wait about 5 minutes and check again.";
    const list = (items) => items.map((t) => `<br />• ${t}`).join("") + "<br />";
    const TITLE = "! Google's map isn't working with this key yet";
    // Google answers a website it doesn't allow with a plain "Permission denied"
    // (ACCESS_DENIED), so it doesn't say which setting it is: offer the likely ones.
    if (reason === "API_KEY_HTTP_REFERRER_BLOCKED" || reason === "ACCESS_DENIED" || /referer|referrer|permission denied on the service/i.test(msg))
      return say("warn", TITLE, `Google said no without giving a reason. These are the usual causes, most likely first:${list([
        `<b>Websites</b> (under Application restrictions) may need <code>${site}</code> (${step("pg-site", 3)}).`,
        `<b>Map Tiles API</b> may need ticking under <b>API restrictions</b> (${step("pg-api", 2)}).`,
      ])}${wait}`);
    if (reason === "SERVICE_DISABLED" || /has not been used|is disabled/i.test(msg))
      return say("warn", TITLE, `Google says Map Tiles API isn't enabled yet for this key's project. Turning it on is step 1 above.${wait}`);
    if (reason === "API_KEY_SERVICE_BLOCKED" || /not authorized to use this service/i.test(msg))
      return say("warn", TITLE, `Google says this key isn't allowed to use Map Tiles yet. Ticking <b>Map Tiles API</b> under <b>API restrictions</b> usually sorts it (${step("pg-api", 2)}).${wait}`);
    if (reason === "API_KEY_INVALID" || /api key not valid|invalid api key/i.test(msg))
      return say("warn", TITLE, "Google didn't recognise this key. Often it's just a small copy-and-paste slip: copy it again from Google Cloud → <b>APIs &amp; Services</b> → <b>Credentials</b> → <b>Show key</b>, paste it above, and check again.");
    if (reason === "BILLING_DISABLED" || /billing/i.test(msg))
      return say("warn", TITLE, 'Google is asking for a billing account on this key\'s project. You can link one in Google Cloud → <b>Billing</b> (see <a href="map.html">step 3</a>); the free monthly allowance still applies.');
    const p = document.createElement("span"); p.textContent = msg || `Google said ${res.status}`;
    say("warn", TITLE, `Google's message: "${p.innerHTML}". Steps 1 to 3 above cover the usual settings.${wait}`);
  }

  // Optional page "A photo album for your ride": Check my album link. A Drive
  // folder is read with the Worker's Google key, the way the album does; an
  // iCloud album is asked through the Worker's /icloud-check. When it works,
  // the page says how to add the link to the ride.
  const driveFolder = (t) => (/folders\/([A-Za-z0-9_-]{10,})/.exec(t) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(t) || [])[1];
  const icloudAlbum = (t) => (/photos\.icloud\.com\/shared\/album\/([A-Za-z0-9_-]{6,120})/i.exec(t) || /icloud\.com\/sharedalbum\/(?:[a-z-]+\/)?#([A-Za-z0-9]{6,120})/i.exec(t) || [])[1];
  function albumHow(how) {
    const r = document.querySelector(`input[name="albumhow"][value="${how}"]`);
    if (r && !r.checked) r.checked = true;
    document.body.classList.toggle("album-drive", how === "drive");
    document.body.classList.toggle("album-icloud", how === "icloud");
  }
  async function checkAlbum() {
    const out = $("album-result");
    out.innerHTML = "";
    const li = document.createElement("li");
    out.appendChild(li);
    const say = (cls, title, html) => { li.className = cls; li.innerHTML = `<div class="t"></div><div class="fix">${html || ""}</div>`; li.querySelector(".t").textContent = title; };
    const link = $("album-link").value.trim();
    const folder = driveFolder(link), album = icloudAlbum(link);
    if (!link) return say("warn", "! No link yet", "Paste your folder or album link above, then check again.");
    if (!folder && !album) return say("warn", "! That doesn't look like an album link yet", "A Google Drive folder link has <code>drive.google.com/drive/folders/</code> in it, and an iCloud one has <code>icloud.com</code> and <code>album</code> in it. It may be worth copying it again (the steps above end with <b>Copy link</b>).");
    albumHow(album ? "icloud" : "drive");
    const worker = (workerUrl() || window.TRACKER_SETTINGS?.workerUrl || "").replace(/\/+$/, "");
    if (!worker) return say("warn", "! Can't check from here", "This check asks your own Worker, so open this page from your own Ride Studio (Studio → Base Camp → the guide), then check again.");
    const what = album ? "album" : "folder";
    const addIt = `<p style="margin:8px 0 4px"><b>Now add it to your ride:</b></p><ol style="margin:0">
      <li>Open <a href="../studio.html">Ride Studio</a> and go to the <b>Workshop</b> tab.</li>
      <li>Under <b>Ride</b> at the top, pick the ride, then tap <b>Edit this ride</b>.</li>
      <li>Paste the link into <b>Photo folder</b> and tap <b>Save</b>.</li></ol>
      <p style="margin:8px 0 0"><button type="button" class="copy" id="album-copy">Copy the link</button></p>`;
    const done = (n) => {
      say("ok", `✓ Your ${what} link works`, `${n ? `${n}${n === 50 ? "+" : ""} photo${n === 1 ? "" : "s"} and videos found so far. ` : `The ${what} is empty so far, which is fine: photos you add later show up by themselves. `}${addIt}`);
      $("album-copy")?.addEventListener("click", () => copy(link).then(() => toast("Link copied")));
    };
    if (album) {
      say("", "⏳ Asking iCloud…");
      // Long old-style links (newer iPhones' Public Website) need Worker 3.
      if (album.length > 40 && !/[-_]/.test(album)) {
        try {
          const c = (await getJson(`${worker}/config`)).body || {};
          if ((Number(c.workerVersion) || 0) < 3) return say("warn", "! Your Worker needs the latest update", 'This kind of iCloud link is new to Ride Studio 1.2.6, and your Worker doesn\'t know it yet. In <b class="bc">Base Camp</b>, tap <b>Update</b> (<a href="updating.html">Updating Ride Studio</a>), then check again.');
        } catch (e) { /* the album check below says what's wrong */ }
      }
      let b;
      try { b = (await getJson(`${worker}/icloud-check/${album}`)).body || {}; } catch (e) { return say("warn", "! Couldn't reach your Worker", "Check your signal and try again in a minute."); }
      if (b.ok) return done(b.count || 0);
      if (b.problem === "not-public") return say("warn", "! The album may need opening up", "iCloud found the album, but it isn't open to anyone with the link yet, so visitors to your map couldn't see it. In Photos: the album → <b>⋯</b> → <b>Manage Shared Album</b> → <b>Sharing Options</b> → <b>Anyone with the link</b> (or <b>People</b> → <b>Public Website</b> on older versions). Then check again.");
      if (b.problem === "unreachable") return say("warn", "! Couldn't reach iCloud just now", "Try again in a minute.");
      if (b.problem) return say("warn", "! iCloud doesn't recognise this album", "Often it's just a small copy-and-paste slip: copy the album's link again and paste it above.");
      return say("warn", "! Your Worker may need updating", 'Your Worker doesn\'t seem to know iCloud albums yet. Paste the newest worker.js into Cloudflare and <b>Deploy</b> (<a href="updating.html">Updating Ride Studio</a>), then check again.');
    }
    say("", "⏳ Asking Google Drive…");
    let key = "";
    try { const c = (await getJson(`${worker}/config`)).body || {}; key = c.googleDriveKey || c.googleMapsKey || ""; } catch (e) { return say("warn", "! Couldn't reach your Worker", "Check your signal and try again in a minute."); }
    if (!key) return say("warn", "! Google Drive photos need a Google key", 'Your Worker doesn\'t have a Google key yet. Make one in <a href="map.html">step 3</a> (no card needed for Drive), add it in Cloudflare as <code>GOOGLE_DRIVE_KEY</code> (<a href="by-hand.html#secret-pic">how</a>), <b>Deploy</b>, and check again. Or use an iCloud Shared Album instead, which needs no key.');
    let r;
    try {
      const q = new URLSearchParams({ q: `'${folder}' in parents and trashed = false`, fields: "files(id)", pageSize: "50", key });
      r = await getJson(`https://www.googleapis.com/drive/v3/files?${q}`);
    } catch (e) { return say("warn", "! Couldn't reach Google Drive", "Check your signal and try again."); }
    if (r.ok) return done((r.body?.files || []).length);
    const w = where();
    if (r.status === 404) return say("warn", "! Google can't open this folder yet", "Usually the folder isn't shared yet. In Drive: the folder → <b>Share</b> → General access: <b>Anyone with the link</b>, <b>Viewer</b> → <b>Copy link</b>, paste it above and check again.");
    if (r.status === 403) return say("warn", "! The Google key may need a setting", `Google said no to your key for Drive. These are the usual causes:<br />• <b>Google Drive API</b> may need enabling (Google Cloud → APIs &amp; Services → Library).<br />• The key's <b>API restrictions</b> may need <b>Google Drive API</b> ticked.<br />• The key's <b>Websites</b> may need <code>https://${w.user || "YOUR-GITHUB-NAME"}.github.io/*</code>.<br />Changes in Google Cloud can take about 5 minutes to work.`);
    say("warn", "! Google Drive didn't answer as expected", `Google said ${r.status}. Try again in a minute, or copy the folder link again.`);
  }

  // Step 2's "Check this step": before there's a Worker, only the shape of the
  // MapShare name or SPOT Feed ID can be checked here (Garmin and SPOT don't
  // answer web pages directly). Step 4's check asks them for real.
  function checkDevice() {
    LIST = "checks-s2";
    $(LIST).textContent = "";
    const later = " Your Worker asks Garmin for real in step 5's <b>Check this step</b>.";
    if (isSpot()) {
      const c = item("SPOT XML Feed ID");
      const id = spotId(val("spot"));
      if (!id) return c.warn("Paste your XML Feed ID above first.");
      if (id.length < 20 || id.length > 40) return c.warn(`That doesn't look quite like a Feed ID yet (it's usually about 33 letters and numbers, and this has ${id.length}). It may be worth copying it again from <b>View Details</b>.`);
      return c.ok(`Looks like a Feed ID: <code>${id}</code>. Your Worker asks SPOT for real in step 5's <b>Check this step</b>.`, true);
    }
    const c = item("Garmin MapShare name");
    const name = mapshareName(val("mapshare"));
    if (!name) return c.warn("Type your MapShare name above first (the part after share.garmin.com/).");
    if (!/^[A-Za-z0-9_.-]{2,60}$/.test(name)) return c.warn(`"${name.replace(/[<>&]/g, "")}" has characters a MapShare name usually doesn't. It may be worth copying it again from explore.garmin.com → Social → MapShare.`);
    c.ok(`Looks like a MapShare name. Open <a href="https://share.garmin.com/${name}" target="_blank" rel="noopener">share.garmin.com/${name}</a> to see that it shows your map.${later}`, true);
  }

  // Step 4's "Check this step": the Worker is still empty and the storage isn't
  // connected, so only the shape of both, and that something answers there.
  async function checkCloudflare() {
    LIST = "checks-s4";
    $(LIST).textContent = "";
    $("done-s4").hidden = true;
    const cw = item("Your Worker's address"), cs = item("Your storage's ID");
    const kv = val("kv").trim();
    if (storageId()) cs.ok("Looks right. Step 5 connects it.");
    else if (/cloudflare\.com/i.test(kv)) cs.warn("This is a Cloudflare address, not the storage's ID. Copy the ID beside your new storage in the <b>Workers KV</b> list.");
    else cs.warn(kv ? `An ID is 32 letters (a to f) and numbers, and this ${kv.length === 32 ? "has other letters in it" : `has ${kv.length} characters`}. Copy it again from the <b>Workers KV</b> list${kv.length < 32 ? ", and check that you got all of it" : ""}.` : "Paste the ID above first.");
    if (!workerName()) return cw.warn(workerUrl() ? "It should look like https://ride-studio.yourname.workers.dev. Copy it again from the Worker's page." : "Paste the address above first.");
    // The empty Worker doesn't let web pages read its answer, only see that there is one.
    try { await fetch(workerUrl(), { mode: "no-cors", cache: "no-store" }); }
    catch (e) { return cw.warn("Nothing answers at this address yet. A new one can take a few minutes. Otherwise check the address, and that you clicked Deploy."); }
    cw.ok("Something answers there.");
    if (storageId()) $("done-s4").hidden = false;
  }

  // One-tap maps and updates: does GitHub accept the Worker's GITHUB_TOKEN for
  // this copy? Uses the Worker's own Build maps status (no build is started).
  async function checkToken() {
    LIST = "checks-token";
    $(LIST).textContent = "";
    const done = $("done-s7");
    if (done) done.hidden = true;
    const c = item("GitHub token (Part A)");
    let worker = workerUrl() || (window.TRACKER_SETTINGS?.workerUrl || "").replace(/\/+$/, "");
    let stored = {};
    try { stored = { api: localStorage.getItem("admin.api") || "", pw: localStorage.getItem("admin.pw") || "" }; } catch (e) { /* fine */ }
    if (!worker) worker = stored.api.replace(/\/+$/, "");
    const pw = ($("token-pw") && $("token-pw").value) || stored.pw;
    if (!worker) return c.warn("Ride Studio doesn't know your Worker's address on this device yet. Fill it in on <a href=\"worker.html\">step 4</a>, then check again.", true);
    if (!pw) return c.warn("Type your admin password above (it's only used for this check), then check again.");
    const w = where();
    const repo = w.own ? `${w.user}/${w.repo}` : "";
    let r;
    try { r = await getJson(`${worker}/admin/build-maps${repo ? `?repo=${encodeURIComponent(repo)}` : ""}`, { headers: { Authorization: `Bearer ${pw}` } }); }
    catch (e) { return c.warn("Couldn't reach your Worker just now. Check your signal and try again."); }
    const b = r.body || {};
    const err = String(b.error || "");
    const wait = " If you changed something in the last minute, check that you clicked <b>Deploy</b> in Cloudflare, then try again.";
    if (r.status === 401) return c.warn("Your Worker didn't accept that admin password. It may be worth typing it again.");
    if (r.status === 501) return c.warn(`Your Worker doesn't have a <code>GITHUB_TOKEN</code> yet. Adding it is Part A, steps 5 and 6 above.${wait}`, true);
    if (b.tokenProblem) return c.warn(`GitHub didn't accept the token. It may have expired or been copied with a small slip: Part A above makes a fresh one.${wait}`, true);
    if (!r.ok && /404|403/.test(err)) return c.warn(`GitHub accepted the token, but it doesn't seem to reach this copy of Ride Studio${repo ? ` (<code>${repo}</code>)` : ""}. In GitHub, the token's <b>Repository access</b> may need your copy (Part A, step 2), and <b>Actions</b> may need <b>Read and write</b> (step 3).`, true);
    if (!r.ok) return c.warn(`Your Worker couldn't ask GitHub just now${err ? ` ("${err.replace(/[<>&]/g, "")}")` : ""}. Try again in a minute.`, true);
    const when = b.tokenExpires ? new Date(b.tokenExpires).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
    c.ok(`GitHub accepts the token for this copy.${when ? ` It expires ${when}; Base Camp reminds you 30 days before.` : ""}`);
    if (await checkCloudflareKey(worker, pw, repo) && done) done.hidden = false;
  }

  // Part A, by itself when the page opens: is a working token already there?
  // Works with every Worker since 1.0. Asking GitHub for the last map build
  // shows a missing or expired token, but any valid token may read a public
  // copy. Only starting a job shows that it may do that: "Get Ride Studio
  // updates", which stops at once when the copy already has the latest version
  // (so it's only started then).
  const KIT_RELEASE = "https://raw.githubusercontent.com/ProfB-1111/ride-studio/release/site/version.json";
  let tokenCheck = 0;
  async function autoToken(again) {
    const w = where(), box = $("token-auto");
    if (!box || !w.own) return;
    const mine = ++tokenCheck, LINK = '<a class="bc" href="../admin.html">Base Camp</a>';
    const show = (cls, short, title, text = "") => {
      if (mine !== tokenCheck) return;
      box.hidden = false;
      const li = box.querySelector("li");
      li.className = cls;
      li.querySelector(".t").textContent = title;
      li.querySelector(".fix").innerHTML = text;
      $("token-short").innerHTML = short;
      $("token-again").hidden = !cls || cls === "ok";
      $("part-a-steps").open = cls !== "ok";
    };
    const needed = (why, text) => show("warn", `<b>You need this part:</b> ${why}.`, `Part A is needed: ${why}.`, text);
    const unsure = (text) => show("warn", `Couldn't check yet: <a href="#part-a">see why</a>.`, "Couldn't check yet whether you already have a token", text);
    let pw = "", api = "";
    try { pw = localStorage.getItem("admin.pw") || ""; api = localStorage.getItem("admin.api") || ""; } catch (e) { /* fine */ }
    const worker = (window.TRACKER_SETTINGS?.workerUrl || api || workerUrl() || "").replace(/\/+$/, "");
    if (!pw || !worker) return unsure(`Sign in on ${LINK} on this device, then open this page again.`);
    show("", "Checking if you already have one…", "Checking if you already have a token…");
    const repo = `${w.user}/${w.repo}`, auth = { Authorization: `Bearer ${pw}` };
    const offline = () => unsure("Couldn't reach your Worker. Check your signal, then tap Check again.");
    const expired = () => needed("your old token has expired or was deleted", "Follow the steps below. In step 5, <code>GITHUB_TOKEN</code> is already in the list: edit it and paste the new token as its value, then <b>Deploy</b>.");
    const noPermission = () => needed("your token can't start jobs in this copy", `You can fix the one you have. On GitHub, open <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener"><b>your tokens</b></a> → your Ride Studio token → <b>Edit</b>. Check <b>Repository access</b> (step 2) and <b>Actions: Read and write</b> (step 3), then save. Nothing changes in Cloudflare. Then tap Check again.`);
    let r;
    try { r = await getJson(`${worker}/admin/build-maps?repo=${encodeURIComponent(repo)}`, { headers: auth }); } catch (e) { return offline(); }
    const b = r.body || {}, err = String(b.error || "");
    if (r.status === 401) return unsure(`Your Worker didn't accept the password saved on this device. Sign in on ${LINK} again, then open this page again.`);
    if (r.status === 501) return needed("you don't have a token yet", "Follow the steps below.");
    if (b.tokenProblem) return expired();
    if (!r.ok && /40[34]/.test(err)) return noPermission();
    if (!r.ok) return unsure("Your Worker couldn't ask GitHub just now. Tap Check again in a minute.");
    const when = b.tokenExpires ? new Date(b.tokenExpires).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
    const done = () => show("ok", '✓ <b>Done already.</b> Go to <a href="#part-b">Part B</a>.', "✓ Part A is done: your token works", `${when ? `It expires ${when}. ` : ""}Go to <a href="#part-b">Part B</a>.`);
    const KEY = "guide.tokenOk", id = `${repo} ${b.tokenExpires || ""}`; // once a day is enough
    try { const s = JSON.parse(localStorage.getItem(KEY) || "{}"); if (!again && s.id === id && Date.now() - s.t < 864e5) return done(); } catch (e) { /* fine */ }
    let have, latest;
    try { [have, latest] = (await Promise.all([getJson(`${SITE}version.json?t=${Date.now()}`), getJson(`${KIT_RELEASE}?t=${Date.now()}`)])).map((x) => x.body?.version); } catch (e) { /* below */ }
    if (!have || !latest) return unsure("You have a token, but the last part of the check needs a better signal. Tap Check again.");
    if (have !== latest) return unsure(`You have a token. Tap <b>Update</b> in ${LINK} first, then open this page again: it checks the rest.`);
    try { r = await getJson(`${worker}/admin/update`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ repo }) }); } catch (e) { return offline(); }
    if (r.ok) {
      try { localStorage.setItem(KEY, JSON.stringify({ id, t: Date.now() })); } catch (e) { /* private mode */ }
      return done();
    }
    const why = String(r.body?.error || "");
    if (/didn't accept the token/.test(why)) return expired();
    if (/can't run|40[34]/.test(why)) return noPermission();
    unsure("Your Worker couldn't ask GitHub just now. Tap Check again in a minute.");
  }

  // Part B: starts the copy's "Update Worker" workflow with "Only check, change
  // nothing" and waits for it: green means Cloudflare takes the key.
  async function checkCloudflareKey(worker, pw, repo) {
    const c = item("Cloudflare key (Part B)");
    const actions = `<a href="https://github.com/${repo}/actions/workflows/update-worker.yml" target="_blank" rel="noopener">See it on GitHub</a>`;
    const auth = { Authorization: `Bearer ${pw}` };
    const status = () => getJson(`${worker}/admin/update-worker?repo=${encodeURIComponent(repo)}`, { headers: auth });
    const older = (text) => { c.warn(`${text} <a href="#older-copy">Part C</a> above has the steps.`, true); const d = $("older-copy"); if (d) d.open = true; return false; };
    let r;
    try { r = await status(); } catch (e) { c.warn("Couldn't reach your Worker just now. Check your signal and try again."); return false; }
    if (r.status === 404) return older("Your Worker's code is from before this step existed, so the first update starts on GitHub.");
    if (r.body?.status === "missing") return older("Your copy doesn't have the Update Worker file yet.");
    if (!r.ok) { c.warn("Your Worker couldn't ask GitHub just now. Try again in a minute."); return false; }
    try { r = await getJson(`${worker}/admin/update-worker`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ what: "check", repo }) }); } catch (e) { r = { ok: false }; }
    if (r.status === 409) { c.warn("An update is running right now. Check again in a minute."); return false; }
    if (!r.ok) { c.warn("GitHub wouldn't start the check. The token's <b>Actions</b> may need <b>Read and write</b> (Part A, step 3).", true); return false; }
    const after = r.body.after, t0 = Date.now();
    while (Date.now() - t0 < 4 * 60000) {
      c.busy("Trying the key on GitHub: about a minute…");
      await new Promise((ok) => setTimeout(ok, 5000));
      let b;
      try { b = (await status()).body || {}; } catch (e) { continue; }
      if (!b.id || b.id === after || b.status !== "completed") continue;
      if (b.conclusion === "success") { c.ok("Cloudflare accepts the key. Nothing was changed."); return true; }
      c.warn(`The key didn't work yet. The usual causes:<br />• A secret's name has a small slip: they are <code>CLOUDFLARE_API_TOKEN</code> and <code>CLOUDFLARE_ACCOUNT_ID</code> (Part B, steps 8 and 11).<br />• The key is for a different Worker, or isn't set to <b>Editor</b> (steps 3 and 4).<br />• The Account ID was pasted where the key goes, or the other way round.<br />${actions}: its page says which.`, true);
      return false;
    }
    c.warn(`Not finished after 4 minutes. ${actions}.`, true);
    return false;
  }

  async function getJson(url, opts) {
    const res = await fetch(url, { cache: "no-store", ...opts });
    let body = null;
    try { body = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, ok: res.ok, body };
  }

  // Does Google Maps load with this key on this page? Google reports a bad
  // key through window.gm_authFailure.
  function testGoogleMaps(key) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (r) => { if (!done) { done = true; resolve(r); } };
      window.gm_authFailure = () => finish({ ok: false });
      window.__setupMapsCb = () => {
        try {
          const div = document.createElement("div");
          div.style.cssText = "width:10px;height:10px;position:absolute;left:-99px";
          document.body.appendChild(div);
          new google.maps.Map(div, { center: { lat: 0, lng: 0 }, zoom: 2 });
          setTimeout(() => finish({ ok: true }), 4000); // auth failures arrive within a few seconds
        } catch (e) { finish({ ok: false }); }
      };
      const s = document.createElement("script");
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=__setupMapsCb&loading=async`;
      s.onerror = () => finish({ ok: false, network: true });
      document.head.appendChild(s);
      setTimeout(() => finish({ ok: false, timeout: true }), 15000);
    });
  }

  // Step 6 checks everything; "Check this step" on step 5 (and the
  // by-hand page) runs only its part, as soon as the rider has done it.
  const STEP_PARTS = { 5: ["site", "settings", "worker", "storage", "device"] };
  async function runChecks(step) {
    const want = (k) => !step || STEP_PARTS[step].includes(k);
    LIST = step ? `checks-s${step}` : "checks";
    const done = $(step ? `done-s${step}` : "all-done");
    $(LIST).textContent = "";
    if (done) done.hidden = true;
    const w = where();
    let allGood = true;
    const fail = () => (allGood = false);

    // 1. Website
    if (want("site")) {
      const c1 = item("Your website is on");
      if (w.own) c1.ok(`Your map: ${siteBase(w)}`);
      else { c1.warn("Open this page on your own copy (step 1) for the full check."); fail(); }
    }

    // 5. settings.js on this site
    let worker = "";
    if (want("settings")) {
    const c5 = item("Website is connected to your Worker (step 5)");
    try {
      const txt = await (await fetch(`${SITE}settings.js?t=${Date.now()}`, { cache: "no-store" })).text();
      worker = (/workerUrl:\s*"([^"]*)"/.exec(txt) || [])[1] || "";
      if (!worker) { c5.bad('Not connected yet. If "Set up Ride Studio" (step 5) has its green check mark, wait a minute and check again. Otherwise run it.'); fail(); }
      else if (workerUrl() && worker.replace(/\/+$/, "") !== workerUrl()) { c5.warn(`settings.js has ${worker}, but step 4 says ${workerUrl()}. If you just ran step 5, wait a minute. Otherwise copy your settings again, save them on GitHub and run it again.`); fail(); }
      else c5.ok(worker);
    } catch (e) { c5.bad("Couldn't read settings.js on your site."); fail(); }
    }
    worker = (worker || workerUrl()).replace(/\/+$/, "");

    // 4. Worker
    const c4 = item("Your Cloudflare Worker answers");
    let cfg = null;
    if (!worker) { c4.bad("No Worker address yet. Paste it on step 4."); fail(); }
    else {
      try {
        const r = await getJson(`${worker}/config`);
        if (r.ok && r.body && "storage" in r.body) { cfg = r.body; c4.ok(); }
        else if (r.ok) { c4.bad(`The Worker answers, but doesn't have Ride Studio's code yet. Run "Set up Ride Studio" (step 5).`); fail(); }
        else { c4.bad(`The Worker answered with an error (${r.status}). Run "Set up Ride Studio" again (step 5).`); fail(); }
      } catch (e) { c4.bad("Can't reach Ride Studio's code at the Worker's address. Check the address (step 4), and that \"Set up Ride Studio\" (step 5) has its green check mark."); fail(); }
    }

    if (cfg) {
      if (want("storage")) {
      const cs = item("Storage is connected");
      if (cfg.storage) cs.ok(); else { cs.bad("Worker → Bindings → Add binding → KV namespace. Name it exactly RIDES and pick your 'rides' storage. Then Deploy."); fail(); }

      const cp = item("Admin password is set");
      if (cfg.adminPassword) cp.ok(); else { cp.bad("Worker → Settings → Runtime variables and secrets → + Add Variable → type Secret, name ADMIN_PASSWORD, value: your password. Then Deploy."); fail(); }
      }

      if (want("device")) {
      // Tracking device: SPOT (beta) if SPOT_FEED_ID is set, else Garmin
      if (cfg.device === "spot") {
        const cg = item("SPOT XML Feed answers (step 2, beta)");
        try {
          const r = await getJson(`${worker}/spot-check`);
          const b = r.body || {};
          if (b.ok && b.points) cg.ok(`SPOT feed found. Latest message: ${b.last ? new Date(b.last).toLocaleString() : "?"}. (Beta: tell us how it goes.)`);
          else if (b.ok) cg.warn("SPOT feed found, but it has no messages from the last 7 days. Turn on tracking on your SPOT for a while (or send an OK message) and check again.");
          else if (b.problem === "password") { cg.bad("Your SPOT feed is private. Add its password in Cloudflare as a Secret named SPOT_FEED_PASSWORD and Deploy."); fail(); }
          else if (b.problem === "unreachable") cg.warn("Couldn't reach SPOT just now. SPOT allows a check every few minutes; try again shortly.");
          else { cg.bad(`SPOT doesn't know that feed${b.detail ? ` ("${b.detail}")` : ""}. Copy the XML Feed ID again (step 2), fix SPOT_FEED_ID in Cloudflare and Deploy.`); fail(); }
        } catch (e) { cg.bad("Couldn't ask SPOT through your Worker. Try again in a few minutes."); fail(); }
        if (cfg.mapshareSet) cg.warn("MAPSHARE_ID is also set; SPOT_FEED_ID wins. Delete MAPSHARE_ID in Cloudflare if you track with SPOT.");
      } else {
        const cg = item("Garmin MapShare answers (step 2)");
        const msName = cfg.mapshareId || mapshareName(val("mapshare")) || "your MapShare"; // a private tracker doesn't show it
        if (!cfg.mapshareId && !cfg.mapshareSet) { cg.bad(isSpot() ? "SPOT_FEED_ID isn't set on your Worker (step 5)." : "MAPSHARE_ID isn't set on your Worker (step 5)."); fail(); }
        else {
          try {
            const r = await getJson(`${worker}/mapshare-check`);
            const b = r.body || {};
            if (b.ok && b.points) cg.ok(`MapShare "${msName}" found. Latest position: ${b.last ? new Date(b.last).toLocaleString() : "?"}.`);
            else if (b.ok) cg.warn(`MapShare "${msName}" found, but it has no positions yet. Turn on tracking on your device for a few minutes and check again.`);
            else if (b.problem === "password") { cg.bad("Your MapShare has a password. Either turn it off on explore.garmin.com (Social → MapShare), or add the same password in Cloudflare (Worker → Settings → Runtime variables and secrets → + Add Variable, type Secret) named MAPSHARE_PASSWORD and Deploy."); fail(); }
            else { cg.bad(`Garmin doesn't know "${msName}". Check the MapShare name (the part after share.garmin.com/) and that MapShare is On. Fix MAPSHARE_ID in Cloudflare and Deploy.`); fail(); }
          } catch (e) { cg.bad("Couldn't ask Garmin through your Worker. Try again in a minute."); fail(); }
        }
      }

      }
      if (!step) {
      // Maps
      const cm = item(cfg.googleMapsKey ? "Google Maps works on your site (step 3)" : "Map: free map (OpenStreetMap)");
      if (!cfg.googleMapsKey) cm.ok("No Google Maps key is set, so Ride Studio uses the free map.");
      else if (!w.own) cm.warn("Open this page on your own copy to test the Google Maps key (Google only allows it on your site).");
      else {
        const r = await testGoogleMaps(cfg.googleMapsKey);
        if (r.ok) cm.ok();
        else { cm.bad(`Google refused the key on this site. In Google Cloud → Credentials → your key: Websites must include https://${w.user}.github.io/* ; API restrictions must include Maps JavaScript API; Maps JavaScript API must be enabled; and a billing account must be linked. Changes can take 5 minutes.`); fail(); }
      }

      // Photos: a Google Drive folder (needs the Google key) or an iCloud Shared Album (beta, no key)
      const key = cfg.googleDriveKey || cfg.googleMapsKey;
      const link = $("folder") ? $("folder").value : "";
      const folder = (/folders\/([A-Za-z0-9_-]{10,})/.exec(link) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(link) || [])[1];
      const album = (/photos\.icloud\.com\/shared\/album\/([A-Za-z0-9_-]{6,120})/i.exec(link) || /icloud\.com\/sharedalbum\/(?:[a-z-]+\/)?#([A-Za-z0-9]{6,120})/i.exec(link) || [])[1];
      if (album) {
        const ci = item("Photos from an iCloud Shared Album (step 7, beta)");
        try {
          const b = (await getJson(`${worker}/icloud-check/${album}`)).body || {};
          if (b.ok) ci.ok(`Album${b.name ? ` "${b.name}"` : ""} found: ${b.count} photo${b.count === 1 ? "" : "s"} and videos. (Beta: Google Drive is preferred and tested.)`);
          else if (b.problem === "not-public") { ci.bad("This album isn't open to anyone with the link: in Photos, the album → ⋯ → Manage Shared Album → Sharing Options → Anyone with the link (or Public Website on older versions)."); fail(); }
          else if (b.problem === "unreachable") ci.warn("Couldn't reach iCloud just now. Try again in a minute.");
          else if (b.problem) { ci.bad("iCloud doesn't know that album. Copy its link again (step 7)."); fail(); }
          else ci.warn("Your Worker doesn't know iCloud albums yet: tap <b>Update</b> in Base Camp.");
        } catch (e) { ci.warn("Couldn't ask iCloud through your Worker. Try again in a minute."); }
      }
      const cd = item(album ? "Google Drive photos (optional with iCloud)" : "Photos from Google Drive (steps 3 and 7)");
      if (!key) {
        if (album) cd.ok("Not needed: your photos come from iCloud.");
        else cd.warn("No Google key set, so Google Drive photos are off. Fine if you don't want photos, or if you'll use an iCloud Shared Album (step 7). For Drive: do step 3, then add the key in Cloudflare as GOOGLE_DRIVE_KEY and Deploy.");
      }
      else if (!folder) cd.ok(album ? "Google key is set too: you can also use Drive folders." : "Google key is set. Paste a Drive folder (or iCloud album) link above to test photos (optional).");
      else {
        try {
          const q = new URLSearchParams({ q: `'${folder}' in parents and trashed = false`, fields: "files(id)", pageSize: "50", key });
          const r = await getJson(`https://www.googleapis.com/drive/v3/files?${q}`);
          if (r.ok) {
            const n = (r.body.files || []).length;
            cd.ok(n ? `Folder works (${n}${n === 50 ? "+" : ""} files found).` : "Folder works but is empty, or isn't shared. Share → General access: Anyone with the link.");
          } else if (r.status === 403) { cd.bad(`Google refused the key for Drive. In Google Cloud: enable Google Drive API; the key's Websites must include https://${w.user || "YOUR-GITHUB-NAME"}.github.io/* ; and its API restrictions must include Google Drive API.`); fail(); }
          else if (r.status === 404) { cd.bad("That folder wasn't found. In Drive: Share → General access: Anyone with the link → Copy link, and paste it again."); fail(); }
          else { cd.bad(`Google answered ${r.status}. Check the folder link and the key.`); fail(); }
        } catch (e) { cd.bad("Couldn't reach Google Drive."); fail(); }
      }

      // Password (only if typed)
      const pw = $("pw") ? $("pw").value : "";
      const ca = item("Base Camp sign-in");
      if (!pw) ca.warn("Type your admin password above to test it (optional).");
      else {
        try {
          const r = await getJson(`${worker}/admin/check`, { headers: { Authorization: `Bearer ${pw}` } });
          if (r.ok) ca.ok("Password accepted.");
          else if (r.status === 401) { ca.bad("Wrong password. It must match ADMIN_PASSWORD in Cloudflare exactly (capitals count)."); fail(); }
          else { ca.bad(`The Worker answered ${r.status}.`); fail(); }
        } catch (e) { ca.bad("Couldn't reach the Worker."); fail(); }
      }
      // Recorded tracks by themselves (beta, optional): only shown once being set up.
      let auto = null;
      if ((cfg.garminConnect || cfg.rwgps === "ready") && pw) {
        try { const r = await getJson(`${worker}/admin/autotrack`, { headers: { Authorization: `Bearer ${pw}` } }); if (r.ok) auto = r.body; } catch (e) { /* below */ }
      }
      if (cfg.garminConnect) {
        const gi = item("Garmin Connect (optional, beta)");
        const g = auto?.garmin;
        if (pw && g) {
          let err = g.error;
          if (!g.checked && !err) {
            try { const r = await getJson(`${worker}/admin/autotrack/garmin/check`, { method: "POST", headers: { Authorization: `Bearer ${pw}` } }); err = r.ok ? r.body?.garmin?.error : r.body?.error || `check failed (${r.status})`; } catch (e) { err = e.message; }
          }
          if (err) gi.bad(err); else gi.ok("Key works. Finished rides are added by themselves.");
        } else gi.ok("Key is set." + (pw ? "" : " (Type your admin password above to test it.)"));
      }
      if (cfg.rwgps === "partial") {
        item("Ride with GPS (optional, beta)").warn(`Almost: add ${(cfg.rwgpsMissing || []).join(", ")} to the Worker (see "Recorded tracks by themselves" in the guide's Optional pages), then Deploy.`);
      } else if (cfg.rwgps === "ready") {
        const cr = item("Ride with GPS (optional, beta)");
        const st = auto?.rwgps;
        if (st?.connected) cr.ok(`Connected${st.name ? ` as ${st.name}` : ""}. Finished rides are added by themselves.`);
        else cr.warn("Settings are in. Last step: Ride Studio → Workshop → pick a ride → Edit this ride → Recorded tracks → Connect Ride with GPS." + (pw ? "" : " (Type your admin password above to see whether it's connected.)"));
      }
      }
    } else allGood = false;

    if (done) {
      done.hidden = !allGood;
      if (allGood && !step) done.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  // ---------- "Ask an AI" ----------

  const STEP_NAMES = {
    2: "My tracking device: Garmin MapShare (turning MapShare on and public, finding my MapShare name) or SPOT (creating a public XML Feed and copying its Feed ID)",
    3: "Google Cloud: making a project and an API key, enabling APIs, restricting the key to my website",
    4: "Cloudflare: creating an empty Worker (Start with Hello World), copying its workers.dev address, making a Workers KV namespace called rides, and copying its ID (tap KV at the top left of the new namespace's page to get back to the list; on a phone the list cuts the ID short, but tap and hold copies all of it)",
    5: "Letting GitHub finish the setup. A: a Cloudflare Account API token (Start from scratch; Edit policy: the Entire Account menu changed to Specified Workers, my Worker; Individual Workers: Editor), saved in my GitHub repository as the Actions secret CLOUDFLARE_API_TOKEN, with my Account ID as CLOUDFLARE_ACCOUNT_ID. B: a GitHub fine-grained token (made in my account settings, labelled Base Camp, with an expiration date) for my Ride Studio repository with Actions: Read and write, then saved as the Actions secret RIDE_STUDIO_TOKEN (a secret has no expiration date). Help me keep making a token and saving it as a secret apart. A secret named wrongly is added again and the wrong one deleted. C: the secrets ADMIN_PASSWORD (a password I make up) and RIDE_STUDIO_SETTINGS (text copied from the guide). D: running the workflow Set up Ride Studio. On a phone, GitHub's New repository secret form is at the very bottom of its page. Remind me to paste each copied value before copying the next thing",
    6: "Running the setup checks",
    9: "One-tap maps and updates. Part A: a GitHub fine-grained personal access token for my Ride Studio repository with Actions: Read and write, added to my Cloudflare Worker as the secret GITHUB_TOKEN. Part B: a Cloudflare Account API token (Start from scratch; Edit policy: the Entire Account menu changed to Specified Workers, my Worker; Individual Workers: Editor), saved in my GitHub repository as the Actions secret CLOUDFLARE_API_TOKEN, with my Cloudflare Account ID as CLOUDFLARE_ACCOUNT_ID. Older copies also add the file .github/workflows/update-worker.yml. On a phone, GitHub's New repository secret form is at the very bottom of its page. Remind me to paste each copied value before copying the next thing",
    10: "A private map (optional): Private in Base Camp with a viewer password; optionally MAPSHARE_PASSWORD as a Cloudflare Worker secret, and TRACKER_VIEW_PASSWORD as a GitHub Actions repository secret for offline map builds",
    11: "Google's map in the planner (optional): enabling Map Tiles API in Google Cloud, ticking it in my API key's API restrictions, and making sure the key's Websites restriction includes https://MY-GITHUB-NAME.github.io/*",
    12: "Choosing optional extras for Ride Studio (recorded tracks from Garmin Connect or Ride with GPS, a private map, Google's map in the planner, a photo album for a ride)",
    13: "A photo album for a ride (optional): either a Google Drive folder shared as Anyone with the link: Viewer (my Worker reads it with the Google key in GOOGLE_DRIVE_KEY or GOOGLE_MAPS_KEY, which needs Google Drive API enabled and allowed), or an iCloud Shared Album open to anyone with the link (Public Website on older iPhones); then pasting the link into the ride's Photo folder in Base Camp",
    14: "Setting up by hand. Cloudflare: creating a Worker, pasting code, making a KV namespace, adding a binding called RIDES, and adding variables and a secret. GitHub: editing the file site/settings.js in my repository and committing the change",
    15: "The guide's How to page, for a Ride Studio that's already set up and running. The job I'm on: HOWTO_JOB",
    8: "Recorded tracks by themselves (optional): either a Garmin Connect Personal API key (connect.garmin.com/app/settings/personalApiToken) added to my Cloudflare Worker as the secret GARMIN_CONNECT_KEY, or Ride with GPS (a Ride with GPS API client with a redirect URI and webhook URL; RWGPS_API_KEY, RWGPS_CLIENT_ID as text and RWGPS_CLIENT_SECRET, RWGPS_API_SECRET as secrets; then Connect on Base Camp)",
  };

  function aiPrompt(step) {
    const checks = [...document.querySelectorAll("#checks > li, #tiles-result > li, #album-result > li, [id^=checks-] > li")].map((li) => li.innerText.replace(/\n+/g, " — ")).join("\n");
    return `I'm setting up a personal bike-ride tracking website from a template, and I'm not very technical. Please guide me one click at a time.

The setup uses: a GitHub repository with GitHub Pages turned on (the website), a Cloudflare Worker with a Workers KV namespace (the backend), ${isSpot() ? "a SPOT satellite tracker's XML Feed (my GPS positions)" : "Garmin MapShare (my GPS positions)"}, ${mapsChoice() === "google" ? "a Google Cloud API key for Google Maps and Google Drive" : "a free OpenStreetMap map, and a Google Cloud API key for Google Drive photos"}.

I'm on this step: ${(STEP_NAMES[step] || "setup").replace("HOWTO_JOB", document.querySelector(".how:not([hidden]) h1")?.textContent.trim() || "")}.
${checks ? `\nThe setup page's checks say:\n${checks}\n` : ""}
I'll attach a screenshot of what I see. What exactly should I click or type next? (Don't ask me for passwords or keys; I'll type those myself.)`;
  }

  // ---------- change a service (setup.html#change) ----------
  // For a tracker that's already running: show what it uses now (from the
  // Worker's /config) and only the steps to switch one part.

  const CF = "Cloudflare → your Worker → <b>Settings</b> → <b>Variables and Secrets</b>";
  const v = (name, type) => `<code>${name}</code>${type ? ` (${type})` : ""}`;
  let chCfg = null;

  function enterChange() {
    const w = workerUrl();
    $("ch-ask").hidden = !!w;
    if (w) chLoad(w);
    else $("ch-msg").textContent = "Type your Worker address (it's in your site's settings.js, or on Cloudflare's Workers page).";
  }
  // A link in a recipe to a setup step: that step's page, set up for the
  // choice (SPOT, Google Maps, Ride with GPS…).
  function goStep(id) {
    const [file, hash] = (PAGE_OF[id] || `${id}.html`).split("#");
    location.href = file + location.search + (hash ? `#${hash}` : "");
  }

  async function chLoad(w) {
    $("ch-msg").className = "hint";
    $("ch-msg").textContent = "Reading your setup…";
    try {
      const r = await getJson(`${w}/config`);
      if (!r.ok || !r.body) throw new Error();
      chCfg = r.body;
    } catch (e) {
      $("ch-msg").className = "hint bad";
      $("ch-msg").textContent = "Couldn't reach that Worker. Check the address (it ends in .workers.dev).";
      $("ch-ask").hidden = false;
      return;
    }
    const c = chCfg;
    $("ch-msg").textContent = "";
    $("ch-now").hidden = false;
    $("ch-dev").textContent = c.device === "spot" ? "SPOT (beta)" : `Garmin MapShare${c.mapshareId ? ` (${c.mapshareId})` : c.mapshareSet ? "" : ": not set"}`;
    $("ch-map").textContent = c.googleMapsKey ? "Google Maps" : "Free map";
    $("ch-ph").textContent = `Chosen per ride in Base Camp${c.googleMapsKey || c.googleDriveKey ? " (Google key set, so Drive works)" : " (no Google key: iCloud only)"}`;
    const at = [c.garminConnect && "Garmin Connect", c.rwgps === "ready" && "Ride with GPS", c.rwgps === "partial" && "Ride with GPS (half set up)"].filter(Boolean);
    $("ch-at").textContent = at.length ? at.join(" and ") : "Off";
    chRecipe();
  }

  function chRecipe() {
    const c = chCfg || {};
    const out = [];
    const dev = $("ch-dev-to").value, map = $("ch-map-to").value, ph = $("ch-ph-to").value, at = $("ch-at-to").value;
    if (dev === "spot") out.push(`<h3>Tracking device → SPOT</h3><ol>
      <li>In your SPOT account: <b>Settings &amp; Billing</b> → <b>XML Feed</b> → create a feed (public, all message types) and copy its Feed ID. <a href="device.html" data-go="s2" data-device="spot">Details in step 2</a>.</li>
      <li>${CF}: add ${v("SPOT_FEED_ID", "Text")}; if the feed has a password, ${v("SPOT_FEED_PASSWORD", "Secret")}. <span class="remove">Delete</span> ${v("MAPSHARE_ID")} and ${v("MAPSHARE_PASSWORD")} if they're there.</li>
      <li>Same Worker → <b>Settings</b> → <b>Trigger events</b> → <b>+ Add</b> → <b>Cron Triggers</b> → hourly (SPOT only keeps 7 days).</li>
      <li><b>Deploy</b>.</li>
      <li>Optional: redo <a href="by-hand.html#website" data-go="s5" data-device="spot">the website\'s settings file</a> so your map stops showing a Garmin MapShare backup link.</li></ol>
      <p class="hint">Switch between rides, not during one: a ride's live track comes from the device that's set up while it runs.</p>`);
    if (dev === "garmin") out.push(`<h3>Tracking device → Garmin inReach</h3><ol>
      <li>Turn MapShare on at explore.garmin.com (no MapShare password) and note your MapShare name. <a href="device.html" data-go="s2" data-device="garmin">Details in step 2</a>.</li>
      <li>${CF}: add ${v("MAPSHARE_ID", "Text")}. <span class="remove">Delete</span> ${v("SPOT_FEED_ID")} and ${v("SPOT_FEED_PASSWORD")} (while a SPOT feed is set, the Worker follows the SPOT).</li>
      <li><b>Deploy</b>. The hourly Cron Trigger can stay: it also checks for recorded tracks.</li>
      <li>Redo <a href="by-hand.html#website" data-go="s5" data-device="garmin">the website\'s settings file</a> so your map shows the Garmin MapShare backup link.</li></ol>
      <p class="hint">Switch between rides, not during one.</p>`);
    if (map === "google") out.push(`<h3>Map → Google Maps</h3><ol>
      <li>Make a Google Cloud key for Google Maps (Google asks for a card). <a href="map.html" data-go="s3" data-maps="google">Step 3, Google option</a> lists the APIs to turn on and the website restriction.</li>
      <li>${CF}: add ${v("GOOGLE_MAPS_KEY", "Text")}. It also reads Drive photos, so ${v("GOOGLE_DRIVE_KEY")} can be deleted if you only made one key.</li>
      <li><b>Deploy</b>. Your map switches to Google the next time it's opened.</li></ol>`);
    if (map === "free") out.push(`<h3>Map → free map</h3><ol>
      <li>${CF}: <span class="remove">delete</span> ${v("GOOGLE_MAPS_KEY")}.${c.googleMapsKey ? ` If your photos come from Google Drive, first add ${v("GOOGLE_DRIVE_KEY", "Text")} with the same key, so Drive photos keep working.` : ""}</li>
      <li><b>Deploy</b>. Optional: in Google Cloud you can turn off the Maps APIs, or keep them for later.</li></ol>`);
    if (ph === "drive") out.push(`<h3>Photos → Google Drive folder</h3><ol>
      ${c.googleMapsKey || c.googleDriveKey ? "" : `<li>Make a Google key for Drive (no card needed): <a href="map.html" data-go="s3" data-maps="free">step 3</a>. Then ${CF}: add ${v("GOOGLE_DRIVE_KEY", "Text")} and <b>Deploy</b>.</li>`}
      <li>Make a Google Drive folder shared with <b>Anyone with the link</b> (<a href="first-ride.html" data-go="s7">step 7</a>).</li>
      <li><b class="bc">Base Camp</b> → the ride → <b>Photo folder</b>: paste the folder's link, <b>Save</b>. Each ride can have its own.</li></ol>`);
    if (ph === "icloud") out.push(`<h3>Photos → iCloud Shared Album (beta)</h3><ol>
      <li>In Photos: the album → <b>⋯</b> → <b>Manage Shared Album</b> → <b>Sharing Options</b> → <b>Anyone with the link</b> → <b>Copy Album Link</b> (older iPhones: People → Public Website). <a href="first-ride.html" data-go="s7">Details in step 7</a>.</li>
      <li><b class="bc">Base Camp</b> → the ride → <b>Photo folder</b>: paste the album link, <b>Save</b>. Nothing to change in Cloudflare.</li></ol>`);
    const rw = c.rwgps && c.rwgps !== "off";
    if (at === "garmin") out.push(`<h3>Recorded tracks → Garmin Connect</h3><ol>
      <li>Garmin Connect (on a computer) → Settings → <b>Personal API</b> → <b>Create Key</b>; copy it. <a href="recorded-tracks.html" data-go="autotrack" data-autosrc="garmin">Details</a>.</li>
      <li>${CF}: add ${v("GARMIN_CONNECT_KEY", "Secret")}. Paste the key into the Value box before copying the name.${rw ? ` To stop Ride with GPS: <b class="bc">Base Camp</b> → a ride → <b>Disconnect Ride with GPS</b>, then <span class="remove">delete</span> ${v("RWGPS_API_KEY")}, ${v("RWGPS_CLIENT_ID")}, ${v("RWGPS_CLIENT_SECRET")}, ${v("RWGPS_API_SECRET")}. (Keeping both is fine too: the same ride just arrives twice and replaces itself.)` : ""}</li>
      <li><b>Deploy</b>, then open <b class="bc">Base Camp</b>: it checks Garmin and adds rides from the last 30 days.</li></ol>`);
    if (at === "rwgps") out.push(`<h3>Recorded tracks → Ride with GPS</h3><ol>
      <li>Ride with GPS account, Garmin Connect → Connected Apps → Ride with GPS, and your own API client: <a href="recorded-tracks.html" data-go="autotrack" data-autosrc="rwgps">the Ride with GPS steps</a> (four values into Cloudflare).</li>
      ${c.garminConnect ? `<li>${CF}: <span class="remove">delete</span> ${v("GARMIN_CONNECT_KEY")} (or keep it; the same ride just arrives twice and replaces itself).</li>` : ""}
      <li><b>Deploy</b>, then <b class="bc">Base Camp</b> → a ride → <b>Connect Ride with GPS</b>.</li></ol>`);
    if (at === "off") out.push(`<h3>Recorded tracks → off</h3><ol>
      ${rw ? `<li><b class="bc">Base Camp</b> → a ride → <b>Disconnect Ride with GPS</b>.</li>` : ""}
      <li>${CF}: <span class="remove">delete</span> ${[c.garminConnect && v("GARMIN_CONNECT_KEY"), rw && `${v("RWGPS_API_KEY")}, ${v("RWGPS_CLIENT_ID")}, ${v("RWGPS_CLIENT_SECRET")}, ${v("RWGPS_API_SECRET")}`].filter(Boolean).join(", ") || "nothing: it's already off"}, then <b>Deploy</b>. Tracks already added stay.</li></ol>`);
    const box = $("ch-recipe");
    box.innerHTML = out.length ? out.join("") + `<p><button id="ch-check" type="button" class="primary">Check everything</button> <span class="hint">runs the setup checks on your Ride Studio (step 6)</span></p>` : (chCfg ? `<p class="hint">Pick what to change in the right-hand column.</p>` : "");
  }

  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-go]");
    if (a) {
      e.preventDefault();
      if (a.dataset.device) saved.device = a.dataset.device;
      if (a.dataset.autosrc) saved.autosrc = a.dataset.autosrc;
      if (a.dataset.maps) saved.maps = a.dataset.maps;
      try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (err) { /* private window */ }
      goStep(a.dataset.go);
      return;
    }
    if (e.target.id === "ch-check") { try { sessionStorage.setItem("guide.autocheck", "1"); } catch (err) { /* fine */ } location.href = `check.html${location.search}`; }
    if (e.target.id === "ch-load") {
      saved.worker = $("ch-worker").value.trim();
      try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (err) { /* private window */ }
      refresh();
      chLoad(workerUrl());
    }
  });
  ["ch-dev-to", "ch-map-to", "ch-ph-to", "ch-at-to"].forEach((id) => document.addEventListener("change", (e) => { if (e.target.id === id) chRecipe(); }));


  // ---------- start ----------

  document.addEventListener("DOMContentLoaded", () => {
    FIELDS.forEach((f) => { if ($(f) && saved[f]) $(f).value = saved[f]; });
    // SPOT riders have no Garmin Connect: start them on Ride with GPS.
    if (!saved.autosrc && saved.device === "spot" && $("autosrc")) $("autosrc").value = "rwgps";
    if (saved.maps) { const r = document.querySelector(`input[name="maps"][value="${saved.maps}"]`); if (r) r.checked = true; }
    if (!saved.worker && window.TRACKER_SETTINGS?.workerUrl) { saved.worker = window.TRACKER_SETTINGS.workerUrl; if ($("worker")) $("worker").value = saved.worker; }
    // From Base Camp's "Switch a device or service" link on another site: ?worker=…
    const qw = new URLSearchParams(location.search).get("worker");
    if (qw) { saved.worker = qw; if ($("worker")) $("worker").value = qw; }
    FIELDS.forEach((f) => { $(f)?.addEventListener("input", refresh); $(f)?.addEventListener("change", refresh); });
    document.querySelectorAll('input[name="maps"]').forEach((r) => r.addEventListener("change", refresh));
    document.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.copy) copy(b.dataset.copy);
      else if (b.dataset.copyFrom) copy($(b.dataset.copyFrom).textContent.trim() + (b.dataset.copyFrom === "settings-out" ? "\n" : ""));
      else if (b.classList.contains("ai")) copy(aiPrompt(b.dataset.step)).then(() => toast("Copied: paste it into Claude or ChatGPT with a screenshot"));
    });
    $("copy-worker")?.addEventListener("click", async () => {
      try {
        const code = await (await fetch(`${SITE}../worker/worker.js?t=${Date.now()}`, { cache: "no-store" })).text();
        if (!/export default/.test(code)) throw new Error("not the Worker");
        await copy(code);
        $("worker-size").textContent = `(${code.split("\n").length.toLocaleString()} lines copied)`;
      } catch (e) {
        toast("Couldn't load the Worker code. Open this guide on your own copy (step 1).");
      }
    });
    // From Base Camp's "Finish the update": open the existing rider's order and Part C.
    // One-tap maps and updates: by one tap or by hand. A link to a part of the
    // one-tap steps always shows them.
    const updates = (how) => {
      const r = document.querySelector(`input[name="updhow"][value="${how}"]`);
      if (!r) return;
      r.checked = true;
      document.body.classList.toggle("up-hand-on", how === "hand");
    };
    document.querySelectorAll('input[name="updhow"]').forEach((r) => {
      r.addEventListener("change", () => updates(r.value));
      r.closest(".opt").addEventListener("click", () => updates(r.value));
    });
    updates(document.querySelector('input[name="updhow"]:checked')?.value); // a browser may restore the last pick
    const openParts = () => {
      if (location.hash) updates("tap");
      const id = location.hash.slice(1), parts = id === "update" ? ["update", "older-copy"] : id === "older-copy" ? [id] : [];
      if (!$("older-copy") || !parts.length) return;
      parts.forEach((p) => { $(p).open = true; });
      $(id).scrollIntoView();
    };
    openParts();
    addEventListener("hashchange", openParts);
    $("copy-uw")?.addEventListener("click", async () => {
      try {
        const file = await (await fetch(`${SITE}guide/update-worker.yml.txt`, { cache: "no-store" })).text();
        if (!/^name: Update Worker$/m.test(file)) throw new Error("not the file");
        await copy(file);
      } catch (e) { toast("Couldn't load the file. Check your signal and try again."); }
    });
    $("run-check")?.addEventListener("click", () => runChecks());
    $("check-tiles")?.addEventListener("click", () => checkTiles());
    $("check-s2")?.addEventListener("click", () => checkDevice());
    $("check-s4")?.addEventListener("click", () => checkCloudflare());
    $("check-s5")?.addEventListener("click", () => runChecks(5));
    $("check-token")?.addEventListener("click", () => checkToken());
    $("token-again")?.addEventListener("click", () => autoToken(true));
    autoToken();
    document.querySelectorAll('input[name="albumhow"]').forEach((r) => r.addEventListener("change", () => albumHow(r.value)));
    $("check-album")?.addEventListener("click", () => checkAlbum());
    refresh();
    if ($("change")) enterChange();
    // From Switch a device or service's "Check everything".
    let auto = null;
    try { auto = sessionStorage.getItem("guide.autocheck"); sessionStorage.removeItem("guide.autocheck"); } catch (e) { /* fine */ }
    if (auto && $("run-check")) runChecks();
  });
})();
