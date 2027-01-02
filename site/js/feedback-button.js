/**
 * feedback-button.js — a small "Feedback" button at the bottom of every Ride
 * Studio page (rider pages; on the shared map, album and rides list only for
 * the rider, and for another rider looking in from their Friends' rides).
 *
 * Opens a short form: what kind (not working / idea / setup help), what
 * happened, and an optional screenshot (taken of this page, or a picture you
 * choose). Send posts it to Evan's feedback Worker (ride-studio-feedback),
 * which files it as an issue on github.com/ProfB-1111/ride-studio with the
 * details that help: Ride Studio version, page, phone or computer, browser,
 * app or browser tab, screen size, online or not. The setup guide's "Stuck?
 * Ask Evan" buttons (button.ask) open it as Setup help, with the step's name. The rider needs no GitHub
 * account. If that can't be reached, the GitHub form is the fallback, filled
 * in the same way. No passwords, keys or Worker address are sent. The optional
 * contact info goes only to Evan's private storage, never into the issue or
 * the GitHub form.
 */
(function () {
  "use strict";
  const KIT = "ProfB-1111/ride-studio";
  const RELAY = "https://ride-studio-feedback.benej435.workers.dev/feedback";
  // html2canvas-pro: the maintained copy of html2canvas. The original stops with
  // "unsupported color function" on the Live map's and guide's mixed colours.
  const H2C = "https://cdn.jsdelivr.net/npm/html2canvas-pro@2.6.6/dist/html2canvas-pro.min.js";
  const H2C_HASH = "sha384-6qZO6lryREJ+dPJtvG/S58G/8Jm3fc7nfePtV+qTf0t/8rQ5w2BoZQKibkUPIDki";
  const script = document.currentScript;
  const base = new URL("../", script ? script.src : location.href).href; // the site/ folder
  const rel = location.href.startsWith(base) ? location.href.slice(base.length).split(/[?#]/)[0] : location.pathname;
  const ss = (k) => { try { return sessionStorage.getItem(k) || ""; } catch (e) { return ""; } };
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

  // Followers on the shared map, album and rides list don't get it. The rider
  // does, and so do other riders who open them from Friends' rides: only a Ride
  // Studio shows these pages in a frame, so a frame means a rider is looking.
  const followerPage = /^(index\.html)?(\?|$)|^(album|rides)\.html/.test(rel);
  const framed = window.top !== window;
  if (framed ? !followerPage : followerPage && ss("rs.app") !== "rider") return;

  const PAGES = [
    [/^studio\.html/, "Ride Studio page", "Studio"],
    [/^admin\.html/, "Base Camp (admin page)", "Base Camp"],
    [/^routes\.html/, "Route workshop", "Workshop"],
    [/^plan\//, "Offline planner", "Planner"],
    [/^go\.html/, "Not sure", "Go somewhere"],
    [/^album\.html/, "Photo album", "Photo album"],
    [/^rides\.html/, "Not sure", "Rides"],
    [/^(setup\.html|guide\/)/, "Setup guide", "Setup guide"],
    [/^(index\.html)?(\?|$)/, "Live map", "Live map"],
  ];
  const page = PAGES.find(([re]) => re.test(rel)) || [null, "Not sure", document.title || rel];

  function browser() {
    const ua = navigator.userAgent;
    const os = /iPhone|iPad/.test(ua) ? (/iPad/.test(ua) ? "iPad" : "iPhone") : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
    const m = ua.match(/(Edg|OPR|SamsungBrowser|Firefox|CriOS|FxiOS|Chrome|Version)\/(\d+)/);
    const names = { Edg: "Edge", OPR: "Opera", SamsungBrowser: "Samsung Internet", CriOS: "Chrome", FxiOS: "Firefox", Version: "Safari" };
    const name = m ? `${names[m[1]] || m[1]} ${m[2]}` : "Browser";
    return os ? `${name} on ${os}` : name;
  }
  const phoneOrComputer = () => (/iPhone|Android.*Mobile/.test(navigator.userAgent) ? "Phone" : /iPad|Android/.test(navigator.userAgent) ? "Tablet" : "Computer");

  let version = "";
  fetch(new URL("version.json", base).href, { cache: "no-cache" }).then((r) => r.json()).then((v) => (version = v.version || "")).catch(() => {});

  // ---------- the button, at the end of the page ----------
  const css = document.createElement("style");
  css.textContent = `
    .rs-fb-foot { display: flex; justify-content: center; padding: 14px 16px 18px; }
    .rs-fb-btn { display: inline-flex; align-items: center; gap: 6px; font: 600 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif; color: #9fb0a8; background: transparent; border: 1px solid #3a4448; border-radius: 999px; padding: 8px 14px; min-height: 36px; cursor: pointer; }
    .rs-fb-btn:hover, .rs-fb-btn:focus-visible { color: #eef0ea; border-color: #6b7a74; outline: none; }
    dialog.rs-fb { width: min(460px, calc(100vw - 20px)); max-height: calc(100dvh - 20px); border: 0; border-radius: 16px; padding: 18px; background: #161d20; color: #eef0ea; font: 15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 12px 40px rgba(0,0,0,.45); }
    dialog.rs-fb::backdrop { background: rgba(0,0,0,.55); }
    .rs-fb h2 { margin: 0 0 4px; font-size: 1.15rem; }
    .rs-fb .sub { margin: 0 0 12px; color: #9fb0a8; font-size: .88rem; }
    .rs-fb .kinds { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin-bottom: 10px; }
    .rs-fb .kinds button { font: 600 13px system-ui, sans-serif; min-height: 40px; border-radius: 10px; border: 1px solid #3a4448; background: #1d262a; color: #cfd8d3; cursor: pointer; padding: 4px 6px; }
    .rs-fb .kinds button[aria-pressed="true"] { background: #ff6a2b; border-color: #ff6a2b; color: #1a0f08; }
    .rs-fb textarea { width: 100%; box-sizing: border-box; min-height: 110px; font: 15px/1.4 system-ui, sans-serif; color: #eef0ea; background: #0f1517; border: 1px solid #3a4448; border-radius: 10px; padding: 10px; resize: vertical; }
    .rs-fb .reach { display: block; margin: 10px 0 0; font-size: .88rem; color: #cfd8d3; }
    .rs-fb .reach input { display: block; width: 100%; box-sizing: border-box; margin-top: 4px; min-height: 42px; font: 15px/1.4 system-ui, sans-serif; color: #eef0ea; background: #0f1517; border: 1px solid #3a4448; border-radius: 10px; padding: 8px 10px; }
    .rs-fb .reach small { display: block; margin-top: 4px; font-size: .8rem; color: #9fb0a8; }
    .rs-fb .shot { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 6px; }
    .rs-fb .shot button, .rs-fb .shot label, .rs-fb .row button { font: 600 13px system-ui, sans-serif; min-height: 38px; border-radius: 9px; border: 1px solid #3a4448; background: #1d262a; color: #eef0ea; cursor: pointer; padding: 0 12px; display: inline-flex; align-items: center; }
    .rs-fb .shot label { margin: 0; }
    .rs-fb .shot input { display: none; }
    .rs-fb .preview { display: none; margin: 6px 0; }
    .rs-fb .preview.on { display: block; }
    .rs-fb .preview img { max-width: 100%; max-height: 180px; border-radius: 8px; border: 1px solid #3a4448; display: block; }
    .rs-fb details { margin: 8px 0; font-size: .85rem; color: #9fb0a8; }
    .rs-fb details dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 10px; margin: 6px 0 0; }
    .rs-fb details dd { margin: 0; color: #cfd8d3; overflow-wrap: anywhere; }
    .rs-fb .row { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; margin-top: 12px; }
    .rs-fb .row .go { background: #ff6a2b; border-color: #ff6a2b; color: #1a0f08; }
    .rs-fb .msg { font-size: .85rem; color: #ffcf7a; min-height: 1.2em; margin-top: 6px; }
    .rs-fb .note { font-size: .8rem; color: #9fb0a8; margin: 6px 0 0; }
    .rs-fb .msg.ok { color: #8fe0a8; }
    .rs-fb.sent [data-cancel], .rs-fb.sent .note { display: none; }
    .rs-fb .msg a, .rs-fb .note a { color: #ffb68f; }
    .rs-fb .row button[disabled] { opacity: .55; cursor: default; }
  `;
  document.head.appendChild(css);

  function addButton() {
    if (document.querySelector(".rs-fb-foot")) return;
    const foot = document.createElement("div");
    foot.className = "rs-fb-foot";
    foot.innerHTML = '<button type="button" class="rs-fb-btn" aria-haspopup="dialog"><svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4z"/></svg>Feedback</button>';
    foot.querySelector("button").addEventListener("click", openForm);
    // Inside the page's own scrolling area where there is one (the planner's
    // sheet, Studio's main column, the live map's side column, Go somewhere's
    // search panel), under the album's elevation profile, else at the end of
    // the page. So the maps and photos keep the whole height of the window.
    const host = document.querySelector("main#home") || document.querySelector(".sheet") || document.querySelector("aside.panel") ||
      document.querySelector(".layout > aside.sidebar") || document.querySelector(".glayout > section.panel") || document.querySelector(".alayout > section.where") || document.body;
    host.appendChild(foot);
    document.documentElement.classList.add("rs-fb-on");
  }

  // ---------- the form ----------
  const KINDS = [
    ["bug", "Not working", "1-bug.yml"],
    ["idea", "Idea", "2-idea.yml"],
    ["help", "Setup help", "3-setup-help.yml"],
  ];
  const WHAT = "What happened, or what would you like? Steps to see it help a lot.", REACH = "How can I reach you if I have questions? (optional)";
  let shot = null; // { blob, url }

  // Friends' rides, the guide's step, or the How to job that's open.
  const where = () => framed ? "opened from a friend's Ride Studio (Friends' rides)" : (/^guide\//.test(rel) ? (document.querySelector(".how:not([hidden]) h1") || document.querySelector("main h1"))?.innerText.replace(/\s+/g, " ").trim() || "" : "");

  function details() {
    return [
      ["Ride Studio", version || "unknown"],
      ["Page", page[2]],
      ...(where() ? [["Where", where()]] : []),
      ["Device", phoneOrComputer()],
      ["Browser", browser()],
      ["Opened as", standalone ? "installed app" : "browser tab"],
      ["Screen", `${screen.width}×${screen.height}, window ${innerWidth}×${innerHeight}`],
      ["Connection", navigator.onLine ? "online" : "offline"],
    ];
  }

  function openForm(e) {
    let d = document.querySelector("dialog.rs-fb");
    if (!d) d = build();
    const dl = d.querySelector("dl");
    dl.innerHTML = "";
    details().forEach(([k, v]) => { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; dl.append(dt, dd); });
    d.querySelector(".msg").textContent = "";
    if (e?.target.closest?.("button.ask")) d.querySelector('[data-kind="help"]').click();
    d.showModal ? d.showModal() : d.setAttribute("open", "");
    loadH2c().catch(() => {}); // ready by the time Screenshot this page is tapped
  }

  // The screenshot tool, fetched once (tried again if there was no signal).
  let h2c = null;
  function loadH2c() {
    if (typeof html2canvas === "function") return Promise.resolve();
    return (h2c = h2c || new Promise((ok, no) => {
      const s = document.createElement("script");
      s.src = H2C; s.integrity = H2C_HASH; s.crossOrigin = "anonymous";
      s.onload = ok;
      s.onerror = () => { h2c = null; s.remove(); no(new Error("needs signal the first time")); };
      document.head.appendChild(s);
    }));
  }

  function build() {
    const d = document.createElement("dialog");
    d.className = "rs-fb";
    d.setAttribute("aria-label", "Send feedback");
    d.innerHTML = `<h2>Feedback</h2><p class="sub">Goes straight to Evan, who makes Ride Studio. Your comments and picture are posted publicly on GitHub, so never include passwords, keys or your Worker address, and check the screenshot doesn't show them.</p>
      <div class="kinds" role="group" aria-label="What kind">${KINDS.map(([k, l], i) => `<button type="button" data-kind="${k}" aria-pressed="${i === 0}">${l}</button>`).join("")}</div>
      <textarea placeholder="${WHAT}" aria-label="Your comments"></textarea>
      <label class="reach"><span data-reach>${REACH}</span><input type="text" data-contact maxlength="200" placeholder="Email or phone number" autocomplete="email" autocapitalize="none" spellcheck="false"><small>Only Evan sees this. It isn't posted on GitHub, and it's deleted after 6 months.</small></label>
      <div class="shot"><button type="button" data-shot>Screenshot this page</button><label>Choose a picture<input type="file" accept="image/*"></label><button type="button" data-clear hidden>Remove picture</button></div>
      <div class="preview"><img alt="Screenshot to attach"></div>
      <details><summary>Details added for you</summary><dl></dl></details>
      <div class="msg" aria-live="polite"></div>
      <div class="row"><button type="button" data-cancel>Cancel</button><button type="button" class="go" data-send>Send</button></div>
      <p class="note">Have a GitHub account? You can also <a href="#" data-go>use the form on GitHub</a> instead.</p>`;
    document.body.appendChild(d);
    let kind = "bug";
    d.querySelectorAll("[data-kind]").forEach((b) => b.addEventListener("click", () => {
      kind = b.dataset.kind;
      d.querySelectorAll("[data-kind]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      const help = kind === "help";
      d.querySelector("textarea").placeholder = help ? "Where are you stuck, and what do you see? A screenshot helps a lot." : WHAT;
      d.querySelector("[data-reach]").textContent = help ? "How can I reach you with the answer? (optional)" : REACH;
    }));
    // Switching kinds leaves the text box selected, so the phone's keyboard stays up.
    d.querySelector(".kinds").addEventListener("mousedown", (e) => e.preventDefault());
    const say = (t) => (d.querySelector(".msg").textContent = t);
    const setShot = (blob) => {
      if (shot) URL.revokeObjectURL(shot.url);
      shot = blob ? { blob, url: URL.createObjectURL(blob) } : null;
      d.querySelector(".preview img").src = shot ? shot.url : "";
      d.querySelector(".preview").classList.toggle("on", !!shot);
      d.querySelector("[data-clear]").hidden = !shot;
    };
    d.querySelector("input[type=file]").addEventListener("change", (e) => { const f = e.target.files[0]; if (f) setShot(f); e.target.value = ""; });
    d.querySelector("[data-clear]").addEventListener("click", () => setShot(null));
    d.querySelector("[data-shot]").addEventListener("click", async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      say("Taking the screenshot…");
      try {
        await loadH2c();
        await new Promise((r) => setTimeout(r, 50)); // let the line above show; the form itself is left out of the picture
        const off = offScreen();
        let drawing;
        // html2canvas copies the page before it first waits, so the stand-ins are only needed for this call.
        try { drawing = html2canvas(document.body, { backgroundColor: getComputedStyle(document.body).backgroundColor || "#111", useCORS: true, logging: false, imageTimeout: 6000, x: scrollX, y: scrollY, width: innerWidth, height: innerHeight, scale: Math.min(2, devicePixelRatio || 1), ignoreElements: (el) => el.classList?.contains("rs-fb") || off.skip.has(el), onclone: sizeSvgs }); }
        finally { off.done(); }
        const canvas = await drawing;
        const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.92)); // much quicker than PNG on a phone
        setShot(blob);
        say("Maps can come out blank in this kind of screenshot; if so, use your phone's own screenshot and Choose a picture.");
      } catch (err) {
        say(`Couldn't take it (${err.message}). Use your phone's own screenshot and Choose a picture.`);
      }
      b.disabled = false;
    });
    d.querySelector("[data-cancel]").addEventListener("click", () => d.close());
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
    const sayHtml = (h, ok) => { const m = d.querySelector(".msg"); m.innerHTML = h; m.classList.toggle("ok", !!ok); };
    d.addEventListener("close", () => { d.classList.remove("sent"); d.querySelector("[data-send]").textContent = "Send"; });
    d.querySelector("[data-send]").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      if (d.classList.contains("sent")) { d.close(); return; }
      const text = d.querySelector("textarea").value.trim();
      if (!text) { say("Write a line or two first."); d.querySelector("textarea").focus(); return; }
      const contact = d.querySelector("[data-contact]").value.trim();
      btn.disabled = true;
      sayHtml("Sending…");
      try {
        const image = shot ? await smallJpeg(shot.blob) : undefined;
        const res = await fetch(RELAY, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: kind === "help" ? "setup" : kind, text, page: page[2], version, details: Object.fromEntries(details().slice(2)), image, contact: contact || undefined }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || `error ${res.status}`);
        // A feedback service that can't keep contact info doesn't say contactSaved.
        const lost = contact && !out.contactSaved ? " Your contact info couldn't be saved this time, so check there for a reply." : "";
        sayHtml(`✓ Sent, thank you. <a href="${String(out.url).replace(/"/g, "")}" target="_blank" rel="noopener">See it on GitHub</a> (replies show there).${lost}`, true);
        if (!lost) d.querySelector("[data-contact]").value = "";
        d.querySelector("textarea").value = "";
        setShot(null);
        // Done: Send becomes Close, Cancel goes away (reset when reopened).
        d.classList.add("sent");
        btn.disabled = false;
        btn.textContent = "Close";
      } catch (err) {
        btn.disabled = false;
        const why = navigator.onLine ? (/fetch|network|load failed/i.test(err.message) ? "couldn't reach the feedback service" : err.message) : "no signal";
        sayHtml(`Not sent (${why.replace(/[<>&]/g, "")}). Your words are still here: try again in a bit, or <a href="#" data-go2>use the form on GitHub</a>.`);
        d.querySelector("[data-go2]")?.addEventListener("click", (ev) => { ev.preventDefault(); openGitHub(); });
      }
    });
    d.querySelector("[data-go]").addEventListener("click", (ev) => { ev.preventDefault(); openGitHub(); });
    async function openGitHub() {
      const text = d.querySelector("textarea").value.trim();
      if (!text) { say("Write a line or two first."); d.querySelector("textarea").focus(); return; }
      const info = details().map(([k, v]) => `- ${k}: ${v}`).join("\n");
      const body = `${text}\n\n${shot ? "(Screenshot: pasted below.)\n\n" : ""}---\n${info}`;
      const file = KINDS.find(([k]) => k === kind)[2];
      const q = new URLSearchParams({ template: file, version: version || "", browser: `${browser()} (${standalone ? "app" : "browser tab"})` });
      if (kind === "bug") { q.set("what", body); q.set("page", page[1]); q.set("device", phoneOrComputer() === "Computer" ? "Computer" : "Phone"); }
      else if (kind === "idea") q.set("idea", body);
      else q.set("stuck", body);
      // The picture can't travel in the address: copy it (or save it) to paste on GitHub.
      if (shot) {
        let copied = false;
        try {
          if (navigator.clipboard && window.ClipboardItem) {
            const png = shot.blob.type === "image/png" ? shot.blob : await toPng(shot.blob);
            await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
            copied = true;
          }
        } catch (e) { /* not allowed here */ }
        if (!copied) {
          const a = document.createElement("a");
          a.href = shot.url;
          a.download = `Ride_Studio_feedback_${new Date().toISOString().slice(0, 10)}.png`;
          document.body.appendChild(a); a.click(); a.remove();
        }
        say(copied ? "Picture copied: paste it into the form on GitHub." : "Picture saved: attach it to the form on GitHub.");
      }
      window.open(`https://github.com/${KIT}/issues/new?${q}`, "_blank", "noopener");
    }
    return d;
  }

  // html2canvas copies the whole page and downloads every picture on it again,
  // also the ones far below the screen (a ride's hundred photos). So anything
  // that doesn't show is copied as an empty box of the same size: what does show
  // stays exactly where it is. The page itself isn't touched.
  function offScreen() {
    const skip = new Set(), boxed = [];
    const EDGE = 60; // shadows reach a little further than their box
    const screenBox = { l: -EDGE, t: -EDGE, r: innerWidth + EDGE, b: innerHeight + EDGE };
    const WHOLE = /^(select|svg|canvas|video|textarea|input|iframe|style|link|script|br)$/i; // never taken apart
    // Does it, or anything in it, show within clip (the screen, less what scrolling boxes hide)?
    // "out" collects the outermost boxes inside it that don't.
    function shows(el, clip, out) {
      const cs = getComputedStyle(el);
      if (cs.display === "none") { out.push([el, null]); return false; }
      if (cs.position === "fixed") clip = screenBox;
      const r = el.getBoundingClientRect();
      const sized = r.width > 0 && r.height > 0;
      const inside = sized && r.right > clip.l && r.left < clip.r && r.bottom > clip.t && r.top < clip.b;
      if (WHOLE.test(el.tagName) || el.shadowRoot) { if (sized && !inside) out.push([el, cs]); return inside; }
      // Only a positioned box surely hides what sticks out of it.
      if (cs.position !== "static" && cs.overflowX !== "visible" && cs.overflowY !== "visible") clip = { l: Math.max(clip.l, r.left), t: Math.max(clip.t, r.top), r: Math.min(clip.r, r.right), b: Math.min(clip.b, r.bottom) };
      const inner = [];
      let any = inside;
      for (const c of el.children) if (shows(c, clip, inner)) any = true;
      // Text runs and boxes without a size (the map's layers) have no room to keep: go through what's in them.
      if (any || !sized || cs.display === "inline") out.push(...inner);
      else out.push([el, cs]);
      return any;
    }
    const found = [];
    for (const c of document.body.children) shows(c, screenBox, found);
    for (const [el, cs] of found) {
      for (const c of [...el.children, ...(el.shadowRoot ? el.shadowRoot.children : [])]) skip.add(c);
      const img = el.tagName === "IMG";
      if (!img && !cs) continue; // not displayed: nothing to keep room for
      const w = cs && cs.width, h = cs && cs.height;
      el.cloneNode = function (deep) { // only this element's own copy; removed again in done()
        const c = Node.prototype.cloneNode.call(this, deep);
        if (img) { c.removeAttribute("src"); c.removeAttribute("srcset"); }
        if (cs) c.style.cssText += `;width:${w}!important;height:${h}!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;flex:none!important;background-image:none!important`;
        return c;
      };
      boxed.push(el);
    }
    return { skip, done: () => boxed.forEach((el) => delete el.cloneNode) };
  }

  // Google's map buttons and logo are SVG pictures with a viewBox but no width
  // or height, which html2canvas crops wrongly: give its copy of the page sized ones.
  function sizeSvgs(doc) {
    return Promise.all([...doc.images].map((img) => {
      const src = img.getAttribute("src") || "";
      if (!/^data:image\/svg\+xml[^,]*,/.test(src) || /^[^,]*;base64,/.test(src)) return null;
      try {
        const head = src.slice(0, src.indexOf(",") + 1), svg = decodeURIComponent(src.slice(head.length));
        const tag = /<svg\b[^>]*>/.exec(svg)?.[0];
        const box = tag && !/\s(width|height)=/.test(tag) && /viewBox=["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(tag);
        if (!box) return null;
        img.src = head + encodeURIComponent(svg.replace("<svg", `<svg width="${box[1]}" height="${box[2]}"`));
        return img.decode().catch(() => {});
      } catch (e) { return null; }
    }));
  }

  // A screenshot as a JPEG data URL, at most 1600 px wide (a few hundred KB).
  function smallJpeg(blob) {
    return new Promise((ok, no) => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 1600 / img.naturalWidth);
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        ok(c.toDataURL("image/jpeg", 0.85));
      };
      img.onerror = () => no(new Error("couldn't read the picture"));
      img.src = URL.createObjectURL(blob);
    });
  }

  function toPng(blob) {
    return new Promise((ok, no) => {
      const img = new Image();
      img.onload = () => { const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext("2d").drawImage(img, 0, 0); c.toBlob(ok, "image/png"); };
      img.onerror = no;
      img.src = URL.createObjectURL(blob);
    });
  }

  document.addEventListener("click", (e) => { if (e.target.closest("button.ask")) openForm(e); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addButton);
  else addButton();
  // Pages that build their content later (Studio): keep the button last.
  window.addEventListener("load", () => setTimeout(() => { const f = document.querySelector(".rs-fb-foot"); const host = f && f.parentElement; if (host && host.lastElementChild !== f) host.appendChild(f); }, 1500));
})();
