/**
 * admin.js — ride Base Camp (site/admin.html). Phone first.
 *
 * Talks to the backend Worker with the admin password. Route and status
 * changes save immediately; name, date, photo folder and note use Save.
 * Route files are parsed and simplified here (geo.js) before upload.
 */
{
  // Google key and Worker address come from settings.js + the Worker (boot.js).
  const LEGACY_DRIVE_FOLDER_ID = "";
  const $ = (id) => document.getElementById(id);

  const state = { api: "", pw: "", rides: [], ride: null, legacy: [], dirty: false };

  // ---------- storage (best effort) ----------
  const store = {
    get(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };

  // ---------- API ----------
  async function api(method, path, body, query) {
    const url = `${state.api}${path}${query ? "?" + new URLSearchParams(query) : ""}`;
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${state.pw}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw Object.assign(new Error(data?.error || `Request failed (${res.status})`), { status: res.status });
    return data;
  }

  function toast(msg, bad) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.toggle("bad", !!bad);
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (t.hidden = true), bad ? 6000 : 2500);
  }

  function show(view) {
    ["login", "list", "ride"].forEach((v) => ($(`view-${v}`).hidden = v !== view));
    $("savebar").hidden = view !== "ride";
    window.scrollTo(0, 0);
  }

  async function busy(btn, fn) {
    const old = btn && btn.textContent;
    if (btn) { btn.disabled = true; btn.textContent = "Working…"; }
    try { return await fn(); }
    catch (e) { toast(e.message, true); }
    finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
  }

  // ---------- helpers ----------
  function statusOf(r) {
    if (r.archived) return "archived";
    if (r.startUtc && Date.parse(r.startUtc) <= Date.now()) return "live";
    return "planned";
  }
  const STATUS_NAME = { live: "Live", planned: "Planned", archived: "Archived" };

  function pill(status) {
    const s = document.createElement("span");
    s.className = `pill ${status}`;
    s.textContent = STATUS_NAME[status];
    return s;
  }

  function folderIdFrom(text) {
    const t = (text || "").trim();
    if (!t) return "";
    // iCloud Shared Album (beta): https://photos.icloud.com/shared/album/<token> (iOS 26+)
    // or the older https://www.icloud.com/sharedalbum/#<token>
    const ic = /photos\.icloud\.com\/shared\/album\/([A-Za-z0-9_-]{6,120})/i.exec(t)
      || /icloud\.com\/sharedalbum\/(?:[a-z-]+\/)?#([A-Za-z0-9]{6,120})/i.exec(t)
      || /^icloud-([A-Za-z0-9_-]{6,120})$/.exec(t);
    if (ic) return `icloud-${ic[1]}`;
    const m = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(t) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(t);
    if (m) return m[1];
    return /^[A-Za-z0-9_-]{10,130}$/.test(t) ? t : null;
  }

  function folderLink(id) {
    if (id && id.startsWith("icloud-")) return `https://www.icloud.com/sharedalbum/#${id.slice(7)}`;
    return id ? `https://drive.google.com/drive/folders/${id}` : "";
  }

  // Timezone for the ride's start: the chosen start (route + end), else the
  // first main route's first point.
  function rideTimezone(ride) {
    const chosen = ride.start && (ride.routes || []).find((r) => r.id === ride.start.route && r.role === "main");
    const main = chosen || (ride.routes || []).find((r) => r.role === "main") || (ride.routes || [])[0];
    const pt = chosen && ride.start.reverse && main.lastPoint ? main.lastPoint : main?.firstPoint;
    if (pt) return { tz: Geo.tzAt(pt[0], pt[1]), fromRoute: true, routeName: main.name };
    return { tz: Intl.DateTimeFormat().resolvedOptions().timeZone, fromRoute: false };
  }

  function startUtcFor(dateStr, ride) {
    if (!dateStr) return null;
    const [y, m, d] = dateStr.split("-").map(Number);
    return new Date(Geo.zonedToUtc([y, m, d, 0, 0, 0], rideTimezone(ride).tz)).toISOString();
  }

  function fmtDate(utc, tz) {
    if (!utc) return "no start date";
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(utc));
  }

  // ---------- sign in ----------
  async function boot() {
    const cfg = await window.trackerReady;
    state.legacy = [];
    state.api = (store.get("admin.api") || cfg.workerUrl || "").replace(/\/$/, "");
    state.pw = store.get("admin.pw");
    $("login-url").value = state.api;
    if (state.api && state.pw) {
      try {
        await api("GET", "/admin/check");
        // From the Workshop: straight to the ride editor (or a blank one).
        const want = /^#ride=([a-z0-9-]+)$/.exec(location.hash);
        if (fromWorkshop && want) return openRide(want[1]);
        if (toTracks && want) return openTracks(want[1]);
        if (fromWorkshop && location.hash === "#new") return openNewRide();
        return openList();
      } catch (e) { $("login-msg").textContent = e.message; }
    }
    show("login");
  }

  // From Studio's "Needs you": the ride's recorded tracks, where waiting rides are added.
  const toTracks = new URLSearchParams(location.search).get("to") === "tracks";
  async function openTracks(id) {
    await openRide(id);
    $("tracks").scrollIntoView({ block: "start" });
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    state.api = $("login-url").value.trim().replace(/\/$/, "");
    state.pw = $("login-pw").value;
    const msg = $("login-msg");
    msg.className = "hint";
    msg.textContent = "Checking…";
    try {
      await api("GET", "/admin/check");
      store.set("admin.api", state.api);
      store.set("admin.pw", state.pw);
      msg.textContent = "";
      const want = toTracks && /^#ride=([a-z0-9-]+)$/.exec(location.hash);
      if (want) await openTracks(want[1]); else openList();
      atOnOpen();
    } catch (err) {
      msg.className = "hint bad";
      msg.textContent = err.message === "Failed to fetch" ? "Can't reach that address." : err.message;
    }
  });

  $("btn-logout").addEventListener("click", () => {
    store.del("admin.pw");
    state.pw = "";
    $("login-pw").value = "";
    show("login");
  });

  // ---------- private map (viewer password) ----------
  let privOn = false;
  async function renderPrivacy() {
    const msg = $("priv-msg");
    try {
      privOn = !!(await api("GET", "/admin/viewer")).private;
    } catch (e) {
      $("privacy").hidden = true; // an older Worker without this setting
      return;
    }
    $("privacy").hidden = false;
    $("priv-on").checked = privOn;
    $("priv-box").hidden = !privOn;
    $("priv-save").textContent = privOn ? "Change password" : "Make private";
    msg.className = "hint";
    const spot = window.TRACKER_BOOT?.device === "spot";
    msg.textContent = privOn
      ? spot
        ? "🔒 Private. Your map asks for the password. Your SPOT XML Feed is separate: if it's public, someone with its Feed ID can still see where you are."
        : "🔒 Private. Your map asks for the password. If your MapShare page has no password, it still shows where you are: add one at explore.garmin.com (Social → MapShare) and put the same password in Cloudflare (Worker → Settings → Runtime variables and secrets → + Add Variable, type Secret) named MAPSHARE_PASSWORD, then Deploy."
      : "Public: anyone with the link can see your map.";
  }
  $("priv-on").addEventListener("change", async () => {
    if ($("priv-on").checked) {
      $("priv-box").hidden = false;
      $("priv-save").textContent = "Make private";
      $("priv-msg").textContent = "Type a password, then press Make private.";
      $("priv-pw").focus();
      return;
    }
    if (!privOn) { $("priv-box").hidden = true; return renderPrivacy(); }
    if (!confirm("Make your map public again? Anyone with the link will be able to see it.")) { $("priv-on").checked = true; return; }
    await busy(null, async () => {
      await api("PUT", "/admin/viewer", { password: null });
      $("priv-pw").value = "";
      toast("Your map is public again");
    });
    renderPrivacy();
  });
  $("priv-save").addEventListener("click", () => busy($("priv-save"), async () => {
    const pw = $("priv-pw").value.trim();
    if (pw.length < 4) throw new Error("Use at least 4 characters");
    await api("PUT", "/admin/viewer", { password: pw });
    try { localStorage.setItem("tracker.viewKey", pw); } catch (e) { /* this device */ }
    toast(privOn ? "Password changed" : "Your map is now private");
  }).then(renderPrivacy));


  // ---------- keys that run out soon (js/key-dates.js) ----------
  // A note at the top 30 days before, and again 5 days before. GitHub's date
  // comes from GitHub; the others are typed on How to. No dates: nothing shown.
  let keysChecked = false;
  async function checkKeys() {
    if (keysChecked) return;
    keysChecked = true;
    const info = await KeyDates.load({ api: state.api, pw: state.pw, repo: /\.github\.io$/i.test(location.hostname) ? `${location.hostname.split(".")[0]}/${location.pathname.split("/").filter(Boolean)[0] || ""}` : "" });
    const el = $("token-note");
    const draw = () => {
      const items = KeyDates.due(info);
      el.hidden = !items.length;
      el.innerHTML = items.map((x, i) => `<div class="key-due"><b>${x.text}.</b>
        ${x.key === "github" && x.left < 0 ? "Until it's renewed, updates and the planner's Build maps now start on GitHub instead." : x.canHide ? "Renew it any time before then." : ""}
        <p><a href="${x.link}">How to renew it</a>${x.canHide ? `<button type="button" class="back" data-hide="${i}">Remind me 5 days before</button>` : ""}</p></div>`).join("");
      el.querySelectorAll("[data-hide]").forEach((b) => b.addEventListener("click", () => { KeyDates.hide(items[b.dataset.hide]); draw(); }));
    };
    draw();
    // The same dates under Cloudflare and GitHub in Your accounts (the ? is in js/qtip.js).
    // Not known (no answer, or a Worker from before key dates): no line.
    document.querySelectorAll(".acct-key").forEach((row) => {
      const key = row.dataset.key, date = info.dates[key], n = date ? KeyDates.left(date) : null;
      const how = `guide/how-to.html#${KeyDates.KEYS[key].job}`;
      row.innerHTML = date
        ? `<span class="acct-date${n < 0 ? " bad" : n <= KeyDates.FIRST ? " soon" : ""}">Key ${n < 0 ? "ran" : "runs"} out ${KeyDates.show(date)}</span>`
        : key === "cloudflare" && !info.old && !info.failed ? `<span class="acct-date"><a href="${how}">Add your key's end date</a></span>` : "";
    });
  }
  // Back from How to with a new date: the browser may show the page as it was left.
  addEventListener("pageshow", (e) => { if (e.persisted && state.pw && keysChecked) { keysChecked = false; checkKeys(); } });

  // ---------- updates ----------
  // Riders see one thing: "Update". Behind it are two parts:
  //   the website: this copy's site/version.json against the kit's latest
  //   release (version's last digit); the "Get Ride Studio updates" workflow;
  //   the Worker: its version (from /config) against what this copy's pages
  //   expect (middle digit); the "Update Worker" workflow, after the website
  //   part, because that brings the new code.
  // One button does whatever is waiting. Riders without the one-tap setup
  // (setup step 7) get the website part, and then a card that leads to the
  // setup, or to pasting the code. The website always works with the previous
  // Worker. The box under Tools and settings says Up to date, or why not.
  const KIT_RELEASE = "https://raw.githubusercontent.com/ProfB-1111/ride-studio/release/site/version.json";
  const MY_REPO = /\.github\.io$/i.test(location.hostname) ? `${location.hostname.split(".")[0]}/${location.pathname.split("/").filter(Boolean)[0] || ""}` : "";
  const newer = (a, b) => {
    const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const ghLink = (file, text) => (MY_REPO ? `<a href="https://github.com/${MY_REPO}/actions/workflows/${file}" target="_blank" rel="noopener">${text}</a>` : text);
  let updatesChecked = false, updateTimer = null;

  let updating = false, updatesAt = 0; // an update started on this page is running
  async function checkUpdates(force) {
    if (updatesChecked && !force) return;
    updatesChecked = true;
    updatesAt = Date.now();
    const get = (u) => fetch(u, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [mine, latest, cfg] = await Promise.all([get("version.json"), get(KIT_RELEASE), get(`${state.api}/config`), force ? null : checkWorkerRun()]);
    if (updating) return;
    const el = $("update-note");
    el.hidden = true;
    const workerHas = Number(cfg?.workerVersion) || 0;
    const workerBehind = !!cfg && (Number(mine?.worker) || 0) > workerHas;
    const siteBehind = !!latest && !!mine && newer(latest.version, mine.version);
    box.state = siteBehind || workerBehind ? "ready" : mine && latest && cfg ? "ok" : "unknown";
    box.version = mine?.version || "";
    renderBox();
    if (!mine) return;
    $("kit-version").textContent = `Version ${mine.version}${box.state === "ready" ? " (update available)" : ""} ·`;
    if (siteBehind) return showUpdate(el, mine, latest, !cfg || (Number(latest.worker) || 0) > workerHas);
    if (workerBehind) return showWorkerStep(el, mine);
  }

  const noteList = (...lists) => { const all = lists.flat().filter(Boolean); return all.length ? `<b>What's new</b><ul>${all.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""; };

  function showUpdate(el, mine, latest, needsWorker) {
    const time = !needsWorker ? "Takes about 2 minutes." : oneTap ? "Takes about 3 minutes. Leave this page open until it's done." : needsSetup ? "Takes about 2 minutes. This time there's one more step after it, and this page shows you how." : "Takes about 2 minutes, then there's one more step, which this page shows you.";
    el.innerHTML = `<h3>Update available: version ${esc(latest.version)}</h3>
      <p class="hint" style="margin:0 0 8px">You're on ${esc(mine.version)}. Your rides, routes, photos and settings aren't touched.</p>
      ${noteList(latest.notes, needsWorker && latest.workerNotes)}
      <div class="row"><button id="btn-update" class="primary" type="button">Update</button></div>
      <p class="hint" id="update-msg" aria-live="polite" style="margin:8px 0 0">${time}</p>
      <p class="hint small" style="margin:6px 0 0"><a href="guide/how-to.html#update-by-hand">How to update by hand</a></p>`;
    el.hidden = false;
    $("btn-update").addEventListener("click", () => startUpdate(needsWorker));
  }

  async function startUpdate(withWorker) {
    const button = $("btn-update"), msg = $("update-msg");
    const btn = { set disabled(v) { button.disabled = updating = v; } };
    btn.disabled = true;
    msg.textContent = "Starting…";
    try {
      await api("POST", "/admin/update", { repo: MY_REPO });
    } catch (e) {
      btn.disabled = false;
      if (/set up|GITHUB_TOKEN/i.test(e.message)) {
        msg.innerHTML = `One-tap updates aren't set up, or their GitHub key ran out. <a href="guide/how-to.html#update-by-hand"><b>How to update by hand</b></a>`;
      } else msg.innerHTML = `${esc(e.message)}. <a href="guide/how-to.html#update-by-hand"><b>How to update by hand</b></a>`;
      return;
    }
    const t0 = Date.now();
    clearTimeout(updateTimer);
    const tick = async () => {
      const mins = Math.floor((Date.now() - t0) / 60000);
      try {
        const run = await api("GET", "/admin/update", undefined, { repo: MY_REPO });
        const ours = run.created && Date.parse(run.created) >= t0 - 60000;
        if (ours && run.status === "completed") {
          if (run.conclusion !== "success") { btn.disabled = false; msg.innerHTML = `The update didn't finish. <a href="${esc(run.url)}" target="_blank" rel="noopener">See why on GitHub</a>; nothing was changed.`; return; }
          const reload = (text) => {
            msg.innerHTML = `${text} GitHub is publishing it now: wait a minute, then <button id='btn-reload' type='button'>Reload this page</button>`;
            $("btn-reload").addEventListener("click", () => location.reload());
          };
          if (!withWorker) return reload("✓ Updated.");
          if (!oneTap) return reload("✓ This part is done. One more step after the reload.");
          msg.textContent = "Updating: the last part, about a minute…";
          startWorkerRun("update", (ok) => reload(ok ? "✓ Updated." : "Most of it is done, but the last part didn't work this time. You can finish it here after the reload."));
          return;
        }
        msg.textContent = `Updating: ${!ours ? "starting" : run.status === "queued" ? "waiting for GitHub" : "running"} (${mins} min)…`;
      } catch (e) { msg.textContent = `Updating (${mins} min)…`; }
      if (Date.now() - t0 < 15 * 60000) updateTimer = setTimeout(tick, 10000);
      else { btn.disabled = false; msg.innerHTML = `Not finished after 15 minutes: ${ghLink("update.yml", "check on GitHub")}.`; }
    };
    tick();
  }

  function showWorkerStep(el, mine) {
    const name = (() => { try { return new URL(state.api).hostname.split(".")[0]; } catch (e) { return ""; } })();
    const cf = name ? `https://dash.cloudflare.com/?to=/:account/workers/services/view/${encodeURIComponent(name)}/production` : "https://dash.cloudflare.com/";
    el.innerHTML = `<h3>${oneTap || failed ? "Update available" : "One more step to finish the update"}</h3>
      <p class="hint" style="margin:0 0 8px">Version ${esc(mine.version)} also has new code for your Cloudflare Worker. Everything keeps working as before until ${oneTap || failed ? "you update" : "it's in"}.</p>
      ${noteList(mine.workerNotes)}
      ${oneTap || failed ? `<div class="row" style="margin-top:8px"><button id="btn-worker-auto" class="primary" type="button">${failed ? "Try again" : "Update"}</button> <span id="auto-msg" class="hint" aria-live="polite">${failed ? "The last try didn't work." : "Takes about a minute."}</span></div><details${failed ? " open" : ""}><summary>Or paste the code yourself</summary>` : needsSetup ? `<p style="margin:10px 0 0">The setup takes about 15 minutes, once. It finishes this update, and every one after it is a single tap, even on the road.</p>
        <div class="row" style="margin-top:8px"><button id="btn-setup-tap" class="primary" type="button">Finish the update</button></div>
        <details><summary>Or just paste the code this time (about 2 minutes)</summary>` : ""}
      <ol>
        <li><button id="btn-copy-worker" type="button">Copy the new Worker code</button> <span id="copy-msg" class="hint"></span><br>
          <span class="hint small">If copying doesn't work: ${MY_REPO ? `<a href="https://github.com/${MY_REPO}/blob/main/worker/worker.js" target="_blank" rel="noopener">open it on GitHub</a>, then the copy button above the code.` : "open worker/worker.js in your GitHub copy."}</span></li>
        <li><a href="${cf}" target="_blank" rel="noopener">Open your Worker in Cloudflare</a> → <b>Edit code</b>. Select all the old code (Ctrl+A, or long-press → Select all), paste, then <b>Deploy</b>.</li>
        <li><button id="btn-check-worker" type="button">Check</button> <span id="check-msg" class="hint"></span></li>
      </ol>${oneTap || failed || needsSetup ? "</details>" : ""}`;
    el.hidden = false;
    $("btn-setup-tap")?.addEventListener("click", () => location.assign("guide/one-tap.html#update"));
    $("btn-worker-auto")?.addEventListener("click", () => {
      $("btn-worker-auto").disabled = updating = true;
      $("auto-msg").textContent = "Updating… about a minute.";
      startWorkerRun("update", async (ok) => {
        updating = false;
        // Cloudflare can take a few seconds to switch every copy over.
        for (let i = 0; ok && i < 6; i++) {
          if (!$("auto-msg") || (await checkWorker())) return;
          $("auto-msg").textContent = "Updated. Waiting for Cloudflare to switch over…";
          await new Promise((next) => setTimeout(next, 5000));
        }
        if (!$("btn-worker-auto")) return;
        $("btn-worker-auto").disabled = false;
        $("auto-msg").textContent = ok ? "Updated, but the old code still answers. Reload this page in a few minutes." : "It didn't work this time. The steps below still work.";
      });
    });
    let code = null;
    fetch("../worker/worker.js", { cache: "no-store" }).then((r) => (r.ok ? r.text() : null)).then((t) => (code = t)).catch(() => {});
    $("btn-copy-worker").addEventListener("click", async () => {
      try {
        if (!code) code = await (await fetch("../worker/worker.js", { cache: "no-store" })).text();
        await navigator.clipboard.writeText(code);
        $("copy-msg").textContent = "✓ Copied";
      } catch (e) { $("copy-msg").textContent = "Couldn't copy here: use the GitHub link below."; }
    });
    $("btn-check-worker").addEventListener("click", checkWorker);
    async function checkWorker() {
      $("check-msg").textContent = "Checking…";
      const cfg = await fetch(`${state.api}/config`, { cache: "no-store" }).then((r) => r.json()).catch(() => null);
      if ((Number(cfg?.workerVersion) || 0) >= (Number(mine.worker) || 0)) {
        $("check-msg").textContent = "✓ Updated. All set.";
        if ($("auto-msg")) $("auto-msg").textContent = "✓ Updated. All set.";
        setTimeout(() => checkUpdates(true), 2500);
        return true;
      }
      $("check-msg").textContent = "Not yet: your Worker still has the old code. Did Deploy finish? Cloudflare can take a few seconds.";
      return false;
    }
  }

  // ---------- the Worker's part, and the Update box (Tools and settings) ----------
  // With setup step 7 done, Base Camp puts new Worker code into Cloudflare by
  // itself: it starts the copy's "Update Worker" GitHub workflow through the
  // Worker and sees how it went. That's used once it has worked (step 7's
  // check counts); until then the card leads to the setup.
  let oneTap = false, needsSetup = false, failed = false, // failed: set up, but the last run didn't work
     wuTimer = null, wuWait = null; // wuWait: {after, since, undo, done} a run we asked for
  const wuUndo = (run) => /^undo/i.test(run?.title || "");
  const wuLink = () => ghLink("update-worker.yml", "Open it on GitHub");
  const WU_SETUP = 'Updates can be a single tap: <a href="guide/one-tap.html">set it up</a> (about 15 minutes, once).';

  // state: "ok", "ready", "unknown" or "" (still checking); msg: from the Worker's part; can: its undo is possible.
  const box = { state: "", version: "", msg: "", busy: false, can: false };
  function renderBox() {
    const { state: now, busy: wait } = box;
    const line = wait ? "" : { ok: "✅ Up to date", ready: "An update is ready", unknown: "Couldn't check for an update" }[now] || "";
    const text = wait ? "" : now === "ok" ? `Version ${esc(box.version)}.` : now === "unknown" ? "Check your signal, then try again." : now === "ready" ? "" : "Checking for an update…";
    $("wu-state").textContent = line;
    $("wu-state").hidden = !line;
    $("wu-state").classList.toggle("ok", now === "ok");
    $("wu-state").classList.toggle("ready", !wait && now === "ready");
    $("wu-msg").innerHTML = [text, box.msg].filter(Boolean).join(" ");
    $("wu-msg").hidden = !$("wu-msg").innerHTML;
    $("wu-see").hidden = wait || now !== "ready";
    $("wu-again").hidden = wait || now !== "unknown";
    $("wu-see").parentElement.hidden = $("wu-see").hidden && $("wu-again").hidden;
    $("wu-back").hidden = wait || !MY_REPO;
    $("wu-back-one").hidden = !box.can;
    $("wu-back-then").textContent = box.can ? "Then, if needed: " : "";
    $("wu-back-web").innerHTML = `${ghLink("undo-update.yml", "open Undo last update on GitHub")} and tap <b>Run workflow</b>. <a href="guide/updating.html#undo">More about undoing</a>`;
  }
  function wuShow(html, wait) { box.msg = html; box.busy = !!wait; box.can = false; renderBox(); }
  function wuLater() { clearTimeout(wuTimer); wuTimer = setTimeout(checkWorkerRun, 5000); }
  function wuEnd(worked) { const done = wuWait?.done; wuWait = null; done?.(worked); }
  // "Undo last update" offers the Worker's part only if the last update had one:
  // its run then comes after the website's.
  async function wuCanUndo(run) {
    if (run.conclusion !== "success" || !/^update/i.test(run.title || "")) return;
    const site = await api("GET", "/admin/update", undefined, { repo: MY_REPO }).catch(() => null);
    if (wuWait || box.busy || !site) return;
    box.can = !site.created || Date.parse(run.created) >= Date.parse(site.created);
    renderBox();
  }

  async function checkWorkerRun() {
    clearTimeout(wuTimer);
    if (!state.pw) return;
    needsSetup = failed = false;
    let run;
    try { run = await api("GET", "/admin/update-worker", undefined, { repo: MY_REPO }); } catch (e) {
      // No signal, or Cloudflare is just switching to the new code: ask again.
      if (wuWait && e.status !== 404 && Date.now() - wuWait.since < 15 * 60000) return wuLater();
      if (!wuWait) { needsSetup = e.status === 404; return wuShow(needsSetup ? WU_SETUP : ""); }
      wuShow(`${e.status === 404 ? "The older Worker is back. It can't show results here, so check that it finished." : "Couldn't see how it went."} ${wuLink()}.`);
      oneTap = false;
      return wuEnd(false);
    }
    if (run.tokenProblem) { oneTap = false; wuShow(`The GitHub token has stopped working, so start it there: tap <b>Run workflow</b>. ${wuLink()}.`); return wuEnd(false); }
    if (["off", "missing", "none"].includes(run.status) && !wuWait) { oneTap = false; needsSetup = true; return wuShow(WU_SETUP); }
    const starting = wuWait && (run.id || 0) === wuWait.after;
    if (starting || run.status !== "completed") {
      if (Date.now() - (wuWait ? wuWait.since : Date.parse(run.created)) > 15 * 60000) { wuShow(`Not finished after 15 minutes. ${wuLink()}.`); return wuEnd(false); }
      wuShow(`⏳ ${(wuWait ? wuWait.undo : wuUndo(run)) ? "Putting the old code back" : "Updating"}… This takes about a minute, and you can leave this page.`, true);
      return wuLater();
    }
    const when = new Date(run.created).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const why = /^https:\/\/github\.com\//.test(run.url || "") ? `<a href="${esc(run.url)}" target="_blank" rel="noopener">See why on GitHub</a>` : wuLink();
    oneTap = run.conclusion === "success";
    failed = !oneTap;
    if (failed) wuShow(`❌ The last ${wuUndo(run) ? "undo" : "update"} didn't work (${when}). ${why}.`);
    else wuShow(/^only check/i.test(run.title || "") ? "" : wuUndo(run) ? `Undone ${when}: the old code is back.` : "");
    if (oneTap) wuCanUndo(run);
    wuEnd(oneTap);
  }

  async function startWorkerRun(what, done) {
    wuShow("Starting…", true);
    try {
      const { after } = await api("POST", "/admin/update-worker", { what, repo: MY_REPO });
      wuWait = { after, since: Date.now(), undo: what === "undo", done };
    } catch (e) {
      if (e.status !== 409) { wuShow(`❌ It didn't start: ${esc(e.message.replace(/\.$/, ""))}. ${wuLink()}.`); return done?.(false); }
      wuWait = { after: -1, since: Date.now(), undo: false, done }; // one is running already: follow that
    }
    checkWorkerRun();
  }
  // After an undo, Cloudflare can take a few seconds before the old code answers.
  async function afterUndo(ok) {
    if (!ok) return;
    const version = () => fetch(`${state.api}/config`, { cache: "no-store" }).then((r) => r.json()).then((c) => Number(c.workerVersion) || 0).catch(() => null);
    box.state = "";
    renderBox();
    for (let i = 0; i < 6 && (await version()) === undoFrom; i++) await new Promise((next) => setTimeout(next, 5000));
    checkUpdates(true);
  }
  let undoFrom = null;
  $("wu-undo").addEventListener("click", () => armThen($("wu-undo"), "Tap again to undo", async () => {
    undoFrom = await fetch(`${state.api}/config`, { cache: "no-store" }).then((r) => r.json()).then((c) => Number(c.workerVersion) || 0).catch(() => null);
    startWorkerRun("undo", afterUndo);
  }));
  const checkAgain = () => { box.state = ""; box.msg = ""; updatesChecked = false; renderBox(); checkUpdates(); };
  $("wu-again").addEventListener("click", checkAgain);
  $("wu-see").addEventListener("click", () => { $("update-note").scrollIntoView({ block: "center" }); $("update-note").querySelector("button.primary")?.focus({ preventScroll: true }); });
  // Back in the app after a while: the answer may have changed.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && state.pw && updatesAt && !updating && !wuWait && $("update-note").hidden && Date.now() - updatesAt > 60000) checkAgain(); });

  // ---------- ride list ----------
  async function openList() {
    show("list");
    checkKeys();
    checkUpdates();
    renderPrivacy();
    location.hash = "";
    const cards = $("ride-cards");
    cards.textContent = "Loading…";
    try {
      state.rides = await api("GET", "/rides");
    } catch (e) {
      cards.textContent = e.message;
      return;
    }
    cards.textContent = "";
    if (!state.rides.length) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "No rides yet. Tap New ride to plan one.";
      cards.appendChild(p);
    }
    state.rides.forEach((r) => {
      const status = statusOf(r);
      const card = document.createElement("button");
      card.type = "button";
      card.className = "card";
      const b = document.createElement("b");
      b.textContent = r.name;
      b.appendChild(pill(status));
      const meta = document.createElement("div");
      meta.className = "meta";
      meta.textContent = r.startDate ? `Starts ${r.startDate}` : "No start date yet";
      card.append(b, meta);
      card.addEventListener("click", () => openRide(r.id));
      cards.appendChild(card);
    });
    renderImport();
    renderNextRide();
    AdminSocial.home(social, state.rides);
  }
  // What admin-social.js (messages, thoughts, Rides, highlight photo) uses from here.
  const social = { api, toast, busy, armThen, saved: (ride) => (state.ride = ride) };

  // ---------- upcoming ride: the daily plan for the Studio home ----------
  // Distance and climbing per day (ranges; the top numbers set the day's end,
  // whichever comes first) and rest days per week. Only the "at a glance"
  // cards on the Studio home use them.
  async function renderNextRide() {
    const box = $("next-ride");
    const now = Date.now();
    const live = state.rides.find((r) => statusOf(r) === "live");
    const next = live || state.rides.filter((r) => statusOf(r) === "planned").sort((a, b) => String(a.startUtc || a.startDate || "9").localeCompare(String(b.startUtc || b.startDate || "9")))[0];
    if (!next) { box.hidden = true; return; }
    let ride;
    try { ride = await api("GET", `/rides/${encodeURIComponent(next.id)}`); } catch (e) { box.hidden = true; return; }
    const U = window.Units;
    const metric = () => !!(U && U.metric);
    const toD = (m) => (m == null ? "" : String(Math.round(metric() ? m / 1000 : m / 1609.344)));
    const toE = (m) => (m == null ? "" : String(Math.round(metric() ? m : m * 3.28084)));  // 0.1 m storage keeps whole feet exact
    const fromD = (v) => (v === "" || !(Number(v) > 0) ? null : Number(v) * (metric() ? 1000 : 1609.344));
    const fromE = (v) => (v === "" || !(Number(v) > 0) ? null : Number(v) / (metric() ? 1 : 3.28084));
    const plan = ride.dayPlan || {};
    // What's in the form, in metres: kept across mi/km switches, so 70 mi
    // shows as 113 km and comes back as 70 mi (only typed values are re-read).
    const draft = { d0: plan.dist?.[0] ?? null, d1: plan.dist?.[1] ?? null, e0: plan.climb?.[0] ?? null, e1: plan.climb?.[1] ?? null };
    const readForm = () => {
      if (!$("nr-d0")) return;
      [["d0", toD, fromD], ["d1", toD, fromD], ["e0", toE, fromE], ["e1", toE, fromE]].forEach(([k, to, from]) => {
        const v = $(`nr-${k}`).value;
        if (v !== to(draft[k])) draft[k] = from(v);
      });
    };
    let rest = plan.rest ?? 1;
    let weekStart = Number.isInteger(plan.weekStart) ? plan.weekStart : null; // null: from the phone
    const when = live ? (ride.startDate ? `Started ${new Date(ride.startDate + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}` : "") : ride.startDate ? `Starts ${new Date(ride.startDate + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}` : "No start date yet";
    const draw = () => {
      const dU = metric() ? "km" : "mi", eU = metric() ? "m" : "ft";
      box.innerHTML = `<div class="nr-top"><h2></h2><div class="nr-units" role="group" aria-label="Units"><button type="button" data-u="imperial">mi</button><button type="button" data-u="metric">km</button></div></div><p class="nr-sub"></p>
      <div class="nr-grid">
        <b>Daily plan: distance (${dU})</b>
        <span>from</span><input id="nr-d0" type="number" inputmode="numeric" min="0" step="1" /><span>to</span><input id="nr-d1" type="number" inputmode="numeric" min="0" step="1" />
        <b>Daily plan: climbing (${eU})</b>
        <span>from</span><input id="nr-e0" type="number" inputmode="numeric" min="0" step="${metric() ? 50 : 100}" /><span>to</span><input id="nr-e1" type="number" inputmode="numeric" min="0" step="${metric() ? 50 : 100}" />
      </div>
      <b style="display:block;margin-top:12px;font-size:0.9rem;font-weight:600">Rest days per week</b>
      <div class="stepper"><button type="button" id="nr-minus" aria-label="One fewer rest day">−</button><output id="nr-rest" aria-live="polite"></output><button type="button" id="nr-plus" aria-label="One more rest day">+</button></div>
      <label for="nr-week" style="margin-top:12px;color:var(--text);font-weight:600;font-size:0.9rem">Weeks start on</label>
      <select id="nr-week" style="max-width:280px"></select>
      <p class="hint">Only used for the "at a glance" cards on the Studio home (the week start sets the calendar rows), and you can change it any time. Each day ends at the top distance or the top climbing, whichever comes first.</p>
      <div class="nr-foot"><button id="nr-save" class="primary small" type="button">Save plan</button><span id="nr-msg" class="hint"></span></div>`;
      box.querySelector("h2").textContent = `${live ? "Riding now" : "Upcoming ride"}: ${ride.name}`;
      box.querySelector(".nr-sub").textContent = when;
      $("nr-d0").value = toD(draft.d0); $("nr-d1").value = toD(draft.d1);
      $("nr-e0").value = toE(draft.e0); $("nr-e1").value = toE(draft.e1);
      box.querySelectorAll("[data-u]").forEach((b) => {
        const on = (b.dataset.u === "metric") === metric();
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
        // mi/km: the same setting as the map's, remembered on this device.
        b.addEventListener("click", () => { if (on || !U) return; readForm(); U.set(b.dataset.u === "metric"); draw(); });
      });
      const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      const auto = U && U.weekStartAuto ? U.weekStartAuto() : 1;
      $("nr-week").innerHTML = `<option value="">Automatic (${DAYS[auto]})</option>` + DAYS.map((d, i) => `<option value="${i}">${d}</option>`).join("");
      $("nr-week").value = weekStart == null ? "" : String(weekStart);
      $("nr-week").addEventListener("change", () => (weekStart = $("nr-week").value === "" ? null : Number($("nr-week").value)));
      const showRest = () => ($("nr-rest").value = $("nr-rest").textContent = String(rest));
      showRest();
      $("nr-minus").addEventListener("click", () => { rest = Math.max(0, rest - 1); showRest(); });
      $("nr-plus").addEventListener("click", () => { rest = Math.min(3, rest + 1); showRest(); });
      $("nr-save").addEventListener("click", (e) => busy(e.currentTarget, async () => {
        readForm();
        const d = [draft.d0, draft.d1], c = [draft.e0, draft.e1];
        if (d[0] != null && d[1] != null && d[0] > d[1]) throw new Error("The distance 'from' is more than 'to'");
        if (c[0] != null && c[1] != null && c[0] > c[1]) throw new Error("The climbing 'from' is more than 'to'");
        if (d[1] == null && c[1] == null) throw new Error("Fill in at least the top distance or the top climbing");
        const saved = await api("PUT", `/admin/rides/${encodeURIComponent(ride.id)}`, { dayPlan: { dist: d[1] != null ? d : null, climb: c[1] != null ? c : null, rest, weekStart } });
        if (!saved.dayPlan) { $("nr-msg").textContent = "Your Worker doesn't keep the plan yet: paste the latest Worker code into Cloudflare (Update steps above), then save again."; $("nr-msg").className = "hint bad"; return; }
        $("nr-msg").textContent = "✓ Saved";
        $("nr-msg").className = "hint ok";
      }));
    };
    draw();
    box.hidden = false;
  }

  // Your GitHub copy: owner.github.io/repo/… → github.com/owner/repo
  {
    const m = location.hostname.match(/^([^.]+)\.github\.io$/), repo = location.pathname.split("/").filter(Boolean)[0];
    if (m && repo && $("github-link")) $("github-link").href = `https://github.com/${m[1]}/${repo}`;
  }

  $("btn-new").addEventListener("click", (e) =>
    busy(e.currentTarget, async () => {
      const ride = await api("POST", "/admin/rides", { name: "New ride" });
      await openRide(ride.id);
      $("f-name").select();
    }),
  );

  // (Kept from the original tracker: imports old static trips; none here.)
  function renderImport() {
    const box = $("import-box");
    box.textContent = "";
    // Already imported if a ride has the same name or the same start date
    // (an imported ride may have been renamed since).
    const names = new Set(state.rides.map((r) => r.name));
    const starts = new Set(state.rides.map((r) => r.startDate));
    state.legacy
      .filter((t) => !names.has(t.name) && !starts.has(String(t.start || "").slice(0, 10)))
      .forEach((t) => {
        const card = document.createElement("div");
        card.className = "banner";
        card.style.marginTop = "14px";
        const p = document.createElement("p");
        p.style.margin = "0 0 10px";
        p.textContent = `"${t.name}" is on the old site. Import it with its route, GPS track and photos?`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = "Import ride";
        btn.addEventListener("click", () => busy(btn, () => importLegacy(t)));
        card.append(p, btn);
        box.appendChild(card);
      });
  }

  async function importLegacy(t) {
    const [route, track] = await Promise.all([
      fetch(`../data/${t.route.file}`).then((r) => r.json()),
      fetch(`../data/${t.track.file}`).then((r) => r.json()),
    ]);
    const lines = { type: "FeatureCollection", features: route.features.filter((f) => f.geometry.type !== "Point") };
    lines.features.forEach((f) => (f.geometry.coordinates = Geo.simplify(f.geometry.coordinates, 5)));
    const start = new Date(t.start);
    let ride = await api("POST", "/admin/rides", {
      name: t.name,
      note: t.note || "",
      photosFolderId: t.photosFolderId || LEGACY_DRIVE_FOLDER_ID,
    });
    ride = await api("PUT", `/admin/rides/${ride.id}/routes/main`, lines, { name: "Main route", role: "main" });
    const startDate = start.toISOString().slice(0, 10);
    ride = await api("PUT", `/admin/rides/${ride.id}`, { startDate, startUtc: startUtcFor(startDate, ride) });
    await api("PUT", `/admin/rides/${ride.id}/track`, track, { mode: "replace" });
    await api("POST", `/admin/rides/${ride.id}/archive`, { endUtc: t.end || new Date().toISOString() });
    toast(`Imported ${t.name}`);
    await openList();
  }

  // ---------- ride editor ----------
  // Rides are made, picked and edited from the Route workshop; it opens this
  // editor with ?from=workshop, and leaving the editor goes back there.
  const fromWorkshop = new URLSearchParams(location.search).get("from") === "workshop";
  const backLabel = fromWorkshop ? "‹ Workshop" : "‹ Base Camp";
  function leaveRide(id) {
    if (fromWorkshop) { location.href = `routes.html${id ? `?ride=${encodeURIComponent(id)}` : ""}`; return; }
    openList();
  }
  $("btn-back").textContent = backLabel;
  // A blank editor: nothing is made until Save. Routes, recorded tracks and
  // status show after the first save, once the ride exists.
  function openNewRide() {
    state.isNew = true;
    state.ride = { id: null, name: "", routes: [], intervalMin: 10 };
    show("ride");
    $("view-ride").classList.add("is-new");
    fillForm();
    renderRide();
    checkPhotos();
    $("f-name").focus();
  }
  async function openRide(id) {
    state.isNew = false;
    $("view-ride").classList.remove("is-new");
    show("ride");
    location.hash = `ride=${id}`;
    $("ride-title").textContent = "Loading…";
    try {
      state.ride = await api("GET", `/rides/${encodeURIComponent(id)}`);
    } catch (e) {
      toast(e.message, true);
      return leaveRide(null);
    }
    // Keep the start time in step with the start route's time zone.
    try { await resyncStart(); } catch (e) { /* not critical */ }
    fillForm();
    if (!$("preview-wrap").hidden) closePreview();
    AdminSocial.editor(social, state.ride, true); // fresh messages each time it's opened
    renderRide();
    checkPhotos();
  }

  function fillForm() {
    const r = state.ride;
    $("f-name").value = r.name || "";
    $("f-start").value = r.startDate || "";
    $("f-interval").value = r.intervalMin || 10;
    $("f-photos").value = folderLink(r.photosFolderId);
    $("f-note").value = r.note || "";
    setDirty(false);
  }

  function renderRide() {
    if (state.isNew) {
      $("ride-title").textContent = "New ride";
      $("ride-banner").textContent = "Give it a name (the rest can wait), then Save. Routes, recorded tracks and its status come after that.";
      return renderStartHint();
    }
    const r = state.ride;
    r.status = statusOf(r);
    $("ride-title").textContent = r.name;
    renderBanner();
    renderStartHint();
    renderRoutes();
    renderSketch();
    renderStatusActions();
    renderTrailDays();
    renderAutotrack();
    AdminSocial.editor(social, r);
  }

  async function renderBanner() {
    const r = state.ride;
    const el = $("ride-banner");
    el.textContent = "";
    el.appendChild(pill(r.status));
    const text = document.createElement("span");
    text.style.marginLeft = "8px";
    const { tz } = rideTimezone(r);
    if (r.status === "planned") text.textContent = r.startUtc ? `Starts ${fmtDate(r.startUtc, tz)}` : "Set a start date to schedule it.";
    if (r.status === "archived") text.textContent = `${r.trackPoints ?? 0} GPS points stored`;
    if (r.status === "live") {
      const service = window.TRACKER_BOOT?.device === "spot" ? "SPOT" : "Garmin";
      text.textContent = `Checking ${service}…`;
      fetch(`${state.api}/rides/${r.id}/track`, { cache: "no-store" })
        .then((res) => res.json())
        .then((track) => {
          const last = (track.features || []).at(-1);
          if (!last) return (text.textContent = "Live: no pings yet since the start date");
          const min = Math.round((Date.now() - Date.parse(last.properties.timestamp)) / 60000);
          const age = min < 60 ? `${min} min` : min < 2880 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} days`;
          text.textContent = `Live: ${track.features.length} pings, last one ${age} ago`;
        })
        .catch(() => (text.textContent = `Live: couldn't reach ${service} right now`));
    }
    el.appendChild(text);
  }

  function renderStartHint() {
    const r = state.ride;
    const dateStr = $("f-start").value;
    const { tz, fromRoute } = rideTimezone(r);
    const hint = $("start-hint");
    if (!dateStr) {
      hint.textContent = "GPS pings are shown from midnight on this date.";
      return;
    }
    const utc = startUtcFor(dateStr, r);
    hint.textContent = `Pings count from midnight ${Geo.tzLabel(Date.parse(utc), tz)} (${tz}${fromRoute ? `, from the start of "${rideTimezone(r).routeName}"` : ", your phone's zone until a main route is added"}).`;
  }

  // ---------- form saving ----------
  function setDirty(d) {
    state.dirty = d;
    $("btn-save").disabled = !d;
    $("save-msg").textContent = state.isNew ? "Not made yet: Save makes the ride" : d ? "Unsaved changes" : "All changes saved";
  }

  ["f-name", "f-start", "f-interval", "f-photos", "f-note"].forEach((id) =>
    $(id).addEventListener("input", () => {
      setDirty(true);
      if (id === "f-start") renderStartHint();
      if (id === "f-photos") checkPhotos();
    }),
  );

  $("btn-save").addEventListener("click", (e) =>
    busy(e.currentTarget, async () => {
      const folder = folderIdFrom($("f-photos").value);
      if (folder === null) throw new Error("That doesn't look like a Google Drive folder or iCloud Shared Album link");
      const startDate = $("f-start").value || null;
      const intervalMin = Number($("f-interval").value);
      if (!(intervalMin >= 1 && intervalMin <= 240)) throw new Error("Update interval must be 1–240 minutes");
      if (state.isNew) {
        const name = $("f-name").value.trim();
        if (!name) { $("f-name").focus(); throw new Error("Give the ride a name first"); }
        state.ride = await api("POST", "/admin/rides", { name });
        state.isNew = false;
        $("view-ride").classList.remove("is-new");
        history.replaceState(null, "", `${location.pathname}${location.search}#ride=${state.ride.id}`);
      }
      state.ride = await api("PUT", `/admin/rides/${state.ride.id}`, {
        name: $("f-name").value,
        startDate,
        intervalMin,
        startUtc: startUtcFor(startDate, state.ride),
        photosFolderId: folder,
        note: $("f-note").value,
      });
      setDirty(false);
      renderRide();
      toast("Saved");
    }),
  );

  window.addEventListener("beforeunload", (e) => {
    if (state.dirty) e.preventDefault();
  });

  // Keep startUtc right when the main route (and so the timezone) changes.
  async function resyncStart() {
    const r = state.ride;
    if (!r.startDate) return;
    const startUtc = startUtcFor(r.startDate, r);
    if (startUtc !== r.startUtc) state.ride = await api("PUT", `/admin/rides/${r.id}`, { startUtc });
  }

  // ---------- photos check ----------
  async function checkPhotos() {
    const hint = $("photos-hint");
    const id = folderIdFrom($("f-photos").value);
    hint.className = "hint";
    if (id === "") return (hint.textContent = 'Share the folder as "Anyone with the link: Viewer".');
    if (id === null) {
      hint.className = "hint bad";
      return (hint.textContent = "That doesn't look like a Google Drive folder or iCloud Shared Album link.");
    }
    if (id.startsWith("icloud-")) {
      hint.textContent = "Checking iCloud album…";
      try {
        const b = await (await fetch(`${state.api}/icloud-check/${id.slice(7)}`)).json();
        if (b.ok) {
          hint.className = "hint ok";
          hint.textContent = `iCloud album${b.name ? ` "${b.name}"` : ""} found: ${b.count} photo${b.count === 1 ? "" : "s"} and videos. (Beta: Google Drive is preferred and tested.)`;
        } else if (b.problem === "unreachable") {
          hint.className = "hint";
          hint.textContent = "Couldn't reach iCloud just now. Try again in a minute.";
        } else if (b.problem) {
          hint.className = "hint bad";
          hint.textContent = b.problem === "not-public"
            ? "This album isn't open to anyone with the link. In Photos: the shared album → ⋯ → Manage Shared Album → Sharing Options → Anyone with the link (or turn on Public Website on older iPhones), then copy the link again."
            : "Can't read this album. Check the link, and that the album is shared to anyone with the link (Public Website on older iPhones).";
        } else {
          throw new Error();
        }
      } catch (e) {
        hint.className = "hint bad";
        hint.textContent = "Your Worker doesn't know iCloud albums yet: paste the new worker.js into Cloudflare and deploy.";
      }
      return;
    }
    hint.textContent = "Checking folder…";
    try {
      const params = new URLSearchParams({ q: `'${id}' in parents and mimeType contains 'image/' and trashed = false`, fields: "files(id)", pageSize: "1000", key: driveKey() });
      const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`);
      if (!res.ok) throw new Error();
      const n = (await res.json()).files.length;
      hint.className = "hint ok";
      hint.textContent = `Folder found: ${n}${n === 1000 ? "+" : ""} photo${n === 1 ? "" : "s"} visible to the public.`;
    } catch (e) {
      hint.className = "hint bad";
      hint.textContent = 'Can\'t read this folder. Check it\'s shared as "Anyone with the link: Viewer".';
    }
  }

  // ---------- routes ----------
  // Where the ride starts: one main route ("Use as the starting route"),
  // ridden as drawn or backwards (⇄). None ticked = worked out automatically.
  async function setStart(start) {
    await busy(null, async () => {
      // one write: the start time zone may move with the start
      const body = { start };
      const next = { ...state.ride, start };
      if (next.startDate) body.startUtc = startUtcFor(next.startDate, next);
      state.ride = await api("PUT", `/admin/rides/${state.ride.id}`, body);
      if (start && !state.ride.start) { toast("Not saved: your Worker doesn't know this setting yet. Paste the new worker.js into Cloudflare and deploy.", true); renderRide(); return; }
      renderRide();
      if (!$("preview-wrap").hidden) drawPreview(false);
      toast(start ? (start.reverse ? "Start set: ridden backwards" : "Start set") : "Start: worked out automatically");
    });
  }

  function renderRoutes() {
    const list = $("route-list");
    list.textContent = "";
    const routes = state.ride.routes || [];
    if (!routes.length) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "No routes yet. Add one or more GPX/KML files; each starts as a main route.";
      list.appendChild(p);
    }
    // Main and alternate routes each in a fold-out section. Open/closed is
    // remembered per ride on this device; at first a section with more than
    // three routes starts closed.
    const groups = {};
    [["main", "Main routes"], ["alt", "Alternate routes"]].forEach(([role, label]) => {
      const items = routes.filter((r) => (r.role === "main") === (role === "main"));
      if (!items.length) return;
      const key = `admin.routesOpen.${state.ride.id}.${role}`;
      const d = document.createElement("details");
      d.className = "route-group";
      const saved = store.get(key);
      d.open = saved ? saved === "1" : items.length <= 3;
      if (items.some((r) => r.id === preview.highlight)) d.open = true;
      const s = document.createElement("summary");
      const sw = document.createElement("span");
      sw.className = "swatch";
      sw.style.background = role === "main" ? Geo.ROUTE_COLORS.main : Geo.ROUTE_COLORS.alt;
      const t = document.createElement("b");
      t.textContent = label;
      const hidden = items.filter((r) => r.visible === false).length;
      const meta = document.createElement("span");
      meta.className = "muted";
      meta.textContent = `${items.length} file${items.length > 1 ? "s" : ""}${hidden ? ` · ${hidden} hidden` : ""}`;
      s.append(sw, t, meta);
      d.addEventListener("toggle", () => store.set(key, d.open ? "1" : "0"));
      d.appendChild(s);
      list.appendChild(d);
      groups[role] = d;
    });
    routes.forEach((r) => {
      const box = document.createElement("div");
      box.className = "route" + (preview.highlight === r.id ? " hl" : "");

      const top = document.createElement("div");
      top.className = "route-top";
      const sw = document.createElement("span");
      sw.className = "swatch";
      sw.style.background = r.role === "main" ? Geo.ROUTE_COLORS.main : Geo.ROUTE_COLORS.alt;
      if (r.visible === false) sw.style.opacity = "0.3";
      const name = document.createElement("input");
      name.type = "text";
      name.value = r.name;
      name.maxLength = 80;
      name.setAttribute("aria-label", "Route name");
      name.addEventListener("change", () => updateRoutes((x) => x.id === r.id && (x.name = name.value)));
      top.append(sw, name);

      const ctl = document.createElement("div");
      ctl.className = "route-ctl";
      const check = (label, checked, onChange) => {
        const l = document.createElement("label");
        l.className = "switch";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = checked;
        cb.addEventListener("change", () => onChange(cb.checked));
        l.append(cb, document.createTextNode(label));
        return l;
      };
      const mainBox = check("Main route", r.role === "main", (on) =>
        updateRoutes((x) => x.id === r.id && (x.role = on ? "main" : "alt"), true),
      );
      const shownBox = check("Shown", r.visible !== false, (on) => updateRoutes((x) => x.id === r.id && (x.visible = on)));
      const locate = document.createElement("button");
      locate.type = "button";
      locate.className = "small";
      locate.textContent = "View";
      locate.addEventListener("click", () => openPreview(r.id));
      const del = document.createElement("button");
      del.type = "button";
      del.className = "danger small";
      del.textContent = "Remove";
      del.addEventListener("click", () => armThen(del, "Tap again to remove", () => removeRoute(r.id)));
      const pts = document.createElement("span");
      pts.className = "muted";
      pts.style.fontSize = "0.85rem";
      pts.textContent = `${(r.points || 0).toLocaleString()} pts`;
      ctl.append(mainBox, shownBox, locate, del, pts);
      let startCtl = null;
      if (r.role === "main") {
        const st = state.ride.start;
        const isStart = !!st && st.route === r.id;
        startCtl = document.createElement("div");
        startCtl.className = "start-ctl";
        startCtl.appendChild(check("Use as the starting route", isStart, (on) => setStart(on ? { route: r.id, reverse: false } : null)));
        if (isStart) {
          const flip = document.createElement("button");
          flip.type = "button";
          flip.className = "small flip";
          flip.textContent = "⇄";
          flip.title = "Ride this route the other way";
          flip.setAttribute("aria-label", "Ride this route the other way");
          flip.addEventListener("click", () => setStart({ route: r.id, reverse: !st.reverse }));
          const note = document.createElement("span");
          note.className = "start-note";
          note.textContent = st.reverse ? "Ridden backwards: starts at the file's end" : "Ridden as drawn: starts at the file's start";
          startCtl.append(flip, note);
        }
      }
      if (r.hasEle !== true) {
        const ele = document.createElement("button");
        ele.type = "button";
        ele.className = "small";
        ele.textContent = "Add elevation";
        ele.title = "Look up elevation along this route for the elevation profile";
        ele.addEventListener("click", () => busy(ele, () => addElevation(r)));
        ctl.appendChild(ele);
      }

      box.append(top, ctl);
      if (startCtl) box.appendChild(startCtl);
      groups[r.role === "main" ? "main" : "alt"].appendChild(box);
    });
  }

  async function updateRoutes(mutate, roleChanged) {
    const routes = (state.ride.routes || []).map((r) => ({ ...r }));
    routes.forEach(mutate);
    await busy(null, async () => {
      state.ride = await api("PUT", `/admin/rides/${state.ride.id}`, { routes });
      if (roleChanged) await resyncStart();
      renderRide();
    });
  }

  async function removeRoute(rid) {
    await busy(null, async () => {
      state.ride = await api("DELETE", `/admin/rides/${state.ride.id}/routes/${rid}`);
      routeCache.delete(rid);
      if (preview.highlight === rid) preview.highlight = null;
      await resyncStart();
      renderRide();
      toast("Route removed");
    });
  }

  // Several files can be picked at once; each is added as a main route.
  $("route-file").addEventListener("change", async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    if (!files.length) return;
    const msg = $("route-msg");
    msg.className = "hint";
    const added = [];
    try {
      for (const [i, file] of files.entries()) {
        msg.textContent = `Reading ${file.name} (${i + 1} of ${files.length})…`;
        const geo = Geo.parseRoute(await file.text(), file.name);
        if (!Geo.hasElevation(geo)) {
          try {
            await fillElevation(geo, (t) => (msg.textContent = `Elevation for ${file.name}: ${t}`));
          } catch (e) {
            toast(`No elevation for ${file.name}: ${e.message}`, true); // upload anyway, it can be added later
          }
        }
        const rid = `r-${Date.now().toString(36)}${i}`;
        const name = file.name.replace(/\.(gpx|kml|geojson|json)$/i, "").replace(/[_-]+/g, " ").trim() || "Route";
        state.ride = await api("PUT", `/admin/rides/${state.ride.id}/routes/${rid}`, geo, { name, role: "main", file: file.name });
        routeCache.set(rid, geo);
        added.push(name);
      }
      await resyncStart();
      renderRide();
      msg.className = "hint ok";
      msg.textContent = `Added ${added.map((n) => `"${n}"`).join(", ")} as main route${added.length > 1 ? "s" : ""}. Untick "Main route" for alternates.`;
    } catch (err) {
      if (added.length) renderRide();
      msg.className = "hint bad";
      msg.textContent = (added.length ? `Added ${added.length}, then: ` : "") + err.message;
    }
  });

  // ---------- route elevation (Copernicus DEM GLO-90 via Open-Meteo) ----------
  // Open-Meteo's free tier allows < 600 calls/min, < 5,000/hour and
  // < 10,000/day, and each point counts as a call. So: at most
  // MAX_ELE_SAMPLES points per route (every 150 m on short routes, wider on
  // long ones; the rest is interpolated by distance), sent 100 at a time,
  // paced to ~500 points a minute, waiting a minute on a 429.
  // Mutates geo in place. onProgress(text) reports what's happening.
  const MIN_ELE_SPACING_M = 150;
  const MAX_ELE_SAMPLES = 1500;
  const ELE_REQUEST_GAP_MS = 12000; // 100 points every 12 s ≈ 500/min
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function fillElevation(geo, onProgress) {
    const lines = geo.features.filter((f) => f.geometry.type === "LineString").map((f) => f.geometry.coordinates);
    const cums = lines.map((line) => {
      const lat0 = (line[0][1] * Math.PI) / 180, kx = 111320 * Math.cos(lat0), ky = 110540;
      const cum = [0];
      for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot((line[i][0] - line[i - 1][0]) * kx, (line[i][1] - line[i - 1][1]) * ky));
      return cum;
    });
    const totalM = cums.reduce((sum, c) => sum + c[c.length - 1], 0);
    const spacing = Math.max(MIN_ELE_SPACING_M, totalM / MAX_ELE_SAMPLES);

    const jobs = []; // { line, i }
    lines.forEach((line, li) => {
      let next = 0;
      line.forEach((c, i) => {
        if (cums[li][i] >= next || i === line.length - 1) { jobs.push({ line, i }); next = cums[li][i] + spacing; }
      });
    });
    const batches = [];
    for (let k = 0; k < jobs.length; k += 100) batches.push(jobs.slice(k, k + 100));

    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      const lat = batch.map((j) => j.line[j.i][1].toFixed(5)).join(",");
      const lon = batch.map((j) => j.line[j.i][0].toFixed(5)).join(",");
      const left = Math.ceil(((batches.length - b) * ELE_REQUEST_GAP_MS) / 60000);
      onProgress?.(`${b * 100} of ${jobs.length} points, about ${left} min left…`);
      const started = Date.now();
      let res;
      for (let attempt = 0; attempt < 4; attempt++) {
        res = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lon}`);
        if (res.status !== 429) break;
        for (let w = 65; w > 0; w -= 5) {
          onProgress?.(`the elevation service asked us to slow down, retrying in ${w} s…`);
          await sleep(5000);
        }
      }
      if (!res.ok) {
        throw new Error(res.status === 429
          ? "the elevation service's free limit is used up for now. Try again in an hour."
          : `elevation service returned ${res.status}`);
      }
      const { elevation } = await res.json();
      batch.forEach((j, k) => (j.ele = elevation[k]));
      if (b < batches.length - 1) await sleep(Math.max(0, ELE_REQUEST_GAP_MS - (Date.now() - started)));
    }

    lines.forEach((line, li) => {
      const cum = cums[li];
      const samples = jobs.filter((j) => j.line === line);
      let s = 0;
      line.forEach((c, i) => {
        while (s < samples.length - 2 && cum[samples[s + 1].i] < cum[i]) s++;
        const a = samples[s], b = samples[Math.min(s + 1, samples.length - 1)];
        const span = cum[b.i] - cum[a.i];
        const t = span > 0 ? Math.min(1, Math.max(0, (cum[i] - cum[a.i]) / span)) : 0;
        c[2] = Math.round((a.ele + (b.ele - a.ele) * t) * 10) / 10;
      });
    });
    return geo;
  }

  async function addElevation(r) {
    const msg = $("route-msg");
    msg.className = "hint";
    const [{ geo }] = await routeData([r]);
    const copy = JSON.parse(JSON.stringify(geo));
    if (!Geo.hasElevation(copy)) {
      await fillElevation(copy, (t) => (msg.textContent = `Elevation for "${r.name}": ${t}`));
    }
    state.ride = await api("PUT", `/admin/rides/${state.ride.id}/routes/${r.id}`, copy, { name: r.name, role: r.role });
    routeCache.set(r.id, copy);
    renderRide();
    msg.className = "hint ok";
    msg.textContent = `Elevation added to "${r.name}".`;
  }

  // ---------- preview on the map (loaded only when asked for) ----------
  const preview = { map: null, lines: [], highlight: null, loading: null };

  function loadMaps() {
    if (window.google?.maps?.Map) return Promise.resolve();
    if (!preview.loading) {
      // Google Maps or free maps, whichever this tracker uses (boot.js).
      preview.loading = new Promise((resolve, reject) => {
        window.__adminMapsReady = resolve;
        window.trackerLoadMaps("__adminMapsReady").catch(reject);
      });
    }
    return preview.loading;
  }

  async function openPreview(highlightId) {
    $("preview-wrap").hidden = false;
    $("sketch").toggleAttribute("hidden", true); // SVG has no .hidden property
    $("btn-preview").textContent = "Hide map";
    preview.highlight = highlightId || null;
    try {
      await loadMaps();
      if (!preview.map) {
        preview.map = new google.maps.Map($("preview-map"), {
          center: { lat: 43, lng: -115 },
          zoom: 5,
          mapTypeId: "terrain",
          gestureHandling: "greedy",
          streetViewControl: false,
        });
      }
      await drawPreview(true);
      renderRoutes();
      if (highlightId) $("preview-wrap").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      $("preview-msg").textContent = e.message;
    }
  }

  function closePreview() {
    $("preview-wrap").hidden = true;
    $("sketch").toggleAttribute("hidden", false);
    $("btn-preview").textContent = "Preview on map";
    preview.highlight = null;
    renderRoutes();
  }

  $("btn-preview").addEventListener("click", () => ($("preview-wrap").hidden ? openPreview() : closePreview()));

  async function drawPreview(fit) {
    if (!preview.map || $("preview-wrap").hidden) return;
    const ride = state.ride;
    const datas = await routeData(ride.routes || []);
    if (state.ride !== ride) return;
    preview.lines.forEach((l) => l.setMap(null));
    preview.lines = [];
    (preview.arrows || []).forEach((m) => m.setMap(null));
    preview.arrows = [];
    const all = new google.maps.LatLngBounds();
    const hl = new google.maps.LatLngBounds();
    let anyHl = false;
    datas.forEach(({ route, geo }) => {
      const isHl = preview.highlight === route.id;
      const style = isHl
        ? { strokeColor: "#c76b3e", strokeWeight: 6, strokeOpacity: 1, zIndex: 3 }
        : route.role === "main"
          ? Geo.routeLineOptions("main", route.visible === false ? 0.4 : 1)
          : Geo.routeLineOptions("alt", route.visible === false ? 0.4 : 1);
      (geo.features || []).forEach((f) => {
        const g = f.geometry;
        const paths = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
        paths.forEach((p) => {
          const path = p.map((c) => ({ lat: c[1], lng: c[0] }));
          path.forEach((pt) => { all.extend(pt); if (isHl) { hl.extend(pt); anyHl = true; } });
          const line = new google.maps.Polyline({ path, ...style, map: preview.map });
          line.addListener("click", () => { preview.highlight = route.id; drawPreview(false); renderRoutes(); });
          preview.lines.push(line);
        });
      });
    });
    drawArrows(datas);
    const target = anyHl ? hl : all;
    if (fit && !target.isEmpty()) preview.map.fitBounds(target, 24);
    const name = (ride.routes || []).find((r) => r.id === preview.highlight)?.name;
    $("preview-msg").textContent = name
      ? `Orange: "${name}". Tap another line or View to switch. Faded lines are hidden from the public map.`
      : "Tap View on a route (or a line on the map) to highlight it in orange. Faded lines are hidden from the public map.";
  }

  // Start (green dot) and finish (checkered flag) of each route file: main
  // routes the way the ride goes (chained from the chosen start, like the
  // public map), alternates the way they're drawn.
  function drawArrows(datas) {
    const lines = [];
    const shownMains = datas.filter((d) => d.route.role === "main" && d.geo);
    if (shownMains.length) {
      const st = state.ride.start;
      const sd = st && shownMains.find((d) => d.route.id === st.route);
      const chain = Progress.build([], shownMains.flatMap((d) => d.geo.features || []), () => [], [], sd ? { features: sd.geo.features, reverse: !!st.reverse } : null).route.lines;
      // A chain line belongs to the selected route if its ends match one of that route's lines (either way round).
      const hlD = shownMains.find((d) => d.route.id === preview.highlight);
      const key = (c) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`;
      const hlEnds = new Set();
      (hlD?.geo.features || []).forEach((f) => {
        const g = f.geometry || {};
        (g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : []).forEach((c) => {
          if (c.length > 1) { hlEnds.add(key(c[0]) + "|" + key(c[c.length - 1])); hlEnds.add(key(c[c.length - 1]) + "|" + key(c[0])); }
        });
      });
      chain.forEach((l) => lines.push({ coords: l.coords, faded: false, hl: l.coords.length > 1 && hlEnds.has(key(l.coords[0]) + "|" + key(l.coords[l.coords.length - 1])) }));
    }
    datas.filter((d) => d.route.role !== "main" && d.geo).forEach((d) => (d.geo.features || []).forEach((f) => {
      const g = f.geometry || {};
      (g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : []).forEach((c) => lines.push({ coords: c, faded: d.route.visible === false, hl: d.route.id === preview.highlight }));
    }));
    const normal = Geo.startFinishIcons(0.85), bold = Geo.startFinishIcons(1, { bold: true });
    lines.forEach((l) => {
      if (l.coords.length < 2) return;
      const at = (c) => ({ lat: c[1], lng: c[0] });
      const icons = l.hl ? bold : normal, z = l.hl ? 1000 : 5;
      preview.arrows.push(
        new google.maps.Marker({ map: preview.map, position: at(l.coords[0]), clickable: false, zIndex: z, opacity: l.faded ? 0.5 : 1, title: "Start", icon: icons.start }),
        new google.maps.Marker({ map: preview.map, position: at(l.coords[l.coords.length - 1]), clickable: false, zIndex: z + 1, opacity: l.faded ? 0.5 : 1, title: "Finish", icon: icons.finish }),
      );
    });
  }
  // ---------- route sketch (no map tiles: quick on a weak signal) ----------
  const routeCache = new Map();
  function routeData(routes) {
    const ride = state.ride;
    return Promise.all(
      routes.map(async (r) => {
        if (!routeCache.has(r.id)) {
          try {
            routeCache.set(r.id, await (await fetch(`${state.api}/rides/${ride.id}/routes/${r.id}?v=${r.version}`)).json());
          } catch (e) { routeCache.set(r.id, { features: [] }); }
        }
        return { route: r, role: r.role, geo: routeCache.get(r.id) };
      }),
    );
  }

  async function renderSketch() {
    drawPreview(false);
    const svg = $("sketch");
    const ride = state.ride;
    const routes = (ride.routes || []).filter((r) => r.visible !== false);
    svg.innerHTML = "";
    if (!routes.length) return;
    const datas = await routeData(routes);
    if (state.ride !== ride) return;
    const lines = [];
    datas.forEach((d) =>
      (d.geo.features || []).forEach((f) => {
        const g = f.geometry;
        if (g.type === "LineString") lines.push({ role: d.role, c: g.coordinates });
        if (g.type === "MultiLineString") g.coordinates.forEach((c) => lines.push({ role: d.role, c }));
      }),
    );
    if (!lines.length) return;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    lines.forEach((l) => l.c.forEach(([x, y]) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }));
    const W = svg.clientWidth || 600, H = svg.clientHeight || 190, pad = 12;
    const kx = Math.cos((((y0 + y1) / 2) * Math.PI) / 180);
    const s = Math.min((W - 2 * pad) / Math.max((x1 - x0) * kx, 1e-6), (H - 2 * pad) / Math.max(y1 - y0, 1e-6));
    const ox = (W - (x1 - x0) * kx * s) / 2, oy = (H - (y1 - y0) * s) / 2;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const step = (c) => Math.max(1, Math.floor(c.length / 1500));
    const path = (c) => c.filter((_, i) => i % step(c) === 0 || i === c.length - 1)
      .map(([x, y], i) => `${i ? "L" : "M"}${(ox + (x - x0) * kx * s).toFixed(1)},${(oy + (y1 - y) * s).toFixed(1)}`).join("");
    lines
      .sort((a, b) => (a.role === "main") - (b.role === "main"))
      .forEach((l) => {
        const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
        p.setAttribute("d", path(l.c));
        p.setAttribute("fill", "none");
        p.setAttribute("stroke", l.role === "main" ? Geo.ROUTE_COLORS.main : Geo.ROUTE_COLORS.alt);
        // alternates: solid, in their own colour (as on the map)
        p.setAttribute("stroke-width", l.role === "main" ? "3" : "2");
        p.setAttribute("stroke-linejoin", "round");
        svg.appendChild(p);
      });
  }

  // ---------- status ----------
  function renderStatusActions() {
    const r = state.ride;
    const box = $("status-actions");
    box.textContent = "";
    const add = (label, cls, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.textContent = label;
      b.addEventListener("click", () => fn(b));
      box.appendChild(b);
      return b;
    };
    if (r.status === "archived") {
      add("Reopen as live", "", (b) => busy(b, async () => {
        state.ride = await api("POST", `/admin/rides/${r.id}/unarchive`);
        renderRide();
        toast("Ride reopened");
      }));
    } else {
      const note = document.createElement("p");
      note.className = "hint";
      note.style.flexBasis = "100%";
      note.textContent = r.status === "live"
        ? "Archive when the ride is over: your tracker's pings are copied into storage and the ride moves to past rides."
        : "The ride goes live automatically at the start date.";
      box.appendChild(note);
      if (r.status === "live") {
        add("Archive ride", "", (b) => armThen(b, "Tap again to archive", () => busy(b, async () => {
          state.ride = await api("POST", `/admin/rides/${r.id}/archive`, {});
          renderRide();
          toast(`Archived with ${state.ride.trackPoints} GPS points`);
        })));
      }
    }
  }

  // ---------- recorded tracks ----------

  const TRAIL_SIMPLIFY_M = 5;    // drop points within 5 m of the line through their neighbours
  const TRAIL_MAX_GAP_S = 300;   // but keep at least one point every 5 minutes

  // GPX text → [[unixSec, lon, lat, ele?], …], thinned for storage.
  function trailFromGpx(text, name) {
    const pts = Geo.parseTrack(text, name)
      .features.map((f) => [f.geometry.coordinates[0], f.geometry.coordinates[1], Math.round(Date.parse(f.properties.timestamp) / 1000), f.geometry.coordinates[2]])
      .filter((p) => Number.isFinite(p[2]))
      .sort((a, b) => a[2] - b[2]);
    if (!pts.length) throw new Error(`${name}: no timestamped track points (export the activity as GPX)`);
    const kept = new Set(Geo.simplify(pts, TRAIL_SIMPLIFY_M));
    const out = [];
    let last = -Infinity;
    pts.forEach((p, i) => {
      if (kept.has(p) || p[2] - last >= TRAIL_MAX_GAP_S || i === pts.length - 1) {
        out.push(Number.isFinite(p[3]) ? [p[2], p[0], p[1], p[3]] : [p[2], p[0], p[1]]);
        last = p[2];
      }
    });
    return { points: out, raw: pts.length };
  }

  const dayLabel = (ms, tz) => new Date(ms).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: tz });

  // Which riding days have a recorded track, and which still don't.
  async function renderTrailDays() {
    const r = state.ride;
    const box = $("trail-days");
    $("btn-trail-clear").hidden = !(r.trailPoints > 0);
    box.textContent = r.status === "planned" && !(r.trailPoints > 0) ? "Nothing to add until the ride starts." : "Checking…";
    if (r.status === "planned" && !(r.trailPoints > 0)) return;
    try {
      const [track, trail] = await Promise.all([
        r.status === "planned" ? { features: [] } : fetch(`${state.api}/rides/${r.id}/track`, { cache: "no-store" }).then((x) => x.json()),
        r.trailPoints > 0 ? fetch(`${state.api}/rides/${r.id}/trail?v=${r.trailVersion}`).then((x) => x.json()) : [],
      ]);
      if (state.ride !== r) return;
      const days = new Map(); // key → {label, tz, pings, trail}
      const add = (ms, lon, lat, field) => {
        const tz = Geo.tzAt(lon, lat);
        const key = Geo.dateKey(ms, tz);
        if (!days.has(key)) days.set(key, { key, label: dayLabel(ms, tz), tz, pings: 0, trail: 0 });
        days.get(key)[field]++;
      };
      (track.features || []).forEach((f) => add(Date.parse(f.properties.timestamp), ...f.geometry.coordinates.slice(0, 2), "pings"));
      trail.forEach((q) => add(q[0] * 1000, q[1], q[2], "trail"));
      box.textContent = "";
      const removed = (r.excluded || []).filter((x) => !Progress.isRestMark(x)).map((x, i) => ({ ...x, i, sortKey: x.from })); // rest days are set on the Studio home
      if (!days.size && !removed.length) return (box.textContent = "No GPS pings yet.");
      // Days with data, and removed days (struck through), in date order.
      const chips = [...days.values()].map((d) => ({ d, sortKey: new Date(Geo.zonedToUtc([...d.key.split("-").map(Number), 0, 0, 0], d.tz)).toISOString() }))
        .concat(removed.map((x) => ({ x, sortKey: x.sortKey })))
        .sort((a, b) => a.sortKey.localeCompare(b.sortKey));
      const panel = document.createElement("div");
      panel.className = "day-action";
      panel.hidden = true;
      chips.forEach(({ d, x }) => {
        const chip = document.createElement("button");
        chip.type = "button";
        if (d) {
          chip.className = "trail-day" + (d.trail ? " ok" : "");
          chip.textContent = `${d.label} ${d.trail ? "✓" : "–"}`;
          chip.title = (d.trail ? `${d.trail} recorded points` : "No recorded track yet: straight lines between pings") + " · tap to remove this day";
          chip.addEventListener("click", () => showDayAction(panel, chip, { day: d }));
        } else {
          chip.className = "trail-day removed";
          chip.textContent = x.label || fmtRange(x);
          chip.title = "Removed · tap to restore";
          chip.addEventListener("click", () => showDayAction(panel, chip, { removed: x }));
        }
        box.appendChild(chip);
      });
      box.appendChild(panel);
      const missing = [...days.values()].filter((d) => !d.trail && d.pings > 1).length;
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = missing ? `✓ = recorded track added · – = straight lines between pings (${missing} day${missing > 1 ? "s" : ""})` : "Every day has a recorded track.";
      box.appendChild(note);
    } catch (err) {
      box.textContent = "Couldn't load the ride's days right now.";
    }
  }

  // ---------- removing a day (accidental recordings) ----------

  function fmtRange(x) {
    const tz = rideTimezone(state.ride).tz;
    const f = (iso) => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
    return `${f(x.from)} – ${f(x.to)}`;
  }

  // The panel under the chips: remove a day, or restore a removed one.
  function showDayAction(panel, chip, { day, removed }) {
    const box = chip.parentElement;
    box.querySelectorAll(".trail-day.picked").forEach((c) => c.classList.remove("picked"));
    if (panel._for === chip && !panel.hidden) { panel.hidden = true; panel._for = null; return; }
    chip.classList.add("picked");
    panel._for = chip;
    panel.hidden = false;
    panel.textContent = "";
    const text = document.createElement("p");
    const row = document.createElement("div");
    row.className = "row";
    const go = document.createElement("button");
    go.type = "button";
    go.className = "small" + (day ? " danger" : "");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "small";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => { panel.hidden = true; panel._for = null; chip.classList.remove("picked"); });
    if (day) {
      const parts = [day.pings && `${day.pings} GPS ping${day.pings > 1 ? "s" : ""}`, day.trail && "its recorded track"].filter(Boolean);
      text.textContent = `Remove ${day.label}? Hides ${parts.join(" and ")} and any photos or videos taken that day, everywhere on the site. Nothing is deleted from your tracker's account or your photos, and you can restore it here.`;
      go.textContent = `Remove ${day.label}`;
      go.addEventListener("click", () => armThen(go, "Tap again to remove", () => busy(go, async () => {
        const [y, m, d] = day.key.split("-").map(Number);
        const next = new Date(Date.UTC(y, m - 1, d + 1));
        const from = Geo.zonedToUtc([y, m, d, 0, 0, 0], day.tz);
        const to = Geo.zonedToUtc([next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, 0], day.tz) - 1000;
        const excluded = [...(state.ride.excluded || []), { from: new Date(from).toISOString(), to: new Date(to).toISOString(), label: day.label }];
        state.ride = await api("PUT", `/admin/rides/${state.ride.id}`, { excluded });
        renderRide();
        toast(`${day.label} removed`);
      })));
    } else {
      text.textContent = `${removed.label || "This time"} is removed (${fmtRange(removed)}). Restore its GPS pings, recorded track and photos?`;
      go.textContent = "Restore";
      go.addEventListener("click", () => busy(go, async () => {
        const excluded = (state.ride.excluded || []).filter((x) => !(x.from === removed.from && x.to === removed.to));
        state.ride = await api("PUT", `/admin/rides/${state.ride.id}`, { excluded });
        renderRide();
        toast(`${removed.label || "Range"} restored`);
      }));
    }
    text.className = "hint";
    row.append(go, cancel);
    panel.append(text, row);
  }

  $("trail-file").addEventListener("change", async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    if (!files.length) return;
    const msg = $("trail-msg");
    msg.className = "hint";
    const done = [];
    try {
      for (const file of files) {
        msg.textContent = `Reading ${file.name}…`;
        const { points, raw } = trailFromGpx(await gpxTextFrom(await file.arrayBuffer()), file.name);
        msg.textContent = `Uploading ${file.name} (${points.length.toLocaleString()} of ${raw.toLocaleString()} points kept)…`;
        state.ride = await api("PUT", `/admin/rides/${state.ride.id}/trail`, { points });
        done.push(file.name);
      }
      msg.className = "hint ok";
      msg.textContent = `Added ${done.length} recorded track${done.length > 1 ? "s" : ""}.`;
    } catch (err) {
      msg.className = "hint bad";
      msg.textContent = (done.length ? `Added ${done.join(", ")}. ` : "") + err.message;
    }
    renderRide();
  });

  // ---------- Recorded tracks by themselves (beta): Garmin Connect / Ride with GPS ----------
  // The Worker adds finished rides as they come. Anything it couldn't finish
  // (long recordings on a free Worker), and "Add to this ride", is done here
  // with trailFromGpx: the same steps as "Add GPX files".

  const at = { status: null, working: new Set(), checking: null };
  const AT_SETUP = "guide/recorded-tracks.html";
  const atSources = () => Object.entries(at.status || {}).filter(([, s]) => s && s.configured);
  const atConnected = () => atSources().filter(([, s]) => s.connected);
  // Connected and switched on (the switches show when two services are connected).
  const atActive = () => atConnected().filter(([, s]) => !s.paused);

  async function atLoad(fresh) {
    if (!at.status || fresh) at.status = await api("GET", "/admin/autotrack").catch(() => null);
    return at.status;
  }

  // A file from Garmin Connect (ZIP with a FIT, or a GPX) or Ride with GPS (GPX),
  // or one picked by hand, as GPX text for trailFromGpx.
  async function gpxTextFrom(buffer) {
    const { bytes } = await FitFile.unzipFirst(new Uint8Array(buffer));
    return FitFile.isFit(bytes) ? FitFile.fitToGpx(FitFile.fitRecords(bytes)) : new TextDecoder().decode(bytes);
  }

  async function atAdd(src, x, rideId) {
    if (at.working.has(`${src}:${x.id}`)) return;
    at.working.add(`${src}:${x.id}`);
    try {
      const res = await fetch(`${state.api}/admin/autotrack/${src}/file/${x.id}`, { headers: { Authorization: `Bearer ${state.pw}` }, cache: "no-store" });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `Download failed (${res.status})`);
      const { points, raw } = trailFromGpx(await gpxTextFrom(await res.arrayBuffer()), `${x.name || x.id}`);
      const ride = await api("PUT", `/admin/rides/${rideId}/trail`, { points });
      at.status = await api("POST", `/admin/autotrack/${src}/done/${x.id}`, { ride: rideId, points: points.length, raw });
      if (state.ride && state.ride.id === rideId) state.ride = ride;
      return ride;
    } finally {
      at.working.delete(`${src}:${x.id}`);
    }
  }

  // Opening Base Camp: ask for new rides, then finish what the Worker left.
  function atOnOpen() {
    if (at.checking) return at.checking;
    at.checking = (async () => {
      await atLoad(true);
      for (const [src] of atActive()) {
        try { at.status = await api("POST", `/admin/autotrack/${src}/check`); } catch (e) { /* shown via status.error */ }
      }
      let n = 0;
      for (const [src, s] of atActive()) {
        for (const x of s.pending || []) {
          if (!x.ride) continue;
          try { await atAdd(src, x, x.ride); n++; } catch (e) { toast(`${s.label}: ${x.name || x.id}: ${e.message}`, true); }
        }
      }
      if (n) toast(`Added ${n} ride${n > 1 ? "s" : ""} by themselves`);
      if (state.ride) {
        state.ride = await api("GET", `/rides/${encodeURIComponent(state.ride.id)}`).catch(() => state.ride);
        renderRide();
      }
    })().catch(() => {}).finally(() => { at.checking = null; });
    return at.checking;
  }

  const atDate = (iso) => iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: rideTimezone(state.ride).tz }) : "";
  const atAgo = (iso) => {
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    return !iso ? "not yet" : m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : atDate(iso);
  };

  async function renderAutotrack() {
    const r = state.ride;
    const box = $("autotrack");
    const all = await atLoad();
    if (state.ride !== r) return;
    box.hidden = !all;
    if (!all) return;
    const hint = $("at-hint"), list = $("at-list");
    list.textContent = "";
    const rw = all.rwgps || {}, srcs = atSources(), on = atConnected();
    $("btn-rwgps-connect").hidden = !(rw.configured && !rw.connected);
    $("btn-rwgps-off").hidden = !rw.connected;
    $("btn-at-check").hidden = !atActive().length;
    $("at-who").textContent = on.length > 1 ? "" : on.map(([, s]) => `${s.label}${s.name ? ` (${s.name})` : ""} · checked ${atAgo(s.checked)}`).join("  ·  ");
    // Two services connected: an on/off switch for each, to compare them.
    const sw = $("at-switch");
    sw.textContent = "";
    sw.hidden = on.length < 2;
    on.forEach(([src, s]) => {
      const lab = document.createElement("label");
      lab.className = "at-sw";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !s.paused;
      cb.setAttribute("role", "switch");
      const txt = document.createElement("span");
      txt.innerHTML = `<b></b><small></small>`;
      txt.querySelector("b").textContent = s.label;
      txt.querySelector("small").textContent = s.paused ? "Off: not checked" : `On · checked ${atAgo(s.checked)}`;
      cb.addEventListener("change", async () => {
        cb.disabled = true;
        try {
          at.status = await api("POST", `/admin/autotrack/${src}/switch`, { on: cb.checked });
          if (at.status[src] && at.status[src].paused === undefined) throw new Error("Paste the latest Worker code into Cloudflare to use these switches");
          toast(`${s.label} ${cb.checked ? "on" : "off"}`);
        } catch (e) { cb.checked = !cb.checked; toast(e.message, true); }
        cb.disabled = false;
        renderAutotrack();
      });
      lab.append(cb, txt);
      sw.appendChild(lab);
    });
    hint.textContent = "";
    hint.className = "hint";
    if (!srcs.length) {
      hint.append("Have finished rides added here by themselves, from Garmin Connect or Ride with GPS, exactly like Add GPX files. ");
      const a = document.createElement("a");
      a.href = AT_SETUP;
      a.textContent = "Set it up";
      hint.append(a, " (optional, free).");
      return;
    }
    const errors = srcs.map(([, s]) => s.error).filter(Boolean);
    if (errors.length) { hint.className = "hint bad"; hint.textContent = errors.join(" "); }
    else if (!on.length) { hint.textContent = "Sign in to Ride with GPS once. After that, each ride that reaches it during this ride's dates is added here, like Add GPX files."; return; }
    else hint.textContent = "Rides recorded during this ride's dates are added by themselves: short ones right away, full days when you open this page. Walks, drives and indoor rides are left out; add one by hand below if you want it.";
    const lo = r.startUtc ? Date.parse(r.startUtc) - 3 * 86400000 : -Infinity;
    const hi = (r.endUtc ? Date.parse(r.endUtc) : Date.now()) + 3 * 86400000;
    const near = (x) => x.departed && Date.parse(x.departed) >= lo && Date.parse(x.departed) <= hi;
    const both = on.length > 1;
    const row = (src, s, x, right) => {
      const li = document.createElement("li");
      const what = document.createElement("span");
      what.className = "what";
      const a = document.createElement("a");
      a.href = x.url || "#";
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = x.name || `Activity ${x.id}`;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = " · " + [both ? s.label : "", atDate(x.departed), x.km ? `${x.km} km` : "", x.points ? `${x.points.toLocaleString()} points kept` : "", x.why || ""].filter(Boolean).join(" · ");
      what.append(a, meta);
      li.append(what, right);
      list.appendChild(li);
    };
    for (const [src, s] of on) {
      const added = (s.log || []).filter((x) => x.result === "added" && x.ride === r.id);
      added.forEach((x) => { const t = document.createElement("span"); t.className = "ok"; t.textContent = "✓ added"; row(src, s, x, t); });
      (s.pending || []).filter((x) => x.ride === r.id).forEach((x) => { const t = document.createElement("span"); t.className = "meta"; t.textContent = "adding…"; row(src, s, x, t); });
      (s.unmatched || []).filter((x) => near(x) && !added.some((y) => y.id === x.id)).forEach((x) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = "Add to this ride";
        b.addEventListener("click", () => busy(b, async () => {
          await atAdd(src, x, r.id);
          toast(`${x.name || "Ride"} added`);
          renderRide();
        }));
        row(src, s, x, b);
      });
    }
    if (!list.children.length) {
      const li = document.createElement("li");
      li.className = "meta";
      li.textContent = r.status === "planned" ? "Nothing yet: rides are added once this ride starts." : "No rides for these dates yet.";
      list.appendChild(li);
    }
  }

  $("btn-rwgps-connect").addEventListener("click", (e) => busy(e.currentTarget, async () => {
    store.set("rwgps.returnRide", state.ride ? state.ride.id : "");
    const { url } = await api("POST", "/admin/rwgps/connect", { back: location.href.split("#")[0] });
    location.href = url;
  }));
  $("btn-at-check").addEventListener("click", (e) => busy(e.currentTarget, async () => {
    const before = new Set(atConnected().flatMap(([src, s]) => (s.log || []).filter((x) => x.result === "added").map((x) => `${src}:${x.id}:${x.at}`)));
    await atOnOpen();
    const n = atConnected().flatMap(([src, s]) => (s.log || []).filter((x) => x.result === "added").map((x) => `${src}:${x.id}:${x.at}`)).filter((k) => !before.has(k)).length;
    toast(n ? `Added ${n} ride${n > 1 ? "s" : ""}` : "Nothing new");
    renderRide();
  }));
  $("btn-rwgps-off").addEventListener("click", (e) =>
    armThen(e.currentTarget, "Tap again to disconnect", () => busy(e.currentTarget, async () => {
      at.status = await api("POST", "/admin/rwgps/disconnect");
      toast("Ride with GPS disconnected");
      renderAutotrack();
    })),
  );

  $("btn-trail-clear").addEventListener("click", (e) =>
    armThen(e.currentTarget, "Tap again to remove all", () =>
      busy(e.currentTarget, async () => {
        state.ride = await api("DELETE", `/admin/rides/${state.ride.id}/trail`);
        $("trail-msg").textContent = "";
        renderRide();
        toast("Recorded tracks removed");
      }),
    ),
  );

  $("btn-delete").addEventListener("click", (e) =>
    armThen(e.currentTarget, "Tap again to delete for good", () =>
      busy(e.currentTarget, async () => {
        await api("DELETE", `/admin/rides/${state.ride.id}`);
        toast("Ride deleted");
        state.ride = null;
        leaveRide(null);
      }),
    ),
  );

  $("btn-back").addEventListener("click", () => {
    if (state.dirty && !$("btn-back").dataset.armed) {
      $("btn-back").dataset.armed = "1";
      $("btn-back").textContent = "‹ Leave without saving?";
      return setTimeout(() => { delete $("btn-back").dataset.armed; $("btn-back").textContent = backLabel; }, 4000);
    }
    delete $("btn-back").dataset.armed;
    $("btn-back").textContent = backLabel;
    setDirty(false);
    leaveRide(state.ride?.id);
  });

  // Two-tap confirm for anything destructive (dialogs don't work everywhere).
  function armThen(btn, armedText, fn) {
    if (btn.classList.contains("armed")) {
      btn.classList.remove("armed");
      clearTimeout(btn._t);
      btn.textContent = btn._label;
      return fn();
    }
    btn._label = btn.textContent;
    btn.classList.add("armed", "danger");
    btn.textContent = armedText;
    btn._t = setTimeout(() => {
      btn.classList.remove("armed");
      btn.textContent = btn._label;
    }, 4000);
  }

  // Open straight to a ride if the URL says so (#ride=<id>).
  window.addEventListener("hashchange", () => {
    const m = /^#ride=([a-z0-9-]+)$/.exec(location.hash);
    if (m && state.pw && (!state.ride || state.ride.id !== m[1])) openRide(m[1]);
  });

  const initialHash = location.hash;
  boot().then(() => {
    // Back from Ride with GPS's sign-in (#rwgps=connected|declined|failed).
    const rwBack = /^#rwgps=(\w+)$/.exec(initialHash);
    if (rwBack) {
      const back = store.get("rwgps.returnRide");
      store.del("rwgps.returnRide");
      history.replaceState(null, "", location.pathname + location.search);
      const msg = { connected: "Ride with GPS connected", declined: "Ride with GPS: not connected (permission not given)", failed: "Ride with GPS sign-in didn't finish: try Connect again" }[rwBack[1]] || "Ride with GPS: something went wrong";
      toast(msg, rwBack[1] !== "connected");
      if (back && state.pw && !$("view-list").hidden) openRide(back);
    }
    const m = /^#ride=([a-z0-9-]+)$/.exec(initialHash);
    if (m && state.pw && !$("view-list").hidden) openRide(m[1]);
    // Ask Garmin Connect / Ride with GPS for new rides; finish what the Worker left.
    if (state.pw) atOnOpen();
  });
}
