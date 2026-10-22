'use strict';
// End-to-end test -- boots the widget in the harness (headless Chromium) and
// exercises the real DOM. The complement to the jest unit test. Run with:
//
//   make test-e2e-widget WIDGET=ztpAutomationGraph   # from the dev-kit root
//
// The device record is served hermetically by the NS1 default fixture layer
// (widgetAssets/fixtures/api3/record.json). The canonical step-records
// COLLECTION (/api/3/ztpf_device_automation_steps?ztpfDevices=...) has no
// dedicated harness route, so this spec page.route-fulfills it from
// widgetAssets/fixtures/api3/ztpf_device_automation_steps.json (NS1 philosophy:
// stub only what's unique to the scenario). Cytoscape draws nodes to <canvas>,
// so node-level color/edge assertions live in the unit tests (ztpGraph.test.js);
// here we assert the widget mounts, renders the canvas, and shows the right
// mode/legend/badges with no controller error.

const path = require('path');
const fs = require('fs');
const { test, expect } = require('@playwright/test');
const { waitForRender } = require('../../../../fortisoar-widget-harness/tests/e2e/_render');

const HARNESS = `http://localhost:${Number(process.env.E2E_BASE_PORT) || 14401}`;
const STEPS_FIXTURE = JSON.parse(fs.readFileSync(path.resolve(
  __dirname, '../../widget/widgetAssets/fixtures/api3/ztpf_device_automation_steps.json'
), 'utf8'));
// The run-group record the device's ztpfArtifact names. The harness's generic
// /api/3/<module>/<id> route would answer with the DEVICE fixture, so route it.
const GROUP_FIXTURE = JSON.parse(fs.readFileSync(path.resolve(
  __dirname, '../../widget/widgetAssets/fixtures/api3/run_group.json'
), 'utf8'));

async function resolveId(request) {
  const resp = await request.get(`${HARNESS}/_fsr/widgets`);
  const data = await resp.json();
  const w = (data.widgets || []).find((x) => x.name === 'ztpAutomationGraph');
  if (!w) throw new Error('ztpAutomationGraph not discovered by the harness');
  return w.id;
}

