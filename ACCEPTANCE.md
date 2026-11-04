# Acceptance log

One log for every delivery gate in [Helm-Canvas-Specification-v2.md](Helm-Canvas-Specification-v2.md). A gate stays open until it has been observed.

## Stage 0: Prove the canvas host

**Status: passed (2026-11-03).** Automated checks pass and all eight steps of the VS Code desktop exit test passed.

| Checklist item | Status |
| --- | --- |
| Read repository instructions and conventions | Done. New repository; no existing extension or test conventions. Host conventions taken from the SDK bundled with VS Code (`docs/extensions.md`, `canvas.d.ts`). |
| Register a project-local canvas and record versions | Passed. Copilot discovered the canvas from `.github/extensions/helm-architecture/`; versions below. |
| Instance-scoped loopback server, bundled fixture image, action updates revision | Passed in automated tests, a headless Edge check of the real panel, and the host (exit test steps 4–5). |
| Offline WASM render with Helm, Python and system Graphviz absent | Passed |
| Exit test in VS Code desktop | Passed (2026-11-03), all 8 steps |

### Versions

| Component | Version | Source |
| --- | --- | --- |
| VS Code desktop | 1.144.1 (commit 261c84cb1e), x64 | `code --version` |
| Copilot SDK | Bundled with VS Code: `copilot-sdk-win32-x64`, SDK protocol version 3 | `sdkProtocolVersion.d.ts`. The bundle reports `COPILOT_CLI_VERSION = "0.0.0-dev"`, so it carries no release number. |
| Node.js in the extension host | v24.22.1, win32-x64 | Panel Environment section, 2026-11-03 |
| Copilot SDK path in the host | `...\Microsoft VS Code\261c84cb1e\resources\app\node_modules.asar.unpacked\@github\copilot-sdk-win32-x64\copilot-sdk` | Panel Environment section |
| Node.js for development and tests | v24.13.0 | `node --version` |
| `@viz-js/viz` | 3.31.0 (exact pin, lockfile committed) | `package-lock.json` |
| Graphviz in Viz.js | 16.1.0 | Reported by the renderer |
| Helm | v4.3.1+gc0d08d0 (Go 1.27.2), installed 2026-11-03 with winget | `helm version`. Used only to render fixtures (agent side); never by the extension or `npm test`. |

Package size: 35,739 bytes without `node_modules`, 5,030,768 bytes with them.

### Automated results (2026-11-03)

| Gate | Command | Expected | Actual |
| --- | --- | --- | --- |
| Unit and contract | `npm test` | All pass | 17 of 17 passed |
| SDK entry points | Imported the VS Code-bundled `copilot-sdk/extension.js` and passed the canvas options to its `createCanvas` | Exports `joinSession` and `createCanvas`; declaration accepted | Passed. The declaration carries one canvas and the `proof_render` action with its schema. `joinSession` needs the live host and is covered by the exit test. |
| Offline render | `npm run proof:offline` | SVG written with empty PATH and a network guard | Passed. Helm, Python, Python 3 and `dot` were all unreachable; 0 network attempts; 1,347-byte SVG with no safety problems |
| Standalone SVG | Opened `test-results/stage0/offline-icon.svg` in headless Edge with DNS and proxy disabled | Icon, kind and label display | Passed, checked by eye |
| Panel in a browser | Headless Edge against a real instance, before and after `proof_render` | Fixture shows; revision 0 → 1 without reload; diagram appears | Passed in light and dark themes. Found and fixed an empty image showing in the idle state. |
| Missing renderer assets | `npm test` | Canvas opens with `RENDERER_ASSETS_MISSING` and an `npm ci` hint | Passed |
| Close and reopen | `npm test` | Server refuses connections, render worker stopped, reopen gets a new port at revision 0 | Passed |

### Exit test: VS Code desktop

1. In VS Code settings, turn on `chat.canvases.enabled`.
2. **File → Open Folder** and choose `D:\MS\proj\sys-drawer\helm-architecture`. Don't open `D:\MS\proj\canvas-sys` in the same window, because it declares a canvas with the same ID.
3. Start a new local Copilot chat session and send one message (for example `hi`) so the session starts.
4. Ask: `Open the Helm Architecture canvas.`
   Expected: the panel shows "Waiting for a render", revision 0. Write down the **Server port**.
