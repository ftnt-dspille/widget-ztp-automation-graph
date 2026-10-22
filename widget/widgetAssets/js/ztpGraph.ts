/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
/* ztpGraph.ts ��� typed pure logic for the ZTP Automation Step Graph widget.
 *
 * Source of truth for the graph's data model + mapping rules (plan §3/§4).
 * Compiled with `tsc -p tsconfig.json` (module: none) to ztpGraph.js, which is
 * loaded via <script> in view.html (exposes a global `ztpGraph` namespace) and
 * is also require()-able by the jest unit tests. Pure + side-effect-free so the
 * tests run headless with no DOM/cytoscape.
 *
 * Field names + picklist values confirmed live against an 8.0 box -- see the
 * memory note `ztp-device-automation-steps-schema`. Do NOT trust the stale
 * `ztpf_devices.ztpfArtifact.steps[].ztpf_status` summary; read the step's
 * own `status` from the fetched step records (see statusPicklist).
 */
"use strict";

namespace ztpGraph {

  /* ---------- model types ---------- */

  /** FortiSOAR picklist object as returned on a record field. */
  export interface Picklist {
    "@id"?: string;
    itemValue: string;
    color?: string | null;
    orderIndex?: number;
    icon?: string | null;
  }

  /** A canonical ztpf_device_automation_steps record (subset the widget uses). */
  export interface AutomationStep {
    "@id"?: string;
    uuid?: string;
    id?: number;
    stepNumber: number | null | undefined;
    name?: string | null;
    /** Flat "<category> <type>" e.g. "FortiManager DeviceDB". Icon driver. */
    triggerKey?: string | null;
    /** Picklist object {itemValue,color,orderIndex}. THE step status: what
     *  the step record shows, and what the graph draws. */
    status?: Picklist | string | null | undefined;
    /** Queue position, same picklist. NOT the step status: ZTPf leaves it at
     *  Running after the step finishes. Read only when `status` is absent. */
    queueStatus?: Picklist | string | null | undefined;
    stepDone?: boolean | null;
    stepStartTimestamp?: number | null;
    stepStopTimestamp?: number | null;
    /** Expanded on the step fetch: carries @id, name and ztpfRunning, but its
     *  `status` arrives as a bare picklist IRI, not an object. */
    ztpfRunGroups?: RunGroup | string | null;
    outputSourceData?: {
      output?: { error?: boolean | null; msg?: string | null } | null;
    } | null;
  }

  /** A ztpf_run_groups record (subset). `ztpfRunning` says whether the run is
   *  active; `status` (ztpfRunGroupsStatus: New, Running, Reviewing, Complete,
   *  Fail) is what the graph's badge shows. */
  export interface RunGroup {
    "@id"?: string;
    uuid?: string;
    id?: number;
    name?: string | null;
    ztpfRunning?: boolean | null;
    status?: Picklist | string | null;
  }

  /** The ztpf_devices.ztpfArtifact summary. Names the device's LAST run group. */
  export interface ZtpfArtifact {
    steps?: Array<{
      id?: number; fqid?: string; name?: string;
      stepNumber?: number | null;
      action_category?: string; action_type?: string; ztpf_status?: string;
      ztpf_start_time?: number | null; ztpf_stop_time?: number | null;
    }> | null;
    /** Note the typo: `ztfGroup`, not `ztpfGroup`. */
    ztfGroup?: string | null;
    ztfGroup_id?: number | null;
    /** IRI of the run-group record, e.g. /api/3/ztpf_run_groups/<uuid>. */
    ztfGroup_fqid?: string | null;
    total_steps?: number | null;
  }

  export type GraphMode =
    | "empty"
    | "pending"     // steps staged on the device, not yet in any run group
    | "new"         // run group created, not started (ztpfRunGroupsStatus New)
    | "reviewing"   // run group status Reviewing
    | "stopped"     // group says Running but its ztpfRunning flag is off
    | "queued"      // nothing has started yet
    | "blocked"     // parked on Input Needed -- waiting on a human
    | "running"
    | "failed"      // finished, but at least one step ended in Fail
    | "completed";

