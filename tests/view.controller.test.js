"use strict";
// Light controller smoke test. The pure mapping rules are covered in
// ztpGraph.test.js; here we verify the controller wires fetch -> ztpGraph ->
// render + handles error/empty, with $http + cytoscape mocked. Run with:
//   make test-unit WIDGET=ztpAutomationGraph
global.jasmine = global.jasmine || {};

require("angular");
require("angular-mocks");
angular.module("cybersponse", []); // eslint-disable-line no-undef
require("../widget/view.controller.js");

const zg = require("../widget/widgetAssets/js/ztpGraph.js");
const DEVICE = require("../widget/widgetAssets/fixtures/api3/record.json");
const STEPS = require("../widget/widgetAssets/fixtures/api3/ztpf_device_automation_steps.json");

const CTRL_NAME = "ztpAutomationGraph1032DevCtrl";
const ngModule = window.angular.mock.module; // eslint-disable-line no-undef
const ngInject = window.angular.mock.inject; // eslint-disable-line no-undef

// Minimal cytoscape mock: returns an instance with the methods the controller
// touches (.on/.json/.style().json/.layout().run/.nodes().forEach/.destroy) and
// node objects with .animation()/.data()/.position().
function mockCytoscape(track) {
  // track.plays counts animation().play() calls — how we assert the current-step
  // pulse fired (or, when blinkCurrent is off, that it did NOT).
  // play() returns a chainable whose .promise("complete") never resolves, so the
  // grow/shrink loop suspends after the first frame — track.plays counts that the
  // pulse started (or, when blinkCurrent is off, that it did NOT) without spinning.
  const pending = { then: function () { return pending; } };
  const currentNode = {
    animation: function () {
      return { play: function () { if (track) track.plays++; return { promise: function () { return pending; } }; },
        stop: function () {} };
    },
    data: function () {}, position: function () { return 0; },
  };
  const inst = {
    on: function () { return this; },
    json: function () { return this; },
    resize: function () { return this; },
    fit: function () { return this; },
    getElementById: function () { return { length: 0, data: function () {} }; },
    style: function () { return { json: function () { return {}; } }; },
    layout: function () { return { run: function () {} }; },
    nodes: function (sel) {
      // Emulate one ".current" node so startCurrentPulse has something to pulse.
      const list = sel === ".current" ? [currentNode] : [];
      return { forEach: function (fn) { list.forEach(fn); },
        sort: function () { return { map: function () { return []; } }; } };
    },
    destroy: function () {},
  };
  return function () { return inst; };
}

function makeController(overrides) {
  let $scope, $timeout, $httpBackend;
  const opened = []; // captured $window.open(url, target) calls
  const track = { plays: 0 };
  const o = Object.assign({
    config: {},
    record: DEVICE,
    stateParams: { id: "seed-ztp-device-1" },
    stepsResponse: STEPS,
    rejectSteps: false,
  }, overrides || {});
  ngModule("cybersponse", ($provide) => {
    $provide.value("config", o.config);
    $provide.value("FormEntityService", { get: () => ({ originalData: o.record }) });
    $provide.value("$state", { params: o.stateParams });
    $provide.value("$window", { ztpGraph: zg, cytoscape: mockCytoscape(track),
      open: (...a) => opened.push(a),
      setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a),
      getComputedStyle: (...a) => window.getComputedStyle(...a) });
  });
  ngInject((_$rootScope_, _$controller_, _$httpBackend_, _$timeout_) => {
    $scope = _$rootScope_.$new();
    $timeout = _$timeout_;
    $httpBackend = _$httpBackend_;
    if (o.rejectSteps) {
      _$httpBackend_.whenGET(/ztpf_device_automation_steps/).respond(500, "boom");
    } else {
      _$httpBackend_.whenGET(/ztpf_device_automation_steps/).respond(200, o.stepsResponse);
    }
    _$controller_(CTRL_NAME, { $scope, config: o.config });
  });
  return { $scope, $timeout, opened, track, flush: () => { $httpBackend.flush(); $timeout.flush(); } };
}

