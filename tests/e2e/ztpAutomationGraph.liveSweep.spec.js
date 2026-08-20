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
  const named = (s) => (s.ztpfRunGroups && s.ztpfRunGroups.name) || '';
  let target = (device.ztpfArtifact && device.ztpfArtifact.ztfGroup) || '';
  if (!target) target = steps.map(named).filter(Boolean).sort().pop() || '';
  const kept = target ? steps.filter((s) => named(s) === target) : steps.slice();
  return { runGroup: target, steps: kept.sort((a, b) => (a.stepNumber || 0) - (b.stepNumber || 0)) };
}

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
      const resp = await soar.get(`/api/3/${STEP_MODULE}?ztpfDevices=${id}&$limit=300`);
      const steps = (resp && resp['hydra:member']) || [];
      if (!steps.length) continue;
      const { runGroup, steps: kept } = latestGroupOf(dev, steps);
      if (kept.length < 2) continue;
      const families = [...new Set(kept.map((s) => familyOf(s.triggerKey)).filter(Boolean))];
      const statuses = [...new Set(kept.map((s) => (s.queueStatus && s.queueStatus.itemValue) || '').filter(Boolean))];
      const cand = { deviceId: id, deviceName: dev.name || id, runGroup, steps: kept, families, statuses };
      if (!best || kept.length > best.steps.length ||
          (kept.length === best.steps.length && families.length > best.families.length)) best = cand;
    }
    if (!best) {
      ENV_OK = false;
      ENV_MSG = 'no ztpf_devices record on this box has a latest run group with >= 2 steps';
      return;
    }
    RUN = best;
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
  async function mount(page, config) {
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push('pageerror: ' + String(e && e.message)));
    await page.addInitScript((args) => {
      localStorage.setItem('harness.widget', args.widgetId);
      localStorage.setItem('harness.ctx', 'viewpanel');
      localStorage.setItem('harness.module', 'ztpf_devices');
      localStorage.setItem('harness.id', args.deviceId);
      localStorage.setItem('harness:config:' + args.widgetId, JSON.stringify(args.config || {}));
    }, { widgetId: WIDGET_ID, deviceId: RUN.deviceId, config });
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
    const seen = await page.evaluate(() => ({
      legend: Array.from(document.querySelectorAll('[data-testid=ztp-ag-legend] .ztp-ag__legend-item'))
        .map((el) => el.textContent.trim()),
      badges: window.__ztpCy.nodes().map((n) => [n.data('stepNumber'), n.data('badge')]),
      mode: (document.querySelector('[data-testid=ztp-ag-mode]') || {}).textContent,
    }));
    const expectedBadge = { 'Input Needed': 'attention', Fail: 'fail', Cancelled: 'cancelled' };
    const byStep = Object.fromEntries(RUN.steps.map((s) =>
      [s.stepNumber, expectedBadge[(s.queueStatus && s.queueStatus.itemValue)] || '']));
    sweep('states', { statuses: RUN.statuses, legend: seen.legend, mode: (seen.mode || '').trim() });
    // Every status in the run appears in the legend, and nothing invented does.
    expect(new Set(seen.legend)).toEqual(new Set(RUN.statuses));
    // Badges track the box's own status values -- "Fail", not "Failed".
    for (const [step, badge] of seen.badges) expect(badge).toBe(byStep[step]);
  });
});