  /** Icon families. One glyph per family of ztpfActionType, NOT per category:
   *  keying on category drew the same document icon for all seven FortiManager
   *  action types actually in use (Remote CLI, Proxy API, DeviceDB, JSON RPC,
   *  Install Device Config, Upgrade Device Firmware, Upgrade Preflight). */
  export type StepIcon =
    | "cli"        // Remote CLI, Remote TCL
    | "api"        // Proxy API, JSON RPC
    | "configdb"   // DeviceDB/PolicyDB, install/refresh/authorize, provisioning templates
    | "firmware"   // Upgrade Device Firmware, Upgrade Preflight
    | "analysis"   // Diff Step Output, Validate Step Output, Report
    | "control"    // Wait for Condition, Playbook
    | "generic";

  /** Attention badge overlaid on the step icon, for the states a run can sit in
   *  that a colour alone does not communicate. "" = no badge. */
  export type StepBadge = "" | "attention" | "fail" | "cancelled";

  export interface StatusInfo {
    value: string;
    color: string;
    order: number;
    /** Reached an end state -- nothing more will happen to this step. */
    isTerminal: boolean;
    isRunning: boolean;
    /** Not started yet: everything from New through Queued. */
    isQueued: boolean;
    /** Waiting on a human (Input Needed) -- the run cannot proceed unattended. */
    isBlocked: boolean;
    /** Ended badly (Fail, Abort) as opposed to Complete/Cancel. */
    isFailed: boolean;
    badge: StepBadge;
  }

  export interface NodeData {
    id: string;
    stepNumber: number;
    label: string;
    status: string;
    color: string;
    icon: StepIcon;
    badge: StepBadge;
    isCurrent: boolean;
    isTerminal: boolean;
    isBlocked: boolean;
    recordId: string;
    tooltip: string;
    /** How long a completed step took, e.g. "2m 37s"; "" otherwise. */
    duration: string;
    name: string;
    runGroup: string;
    error: string;
  }

  export interface NodeDef { data: NodeData; classes: string; grabbable: boolean; }
  export interface EdgeDef { data: { id: string; source: string; target: string }; }

  export interface GraphElements { nodes: NodeDef[]; edges: EdgeDef[]; }

  export interface ToElementsOptions {
    mode: GraphMode;
    currentId?: string | null;
    stepModule?: string;
    /** Flag no step as current (no pulse). Set when the run group is not running:
     *  a step left at Running in a stopped group is not live. */
    noCurrent?: boolean;
  }

  /** What the graph draws for a device. */
  export interface DeviceView {
    /** pending = staged steps with no run group; group = the artifact's run group. */
    kind: "pending" | "group" | "empty";
    steps: AutomationStep[];
    groupName: string;
  }

  /** The badge for the drawn view. */
  export interface ViewStatus {
    mode: GraphMode;
    label: string;
    /** The status picklist's own colour for the badge; "" = use the mode's CSS. */
    color: string;
    /** The run is live: poll fast, pulse the current step. */
    running: boolean;
  }

  /* ---------- constants (step status picklist, live-confirmed) ---------- */

