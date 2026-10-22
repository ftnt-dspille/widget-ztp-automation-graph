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
  // The artifact names the device's last run group and is authoritative: the
  // device is re-read every poll, so it is never a page-load leftover. (It used
  // to lose to the newest group in the steps, back when it WAS read once.)
  test("the artifact's group wins over a newer group in the steps", () => {
    const rg2 = "ztpf-9000000002";
    const withNew = steps.concat([
      step({ uuid: "n1", stepNumber: 1, ztpfRunGroups: { name: rg2 } }),
      step({ uuid: "n2", stepNumber: 2, ztpfRunGroups: { name: rg2 } }),
    ]);
    const out = zg.filterLatestRunGroup(withNew, { ztfGroup: rg1 });
    expect(out.map(s => s.uuid)).toEqual(["a", "b"]);
  });
  test("matches the artifact by fqid when the step's group name differs", () => {
    const out = zg.filterLatestRunGroup([
      step({ uuid: "x", ztpfRunGroups: { "@id": "/api/3/ztpf_run_groups/g9", uuid: "g9", name: "other" } }),
      step({ uuid: "a", ztpfRunGroups: { name: rg1 } }),
    ], { ztfGroup_fqid: "/api/3/ztpf_run_groups/g9" });
    expect(out.map(s => s.uuid)).toEqual(["x"]);
  });
  test("group-less steps are never part of a run group", () => {
    const out = zg.filterLatestRunGroup([step({ uuid: "loose", ztpfRunGroups: null })], null);
    expect(out).toEqual([]);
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
  // The heartbeat goes only on a step whose status says Running. The old
  // fallback ("first non-terminal") pulsed a Queued node while the status said
  // something else was running.
  test("no Running step -> null (no heartbeat on a Queued/Ready step)", () => {
    const steps = [
      step({ uuid: "c", stepNumber: 1, queueStatus: { itemValue: "Complete" } }),
      step({ uuid: "e", stepNumber: 3, queueStatus: { itemValue: "Queued" } }),
    ];
    expect(zg.currentStep(steps)).toBeNull();
  });
  // Live on the ZTPF box: a step of a crashed run keeps Running with stepDone
  // true. A live Running step wins over it, whatever the step numbers.
  test("a Running step not marked done wins over a stale Running one", () => {
    const steps = [
      step({ uuid: "stale", stepNumber: 2, stepDone: true, queueStatus: { itemValue: "Running" } }),
      step({ uuid: "live", stepNumber: 5, stepDone: false, queueStatus: { itemValue: "Running" } }),
    ];
    expect(zg.currentStep(steps).uuid).toBe("live");
    expect(zg.currentStep([steps[0]]).uuid).toBe("stale");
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

describe("ztpGraph.selectView", () => {
  const G = "ztpf-1791307913";
  const grouped = (uuid, n, status) => step({ uuid, stepNumber: n, stepDone: status === "Complete",
    queueStatus: { itemValue: status }, ztpfRunGroups: { "@id": "/api/3/ztpf_run_groups/g176", uuid: "g176", name: G } });
  const loose = (uuid, n, done) => step({ uuid, stepNumber: n, stepDone: done, ztpfRunGroups: null,
    queueStatus: { itemValue: done ? "Complete" : "New" } });
  const ART = { ztfGroup: G, ztfGroup_id: 176, ztfGroup_fqid: "/api/3/ztpf_run_groups/g176" };

  test("steps with no run group and stepDone false are drawn as pending", () => {
    const v = zg.selectView([grouped("a", 1, "Complete"), loose("p2", 2, false), loose("p1", 1, false)], ART);
    expect(v.kind).toBe("pending");
    expect(v.steps.map((s) => s.uuid)).toEqual(["p1", "p2"]);
    expect(v.groupName).toBe("");
  });
  // Seen live: a device with 40 group-less steps, every one stepDone true.
  // That is history, not a pending run, and must not hide the last group.
  test("group-less steps that are done are not pending", () => {
    const v = zg.selectView([loose("old", 1, true), grouped("a", 1, "Complete")], ART);
    expect(v.kind).toBe("group");
    expect(v.steps.map((s) => s.uuid)).toEqual(["a"]);
    expect(v.groupName).toBe(G);
  });
  test("no pending -> the artifact's run group", () => {
    const v = zg.selectView([grouped("b", 2, "Queued"), grouped("a", 1, "Complete")], ART);
    expect(v.kind).toBe("group");
    expect(v.steps.map((s) => s.uuid)).toEqual(["a", "b"]);
  });
  test("nothing to draw -> empty", () => {
    expect(zg.selectView([], ART).kind).toBe("empty");
    expect(zg.selectView([loose("old", 1, true)], null).kind).toBe("empty");
  });
});

describe("ztpGraph.runGroupIri", () => {
  test("prefers the artifact's fqid", () => {
    expect(zg.runGroupIri({ ztfGroup_fqid: "/api/3/ztpf_run_groups/g1" }, [])).toBe("/api/3/ztpf_run_groups/g1");
  });
  test("falls back to the step's expanded run group", () => {
    expect(zg.runGroupIri({}, [step({ ztpfRunGroups: { "@id": "/api/3/ztpf_run_groups/g2", name: "x" } })]))
      .toBe("/api/3/ztpf_run_groups/g2");
    expect(zg.runGroupIri(null, [step({ ztpfRunGroups: { uuid: "g3", name: "x" } })]))
      .toBe("/api/3/ztpf_run_groups/g3");
  });
  test("ignores an fqid that is not a run-group IRI", () => {
    expect(zg.runGroupIri({ ztfGroup_fqid: "/api/3/ztpf_run_groups?id=1" }, [])).toBe("");
  });
});

describe("ztpGraph.groupStatus", () => {
  const pl = (v) => ({ itemValue: v });
  const done = [step({ queueStatus: pl("Complete") })];
  test("ztpfRunning true -> running", () => {
    const st = zg.groupStatus({ ztpfRunning: true, status: pl("Running") }, done);
    expect(st).toEqual({ mode: "running", label: "Running", color: "", running: true });
  });
  // The reported bug: the badge said RUNNING over a group whose ztpfRunning was
  // false. The flag decides, whatever the status picklist (or the steps) say.
  test("status Running but ztpfRunning false -> NOT running", () => {
    const st = zg.groupStatus({ ztpfRunning: false, status: pl("Running") },
      [step({ queueStatus: pl("Running") }), step({ queueStatus: pl("Queued") })], true);
    expect(st.running).toBe(false);
    expect(st.mode).toBe("stopped");
  });
  test("a finished group shows its own status", () => {
    expect(zg.groupStatus({ ztpfRunning: false, status: pl("Complete") }, done))
      .toEqual({ mode: "completed", label: "Complete", color: "", running: false });
    expect(zg.groupStatus({ ztpfRunning: false, status: pl("Fail") }, done).mode).toBe("failed");
    expect(zg.groupStatus({ ztpfRunning: false, status: pl("Reviewing") }, done).label).toBe("Reviewing");
    expect(zg.groupStatus({ ztpfRunning: false, status: pl("New") }, done).mode).toBe("new");
  });
  // Live on .81: the picklist there has Fail Detected / Abort Detected, not
  // Fail. The badge shows the box's own value and colour, whatever it is.
  test("a status value this code has never seen is shown verbatim, in its colour", () => {
    const fd = zg.groupStatus({ ztpfRunning: false, status: { itemValue: "Fail Detected", color: "#ff0000" } }, done);
    expect(fd).toEqual({ mode: "failed", label: "Fail Detected", color: "#ff0000", running: false });
    const ab = zg.groupStatus({ ztpfRunning: false, status: { itemValue: "Abort Detected", color: "#f86b6b" } }, done);
    expect(ab.label).toBe("Abort Detected");
    expect(ab.mode).toBe("stopped");
  });
  test("badgeTextColor picks text that reads on the background", () => {
    expect(zg.badgeTextColor("#ffffff")).toBe("#1f2933");   // .81's New is white
    expect(zg.badgeTextColor("#48f209")).toBe("#1f2933");
    expect(zg.badgeTextColor("#ff0000")).toBe("#ffffff");
    expect(zg.badgeTextColor("nope")).toBe("");
  });
  // The step's embedded group copy carries status as a bare IRI: unreadable, so
  // the steps decide -- but never "running" while the flag is off.
  test("unreadable status falls back to the steps", () => {
    const g = { ztpfRunning: false, status: "/api/3/picklists/abc" };
    expect(zg.groupStatus(g, done).mode).toBe("completed");
    expect(zg.groupStatus(g, [step({ queueStatus: pl("Fail") })]).mode).toBe("failed");
  });
  test("no group at all -> the device flag decides, while a step is unfinished", () => {
    const live = [step({ queueStatus: pl("Complete") }), step({ queueStatus: pl("Queued") })];
    expect(zg.groupStatus(null, live, true).running).toBe(true);
    expect(zg.groupStatus(null, done, false).mode).toBe("completed");
    // Every step finished: a latched device flag does not make it running.
    expect(zg.groupStatus(null, done, true).running).toBe(false);
  });
  // The reported bug, as it sits on the ZTPF box: 69 run groups read
  // ztpfRunning true with status Complete or Fail, weeks after they ended.
  // The status is written when the run ends; the flag is never cleared.
  test("ztpfRunning true but status Complete/Fail -> NOT running", () => {
    const stuck = [step({ queueStatus: pl("Complete") }), step({ stepDone: true, queueStatus: pl("Running") })];
    const c = zg.groupStatus({ ztpfRunning: true, status: { itemValue: "Complete", color: "#48f209" } }, stuck);
    expect(c).toEqual({ mode: "completed", label: "Complete", color: "#48f209", running: false });
    expect(zg.groupStatus({ ztpfRunning: true, status: pl("Fail") }, stuck).running).toBe(false);
    expect(zg.groupStatus({ ztpfRunning: true, status: pl("Reviewing") }, stuck).running).toBe(false);
  });
  test("ztpfRunning true + unreadable status: running only while a step is unfinished", () => {
    const g = { ztpfRunning: true, status: "/api/3/picklists/abc" };
    expect(zg.groupStatus(g, done).running).toBe(false);
    expect(zg.groupStatus(g, [step({ queueStatus: pl("Running") })]).running).toBe(true);
  });
});

describe("ztpGraph.stepDurationSeconds + formatDuration", () => {
  const at = (status, a, b) => step({ queueStatus: { itemValue: status }, stepStartTimestamp: a, stepStopTimestamp: b });
  test("a Complete step reports stop - start", () => {
    expect(zg.stepDurationSeconds(at("Complete", 1000, 1157))).toBe(157);
  });
  test("not complete, missing or inverted timestamps -> null", () => {
    expect(zg.stepDurationSeconds(at("Running", 1000, 1157))).toBeNull();
    expect(zg.stepDurationSeconds(at("Complete", null, 1157))).toBeNull();
    expect(zg.stepDurationSeconds(at("Complete", 1200, 1100))).toBeNull();
  });
  test("formats like the run group's totalRunningTime", () => {
    expect(zg.formatDuration(0)).toBe("0s");
    expect(zg.formatDuration(42)).toBe("42s");
    expect(zg.formatDuration(157)).toBe("2m 37s");
    expect(zg.formatDuration(120)).toBe("2m");
    expect(zg.formatDuration(3840)).toBe("1h 4m");
    expect(zg.formatDuration(null)).toBe("");
  });
  test("a completed node's label carries its duration; others do not", () => {
    const g = zg.toElements([
      step({ uuid: "c", stepNumber: 1, name: "one", queueStatus: { itemValue: "Complete" }, stepStartTimestamp: 10, stepStopTimestamp: 52 }),
      step({ uuid: "r", stepNumber: 2, name: "two", queueStatus: { itemValue: "Running" }, stepStartTimestamp: 52 }),
    ], { mode: "running" });
    expect(g.nodes[0].data.label).toBe("1. one\n42s");
    expect(g.nodes[0].data.duration).toBe("42s");
    expect(g.nodes[1].data.label).toBe("2. two");
  });
});

describe("ztpGraph.toElements noCurrent + pending", () => {
  const steps = [step({ uuid: "r", stepNumber: 1, queueStatus: { itemValue: "Running" } })];
  test("noCurrent flags no node current (a stopped group does not pulse)", () => {
    const g = zg.toElements(steps, { mode: "stopped", noCurrent: true });
    expect(g.nodes[0].data.isCurrent).toBe(false);
    expect(g.nodes[0].classes).not.toContain("current");
  });
  test("pending steps are grabbable, like queued", () => {
    expect(zg.toElements(steps, { mode: "pending" }).nodes[0].grabbable).toBe(true);
  });
});

// The step record's status is `status`. queueStatus stops at Running when the
// step starts: live on the ZTPF box, 1013 of 1982 steps read status Complete
// with queueStatus Running. Reading queueStatus drew a finished run as all
// Running, cyan, with the heartbeat on step 1.
describe("ztpGraph status field: `status` wins over queueStatus", () => {
  const pl = (v, color, orderIndex) => ({ itemValue: v, color, orderIndex });
  const RUN = pl("Running", "#07b7f6", 5);
  test("a finished step reads its `status`, not the stuck queueStatus", () => {
    const s = step({ status: pl("Complete", "#34ca46", 10), queueStatus: RUN, stepDone: true });
    const si = zg.statusInfo(s);
    expect(si.value).toBe("Complete");
    expect(si.color).toBe("#34ca46");
    expect(si.isTerminal).toBe(true);
    expect(si.isRunning).toBe(false);
  });
  test("no `status` -> queueStatus is the fallback", () => {
    expect(zg.statusInfo(step({ queueStatus: RUN })).value).toBe("Running");
    expect(zg.statusInfo(step({ status: null, queueStatus: RUN })).value).toBe("Running");
  });
  test("a finished run whose queueStatus all reads Running: no heartbeat, completed", () => {
    const steps = [1, 2, 3].map((n) => step({ uuid: "s" + n, stepNumber: n, stepDone: true,
      status: pl("Complete", "#34ca46", 10), queueStatus: RUN }));
    expect(zg.currentStep(steps)).toBeNull();
    expect(zg.deriveGraphMode(steps, false)).toBe("completed");
    expect(zg.toElements(steps, { mode: "completed" }).nodes.every((n) => !n.data.isCurrent)).toBe(true);
  });
  test("mid-run: the heartbeat is on the step whose `status` is Running", () => {
    const steps = [
      step({ uuid: "a", stepNumber: 1, stepDone: true, status: pl("Complete"), queueStatus: RUN }),
      step({ uuid: "b", stepNumber: 2, status: RUN, queueStatus: RUN }),
      step({ uuid: "c", stepNumber: 3, status: pl("Queued"), queueStatus: pl("Queued") }),
    ];
    expect(zg.currentStep(steps).uuid).toBe("b");
  });
  test("the box's full picklist: Abort fails, Cancel cancels, Waiting* is in progress", () => {
    const at = (v) => zg.statusInfo(step({ status: pl(v) }));
    expect(at("Abort")).toMatchObject({ isTerminal: true, isFailed: true, badge: "fail" });
    expect(at("Cancel")).toMatchObject({ isTerminal: true, isFailed: false, badge: "cancelled" });
    for (const v of ["Waiting", "Waiting Check", "Waiting Timer"]) {
      expect(at(v)).toMatchObject({ isTerminal: false, isRunning: true });
    }
    expect(at("Waiting Check").color).toBe("#7628e9");   // fallback table colour
  });
  test("Running beats Waiting for the heartbeat", () => {
    const steps = [
      step({ uuid: "w", stepNumber: 1, status: pl("Waiting Check") }),
      step({ uuid: "r", stepNumber: 2, status: RUN }),
    ];
    expect(zg.currentStep(steps).uuid).toBe("r");
    expect(zg.currentStep([steps[0]]).uuid).toBe("w");
  });
});
