'use strict';
// End-to-end test — boots the widget in the harness (headless Chromium) and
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

const HARNESS = 'http://localhost:14401';
const STEPS_FIXTURE = JSON.parse(fs.readFileSync(path.resolve(
  __dirname, '../../widget/widgetAssets/fixtures/api3/ztpf_device_automation_steps.json'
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

  async function mount(page) {
    // Serve the canonical step-records collection from the fixture (the harness
    // has no route for filtered collection GETs; without this the request 599s
    // a HERMETIC-MISS and the run fails in globalTeardown).
    await page.route('**/api/3/ztpf_device_automation_steps**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STEPS_FIXTURE) }));
    await page.addInitScript((widgetId) => {
      localStorage.setItem('harness.widget', widgetId);
      localStorage.setItem('harness.ctx', 'viewpanel');
      localStorage.setItem('harness.module', 'ztpf_devices');
      localStorage.setItem('harness.id', 'seed-ztp-device-1');
      localStorage.setItem('harness:config:' + widgetId, JSON.stringify({}));
    }, id);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForRender(page);
  }

  test('mounts and renders the graph with no controller error', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('ztp-automation-graph-root')).toBeVisible();
    // The running scenario fixture -> mode badge "running", device + run-group.
    await expect(page.getByTestId('ztp-ag-mode')).toHaveClass(/\bztp-ag__mode--running\b/);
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

  test('renders the status legend with all 5 queue statuses', async ({ page }) => {
    await mount(page);
    const legend = page.getByTestId('ztp-ag-legend');
    await expect(legend).toBeVisible();
    await expect(legend.locator('.ztp-ag__legend-item')).toHaveCount(5);
  });

  test('does not show the queued reorder hint in running mode', async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId('ztp-ag-graph')).toBeVisible();
    expect(await page.locator('.ztp-ag__hint').count()).toBe(0);
  });

  test('tapping a node opens the step detail modal with an Open button', async ({ page }) => {
    // Stub window.open so the "Open" button records the deep-link instead of
    // actually navigating a popup to the (real) platform route — which the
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
    // node — exactly what a real click dispatches. The handler reads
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
});