describe("ztpAutomationGraph view controller", () => {
  // renderGraph bails unless the #ztp-cy container (inside its viewport box) is in
  // the DOM. Provide it so the cytoscape path (and the current-step pulse) runs.
  beforeEach(() => {
    const box = document.createElement("div");
    const inner = document.createElement("div");
    inner.id = "ztp-cy";
    box.appendChild(inner);
    document.body.appendChild(box);
  });
  afterEach(() => { document.body.innerHTML = ""; });

  test("reads the device record + fetches steps -> ready/running", () => {
    const { $scope, flush } = makeController();
    flush();
    expect($scope.deviceName).toBe("FG-Branch101");
    expect($scope.state).toBe("ready");
    expect($scope.mode).toBe("running");
    expect($scope.runGroup).toBe("ztpf-9000000001");
    $scope.$destroy(); // cancels the live poll timer so jest has no open handle
  });

  test("applies orientation + graphHeight config defaults", () => {
    const { $scope, flush } = makeController();
    flush();
    expect($scope.config.orientation).toBe("LR");
    expect($scope.graphHeightPx).toBe("380px");
    expect($scope.config.nodeStyle).toBe("chip");
    $scope.$destroy();
  });

  test("renders without error in card node style", () => {
    const { $scope, flush } = makeController({ config: { nodeStyle: "card" } });
    flush();
    expect($scope.config.nodeStyle).toBe("card");
    expect($scope.state).toBe("ready");
    $scope.$destroy();
  });

  test("blinkCurrent defaults on -> pulses the current step", () => {
    const { $scope, track, flush } = makeController();
    flush();
    expect($scope.config.blinkCurrent).toBe(true);
    expect(track.plays).toBeGreaterThan(0);
    $scope.$destroy();
  });

  test("blinkCurrent=false -> current step does not pulse", () => {
    const { $scope, track, flush } = makeController({ config: { blinkCurrent: false } });
    flush();
    expect($scope.config.blinkCurrent).toBe(false);
    expect(track.plays).toBe(0);
    $scope.$destroy();
  });

  test("clamps an out-of-range graphHeight into px", () => {
    const { $scope, flush } = makeController({ config: { graphHeight: 5000 } });
    flush();
    expect($scope.graphHeightPx).toBe("1200px");
    $scope.$destroy();
  });

  test("error path sets state=error and message", () => {
    const { $scope, flush } = makeController({ rejectSteps: true });
    flush();
    expect($scope.state).toBe("error");
    expect($scope.error).toMatch(/HTTP 500|Failed to load/);
  });

  test("no device id -> error", () => {
    const { $scope } = makeController({ stateParams: { id: "" }, record: null });
    // init runs synchronously; no $http call is made when deviceId is empty
    expect($scope.state).toBe("error");
  });

  // Node-tap modal: openSelectedStep deep-links the selected step; closeStep
  // dismisses it. onNodeTap itself is bound through cytoscape (mocked), so we
  // exercise the $scope handlers the modal buttons call directly.
  test("openSelectedStep opens the step deep-link in a new tab by default", () => {
    const { $scope, opened, flush } = makeController();
    flush();
    $scope.selectedStep = { recordId: "step-uuid-1",
      url: "/modules/view-panel/ztpf_device_automation_steps/step-uuid-1" };
    $scope.openSelectedStep();
    expect(opened).toHaveLength(1);
    expect(opened[0][0]).toBe("/modules/view-panel/ztpf_device_automation_steps/step-uuid-1");
    expect(opened[0][1]).toBe("_blank");
    $scope.$destroy();
  });

  test("openSelectedStep is a no-op with no selection", () => {
    const { $scope, opened, flush } = makeController();
    flush();
    $scope.selectedStep = null;
    $scope.openSelectedStep();
    expect(opened).toHaveLength(0);
    $scope.$destroy();
  });

  test("closeStep clears the selected step", () => {
    const { $scope, flush } = makeController();
    flush();
    $scope.selectedStep = { recordId: "x" };
    $scope.closeStep();
    expect($scope.selectedStep).toBeNull();
    $scope.$destroy();
  });

  // Regression: detectDark() must walk up to a real host ancestor, not read
  // .ztp-ag__cy's own hardcoded opaque background (it started at #ztp-cy,
  // which always painted itself light -> canvas stayed white on SOAR 8.0's
  // dark theme no matter what it sat on).
  test("detects a dark host panel even though the canvas paints its own opaque bg", () => {
    document.body.innerHTML = "";
    const host = document.createElement("div");
    host.style.backgroundColor = "rgb(23, 30, 41)"; // dark SOAR panel
    const root = document.createElement("div");
    root.className = "ztp-ag";
    const cy = document.createElement("div");
    cy.id = "ztp-cy";
    cy.style.backgroundColor = "rgb(251, 252, 253)"; // widget's own light default
    root.appendChild(cy);
    host.appendChild(root);
    document.body.appendChild(host);

    const { $scope, flush } = makeController();
    flush();
    expect($scope.dark).toBe(true);
    $scope.$destroy();
  });

  // Regression: a live poll that ADVANCES the run must repaint the graph — the
  // status ring color must track the new queueStatus and the "current" highlight
  // must move to the newly-running step. The in-place update path (same topology)
  // previously updated node DATA only, so the class-driven highlight and the
  // mapped border-color stayed frozen at the first-render snapshot (all "Added").
  // This drives two polls through a stateful cytoscape mock and asserts the move.
  test("polling updates status color + moves the current-step highlight", () => {
    jest.useFakeTimers();
    // Stateful cytoscape mock: records data/classes/style bypass per node id so we
    // can inspect what the controller pushed after each render.
    const store = {};
    function mkNode(id) {
      return {
        length: 1,
        data: function (d) { if (d === undefined) return store[id].data; store[id].data = d; return this; },
        classes: function (c) { if (c === undefined) return store[id].classes; store[id].classes = c; return this; },
        style: function (k, v) { store[id].style[k] = v; return this; },
        position: function () { return 0; },
        animation: function () {
          return { play: function () { return { promise: function () { return { then: function () { return this; } }; } }; }, stop: function () {} };
        },
      };
    }
    function seed(elements) {
      ((elements && elements.nodes) || []).forEach(function (n) {
        store[n.data.id] = store[n.data.id] || { style: {} };
        store[n.data.id].data = n.data;
        store[n.data.id].classes = n.classes || "";
      });
    }
    const inst = {
      on: function () { return this; }, resize: function () { return this; }, fit: function () { return this; },
      json: function (j) { if (j && j.elements) seed(j.elements); return this; },
      style: function () { return { json: function () { return {}; } }; },
      layout: function () { return { run: function () {} }; },
      getElementById: function (id) { return store[id] ? mkNode(id) : { length: 0 }; },
      nodes: function (sel) {
        const ids = Object.keys(store).filter(function (id) {
          return sel === ".current" ? (store[id].classes || "").split(/\s+/).indexOf("current") >= 0 : true;
        });
        const list = ids.map(mkNode);
        return { forEach: function (fn) { list.forEach(fn); }, sort: function () { return { map: function () { return []; } }; } };
      },
      destroy: function () {},
    };
    const factory = function (opts) { if (opts && opts.elements) seed(opts.elements); return inst; };

    const RG = { name: "ztpf-9000000042", uuid: "rg-42" };
    const step = (id, num, name, val, color, order) => ({
      "@id": "/api/3/ztpf_device_automation_steps/" + id, uuid: "u" + id,
      stepNumber: num, name: name,
      queueStatus: { itemValue: val, color: color, orderIndex: order },
      ztpfRunGroups: RG,
    });
    const RUNNING = "#e6e817", QUEUED = "#b517ef", COMPLETE = "#48f209";
    const runA = { "hydra:member": [        // t0: step 1 running
      step(1, 1, "One", "Running", RUNNING, 2),
      step(2, 2, "Two", "Queued", QUEUED, 1),
      step(3, 3, "Three", "Queued", QUEUED, 1),
    ] };
    const runB = { "hydra:member": [        // t1: step 1 done, step 2 running
      step(1, 1, "One", "Complete", COMPLETE, 3),
      step(2, 2, "Two", "Running", RUNNING, 2),
      step(3, 3, "Three", "Queued", QUEUED, 1),
    ] };
    let current = runA;

    let $scope, $timeout, $httpBackend, $rootScope;
    ngModule("cybersponse", ($provide) => {
      $provide.value("config", {});
      // No ztpfArtifact -> filterLatestRunGroup uses the newest group in the steps.
      $provide.value("FormEntityService", { get: () => ({ originalData: { name: "Dev", uuid: "d1" } }) });
      $provide.value("$state", { params: { id: "d1" } });
      $provide.value("$window", { ztpGraph: zg, cytoscape: factory,
        open: () => {}, setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a),
        getComputedStyle: (...a) => window.getComputedStyle(...a) });
    });
    ngInject((_$rootScope_, _$controller_, _$httpBackend_, _$timeout_) => {
      $rootScope = _$rootScope_; $scope = _$rootScope_.$new(); $timeout = _$timeout_; $httpBackend = _$httpBackend_;
      $httpBackend.whenGET(/ztpf_device_automation_steps/).respond(() => [200, current]);
      _$controller_(CTRL_NAME, { $scope, config: {} });
    });

    // First render (t0): step 1 is the running/current node, painted yellow.
    $httpBackend.flush(); $timeout.flush();
    expect(store.u1.classes.split(/\s+/)).toContain("current");
    expect(store.u1.data.color).toBe(RUNNING);

    // Advance the run and fire the poll timer -> refresh -> in-place re-render.
    current = runB;
    jest.advanceTimersByTime(6000); // fires $window.setTimeout(-> $applyAsync(refresh))
    $rootScope.$digest();           // flush $applyAsync so refresh runs
    $httpBackend.flush();           // resolve the poll GET
    $timeout.flush();               // run the deferred renderGraph (in-place path)

    // Highlight moved to step 2; step 1's ring recolored to Complete; the running
    // ring repainted via the explicit border-color bypass.
    expect(store.u2.classes.split(/\s+/)).toContain("current");
    expect(store.u1.classes.split(/\s+/)).not.toContain("current");
    expect(store.u1.data.color).toBe(COMPLETE);
    expect(store.u1.style["border-color"]).toBe(COMPLETE);
    expect(store.u2.style["border-color"]).toBe(RUNNING);

    $scope.$destroy();
    jest.useRealTimers();
  });
});
