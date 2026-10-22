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
var ztpGraph;
(function (ztpGraph) {
    /* ---------- model types ---------- */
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
    ztpGraph.QUEUE_STATUS = {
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
    var PENDING_STATES = {
        "New": true, "Preparing": true, "Input Needed": true, "Ready": true, "Queued": true,
    };
    /** States a step can be in once nothing more will happen to it. */
    var TERMINAL_STATES = {
        "Complete": true, "Fail": true, "Abort": true, "Cancel": true, "Cancelled": true,
    };
    /** Started and not finished: the step the run is on. Waiting* is a step
     *  that ran and is now polling for its result (a firmware upgrade, say). */
    var ACTIVE_STATES = {
        "Running": true, "Waiting": true, "Waiting Check": true, "Waiting Timer": true,
    };
    var FAILED_STATES = { "Fail": true, "Abort": true };
    var CANCELLED_STATES = { "Cancel": true, "Cancelled": true };
    var DEFAULT_COLOR = "#9aa0a6"; // unknown status -- neutral grey
    var DEFAULT_ORDER = 99;
    /* ---------- helpers ---------- */
    /** Unwrap a picklist object (or pass through a bare string) to its itemValue. */
    function pickItemValue(p) {
        if (!p)
            return "";
        if (typeof p === "string")
            return p;
        return p.itemValue || "";
    }
    ztpGraph.pickItemValue = pickItemValue;
    /** The run-group name on a step (ztpfRunGroups may be expanded object or IRI). */
    function runGroupName(step) {
        var rg = step.ztpfRunGroups;
        if (!rg)
            return "";
        if (typeof rg === "string")
            return rg;
        return rg.name || "";
    }
    ztpGraph.runGroupName = runGroupName;
    /** The step's run group as an object, or null (absent, or a bare IRI). */
    function runGroupOf(step) {
        var rg = step.ztpfRunGroups;
        return (rg && typeof rg === "object") ? rg : null;
    }
    ztpGraph.runGroupOf = runGroupOf;
    /** Does this step belong to the run group the artifact names? Matches the
     *  IRI/uuid when both sides carry one, else the name. */
    function inGroup(step, name, iri) {
        var rg = step.ztpfRunGroups;
        if (!rg)
            return false;
        if (typeof rg === "string")
            return rg === iri || rg === name;
        if (iri && (rg["@id"] === iri || (rg.uuid && iri.split("/").pop() === rg.uuid)))
            return true;
        return !!name && rg.name === name;
    }
    /** Steps staged on the device for a run that has not been created yet: no run
     *  group, and not done. A done step with no group is leftover history (seen
     *  live: 40 such records on one device) and is not pending. */
    function pendingSteps(steps) {
        return sortByStepNumber((steps || []).filter(function (s) {
            return !s.ztpfRunGroups && s.stepDone !== true;
        }));
    }
    ztpGraph.pendingSteps = pendingSteps;
    /** Decide what the graph draws for a device:
     *   1. any pending steps (no run group, stepDone false) -> draw those;
     *   2. else the run group named by ztpfArtifact -> draw its steps;
     *   3. no artifact group (or none of its steps came back) -> the newest
     *      group present in the steps, so a device whose artifact is empty still
     *      shows its last run. */
    function selectView(steps, artifact) {
        var pending = pendingSteps(steps);
        if (pending.length)
            return { kind: "pending", steps: pending, groupName: "" };
        var grouped = filterLatestRunGroup(steps, artifact);
        if (!grouped.length)
            return { kind: "empty", steps: [], groupName: latestRunGroupName(artifact) };
        return { kind: "group", steps: grouped, groupName: runGroupName(grouped[0]) || latestRunGroupName(artifact) };
    }
    ztpGraph.selectView = selectView;
    /** Where to read the run-group record: the artifact's fqid, else the IRI or
     *  uuid on the drawn steps' expanded run group. "" when nothing names one. */
    function runGroupIri(artifact, steps) {
        var GROUP_IRI = /^\/api\/3\/ztpf_run_groups\/[^/?#]+$/;
        var fq = artifact && artifact.ztfGroup_fqid;
        if (fq && GROUP_IRI.test(fq))
            return fq;
        for (var i = 0; i < (steps || []).length; i++) {
            var rg = runGroupOf(steps[i]);
            if (!rg)
                continue;
            if (rg["@id"] && GROUP_IRI.test(rg["@id"]))
                return rg["@id"];
            if (rg.uuid)
                return "/api/3/ztpf_run_groups/" + rg.uuid;
        }
        return "";
    }
    ztpGraph.runGroupIri = runGroupIri;
    /** Mode (badge CSS class) for a run-group status value. The picklist differs
     *  per box -- .206 ships New/Running/Reviewing/Complete/Fail, .81 ships
     *  Fail Detected and Abort Detected instead of Fail -- so this classifies by
     *  shape rather than listing values, and the badge TEXT is always the value
     *  itself. */
    function groupStatusMode(value) {
        var v = (value || "").toLowerCase();
        if (v === "new")
            return "new";
        if (v === "reviewing")
            return "reviewing";
        if (v === "complete" || v === "completed")
            return "completed";
        if (v.indexOf("fail") >= 0)
            return "failed";
        return "stopped"; // Abort Detected, Cancelled, anything unrecognised
    }
    ztpGraph.groupStatusMode = groupStatusMode;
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
    function groupStatus(group, steps, deviceRunning) {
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
        if (derived === "completed")
            return { mode: "completed", label: "Complete", color: "", running: false };
        if (derived === "failed")
            return { mode: "failed", label: "Fail", color: "", running: false };
        return { mode: "stopped", label: "Not running", color: "", running: false };
    }
    ztpGraph.groupStatus = groupStatus;
    /** Dark or white badge text, whichever reads on `bg` (#rgb / #rrggbb). */
    function badgeTextColor(bg) {
        var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(bg || "");
        if (!m)
            return "";
        var h = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
        var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 150 ? "#1f2933" : "#ffffff";
    }
    ztpGraph.badgeTextColor = badgeTextColor;
    /** Seconds a COMPLETED step took, or null (not complete, or bad timestamps). */
    function stepDurationSeconds(step) {
        if (statusInfo(step).value !== "Complete")
            return null;
        var a = step.stepStartTimestamp, b = step.stepStopTimestamp;
        if (typeof a !== "number" || typeof b !== "number" || !isFinite(a) || !isFinite(b))
            return null;
        // Seen live: a stop stamped before its start. Show nothing rather than a
        // negative time.
        if (b < a)
            return null;
        return Math.round(b - a);
    }
    ztpGraph.stepDurationSeconds = stepDurationSeconds;
    /** "42s", "2m 37s", "1h 4m" (the run-group record's own totalRunningTime style). */
    function formatDuration(sec) {
        if (typeof sec !== "number" || !isFinite(sec) || sec < 0)
            return "";
        sec = Math.round(sec);
        if (sec < 60)
            return sec + "s";
        var m = Math.floor(sec / 60), s = sec % 60;
        if (m < 60)
            return s ? m + "m " + s + "s" : m + "m";
        var h = Math.floor(m / 60), mm = m % 60;
        return mm ? h + "h " + mm + "m" : h + "h";
    }
    ztpGraph.formatDuration = formatDuration;
    /** Coerce a step's stepNumber to a number (0 if missing/invalid). */
    function stepNum(step) {
        var n = step.stepNumber;
        return typeof n === "number" && isFinite(n) ? n : 0;
    }
    ztpGraph.stepNum = stepNum;
    /** The step's status picklist: `status`, else `queueStatus` when `status`
     *  is absent. Reading queueStatus first was the "graph does not match the
     *  step" bug: ZTPf moves queueStatus to Running when the step starts and
     *  never moves it again, while `status` goes on to Complete/Fail. Live on
     *  the ZTPF box, 1013 of 1982 step records read status Complete with
     *  queueStatus Running, so a finished run drew every step as Running in
     *  cyan and the heartbeat sat on step 1. */
    function statusPicklist(step) {
        return pickItemValue(step.status) ? step.status : step.queueStatus;
    }
    ztpGraph.statusPicklist = statusPicklist;
    /** Resolve status value + color + order + flags. Color prefers the picklist's
     *  own color, falling back to QUEUE_STATUS, then grey. */
    function statusInfo(step) {
        var q = statusPicklist(step);
        var value = pickItemValue(q);
        var color = (q && typeof q === "object" && q.color) ? q.color : "";
        var order = (q && typeof q === "object" && typeof q.orderIndex === "number") ? q.orderIndex : undefined;
        if (!color || !order && order !== 0) {
            var known = ztpGraph.QUEUE_STATUS[value];
            if (known) {
                if (!color)
                    color = known.color;
                if (order === undefined)
                    order = known.order;
            }
        }
        if (!color)
            color = DEFAULT_COLOR;
        if (order === undefined)
            order = DEFAULT_ORDER;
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
    ztpGraph.statusInfo = statusInfo;
    /** Parse triggerKey into {category,type}. e.g. "FortiManager DeviceDB". */
    function parseTriggerKey(step) {
        var tk = (step.triggerKey || "").trim();
        var sp = tk.indexOf(" ");
        if (sp < 0)
            return { category: tk, type: "" };
        return { category: tk.slice(0, sp), type: tk.slice(sp + 1) };
    }
    ztpGraph.parseTriggerKey = parseTriggerKey;
    /** Map a step to its graph icon. Playbook type wins; else category drives. */
    /** ztpfActionType -> icon family. Grouped rather than one glyph per type:
     *  20 glyphs would not stay distinguishable at 26px, and the types within a
     *  family do the same KIND of work, which is what the icon is for. Types with
     *  no entry fall through to the category default below. */
    var ICON_FAMILY = {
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
        "Provisioning CLI Teamplate": "configdb", // sic -- the shipped picklist spelling
        "Provisioning Jinja Teamplate": "configdb", // sic
        "Upgrade Device Firmware": "firmware",
        "Upgrade Preflight": "firmware",
        "Diff Step Output": "analysis",
        "Validate Step Output": "analysis",
        "Report": "analysis",
        "Wait for Condition": "control",
        "Playbook": "control",
    };
    function stepIcon(step) {
        var parsed = parseTriggerKey(step);
        var byType = ICON_FAMILY[parsed.type];
        if (byType)
            return byType;
        // Unknown/absent action type: fall back to something category-shaped rather
        // than a bare dot, so a newly-added type still reads as roughly the right kind.
        if (parsed.category === "FortiManager")
            return "configdb";
        if (parsed.category === "ZTPF")
            return "analysis";
        if (parsed.category === "FortiSOAR")
            return "control";
        return "generic";
    }
    ztpGraph.stepIcon = stepIcon;
    /** Which badge, if any, this step's status should overlay on its icon. */
    function stepBadge(step) {
        return statusInfo(step).badge;
    }
    ztpGraph.stepBadge = stepBadge;
    /** Sort a copy ascending by stepNumber (stable; missing stepNumber sorts last). */
    function sortByStepNumber(steps) {
        var key = function (s) {
            return (s.stepNumber == null) ? Infinity : s.stepNumber;
        };
        return steps.slice().sort(function (a, b) {
            var d = key(a) - key(b);
            return d !== 0 ? d : 0;
        });
    }
    ztpGraph.sortByStepNumber = sortByStepNumber;
    /** Extract the run-group name of the latest run from the device artifact. */
    function latestRunGroupName(artifact) {
        return (artifact && artifact.ztfGroup) ? artifact.ztfGroup : "";
    }
    ztpGraph.latestRunGroupName = latestRunGroupName;
    /** Filter step records to the device's last run group.
     *  - Target = the group ztpfArtifact names (by IRI or name). The device is
     *    re-read every poll, so the artifact is current; it is authoritative.
     *  - No artifact group, or none of its steps came back: the newest group by
     *    name present in `steps` (names are ztpf-<epoch>[-<id>], so lexical =
     *    chronological).
     *  Group-less steps are never included. Sorted ascending by stepNumber. */
    function filterLatestRunGroup(steps, artifact) {
        if (!steps || !steps.length)
            return [];
        var name = latestRunGroupName(artifact);
        var iri = (artifact && artifact.ztfGroup_fqid) || "";
        if (name || iri) {
            var named = steps.filter(function (s) { return inGroup(s, name, iri); });
            if (named.length)
                return sortByStepNumber(named);
        }
        var newest = "";
        for (var i = 0; i < steps.length; i++) {
            var nm = runGroupName(steps[i]);
            if (nm && nm > newest)
                newest = nm;
        }
        if (!newest)
            return [];
        return sortByStepNumber(steps.filter(function (s) { return runGroupName(s) === newest; }));
    }
    ztpGraph.filterLatestRunGroup = filterLatestRunGroup;
    /** Derive the graph mode from the (run-group-filtered) steps + device flag.
     *  running > queued > completed > empty. */
    function deriveGraphMode(steps, ztpfRunning) {
        if (!steps || !steps.length)
            return "empty";
        var hasRunning = false, hasBlocked = false, hasFailed = false;
        var allPending = true, allTerminal = true;
        for (var i = 0; i < steps.length; i++) {
            var si = statusInfo(steps[i]);
            if (si.isRunning)
                hasRunning = true;
            if (si.isBlocked)
                hasBlocked = true;
            if (si.isFailed)
                hasFailed = true;
            if (!si.isQueued)
                allPending = false;
            if (!si.isTerminal)
                allTerminal = false;
        }
        // A run whose every step reached an end state is FINISHED, whatever the
        // device flag says. ztpfRunning is a device-level latch that outlives the
        // run: it stayed true on a box where all 22 steps read Complete, and ORing
        // it in unconditionally made the badge contradict the graph under it. The
        // flag still speaks for a dispatched run whose steps have not started yet
        // (allPending, below) -- that is the case it exists for.
        if (hasRunning || (ztpfRunning && !allTerminal))
            return "running";
        // Parked on Input Needed. Previously this fell through to "queued", because
        // Input Needed counts as not-yet-started -- so a run waiting on a human was
        // indistinguishable from one merely sitting in the queue.
        if (hasBlocked)
            return "blocked";
        if (allPending)
            return "queued";
        // "failed"/"completed" require EVERY step to have reached an end state.
        // A run with a failed step but others still pending is not finished: ZTPf2's
        // on-failure behaviour is to carry on (guide 7b, "NO decision -- always
        // continues"), so calling it failed here would stop the widget polling a run
        // that is still advancing.
        if (allTerminal)
            return hasFailed ? "failed" : "completed";
        return "running";
    }
    ztpGraph.deriveGraphMode = deriveGraphMode;
    /** Every step has reached an end state (or says stepDone). Empty -> false. */
    function allStepsFinished(steps) {
        if (!steps || !steps.length)
            return false;
        for (var i = 0; i < steps.length; i++) {
            if (steps[i].stepDone !== true && !statusInfo(steps[i]).isTerminal)
                return false;
        }
        return true;
    }
    ztpGraph.allStepsFinished = allStepsFinished;
    /** The "current" step: the one whose status is Running, else one in a
     *  Waiting state (it ran and is polling for its result), else null. Only an
     *  active step pulses: the old fallback to "the first non-terminal step" put
     *  the heartbeat on a Queued/Ready node whenever no step read Running. A step
     *  not marked stepDone beats one that is; then the lowest step number. */
    function currentStep(steps) {
        if (!steps || !steps.length)
            return null;
        var ordered = sortByStepNumber(steps);
        var best = null, bestRank = 99;
        for (var i = 0; i < ordered.length; i++) {
            var si = statusInfo(ordered[i]);
            if (!si.isRunning)
                continue;
            var rank = (si.value === "Running" ? 0 : 1) + (ordered[i].stepDone === true ? 2 : 0);
            if (rank < bestRank) {
                best = ordered[i];
                bestRank = rank;
            }
        }
        return best;
    }
    ztpGraph.currentStep = currentStep;
    /** Best-effort error message for a failed step (for tooltip). */
    function errorMessage(step) {
        var out = step.outputSourceData && step.outputSourceData.output;
        if (out && out.error && out.msg)
            return out.msg;
        return "";
    }
    ztpGraph.errorMessage = errorMessage;
    /** Build a short tooltip string for a node. */
    function nodeTooltip(step) {
        var si = statusInfo(step);
        var parts = [];
        parts.push("Step " + stepNum(step) + ": " + (step.name || ""));
        parts.push("Status: " + (si.value || "unknown"));
        var took = formatDuration(stepDurationSeconds(step));
        if (took)
            parts.push("Took: " + took);
        var rg = runGroupName(step);
        if (rg)
            parts.push("Run group: " + rg);
        var err = errorMessage(step);
        if (err)
            parts.push("Error: " + err);
        return parts.join("\n");
    }
    ztpGraph.nodeTooltip = nodeTooltip;
    /** The step's record id for deep-linking (uuid preferred, else @id tail). */
    function stepRecordId(step) {
        if (step.uuid)
            return step.uuid;
        if (step["@id"]) {
            var parts = step["@id"].split("/");
            return parts[parts.length - 1];
        }
        return step.id != null ? String(step.id) : "";
    }
    ztpGraph.stepRecordId = stepRecordId;
    /** Deep-link URL to a step's record in FortiSOAR. */
    function deepLinkUrl(step, stepModule) {
        var mod = stepModule || "ztpf_device_automation_steps";
        return "/modules/view-panel/" + mod + "/" + stepRecordId(step);
    }
    ztpGraph.deepLinkUrl = deepLinkUrl;
    /** Build cytoscape element defs (nodes + edges) from run-group steps.
     *  Nodes carry status color/icon; the current step is flagged for glow/blink;
     *  queued mode makes nodes grabbable (reorderable). Edges chain step[n]->[n+1]. */
    function toElements(steps, opts) {
        var mode = opts.mode;
        var grabbable = mode === "queued" || mode === "pending";
        var curId = opts.currentId || null;
        if (curId === null && steps.length && !opts.noCurrent) {
            var cur = currentStep(steps);
            curId = cur ? stepRecordId(cur) : null;
        }
        var nodes = [];
        var edges = [];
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
            if (took)
                label += "\n" + took;
            // Slugify: "Input Needed" would otherwise emit the class "status-input
            // needed", and a space inside a cytoscape class string silently splits it
            // into two bogus classes.
            var statusSlug = si.value ? si.value.toLowerCase().replace(/[^a-z0-9]+/g, "-") : "unknown";
            var classes = ["status-" + statusSlug, "icon-" + stepIcon(s), mode];
            if (isCur)
                classes.push("current");
            if (si.isBlocked)
                classes.push("blocked");
            if (si.badge)
                classes.push("badged");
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
    ztpGraph.toElements = toElements;
})(ztpGraph || (ztpGraph = {}));
if (typeof module !== "undefined" && module && module.exports) {
    module.exports = ztpGraph;
}
