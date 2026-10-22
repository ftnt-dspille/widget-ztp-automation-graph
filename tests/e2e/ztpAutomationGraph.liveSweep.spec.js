'use strict';
// ───────────────────────────────────────────────────────────────────────────
// LIVE sweep -- the real widget against a REAL ztpf_devices record on the box
// in $SWEEP_ENV, through the UI only. Read-only: it mounts, reads, and asserts.
// Nothing is created, updated or deleted on the appliance.
//
//   make test-live-sweep WIDGET=ztpAutomationGraph SWEEP_ENV=.env.206
//
// ZTPf2 lives on .206, not the default .159 -- pass SWEEP_ENV or every row
// env-skips for want of a ztpf_devices module.
//
// WHY THIS EXISTS. Every defect this widget has shipped was a rendering or
// data-shape mismatch that only a real run exposes, and each was found by a
// human looking at a screenshot:
//   * a 22-step vertical run scaled down by WIDTH and then centred, leaving
//     most of a viewport of dead canvas above step 1 (1.0.34);
//   * the graph pinning itself to ~210px of a 2265px panel (1.0.35);
//   * a status table modelling five values, two of which exist in no picklist,
//     so Fail/Cancelled steps were never terminal (1.0.37).
// The hermetic tier cannot catch those: it asserts against a fixture we wrote
// from the same wrong assumptions. This tier asserts against the box.
//
// The rows are SOFT about environment and HARD about the widget: a box with no
// gradable run prints [[SWEEP-ENV-SKIP]] and skips (the Makefile demotes the
// run to "NOT live-verified" rather than claiming a pass over nothing), while a
// widget that renders the wrong thing fails.

const { test, expect } = require('../../../../fortisoar-widget-harness/tests/e2e/_isolated');
const { resolveWidgetId } = require('../../../../fortisoar-widget-harness/tests/e2e/_widgetId');
const { waitForRender } = require('../../../../fortisoar-widget-harness/tests/e2e/_render');
const { makeClient } = require('../../../../fortisoar-widget-harness/tests/live/lib/soarClient');

const LIVE = process.env.FSRPB_LIVE_UI === '1';
const d = LIVE ? test.describe : test.describe.skip;

const STEP_MODULE = 'ztpf_device_automation_steps';

let WIDGET_ID = null;
let ENV_OK = true;
let ENV_MSG = '';
/** The run we grade against, read from the box before any browser work. */
let RUN = null;   // { deviceId, deviceName, runGroup, steps[], statuses[], families[] }
let LIVE_RUN = null;   // a run that is actually advancing (for `advances`)
let GROUPS_RUN = null; // a device holding >= 2 named groups (for `newest-group`)
const CANDIDATES = [];

/** One machine-readable result line per graded scenario. The Makefile counts
 *  these: zero [[SWEEP]] lines means the gate covered nothing, which it treats
 *  as NOT live-verified rather than as a pass. */
function sweep(scenario, data) {
  console.log('[[SWEEP]] ' + JSON.stringify(Object.assign({ scenario }, data)));
}

/** Mirror of ztpGraph.selectView: group-less steps with stepDone false are
 *  drawn as pending; else the group ztpfArtifact names (note the typo --
 *  `ztfGroup`); else the lexically greatest group name, which is chronological
 *  for ztpf-<epoch>. */
function latestGroupOf(device, steps) {
  const named = groupNameOf;
  const byStep = (a, b) => (a.stepNumber || 0) - (b.stepNumber || 0);
  const pending = steps.filter((s) => !s.ztpfRunGroups && s.stepDone !== true);
  if (pending.length) return { runGroup: '', pending: true, steps: pending.sort(byStep) };
  const art = device.ztpfArtifact || {};
  const fromArt = art.ztfGroup ? steps.filter((s) => named(s) === art.ztfGroup) : [];
  const target = fromArt.length ? art.ztfGroup : steps.map(named).filter(Boolean).sort().pop() || '';
  const kept = target ? steps.filter((s) => named(s) === target) : [];
  return { runGroup: target, pending: false, steps: kept.sort(byStep) };
}

