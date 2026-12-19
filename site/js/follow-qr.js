/**
 * follow-qr.js — the "Follow my ride" QR code.
 *
 * Points at this copy's own live map (the site/ folder), so every copy shows
 * its own. Two places use it:
 *   - Base Camp → Tools and settings: an element with id="follow" (QR, Show
 *     to scan, Copy link, Share, Download QR) and id="qr-big".
 *   - The live map: any [data-share-map] link opens a small Share panel with
 *     the same QR and buttons.
 * Tap the code to show it full screen for someone to scan; Download gives a
 * PNG to print. Uses qrcode-generator (js/vendor/qrcode.js, MIT, Kazuhiko Arase).
 */
(function () {
  if (typeof qrcode !== "function") return;
  const script = document.currentScript;
  const url = new URL("../", script ? script.src : location.href).href; // the site folder = the live map
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();

  // Crisp SVG: one path, white quiet zone of 4 modules.
  function svg(px) {
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    const s = n + 8;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR code for ${url}"><rect width="${s}" height="${s}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }

  function bigView() {
    let big = document.getElementById("qr-big");
    if (!big) {
      big = document.createElement("div");
      big.id = "qr-big";
      big.hidden = true;
      big.setAttribute("role", "dialog");
      big.setAttribute("aria-label", "QR code to follow the ride");
      big.innerHTML = '<div class="qr-big-code"></div><p>Scan to follow the ride</p><p class="qr-big-hint">Tap anywhere to close</p>';
      big.style.cssText = "position:fixed;inset:0;z-index:2147483600;background:#fff;display:grid;place-items:center;align-content:center;gap:12px;cursor:zoom-out;padding:env(safe-area-inset-top) 16px env(safe-area-inset-bottom);font:600 1.1rem system-ui,sans-serif;color:#14181a;text-align:center";
      document.body.appendChild(big);
    }
    if (!big.dataset.wired) {
      big.dataset.wired = "1";
      big.addEventListener("click", () => (big.hidden = true));
      document.addEventListener("keydown", (e) => { if (e.key === "Escape") big.hidden = true; });
    }
    return big;
  }
  function openBig() {
    const big = bigView();
    big.querySelector(".qr-big-code").innerHTML = svg(Math.min(window.innerWidth, window.innerHeight) * 0.78);
    big.hidden = false;
  }

  function wire(box, px) {
    box.querySelector(".qr").innerHTML = svg(px);
    const link = box.querySelector(".follow-url");
    if (link) { link.href = url; link.textContent = url.replace(/^https?:\/\//, "").replace(/\/$/, ""); }
    const say = (t) => { const s = box.querySelector(".follow-msg"); if (!s) return; s.textContent = t; clearTimeout(say.t); say.t = setTimeout(() => (s.textContent = ""), 2500); };
    box.querySelector("[data-copy]")?.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(url); say("Link copied"); } catch (e) { say(url); }
    });
    const share = box.querySelector("[data-share]");
    if (share) {
      if (navigator.share) share.addEventListener("click", () => navigator.share({ title: "Follow the ride", url }).catch(() => {}));
      else share.hidden = true;
    }
    // PNG for printing: 12 px per module.
    box.querySelector("[data-download]")?.addEventListener("click", () => {
      const k = 12, s = (n + 8) * k, c = document.createElement("canvas");
      c.width = c.height = s;
      const g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, s, s); g.fillStyle = "#000";
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) g.fillRect((x + 4) * k, (y + 4) * k, k, k);
      const a = document.createElement("a");
      a.href = c.toDataURL("image/png");
      a.download = "Follow_my_ride_QR.png";
      document.body.appendChild(a); a.click(); a.remove();
    });
    box.querySelector(".qr").addEventListener("click", openBig);
    box.querySelector("[data-big]")?.addEventListener("click", openBig);
    // Private map: people will need the viewer password.
    const worker = String(window.TRACKER_SETTINGS?.workerUrl || "").trim().replace(/\/+$/, "");
    const priv = box.querySelector(".follow-private");
    if (worker && priv) fetch(`${/^https?:/.test(worker) ? worker : `https://${worker}`}/config`).then((r) => r.json()).then((c) => { if (c.private) priv.hidden = false; }).catch(() => {});
  }

  // Share panel on the live map, built on first use.
  function sharePanel() {
    let d = document.getElementById("share-map");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "share-map";
    d.className = "share-map";
    d.innerHTML = `<div class="follow"><button class="qr" type="button" title="Show full screen to scan"></button>
      <h2>Share this map</h2><a class="follow-url" href="./"></a>
      <p class="follow-private" hidden>This map is private: people will be asked for the viewer password.</p>
      <div class="sm-btns"><button type="button" data-big>Show to scan</button><button type="button" data-copy>Copy link</button><button type="button" data-share>Share</button><button type="button" data-download>Download QR</button></div>
      <div class="follow-msg" aria-live="polite"></div>
      <button type="button" class="sm-close" data-close>Done</button></div>`;
    const css = document.createElement("style");
    css.textContent = `dialog.share-map{max-width:min(360px,calc(100vw - 24px));border:0;border-radius:16px;padding:18px;background:#fff;color:#1c2226;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.35);text-align:center}
      dialog.share-map::backdrop{background:rgba(0,0,0,.45)}
      .share-map .qr{display:block;margin:0 auto 8px;padding:0;border:0;background:#fff;cursor:zoom-in}.share-map .qr svg{display:block}
      .share-map h2{margin:0;font-size:1.1rem}.share-map .follow-url{display:block;color:#1e4fb4;overflow-wrap:anywhere;font-size:.9rem;margin:2px 0 10px}
      .share-map .follow-private{color:#8a5a00;font-size:.85rem;margin:0 0 8px}
      .sm-btns{display:flex;flex-wrap:wrap;gap:6px;justify-content:center}.sm-btns button,.sm-close{font:600 .9rem system-ui,sans-serif;min-height:40px;padding:0 12px;border-radius:9px;border:1px solid #cfd6d9;background:#f3f5f6;color:#1c2226;cursor:pointer}
      .share-map .follow-msg{color:#2f7d3b;font-size:.85rem;min-height:1.3em;margin-top:6px}.sm-close{margin-top:6px;background:#ff6a2b;border-color:#ff6a2b;color:#111;min-width:120px}
      @media (prefers-color-scheme: dark){dialog.share-map{background:#1b2125;color:#e6e9e7}.sm-btns button{background:#263035;border-color:#3a4448;color:#e6e9e7}.share-map .follow-url{color:#8fb3ff}.share-map .follow-private{color:#f2c66b}}`;
    document.head.appendChild(css);
    document.body.appendChild(d);
    wire(d, Math.min(220, window.innerWidth - 80));
    d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
    return d;
  }

  function init() {
    const box = document.getElementById("follow");
    if (box) { bigView(); wire(box, box.querySelector(".qr").clientWidth || 112); }
    document.querySelectorAll("[data-share-map]").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault();
      const d = sharePanel();
      d.showModal ? d.showModal() : d.setAttribute("open", "");
    }));
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
