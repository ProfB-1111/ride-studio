/**
 * follow-qr.js — the "Follow my ride" QR code on the Ride Studio page.
 *
 * Points at this copy's own live map (the site/ folder next to this page),
 * so every copy shows its own. Tap the code to show it full screen for
 * someone to scan; Copy link, Share (phones) and Download (PNG to print).
 * Uses qrcode-generator (js/vendor/qrcode.js, MIT, Kazuhiko Arase).
 */
(function () {
  const box = document.getElementById("follow");
  if (!box || typeof qrcode !== "function") return;
  const url = new URL("./", location.href).href;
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

  box.querySelector(".qr").innerHTML = svg(148);
  const link = box.querySelector(".follow-url");
  link.href = url;
  link.textContent = url.replace(/^https?:\/\//, "").replace(/\/$/, "");

  const say = (t) => { const s = box.querySelector(".follow-msg"); s.textContent = t; clearTimeout(say.t); say.t = setTimeout(() => (s.textContent = ""), 2500); };

  box.querySelector("[data-copy]").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(url); say("Link copied"); } catch (e) { say(url); }
  });
  const share = box.querySelector("[data-share]");
  if (navigator.share) share.addEventListener("click", () => navigator.share({ title: "Follow my ride", url }).catch(() => {}));
  else share.hidden = true;

  // PNG for printing: 12 px per module.
  box.querySelector("[data-download]").addEventListener("click", () => {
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

  // Full screen, for someone to scan off your phone.
  const big = document.getElementById("qr-big");
  const open = () => {
    big.querySelector(".qr-big-code").innerHTML = svg(Math.min(window.innerWidth, window.innerHeight) * 0.78);
    big.hidden = false;
  };
  box.querySelector(".qr").addEventListener("click", open);
  box.querySelector("[data-big]").addEventListener("click", open);
  big.addEventListener("click", () => (big.hidden = true));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") big.hidden = true; });

  // Private map (kit): say that people will need the viewer password.
  const worker = String(window.TRACKER_SETTINGS?.workerUrl || "").trim().replace(/\/+$/, "");
  if (worker) fetch(`${/^https?:/.test(worker) ? worker : `https://${worker}`}/config`).then((r) => r.json()).then((c) => {
    if (c.private) box.querySelector(".follow-private").hidden = false;
  }).catch(() => {});
})();