  /** The step status picklist (shared by `status` and `queueStatus`), in
   *  picklist order, with the colours the ZTPF box ships. Used only as a
   *  FALLBACK -- a step's own picklist object carries its colour and
   *  orderIndex, and that always wins. "Cancelled" is kept as an alias for
   *  boxes that spell it that way; the ZTPF box says "Cancel".
   *
   *  The previous table modelled five states, two of which do not exist:
   *  "Added" is in no picklist, and the failure value is "Fail", not "Failed".
   *  Four real states were missing entirely (New, Preparing, Input Needed,
   *  Ready), as was Cancelled -- together 80 of the 300 step records on the lab
   *  box. The spelling miss was not cosmetic: isTerminal tested for "Failed",
   *  so a failed step never counted as finished, currentStep() pinned the pulse
   *  to it forever and the run never left "running". */
  export const QUEUE_STATUS: { [value: string]: { color: string; order: number } } = {
    "New": { color: "#b6a6b4", order: 0 },
    "Preparing": { color: "#e91784", order: 1 },
    "Input Needed": { color: "#b1ae06", order: 2 },
    "Ready": { color: "#0e12f6", order: 3 },
    "Queued": { color: "#b517ef", order: 4 },
    "Running": { color: "#07b7f6", order: 5 },
    "Waiting": { color: "#e71ce6", order: 6 },
    "Waiting Check": { color: "#7628e9", order: 7 },
    "Waiting Timer": { color: "#8f0cee", order: 8 },
    "Cancel": { color: "#9d9b97", order: 9 },
    "Cancelled": { color: "#9d9b97", order: 9 },
    "Complete": { color: "#34ca46", order: 10 },
    "Fail": { color: "#ff0000", order: 11 },
    "Abort": { color: "#f86b6b", order: 12 },
  };

  /** States a step can be in before it has started. */
  var PENDING_STATES: { [v: string]: true } = {
    "New": true, "Preparing": true, "Input Needed": true, "Ready": true, "Queued": true,
  };
  /** States a step can be in once nothing more will happen to it. */
  var TERMINAL_STATES: { [v: string]: true } = {
    "Complete": true, "Fail": true, "Abort": true, "Cancel": true, "Cancelled": true,
  };
  /** Started and not finished: the step the run is on. Waiting* is a step
   *  that ran and is now polling for its result (a firmware upgrade, say). */
  var ACTIVE_STATES: { [v: string]: true } = {
    "Running": true, "Waiting": true, "Waiting Check": true, "Waiting Timer": true,
  };
  var FAILED_STATES: { [v: string]: true } = { "Fail": true, "Abort": true };
  var CANCELLED_STATES: { [v: string]: true } = { "Cancel": true, "Cancelled": true };

  var DEFAULT_COLOR = "#9aa0a6";     // unknown status -- neutral grey
  var DEFAULT_ORDER = 99;

  /* ---------- helpers ---------- */

  /** Unwrap a picklist object (or pass through a bare string) to its itemValue. */
  export function pickItemValue(p: Picklist | string | null | undefined): string {
    if (!p) return "";
    if (typeof p === "string") return p;
    return p.itemValue || "";
  }

  /** The run-group name on a step (ztpfRunGroups may be expanded object or IRI). */
  export function runGroupName(step: AutomationStep): string {
    var rg = step.ztpfRunGroups;
    if (!rg) return "";
    if (typeof rg === "string") return rg;
    return rg.name || "";
  }

  /** The step's run group as an object, or null (absent, or a bare IRI). */
  export function runGroupOf(step: AutomationStep): RunGroup | null {
    var rg = step.ztpfRunGroups;
    return (rg && typeof rg === "object") ? rg : null;
  }

  /** Does this step belong to the run group the artifact names? Matches the
   *  IRI/uuid when both sides carry one, else the name. */
  function inGroup(step: AutomationStep, name: string, iri: string): boolean {
    var rg = step.ztpfRunGroups;
    if (!rg) return false;
    if (typeof rg === "string") return rg === iri || rg === name;
    if (iri && (rg["@id"] === iri || (rg.uuid && iri.split("/").pop() === rg.uuid))) return true;
    return !!name && rg.name === name;
  }

  /** Steps staged on the device for a run that has not been created yet: no run
   *  group, and not done. A done step with no group is leftover history (seen
   *  live: 40 such records on one device) and is not pending. */
  export function pendingSteps(steps: AutomationStep[]): AutomationStep[] {
    return sortByStepNumber((steps || []).filter(function (s) {
      return !s.ztpfRunGroups && s.stepDone !== true;
    }));
  }

