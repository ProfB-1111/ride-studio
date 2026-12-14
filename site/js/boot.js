/**
 * boot.js — loads this tracker's settings before anything else.
 *
 * settings.js holds the Worker address (plus the MapShare name, used only
 * for the backup link). Everything else (Google keys, MapShare name) is set
 * in Cloudflare and read here from the Worker's /config. Then the map library is loaded (Google Maps if a Google Maps key
 * is set, free maps otherwise) and `callback` runs.
 * window.trackerReady resolves to the settings (or with .problem set).
 */
(function () {
  const BOOT = (window.TRACKER_BOOT = { workerUrl: "", googleMapsKey: "", googleDriveKey: "", mapshareId: "" });

  function notice(html) {
    const show = () => {
      const n = document.createElement("div");
      n.className = "setup-notice";
      n.innerHTML = html;
      document.body.prepend(n);
    };
    if (document.body) show();
    else document.addEventListener("DOMContentLoaded", show);
  }

  window.driveKey = () => BOOT.googleDriveKey || BOOT.googleMapsKey || "";

  // The "Garmin MapShare" backup link on the map page. Its name comes from the
  // Worker, or from settings.js when the Worker can't be reached, so the backup
  // still works exactly when this site is having trouble.
  function setMapShareLinks() {
    const id = BOOT.mapshareId || String(window.TRACKER_SETTINGS?.mapshareId || "").trim();
    const apply = () => document.querySelectorAll("[data-mapshare-link]").forEach((a) => {
      if (id) a.href = `https://share.garmin.com/${encodeURIComponent(id)}`;
      else a.hidden = true;
    });
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply);
    else apply();
  }

  window.trackerReady = (async () => {
    BOOT.workerUrl = String(window.TRACKER_SETTINGS?.workerUrl || "").trim().replace(/\/+$/, "");
    if (!BOOT.workerUrl) {
      BOOT.problem = "no-worker";
    } else {
      try {
        const res = await fetch(`${BOOT.workerUrl}/config`, { cache: "no-store" });
        Object.assign(BOOT, await res.json());
      } catch (e) {
        BOOT.problem = "worker-unreachable";
      }
    }
    // Private tracker: ask for the viewer password (not on the admin,
    // setup or workshop pages, which have their own sign-in).
    if (!BOOT.problem && !window.TRACKER_NO_GATE && window.trackerUnlock) await window.trackerUnlock(BOOT);
    setMapShareLinks();
    return BOOT;
  })();

  // Load a map library, then call window[callback](): Google Maps when a
  // Google Maps key is set in Cloudflare, otherwise free maps (Leaflet +
  // OpenStreetMap tiles, via free-maps.js).
  const addScript = (src) => new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = ok;
    s.onerror = () => fail(new Error(`Couldn't load ${src}`));
    document.head.appendChild(s);
  });
  window.trackerLoadMaps = async function (callback) {
    const b = await window.trackerReady;
    if (b.googleMapsKey) {
      const s = document.createElement("script");
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(b.googleMapsKey)}&callback=${callback}&loading=async`;
      s.async = true;
      document.head.appendChild(s);
      return;
    }
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css";
    document.head.appendChild(css);
    const st = document.createElement("style");
    st.textContent = ".fm-icon{background:none;border:0}.leaflet-container{font:inherit;isolation:isolate}.leaflet-container .leaflet-control-attribution{font-size:11px;line-height:1.4}.fm-popup .leaflet-popup-content{margin:10px 12px}";
    document.head.appendChild(st);
    await addScript("https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js");
    await addScript("js/free-maps.js?v=202612141205");
    window[callback]();
  };

  // Pages with a map.
  window.trackerBoot = async function (callback) {
    const b = await window.trackerReady;
    if (b.problem === "no-worker") return notice('This tracker isn\'t connected yet. Open the <a href="setup.html">setup guide</a>.');
    if (b.problem) return notice('Can\'t reach this tracker\'s Worker right now. Try again in a minute, or open the <a href="setup.html">setup guide</a> and press Check.');
    try {
      await window.trackerLoadMaps(callback);
    } catch (e) {
      notice("The map couldn't load. Check your internet connection and reload.");
    }
  };
})();
