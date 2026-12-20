/**
 * feedback.js — "Send feedback": links to Ride Studio's feedback forms on
 * GitHub, with this copy's version and the browser filled in. Fills every
 * element with class "feedback-links". The forms are public: they remind
 * people never to post passwords, keys or Worker addresses.
 */
(function () {
  const KIT = "ProfB-1111/ride-studio";
  const FORMS = [
    ["1-bug.yml", "Something's not working"],
    ["2-idea.yml", "Idea or request"],
    ["3-setup-help.yml", "Setup help"],
  ];
  // Short browser name: "Chrome 131 on Android", "Safari on iPhone".
  function browser() {
    const ua = navigator.userAgent;
    const os = /iPhone|iPad/.test(ua) ? (/iPad/.test(ua) ? "iPad" : "iPhone") : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
    const m = ua.match(/(Edg|OPR|SamsungBrowser|Firefox|CriOS|FxiOS|Chrome|Version)\/(\d+)/);
    const names = { Edg: "Edge", OPR: "Opera", SamsungBrowser: "Samsung Internet", CriOS: "Chrome", FxiOS: "Firefox", Version: "Safari" };
    const name = m ? `${names[m[1]] || m[1]} ${m[2]}` : "Browser";
    return os ? `${name} on ${os}` : name;
  }
  function fill(version) {
    document.querySelectorAll(".feedback-links").forEach((box) => {
      box.textContent = "";
      FORMS.forEach(([file, label], i) => {
        const q = new URLSearchParams({ template: file, version: version || "", browser: browser() });
        const a = document.createElement("a");
        a.href = `https://github.com/${KIT}/issues/new?${q}`;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = label;
        if (i) box.append(" · ");
        box.append(a);
      });
      // Open-ended questions and show-and-tell: GitHub Discussions.
      const d = document.createElement("a");
      d.href = `https://github.com/${KIT}/discussions`;
      d.target = "_blank";
      d.rel = "noopener";
      d.textContent = "Questions & ride stories";
      box.append(" · ", d);
    });
  }
  const url = new URL(/\/(plan|guide)\//.test(location.pathname) ? "../version.json" : "version.json", location.href);
  fill("");
  fetch(url, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((v) => v && fill(v.version)).catch(() => {});
})();