  /** Decide what the graph draws for a device:
   *   1. any pending steps (no run group, stepDone false) -> draw those;
   *   2. else the run group named by ztpfArtifact -> draw its steps;
   *   3. no artifact group (or none of its steps came back) -> the newest
   *      group present in the steps, so a device whose artifact is empty still
   *      shows its last run. */
  export function selectView(
    steps: AutomationStep[],
    artifact: ZtpfArtifact | null | undefined
  ): DeviceView {
    var pending = pendingSteps(steps);
    if (pending.length) return { kind: "pending", steps: pending, groupName: "" };
    var grouped = filterLatestRunGroup(steps, artifact);
    if (!grouped.length) return { kind: "empty", steps: [], groupName: latestRunGroupName(artifact) };
    return { kind: "group", steps: grouped, groupName: runGroupName(grouped[0]) || latestRunGroupName(artifact) };
  }

  /** Where to read the run-group record: the artifact's fqid, else the IRI or
   *  uuid on the drawn steps' expanded run group. "" when nothing names one. */
  export function runGroupIri(artifact: ZtpfArtifact | null | undefined, steps: AutomationStep[]): string {
    var GROUP_IRI = /^\/api\/3\/ztpf_run_groups\/[^/?#]+$/;
    var fq = artifact && artifact.ztfGroup_fqid;
    if (fq && GROUP_IRI.test(fq)) return fq;
    for (var i = 0; i < (steps || []).length; i++) {
      var rg = runGroupOf(steps[i]);
      if (!rg) continue;
      if (rg["@id"] && GROUP_IRI.test(rg["@id"])) return rg["@id"];
      if (rg.uuid) return "/api/3/ztpf_run_groups/" + rg.uuid;
    }
    return "";
  }

  /** Mode (badge CSS class) for a run-group status value. The picklist differs
   *  per box -- .206 ships New/Running/Reviewing/Complete/Fail, .81 ships
   *  Fail Detected and Abort Detected instead of Fail -- so this classifies by
   *  shape rather than listing values, and the badge TEXT is always the value
   *  itself. */
  export function groupStatusMode(value: string): GraphMode {
    var v = (value || "").toLowerCase();
    if (v === "new") return "new";
    if (v === "reviewing") return "reviewing";
    if (v === "complete" || v === "completed") return "completed";
    if (v.indexOf("fail") >= 0) return "failed";
    return "stopped";   // Abort Detected, Cancelled, anything unrecognised
  }

  /** The badge for a run group. Running needs BOTH signals: ztpfRunning on, and
   *  a status that is not already an end state. The group's status names
   *  everything else, verbatim.
   *   - status Running but ztpfRunning false -> NOT running.
   *   - ztpfRunning true but status Complete/Fail/Reviewing/... -> NOT running.
   *     ZTPf leaves the flag latched: live on the ZTPF box, 69 run groups read
   *     ztpfRunning true with status Complete or Fail, weeks after they ended,
   *     and trusting the flag kept the badge on RUNNING and pulsed a step of a
   *     dead run. The status is written when the run ends; the flag is not.
   *  When the status is unreadable (the record fetch failed, so only the step's
   *  embedded copy is left, whose status is a bare IRI) the flag counts only
   *  while some step is still unfinished. */
  export function groupStatus(
    group: RunGroup | null | undefined,
    steps: AutomationStep[],
    deviceRunning?: boolean | null
  ): ViewStatus {
    var flag = (group && typeof group.ztpfRunning === "boolean")
      ? group.ztpfRunning : !!deviceRunning;
    var st = group ? group.status : null;
    var value = (st && typeof st === "object") ? (st.itemValue || "") : "";
    var color = (st && typeof st === "object" && st.color) ? st.color : "";
    if (value && value !== "Running") {
      return { mode: groupStatusMode(value), label: value, color: color, running: false };
    }
    if (flag && (value === "Running" || !allStepsFinished(steps))) {
      return { mode: "running", label: "Running", color: value === "Running" ? color : "", running: true };
    }
    var derived = deriveGraphMode(steps, false);
    if (derived === "completed") return { mode: "completed", label: "Complete", color: "", running: false };
    if (derived === "failed") return { mode: "failed", label: "Fail", color: "", running: false };
    return { mode: "stopped", label: "Not running", color: "", running: false };
  }

  /** Dark or white badge text, whichever reads on `bg` (#rgb / #rrggbb). */
  export function badgeTextColor(bg: string): string {
    var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(bg || "");
    if (!m) return "";
    var h = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
    var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 150 ? "#1f2933" : "#ffffff";
  }

  /** Seconds a COMPLETED step took, or null (not complete, or bad timestamps). */
  export function stepDurationSeconds(step: AutomationStep): number | null {
    if (statusInfo(step).value !== "Complete") return null;
    var a = step.stepStartTimestamp, b = step.stepStopTimestamp;
    if (typeof a !== "number" || typeof b !== "number" || !isFinite(a) || !isFinite(b)) return null;
    // Seen live: a stop stamped before its start. Show nothing rather than a
    // negative time.
    if (b < a) return null;
    return Math.round(b - a);
  }

  /** "42s", "2m 37s", "1h 4m" (the run-group record's own totalRunningTime style). */
  export function formatDuration(sec: number | null | undefined): string {
    if (typeof sec !== "number" || !isFinite(sec) || sec < 0) return "";
    sec = Math.round(sec);
    if (sec < 60) return sec + "s";
    var m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) return s ? m + "m " + s + "s" : m + "m";
    var h = Math.floor(m / 60), mm = m % 60;
    return mm ? h + "h " + mm + "m" : h + "h";
  }

