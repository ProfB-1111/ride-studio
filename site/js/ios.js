/**
 * ios.js — small fixes for iPhone and iPad (Safari, or any browser there).
 *
 * - File pickers: iOS greys out files it doesn't know the type of (often
 *   .gpx), so on iOS the pickers show all files; the page checks the file.
 * - [data-ios] elements (iPhone tips) are shown on iOS; [data-ios-browser]
 *   ones only in a browser tab, not when opened from the Home Screen.
 */
(function () {
  const ua = navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!ios) return;
  const standalone = navigator.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches;
  document.documentElement.classList.add("ios");
  const apply = () => {
    document.querySelectorAll('input[type="file"][accept]').forEach((i) => i.removeAttribute("accept"));
    document.querySelectorAll("[data-ios]").forEach((el) => (el.hidden = false));
    if (!standalone) document.querySelectorAll("[data-ios-browser]").forEach((el) => (el.hidden = false));
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply);
  else apply();
})();
