"use strict";
// Pure-logic tests for the typed ztpGraph module (widgetAssets/js/ztpGraph.ts,
// emitted to ztpGraph.js). No DOM, no cytoscape, no Angular -- just the mapping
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
  // The nine real ztpfDeviceStepStatus values, with the colours the box ships.
  // The old table modelled five, two of which exist in no picklist ("Added",
  // and "Failed" -- the value is "Fail").
  const cases = [
    ["New",          "#b6a6b4", 0, { isTerminal: false, isRunning: false, isQueued: true,  isBlocked: false, isFailed: false, badge: "" }],
    ["Preparing",    "#e91784", 1, { isTerminal: false, isRunning: false, isQueued: true,  isBlocked: false, isFailed: false, badge: "" }],
    ["Input Needed", "#b1ae06", 2, { isTerminal: false, isRunning: false, isQueued: true,  isBlocked: true,  isFailed: false, badge: "attention" }],
    ["Ready",        "#0e12f6", 3, { isTerminal: false, isRunning: false, isQueued: true,  isBlocked: false, isFailed: false, badge: "" }],
    ["Queued",       "#b517ef", 4, { isTerminal: false, isRunning: false, isQueued: true,  isBlocked: false, isFailed: false, badge: "" }],
    ["Running",      "#07b7f6", 5, { isTerminal: false, isRunning: true,  isQueued: false, isBlocked: false, isFailed: false, badge: "" }],
    ["Complete",     "#34ca46", 6, { isTerminal: true,  isRunning: false, isQueued: false, isBlocked: false, isFailed: false, badge: "" }],
    ["Fail",         "#ff0000", 7, { isTerminal: true,  isRunning: false, isQueued: false, isBlocked: false, isFailed: true,  badge: "fail" }],
    ["Cancelled",    "#808080", 8, { isTerminal: true,  isRunning: false, isQueued: false, isBlocked: false, isFailed: false, badge: "cancelled" }],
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
      expect(si.isBlocked).toBe(flags.isBlocked);
      expect(si.isFailed).toBe(flags.isFailed);
      expect(si.badge).toBe(flags.badge);
    });
  }

  // REGRESSION: isTerminal tested for "Failed" while the picklist value is
  // "Fail". A failed step therefore never counted as finished -- currentStep()
  // kept returning it, so the pulse stuck on it and the widget polled a dead
  // run every 6s forever. Same for Cancelled, which was modelled nowhere.
  test("Fail and Cancelled are terminal (not 'Failed')", () => {
    expect(zg.statusInfo({ queueStatus: { itemValue: "Fail" } }).isTerminal).toBe(true);
    expect(zg.statusInfo({ queueStatus: { itemValue: "Cancelled" } }).isTerminal).toBe(true);
  });

  test("falls back to QUEUE_STATUS color when the picklist object omits it", () => {
    const si = zg.statusInfo({ queueStatus: { itemValue: "Running" } });
    expect(si.color).toBe("#07b7f6");
    expect(si.isRunning).toBe(true);
  });
  test("unknown status -> grey, order 99", () => {
    const si = zg.statusInfo({ queueStatus: { itemValue: "Bogus" } });
    expect(si.color).toBe("#9aa0a6");
    expect(si.order).toBe(99);
    expect(si.isTerminal).toBe(false);
    expect(si.badge).toBe("");
  });
});

describe("ztpGraph.parseTriggerKey + stepIcon", () => {
  test("splits '<category> <type>' on first space", () => {
    expect(zg.parseTriggerKey({ triggerKey: "FortiManager DeviceDB" })).toEqual({ category: "FortiManager", type: "DeviceDB" });
    expect(zg.parseTriggerKey({ triggerKey: "FortiSOAR Playbook" })).toEqual({ category: "FortiSOAR", type: "Playbook" });
    expect(zg.parseTriggerKey({ triggerKey: "ZTPF" })).toEqual({ category: "ZTPF", type: "" });
  });

  // The icon is keyed on ACTION TYPE now. Keying it on category drew one glyph
  // for all seven FortiManager types in live use -- 232 of the 300 step records
  // on the lab box wore the identical icon.
  test("every trigger key in live use on the box gets its family", () => {
    const live = {
      "FortiManager Remote CLI": "cli",
      "FortiManager Proxy API": "api",
      "FortiManager DeviceDB": "configdb",
      "FortiManager JSON RPC": "api",
      "FortiManager Install Device Config": "configdb",
      "FortiManager Upgrade Device Firmware": "firmware",
      "FortiManager Upgrade Preflight": "firmware",
      "ZTPF Diff Step Output": "analysis",
      "ZTPF Report": "analysis",
      "ZTPF Wait for Condition": "control",
    };
    for (const [tk, family] of Object.entries(live)) {
      expect(zg.stepIcon({ triggerKey: tk })).toBe(family);
    }
  });

  test("the seven FortiManager types in use no longer share one icon", () => {
    const fmg = ["Remote CLI", "Proxy API", "DeviceDB", "JSON RPC",
      "Install Device Config", "Upgrade Device Firmware", "Upgrade Preflight"];
    const icons = new Set(fmg.map((t) => zg.stepIcon({ triggerKey: "FortiManager " + t })));
    expect(icons.size).toBeGreaterThan(1);
    expect(icons).toEqual(new Set(["cli", "api", "configdb", "firmware"]));
  });

  test("action types with no actions on the box are still mapped", () => {
    expect(zg.stepIcon({ triggerKey: "FortiManager Remote TCL" })).toBe("cli");
    expect(zg.stepIcon({ triggerKey: "FortiManager PolicyDB" })).toBe("configdb");
    expect(zg.stepIcon({ triggerKey: "FortiManager Provisioning Jinja Teamplate" })).toBe("configdb");
    expect(zg.stepIcon({ triggerKey: "ZTPF Validate Step Output" })).toBe("analysis");
    expect(zg.stepIcon({ triggerKey: "FortiSOAR Playbook" })).toBe("control");
  });

  test("an unrecognised type falls back to something category-shaped", () => {
    expect(zg.stepIcon({ triggerKey: "FortiManager Some New Thing" })).toBe("configdb");
    expect(zg.stepIcon({ triggerKey: "ZTPF Some New Thing" })).toBe("analysis");
    expect(zg.stepIcon({ triggerKey: "FortiSOAR Some New Thing" })).toBe("control");
    expect(zg.stepIcon({ triggerKey: "" })).toBe("generic");
  });
});