  /** Coerce a step's stepNumber to a number (0 if missing/invalid). */
  export function stepNum(step: AutomationStep): number {
    var n = step.stepNumber;
    return typeof n === "number" && isFinite(n) ? n : 0;
  }

  /** The step's status picklist: `status`, else `queueStatus` when `status`
   *  is absent. Reading queueStatus first was the "graph does not match the
   *  step" bug: ZTPf moves queueStatus to Running when the step starts and
   *  never moves it again, while `status` goes on to Complete/Fail. Live on
   *  the ZTPF box, 1013 of 1982 step records read status Complete with
   *  queueStatus Running, so a finished run drew every step as Running in
   *  cyan and the heartbeat sat on step 1. */
  export function statusPicklist(step: AutomationStep): Picklist | string | null | undefined {
    return pickItemValue(step.status) ? step.status : step.queueStatus;
  }

  /** Resolve status value + color + order + flags. Color prefers the picklist's
   *  own color, falling back to QUEUE_STATUS, then grey. */
  export function statusInfo(step: AutomationStep): StatusInfo {
    var q = statusPicklist(step);
    var value = pickItemValue(q);
    var color = (q && typeof q === "object" && q.color) ? q.color : "";
    var order = (q && typeof q === "object" && typeof q.orderIndex === "number") ? q.orderIndex : undefined;
    if (!color || !order && order !== 0) {
      var known = QUEUE_STATUS[value];
      if (known) { if (!color) color = known.color; if (order === undefined) order = known.order; }
    }
    if (!color) color = DEFAULT_COLOR;
    if (order === undefined) order = DEFAULT_ORDER;
    var blocked = value === "Input Needed";
    var failed = FAILED_STATES[value] === true;
    return {
      value: value,
      color: color,
      order: order,
      isTerminal: TERMINAL_STATES[value] === true,
      isRunning: ACTIVE_STATES[value] === true,
      isQueued: PENDING_STATES[value] === true,
      isBlocked: blocked,
      isFailed: failed,
      badge: blocked ? "attention" : failed ? "fail" : CANCELLED_STATES[value] ? "cancelled" : "",
    };
  }

  /** Parse triggerKey into {category,type}. e.g. "FortiManager DeviceDB". */
  export function parseTriggerKey(step: AutomationStep): { category: string; type: string } {
    var tk = (step.triggerKey || "").trim();
    var sp = tk.indexOf(" ");
    if (sp < 0) return { category: tk, type: "" };
    return { category: tk.slice(0, sp), type: tk.slice(sp + 1) };
  }

