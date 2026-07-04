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

const CTRL_NAME = "ztpAutomationGraph104DevCtrl";
const ngModule = window.angular.mock.module; // eslint-disable-line no-undef
const ngInject = window.angular.mock.inject; // eslint-disable-line no-undef

// Minimal cytoscape mock: returns an instance with the methods the controller
// touches (.on/.json/.style().json/.layout().run/.nodes().forEach/.destroy) and
// node objects with .animation()/.data()/.position().
function mockCytoscape() {
  const inst = {
    on: function () { return this; },
    json: function () { return this; },
    style: function () { return { json: function () { return {}; } }; },
    layout: function () { return { run: function () {} }; },
    nodes: function () {
      return { forEach: function () {}, sort: function () { return { map: function () { return []; } }; } };
    },
    destroy: function () {},
  };
  return function () { return inst; };
}

function makeController(overrides) {
  let $scope, $timeout, $httpBackend;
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
    $provide.value("$window", { ztpGraph: zg, cytoscape: mockCytoscape(), open: () => {},
      setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a) });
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
  return { $scope, $timeout, flush: () => { $httpBackend.flush(); $timeout.flush(); } };
}

describe("ztpAutomationGraph view controller", () => {
  test("reads the device record + fetches steps -> ready/running", () => {
    const { $scope, flush } = makeController();
    flush();
    expect($scope.deviceName).toBe("FG-Branch101");
    expect($scope.state).toBe("ready");
    expect($scope.mode).toBe("running");
    expect($scope.runGroup).toBe("ztpf-9000000001");
    $scope.$destroy(); // cancels the live poll timer so jest has no open handle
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
});
