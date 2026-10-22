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
const GROUP = require("../widget/widgetAssets/fixtures/api3/run_group.json");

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
    layout: function (opts) { if (track) { track.layout = opts; track.layouts = (track.layouts || 0) + 1; } return { run: function () { if (handlers.layoutstop) handlers.layoutstop(); } }; },
    nodes: function (sel) {
      // Emulate one ".current" node so startCurrentPulse has something to pulse.
      const list = sel === ".current" ? [currentNode] : [];
      return { forEach: function (fn) { list.forEach(fn); },
        sort: function () { return { map: function () { return []; } }; } };
    },
    destroy: function () {},
    destroyed: function () { return false; },
    container: function () { return document.getElementById("ztp-cy"); },
  };
  return function () { return inst; };
}

// Cytoscape the way the vendored build behaves: one instance per call, and the
// constructor destroys the instance already registered on that container
// (container._cyreg). A destroyed instance has no renderer, so the mutators the
// controller calls throw what the box showed. calls[] is every instance made.
function registryCytoscape() {
  const calls = [];
  const factory = function (opts) {
    const box = opts && opts.container;
    if (box && box._cyreg) box._cyreg.destroy();
    let dead = false;
    const live = function (ret) {
      return function () {
        if (dead) throw new TypeError("can't access property \"notify\", t is null");
        return typeof ret === "function" ? ret.apply(this, arguments) : this;
      };
    };
    const inst = {
      on: live(), json: live(), resize: live(), fit: live(), zoom: live(), pan: live(),
      elements: live(function () { return { boundingBox: function () { return { x1: 0, y1: 0, w: 100, h: 100 }; } }; }),
      getElementById: live(function () { return { length: 0 }; }),
      style: live(function () { return { json: live() }; }),
      layout: live(function () { return { run: function () {} }; }),
      nodes: live(function () {
        return { forEach: function () {}, sort: function () { return { map: function () { return []; } }; } };
      }),
      destroy: function () { dead = true; if (box && box._cyreg === inst) box._cyreg = null; },
      destroyed: function () { return dead; },
      container: function () { return box; },
    };
    if (box) box._cyreg = inst;
    calls.push(inst);
    return inst;
  };
  factory.calls = calls;
  return factory;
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
    // Run-group records by uuid (the last IRI segment the controller GETs).
    groups: { "rg-1": GROUP },
  }, overrides || {});
  track.bbox = o.bbox; // a test can pose the laid-out run's extent
  const served = { body: o.stepsResponse, device: o.record, groups: o.groups };
  const urls = [];   // every step-collection URL the controller asked for
  ngModule("cybersponse", ($provide) => {
    $provide.value("config", o.config);
    $provide.value("FormEntityService", { get: () => ({ originalData: o.record }) });
    $provide.value("$state", { params: o.stateParams });
    $provide.value("$window", { ztpGraph: zg, cytoscape: o.cytoscape || mockCytoscape(track),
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
    _$httpBackend_.whenGET(/ztpf_run_groups\//).respond((method, url) => {
      const g = served.groups[url.split("/").pop()];
      return g ? [200, g] : [404, {}];
    });
    if (o.rejectSteps) {
      _$httpBackend_.whenGET(/ztpf_device_automation_steps/).respond(500, "boom");
    } else {
      // Responder reads `served` on every request so a test can change what the
      // box returns between polls (a new run-group appearing, say).
      _$httpBackend_.whenGET(/ztpf_device_automation_steps/).respond((method, url) => {
        urls.push(url);
        // A function body answers per request (its 0-based index), so a test
        // can give two in-flight passes different answers.
        return [200, typeof served.body === "function" ? served.body(urls.length - 1) : served.body];
      });
    }
    _$controller_(CTRL_NAME, { $scope, config: o.config });
  });
  return { $scope, $timeout, $rootScope, opened, track, urls,
    setSteps: (body) => { served.body = body; },
    setDevice: (rec) => { served.device = rec; },
    setGroup: (uuid, rec) => { served.groups[uuid] = rec; },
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

  // The badge follows the RUN GROUP's ztpfRunning, re-read every poll. Reported
  // live: the last run group's steps were left at Running/Queued, the group's
  // ztpfRunning was false, and the badge still said RUNNING. Steps stay
  // unchanged throughout so the group record is the ONLY thing that moves.
  test("the badge follows the run group's ztpfRunning, not the steps", () => {
    jest.useFakeTimers();
    const G = "ztpf-1791307913";
    const RG = { "@id": "/api/3/ztpf_run_groups/g176", uuid: "g176", name: G };
    const steps = {
      "hydra:member": [["Running", 1], ["Queued", 2]].map(([v, i]) => ({
        "@id": `/api/3/ztpf_device_automation_steps/${G}-${i}`,
        uuid: `${G}-${i}`, id: i, stepNumber: i, name: `Step ${i}`, stepDone: false,
        ztpfRunGroups: RG, queueStatus: { itemValue: v },
      })),
    };
    const group = (running, status) => Object.assign({}, RG,
      { ztpfRunning: running, status: { itemValue: status } });
    const record = Object.assign({}, DEVICE, { ztpfRunning: false,
      ztpfArtifact: { ztfGroup: G, ztfGroup_id: 176, ztfGroup_fqid: RG["@id"] } });
    const c = makeController({ record, stepsResponse: steps, groups: { g176: group(true, "Running") } });
    c.flush();
    expect(c.$scope.mode).toBe("running");
    expect(c.$scope.statusLabel).toBe("Running");
    expect(c.track.plays).toBeGreaterThan(0);      // the running step pulses

    // The box clears the group's flag; its status is left at Running.
    c.setGroup("g176", group(false, "Running"));
    jest.advanceTimersByTime(6000);
    c.$rootScope.$digest();
    c.flush();
    expect(c.$scope.mode).not.toBe("running");
    expect(c.$scope.statusLabel).not.toBe("Running");

    // ...and when it lands on Complete, the badge says so.
    c.setGroup("g176", group(false, "Complete"));
    jest.advanceTimersByTime(20000);
    c.$rootScope.$digest();
    c.flush();
    expect(c.$scope.mode).toBe("completed");
    expect(c.$scope.statusLabel).toBe("Complete");
    expect(c.$scope.state).toBe("ready");          // the finished graph stays drawn
    expect(c.$scope.runGroup).toBe(G);

    c.$scope.$destroy();
    jest.useRealTimers();
  });

  // Live on the ZTPF box: 69 run groups keep ztpfRunning true with status
  // Complete or Fail long after the run ended. The badge must show the status,
  // and the poll must drop to the idle rate.
  test("a latched ztpfRunning flag does not override a Complete status", () => {
    const G = "ztpf-1787598333-118";
    const RG = { "@id": "/api/3/ztpf_run_groups/g342", uuid: "g342", name: G };
    const steps = { "hydra:member": [["Complete", 1], ["Running", 2]].map(([v, i]) => ({
      "@id": `/api/3/ztpf_device_automation_steps/x${i}`, uuid: `x${i}`, stepNumber: i,
      name: `Step ${i}`, stepDone: true, ztpfRunGroups: RG, queueStatus: { itemValue: v },
    })) };
    const record = Object.assign({}, DEVICE, { ztpfRunning: true,
      ztpfArtifact: { ztfGroup: G, ztfGroup_fqid: RG["@id"] } });
    const c = makeController({ record, stepsResponse: steps, groups: { g342: Object.assign({}, RG,
      { ztpfRunning: true, status: { itemValue: "Complete", color: "#48f209" } }) } });
    c.flush();
    expect(c.$scope.mode).toBe("completed");
    expect(c.$scope.statusLabel).toBe("Complete");
    c.$scope.$destroy();
  });

  test("Refresh re-reads the steps now and redraws from scratch", () => {
    jest.useFakeTimers();
    const c = makeController();
    c.flush();
    const reads = c.urls.length, layouts = c.track.layouts;
    expect(c.$scope.lastUpdated).toBeInstanceOf(Date);
    c.$scope.refreshNow();
    expect(c.$scope.refreshing).toBe(true);
    c.flush();
    expect(c.urls.length).toBe(reads + 1);          // read immediately, not on the poll timer
    expect(c.track.layouts).toBe(layouts + 1);      // full re-layout, not an in-place patch
    expect(c.$scope.refreshing).toBe(false);
    expect(c.$scope.state).toBe("ready");
    c.$scope.$destroy();
    jest.useRealTimers();
  });

  // Two passes in flight (a poll, then a Refresh click): only the newest may
  // land. The older one resolving last used to repaint the graph with what it
  // read.
  test("an older pass resolving after a newer one is dropped", () => {
    const c = makeController();
    c.flush();
    const first = c.urls.length;
    // Pass A reads the run; pass B reads staged steps with no run group. A has
    // to fetch its run group after its steps arrive and B (pending) does not,
    // so without the guard A lands LAST and leaves the graph drawn from A's
    // older read.
    const staged = { "hydra:member": [{ "@id": "/api/3/ztpf_device_automation_steps/p1", uuid: "p1",
      stepNumber: 1, name: "Staged", stepDone: false, ztpfRunGroups: null, queueStatus: { itemValue: "New" } }] };
    c.setSteps((i) => (i === first ? STEPS : staged));
    c.$scope.refreshNow();      // pass A
    c.$scope.refreshNow();      // pass B supersedes it
    c.flush();
    expect(c.$scope.mode).toBe("pending");
    expect(c.$scope.refreshing).toBe(false);
    c.$scope.$destroy();
  });

  // Rule 1: steps staged on the device with no run group (stepDone false) win
  // over the artifact's group, and are labelled as pending.
  test("group-less, not-done steps draw as Pending steps", () => {
    const pending = [1, 2].map((i) => ({
      "@id": `/api/3/ztpf_device_automation_steps/p${i}`, uuid: `p${i}`, id: 100 + i,
      stepNumber: i, name: `Staged ${i}`, stepDone: false, ztpfRunGroups: null,
      queueStatus: { itemValue: "New" },
    }));
    const body = { "hydra:member": STEPS["hydra:member"].concat(pending) };
    const c = makeController({ stepsResponse: body });
    c.flush();
    expect(c.$scope.state).toBe("ready");
    expect(c.$scope.mode).toBe("pending");
    expect(c.$scope.statusLabel).toBe("Pending steps");
    expect(c.$scope.runGroup).toBe("");
    c.$scope.$destroy();
  });

  // Regression: when a run FINISHES the widget used to cancel its poll timer, so a
  // second ZTPf2 run against the same device left the completed graph frozen on
  // screen until someone reloaded the page. A finished run keeps a slower idle
  // poll; when the device's artifact moves to the new group, the graph follows.
  test("a completed run picks up the NEXT run-group without a reload", () => {
    jest.useFakeTimers();
    const OLD = "ztpf-1787256389-117", NEW = "ztpf-1787321496-117";
    const runOf = (group, status) => ({
      "hydra:member": [1, 2].map((i) => ({
        "@id": `/api/3/ztpf_device_automation_steps/${group}-${i}`,
        uuid: `${group}-${i}`, id: i, stepNumber: i, name: `Step ${i}`,
        ztpfRunGroups: { "@id": `/api/3/ztpf_run_groups/${group}`, uuid: group, name: group },
        queueStatus: { itemValue: status, color: "#00ff00" },
      })),
    });
    const groupRec = (name, running, status) => ({ "@id": `/api/3/ztpf_run_groups/${name}`, uuid: name,
      name, ztpfRunning: running, status: { itemValue: status } });
    const art = (g) => Object.assign({}, DEVICE, { ztpfRunning: false,
      ztpfArtifact: { ztfGroup: g, ztfGroup_fqid: `/api/3/ztpf_run_groups/${g}` } });
    const done = runOf(OLD, "Complete");
    const c = makeController({ record: art(OLD), stepsResponse: done,
      groups: { [OLD]: groupRec(OLD, false, "Complete"), [NEW]: groupRec(NEW, true, "Running") } });
    c.flush();
    expect(c.$scope.mode).toBe("completed");
    expect(c.$scope.runGroup).toBe(OLD);

    // A new run appears on the box and the device's artifact names it. Fire
    // the idle poll (default 20s).
    c.setSteps({ "hydra:member": done["hydra:member"].concat(runOf(NEW, "Queued")["hydra:member"]) });
    c.setDevice(art(NEW));
    jest.advanceTimersByTime(20000);
    c.$rootScope.$digest();
    c.flush();

    expect(c.$scope.runGroup).toBe(NEW);
    expect(c.$scope.mode).toBe("running");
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

  // Regression: the platform rebuilt the widget mid-poll (pending steps claimed
  // by a run group). The old controller's in-flight pass built a graph on the
  // new widget's #ztp-cy, which destroyed the live widget's instance, and its
  // next render threw "can't access property notify, t is null" until the
  // record was reopened.
  test("rebuilds the graph when its cytoscape instance was destroyed underneath it", () => {
    const cyto = registryCytoscape();
    const { $scope, flush } = makeController({ cytoscape: cyto });
    flush();
    expect(cyto.calls.length).toBe(1);
    // Someone else claims the container (another controller on #ztp-cy).
    cyto({ container: document.getElementById("ztp-cy") });
    expect(cyto.calls[0].destroyed()).toBe(true);

    $scope.refreshNow();
    flush();

    expect($scope.error).toBe("");
    expect($scope.state).toBe("ready");
    expect(cyto.calls.length).toBe(3);
    expect(cyto.calls[2].destroyed()).toBe(false);
    $scope.$destroy();
  });

  test("a destroyed controller's in-flight refresh neither renders nor polls", () => {
    jest.useFakeTimers();
    const cyto = registryCytoscape();
    const c = makeController({ cytoscape: cyto });
    c.flush();
    expect(cyto.calls.length).toBe(1);

    c.$scope.refreshNow();   // pass in flight...
    c.$scope.$destroy();     // ...when the platform tears the widget down
    c.flush();

    // The torn-down controller built nothing on the (shared) container, so it
    // could not destroy a newer widget's graph, and left no poll running.
    expect(cyto.calls.length).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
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
        removeStyle: function (k) { delete store[id].style[k]; return this; },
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
      destroyed: function () { return false; },
      container: function () { return document.getElementById("ztp-cy"); },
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
      // No ztpfArtifact -> selectView falls back to the newest group in the steps.
      $provide.value("FormEntityService", { get: () => ({ originalData: { name: "Dev", uuid: "d1" } }) });
      $provide.value("$state", { params: { id: "d1" } });
      $provide.value("$window", { ztpGraph: zg, cytoscape: factory,
        open: () => {}, setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a),
        getComputedStyle: (...a) => window.getComputedStyle(...a) });
    });
    ngInject((_$rootScope_, _$controller_, _$httpBackend_, _$timeout_) => {
      $rootScope = _$rootScope_; $scope = _$rootScope_.$new(); $timeout = _$timeout_; $httpBackend = _$httpBackend_;
      $httpBackend.whenGET(/ztpf_devices\//).respond(200, { name: "Dev", uuid: "d1" });
      $httpBackend.whenGET(/ztpf_run_groups\//).respond(200,
        Object.assign({}, RG, { ztpfRunning: true, status: { itemValue: "Running" } }));
      $httpBackend.whenGET(/ztpf_device_automation_steps/).respond(() => [200, current]);
      _$controller_(CTRL_NAME, { $scope, config: {} });
    });

    // First render (t0): step 1 is the running/current node, painted yellow.
    $httpBackend.flush(); $timeout.flush();
    expect(store.u1.classes.split(/\s+/)).toContain("current");
    expect(store.u1.data.color).toBe(RUNNING);

    // A stopped pulse leaves its last border-width on the node as a bypass. The
    // node that USED to be current kept that thick ring and read as the live
    // step after the run moved on.
    store.u1.style["border-width"] = 9;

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
    expect(store.u1.style["border-width"]).toBeUndefined();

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