5. Ask: `Run the proof_render action on the Helm Architecture canvas with the label host-check.`
   Expected: revision 1 and a Deployment icon labelled `host-check`, with no reload.
6. Expand **Environment** in the panel and record the Node.js version and SDK path below.
7. Close the canvas tab. In a terminal, run (with your port):
   `curl.exe -sS -m 3 http://127.0.0.1:<PORT>/`
   Expected: `Failed to connect`.
8. Reopen the canvas (repeat step 4).
   Expected: revision 0 with a different port.

| Date | VS Code | Extension-host Node.js | Steps passed | Notes |
| --- | --- | --- | --- | --- |
| 2026-11-03 | 1.144.1 (261c84cb1e) | v24.22.1 | 1–8 | Panel showed revision 1, Deployment icon labelled `host-check`, server port 62100, Viz.js 3.31.0 / Graphviz 16.1.0, working directory `D:\MS\proj\sys-drawer\helm-architecture`. After closing the tab, `curl` to port 62100 failed to connect; reopening showed revision 0 on a new port, so the first server and its jobs stopped. |

If step 7 still connects and step 8 shows the same port, the host hid the tab without closing the instance. Record that as a finding, because the "first server stopped" check would need a different trigger.

### Findings for later stages

- **Graphviz label escapes.** `\N`, `\G` and `\E` expand to the node, graph and edge names even inside HTML-like labels, and XML entities don't prevent it. Doubling every backslash does. All chart text must go through `escapeHtmlLabel`. Covered by a test.
- **Graphviz output encoding.** Characters such as `-` come out as `&#45;`, so tests decode text before comparing it.
- **Raw Graphviz SVG.** It contains an XML prolog, a DOCTYPE with an external DTD URL, and comments that echo source names. `assembleSvg` strips all three.
- **Image placeholders.** Viz.js emits `<image xlink:href="icon:Kind">` sized from the `images` option (48 px becomes 36 pt). `assembleSvg` swaps each one for a `<use>` of a bundled `<symbol>`, so published files have no external references.
- **Closing the server.** `server.close()` waits on the panel's keep-alive polling connections; `closeAllConnections()` is required.
- **stdout belongs to the SDK.** Extensions talk to Copilot over stdio JSON-RPC, so the extension must never write to stdout.
- **Placeholder icons.** The stage 0 Deployment and generic icons are original placeholder art. Stage 2 curates the real Kubernetes icon set and records each icon's origin and license.

## Stage 1: Ingest manifests and provenance

**Status: passed (2026-11-03).** Automated checks pass and all nine manual checks passed.

| Checklist item | Status |
| --- | --- |
| Pre-rendered staging/prod fixtures, a small source chart with a vendored subchart, the agent-side commands, malformed and broken-selector variants, a dummy secret sentinel | Done. `test/fixtures/`; commands in `test/fixtures/README.md`. Rendered with Helm v4.3.1, and `npm run fixtures:check` matches the committed bytes. Also a missing-Secret variant and hand-written edge cases. |
| Path-only input, versioned contract validation, manifest path relative to the contract, exact-byte digest, receiver-assigned IDs and timestamps; provenance paths never opened | Done. `lib/paths.mjs`, `lib/contract.mjs`, `lib/strict-json.mjs`, `lib/ingest.mjs`. |
| Multi-document YAML and Lists, namespace normalization, cluster-scoped resources, stable IDs, template provenance | Done. `lib/manifests.mjs` (runs in a worker), `lib/kubernetes.mjs`. |
| Structured diagnostics for invalid YAML, unreadable inputs and limits; panel shows producer, mode and snapshot time; no payload or sentinel in output, responses or logs | Done. Panel checked in headless Edge in ready and failed states. |
| **Exit test** (adapter level, Helm absent) | Passed: automated (`npm run test:no-helm`) and manual checks 1–9 (2026-11-03). |

### Versions

| Component | Version | Source |
| --- | --- | --- |
| `yaml` | 2.9.1 (exact pin, published 2026-09-11, ISC, no dependencies) | `package-lock.json` |
| Contract schema | 1 | `lib/contract.mjs` |
| Built-in scope map | 1 | `lib/kubernetes.mjs` |