  /** Map a step to its graph icon. Playbook type wins; else category drives. */
  /** ztpfActionType -> icon family. Grouped rather than one glyph per type:
   *  20 glyphs would not stay distinguishable at 26px, and the types within a
   *  family do the same KIND of work, which is what the icon is for. Types with
   *  no entry fall through to the category default below. */
  var ICON_FAMILY: { [actionType: string]: StepIcon } = {
    "Remote CLI": "cli",
    "Remote TCL": "cli",
    "Proxy API": "api",
    "JSON RPC": "api",
    "DeviceDB": "configdb",
    "PolicyDB": "configdb",
    "Install Device Config": "configdb",
    "Install Policy Package": "configdb",
    "Reinstall Policy Package": "configdb",
    "Refresh Device": "configdb",
    "Authorize Device": "configdb",
    "Provisioning CLI Teamplate": "configdb",   // sic -- the shipped picklist spelling
    "Provisioning Jinja Teamplate": "configdb", // sic
    "Upgrade Device Firmware": "firmware",
    "Upgrade Preflight": "firmware",
    "Diff Step Output": "analysis",
    "Validate Step Output": "analysis",
    "Report": "analysis",
    "Wait for Condition": "control",
    "Playbook": "control",
  };

  export function stepIcon(step: AutomationStep): StepIcon {
    var parsed = parseTriggerKey(step);
    var byType = ICON_FAMILY[parsed.type];
    if (byType) return byType;
    // Unknown/absent action type: fall back to something category-shaped rather
    // than a bare dot, so a newly-added type still reads as roughly the right kind.
    if (parsed.category === "FortiManager") return "configdb";
    if (parsed.category === "ZTPF") return "analysis";
    if (parsed.category === "FortiSOAR") return "control";
    return "generic";
  }

  /** Which badge, if any, this step's status should overlay on its icon. */
  export function stepBadge(step: AutomationStep): StepBadge {
    return statusInfo(step).badge;
  }

  /** Sort a copy ascending by stepNumber (stable; missing stepNumber sorts last). */
  export function sortByStepNumber(steps: AutomationStep[]): AutomationStep[] {
    var key = function (s: AutomationStep): number {
      return (s.stepNumber == null) ? Infinity : s.stepNumber;
    };
    return steps.slice().sort(function (a, b) {
      var d = key(a) - key(b);
      return d !== 0 ? d : 0;
    });
  }

  /** Extract the run-group name of the latest run from the device artifact. */
  export function latestRunGroupName(artifact: ZtpfArtifact | null | undefined): string {
    return (artifact && artifact.ztfGroup) ? artifact.ztfGroup : "";
  }

  /** Filter step records to the device's last run group.
   *  - Target = the group ztpfArtifact names (by IRI or name). The device is
   *    re-read every poll, so the artifact is current; it is authoritative.
   *  - No artifact group, or none of its steps came back: the newest group by
   *    name present in `steps` (names are ztpf-<epoch>[-<id>], so lexical =
   *    chronological).
   *  Group-less steps are never included. Sorted ascending by stepNumber. */
  export function filterLatestRunGroup(
    steps: AutomationStep[],
    artifact: ZtpfArtifact | null | undefined
  ): AutomationStep[] {
    if (!steps || !steps.length) return [];
    var name = latestRunGroupName(artifact);
    var iri = (artifact && artifact.ztfGroup_fqid) || "";
    if (name || iri) {
      var named = steps.filter(function (s) { return inGroup(s, name, iri); });
      if (named.length) return sortByStepNumber(named);
    }
    var newest = "";
    for (var i = 0; i < steps.length; i++) {
      var nm = runGroupName(steps[i]);
      if (nm && nm > newest) newest = nm;
    }
    if (!newest) return [];
    return sortByStepNumber(steps.filter(function (s) { return runGroupName(s) === newest; }));
  }

