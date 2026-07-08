"use strict";
// Pure-logic tests for the typed ztpGraph module (widgetAssets/js/ztpGraph.ts,
// emitted to ztpGraph.js). No DOM, no cytoscape, no Angular — just the mapping
// rules. Run with: make test-unit WIDGET=ztpAutomationGraph
const zg = require("../widget/widgetAssets/js/ztpGraph.js");

function step(over) {
  return Object.assign({
    uuid: "s1", stepNumber: 1, name: "s1", triggerKey: "FortiManager DeviceDB",
    queueStatus: { itemValue: "Queued", color: "#b517ef", orderIndex: 1 },
    ztpfRunGroups: { name: "ztpf-1" },
  }, over || {});
}

describe("ztpGraph.pickItemValue", () => {
  test("unwraps a picklist object", () => {
    expect(zg.pickItemValue({ itemValue: "Failed" })).toBe("Failed");
  });
  test("passes a bare string through", () => {
    expect(zg.pickItemValue("Running")).toBe("Running");
  });
  test("null/undefined -> empty", () => {
    expect(zg.pickItemValue(null)).toBe("");
    expect(zg.pickItemValue(undefined)).toBe("");
  });
});

describe("ztpGraph.statusInfo", () => {
  const cases = [
    ["Added", "#411cdd", 0, { isTerminal: false, isRunning: false, isQueued: true }],
    ["Queued", "#b517ef", 1, { isTerminal: false, isRunning: false, isQueued: true }],
    ["Running", "#e6e817", 2, { isTerminal: false, isRunning: true, isQueued: false }],
    ["Complete", "#48f209", 3, { isTerminal: true, isRunning: false, isQueued: false }],
    ["Failed", "#ea0707", 4, { isTerminal: true, isRunning: false, isQueued: false }],
  ];
  for (const [val, color, order, flags] of cases) {
    test(val + " -> color/order/flags from the picklist object", () => {
      const si = zg.statusInfo({ queueStatus: { itemValue: val, color: color, orderIndex: order } });
      expect(si.value).toBe(val);
      expect(si.color).toBe(color);
      expect(si.order).toBe(order);
      expect(si.isTerminal).toBe(flags.isTerminal);
      expect(si.isRunning).toBe(flags.isRunning);
      expect(si.isQueued).toBe(flags.isQueued);
    });
  }
  test("falls back to QUEUE_STATUS color when the picklist object omits it", () => {
    const si = zg.statusInfo({ queueStatus: { itemValue: "Running" } });
    expect(si.color).toBe("#e6e817");
    expect(si.isRunning).toBe(true);
  });
  test("unknown status -> grey, order 99", () => {
    const si = zg.statusInfo({ queueStatus: { itemValue: "Bogus" } });
    expect(si.color).toBe("#9aa0a6");
    expect(si.order).toBe(99);
    expect(si.isTerminal).toBe(false);
  });
});

describe("ztpGraph.parseTriggerKey + stepIcon", () => {
  test("splits '<category> <type>' on first space", () => {
    expect(zg.parseTriggerKey({ triggerKey: "FortiManager DeviceDB" })).toEqual({ category: "FortiManager", type: "DeviceDB" });
    expect(zg.parseTriggerKey({ triggerKey: "FortiSOAR Playbook" })).toEqual({ category: "FortiSOAR", type: "Playbook" });
    expect(zg.parseTriggerKey({ triggerKey: "ZTPF" })).toEqual({ category: "ZTPF", type: "" });
  });
  test("Playbook type wins (regardless of category) -> playbook icon", () => {
    expect(zg.stepIcon({ triggerKey: "FortiSOAR Playbook" })).toBe("playbook");
  });
  test("category drives the icon otherwise", () => {
    expect(zg.stepIcon({ triggerKey: "FortiManager DeviceDB" })).toBe("fmg");
    expect(zg.stepIcon({ triggerKey: "FortiSOAR DeviceDB" })).toBe("fortisoar");
    expect(zg.stepIcon({ triggerKey: "ZTPF DeviceDB" })).toBe("ztpf");
    expect(zg.stepIcon({ triggerKey: "" })).toBe("generic");
  });
});

describe("ztpGraph.sortByStepNumber", () => {
  test("ascending, stable, does not mutate input", () => {
    const input = [step({ stepNumber: 3 }), step({ stepNumber: 1 }), step({ stepNumber: 2 })];
    const out = zg.sortByStepNumber(input);
    expect(out.map(s => s.stepNumber)).toEqual([1, 2, 3]);
    expect(input.map(s => s.stepNumber)).toEqual([3, 1, 2]); // untouched
  });
  test("missing stepNumber sorts last (treated as 0)", () => {
    const out = zg.sortByStepNumber([step({ stepNumber: 5 }), step({ stepNumber: null })]);
    expect(out.map(s => s.stepNumber)).toEqual([5, null]);
  });
});

describe("ztpGraph.filterLatestRunGroup", () => {
  const rg1 = "ztpf-9000000001", rg0 = "ztpf-9000000000";
  const steps = [
    step({ uuid: "a", stepNumber: 1, ztpfRunGroups: { name: rg1 } }),
    step({ uuid: "b", stepNumber: 2, ztpfRunGroups: { name: rg1 } }),
    step({ uuid: "old1", stepNumber: 1, ztpfRunGroups: { name: rg0 } }),
    step({ uuid: "old2", stepNumber: 2, ztpfRunGroups: { name: rg0 } }),
  ];
  test("keeps only the artifact.ztfGroup run, sorted ascending", () => {
    const out = zg.filterLatestRunGroup(steps, { ztfGroup: rg1 });
    expect(out.map(s => s.uuid)).toEqual(["a", "b"]);
  });
  test("falls back to the newest run-group by name when no artifact", () => {
    const out = zg.filterLatestRunGroup(steps, null);
    expect(out.map(s => s.uuid)).toEqual(["a", "b"]); // rg1 > rg0 lexically
  });
  test("empty input -> empty", () => {
    expect(zg.filterLatestRunGroup([], null)).toEqual([]);
  });
});