Package size: 5,792,799 bytes with `node_modules` (stage 0: 5,030,768).

### Automated results (2026-11-03)

| Gate | Command | Expected | Actual |
| --- | --- | --- | --- |
| All tests, Helm reachable | `npm test` | All pass | 41 passed, 1 skipped (the Helm-absence check runs only under `test:no-helm`) |
| All tests, Helm unreachable | `npm run test:no-helm` | All pass; `helm` cannot start | 42 of 42 passed |
| Fixtures match Helm | `npm run fixtures:check` | 4 Helm cases and 6 variant contracts match | Passed |
| Staging and prod through contract paths | `stage1.test.mjs` | Staging 4 resources, prod 5; Ingress is the only prod-only one; digests match the committed bytes | Passed |
| Snapshot after deleting inputs | `stage1.test.mjs` | Digest, resources and panel state still available | Passed |
| Rejections | `stage1.test.mjs` | Missing file; path escapes (`..`, absolute, drive-relative, UNC, URL, junction); digest mismatch; malformed YAML; duplicate identity; oversize contract or manifest; alias bomb; too many documents or resources; parse timeout | Each returns its own code, installs no snapshot and stays under 4 KiB |
| Sentinel | `stage1.test.mjs` | Absent (raw and base64) from responses, snapshots, `state.json`, stdout and stderr | Passed. Deliberately leaking annotations made this test fail, so it does detect a leak. |
| Offline renderer still works | `npm run proof:offline` | Passed | Passed |

### Findings for later stages

- **YAML version.** Kubernetes parses manifests with YAML 1.1 rules, where `y`, `yes` and `on` are booleans and dates are timestamps. In 1.1 mode the `yaml` package even turned the key `y` into `true`. Ingestion uses YAML 1.2 core, so these stay strings, and label and selector values are compared as text.
- **Line endings.** `core.autocrlf` is `true` on this machine. Without `.gitattributes`, a checkout could rewrite the fixture manifests with CRLF and break every recorded digest.
- **Workers inherit Node flags.** A worker started from `node --input-type=module -e` fails with `ERR_INPUT_TYPE_NOT_ALLOWED`. The extension loads from a file so it is unaffected, but scripts that drive it must be files, not `-e` snippets.
- **Pod labels.** Only label keys that some Service selector in the same namespace uses are retained, as the graph contract requires. The fixture's `tier: web` label is dropped.
- **Dangling references** (missing-Secret variant) are kept in the projection. Stage 2 turns them into diagnostics and draws no edge.
- **Multi-root workspaces.** Each instance uses the session's working directory as its workspace root. Choosing a root in a multi-root workspace waits for the submit action in stage 3.

### Exit test: your checks

Run these from the repository root in PowerShell and compare with **Expected**.

| # | Command | Expected |
| --- | --- | --- |
| 1 | `npm run test:no-helm` | `pass 42`, `fail 0` |
| 2 | `npm run ingest -- test/fixtures/rendered/staging/contract.json --resources` | `"ok": true` and 4 resources |
| 3 | `npm run ingest -- test/fixtures/rendered/prod/contract.json --resources` | `"ok": true` and 5 resources, including `k8s/networking.k8s.io/Ingress/namespaced/shop/checkout` |
| 4 | `npm run ingest -- test/fixtures/variants/digest-mismatch/contract.json` | `MANIFEST_DIGEST_MISMATCH` |
| 5 | `npm run ingest -- test/fixtures/variants/path-escape/contract.json` | `PATH_OUTSIDE_WORKSPACE` |
| 6 | `npm run ingest -- test/fixtures/variants/malformed/contract.json` | `YAML_PARSE_FAILED` at document 2, line 19 |
| 7 | `npm run ingest -- test/fixtures/rendered/prod/contract.json test/fixtures/variants/malformed/contract.json \| Select-String SENTINEL` | No output |
| 8 | `npm run ingest -- test/fixtures/rendered/prod/contract.json test/fixtures/variants/malformed/contract.json --panel`, then open the printed URL | Failed status, the revision 1 snapshot labelled as the last successful one, problems listed with line numbers |
| 9 | `npm run fixtures:check` | 10 `match` lines |

