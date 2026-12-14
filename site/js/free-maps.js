/**
 * free-maps.js — free map option (no Google Maps key, no payment method).
 *
 * The tracker's pages are written for Google Maps. When no Google Maps key is
 * set, boot.js loads Leaflet (free, open source) with OpenStreetMap-based
 * map tiles, then this file, which provides the small part of the Google Maps
 * API the pages use (map, lines, markers, popups, bounds, events) on top of
 * Leaflet. The pages don't need to know which map they're on.
 *
 * Map tiles: OpenTopoMap (terrain, default) and OpenStreetMap. Both are free
 * for light personal use like this, with the credit shown on the map.
 */
(function () {
  if (!window.L) return;

  const ll = (p) => {
    if (!p) return null;
    if (typeof p.lat === "function") return L.latLng(p.lat(), p.lng());
    return L.latLng(p.lat, p.lng);
  };
  class LatLng {
    constructor(a, b) { this._a = a; this._b = b; }
    lat() { return this._a; }
    lng() { return this._b; }
  }
  const wrapLL = (l) => new LatLng(l.lat, l.lng);
  const wrapEvent = (e) => ({ latLng: e.latlng ? wrapLL(e.latlng) : null, domEvent: e.originalEvent, stop() { if (e.originalEvent) L.DomEvent.stop(e.originalEvent); } });
  const listen = (target, ev, fn, names = {}) => {
    const lev = names[ev] || ev;
    const h = (e) => fn(wrapEvent(e));
    target.on(lev, h);
    return { remove: () => target.off(lev, h) };
  };

  class Size { constructor(w, h) { this.width = w; this.height = h; } }
  class Point { constructor(x, y) { this.x = x; this.y = y; } }

  class LatLngBounds {
    constructor() { this.pts = []; }
    extend(p) { this.pts.push(ll(p)); return this; }
    isEmpty() { return !this.pts.length; }
    toLeaflet() { return L.latLngBounds(this.pts); }
  }

  // Lines drawn in a pane per zIndex, so stacking matches Google's.
  function paneFor(lmap, z) {
    const name = `z${Math.round(z || 0)}`;
    if (!lmap.getPane(name)) {
      const p = lmap.createPane(name);
      p.style.zIndex = String(400 + Math.round(z || 0));
      lmap._renderers = lmap._renderers || {};
      lmap._renderers[name] = L.svg({ pane: name });
    }
    return { pane: name, renderer: lmap._renderers[name] };
  }

  class Map {
    constructor(el, o = {}) {
      this.l = L.map(el, { zoomControl: true, attributionControl: true, worldCopyJump: true });
      const topo = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
        maxZoom: 17, subdomains: "abc",
        attribution: 'Map data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM · Style © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
      });
      const osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      });
      (o.mapTypeId === "roadmap" ? osm : topo).addTo(this.l);
      L.control.layers({ Terrain: topo, Streets: osm }, null, { position: "topright" }).addTo(this.l);
      this.l.setView(ll(o.center || { lat: 44, lng: -120 }), o.zoom || 5);
    }
    addListener(ev, fn) { return listen(this.l, ev, fn, { idle: "moveend", bounds_changed: "move" }); }
    fitBounds(b, padding) {
      if (!b || b.isEmpty()) return;
      const p = typeof padding === "number" ? padding : 24;
      this.l.fitBounds(b.toLeaflet(), { padding: [p, p], maxZoom: 17 });
    }
    getBounds() {
      const b = this.l.getBounds();
      return { contains: (p) => b.contains(ll(p)) };
    }
    getZoom() { return this.l.getZoom(); }
    setZoom(z) { this.l.setZoom(z); }
    setCenter(c) { this.l.setView(ll(c), this.l.getZoom(), { animate: false }); }
    panTo(c) { this.l.panTo(ll(c)); }
    setOptions() {}
    // World coordinates at zoom 0 (256 px), as Google's projection gives them.
    getProjection() {
      return {
        fromLatLngToPoint(p) {
          const lat = typeof p.lat === "function" ? p.lat() : p.lat, lng = typeof p.lng === "function" ? p.lng() : p.lng;
          const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
          return { x: ((lng + 180) / 360) * 256, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 };
        },
      };
    }
  }

  // Google line style → Leaflet: solid, dashed (dash icons) or dotted (circle icons).
  function lineStyle(o) {
    const ic = o.icons && o.icons[0];
    if (ic && ic.icon) {
      const i = ic.icon, rep = parseFloat(ic.repeat) || 14;
      if (i.path === 0) {
        const w = (i.scale || 2) * 2;
        return { color: i.fillColor || i.strokeColor, opacity: i.fillOpacity ?? 1, weight: w, dashArray: `0 ${rep}`, lineCap: "round" };
      }
      const dash = (i.scale || 3) * 2;
      return { color: i.strokeColor, opacity: i.strokeOpacity ?? 1, weight: i.strokeWeight || 3, dashArray: `${dash} ${Math.max(2, rep - dash)}`, lineCap: "butt" };
    }
    return { color: o.strokeColor || "#1e4fb4", opacity: o.strokeOpacity ?? 1, weight: o.strokeWeight ?? 3, dashArray: null, lineCap: "round" };
  }

  class Polyline {
    constructor(o = {}) {
      this.o = { ...o };
      this.map = null;
      this.ls = [];
      this.layer = null;
      if (o.map) this.setMap(o.map);
    }
    _build() {
      const lmap = this.map.l;
      const { pane, renderer } = paneFor(lmap, this.o.zIndex);
      this.layer = L.polyline((this.o.path || []).map(ll), { ...lineStyle(this.o), pane, renderer, interactive: this.o.clickable !== false, bubblingMouseEvents: false });
      this.ls.forEach(([ev, fn]) => listen(this.layer, ev, fn));
      this.layer.addTo(lmap);
    }
    setMap(m) {
      if (this.layer) { this.layer.remove(); this.layer = null; }
      this.map = m;
      if (m) this._build();
    }
    setOptions(o) {
      const restack = "zIndex" in o && o.zIndex !== this.o.zIndex;
      Object.assign(this.o, o);
      if (!this.layer) return;
      if (restack || "path" in o) { const m = this.map; this.setMap(null); this.setMap(m); return; }
      this.layer.setStyle(lineStyle(this.o));
    }
    get(k) { return this.o[k]; }
    addListener(ev, fn) {
      this.ls.push([ev, fn]);
      if (this.layer) return listen(this.layer, ev, fn);
      return { remove() {} };
    }
  }

  // Google marker icon → Leaflet icon (symbol circles drawn as SVG; image icons as images).
  function iconFor(o) {
    const icon = o.icon, label = o.label;
    if (icon && icon.url) {
      const s = icon.scaledSize || new Size(32, 32), a = icon.anchor || new Point(s.width / 2, s.height / 2);
      return { icon: L.icon({ iconUrl: icon.url, iconSize: [s.width, s.height], iconAnchor: [a.x, a.y] }), h: s.height };
    }
    const sym = icon && icon.path === 0 ? icon : { scale: 6, fillColor: "#e6194b", fillOpacity: 1, strokeColor: "#ffffff", strokeWeight: 2 };
    const r = Math.max(0, sym.scale || 0), sw = sym.strokeWeight ?? 1, size = Math.max(2, Math.ceil(r * 2 + sw * 2 + 2));
    const c = size / 2;
    const txt = label ? `<text x="${c}" y="${c}" text-anchor="middle" dominant-baseline="central" style="fill:${label.color || "#fff"};font:${label.fontWeight || 700} ${label.fontSize || "12px"} system-ui,sans-serif">${String(label.text).replace(/[<&>]/g, "")}</text>` : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${r ? `<circle cx="${c}" cy="${c}" r="${r}" fill="${sym.fillColor || "none"}" fill-opacity="${sym.fillOpacity ?? 1}" stroke="${sym.strokeColor || "none"}" stroke-width="${sw}" stroke-opacity="${sym.strokeOpacity ?? 1}"/>` : ""}${txt}</svg>`;
    const w = label && !r ? Math.max(size, String(label.text).length * 8 + 8) : size;
    return { icon: L.divIcon({ html: svg, className: "fm-icon", iconSize: [w, size], iconAnchor: [w / 2, size / 2] }), h: size };
  }

  class Marker {
    constructor(o = {}) {
      this.o = { ...o };
      this.map = null;
      this.ls = [];
      this.layer = null;
      if (o.map) this.setMap(o.map);
    }
    _build() {
      const { icon, h } = iconFor(this.o);
      this._h = h;
      this.layer = L.marker(ll(this.o.position), { icon, title: this.o.title || "", interactive: this.o.clickable !== false || !!this.o.draggable, draggable: !!this.o.draggable, zIndexOffset: (this.o.zIndex || 0) * 100, keyboard: false, opacity: this.o.opacity ?? 1 });
      this.ls.forEach(([ev, fn]) => this._on(ev, fn));
      this.layer.addTo(this.map.l);
    }
    setMap(m) {
      if (this.layer) { this.layer.remove(); this.layer = null; }
      this.map = m;
      if (m && this.o.position) this._build();
    }
    setPosition(p) {
      this.o.position = p;
      if (this.layer) this.layer.setLatLng(ll(p));
      else if (this.map) this._build();
    }
    getPosition() { return this.o.position ? wrapLL(ll(this.o.position)) : null; }
    setOpacity(v) { this.o.opacity = v; if (this.layer) this.layer.setOpacity(v); }
    setIcon(icon) { this.o.icon = icon; if (this.layer) this.layer.setIcon(iconFor(this.o).icon); }
    setZIndex(z) { this.o.zIndex = z; if (this.layer) this.layer.setZIndexOffset(z * 100); }
    setOptions(o) { Object.assign(this.o, o); if (this.map) { const m = this.map; this.setMap(null); this.setMap(m); } }
    _on(ev, fn) {
      if (ev !== "dragend") return listen(this.layer, ev, fn);
      const layer = this.layer;
      const h = () => { const p = layer.getLatLng(); this.o.position = { lat: p.lat, lng: p.lng }; fn({ latLng: wrapLL(p) }); };
      layer.on("dragend", h);
      return { remove: () => layer.off("dragend", h) };
    }
    addListener(ev, fn) {
      this.ls.push([ev, fn]);
      if (this.layer) return this._on(ev, fn);
      return { remove() {} };
    }
  }

  class InfoWindow {
    constructor(o = {}) {
      this.o = o;
      this.popup = L.popup({ maxWidth: o.maxWidth || 300, minWidth: 40, autoPan: true, autoPanPadding: [16, 16], className: "fm-popup" });
      this.ls = [];
    }
    setContent(c) { this.popup.setContent(c); }
    setPosition(p) { this.pos = p; }
    open(a, b) {
      const opts = a && a.map ? a : { map: a, anchor: b };
      const map = opts.map;
      if (!map) return;
      const anchor = opts.anchor;
      const pos = anchor ? anchor.getPosition() : this.pos;
      if (!pos) return;
      this.popup.options.offset = L.point(0, anchor ? -Math.round((anchor._h || 16) / 2) + 4 : 7);
      this.popup.setLatLng(ll(pos)).openOn(map.l);
    }
    close() { this.popup.remove(); }
    addListener(ev, fn) {
      if (ev === "closeclick") { this.popup.on("remove", () => fn()); }
      return { remove() {} };
    }
  }

  const event = {
    addListenerOnce(obj, ev, fn) {
      const h = obj.addListener(ev, (e) => { h.remove(); fn(e); });
      return h;
    },
    removeListener(h) { h && h.remove && h.remove(); },
  };

  window.google = { maps: { Map, Polyline, Marker, InfoWindow, LatLng, LatLngBounds, Size, Point, SymbolPath: { CIRCLE: 0 }, event, __free: true } };
})();
