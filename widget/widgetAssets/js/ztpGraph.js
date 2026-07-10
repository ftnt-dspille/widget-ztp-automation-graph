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
 * Field names + picklist values confirmed live against an 8.0 box — see the
 * memory note `ztp-device-automation-steps-schema`. Do NOT trust the stale
 * `ztpf_devices.ztpfArtifact.steps[].ztpf_status` summary; read canonical
 * `queueStatus` from the fetched step records.
 */
"use strict";
var ztpGraph;
(function (ztpGraph) {
    /* ---------- model types ---------- */
    /* ---------- constants (official queueStatus picklist, live-confirmed) ---------- */
    ztpGraph.QUEUE_STATUS = {
        Added: { color: "#411cdd", order: 0 },
        Queued: { color: "#b517ef", order: 1 },
        Running: { color: "#e6e817", order: 2 },
        Complete: { color: "#48f209", order: 3 },
        Failed: { color: "#ea0707", order: 4 },
    };
    var DEFAULT_COLOR = "#9aa0a6"; // unknown status — neutral grey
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
    /** Coerce a step's stepNumber to a number (0 if missing/invalid). */
    function stepNum(step) {
        var n = step.stepNumber;
        return typeof n === "number" && isFinite(n) ? n : 0;
    }
    ztpGraph.stepNum = stepNum;
    /** Resolve status value + color + order + flags. Color prefers the picklist's
     *  own color, falling back to QUEUE_STATUS, then grey. */
    function statusInfo(step) {
        var q = step.queueStatus;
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
        return {
            value: value,
            color: color,
            order: order,
            isTerminal: value === "Complete" || value === "Failed",
            isRunning: value === "Running",
            isQueued: value === "Added" || value === "Queued",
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
    function stepIcon(step) {
        var parsed = parseTriggerKey(step);
        if (parsed.type === "Playbook")
            return "playbook";
        if (parsed.category === "FortiManager")
            return "fmg";
        if (parsed.category === "FortiSOAR")
            return "fortisoar";
        if (parsed.category === "ZTPF")
            return "ztpf";
        return "generic";
    }
    ztpGraph.stepIcon = stepIcon;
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
    /** Filter step records to the latest run-group.
     *  - If `artifact.ztfGroup` is set, keep steps whose ztpfRunGroups.name matches.
     *  - Else fall back to the newest run-group by name epoch (ztpf-<epoch>).
     *  Always sorts the result ascending by stepNumber. */
    function filterLatestRunGroup(steps, artifact) {
        if (!steps || !steps.length)
            return [];
        var target = latestRunGroupName(artifact);
        if (!target) {
            var newest = "";
            for (var i = 0; i < steps.length; i++) {
                var nm = runGroupName(steps[i]);
                if (nm && nm > newest)
                    newest = nm; // ztpf-<epoch> — lexical = chronological
            }
            target = newest;
        }
        var filtered = target
            ? steps.filter(function (s) { return runGroupName(s) === target; })
            : steps.slice();
        return sortByStepNumber(filtered);
    }
    ztpGraph.filterLatestRunGroup = filterLatestRunGroup;
    /** Derive the graph mode from the (run-group-filtered) steps + device flag.
     *  running > queued > completed > empty. */
    function deriveGraphMode(steps, ztpfRunning) {
        if (!steps || !steps.length)
            return "empty";
        var hasRunning = false, allQueued = true;
        for (var i = 0; i < steps.length; i++) {
            var si = statusInfo(steps[i]);
            if (si.isRunning)
                hasRunning = true;
            if (!si.isQueued)
                allQueued = false;
        }
        if (hasRunning || ztpfRunning)
            return "running";
        if (allQueued)
            return "queued";
        return "completed";
    }
    ztpGraph.deriveGraphMode = deriveGraphMode;
    /** The "current" step = the Running one; else the first non-terminal by order;
     *  else null. */
    function currentStep(steps) {
        if (!steps || !steps.length)
            return null;
        var ordered = sortByStepNumber(steps);
        for (var i = 0; i < ordered.length; i++) {
            if (statusInfo(ordered[i]).isRunning)
                return ordered[i];
        }
        for (var j = 0; j < ordered.length; j++) {
            if (!statusInfo(ordered[j]).isTerminal)
                return ordered[j];
        }
        return null;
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
        var grabbable = mode === "queued";
        var curId = opts.currentId || null;
        if (curId === null && steps.length) {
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
            var classes = [si.value ? "status-" + si.value.toLowerCase() : "status-unknown",
                "icon-" + stepIcon(s), mode];
            if (isCur)
                classes.push("current");
            nodes.push({
                data: {
                    id: id,
                    stepNumber: stepNum(s),
                    label: label,
                    status: si.value || "unknown",
                    color: si.color,
                    icon: stepIcon(s),
                    isCurrent: isCur,
                    isTerminal: si.isTerminal,
                    recordId: id,
                    tooltip: nodeTooltip(s),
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
