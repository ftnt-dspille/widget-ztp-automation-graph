# ZTP Automation Step Graph Widget

FortiSOAR View Panel widget for `ztpf_devices`. Renders a Cytoscape.js
directed node graph of the device's `ztpf_device_automation_steps` (latest
run-group), ordered by step number, with live status polling and
click-to-deep-link nodes.

## Files

```
widget/
  info.json                    – widget manifest (name + version)
  edit.html / edit.controller.js
  view.html / view.controller.js
  widgetAssets/
    css/ztpGraph.css
    js/ztpGraph.ts             – typed logic module (compiled to ztpGraph.js)
    js/graph-bundle.js         – vendored cytoscape + cytoscape-dagre + dagre,
                                  bundled into ONE file (see gotcha below)
tests/                         – jest + jsdom + angular-mocks
jest.config.js
tsconfig.json
```

## Key gotcha: vendored libs must be one bundle

SOAR auto-injects `widgetAssets` JS in arrival order (not document order) and
its app shell is an AMD/RequireJS environment. Loose UMD vendor files call an
anonymous `define()` and are rejected ("Can only have one anonymous define
call per script file"), so `window.cytoscape` never attaches and the widget
fails with "Cytoscape failed to load." `graph-bundle.js` works around this by
concatenating prelude (forces the UMD global branch by unsetting `define`) +
dagre + cytoscape + cytoscape-dagre + postlude into a single file, so load
order is intrinsic. Do not split it back into separate files.

## Data model

- Status field is the step's `status` picklist; `queueStatus` is the queue
  position and stays at Running after a step finishes, so it is read only when
  `status` is absent. The run group's `ztpfRunning` flag is also left set after
  a run ends, so a finished group status (Complete/Fail/...) wins over it. The
  device's embedded
  `ztpfArtifact.steps[].ztpf_status` is stale — always fetch canonical step
  records via `GET /api/3/ztpf_device_automation_steps?ztpfDevices=<id>`.
- Node icon is chosen from `triggerKey` (FortiManager, Playbook, ...).
- While a run is queued (not yet running), nodes are drag-to-reorder.

## Testing

- **Unit (jest)** — `tests/*.test.js`. Self-contained; `npx jest` or via the
  devkit `make test-unit WIDGET=ztpAutomationGraph`.
- **E2E (Playwright)** — lives in the devkit (`fsr-widget-devkit`), not this
  repo; this widget is cloned into `widgets-src/ztpAutomationGraph/` there.

## Packaging / release

`npm run package` produces `dist/ztpAutomationGraph-<version>.tgz`. Bumping
`widget/info.json`'s `version` on `develop` triggers `.github/workflows/release.yml`,
which tests, packages, tags `vX.Y.Z`, and publishes a GitHub Release with the
`.tgz` attached (plus a version-agnostic `-latest.tgz` copy).