| Date | Steps passed | Notes |
| --- | --- | --- |
| 2026-11-03 | 1–9 | Run in PowerShell on Windows. Step 8: the panel showed the failed status, the revision 1 prod snapshot labelled as the last successful one, 5 resources, and two YAML problems at document 2, line 19. The first attempt at step 8 piped through `Select-String` because of an ambiguous instruction; the rerun with the exact command passed. |

## Stage 2: Build the graph and render an image

**Status: passed (2026-11-03).** Automated checks, my visual review and your checks 1–9 passed.

| Checklist item | Status |
| --- | --- |
| Resource, relationship and evidence contracts; deterministic ordering, stable IDs, icon fallback | Done. `lib/graph.mjs`. Edge ID is the canonical JSON of `[from, type, to]`; repeated references merge into one edge with sorted evidence. |
| Named Ingress backends (including default backends), namespace-scoped Service selectors, explicit ConfigMap, Secret and PVC references, CronJob pod-template path | Done. Covered by `rendered/*` and `variants/graph`. |
| Isolated resources kept; unresolved references, selectorless Services and hooks distinguished | Done. `MISSING_TARGET` (warning), `SELECTOR_UNMATCHED`, `SELECTORLESS_SERVICE`, `RESOURCE_BACKEND` (info); hooks in their own group. |
| SVG, legend and text outline from one filtered graph; provenance through filtering; fragment IDs, finite coordinates, icon fallback, deterministic export | Done. `lib/view.mjs`, `lib/diagram.mjs`, full allowlist in `lib/svg-safety.mjs`; accepted reference `test/reference/prod.svg`. |
| **Visual gate** | Passed: my review and yours (420 px, light and dark, Markdown preview). |
| **Exit test** | Passed: automated, and your checks 1–9 (2026-11-03). |

### Icons

