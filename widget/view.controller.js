/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
// @ts-check
// VIEW controller. Harness/SOAR resolves the name as `<name><ver>DevCtrl`
// (ztpAutomationGraph104DevCtrl); `widget bump` rewrites that suffix — never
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
    .controller("ztpAutomationGraph104DevCtrl", ztpAutomationGraph104DevCtrl);

  ztpAutomationGraph104DevCtrl.$inject = [
    "$scope", "config", "$state", "FormEntityService",
    "$http", "$window", "$timeout",
  ];

  /** @param {object} $scope @param {object} config @param {object} $state
   *  @param {object} FormEntityService @param {object} $http
   *  @param {object} $window @param {object} $timeout */
  function ztpAutomationGraph104DevCtrl($scope, config, $state, FormEntityService,
                                        $http, $window, $timeout) {
    var zg = $window.ztpGraph;
    var STEP_MODULE = "ztpf_device_automation_steps";

    $scope.config = angular.extend(
      {}, { title: "ZTP Automation Step Graph", pollSeconds: 6, openInNewTab: true },
      config || {});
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
    var pollTimer = null;   // setTimeout handle
    var deviceId = "";
    var deviceArtifact = null;
    var ztpfRunning = false;

    // Inline SVG icons (white glyph on transparent) — no external asset files.
    function svgUri(svg) {
      return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
    }
    var ICONS = {
      fmg: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="4" y="6" width="16" height="12" rx="2" fill="#fff"/><rect x="7" y="9.5" width="10" height="1.4" fill="#333"/><rect x="7" y="13" width="10" height="1.4" fill="#333"/></svg>'),
      playbook: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#fff" d="M6 4h6v16H6z"/><path fill="#fff" d="M13 4h5v16h-5z" opacity=".7"/><rect x="11.5" y="4" width="1" height="16" fill="#333"/></svg>'),
      fortisoar: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#fff" d="M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5z"/></svg>'),
      ztpf: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="5" r="2.5" fill="#fff"/><circle cx="5" cy="18" r="2.5" fill="#fff"/><circle cx="19" cy="18" r="2.5" fill="#fff"/><path stroke="#fff" stroke-width="1.5" fill="none" d="M12 7.5L5.5 16M12 7.5L18.5 16M5.5 16h13"/></svg>'),
      generic: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="6" fill="#fff"/><circle cx="12" cy="12" r="2" fill="#333"/></svg>'),
    };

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
      var s = [
        { selector: "node", style: {
          "background-color": "data(color)", "background-opacity": 0.9,
          "background-image": function (n) { return ICONS[n.data("icon")] || ICONS.generic; },
          "background-width": "60%", "background-height": "60%",
          "background-fit": "contain", "background-clip": "none",
          "label": "data(label)", "text-valign": "bottom", "text-halign": "center",
          "text-margin-y": 6, "color": "#1f2933", "font-size": 12, "font-weight": 600,
          "border-width": 2, "border-color": "#ffffff", "width": 54, "height": 54,
          "shape": "round-rectangle", "text-outline-width": 2, "text-outline-color": "#fff",
        }},
        { selector: "node.isTerminal", style: { "border-width": 3 } },
        { selector: "node.current", style: { "border-width": 6, "border-color": "#0a84ff" } },
        { selector: "edge", style: {
          "width": 2, "line-color": "#9aa0a6",
          "target-arrow-color": "#9aa0a6", "target-arrow-shape": "triangle",
          "arrow-scale": 1.1, "curve-style": "bezier",
        }},
      ];
      if (queued) {
        s.push({ selector: "edge", style: { "line-color": "#c9ced6", "line-style": "dashed" }});
        s.push({ selector: "node", style: { "cursor": "grab" }});
      }
      return s;
    }

    function layoutFor(els) {
      // Prefer dagre (nice directed LR flow); fall back to the built-in
      // breadthfirst if the cytoscape-dagre extension didn't register (e.g. it
      // loaded before cytoscape/dagre). Register it defensively once.
      var C = $window.cytoscape;
      if (C && C.use && $window.cytoscapeDagre && !C._ztpDagreRegistered) {
        try { C.use($window.cytoscapeDagre); } catch (e) { /* already registered */ }
        C._ztpDagreRegistered = true;
      }
      if ($window.cytoscapeDagre) {
        return { name: "dagre", rankDir: "LR", nodeSep: 36, rankSep: 70, animate: false };
      }
      var rootId = els.nodes.length ? els.nodes[0].data.id : undefined;
      var opts = { name: "breadthfirst", directed: true, circle: false, spacingFactor: 1.15, animate: false };
      if (rootId) opts.roots = [rootId];
      return opts;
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
      try {
        if (!cy) {
          cy = C({ container: container, elements: els, style: cytoscapeStyle(mode),
            layout: layoutFor(els), wheelSensitivity: 0.2, minZoom: 0.4, maxZoom: 2.5,
          });
          cy.on("tap", "node", onNodeTap);
          cy.on("dragfree", "node", onDragFree);
          startCurrentPulse();
        } else {
          cy.json({ elements: els });
          cy.style().json(cytoscapeStyle(mode));
          cy.layout(layoutFor(els)).run();
          startCurrentPulse();
        }
      } catch (e) {
        $scope.state = "error";
        $scope.error = "Graph render failed: " + (e && (e.message || e));
      }
    }

    var pulseAnims = [];
    function startCurrentPulse() {
      for (var i = 0; i < pulseAnims.length; i++) pulseAnims[i].stop();
      pulseAnims = [];
      if (!cy) return;
      cy.nodes(".current").forEach(function (n) {
        var a = n.animation({
          style: { "border-width": 9, "border-color": "#0a84ff", "opacity": 0.55 },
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