describe("ztpGraph.deriveGraphMode", () => {
  const s = (v) => ({ queueStatus: { itemValue: v } });
  test("running wins over everything", () => {
    expect(zg.deriveGraphMode([s("Running"), s("Input Needed"), s("Fail")], false)).toBe("running");
  });
  test("Input Needed parks the run as blocked, not queued", () => {
    expect(zg.deriveGraphMode([s("Input Needed"), s("Queued")], false)).toBe("blocked");
  });
  test("nothing started yet -> queued", () => {
    expect(zg.deriveGraphMode([s("New"), s("Ready"), s("Queued")], false)).toBe("queued");
  });
  // Previously unreachable: a run containing a failure reported itself running
  // forever, because "Fail" never satisfied the "Failed" terminal test.
  test("a finished run containing a Fail is failed, not completed", () => {
    expect(zg.deriveGraphMode([s("Complete"), s("Fail")], false)).toBe("failed");
  });
  // ZTPf2 carries on past a failed step (guide 7b), so a run with a failure and
  // steps still pending is NOT finished -- reporting "failed" here would stop
  // the widget polling a run that is still advancing.
  test("a Fail with steps still pending is still in flight, not failed", () => {
    expect(zg.deriveGraphMode([s("Complete"), s("Fail"), s("Queued")], false)).toBe("running");
  });
  test("all terminal and no failure -> completed", () => {
    expect(zg.deriveGraphMode([s("Complete"), s("Cancelled")], false)).toBe("completed");
  });
  test("no steps -> empty", () => {
    expect(zg.deriveGraphMode([], false)).toBe("empty");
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
  // Regression: the artifact is read once when the panel opens, so on a page left
  // open across two runs it names the PREVIOUS group. A newer group in the steps
  // must win, or the finished run stays on screen while the new one queues.
  test("a newer run-group in the steps beats a stale artifact.ztfGroup", () => {
    const rg2 = "ztpf-9000000002";
    const withNew = steps.concat([
      step({ uuid: "n1", stepNumber: 1, ztpfRunGroups: { name: rg2 } }),
      step({ uuid: "n2", stepNumber: 2, ztpfRunGroups: { name: rg2 } }),
    ]);
    const out = zg.filterLatestRunGroup(withNew, { ztfGroup: rg1 });
    expect(out.map(s => s.uuid)).toEqual(["n1", "n2"]);
  });
  test("an artifact naming a group with no steps falls back to the newest real one", () => {
    const out = zg.filterLatestRunGroup(steps, { ztfGroup: "ztpf-8000000000" });
    expect(out.map(s => s.uuid)).toEqual(["a", "b"]);
  });
});

describe("ztpGraph.deriveGraphMode", () => {
  test("running wins over queued", () => {
    const steps = [step({ queueStatus: { itemValue: "Queued" } }), step({ queueStatus: { itemValue: "Running" } })];
    expect(zg.deriveGraphMode(steps, false)).toBe("running");
  });
  test("all pending -> queued", () => {
    const steps = [step({ queueStatus: { itemValue: "Ready" } }), step({ queueStatus: { itemValue: "Queued" } })];
    expect(zg.deriveGraphMode(steps, false)).toBe("queued");
  });
  test("all terminal -> completed", () => {
    const steps = [step({ queueStatus: { itemValue: "Complete" } }), step({ queueStatus: { itemValue: "Cancelled" } })];
    expect(zg.deriveGraphMode(steps, false)).toBe("completed");
  });
  test("device.ztpfRunning forces running even if steps look queued", () => {
    const steps = [step({ queueStatus: { itemValue: "Queued" } })];
    expect(zg.deriveGraphMode(steps, true)).toBe("running");
  });
  // Regression: ztpfRunning is a device-level latch that outlives the run. On a
  // live box all 22 steps read Complete while the flag was still true, and the
  // badge said "running" over a finished graph.
  test("all-terminal steps beat a stale ztpfRunning latch", () => {
    const steps = [step({ queueStatus: { itemValue: "Complete" } }),
                   step({ queueStatus: { itemValue: "Complete" } })];
    expect(zg.deriveGraphMode(steps, true)).toBe("completed");
  });
  test("a failed-but-finished run beats the latch too", () => {
    const steps = [step({ queueStatus: { itemValue: "Complete" } }),
                   step({ queueStatus: { itemValue: "Fail" } })];
    expect(zg.deriveGraphMode(steps, true)).toBe("failed");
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
  test("node carries status color + action-type icon family", () => {
    const g = zg.toElements(steps, { mode: "running" });
    expect(g.nodes[0].data.color).toBe("#48f209");
    expect(g.nodes[0].data.icon).toBe("configdb");   // FortiManager DeviceDB
    expect(g.nodes[1].data.icon).toBe("control");    // FortiSOAR Playbook
    expect(g.nodes[0].data.badge).toBe("");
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
