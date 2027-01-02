// Place names above the lines: Google draws a route over the names printed on
// its map. This asks Google for the names once more, as a see-through layer,
// and puts the lines between the map and that layer. Same map load at Google,
// so it costs nothing extra. Markers stay on top; lines can still be tapped.
(function () {
  const off = { elementType: "geometry", stylers: [{ visibility: "off" }] };
  const LIGHT = [off];
  // On satellite pictures Google's names are white with a dark edge.
  const DARK = [off,
    { elementType: "labels.text.fill", stylers: [{ color: "#ffffff" }] },
    { elementType: "labels.text.stroke", stylers: [{ color: "#202124" }] },
  ];

  function above(map) {
    const g = window.google?.maps;
    if (!g?.StyledMapType || !g.OverlayView || !map.overlayMapTypes) return; // free maps
    const light = new g.StyledMapType(LIGHT, { name: "Names" });
    const dark = new g.StyledMapType(DARK, { name: "Names" });
    const names = { roadmap: light, terrain: light, hybrid: dark };
    let on = false;
    const show = () => {
      if (!on) return;
      const want = names[map.getMapTypeId()], all = map.overlayMapTypes;
      if (all.getAt(0) === want) return;
      all.clear();
      if (want) all.push(want);
    };
    // Google's panes are only reachable from an overlay; this one draws nothing.
    const view = new g.OverlayView();
    view.onAdd = () => {};
    view.onRemove = () => {};
    view.draw = () => {};
    view.setMap(map);
    g.event.addListenerOnce(map, "tilesloaded", () => {
      const panes = view.getPanes();
      // The see-through layer goes in mapPane, the lines in overlayLayer. Should
      // Google ever put the map itself in mapPane, leave everything as it was:
      // the lines would end up under the map.
      if (!panes || panes.mapPane.querySelector("img, canvas")) return;
      panes.overlayLayer.style.zIndex = (Number(panes.mapPane.style.zIndex) || 100) - 1;
      on = true;
      show();
    });
    map.addListener("maptypeid_changed", show);
  }

  window.MapNames = { above };
})();
