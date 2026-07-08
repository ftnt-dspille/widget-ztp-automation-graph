/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
// @ts-check
// VIEW controller. Harness/SOAR resolves the name as `<name><ver>DevCtrl`
// (ztpAutomationGraph1028DevCtrl); `widget bump` rewrites that suffix — never
// hand-edit it. See KNOWLEDGEBASE.md + plans/sorted-foraging-clarke.md.
//
// Mapping rules + the data model live in the typed module widgetAssets/js/
// ztpGraph.ts (compiled to ztpGraph.js, loaded via <script> as window.ztpGraph).
// This controller only orchestrates: read device -> fetch canonical step
// records -> map via ztpGraph -> render with Cytoscape -> poll for live status
// -> deep-link on tap. Field names confirmed live (memory ztp-device-automation-
// steps-schema). The embedded device.ztpfArtifact.steps[] summary is STALE —
// we always fetch canonical queueStatus separately (plan §3/§4/§6).
(function () {
  "use strict";
  angular
    .module("cybersponse")
    .controller("ztpAutomationGraph1028DevCtrl", ztpAutomationGraph1028DevCtrl);

  ztpAutomationGraph1028DevCtrl.$inject = [
    "$scope", "config", "$state", "FormEntityService",
    "$http", "$window", "$timeout",
  ];

  /** @param {object} $scope @param {object} config @param {object} $state
   *  @param {object} FormEntityService @param {object} $http
   *  @param {object} $window @param {object} $timeout */
  function ztpAutomationGraph1028DevCtrl($scope, config, $state, FormEntityService,
                                        $http, $window, $timeout) {
    var zg = $window.ztpGraph;
    var STEP_MODULE = "ztpf_device_automation_steps";

    $scope.config = angular.extend(
      {}, { title: "ZTP Automation Step Graph", pollSeconds: 6, openInNewTab: true,
            orientation: "LR", graphHeight: 380, align: "center" },
      config || {});
    // Height of the (bounded, scrollable) graph viewport. Long runs scroll inside
    // it rather than growing the panel. Clamped to a sane range.
    var gh = Number($scope.config.graphHeight);
    if (!(gh > 0)) gh = 380;
    gh = Math.max(160, Math.min(1200, gh));
    $scope.graphHeightPx = gh + "px";
    $scope.state = "loading";   // loading|ready|empty|error
    $scope.mode = "empty";      // empty|queued|running|completed
    $scope.error = "";
    $scope.deviceName = "";
    $scope.runGroup = "";
    $scope.localOrder = null;
    $scope.legend = [
      { value: "Added", color: "#411cdd" }, { value: "Queued", color: "#b517ef" },
      { value: "Running", color: "#e6e817" }, { value: "Complete", color: "#48f209" },
      { value: "Failed", color: "#ea0707" },
    ];

    var cy = null;          // cytoscape instance
    var lastLayoutSig = null; // topology signature of the last laid-out graph
    var pollTimer = null;   // setTimeout handle
    var deviceId = "";
    var deviceArtifact = null;
    var ztpfRunning = false;

    // Inline SVG icons (white glyph on transparent) — no external asset files.
    function svgUri(svg) {
      return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
    }
    // Glyphs are centered in the 0 0 24 24 viewBox and drawn WHITE, so they sit on
    // the node's dark fill (see cytoscapeStyle) with high contrast on every status
    // color — a white glyph directly on a yellow "Running" fill washed out. Inner
    // detail uses the node-fill slate so it reads on the white shapes.
    var ICONS = {
      fmg: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="2" fill="#fff"/><rect x="7" y="8.4" width="10" height="1.6" rx=".8" fill="#2b3648"/><rect x="7" y="11.2" width="10" height="1.6" rx=".8" fill="#2b3648"/><rect x="7" y="14" width="7" height="1.6" rx=".8" fill="#2b3648"/></svg>'),
      playbook: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="6" y="4" width="12" height="16" rx="2" fill="#fff"/><rect x="8.5" y="7.5" width="7" height="1.5" rx=".7" fill="#2b3648"/><rect x="8.5" y="10.5" width="7" height="1.5" rx=".7" fill="#2b3648"/><rect x="8.5" y="13.5" width="4.5" height="1.5" rx=".7" fill="#2b3648"/></svg>'),
      fortisoar: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#fff" d="M12 3l7 2.6v5.2c0 4.6-3 8.3-7 9.9-4-1.6-7-5.3-7-9.9V5.6z"/></svg>'),
      ztpf: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path stroke="#fff" stroke-width="1.6" fill="none" d="M12 8V5M12 8L6 16M12 8l6 8"/><circle cx="12" cy="5" r="2.4" fill="#fff"/><circle cx="6" cy="17" r="2.4" fill="#fff"/><circle cx="18" cy="17" r="2.4" fill="#fff"/></svg>'),
      generic: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5.5" fill="#fff"/></svg>'),
    };

    // Detect whether the widget sits on a dark panel (SOAR 8.0 default) by walking
    // up to the first ancestor with an opaque background and testing its luminance.
    // Drives $scope.dark (CSS) + the cytoscape label/edge/fill colors.
    function detectDark() {
      try {
        // Start at .ztp-ag's PARENT, not #ztp-cy: the canvas has its own
        // hardcoded opaque background (#fbfcfd light / dark when already
        // toggled), so starting there always reads the widget's own paint
        // instead of the host panel and can never detect a dark host.
        var root = document.querySelector(".ztp-ag");
        var el = root ? root.parentElement : null;
        while (el) {
          var bg = $window.getComputedStyle(el).backgroundColor;
          var m = bg && bg.match(/rgba?\(([^)]+)\)/);
          if (m) {
            var p = m[1].split(",").map(function (x) { return parseFloat(x); });
            var a = p.length > 3 ? p[3] : 1;
            if (a > 0.1) {
              return (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) < 128;
            }
          }
          el = el.parentElement;
        }
      } catch (e) { /* default light */ }
      return false;
    }
    $scope.dark = false;

    function getDevice() {
      try {
        var e = FormEntityService.get();
        if (!e) return null;
        if (e.originalData) return e.originalData;        // { originalData: record }
        if (e["@id"] || e.uuid || e.ztpfArtifact) return e; // bare record
        if (e.fields) return e.fields;                     // entity.fields
        return null;
      } catch (err) { return null; }
    }

    function fetchSteps(id) {
      return $http.get("/api/3/" + STEP_MODULE, { params: { ztpfDevices: id } })
        .then(function (resp) {
          var d = resp && resp.data;
          return (d && d["hydra:member"]) || (Array.isArray(d) ? d : []);
        });
    }

    function schedulePoll(seconds) {
      cancelPoll();
      var ms = Math.max(2, Number(seconds) || 6) * 1000;
      // Raw setTimeout (not $timeout) so the harness render-state settle doesn't
      // chase the poll chain waiting for quiescence. refresh runs inside
      // $applyAsync to enter a digest.
      pollTimer = $window.setTimeout(function () { $scope.$applyAsync(refresh); }, ms);
    }
    function cancelPoll() {
      if (pollTimer) { $window.clearTimeout(pollTimer); pollTimer = null; }
    }

    function refresh() {
      if (!deviceId) { $scope.state = "error"; $scope.error = "No device record."; return; }
      fetchSteps(deviceId).then(function (steps) {
        var latest = zg.filterLatestRunGroup(steps, deviceArtifact);
        $scope.mode = zg.deriveGraphMode(latest, ztpfRunning);
        $scope.runGroup = (deviceArtifact && deviceArtifact.ztfGroup) ||
                          (latest.length ? zg.runGroupName(latest[0]) : "") || "";
        if (!latest.length) { $scope.state = "empty"; cancelPoll(); return; }
        $scope.state = "ready";
        // Defer to the next digest so the ng-if="state==='ready'" container is
        // in the DOM before cytoscape reads its size.
        $timeout(function () { renderGraph(latest, $scope.mode); });
        // Keep polling while the run-group is non-terminal.
        if ($scope.mode === "running" || $scope.mode === "queued") {
          schedulePoll($scope.config.pollSeconds);
        } else {
          cancelPoll();
        }
      }).catch(function (err) {
        $scope.state = "error";
        $scope.error = (err && err.status ? "HTTP " + err.status + ": " : "Failed to load steps: ") +
                       (err && err.statusText ? err.statusText : String(err));
        cancelPoll();
      });
    }

    function cytoscapeStyle(mode) {
      var queued = mode === "queued";
      var dark = $scope.dark;
      // The chip fill is a fixed dark slate on both themes (status reads via the
      // colored ring, not the fill) so the WHITE icon always has contrast — a
      // status-colored fill washed out the icon on light statuses. Labels + edges
      // do flip with the theme so they read on the canvas.
      var nodeFill = "#2b3648";
      var labelColor = dark ? "#e8ebf0" : "#3a4657";
      var labelOutline = dark ? "#171e29" : "#ffffff";
      var edgeColor = dark ? "#5b6675" : "#b7bdc7";
      var s = [
        { selector: "node", style: {
          "background-color": nodeFill,
          "background-image": function (n) { return ICONS[n.data("icon")] || ICONS.generic; },
          "background-width": "50%", "background-height": "50%",
          "background-fit": "contain", "background-clip": "node",
          "label": "data(label)", "text-valign": "bottom", "text-halign": "center",
          "text-wrap": "wrap", "text-max-width": "120px",
          "text-margin-y": 7, "color": labelColor, "font-size": 12, "font-weight": 600,
          "border-width": 4, "border-color": "data(color)", "width": 52, "height": 52,
          "shape": "round-rectangle", "text-outline-width": 3, "text-outline-color": labelOutline,
        }},
        { selector: "node.current", style: { "border-width": 5 } },
        { selector: "edge", style: {
          "width": 2, "line-color": edgeColor,
          "target-arrow-color": edgeColor, "target-arrow-shape": "triangle",
          "arrow-scale": 1.1, "curve-style": "bezier",
        }},
      ];
      if (queued) {
        s.push({ selector: "edge", style: { "line-color": edgeColor, "line-style": "dashed" }});
        s.push({ selector: "node", style: { "cursor": "grab" }});
      }
      return s;
    }

    // Normalize config.orientation to one of LR|RL|TB|BT|GRID (default LR).
    function orientation() {
      var o = String($scope.config.orientation || "LR").toUpperCase();
      return (o === "RL" || o === "TB" || o === "BT" || o === "GRID") ? o : "LR";
    }

    function layoutFor(els) {
      // Prefer dagre (nice directed flow); fall back to the built-in breadthfirst
      // if the cytoscape-dagre extension didn't register (e.g. it loaded before
      // cytoscape/dagre). Register it defensively once.
      var C = $window.cytoscape;
      if (C && C.use && $window.cytoscapeDagre && !C._ztpDagreRegistered) {
        try { C.use($window.cytoscapeDagre); } catch (e) { /* already registered */ }
        C._ztpDagreRegistered = true;
      }
      var orient = orientation();
      // Zig-zag: pack steps into a compact grid (rows wrap) so a long run stays
      // readable instead of a single long line. Order preserved via sort.
      if (orient === "GRID") {
        var n = els.nodes.length || 1;
        var cols = Math.max(1, Math.ceil(Math.sqrt(n)));
        return { name: "grid", cols: cols, condense: true, avoidOverlap: true,
                 sort: function (a, b) { return (a.data("stepNumber") || 0) - (b.data("stepNumber") || 0); },
                 animate: false };
      }
      if ($window.cytoscapeDagre) {
        // dagre rankDir accepts LR|RL|TB|BT directly.
        return { name: "dagre", rankDir: orient, nodeSep: 36, rankSep: 70, animate: false };
      }
      var rootId = els.nodes.length ? els.nodes[0].data.id : undefined;
      var opts = { name: "breadthfirst", directed: true, circle: false, spacingFactor: 1.15, animate: false };
      if (rootId) opts.roots = [rootId];
      return opts;
    }

    // Size the inner cytoscape surface to the step count + orientation so the
    // bounded .ztp-ag__cy viewport either shrinks to fit (few steps) or scrolls
    // (long run) instead of running off-screen or shrinking nodes to dots.
    // Horizontal flows grow in width; vertical flows grow in height; grid both.
    function sizeGraph(nodeCount) {
      var inner = document.getElementById("ztp-cy");
      var box = inner && inner.parentElement; // .ztp-ag__cy viewport
      if (!inner || !box) return;
      var orient = orientation();
      var n = Math.max(1, nodeCount || 0);
      var viewH = box.clientHeight || 380;
      var PER_H = 175, PER_V = 120, PAD = 70;
      // The box uses border-box sizing, so its inner content area is (width - 2*border).
      // Make the box a few px WIDER than the inner surface so an exact-fit graph
      // doesn't trip a phantom scrollbar; a genuinely-too-wide run still clamps to
      // 100% and scrolls.
      var SLACK = 4;
      if (orient === "GRID") {
        var cols = Math.max(1, Math.ceil(Math.sqrt(n)));
        var rows = Math.ceil(n / cols);
        var cw = cols * PER_H + PAD;
        inner.style.width = cw + "px";
        inner.style.height = Math.max(viewH, rows * PER_V + PAD) + "px";
        box.style.width = "min(" + (cw + SLACK) + "px, 100%)";
      } else if (orient === "TB" || orient === "BT") {
        // Single column — keep the box narrow (don't span the panel); the run
        // grows downward and scrolls.
        var vw = 240;
        inner.style.width = vw + "px";
        inner.style.height = Math.max(viewH, n * PER_V + PAD) + "px";
        box.style.width = "min(" + (vw + SLACK) + "px, 100%)";
      } else { // LR | RL
        var w = n * PER_H + PAD;
        inner.style.width = w + "px";
        inner.style.height = "100%";
        box.style.width = "min(" + (w + SLACK) + "px, 100%)";
      }
      box.style.maxWidth = "100%";
    }

    function renderGraph(steps, mode, retries) {
      retries = retries || 0;
      var els = zg.toElements(steps, { mode: mode, stepModule: STEP_MODULE });
      var container = document.getElementById("ztp-cy");
      if (!container) {  // view not linked yet — retry briefly
        if (retries < 40) { $timeout(function () { renderGraph(steps, mode, retries + 1); }, 50); }
        return;
      }
      var C = $window.cytoscape;
      if (!C) { $scope.state = "error"; $scope.error = "Cytoscape failed to load."; return; }
      $scope.dark = detectDark();
      // Size the surface BEFORE (re)laying out so cytoscape frames content into
      // the correct box.
      sizeGraph(els.nodes.length);
      // Topology signature: orientation + the ordered node ids. When it's
      // unchanged (a status poll on the same run), we update node data IN PLACE
      // and skip re-layout/re-fit — otherwise every poll re-fit nudged the zoom.
      var sig = orientation() + "|" + els.nodes.map(function (n) { return n.data.id; }).join(",");
      try {
        if (!cy) {
          cy = C({ container: container, elements: els, style: cytoscapeStyle(mode),
            layout: layoutFor(els), wheelSensitivity: 0.2, minZoom: 0.4, maxZoom: 1.2,
          });
          cy.on("tap", "node", onNodeTap);
          cy.on("dragfree", "node", onDragFree);
          cy.on("layoutstop", clampZoom);
          lastLayoutSig = sig;
          startCurrentPulse();
        } else if (sig === lastLayoutSig) {
          // Same run — refresh status/label/color in place, preserve pan/zoom.
          els.nodes.forEach(function (nd) {
            var node = cy.getElementById(nd.data.id);
            if (node && node.length) { node.data(nd.data); }
          });
          cy.style().json(cytoscapeStyle(mode));
          startCurrentPulse();
        } else {
          cy.json({ elements: els });
          cy.style().json(cytoscapeStyle(mode));
          if (cy.resize) cy.resize();
          cy.layout(layoutFor(els)).run();
          lastLayoutSig = sig;
          startCurrentPulse();
        }
      } catch (e) {
        $scope.state = "error";
        $scope.error = "Graph render failed: " + (e && (e.message || e));
      }
    }

    // With only a few nodes the layout auto-fit zooms IN and blows the chips up
    // huge; cap the zoom and re-center so nodes stay a sane chip size.
    function clampZoom() {
      if (!cy) return;
      if (cy.zoom() > 1.2) { cy.zoom(1.2); cy.center(); }
    }

    var pulseAnims = [];
    function startCurrentPulse() {
      for (var i = 0; i < pulseAnims.length; i++) pulseAnims[i].stop();
      pulseAnims = [];
      if (!cy) return;
      cy.nodes(".current").forEach(function (n) {
        // Pulse the ring width only — keep the status color so a Running node still
        // reads yellow while it breathes. (A fixed blue override buried the status.)
        var a = n.animation({
          style: { "border-width": 10 },
          duration: 850, alternate: true, loop: true,
        });
        a.play();
        pulseAnims.push(a);
      });
    }

    function onNodeTap(evt) {
      var id = evt.target.data("recordId");
      if (!id) return;
      var url = "/modules/view-panel/" + STEP_MODULE + "/" + id;
      if ($scope.config.openInNewTab) $window.open(url, "_blank");
      else $window.location.href = url;
    }

    function onDragFree() {
      // Queued-only, LOCAL reorder (visual). Persisting the new step-number order
      // is a mutating call — OUT OF SCOPE per plan §8; captured here for a
      // future "Save order" action. Nothing is written to the box.
      if ($scope.mode !== "queued" || !cy) return;
      $scope.localOrder = cy.nodes().sort(function (a, b) {
        return a.position("x") - b.position("x");
      }).map(function (n) { return { id: n.data("recordId"), label: n.data("label") }; });
      $scope.$applyAsync();
    }

    function init() {
      deviceId = ($state.params && $state.params.id) || "";
      var dev = getDevice();
      if (dev) {
        deviceArtifact = dev.ztpfArtifact || null;
        ztpfRunning = !!dev.ztpfRunning;
      }
      $scope.deviceName = (dev && dev.name) || deviceId || "";
      if (!zg) { $scope.state = "error"; $scope.error = "ztpGraph module failed to load."; return; }
      refresh();
    }

    $scope.$on("$destroy", function () {
      cancelPoll();
      for (var i = 0; i < pulseAnims.length; i++) pulseAnims[i].stop();
      if (cy) { try { cy.destroy(); } catch (e) {} cy = null; }
    });

    init();
  }
})();