describe("ztpGraph.deriveGraphMode", () => {
  test("running wins over queued", () => {
    const steps = [step({ queueStatus: { itemValue: "Queued" } }), step({ queueStatus: { itemValue: "Running" } })];
    expect(zg.deriveGraphMode(steps, false)).toBe("running");
  });
  test("all Added/Queued -> queued", () => {
    const steps = [step({ queueStatus: { itemValue: "Added" } }), step({ queueStatus: { itemValue: "Queued" } })];
    expect(zg.deriveGraphMode(steps, false)).toBe("queued");
  });
  test("all terminal -> completed", () => {
    const steps = [step({ queueStatus: { itemValue: "Complete" } }), step({ queueStatus: { itemValue: "Failed" } })];
    expect(zg.deriveGraphMode(steps, false)).toBe("completed");
  });
  test("device.ztpfRunning forces running even if steps look queued", () => {
    const steps = [step({ queueStatus: { itemValue: "Queued" } })];
    expect(zg.deriveGraphMode(steps, true)).toBe("running");
  });
  test("empty -> empty", () => {
    expect(zg.deriveGraphMode([], false)).toBe("empty");
  });
});

describe("ztpGraph.currentStep", () => {
  test("returns the Running step", () => {
    const steps = [
      step({ uuid: "c", stepNumber: 1, queueStatus: { itemValue: "Complete" } }),
      step({ uuid: "d", stepNumber: 2, queueStatus: { itemValue: "Running" } }),
      step({ uuid: "e", stepNumber: 3, queueStatus: { itemValue: "Queued" } }),
    ];
    expect(zg.currentStep(steps).uuid).toBe("d");
  });
  test("no running -> first non-terminal by stepNumber", () => {
    const steps = [
      step({ uuid: "c", stepNumber: 1, queueStatus: { itemValue: "Complete" } }),
      step({ uuid: "e", stepNumber: 3, queueStatus: { itemValue: "Queued" } }),
    ];
    expect(zg.currentStep(steps).uuid).toBe("e");
  });
  test("all terminal -> null", () => {
    const steps = [step({ queueStatus: { itemValue: "Complete" } })];
    expect(zg.currentStep(steps)).toBeNull();
  });
});

describe("ztpGraph.toElements", () => {
  const steps = [
    step({ uuid: "u1", stepNumber: 1, name: "one", queueStatus: { itemValue: "Complete", color: "#48f209", orderIndex: 3 }, triggerKey: "FortiManager DeviceDB" }),
    step({ uuid: "u2", stepNumber: 2, name: "two", queueStatus: { itemValue: "Running", color: "#e6e817", orderIndex: 2 }, triggerKey: "FortiSOAR Playbook" }),
  ];
  test("builds a node per step + an edge chaining them by stepNumber", () => {
    const g = zg.toElements(steps, { mode: "running" });
    expect(g.nodes).toHaveLength(2);
    expect(g.edges).toHaveLength(1);
    expect(g.edges[0].data.source).toBe("u1");
    expect(g.edges[0].data.target).toBe("u2");
  });
  test("node carries status color + type icon", () => {
    const g = zg.toElements(steps, { mode: "running" });
    expect(g.nodes[0].data.color).toBe("#48f209");
    expect(g.nodes[0].data.icon).toBe("fmg");
    expect(g.nodes[1].data.icon).toBe("playbook");
  });
  test("the Running node is flagged current", () => {
    const g = zg.toElements(steps, { mode: "running" });
    expect(g.nodes[0].data.isCurrent).toBe(false);
    expect(g.nodes[1].data.isCurrent).toBe(true);
    expect(g.nodes[1].classes).toContain("current");
  });
  test("queued mode -> nodes grabbable; running -> not grabbable", () => {
    expect(zg.toElements(steps, { mode: "queued" }).nodes[0].grabbable).toBe(true);
    expect(zg.toElements(steps, { mode: "running" }).nodes[0].grabbable).toBe(false);
  });
  test("node label is the step name prefixed by the step number", () => {
    const g = zg.toElements(steps, { mode: "running" });
    expect(g.nodes[0].data.label).toBe("1. one");
    expect(g.nodes[1].data.label).toBe("2. two");
  });
  test("label falls back to 'Step N' when the step has no name", () => {
    const g = zg.toElements([step({ uuid: "x", stepNumber: 3, name: "" })], { mode: "running" });
    expect(g.nodes[0].data.label).toBe("Step 3");
  });
});

describe("ztpGraph.deepLinkUrl + errorMessage", () => {
  test("deep link uses uuid", () => {
    expect(zg.deepLinkUrl({ uuid: "abc-123" })).toBe("/modules/view-panel/ztpf_device_automation_steps/abc-123");
  });
  test("falls back to @id tail when no uuid", () => {
    expect(zg.deepLinkUrl({ "@id": "/api/3/ztpf_device_automation_steps/xyz" })).toBe("/modules/view-panel/ztpf_device_automation_steps/xyz");
  });
  test("errorMessage pulls outputSourceData.output.msg", () => {
    expect(zg.errorMessage({ outputSourceData: { output: { error: true, msg: "boom" } } })).toBe("boom");
    expect(zg.errorMessage({ outputSourceData: null })).toBe("");
  });
});