test.describe('ztpAutomationGraph', () => {
  let id;
  test.beforeAll(async ({ request }) => { id = await resolveId(request); });

  async function mount(page, config) {
    // Serve the canonical step-records collection from the fixture (the harness
    // has no route for filtered collection GETs; without this the request 599s
    // a HERMETIC-MISS and the run fails in globalTeardown).
    await page.route('**/api/3/ztpf_device_automation_steps**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STEPS_FIXTURE) }));
    await page.route('**/api/3/ztpf_run_groups/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUP_FIXTURE) }));
    await page.addInitScript((args) => {
      localStorage.setItem('harness.widget', args.widgetId);
      localStorage.setItem('harness.ctx', 'viewpanel');
      localStorage.setItem('harness.module', 'ztpf_devices');
      localStorage.setItem('harness.id', 'seed-ztp-device-1');
      localStorage.setItem('harness:config:' + args.widgetId, JSON.stringify(args.config));
    }, { widgetId: id, config: config || {} });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForRender(page);
    await page.waitForFunction(() => window.__ztpCy && window.__ztpCy.nodes().length > 0);
  }

  test('mounts and renders the graph with no controller error', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('ztp-automation-graph-root')).toBeVisible();
    // The running scenario fixture -> mode badge "running", device + run-group.
    await expect(page.getByTestId('ztp-ag-mode')).toHaveClass(/\bztp-ag__mode--running\b/);
    // The badge text is the run group's status, not the internal mode name.
    await expect(page.getByTestId('ztp-ag-mode')).toHaveText(/^running$/i);
    await expect(page.getByTestId('ztp-ag-device')).toBeVisible();
    await expect(page.getByTestId('ztp-ag-rungrp')).toHaveText('ztpf-9000000001');
  });

  test('renders the cytoscape canvas (graph is non-empty)', async ({ page }) => {
    await mount(page);
    // Cytoscape inits multiple <canvas> inside #ztp-cy; the first is the
    // renderer. A non-zero box means it drew.
    const canvas = page.locator('#ztp-cy canvas').first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
  });

  test('legend lists the statuses present in the run, in picklist order', async ({ page }) => {
    // Derived from the run now. The old assertion pinned a hardcoded list of
    // five, two of which name values that exist in no picklist ("Added", and
    // "Failed" where the value is "Fail").
    await mount(page);
    const legend = page.getByTestId('ztp-ag-legend');
    await expect(legend).toBeVisible();
    await expect(legend.locator('.ztp-ag__legend-item')).toHaveText(
      ['Input Needed', 'Queued', 'Running', 'Cancel', 'Complete', 'Fail']);
  });

  test('does not show the queued reorder hint in running mode', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('ztp-ag-graph')).toBeVisible();
    expect(await page.locator('.ztp-ag__hint').count()).toBe(0);
  });

  test('tapping a node opens the step detail modal with an Open button', async ({ page }) => {
    // Stub window.open so the "Open" button records the deep-link instead of
    // actually navigating a popup to the (real) platform route -- which the
    // hermetic tier would flag as an un-snapshotted leak.
    await page.addInitScript(() => {
      window.__opened = [];
      window.open = (url, target) => { window.__opened.push([url, target]); return null; };
    });
    await mount(page);
    await expect(page.getByTestId('ztp-ag-graph')).toBeVisible();
    // Cytoscape renders nodes to <canvas>, so there's no DOM node to click.
    // Drive the controller's tap handler through the live cy instance (the
    // controller exposes it as window.__ztpCy) by emitting a 'tap' on the first
    // node -- exactly what a real click dispatches. The handler reads
    // evt.target.data().
    await page.waitForFunction(() => window.__ztpCy && window.__ztpCy.nodes().length > 0);
    await page.evaluate(() => {
      const cy = window.__ztpCy;
      cy.nodes()[0].emit('tap');
    });

    const modal = page.getByTestId('ztp-ag-modal');
    await expect(modal).toBeVisible();
    await expect(page.getByTestId('ztp-ag-modal-title')).toContainText('Step');
    await expect(page.getByTestId('ztp-ag-modal-open')).toBeVisible();

    // Open button opens a new tab to the step's view-panel deep link.
    await page.getByTestId('ztp-ag-modal-open').click();
    const opened = await page.evaluate(() => window.__opened);
    expect(opened).toHaveLength(1);
    expect(opened[0][0]).toContain('/modules/view-panel/ztpf_device_automation_steps/');
    expect(opened[0][1]).toBe('_blank');

    // Backdrop click dismisses.
    await page.getByTestId('ztp-ag-modal-backdrop').click({ position: { x: 5, y: 5 } });
    await expect(modal).toBeHidden();
  });

  test('centers the empty-state message when align=center', async ({ page }) => {
    // Empty steps collection -> state==='empty'; align:center -> the message
    // should be centered like the title, not hugging the left edge.
    await page.route('**/api/3/ztpf_device_automation_steps**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ '@type': 'hydra:Collection', 'hydra:totalItems': 0, 'hydra:member': [] }) }));
    await page.addInitScript((widgetId) => {
      localStorage.setItem('harness.widget', widgetId);
      localStorage.setItem('harness.ctx', 'viewpanel');
      localStorage.setItem('harness.module', 'ztpf_devices');
      localStorage.setItem('harness.id', 'seed-ztp-device-1');
      localStorage.setItem('harness:config:' + widgetId, JSON.stringify({ align: 'center' }));
    }, id);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForRender(page);

    const empty = page.getByTestId('ztp-ag-empty');
    await expect(empty).toBeVisible();
    await expect(empty).toHaveCSS('text-align', 'center');
  });

  // ── Framing (the 1.0.34 regression) ──────────────────────────────────────
  // A long vertical run used to be scaled down by the WIDTH and then CENTRED in
  // an over-tall surface, leaving most of a viewport of dead canvas above the
  // first step. Live on a 22-step run that was pan.y 307 against a 367px
  // viewport -- scrolled to the top you saw nothing but empty canvas.
  test('a vertical run starts at the top of the viewport, not centred', async ({ page }) => {
    await mount(page, { orientation: 'TB', nodeStyle: 'card', graphHeight: 380 });
    const framing = await page.evaluate(() => {
      const cy = window.__ztpCy;
      const inner = document.getElementById('ztp-cy');
      const box = inner.parentElement;
      const ns = cy.nodes().sort((a, b) => (a.data('stepNumber') || 0) - (b.data('stepNumber') || 0));
      return { panY: cy.pan().y, zoom: cy.zoom(), scrollTop: box.scrollTop,
               viewH: box.clientHeight, firstY: ns[0].renderedPosition().y };
    });
    expect(framing.scrollTop).toBe(0);
    // Step 1 is visible without scrolling.
    expect(framing.firstY).toBeLessThan(framing.viewH);
    // And near the top, not floated into the middle by a centred fit.
    expect(framing.panY).toBeLessThan(framing.viewH / 3);
    // Never zoomed out just to squeeze a card into a column we control.
    expect(framing.zoom).toBe(1);
  });

  test('a vertical run of cards gets a column wide enough to hold them', async ({ page }) => {
    await mount(page, { orientation: 'TB', nodeStyle: 'card' });
    const w = await page.evaluate(() => {
      const box = document.getElementById('ztp-cy').parentElement;
      return { box: box.clientWidth, content: window.__ztpCy.elements().boundingBox().w };
    });
    // A card is 196px + 8px of border; the old 220px column could not hold one
    // at 1:1, which is what forced the width-constrained zoom.
    expect(w.box).toBeGreaterThan(w.content);
  });

  // ── Zig-zag ──────────────────────────────────────────────────────────────
  test('zig-zag snakes: odd rows run backwards so steps stay adjacent', async ({ page }) => {
    await mount(page, { orientation: 'GRID', nodeStyle: 'card' });
    const pos = await page.evaluate(() => {
      const cy = window.__ztpCy;
      return cy.nodes()
        .sort((a, b) => (a.data('stepNumber') || 0) - (b.data('stepNumber') || 0))
        .map((n) => ({ s: n.data('stepNumber'), x: Math.round(n.position('x')), y: Math.round(n.position('y')) }));
    });
    const rows = [...new Set(pos.map((p) => p.y))];
    // Consecutive steps are always one stride apart -- a plain row-major grid
    // sent an edge across the whole panel at every row change.
    for (let i = 0; i < pos.length - 1; i++) {
      const dx = Math.abs(pos[i].x - pos[i + 1].x);
      const dy = Math.abs(pos[i].y - pos[i + 1].y);
      expect(dx === 0 || dy === 0).toBe(true);
      expect(dx / 230 + dy / 120).toBeCloseTo(1, 5);
    }
    // If it wrapped at all, the second row must start where the first ended.
    if (rows.length > 1) {
      const firstRow = pos.filter((p) => p.y === rows[0]);
      const secondRowHead = pos.find((p) => p.y === rows[1]);
      expect(secondRowHead.x).toBe(firstRow[firstRow.length - 1].x);
    }
  });

  // ── Icons + badges ───────────────────────────────────────────────────────
  // Nodes are drawn to <canvas>, so there is no DOM element per node. Assert
  // through cytoscape's resolved style instead: background-image is the composed
  // data URI, which is the same thing the renderer paints.
  test('each action-type family gets its own glyph', async ({ page }) => {
    await mount(page);
    const byStep = await page.evaluate(() => {
      const out = {};
      window.__ztpCy.nodes().forEach((n) => {
        out[n.data('stepNumber')] = { icon: n.data('icon'), img: n.style('background-image') };
      });
      return out;
    });
    // The fixture's latest run group spans every family.
    expect(byStep[1].icon).toBe('configdb');   // FortiManager DeviceDB
    expect(byStep[3].icon).toBe('api');        // FortiManager Proxy API
    expect(byStep[4].icon).toBe('cli');        // FortiManager Remote CLI
    expect(byStep[5].icon).toBe('firmware');   // Upgrade Device Firmware
    expect(byStep[6].icon).toBe('analysis');   // ZTPF Diff Step Output
    expect(byStep[7].icon).toBe('control');    // ZTPF Wait for Condition
    // ...and each family actually paints a DIFFERENT image. Keying the icon on
    // category meant every FortiManager step shared one glyph.
    const imgs = [1, 3, 4, 5, 6, 7].map((k) => byStep[k].img);
    expect(new Set(imgs).size).toBe(6);
  });

  test('Input Needed, Fail and Cancelled paint a badge into the glyph', async ({ page }) => {
    await mount(page);
    const byStep = await page.evaluate(() => {
      const out = {};
      window.__ztpCy.nodes().forEach((n) => {
        out[n.data('stepNumber')] = { badge: n.data('badge'), img: n.style('background-image') };
      });
      return out;
    });
    expect(byStep[2].badge).toBe('fail');
    expect(byStep[4].badge).toBe('cancelled');
    expect(byStep[5].badge).toBe('attention');
    expect(byStep[1].badge).toBe('');
    // The badge colour is encoded in the composed data URI, so this proves the
    // badge reached the painted image and not just the node data.
    expect(decodeURIComponent(byStep[2].img)).toContain('#ff0000');
    expect(decodeURIComponent(byStep[4].img)).toContain('#808080');
    expect(decodeURIComponent(byStep[5].img)).toContain('#b1ae06');
    // Two steps in the same family with different badges paint differently.
    expect(byStep[1].img).not.toBe(byStep[2].img);
  });

  test('a completed step shows how long it took, on the node and in the modal', async ({ page }) => {
    await mount(page);
    const byStep = await page.evaluate(() => {
      const out = {};
      window.__ztpCy.nodes().forEach((n) => { out[n.data('stepNumber')] = n.data('label'); });
      return out;
    });
    expect(byStep[1]).toMatch(/\n5s$/);          // Complete, 5s between start and stop
    expect(byStep[6]).not.toMatch(/\n/);         // Running: no duration yet
    await page.evaluate(() => window.__ztpCy.nodes().filter((n) => n.data('stepNumber') === 1)[0].emit('tap'));
    await expect(page.getByTestId('ztp-ag-modal-duration')).toHaveText('5s');
  });

  test('a failed step is terminal: the pulse does not stick to it', async ({ page }) => {
    // isTerminal tested for "Failed" while the picklist value is "Fail", so a
    // failed step never counted as finished -- currentStep() kept returning it
    // and the widget polled a dead run forever.
    await mount(page);
    const cur = await page.evaluate(() => window.__ztpCy.nodes()
      .filter((n) => n.data('isCurrent')).map((n) => n.data('stepNumber')));
    expect(cur).toEqual([6]);   // the Running step, not the Fail at step 2
  });
  // Refresh re-reads now (no waiting for the poll), and the redraw leaves no
  // trace of the previous read: the heartbeat moves to the step that now says
  // Running, every ring takes its new status colour, and the old current step
  // drops the thick ring a stopped pulse leaves behind.
  test('Refresh re-reads the steps and repaints status, colour and heartbeat', async ({ page }) => {
    await mount(page);
    const before = await page.evaluate(() => window.__ztpCy.nodes()
      .filter((n) => n.data('isCurrent')).map((n) => n.data('stepNumber')));
    expect(before).toEqual([6]);

    const advanced = JSON.parse(JSON.stringify(STEPS_FIXTURE));
    for (const m of advanced['hydra:member']) {
      // As the box does it: `status` moves on, queueStatus stays at Running.
      if (m.uuid === 'step-uuid-6') Object.assign(m, { stepDone: true,
        status: Object.assign({}, m.status, { itemValue: 'Complete', color: '#34ca46' }) });
      if (m.uuid === 'step-uuid-7') {
        m.status = Object.assign({}, m.status, { itemValue: 'Running', color: '#07b7f6' });
        m.queueStatus = Object.assign({}, m.queueStatus, { itemValue: 'Running', color: '#07b7f6' });
      }
    }
    let reads = 0;
    await page.unroute('**/api/3/ztpf_device_automation_steps**');
    await page.route('**/api/3/ztpf_device_automation_steps**', (route) => {
      reads++;
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(advanced) });
    });

    await page.getByTestId('ztp-ag-refresh').click();
    await expect.poll(() => reads).toBeGreaterThan(0);
    await page.waitForFunction(() => window.__ztpCy.nodes()
      .filter((n) => n.data('isCurrent')).map((n) => n.data('stepNumber')).join() === '7');

    const byStep = await page.evaluate(() => {
      const out = {};
      window.__ztpCy.nodes().forEach((n) => {
        out[n.data('stepNumber')] = { status: n.data('status'), ring: n.style('border-color'),
          width: parseFloat(n.style('border-width')), current: n.hasClass('current') };
      });
      return out;
    });
    expect(byStep[6]).toMatchObject({ status: 'Complete', ring: 'rgb(52,202,70)', current: false });
    expect(byStep[6].width).toBe(4);   // base ring: no width left over from the pulse
    expect(byStep[7]).toMatchObject({ status: 'Running', ring: 'rgb(7,183,246)', current: true });
    await expect(page.getByTestId('ztp-ag-refresh')).toBeEnabled();
  });
});
