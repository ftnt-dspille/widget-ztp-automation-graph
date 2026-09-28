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

// Derived, not hardcoded: SOAR resolves the controller as `<name><digits>DevCtrl`
// and `widget bump` rewrites that suffix in the source. Pinning the literal here
// meant every version bump left the suite injecting a controller that no longer
// existed.
const INFO = require("../widget/info.json");
const CTRL_NAME = INFO.name + INFO.version.replace(/\./g, "") + "DevCtrl";
const ngModule = window.angular.mock.module; // eslint-disable-line no-undef
const ngInject = window.angular.mock.inject; // eslint-disable-line no-undef

// Minimal cytoscape mock: returns an instance with the methods the controller
// touches (.on/.json/.style().json/.layout().run/.nodes().forEach/.destroy) and
// node objects with .animation()/.data()/.position().
function mockCytoscape(track) {
  // track.plays counts animation().play() calls -- how we assert the current-step
  // pulse fired (or, when blinkCurrent is off, that it did NOT).
  // play() returns a chainable whose .promise("complete") never resolves, so the
  // grow/shrink loop suspends after the first frame -- track.plays counts that the
  // pulse started (or, when blinkCurrent is off, that it did NOT) without spinning.
  const pending = { then: function () { return pending; } };
  const currentNode = {
    animation: function () {
      return { play: function () { if (track) track.plays++; return { promise: function () { return pending; } }; },
        stop: function () {} };
    },
    data: function () {}, position: function () { return 0; },
  };
  // The graph's post-layout framing (fitGraphTop) reads elements().boundingBox()
  // and writes zoom/pan, so the mock has to carry a bounding box and record what
  // was written. track.bbox lets a test pose a specific run shape; layout().run()
  // fires the real "layoutstop" handler the way cytoscape does.
  const handlers = {};
  const inst = {
    on: function (ev, a, b) { handlers[ev] = (typeof a === "function") ? a : b; return this; },
    json: function () { return this; },
    resize: function () { return this; },
    fit: function () { return this; },
    elements: function () {
      return { boundingBox: function () { return (track && track.bbox) || { x1: 0, y1: 0, w: 100, h: 100 }; } };
    },
    zoom: function (z) { if (z === undefined) return track ? track.zoom : 1; if (track) track.zoom = z; return this; },
    pan: function (p) { if (p === undefined) return track ? track.pan : { x: 0, y: 0 }; if (track) track.pan = p; return this; },
    getElementById: function () { return { length: 0, data: function () {} }; },
    style: function () { return { json: function () { return {}; } }; },
    layout: function (opts) { if (track) track.layout = opts; return { run: function () { if (handlers.layoutstop) handlers.layoutstop(); } }; },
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
  const track = { plays: 0, zoom: 1, pan: { x: 0, y: 0 } };
  const o = Object.assign({
    config: {},
    record: DEVICE,
    stateParams: { id: "seed-ztp-device-1" },
    stepsResponse: STEPS,
    rejectSteps: false,
  }, overrides || {});
  track.bbox = o.bbox; // a test can pose the laid-out run's extent
  const served = { body: o.stepsResponse, device: o.record };
  const urls = [];   // every step-collection URL the controller asked for
  ngModule("cybersponse", ($provide) => {
    $provide.value("config", o.config);
    $provide.value("FormEntityService", { get: () => ({ originalData: o.record }) });
    $provide.value("$state", { params: o.stateParams });
    $provide.value("$window", { ztpGraph: zg, cytoscape: mockCytoscape(track),
      open: (...a) => opened.push(a),
      setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a),
      getComputedStyle: (...a) => window.getComputedStyle(...a) });
  });
  let $rootScope;
  ngInject((_$rootScope_, _$controller_, _$httpBackend_, _$timeout_) => {
    $rootScope = _$rootScope_;
    $scope = _$rootScope_.$new();
    $timeout = _$timeout_;
    $httpBackend = _$httpBackend_;
    // The controller re-reads the DEVICE over HTTP every poll (FormEntityService
    // is a page-load snapshot, so ztpfRunning would never flip). Serve it from
    // `served.device` so a test can flip the flag mid-run.
    _$httpBackend_.whenGET(/ztpf_devices\//).respond(() => [200, served.device]);
    if (o.rejectSteps) {
      _$httpBackend_.whenGET(/ztpf_device_automation_steps/).respond(500, "boom");
    } else {
      // Responder reads `served` on every request so a test can change what the
      // box returns between polls (a new run-group appearing, say).
      _$httpBackend_.whenGET(/ztpf_device_automation_steps/).respond((method, url) => {
        urls.push(url);
        return [200, served.body];
      });
    }
    _$controller_(CTRL_NAME, { $scope, config: o.config });
  });
  return { $scope, $timeout, $rootScope, opened, track, urls,
    setSteps: (body) => { served.body = body; },
    setDevice: (rec) => { served.device = rec; },
    flush: () => { $httpBackend.flush(); $timeout.flush(); } };
}

// A synthetic run of n steps. Node ids come straight from each step's uuid
// (ztpGraph.toElements), so a test can address positions by name.
function makeSteps(n) {
  const member = [];
  for (let i = 1; i <= n; i++) {
    member.push({
      "@id": `/api/3/ztpf_device_automation_steps/s${i}`, "@type": "ZtpfDeviceAutomationStep",
      uuid: `s${i}`, id: i, stepNumber: i, name: `Step ${i}`, stepDone: false,
      queueStatus: { "@id": "/api/3/picklists/qs-queued", "@type": "Picklist", itemValue: "Queued", color: "#b517ef" },
    });
  }
  return { "hydra:member": member, "hydra:totalItems": n };
}

describe("ztpAutomationGraph view controller", () => {
  // renderGraph bails unless the #ztp-cy container (inside its viewport box) is in
  // the DOM. Provide it so the cytoscape path (and the current-step pulse) runs.
  // jsdom reports 0 for clientWidth/clientHeight, but fitGraphTop sizes the graph
  // from the viewport box -- so give the box the real widget geometry (the
  // .ztp-ag__cy viewport at the default 380px graphHeight).
  function sizeBox(box, w, h) {
    Object.defineProperty(box, "clientWidth", { value: w, configurable: true });
    Object.defineProperty(box, "clientHeight", { value: h, configurable: true });
  }
  // availWidth() reads the box's PARENT (.ztp-ag__graph-wrap), which is what the
  // widget is actually allowed to use. On the box that is a col-lg-12 row --
  // 2265px measured live -- so default to something panel-sized rather than the
  // 211px the widget used to pin itself to.
  let host;
  function setPanelWidth(w) {
    Object.defineProperty(host, "clientWidth", { value: w, configurable: true });
  }
  beforeEach(() => {
    host = document.createElement("div");
    const box = document.createElement("div");
    const inner = document.createElement("div");
    inner.id = "ztp-cy";
    box.appendChild(inner);
    host.appendChild(box);
    sizeBox(box, 272, 367);
    setPanelWidth(2265);
    document.body.appendChild(host);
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

  // A col-lg-12 row is 2265px on the box -- far more than a dozen steps need --
  // so the widget takes a max-width cap. Blank/0 keeps the old full-panel behavior.
  // One controller per test: angular-mocks allows a single injector per spec.
  test("no graphWidth -> the widget fills the panel", () => {
    const { $scope, flush } = makeController();
    flush();
    expect($scope.graphMaxWidth).toBe("100%");
    $scope.$destroy();
  });

  test("graphWidth caps the widget width", () => {
    const { $scope, flush } = makeController({ config: { graphWidth: 900 } });
    flush();
    expect($scope.graphMaxWidth).toBe("900px");
    $scope.$destroy();
  });

  test("graphWidth below the floor clamps to 320px", () => {
    const { $scope, flush } = makeController({ config: { graphWidth: 50 } });
    flush();
    expect($scope.graphMaxWidth).toBe("320px");
    $scope.$destroy();
  });

  test("graphWidth above the ceiling clamps to 4000px", () => {
    const { $scope, flush } = makeController({ config: { graphWidth: 99999 } });
    flush();
    expect($scope.graphMaxWidth).toBe("4000px");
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


  // Regression: the step fetch carried no $limit, so the API served its default
  // page of 30. A device holding 44 records (a finished 22-step run plus 22
  // group-less steps staged for the next one) returned only 8 of the current
  // group on page 1 -- the graph drew steps 15-22 and silently dropped the first
  // fourteen. It looked like a layout bug; it was a truncated read.
  test("asks for the whole step history, not the default page", () => {
    const { $scope, flush, urls } = makeController();
    flush();
    expect(urls.length).toBeGreaterThan(0);
    expect(urls[0]).toMatch(/[?&]\$limit=500\b/);
    expect($scope.truncated).toBe("");
    $scope.$destroy();
  });

  // ...and if the box still has more than we asked for, say so rather than
  // drawing a short graph that looks complete.
  test("a still-truncated read is surfaced, not hidden", () => {
    const body = JSON.parse(JSON.stringify(STEPS));
    body["hydra:totalItems"] = body["hydra:member"].length + 12;
    const { $scope, flush } = makeController({ stepsResponse: body });
    flush();
    expect($scope.state).toBe("ready");        // draw what we have...
    expect($scope.truncated).toMatch(/Showing \d+ of \d+ step records/);  // ...but admit it
    $scope.$destroy();
  });

  // Regression: FormEntityService hands back the record the PAGE loaded and never
  // refetches it, so ztpfRunning was frozen at whatever it was when the panel
  // opened -- on a live box the badge still read "running" over 22 Complete
  // steps. The device is now re-read over HTTP every poll.
  //
  // The device GET is deliberately NOT awaited before rendering: gating the draw
  // on it let a slow box stall the graph entirely. So the two requests race, and
  // the guarantee is "by the next poll", not "in the same pass" -- that is what
  // this pins. Steps stay Queued throughout so the flag is the ONLY thing that
  // can move the mode; an all-terminal run reaches "completed" without it (see
  // ztpGraph.test.js).
  test("a device flag that flips on the box reaches the widget without a reload", () => {
    jest.useFakeTimers();
    const G = "ztpf-1787334082-114";
    const queued = {
      "hydra:member": [1, 2].map((i) => ({
        "@id": `/api/3/ztpf_device_automation_steps/${G}-${i}`,
        uuid: `${G}-${i}`, id: i, stepNumber: i, name: `Step ${i}`,
        ztpfRunGroups: { name: G },
        queueStatus: { itemValue: "Queued", color: "#b517ef" },
      })),
    };
    const dev = (running) => Object.assign({}, DEVICE, { ztpfRunning: running, ztpfArtifact: null });
    // Panel opens on a dispatched run: steps not started, but the flag says go.
    const c = makeController({ record: dev(true), stepsResponse: queued });
    c.flush();
    expect(c.$scope.mode).toBe("running");

    // The box clears the flag. Two polls, so the assertion holds whichever way
    // the device/steps requests race within a single pass.
    c.setDevice(dev(false));
    for (let i = 0; i < 2; i++) {
      jest.advanceTimersByTime(6000);
      c.$rootScope.$digest();
      c.flush();
    }
    expect(c.$scope.mode).toBe("queued");

    c.$scope.$destroy();
    jest.useRealTimers();
  });

  // Regression: when a run FINISHES the widget used to cancel its poll timer, so a
  // second ZTPf2 run against the same device left the completed graph frozen on
  // screen -- its steps were queueing and completing in the Active Steps grid
  // below while the graph still drew the previous group, until someone reloaded
  // the page. A finished run now keeps a slower idle poll and swaps itself over
  // to the newer run-group on its own.
  test("a completed run picks up the NEXT run-group without a reload", () => {
    jest.useFakeTimers();
    const OLD = "ztpf-1787256389-117", NEW = "ztpf-1787321496-117";
    const runOf = (group, status) => ({
      "hydra:member": [1, 2].map((i) => ({
        "@id": `/api/3/ztpf_device_automation_steps/${group}-${i}`,
        uuid: `${group}-${i}`, id: i, stepNumber: i, name: `Step ${i}`,
        ztpfRunGroups: { name: group },
        queueStatus: { itemValue: status, color: "#00ff00" },
      })),
    });
    const done = runOf(OLD, "Complete");
    // The device record is the one the panel loaded BEFORE the new run started:
    // its artifact still names the old group, which is exactly the stale input
    // that used to pin the graph.
    const record = Object.assign({}, DEVICE, {
      ztpfRunning: false, ztpfArtifact: { ztfGroup: OLD },
    });
    const c = makeController({ record: record, stepsResponse: done });
    c.flush();
    expect(c.$scope.mode).toBe("completed");
    expect(c.$scope.runGroup).toBe(OLD);

    // A new run appears on the box. Fire the idle poll (default 20s).
    c.setSteps({ "hydra:member": done["hydra:member"].concat(runOf(NEW, "Queued")["hydra:member"]) });
    jest.advanceTimersByTime(20000);
    c.$rootScope.$digest();
    c.flush();

    expect(c.$scope.runGroup).toBe(NEW);
    expect(c.$scope.mode).toBe("queued");
    expect(c.$scope.state).toBe("ready");

    c.$scope.$destroy();
    jest.useRealTimers();
  });

  // Regression: a device with no steps yet must keep looking, too -- the panel is
  // often open before the first run is dispatched.
  test("the empty state keeps polling instead of giving up", () => {
    jest.useFakeTimers();
    const c = makeController({ stepsResponse: { "hydra:member": [] } });
    c.$scope.$digest();
    expect(c.$scope.state).toBe("loading");
    c.flush();
    expect(c.$scope.state).toBe("empty");

    c.setSteps(STEPS);
    jest.advanceTimersByTime(20000);
    c.$rootScope.$digest();
    c.flush();
    expect(c.$scope.state).toBe("ready");

    c.$scope.$destroy();
    jest.useRealTimers();
  });

  // Regression: a live poll that ADVANCES the run must repaint the graph -- the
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
      $httpBackend.whenGET(/ztpf_devices\//).respond(200, { name: "Dev", uuid: "d1" });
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

  // REGRESSION (live on 10.99.248.206, device fgt4a, 22 steps, TB + card):
  // the layout's own `fit` derived the zoom from the WIDTH (a 196px card into a
  // 220px surface -> 0.79), which shrank the vertical extent, and then CENTRED
  // the result -- leaving pan.y 307 against a 367px viewport. Scrolled to the
  // top the user saw a screenful of empty canvas and only the top of step 1.
  // The flow must start at the top pad, and must never be zoomed out just to
  // squeeze a card into a column that should have been widened for it.
  test("a long vertical run is pinned to the top of the viewport, not centred", () => {
    const { $scope, flush, track } = makeController({
      config: { orientation: "TB", nodeStyle: "card", graphHeight: 380 },
      // A 22-step column of cards, as dagre lays it out (note the non-zero
      // origin -- dagre does not start at 0, and the pan has to subtract it).
      bbox: { x1: -4.5, y1: -3.5, w: 210, h: 2664 },
    });
    flush();
    expect(track.zoom).toBe(1);                       // not width-crushed
    expect(track.pan.y).toBeCloseTo(16 + 3.5, 1);     // GRAPH_PAD - bb.y1
    expect(track.pan.y).toBeLessThan(367);            // step 1 is above the fold
    $scope.$destroy();
  });

  test("a short run is never magnified past 1:1", () => {
    const { $scope, flush, track } = makeController({
      config: { orientation: "TB", nodeStyle: "card" },
      bbox: { x1: 0, y1: 0, w: 100, h: 120 },
    });
    flush();
    expect(track.zoom).toBe(1);
    $scope.$destroy();
  });

  test("a horizontal run fits on height and starts at the left edge", () => {
    const { $scope, flush, track } = makeController({
      config: { orientation: "LR", nodeStyle: "chip" },
      bbox: { x1: 0, y1: 0, w: 4000, h: 670 },        // taller than the viewport
    });
    flush();
    expect(track.zoom).toBeCloseTo(335 / 670, 2);     // (367 - 32) / bb.h
    expect(track.pan.x).toBe(16);                     // GRAPH_PAD, left-pinned
    $scope.$destroy();
  });

  // A short horizontal run -- the common case, and the one that looked worst:
  // the frame stretched to the stride-based guess and the run hugged its left
  // border with a screen of empty canvas beside it.
  test("a short horizontal run is centred, and the frame hugs it", () => {
    const box = document.getElementById("ztp-cy").parentElement;
    sizeBox(box, 940, 367);                          // a panel-width frame
    const { $scope, flush, track } = makeController({
      config: { orientation: "LR", nodeStyle: "chip" },
      bbox: { x1: 0, y1: 0, w: 600, h: 110 },        // and a run that fits in it
    });
    flush();
    expect(track.zoom).toBe(1);                      // never magnified
    // The frame shrank to the content instead of keeping the 940px guess...
    expect(parseInt(box.style.width, 10)).toBeLessThan(700);
    // ...on BOTH axes: graphHeight is a cap for a run that scrolls, not a height
    // a single row of nodes gets padded out to.
    expect(parseInt(box.style.height, 10)).toBeLessThan(200);
    expect(box.style.minHeight).toBe("0");
    // ...and what is left of the slack is split evenly, not dumped on the right.
    expect(track.pan.x).toBeGreaterThanOrEqual(16);
    expect(track.pan.x).toBeLessThan(24);
    $scope.$destroy();
  });

  // REGRESSION: the hug above was first written as "only on the horizontal
  // flows", on the theory that narrowing a width-bound box would feed back into
  // its zoom. Two things were wrong with that. The feedback cannot happen -- the
  // shrink only fires when the content FITS, and then the zoom is clamped to 1
  // either way -- and the layout it excluded is the one it was reported against:
  // a three-step zig-zag is a single row, visually identical to an LR flow, and
  // it kept its full 380px frame with the run pinned to the top of it.
  test("a short zig-zag hugs its row too, not just the horizontal flows", () => {
    const box = document.getElementById("ztp-cy").parentElement;
    sizeBox(box, 940, 367);
    const { $scope, flush, track } = makeController({
      config: { orientation: "GRID", nodeStyle: "card" },
      bbox: { x1: 0, y1: 0, w: 600, h: 90 },
    });
    flush();
    expect(track.zoom).toBe(1);
    expect(parseInt(box.style.height, 10)).toBeLessThan(200);
    expect(parseInt(box.style.width, 10)).toBeLessThan(700);
    // A hugged frame must still be LARGER than the surface it holds. The box is
    // border-box with a 1px border, so sizing the surface to the box exactly
    // leaves the content area 2px short and both scrollbars appear on a graph
    // that visibly fits -- which is how this shipped once.
    const inner = document.getElementById("ztp-cy");
    expect(parseInt(inner.style.width, 10)).toBeLessThanOrEqual(
      parseInt(box.style.width, 10) - 2);
    expect(parseInt(inner.style.height, 10)).toBeLessThanOrEqual(
      parseInt(box.style.height, 10) - 2);
    $scope.$destroy();
  });

  // The zig-zag used to be cytoscape's `grid` at ceil(sqrt(n)) columns: a square
  // regardless of the panel, filled strictly row-major -- so the last step of a
  // row connected back to the first step of the next with an edge across the
  // whole width, which reads as a grid but not as a flow. It is now a preset
  // snake whose column count comes from the width the widget actually has.
  describe("zig-zag (GRID)", () => {
    function gridPositions(n, panelWidth) {
      const ctl = makeController({
        config: { orientation: "GRID", nodeStyle: "card" },
        stepsResponse: makeSteps(n),
        // No ztpfArtifact: the synthetic steps carry no run group, so leaving the
        // real fixture's artifact in place would filter every one of them out.
        record: { name: "grid-dev", uuid: "grid-dev" },
      });
      if (panelWidth != null) setPanelWidth(panelWidth);
      ctl.flush();
      const at = (i) => ctl.track.layout.positions({ id: () => `s${i}` });
      return { ctl, at, layout: ctl.track.layout };
    }

    test("snakes: odd rows run backwards, so consecutive steps stay adjacent", () => {
      // 2265px panel / 230px card stride -> 9 columns.
      const { ctl, at, layout } = gridPositions(22);
      expect(layout.name).toBe("preset");
      expect(at(1)).toEqual({ x: 0, y: 0 });            // row 0 starts at the left
      expect(at(9)).toEqual({ x: 8 * 230, y: 0 });      // ...and ends at column 8
      expect(at(10)).toEqual({ x: 8 * 230, y: 120 });   // row 1 drops straight down
      expect(at(11)).toEqual({ x: 7 * 230, y: 120 });   // ...then runs back leftwards
      expect(at(18)).toEqual({ x: 0, y: 120 });         // row 1 ends at the left
      expect(at(19)).toEqual({ x: 0, y: 240 });         // row 2 drops straight down
      // Every step is one stride from the next -- that is what "flow" means here.
      for (let i = 1; i < 22; i++) {
        const a = at(i), b = at(i + 1);
        const d = Math.abs(a.x - b.x) / 230 + Math.abs(a.y - b.y) / 120;
        expect(d).toBe(1);
      }
      ctl.$scope.$destroy();
    });

    // angular-mocks allows ONE injector per test, so each panel width gets its
    // own test rather than several controllers in one block.
    test("a wide panel wraps at its own column count, not sqrt(n)", () => {
      // sqrt(22) would say 5 columns however wide the panel is; 2265px of card
      // strides is 9, so step 10 is the one that wraps.
      const { ctl, at } = gridPositions(22, 2265);
      expect(at(9).y).toBe(0);
      expect(at(10).y).toBe(120);
      ctl.$scope.$destroy();
    });

    test("a narrow panel wraps sooner", () => {
      const { ctl, at } = gridPositions(22, 720);   // (720-32)/230 -> 2 columns
      expect(at(2)).toEqual({ x: 230, y: 0 });
      expect(at(3)).toEqual({ x: 230, y: 120 });    // wraps after 2, snaking back
      ctl.$scope.$destroy();
    });

    test("never fewer than one column, even narrower than a single card", () => {
      const { ctl, at } = gridPositions(3, 120);
      expect(at(1)).toEqual({ x: 0, y: 0 });
      expect(at(2)).toEqual({ x: 0, y: 120 });      // single column, stacks
      ctl.$scope.$destroy();
    });

    test("never more columns than steps", () => {
      const { ctl, at } = gridPositions(2, 2265);   // 9 cols available, 2 steps
      expect(at(1)).toEqual({ x: 0, y: 0 });
      expect(at(2)).toEqual({ x: 230, y: 0 });      // one row, no wrap
      ctl.$scope.$destroy();
    });
  });
});