  /** Derive the graph mode from the (run-group-filtered) steps + device flag.
   *  running > queued > completed > empty. */
  export function deriveGraphMode(
    steps: AutomationStep[],
    ztpfRunning: boolean | null | undefined
  ): GraphMode {
    if (!steps || !steps.length) return "empty";
    var hasRunning = false, hasBlocked = false, hasFailed = false;
    var allPending = true, allTerminal = true;
    for (var i = 0; i < steps.length; i++) {
      var si = statusInfo(steps[i]);
      if (si.isRunning) hasRunning = true;
      if (si.isBlocked) hasBlocked = true;
      if (si.isFailed) hasFailed = true;
      if (!si.isQueued) allPending = false;
      if (!si.isTerminal) allTerminal = false;
    }
    // A run whose every step reached an end state is FINISHED, whatever the
    // device flag says. ztpfRunning is a device-level latch that outlives the
    // run: it stayed true on a box where all 22 steps read Complete, and ORing
    // it in unconditionally made the badge contradict the graph under it. The
    // flag still speaks for a dispatched run whose steps have not started yet
    // (allPending, below) -- that is the case it exists for.
    if (hasRunning || (ztpfRunning && !allTerminal)) return "running";
    // Parked on Input Needed. Previously this fell through to "queued", because
    // Input Needed counts as not-yet-started -- so a run waiting on a human was
    // indistinguishable from one merely sitting in the queue.
    if (hasBlocked) return "blocked";
    if (allPending) return "queued";
    // "failed"/"completed" require EVERY step to have reached an end state.
    // A run with a failed step but others still pending is not finished: ZTPf2's
    // on-failure behaviour is to carry on (guide 7b, "NO decision -- always
    // continues"), so calling it failed here would stop the widget polling a run
    // that is still advancing.
    if (allTerminal) return hasFailed ? "failed" : "completed";
    return "running";
  }

  /** Every step has reached an end state (or says stepDone). Empty -> false. */
  export function allStepsFinished(steps: AutomationStep[]): boolean {
    if (!steps || !steps.length) return false;
    for (var i = 0; i < steps.length; i++) {
      if (steps[i].stepDone !== true && !statusInfo(steps[i]).isTerminal) return false;
    }
    return true;
  }

  /** The "current" step: the one whose status is Running, else one in a
   *  Waiting state (it ran and is polling for its result), else null. Only an
   *  active step pulses: the old fallback to "the first non-terminal step" put
   *  the heartbeat on a Queued/Ready node whenever no step read Running. A step
   *  not marked stepDone beats one that is; then the lowest step number. */
  export function currentStep(steps: AutomationStep[]): AutomationStep | null {
    if (!steps || !steps.length) return null;
    var ordered = sortByStepNumber(steps);
    var best: AutomationStep | null = null, bestRank = 99;
    for (var i = 0; i < ordered.length; i++) {
      var si = statusInfo(ordered[i]);
      if (!si.isRunning) continue;
      var rank = (si.value === "Running" ? 0 : 1) + (ordered[i].stepDone === true ? 2 : 0);
      if (rank < bestRank) { best = ordered[i]; bestRank = rank; }
    }
    return best;
  }


  /** Best-effort error message for a failed step (for tooltip). */
  export function errorMessage(step: AutomationStep): string {
    var out = step.outputSourceData && step.outputSourceData.output;
    if (out && out.error && out.msg) return out.msg;
    return "";
  }

  /** Build a short tooltip string for a node. */
  export function nodeTooltip(step: AutomationStep): string {
    var si = statusInfo(step);
    var parts: string[] = [];
    parts.push("Step " + stepNum(step) + ": " + (step.name || ""));
    parts.push("Status: " + (si.value || "unknown"));
    var took = formatDuration(stepDurationSeconds(step));
    if (took) parts.push("Took: " + took);
    var rg = runGroupName(step);
    if (rg) parts.push("Run group: " + rg);
    var err = errorMessage(step);
    if (err) parts.push("Error: " + err);
    return parts.join("\n");
  }

