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

/** Mirror of ztpGraph.filterLatestRunGroup: prefer the device artifact's
 *  ztfGroup (note the typo -- it is `ztfGroup` on the record), else the
 *  lexically greatest group name, which is chronological for ztpf-<epoch>. */
function latestGroupOf(device, steps) {
  const named = groupNameOf;
  let target = (device.ztpfArtifact && device.ztpfArtifact.ztfGroup) || '';
  if (!target) target = steps.map(named).filter(Boolean).sort().pop() || '';
  const kept = target ? steps.filter((s) => named(s) === target) : steps.slice();
  return { runGroup: target, steps: kept.sort((a, b) => (a.stepNumber || 0) - (b.stepNumber || 0)) };
}

const groupNameOf = (s) => (s.ztpfRunGroups && s.ztpfRunGroups.name) || '';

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
      const { runGroup, steps: kept } = latestGroupOf(dev, steps);
      if (kept.length < 2) continue;
      const families = [...new Set(kept.map((s) => familyOf(s.triggerKey)).filter(Boolean))];
      const statuses = [...new Set(kept.map((s) => (s.queueStatus && s.queueStatus.itemValue) || '').filter(Boolean))];
      // Groups the BOX holds for this device, newest last. The widget must draw
      // the newest one; `latestGroupOf` above deliberately prefers the artifact
      // (the same stale input the widget used to trust) so the two can disagree.
      const allGroups = [...new Set(steps.map(groupNameOf).filter(Boolean))].sort();
      const TERMINAL = new Set(['Complete', 'Fail', 'Cancelled']);
      const isLive = kept.some((s) => !TERMINAL.has((s.queueStatus && s.queueStatus.itemValue) || ''));
      const cand = { deviceId: id, deviceName: dev.name || id, runGroup, steps: kept, families, statuses,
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
    // `advances` wants a run that is actually MOVING. Non-terminal is not the
    // same thing: FG2 sat at Running:1/Queued:8/Complete:5 for two days and the
    // row failed the widget for a box that had stopped. Prefer the most recently
    // DISPATCHED live run -- group names are ztpf-<epoch>-<id>, so the newest
    // name is the freshest dispatch.
    LIVE_RUN = CANDIDATES.filter((c) => c.isLive)
      .sort((a, b) => (a.newestGroup < b.newestGroup ? -1 : 1)).pop() || null;
    // `newest-group` wants a device that HOLDS several named groups.
    GROUPS_RUN = CANDIDATES.filter((c) => c.allGroups.length >= 2)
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
    const expectedBadge = { 'Input Needed': 'attention', Fail: 'fail', Cancelled: 'cancelled' };
    // Re-read the run at ASSERT time, not from the preflight snapshot. On a box
    // with installs in flight a step moves Queued -> Running between preflight and
    // render, and comparing the live legend against a stale snapshot failed the
    // widget for being CORRECT. Bracket the DOM read with a fresh GET and retry
    // while the run is still moving; a terminal run matches on the first pass.
    const soar = await makeClient();
    let seen, statuses, byStep, ok = false;
    for (let attempt = 0; attempt < 4 && !ok; attempt++) {
      seen = await page.evaluate(() => ({
        legend: Array.from(document.querySelectorAll('[data-testid=ztp-ag-legend] .ztp-ag__legend-item'))
          .map((el) => el.textContent.trim()),
        badges: window.__ztpCy.nodes().map((n) => [n.data('stepNumber'), n.data('badge')]),
        mode: (document.querySelector('[data-testid=ztp-ag-mode]') || {}).textContent,
      }));
      const resp = await soar.get(`/api/3/${STEP_MODULE}?ztpfDevices=${RUN.deviceId}&$limit=300`);
      const fresh = ((resp && resp['hydra:member']) || [])
        .filter((s) => groupNameOf(s) === RUN.newestGroup);
      statuses = [...new Set(fresh.map((s) => (s.queueStatus && s.queueStatus.itemValue) || '').filter(Boolean))];
      byStep = Object.fromEntries(fresh.map((s) =>
        [s.stepNumber, expectedBadge[(s.queueStatus && s.queueStatus.itemValue)] || '']));
      const sameLegend = seen.legend.length === statuses.length &&
        seen.legend.every((v) => statuses.includes(v));
      const sameBadges = seen.badges.every(([step, badge]) => badge === byStep[step]);
      ok = sameLegend && sameBadges;
      if (!ok && RUN.isLive) await page.waitForTimeout(8000);
    }
    sweep('states', { statuses, legend: seen.legend, mode: (seen.mode || '').trim(),
      live: RUN.isLive, settled: ok });
    // Every status in the run appears in the legend, and nothing invented does.
    expect(new Set(seen.legend)).toEqual(new Set(statuses));
    // Badges track the box's own status values -- "Fail", not "Failed".
    for (const [step, badge] of seen.badges) expect(badge).toBe(byStep[step]);
  });
  // 1.0.38. A device accumulates run groups; the widget must draw the NEWEST one.
  // The old build took its target from `ztpfArtifact.ztfGroup`, read once when the
  // panel opened -- and on this box that field is empty on every device, so the
  // fallback was doing all the work and nothing ever proved it against real data.
  test('the graph draws the newest run group the box holds', async ({ page }) => {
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
    sweep('newest-group', { device: GROUPS_RUN.deviceName, groups: GROUPS_RUN.allGroups.length,
      newest: GROUPS_RUN.newestGroup, artifactSaid: GROUPS_RUN.runGroup, badge: shown, drawn });
    expect(shown).toBe(GROUPS_RUN.newestGroup);
    // ...and the badge is not describing a graph made of some other group's steps.
    expect(drawn).toEqual([GROUPS_RUN.newestGroup]);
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
      console.warn('[[SWEEP-ENV-SKIP]] no device on this box has a non-terminal run -- ' +
        'needs one caught mid-install.');
      test.skip(true, 'no run in flight');
    }
    const soar = await makeClient();
    const boxSnap = async () => {
      const resp = await soar.get(`/api/3/${STEP_MODULE}?ztpfDevices=${LIVE_RUN.deviceId}&$limit=500`);
      return ((resp && resp['hydra:member']) || [])
        .filter((x) => groupNameOf(x) === LIVE_RUN.newestGroup)
        .map((x) => x.stepNumber + ':' + ((x.queueStatus && x.queueStatus.itemValue) || ''))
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

    const deadline = 240000, step = 10000;
    let domAfter = domBefore, boxAfter = boxBefore, waited = 0;
    while (waited < deadline) {
      await page.waitForTimeout(step);
      waited += step;
      domAfter = await domSnap();
      if (domAfter !== domBefore) break;          // the thing we want to see
      boxAfter = await boxSnap();
      if (boxAfter !== boxBefore) continue;       // box moved, give the poll a beat
    }
    boxAfter = await boxSnap();
    const survived = await page.evaluate(() => window.__ztpNoReload === true);
    const domMoved = domAfter !== domBefore;
    const boxMoved = boxAfter !== boxBefore;
    sweep('advances', { runGroup: LIVE_RUN.newestGroup, device: LIVE_RUN.deviceName,
      waitedMs: waited, boxMoved, domMoved, reloaded: !survived });

    if (!boxMoved && !domMoved) {
      console.warn('[[SWEEP-ENV-SKIP]] run ' + LIVE_RUN.newestGroup + ' on ' + LIVE_RUN.deviceName +
        ' did not advance a single step in ' + Math.round(waited / 1000) + 's -- the BOX is ' +
        'parked, so there was nothing for the widget to repaint. Not a widget verdict.');
      test.skip(true, 'box did not advance');
    }
    // The box moved. Now the widget must have moved with it, without a reload.
    expect(survived).toBe(true);
    expect(domAfter).not.toBe(domBefore);
  });
});
