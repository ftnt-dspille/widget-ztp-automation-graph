declare namespace ztpGraph {
    /** FortiSOAR picklist object as returned on a record field. */
    interface Picklist {
        "@id"?: string;
        itemValue: string;
        color?: string | null;
        orderIndex?: number;
        icon?: string | null;
    }
    /** A canonical ztpf_device_automation_steps record (subset the widget uses). */
    interface AutomationStep {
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
            output?: {
                error?: boolean | null;
                msg?: string | null;
            } | null;
        } | null;
    }
    /** A ztpf_run_groups record (subset). `ztpfRunning` says whether the run is
     *  active; `status` (ztpfRunGroupsStatus: New, Running, Reviewing, Complete,
     *  Fail) is what the graph's badge shows. */
    interface RunGroup {
        "@id"?: string;
        uuid?: string;
        id?: number;
        name?: string | null;
        ztpfRunning?: boolean | null;
        status?: Picklist | string | null;
    }
    /** The ztpf_devices.ztpfArtifact summary. Names the device's LAST run group. */
    interface ZtpfArtifact {
        steps?: Array<{
            id?: number;
            fqid?: string;
            name?: string;
            stepNumber?: number | null;
            action_category?: string;
            action_type?: string;
            ztpf_status?: string;
            ztpf_start_time?: number | null;
            ztpf_stop_time?: number | null;
        }> | null;
        /** Note the typo: `ztfGroup`, not `ztpfGroup`. */
        ztfGroup?: string | null;
        ztfGroup_id?: number | null;
        /** IRI of the run-group record, e.g. /api/3/ztpf_run_groups/<uuid>. */
        ztfGroup_fqid?: string | null;
        total_steps?: number | null;
    }
    type GraphMode = "empty" | "pending" | "new" | "reviewing" | "stopped" | "queued" | "blocked" | "running" | "failed" | "completed";
    /** Icon families. One glyph per family of ztpfActionType, NOT per category:
     *  keying on category drew the same document icon for all seven FortiManager
     *  action types actually in use (Remote CLI, Proxy API, DeviceDB, JSON RPC,
     *  Install Device Config, Upgrade Device Firmware, Upgrade Preflight). */
    type StepIcon = "cli" | "api" | "configdb" | "firmware" | "analysis" | "control" | "generic";
    /** Attention badge overlaid on the step icon, for the states a run can sit in
     *  that a colour alone does not communicate. "" = no badge. */
    type StepBadge = "" | "attention" | "fail" | "cancelled";
    interface StatusInfo {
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
    interface NodeData {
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
    interface NodeDef {
        data: NodeData;
        classes: string;
        grabbable: boolean;
    }
    interface EdgeDef {
        data: {
            id: string;
            source: string;
            target: string;
        };
    }
    interface GraphElements {
        nodes: NodeDef[];
        edges: EdgeDef[];
    }
    interface ToElementsOptions {
        mode: GraphMode;
        currentId?: string | null;
        stepModule?: string;
        /** Flag no step as current (no pulse). Set when the run group is not running:
         *  a step left at Running in a stopped group is not live. */
        noCurrent?: boolean;
    }
    /** What the graph draws for a device. */
    interface DeviceView {
        /** pending = staged steps with no run group; group = the artifact's run group. */
        kind: "pending" | "group" | "empty";
        steps: AutomationStep[];
        groupName: string;
    }
    /** The badge for the drawn view. */
    interface ViewStatus {
        mode: GraphMode;
        label: string;
        /** The status picklist's own colour for the badge; "" = use the mode's CSS. */
        color: string;
        /** The run is live: poll fast, pulse the current step. */
        running: boolean;
    }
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
    const QUEUE_STATUS: {
        [value: string]: {
            color: string;
            order: number;
        };
    };
    /** Unwrap a picklist object (or pass through a bare string) to its itemValue. */
    function pickItemValue(p: Picklist | string | null | undefined): string;
    /** The run-group name on a step (ztpfRunGroups may be expanded object or IRI). */
    function runGroupName(step: AutomationStep): string;
    /** The step's run group as an object, or null (absent, or a bare IRI). */
    function runGroupOf(step: AutomationStep): RunGroup | null;
    /** Steps staged on the device for a run that has not been created yet: no run
     *  group, and not done. A done step with no group is leftover history (seen
     *  live: 40 such records on one device) and is not pending. */
    function pendingSteps(steps: AutomationStep[]): AutomationStep[];
    /** Decide what the graph draws for a device:
     *   1. any pending steps (no run group, stepDone false) -> draw those;
     *   2. else the run group named by ztpfArtifact -> draw its steps;
     *   3. no artifact group (or none of its steps came back) -> the newest
     *      group present in the steps, so a device whose artifact is empty still
     *      shows its last run. */
    function selectView(steps: AutomationStep[], artifact: ZtpfArtifact | null | undefined): DeviceView;
    /** Where to read the run-group record: the artifact's fqid, else the IRI or
     *  uuid on the drawn steps' expanded run group. "" when nothing names one. */
    function runGroupIri(artifact: ZtpfArtifact | null | undefined, steps: AutomationStep[]): string;
    /** Mode (badge CSS class) for a run-group status value. The picklist differs
     *  per box -- .206 ships New/Running/Reviewing/Complete/Fail, .81 ships
     *  Fail Detected and Abort Detected instead of Fail -- so this classifies by
     *  shape rather than listing values, and the badge TEXT is always the value
     *  itself. */
    function groupStatusMode(value: string): GraphMode;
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
    function groupStatus(group: RunGroup | null | undefined, steps: AutomationStep[], deviceRunning?: boolean | null): ViewStatus;
    /** Dark or white badge text, whichever reads on `bg` (#rgb / #rrggbb). */
    function badgeTextColor(bg: string): string;
    /** Seconds a COMPLETED step took, or null (not complete, or bad timestamps). */
    function stepDurationSeconds(step: AutomationStep): number | null;
    /** "42s", "2m 37s", "1h 4m" (the run-group record's own totalRunningTime style). */
    function formatDuration(sec: number | null | undefined): string;
    /** Coerce a step's stepNumber to a number (0 if missing/invalid). */
    function stepNum(step: AutomationStep): number;
    /** The step's status picklist: `status`, else `queueStatus` when `status`
     *  is absent. Reading queueStatus first was the "graph does not match the
     *  step" bug: ZTPf moves queueStatus to Running when the step starts and
     *  never moves it again, while `status` goes on to Complete/Fail. Live on
     *  the ZTPF box, 1013 of 1982 step records read status Complete with
     *  queueStatus Running, so a finished run drew every step as Running in
     *  cyan and the heartbeat sat on step 1. */
    function statusPicklist(step: AutomationStep): Picklist | string | null | undefined;
    /** Resolve status value + color + order + flags. Color prefers the picklist's
     *  own color, falling back to QUEUE_STATUS, then grey. */
    function statusInfo(step: AutomationStep): StatusInfo;
    /** Parse triggerKey into {category,type}. e.g. "FortiManager DeviceDB". */
    function parseTriggerKey(step: AutomationStep): {
        category: string;
        type: string;
    };
    function stepIcon(step: AutomationStep): StepIcon;
    /** Which badge, if any, this step's status should overlay on its icon. */
    function stepBadge(step: AutomationStep): StepBadge;
    /** Sort a copy ascending by stepNumber (stable; missing stepNumber sorts last). */
    function sortByStepNumber(steps: AutomationStep[]): AutomationStep[];
    /** Extract the run-group name of the latest run from the device artifact. */
    function latestRunGroupName(artifact: ZtpfArtifact | null | undefined): string;
    /** Filter step records to the device's last run group.
     *  - Target = the group ztpfArtifact names (by IRI or name). The device is
     *    re-read every poll, so the artifact is current; it is authoritative.
     *  - No artifact group, or none of its steps came back: the newest group by
     *    name present in `steps` (names are ztpf-<epoch>[-<id>], so lexical =
     *    chronological).
     *  Group-less steps are never included. Sorted ascending by stepNumber. */
    function filterLatestRunGroup(steps: AutomationStep[], artifact: ZtpfArtifact | null | undefined): AutomationStep[];
    /** Derive the graph mode from the (run-group-filtered) steps + device flag.
     *  running > queued > completed > empty. */
    function deriveGraphMode(steps: AutomationStep[], ztpfRunning: boolean | null | undefined): GraphMode;
    /** Every step has reached an end state (or says stepDone). Empty -> false. */
    function allStepsFinished(steps: AutomationStep[]): boolean;
    /** The "current" step: the one whose status is Running, else one in a
     *  Waiting state (it ran and is polling for its result), else null. Only an
     *  active step pulses: the old fallback to "the first non-terminal step" put
     *  the heartbeat on a Queued/Ready node whenever no step read Running. A step
     *  not marked stepDone beats one that is; then the lowest step number. */
    function currentStep(steps: AutomationStep[]): AutomationStep | null;
    /** Best-effort error message for a failed step (for tooltip). */
    function errorMessage(step: AutomationStep): string;
    /** Build a short tooltip string for a node. */
    function nodeTooltip(step: AutomationStep): string;
    /** The step's record id for deep-linking (uuid preferred, else @id tail). */
    function stepRecordId(step: AutomationStep): string;
    /** Deep-link URL to a step's record in FortiSOAR. */
    function deepLinkUrl(step: AutomationStep, stepModule?: string): string;
    /** Build cytoscape element defs (nodes + edges) from run-group steps.
     *  Nodes carry status color/icon; the current step is flagged for glow/blink;
     *  queued mode makes nodes grabbable (reorderable). Edges chain step[n]->[n+1]. */
    function toElements(steps: AutomationStep[], opts: ToElementsOptions): GraphElements;
}
declare var module: {
    exports: any;
} | undefined;