const groupNameOf = (s) => (s.ztpfRunGroups && s.ztpfRunGroups.name) || '';

/** The step's status as its record shows it: `status`, else `queueStatus`.
 *  NOT queueStatus first -- ZTPf leaves queueStatus at Running after the step
 *  finishes, and this sweep grading against it is how a graph drawing every
 *  finished step as Running passed live. */
const statusPl = (s) => ((s.status && s.status.itemValue) ? s.status : s.queueStatus) || null;
const statusOf = (s) => (statusPl(s) && statusPl(s).itemValue) || '';

/** Is this step part of what the widget draws for `run`? */
const inView = (run, s) => (run.pending
  ? (!s.ztpfRunGroups && s.stepDone !== true)
  : groupNameOf(s) === run.runGroup);

/** "#34ca46" -> "rgb(52,202,70)", the form cytoscape's style() reports. */
const rgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '';
  const n = parseInt(m[1], 16);
  return `rgb(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255})`;
};

const familyOf = (triggerKey) => String(triggerKey || '').split(' ').slice(1).join(' ');

test.beforeAll(async ({ request }) => {
  if (!LIVE) return;
  try {
    WIDGET_ID = await resolveWidgetId(request, 'ztpAutomationGraph');
    if (!WIDGET_ID || !/^ztpAutomationGraph-/.test(WIDGET_ID)) {
      ENV_OK = false;
      ENV_MSG = 'ztpAutomationGraph is not installed on this box (resolver returned ' + WIDGET_ID + ')';
      return;
    }
    const soar = await makeClient();
    const devices = await soar.get('/api/3/ztpf_devices?$limit=50');
    const members = (devices && devices['hydra:member']) || [];
    if (!members.length) {
      ENV_OK = false;
      ENV_MSG = 'no ztpf_devices records on this box -- is the ZTPf2 pack installed?';
      return;
    }
    // Pick the device whose LATEST run group is the richest: most steps, then
    // most distinct action families. A one-step run grades almost nothing.
    let best = null;
    for (const dev of members) {
      const id = String(dev.uuid || dev['@id'] || '').split('/').pop();
      if (!id) continue;
      // $limit matters: one step record per step PER RUN, and a device with a
      // dozen 22-step runs blows past any small page. The widget had no $limit
      // at all and drew a 22-step run as 8 nodes (fixed 1.0.40) -- a spec that
      // reads more generously than the code it grades cannot see that bug.
      const resp = await soar.get(`/api/3/${STEP_MODULE}?ztpfDevices=${id}&$limit=500`);
      const steps = (resp && resp['hydra:member']) || [];
      if (!steps.length) continue;
      const { runGroup, pending, steps: kept } = latestGroupOf(dev, steps);
      if (kept.length < 2) continue;
      const families = [...new Set(kept.map((s) => familyOf(s.triggerKey)).filter(Boolean))];
      const statuses = [...new Set(kept.map(statusOf).filter(Boolean))];
      // Groups the BOX holds for this device, newest last. The widget must draw
      // the newest one; `latestGroupOf` above deliberately prefers the artifact
      // (the same stale input the widget used to trust) so the two can disagree.
      const allGroups = [...new Set(steps.map(groupNameOf).filter(Boolean))].sort();
      // Live = the run GROUP says it is running. Non-terminal steps are not the
      // same thing: a group that failed or was aborted leaves its steps parked at
      // Running/Queued with ztpfRunning false -- the exact state the widget's
      // badge used to misread, and a run that will never advance.
      let isLive = false;
      if (!pending && runGroup) {
        const g = await soar.get('/api/3/ztpf_run_groups?name=' + encodeURIComponent(runGroup));
        isLive = (((g && g['hydra:member']) || [])[0] || {}).ztpfRunning === true;
      }
      const cand = { deviceId: id, deviceName: dev.name || id, runGroup, pending, steps: kept, families, statuses,
                     allGroups, newestGroup: allGroups[allGroups.length - 1] || runGroup, isLive };
      CANDIDATES.push(cand);
      if (!best || kept.length > best.steps.length ||
          (kept.length === best.steps.length && families.length > best.families.length)) best = cand;
    }
    if (!best) {
      ENV_OK = false;
      ENV_MSG = 'no ztpf_devices record on this box has a latest run group with >= 2 steps';
      return;
    }
    RUN = best;
    // Per-scenario device selection. One device cannot serve every row: the
    // richest run is often finished, and the device with the most groups is
    // rarely the one with the most steps -- so rows that needed a different
    // device just env-skipped forever while a device that COULD grade them sat
    // right there. Each row now picks its own.
    //
    // `advances` wants a run that is actually MOVING: its group's ztpfRunning is
    // true (non-terminal steps are not enough -- FG2 sat at Running:1/Queued:8/
    // Complete:5 for two days under a stopped group). Prefer the most recently
    // DISPATCHED live run -- group names are ztpf-<epoch>-<id>, so the newest
    // name is the freshest dispatch.
    LIVE_RUN = CANDIDATES.filter((c) => c.isLive && !c.pending)
      .sort((a, b) => (a.newestGroup < b.newestGroup ? -1 : 1)).pop() || null;
    // `newest-group` wants a device that HOLDS several named groups.
    GROUPS_RUN = CANDIDATES.filter((c) => !c.pending && c.allGroups.length >= 2)
      .sort((a, b) => a.allGroups.length - b.allGroups.length).pop() || null;
  } catch (e) {
    ENV_OK = false;
    ENV_MSG = 'box preflight threw: ' + String((e && e.message) || e).slice(0, 200);
  }
  if (!ENV_OK) console.warn('[[SWEEP-ENV-SKIP]] ' + ENV_MSG);
});