  /** The step's record id for deep-linking (uuid preferred, else @id tail). */
  export function stepRecordId(step: AutomationStep): string {
    if (step.uuid) return step.uuid;
    if (step["@id"]) {
      var parts = step["@id"].split("/");
      return parts[parts.length - 1];
    }
    return step.id != null ? String(step.id) : "";
  }

  /** Deep-link URL to a step's record in FortiSOAR. */
  export function deepLinkUrl(step: AutomationStep, stepModule?: string): string {
    var mod = stepModule || "ztpf_device_automation_steps";
    return "/modules/view-panel/" + mod + "/" + stepRecordId(step);
  }

  /** Build cytoscape element defs (nodes + edges) from run-group steps.
   *  Nodes carry status color/icon; the current step is flagged for glow/blink;
   *  queued mode makes nodes grabbable (reorderable). Edges chain step[n]->[n+1]. */
  export function toElements(steps: AutomationStep[], opts: ToElementsOptions): GraphElements {
    var mode = opts.mode;
    var grabbable = mode === "queued" || mode === "pending";
    var curId = opts.currentId || null;
    if (curId === null && steps.length && !opts.noCurrent) {
      var cur = currentStep(steps);
      curId = cur ? stepRecordId(cur) : null;
    }
    var nodes: NodeDef[] = [];
    var edges: EdgeDef[] = [];
    for (var i = 0; i < steps.length; i++) {
      var s = steps[i];
      var si = statusInfo(s);
      var id = stepRecordId(s) || ("step-" + stepNum(s));
      var isCur = curId !== null && id === curId;
      var labelNum = (s.stepNumber == null) ? "?" : String(s.stepNumber);
      // Show the step NAME on the node, prefixed by the step number. Fall back to
      // "Step N" when a step has no name. Long names wrap (text-wrap in the node
      // style) so they don't overflow the canvas.
      var stepName = (s.name == null ? "" : String(s.name)).trim();
      var label = stepName ? (labelNum + ". " + stepName) : ("Step " + labelNum);
      // A completed step shows how long it took, on its own line.
      var took = formatDuration(stepDurationSeconds(s));
      if (took) label += "\n" + took;
      // Slugify: "Input Needed" would otherwise emit the class "status-input
      // needed", and a space inside a cytoscape class string silently splits it
      // into two bogus classes.
      var statusSlug = si.value ? si.value.toLowerCase().replace(/[^a-z0-9]+/g, "-") : "unknown";
      var classes = ["status-" + statusSlug, "icon-" + stepIcon(s), mode];
      if (isCur) classes.push("current");
      if (si.isBlocked) classes.push("blocked");
      if (si.badge) classes.push("badged");
      nodes.push({
        data: {
          id: id,
          stepNumber: stepNum(s),
          label: label,
          status: si.value || "unknown",
          color: si.color,
          icon: stepIcon(s),
          badge: si.badge,
          isCurrent: isCur,
          isTerminal: si.isTerminal,
          isBlocked: si.isBlocked,
          recordId: id,
          tooltip: nodeTooltip(s),
          duration: took,
          name: stepName,
          runGroup: runGroupName(s),
          error: errorMessage(s),
        },
        classes: classes.join(" "),
        grabbable: grabbable,
      });
    }
    for (var k = 1; k < steps.length; k++) {
      var prev = stepRecordId(steps[k - 1]) || ("step-" + stepNum(steps[k - 1]));
      var curr = stepRecordId(steps[k]) || ("step-" + stepNum(steps[k]));
      edges.push({ data: { id: "e-" + k + "-" + prev + "-" + curr, source: prev, target: curr } });
    }
    return { nodes: nodes, edges: edges };
  }
}

/* Make the namespace require()-able by the jest unit tests (no-op in a browser
 * <script>, where `module` is undefined and `ztpGraph` is already a global). */
declare var module: { exports: any } | undefined;
if (typeof module !== "undefined" && module && module.exports) {
  module.exports = ztpGraph;
}