26 icons from the Kubernetes community icon set ([kubernetes/community](https://github.com/kubernetes/community/tree/a222663ef579405457f78f9fe3c077894565a918/icons/svg/resources/unlabeled), commit `a222663`, the latest change to that folder, 2022-05-15). The icon folder has no license of its own, so the repository's Apache License 2.0 applies. Its text is bundled as `assets/icons/LICENSE-kubernetes-community.txt`. `scripts/import-k8s-icons.mjs` reduces each file to plain drawing elements: it removes editor metadata, ids and text styling, and turns styles into attributes. Each registry entry records the source file and that modification. Custom and unknown kinds use the original `generic` icon. The stage 0 placeholder Deployment icon was removed.

### Versions

| Component | Version | Source |
| --- | --- | --- |
| `@playwright/test` | 1.64.1 (root dev dependency, exact pin, published 2026-10-14) | `package-lock.json` (root) |
| Browser for visual tests | Installed Microsoft Edge (`channel: "msedge"`); no browser download | `playwright.config.mjs` |
| Kubernetes icons | kubernetes/community `a222663` | `assets/icons/registry.json` |

Package size: 5,927,333 bytes with `node_modules` (stage 1: 5,792,799); 244,089 bytes without.

### Automated results (2026-11-03)

| Gate | Command | Expected | Actual |
| --- | --- | --- | --- |
| All unit and contract tests, Helm unreachable | `npm run test:no-helm` | All pass | 60 of 60 |
| Release fixture graphs | `stage2.test.mjs` | Staging 4/2; prod 5/3 with exact evidence; broken selector 5/2 plus `SELECTOR_UNMATCHED`; missing Secret 4/2 plus `MISSING_TARGET` naming the Secret and `/spec/template/spec/containers/0/envFrom/0/secretRef/name` | Passed |
| Relationship rules | `stage2.test.mjs` (`variants/graph`) | Multiple matches, partial match, wrong namespace, unknown kind, missing targets, merged evidence, default backend, CronJob | Exact edges, pointers and diagnostics as listed in the test |
| Image and outline agree | `stage2.test.mjs` | SVG node titles = outline IDs = visible nodes | Passed |
| Hiding Secret in prod | `stage2.test.mjs` | 4 nodes, 2 edges; 1 node and 1 edge hidden; full graph kept | Passed |
| Deterministic export | `stage2.test.mjs` | Same snapshot and view give the same bytes, equal to `test/reference/prod.svg` | Passed |
| SVG safety | `stage2.test.mjs` | Allowlist, unique IDs, resolved `#` references, finite numbers; every icon passes | Passed |
| Visual (Edge) | `npm run test:visual` | Standalone SVG offline with all 5 icons resolved; panel at 420 px light and dark; wide diagram fits and scrolls at native size; live update without reload | 5 of 5 |
| Mutation check | Changed "all selector labels" to "any" | Tests fail | The partial-match DaemonSet appeared and the test failed |
| Offline renderer, fixtures | `npm run proof:offline`, `npm run fixtures:check` | Pass; 11 matches | Passed; 11 matches |

### Visual review (mine, 2026-11-03)

Reference screenshots in `test/visual/screenshots/` (`*-win32.png`). At 420 px the prod diagram fits without shrinking (scale 1.0). Ingress → Service → Deployment reads top to bottom with solid arrows; the Secret is below on a dashed arrow, and the isolated ConfigMap sits beside the Ingress. No clipped names, overlapping labels or connectors through unrelated resources. Relationship types differ by line style and text label, not only colour. In dark mode the diagram keeps its white card (the same bytes that will be published) and the legend lines stay visible.

### Findings for later stages

- **Wide diagrams.** Many unconnected resources sit side by side (see `variants/kinds`), which makes the image wide. At 420 px it shrinks to fit; the native-size button scrolls inside the frame. Stage 3's `set_view` (hide kinds, `LR` direction) is the first remedy; wrapping isolated resources into rows is a possible later improvement.
- **Fonts.** Graphviz estimates text width from Arial metrics, and viewers draw with their own Arial. Reference screenshots are therefore per platform (`{platform}` in the file name).
- **Edge can't screenshot a bare SVG document.** A full-page screenshot of a `file://…svg` timed out. The test displays the SVG through `<img>`, which is also how GitHub Markdown shows it.
- **ID scoping.** Every fragment ID in a diagram gets the prefix `hc-<first 8 hex of the layout input's SHA-256>-`, so two diagrams inlined in one page cannot collide, and the bytes stay deterministic.

### Exit test: your checks

| # | Command or step | Expected |
| --- | --- | --- |
| 1 | `npm install`, then `npm run test:no-helm` | `pass 60`, `fail 0` |
| 2 | `npm run test:visual` | `5 passed` |
| 3 | `npm run ingest -- test/fixtures/rendered/prod/contract.json --graph` | 3 relationships: routes_to, selects_pods, uses_secret; 0 diagnostics |
| 4 | `npm run ingest -- test/fixtures/rendered/prod-broken-selector/contract.json --graph` | 2 relationships; `INFO SELECTOR_UNMATCHED` mentioning `app=checkout-wrong` |
| 5 | `npm run ingest -- test/fixtures/rendered/prod-missing-secret/contract.json --graph` | 2 relationships; `WARNING MISSING_TARGET` for Secret checkout at `/spec/template/spec/containers/0/envFrom/0/secretRef/name` |
| 6 | `npm run ingest -- test/fixtures/rendered/prod/contract.json --hide Secret` | `"hidden": { "nodes": 1, "edges": 1 }`, counts still 5 nodes and 3 edges |
| 7 | `npm run ingest -- test/fixtures/rendered/prod/contract.json --panel`, open the URL in Edge, press F12, then Ctrl+Shift+M and set the width to 420. Switch themes with Ctrl+Shift+P → "Emulate CSS prefers-color-scheme: dark" (and "light"). The panel has no theme switch of its own; it follows the browser, or VS Code's theme in the host. | Diagram readable without zooming in both modes: Ingress → Service → Deployment, all labels legible. In dark mode the diagram keeps its white card. The outline lists the same 5 resources. |
| 8 | Open `test-results/stage2/preview.md` in VS Code and press Ctrl+Shift+V (written by step 2) | The diagram displays with all icons |
| 9 | Optional: open `test-results/stage2/prod.svg` with the network off (airplane mode) | Icons still display |

| Date | Steps passed | Notes |
| --- | --- | --- |
| 2026-11-03 | 1–9 | Run on Windows with Edge. Step 7 used DevTools device mode at 420 px and the prefers-color-scheme emulation for light and dark; the first instructions lacked the theme switch and were corrected. |