test.beforeEach(() => {
  test.skip(LIVE && !ENV_OK, 'ENV: ' + ENV_MSG);
});

d('ztpAutomationGraph live sweep', () => {
  /** Mount the widget on the REAL record. No page.route stubbing here -- that
   *  is the hermetic tier's job, and stubbing is exactly what let the wrong
   *  status values survive three releases. */
  async function mount(page, config, run) {
    const target = run || RUN;
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push('pageerror: ' + String(e && e.message)));
    await page.addInitScript((args) => {
      localStorage.setItem('harness.widget', args.widgetId);
      localStorage.setItem('harness.ctx', 'viewpanel');
      localStorage.setItem('harness.module', 'ztpf_devices');
      localStorage.setItem('harness.id', args.deviceId);
      localStorage.setItem('harness:config:' + args.widgetId, JSON.stringify(args.config || {}));
    }, { widgetId: WIDGET_ID, deviceId: target.deviceId, config });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForRender(page);
    await page.waitForFunction(() => window.__ztpCy && window.__ztpCy.nodes().length > 0,
      null, { timeout: 30000 });
    return errors;
  }

  test('renders the real run: every step from the box, no console error', async ({ page }) => {
    const errors = await mount(page);
    await expect(page.getByTestId('ztp-automation-graph-root')).toBeVisible();
    const seen = await page.evaluate(() => ({
      nodes: window.__ztpCy.nodes().length,
      steps: window.__ztpCy.nodes().map((n) => n.data('stepNumber')).sort((a, b) => a - b),
      runGroup: (document.querySelector('[data-testid=ztp-ag-rungrp]') || {}).textContent,
    }));
    sweep('renders', { device: RUN.deviceName, runGroup: RUN.runGroup,
      expected: RUN.steps.length, got: seen.nodes, consoleErrors: errors.length });
    expect(seen.nodes).toBe(RUN.steps.length);
    expect(seen.steps).toEqual(RUN.steps.map((s) => s.stepNumber));
    expect(errors).toEqual([]);
  });

  test('the run starts at the top of the viewport, whatever its length', async ({ page }) => {
    // The 1.0.34 regression, against a real run rather than a 7-step fixture:
    // the longer the run the worse it was, because the dead space above step 1
    // grew with the surface.
    await mount(page, { orientation: 'TB', nodeStyle: 'card', graphHeight: 380 });
    const f = await page.evaluate(() => {
      const cy = window.__ztpCy;
      const box = document.getElementById('ztp-cy').parentElement;
      const ns = cy.nodes().sort((a, b) => (a.data('stepNumber') || 0) - (b.data('stepNumber') || 0));
      return { panY: cy.pan().y, zoom: cy.zoom(), viewH: box.clientHeight,
               boxW: box.clientWidth, contentW: cy.elements().boundingBox().w,
               firstY: ns[0].renderedPosition().y, scrollTop: box.scrollTop };
    });
    sweep('framing-tb', { steps: RUN.steps.length, panY: Math.round(f.panY),
      zoom: +f.zoom.toFixed(3), firstY: Math.round(f.firstY), viewH: f.viewH });
    expect(f.scrollTop).toBe(0);
    expect(f.firstY).toBeLessThan(f.viewH);           // step 1 is above the fold
    expect(f.panY).toBeLessThan(f.viewH / 3);         // pinned to the top, not centred
    expect(f.zoom).toBe(1);                           // not squashed to fit a column
    expect(f.boxW).toBeGreaterThan(f.contentW);       // the column can hold a card
  });

  test('zig-zag snakes and uses the width the panel actually offers', async ({ page }) => {
    await mount(page, { orientation: 'GRID', nodeStyle: 'card' });
    const g = await page.evaluate(() => {
      const cy = window.__ztpCy;
      const box = document.getElementById('ztp-cy').parentElement;
      const pos = cy.nodes()
        .sort((a, b) => (a.data('stepNumber') || 0) - (b.data('stepNumber') || 0))
        .map((n) => ({ x: Math.round(n.position('x')), y: Math.round(n.position('y')) }));
      return { pos, boxW: box.clientWidth, panelW: box.parentElement.clientWidth, zoom: cy.zoom() };
    });
    const rows = [...new Set(g.pos.map((p) => p.y))].length;
    sweep('zigzag', { steps: RUN.steps.length, rows, boxWidth: g.boxW,
      panelWidth: g.panelW, zoom: +g.zoom.toFixed(3) });
    // Consecutive steps are one stride apart in exactly one axis. A row-major
    // grid flings an edge across the whole panel at every row change.
    for (let i = 0; i < g.pos.length - 1; i++) {
      const dx = Math.abs(g.pos[i].x - g.pos[i + 1].x);
      const dy = Math.abs(g.pos[i].y - g.pos[i + 1].y);
      expect(dx === 0 || dy === 0).toBe(true);
      expect(dx / 230 + dy / 120).toBeCloseTo(1, 5);
    }
    // Uses most of what it is given. The old build pinned itself to ~9% of a
    // full-width row because nothing measured the panel.
    if (RUN.steps.length >= 4) expect(g.boxW).toBeGreaterThan(g.panelW * 0.5);
    expect(g.zoom).toBe(1);
  });

  test('icons distinguish the action types this run actually uses', async ({ page }) => {
    // A run that happens to use ONE action type cannot grade this. That is an
    // environment gap, not a widget bug -- say so and skip, rather than pass
    // over an assertion that could not fail.
    if (RUN.families.length < 2) {
      console.warn('[[SWEEP-ENV-SKIP]] run ' + RUN.runGroup + ' uses a single action type (' +
        RUN.families.join(',') + ') -- cannot grade icon differentiation');
      test.skip(true, 'single action type in the run');
    }
    await mount(page);
    const icons = await page.evaluate(() => {
      const out = {};
      window.__ztpCy.nodes().forEach((n) => {
        out[n.data('stepNumber')] = { icon: n.data('icon'), img: n.style('background-image') };
      });
      return out;
    });
    const distinctImages = new Set(Object.values(icons).map((v) => v.img)).size;
    const distinctFamilies = new Set(Object.values(icons).map((v) => v.icon)).size;
    sweep('icons', { actionTypes: RUN.families.length, families: distinctFamilies,
      distinctGlyphs: distinctImages });
    // Keying the icon on CATEGORY collapsed every FortiManager action type onto
    // one glyph; more than one action type must yield more than one glyph.
    expect(distinctFamilies).toBeGreaterThan(1);
    expect(distinctImages).toBeGreaterThan(1);
  });

  test('legend and badges match the statuses the box reports', async ({ page }) => {
    await mount(page);
    const expectedBadge = { 'Input Needed': 'attention', Fail: 'fail', Abort: 'fail',
      Cancel: 'cancelled', Cancelled: 'cancelled' };
    // Re-read the run at ASSERT time, not from the preflight snapshot. On a box
    // with installs in flight a step moves Queued -> Running between preflight and
    // render, and comparing the live legend against a stale snapshot failed the
    // widget for being CORRECT. Bracket the DOM read with a fresh GET and retry
    // while the run is still moving; a terminal run matches on the first pass.
    const soar = await makeClient();
    let seen, statuses, byStep, recStatus, ok = false;
    for (let attempt = 0; attempt < 4 && !ok; attempt++) {
      seen = await page.evaluate(() => ({
        legend: Array.from(document.querySelectorAll('[data-testid=ztp-ag-legend] .ztp-ag__legend-item'))
          .map((el) => el.textContent.trim()),
        badges: window.__ztpCy.nodes().map((n) => [n.data('stepNumber'), n.data('badge')]),
        nodes: window.__ztpCy.nodes().map((n) => [n.data('stepNumber'), n.data('status'),
          n.style('border-color')]),
        mode: (document.querySelector('[data-testid=ztp-ag-mode]') || {}).textContent,
      }));
      const resp = await soar.get(`/api/3/${STEP_MODULE}?ztpfDevices=${RUN.deviceId}&$limit=300`);
      const fresh = ((resp && resp['hydra:member']) || [])
        .filter((s) => inView(RUN, s));
      statuses = [...new Set(fresh.map(statusOf).filter(Boolean))];
      byStep = Object.fromEntries(fresh.map((s) => [s.stepNumber, expectedBadge[statusOf(s)] || '']));
      recStatus = Object.fromEntries(fresh.map((s) => [s.stepNumber,
        { status: statusOf(s), color: rgb((statusPl(s) || {}).color) }]));
      const sameLegend = seen.legend.length === statuses.length &&
        seen.legend.every((v) => statuses.includes(v));
      const sameBadges = seen.badges.every(([step, badge]) => badge === byStep[step]);
      const sameNodes = seen.nodes.every(([step, st, ring]) => recStatus[step] &&
        st === recStatus[step].status && (!recStatus[step].color || ring === recStatus[step].color));
      ok = sameLegend && sameBadges && sameNodes;
      if (!ok && RUN.isLive) await page.waitForTimeout(8000);
    }
    sweep('states', { statuses, legend: seen.legend, mode: (seen.mode || '').trim(),
      live: RUN.isLive, settled: ok });
    // Every status in the run appears in the legend, and nothing invented does.
    expect(new Set(seen.legend)).toEqual(new Set(statuses));
    // Badges track the box's own status values -- "Fail", not "Failed".
    for (const [step, badge] of seen.badges) expect(badge).toBe(byStep[step]);
    // Every node shows the status its step record shows, in that status's colour.
    for (const [step, st, ring] of seen.nodes) {
      expect({ step, status: st }).toEqual({ step, status: recStatus[step].status });
      if (recStatus[step].color) expect({ step, ring }).toEqual({ step, ring: recStatus[step].color });
    }
  });
  // A device accumulates run groups; the widget draws the one ztpfArtifact names
  // (its LAST run group), falling back to the newest by name when the artifact
  // is empty -- on .206 it was empty on every device, so that fallback is what
  // this row usually grades.
  test('the graph draws the run group the device artifact names', async ({ page }) => {
    if (!GROUPS_RUN) {
      console.warn('[[SWEEP-ENV-SKIP]] no device on this box holds two named run groups -- ' +
        'cannot grade run-group selection. Steps staged for a run that has not been ' +
        'dispatched carry no ztpfRunGroups at all, so they do not count.');
      test.skip(true, 'no device with two run groups');
    }
    await mount(page, undefined, GROUPS_RUN);
    const shown = (await page.getByTestId('ztp-ag-rungrp').textContent()).trim();
    const drawn = await page.evaluate(() =>
      [...new Set(window.__ztpCy.nodes().map((n) => n.data('runGroup')))].filter(Boolean));
    sweep('artifact-group', { device: GROUPS_RUN.deviceName, groups: GROUPS_RUN.allGroups.length,
      expected: GROUPS_RUN.runGroup, newest: GROUPS_RUN.newestGroup, badge: shown, drawn });
    expect(shown).toBe(GROUPS_RUN.runGroup);
    // ...and the badge is not describing a graph made of some other group's steps.
    expect(drawn).toEqual([GROUPS_RUN.runGroup]);
  });

  // The reported bug: the badge read RUNNING over a run group whose ztpfRunning
  // was false (its steps were left at Running/Queued). The badge must say
  // running exactly when the GROUP RECORD's ztpfRunning does.
  test('the badge says running exactly when the run group is running', async ({ page }) => {
    if (RUN.pending || !RUN.runGroup) {
      console.warn('[[SWEEP-ENV-SKIP]] graded device draws pending steps, not a run group');
      test.skip(true, 'no run group drawn');
    }
    await mount(page);
    const soar = await makeClient();
    const resp = await soar.get('/api/3/ztpf_run_groups?name=' + encodeURIComponent(RUN.runGroup));
    const group = ((resp && resp['hydra:member']) || [])[0] || {};
    const cls = await page.getByTestId('ztp-ag-mode').getAttribute('class');
    const label = (await page.getByTestId('ztp-ag-mode').textContent()).trim();
    const status = (group.status && group.status.itemValue) || '';
    sweep('group-status', { runGroup: RUN.runGroup, ztpfRunning: group.ztpfRunning, status, badge: label });
    expect(/\bztp-ag__mode--running\b/.test(cls)).toBe(group.ztpfRunning === true);
    // Not running: the badge is the group's own status value, verbatim (the
    // picklist differs per box -- .81 has Fail Detected / Abort Detected).
    if (group.ztpfRunning !== true && status && status !== 'Running') expect(label).toBe(status);
  });

  // The heartbeat (the `.current` node that pulses) belongs on the step that is
  // working NOW: the Running step, else a Waiting one, and none at all once the
  // run group has stopped. The mocked tier checks this against a fixture; this
  // row checks it against the step records the box holds, sampled repeatedly
  // while a run is live -- a short run finishes in two minutes, so a single
  // look taken after another row has used that time grades nothing.
  test('the heartbeat sits on the step the box says is working', async ({ page }) => {
    test.setTimeout(300000);
    const target = LIVE_RUN || RUN;
    if (target.pending || !target.runGroup) {
      console.warn('[[SWEEP-ENV-SKIP]] graded device draws pending steps, not a run group');
      test.skip(true, 'no run group drawn');
    }
    await mount(page, undefined, target);
    const soar = await makeClient();
    const ACTIVE = { Running: 1, Waiting: 1, 'Waiting Check': 1, 'Waiting Timer': 1 };
    const TERMINAL = { Complete: 1, Fail: 1, Abort: 1, Cancel: 1, Cancelled: 1 };
    // Mirror of ztpGraph.currentStep: Running beats Waiting, not-stepDone beats
    // stepDone, then the lowest step number.
    const expectedCurrent = (steps) => {
      let best = null, bestRank = 99;
      for (const s of [...steps].sort((a, b) => (a.stepNumber || 0) - (b.stepNumber || 0))) {
        const v = statusOf(s);
        if (!ACTIVE[v]) continue;
        const rank = (v === 'Running' ? 0 : 1) + (s.stepDone === true ? 2 : 0);
        if (rank < bestRank) { best = s; bestRank = rank; }
      }
      return best ? best.stepNumber : null;
    };
    const sample = async () => {
      const seen = await page.evaluate(() => window.__ztpCy.nodes('.current')
        .map((n) => n.data('stepNumber')).sort((a, b) => a - b));
      const resp = await soar.get(`/api/3/${STEP_MODULE}?ztpfDevices=${target.deviceId}&$limit=500`);
      const fresh = ((resp && resp['hydra:member']) || []).filter((s) => inView(target, s));
      const g = await soar.get('/api/3/ztpf_run_groups?name=' + encodeURIComponent(target.runGroup));
      const group = ((g && g['hydra:member']) || [])[0] || {};
      const gStatus = (group.status && group.status.itemValue) || '';
      // ztpfRunning is a latch: it stays true after the run ends, so the group's
      // status has to agree before the run counts as live (ztpGraph.groupStatus).
      const unfinished = fresh.some((s) => s.stepDone !== true && !TERMINAL[statusOf(s)]);
      const live = group.ztpfRunning === true && (gStatus === 'Running' || (!gStatus && unfinished));
      const cur = live ? expectedCurrent(fresh) : null;
      return { seen, expected: cur == null ? [] : [cur], live };
    };
    // A sample can straddle a step change (the box moved, the poll has not run
    // yet), so one mismatch is noise. Three in a row is the widget.
    const samples = [];
    let streak = 0, worst = 0, last;
    const t0 = Date.now();
    while (Date.now() - t0 < 240000) {
      last = await sample();
      const ok = JSON.stringify(last.seen) === JSON.stringify(last.expected);
      samples.push((last.live ? 'L' : 'S') + (ok ? '=' : '!') + JSON.stringify(last.seen));
      streak = ok ? 0 : streak + 1;
      worst = Math.max(worst, streak);
      if (!last.live && ok) break;          // run over and the graph agrees
      await page.waitForTimeout(5000);
    }
    const liveMatches = samples.filter((x) => x.startsWith('L=') && x !== 'L=[]').length;
    sweep('heartbeat', { device: target.deviceName, runGroup: target.runGroup,
      samples: samples.length, liveMatches, worstMismatchStreak: worst, trace: samples.slice(-12) });
    expect(worst).toBeLessThan(3);
    expect(last.seen).toEqual(last.expected);
    if (!liveMatches) {
      console.warn('[[SWEEP-ENV-SKIP]] run ' + target.runGroup + ' was never live while sampled -- ' +
        'graded only that a stopped run shows no heartbeat; placement on a working step was not observable.');
    }
  });

  // 1.0.38. The load-bearing half: a run that is still moving must keep repainting
  // itself. The old build polled only while non-terminal and cancelled the timer
  // the moment a run finished, which is how a completed graph sat frozen while the
  // next run advanced underneath it.
  //
  // The trap this row fell into first time out: it waited on a run that was not
  // moving (FG2, parked at the same statuses for two days) and reported "widget
  // regression". A DOM that does not change is only a defect if the BOX changed.
  // So poll both, and let the box decide which verdict this is:
  //   box moved + DOM moved  -> PASS
  //   box moved + DOM stuck  -> FAIL, the real regression
  //   box never moved        -> ENV-SKIP, nothing was observable
  test('a moving run repaints itself without a reload', async ({ page }) => {
    // Steps on a real FortiGate take minutes, and the wait below is deliberately
    // longer than the 90s per-test default -- which the wait alone would blow
    // through, failing the row for the harness's clock rather than the widget's
    // behaviour.
    test.setTimeout(360000);
    if (!LIVE_RUN) {
      console.warn('[[SWEEP-ENV-SKIP]] no run group on this box has ztpfRunning=true -- ' +
        'needs a run caught mid-install.');
      test.skip(true, 'no run in flight');
    }
    const soar = await makeClient();
    const boxSnap = async () => {
      const resp = await soar.get(`/api/3/${STEP_MODULE}?ztpfDevices=${LIVE_RUN.deviceId}&$limit=500`);
      return ((resp && resp['hydra:member']) || [])
        .filter((x) => inView(LIVE_RUN, x))
        .map((x) => x.stepNumber + ':' + statusOf(x))
        .sort().join(',');
    };
    // Sample the box BEFORE mounting. Taken after, it misses any change that
    // landed between the widget's own mount-time fetch and the sample -- which
    // reports as domMoved with boxMoved false, and would make a genuine
    // box-moved-DOM-stuck regression indistinguishable from that race.
    const boxBefore = await boxSnap();
    await mount(page, undefined, LIVE_RUN);
    const domSnap = () => page.evaluate(() =>
      window.__ztpCy.nodes().map((n) => n.data('stepNumber') + ':' + n.data('status')).sort().join(','));
    const domBefore = await domSnap();
    // Stamp the window. If the graph only "advanced" because something reloaded
    // the page, the stamp is gone -- and a reload is exactly what this test says
    // is NOT required.
    await page.evaluate(() => { window.__ztpNoReload = true; });

    // Wall clock, not summed sleeps: each pass also re-reads up to 500 step
    // records from the box, and counting only the sleeps ran the loop past the
    // test's own timeout (a 6-minute FAIL that was the harness's clock).
    const deadline = 240000, step = 10000, t0 = Date.now();
    let domAfter = domBefore, boxAfter = boxBefore, waited = 0;
    while (Date.now() - t0 < deadline) {
      await page.waitForTimeout(step);
      waited = Date.now() - t0;
      domAfter = await domSnap();
      if (domAfter !== domBefore) break;          // the thing we want to see
      boxAfter = await boxSnap();
      if (boxAfter !== boxBefore) continue;       // box moved, give the poll a beat
    }
    boxAfter = await boxSnap();
    const survived = await page.evaluate(() => window.__ztpNoReload === true);
    const domMoved = domAfter !== domBefore;
    const boxMoved = boxAfter !== boxBefore;
    sweep('advances', { runGroup: LIVE_RUN.runGroup, device: LIVE_RUN.deviceName,
      waitedMs: waited, boxMoved, domMoved, reloaded: !survived });

    if (!boxMoved && !domMoved) {
      console.warn('[[SWEEP-ENV-SKIP]] run ' + LIVE_RUN.runGroup + ' on ' + LIVE_RUN.deviceName +
        ' did not advance a single step in ' + Math.round(waited / 1000) + 's -- the BOX is ' +
        'parked, so there was nothing for the widget to repaint. Not a widget verdict.');
      test.skip(true, 'box did not advance');
    }
    // The box moved. Now the widget must have moved with it, without a reload.
    expect(survived).toBe(true);
    expect(domAfter).not.toBe(domBefore);
  });
  // The Refresh button: one click re-reads the box now (a real request, not a
  // repaint of what the widget already had), the button comes back enabled, the
  // "Updated" time moves, and the graph matches the step records afterwards.
  test('Refresh re-reads the box and redraws what it says', async ({ page }) => {
    await mount(page);
    const btn = page.getByTestId('ztp-ag-refresh');
    await expect(btn).toBeEnabled({ timeout: 30000 });
    const titleBefore = await btn.getAttribute('title');
    // The poll may land a GET of its own in this window; wait out at least one
    // second so the mediumTime stamp can differ.
    await page.waitForTimeout(1500);
    const stepsRead = page.waitForResponse((r) =>
      r.url().includes('/api/3/' + STEP_MODULE) && r.request().method() === 'GET', { timeout: 30000 });
    await btn.click();
    const resp = await stepsRead;
    await expect(btn).toBeEnabled({ timeout: 30000 });
    await expect.poll(() => btn.getAttribute('title'), { timeout: 15000 }).not.toBe(titleBefore);
    // Graph vs box. A moving run can step between the two reads, so re-read
    // both a few times; a finished run matches on the first pass.
    const soar = await makeClient();
    let want = '', got = '', match = false;
    for (let attempt = 0; attempt < 4 && !match; attempt++) {
      const box = await soar.get(`/api/3/${STEP_MODULE}?ztpfDevices=${RUN.deviceId}&$limit=500`);
      want = ((box && box['hydra:member']) || []).filter((s) => inView(RUN, s))
        .map((s) => s.stepNumber + ':' + statusOf(s)).sort().join(',');
      got = await page.evaluate(() => window.__ztpCy.nodes()
        .map((n) => n.data('stepNumber') + ':' + n.data('status')).sort().join(','));
      match = got === want;
      if (!match) await page.waitForTimeout(8000);
    }
    const err = await page.locator('.ztp-ag__state--err').count();
    sweep('refresh', { device: RUN.deviceName, http: resp.status(), titleBefore,
      titleAfter: await btn.getAttribute('title'), matches: match });
    expect(resp.status()).toBe(200);
    expect(err).toBe(0);
    expect(got).toBe(want);
  });
});
