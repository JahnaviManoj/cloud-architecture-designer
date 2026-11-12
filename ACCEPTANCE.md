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

## Stage 3: Connect the panel and agent

**Status: passed (2026-11-04).** Automated checks pass, and your checks 1–5 and the VS Code exit test (6–10) passed.

Decisions (2026-11-03):
- **1a.** The companion agent instructions are in `.github/copilot-instructions.md`, and the action descriptions carry the same workflow.
- **2a.** The workspace root is the session's working directory. The host does not list workspace folders, so the root cannot be chosen when the canvas opens. See the findings below.

| Checklist item | Status |
| --- | --- |
| Snapshot provenance, copyable refresh prompt, status, image, searchable outline, selected-resource inspection | Done. The panel has View, Outline (with search) and Selected sections. The refresh prompt is built from provenance, and the panel never starts agent turns. |
| `submit_manifests`, `inspect_graph`, `set_view`; path-only submit with bounded response; report files for oversized details; UI and agent through the same handlers | Done. `lib/canvas.mjs` registers the actions; `CanvasInstance.handleAction` serves both Copilot and the panel's `POST actions/<name>`; report files are written by `lib/reports.mjs`. |
| Render IDs and revisions; stale mutations rejected; an older render never replaces the newest request | Done. `STALE_REVISION`, `STALE_RENDER`, `STALE_CURSOR`, `UNKNOWN_SNAPSHOT`, `UNKNOWN_ID`, `NOT_READY`, `SUPERSEDED`. View changes are serialized and re-checked at commit. |
| Last good image kept with its source revision after a failure; concurrent instances isolated; cleanup on close | Done (automated). |
| **Exit test** | Passed: your checks 6–10 in VS Code desktop (2026-11-04). |

### Actions

| Action | Input | Returns | Size bound |
| --- | --- | --- | --- |
| `submit_manifests` | `{contractPath}` | `renderId`, `revision`, profile, verified digest, counts, hidden counts, up to 10 diagnostics, plus `detailsPath` when there are more | 4 KiB |
| `inspect_graph` | `{renderId, id?, cursor?}` | Without `id`: one outline page of up to 25 entries in display order (each resource followed by the relationships it starts), visible and hidden totals, `nextCursor`. With `id`: the resource or relationship detail with evidence pointers, `visible`, and `selected` | 16 KiB. Up to 25 relationships, evidence entries and attribute entries; otherwise `detailsPath` |
| `set_view` | `{expectedRevision, changes: {groupBy?, direction?, hiddenKinds?}}` | `changed`, `view`, visible and hidden totals, `svgSha256` | small |
| `proof_render` | `{label?}` | Temporary; its description tells the agent not to use it. Removed in stage 4 | small |

Panel-only actions: `inspect_graph`, `set_view` and `clear_selection`. The panel cannot call `submit_manifests` or `proof_render`.

### Versions

No new dependencies. The package is 5,986,354 bytes with `node_modules` (stage 2: 5,927,333) and 303,110 bytes without.

### Automated results (2026-11-03)

| Gate | Command | Expected | Actual |
| --- | --- | --- | --- |
| All unit and contract tests, Helm unreachable | `npm run test:no-helm` | All pass | 82 of 82 (stage 3 adds 22) |
| Action schemas | `stage3.test.mjs` | Exact required fields, `additionalProperties: false` at every level, no instance field, workflow described | Passed |
| Path-only submit | `stage3.test.mjs` | Response under 4 KiB with no SVG, resources or provenance; rejected inputs leave the active render unchanged | Passed |
| Exit-test equivalent | `stage3.test.mjs` | `inspect_graph` on the Service and its edge returns `app=checkout` at `/spec/selector/app` and `/spec/template/metadata/labels/app`; the panel's selection holds the same evidence | Passed |
| Paging and cursors | `stage3.test.mjs` | 92 entries over 4 pages, each exactly once; a tampered cursor gives `INVALID_INPUT`; a cursor from an older revision gives `STALE_CURSOR` | Passed |
| View rules | `stage3.test.mjs` | Hide Secret: same render ID, revision 2, 4/2 visible, 1/1 hidden; identical change is a no-op; the next submission keeps the view; stale, invalid and not-ready changes are rejected; of two racing changes one wins | Passed |
| Overlap and recovery | `stage3.test.mjs` | Older submit `SUPERSEDED`; a submit during a view change wins and image and view agree; after a failure the image stays at its revision and remains inspectable; view changes are blocked until a good submit | Passed |
| Report files | `stage3.test.mjs` | 15 diagnostics: 10 inline plus `detailsPath` with all 15; failure report; Service selecting 40 Deployments on 13 labels with 200-character names stays under 16 KiB per response, with the complete detail in the file; directory deleted on close; nothing written through a junction that leaves the workspace | Passed |
| Panel POST security | `stage3.test.mjs` | Same response as the agent; refused: missing or foreign Origin, `localhost` alias, cross-site fetch, non-JSON type, panel submit or proof, unknown action, more than 16 KiB, duplicate keys, wrong Host, wrong token, OPTIONS preflight | Passed |
| Isolation | `stage3.test.mjs` | A view change and selection in one instance do not touch the other; closing one stops its server and workers, and the other keeps serving | Passed |
| Sentinel | `stage3.test.mjs` | Absent from every action response, `state.json`, the SVG and report files | Passed |
| UTF-16 manifest | `stage3.test.mjs` | Rejected, and the message names the Windows PowerShell cause and the `cmd /c` fix; a UTF-8 BOM is accepted | Passed |
| Visual and panel (Edge) | `npm run test:visual` | Stage 2 checks, plus search, click-to-inspect with pointers, view controls, a Copilot view change and inspection showing without reload, keyboard use, the refresh prompt, and 420 px screenshots of the new sections in light and dark | 14 of 14 |
| Mutation checks | Removed the Origin check; removed the stale-revision check | Tests fail | 1 and 2 tests failed, respectively |
| Offline renderer, fixtures | `npm run proof:offline`, `npm run fixtures:check` | Pass; 11 matches | Passed; 11 matches |

### Visual review (mine, 2026-11-03)

The diagram section is unchanged apart from the outline, which moved into its own section; the stage 2 reference screenshots were re-accepted for that reason only. The new View, Outline and Selected sections fit 420 px without horizontal scroll in light and dark. Selected entries are highlighted in both places they appear, and pointers are set in monospace.

### Findings for later stages

- **Multi-root workspaces (decision 2a).** The root is the session's working directory, shown in the panel under Environment. In a multi-root workspace, a contract in another folder is refused with `PATH_OUTSIDE_WORKSPACE`. A folder picker needs the host to list workspace folders.
- **Windows PowerShell re-encodes redirected output.** `helm template … > file` in Windows PowerShell 5.1 writes UTF-16 by default, or UTF-8 with a BOM under some settings. `cmd /c "helm template … > file"` reproduced the committed prod fixture byte for byte (`33ca12bc…`). The instructions, the submit description and the UTF-16 error message all point to `cmd /c`.
- **Selection is held by the instance.** Inspecting an element by `id` selects it, whether the agent or the panel asked, so the panel shows what the agent looked at. Hiding the selected element's kind, or a refresh that removes it, clears the selection.
- **The panel cannot submit.** Refreshing is an agent request; the panel offers a copyable prompt instead.
- **`proof_render` stays registered** until stage 4, as the specification allows. Its description tells the agent not to use it for charts.

### Exit test: your checks

Run 1–5 in a PowerShell terminal at the repository root. Run 6–10 in VS Code desktop.

| # | Command or step | Expected |
| --- | --- | --- |
| 1 | `npm run test:no-helm` | `pass 82`, `fail 0` |
| 2 | `npm run test:visual` | `14 passed` |
| 3 | `npm run ingest -- test/fixtures/rendered/prod/contract.json --hide Secret --inspect k8s/core/Service/namespaced/shop/checkout` | `set_view` shows `"revision": 2` and `"hidden": { "nodes": 1, "edges": 1, … }`. `inspect_graph` shows `"matchLabels": { "app": "checkout" }` with `"pointer": "/spec/selector"` and an outgoing `selects Pods` to the Deployment |
| 4 | `npm run ingest -- test/fixtures/rendered/prod/contract.json --panel`, then open the printed URL in Edge. In the Outline, type `fixture` in Search, then clear it. Click **Service checkout**, then **selects Pods → Deployment checkout**. Under View, choose Direction **Left to right**, then tick **Secret (1)**. Click **Copy prompt**. | Search shows "1 of 5 resources match." Selected shows `app = checkout` at `/spec/selector/app`, then evidence with `/spec/selector/app` and `/spec/template/metadata/labels/app`. The diagram redraws left to right at revision 2. After ticking Secret: revision 3, "1 resources and 1 relationships hidden", and no Secret in the outline. Copy says "Copied." (or "Selected. Press Ctrl+C") |
| 5 | Leave step 4 running. In a second PowerShell window: `curl.exe -i -X POST -H "Content-Type: application/json" -d "{}" <panel URL>actions/set_view` (paste the URL from step 4, keeping its trailing `/`) | `HTTP/1.1 403 Forbidden`: a request without the panel's Origin is refused. Press Ctrl+C in the first window afterwards |
| 6 | Quit VS Code completely and start it again, so its terminals see Helm. Open this folder. In the VS Code terminal run `helm version --short`. | `v4.3.1+gc0d08d0` |
| 7 | Open a new local Copilot chat with canvases enabled, as in stage 0, and open the Helm Architecture canvas. Ask: *Render the checkout chart in test/fixtures/source with prod values and submit it to the Helm Architecture canvas.* Approve the terminal commands Copilot proposes. | Copilot creates a new `.cache/helm-architecture/<name>/` directory, runs `helm template` (through `cmd /c`), writes `contract.json` last and calls `submit_manifests`. The panel shows revision 1, checkout / prod, 5 resources and 3 relationships. Snapshot → Manifest SHA-256 is `33ca12bcbfd6765a7cc50c0a5b77a8ef810cc4d23c08ba1aae1c5e6d642136cb` |
| 8 | Ask: *Why does the checkout Service connect to the Deployment?* | Copilot calls `inspect_graph`. Its answer cites selector `app=checkout` at `/spec/selector/app` and the pod label `app=checkout` at `/spec/template/metadata/labels/app`. The panel's Selected section shows the element Copilot inspected, with the same values and pointers |
| 9 | Ask: *Don't group the diagram by namespace, and lay it out left to right.* | Copilot calls `set_view`. Without reopening the canvas, the panel shows revision 2, View shows Group by **Nothing** and Direction **Left to right**, and the render ID in Snapshot is unchanged |
| 10 | In the panel, tick **Secret** under Hide kinds (revision 3). Then ask Copilot: *Show all kinds again.* | Copilot calls `set_view` with `hiddenKinds: []`. If it sends revision 2 it gets `STALE_REVISION`, reads the current revision and retries. The panel ends one revision higher with the Secret visible |

| Date | Steps passed | Notes |
| --- | --- | --- |
| 2026-11-04 | 1–10 | Run on Windows: steps 1–5 in PowerShell and Edge, steps 6–10 in VS Code desktop with a live Copilot session. You reported that every step behaved as expected, including Copilot rendering the chart, submitting it, explaining the Service → Deployment edge with its pointers, and changing the view without reopening the canvas. |

## Stage 4: Compare snapshots and publish

**Status: passed (2026-11-04).** Automated checks pass, and your checks 1–5 and the VS Code exit test (6–11) passed.

Decisions (2026-11-04):
- **1a.** The chart-fix exercise runs on a temporary git branch, and the edit is discarded afterwards, so the committed broken-selector fixture stays intact.
- **2a.** `docs/architecture.md` is committed with one `checkout-prod` marker pair. A published `docs/diagrams/checkout-prod.svg` is meant to be committed with it.

| Checklist item | Status |
| --- | --- |
| `compare_snapshots` over submitted IDs, resource identities, typed edges and allowlisted attributes; 10-snapshot retention and eviction; active view preserved | Done. `lib/compare.mjs`. Compared fields: identity, Helm hooks, declared replicas, Service ports, relationships and their evidence. |
| `publish_diagram` for a ready revision; default and explicit paths; publication after the inputs are deleted; image path and Markdown snippet; workspace-bound paths; atomic replacement | Done. `lib/publish.mjs`: write to a temporary file, flush, re-check the revision, rename. Writers to one path take turns across instances. |
| On request, update one uniquely marked section; recheck before writing; return the snippet when markers are missing, ambiguous or concurrently changed | Done. `docsStatus` is one of `not_requested`, `updated`, `unchanged`, `missing_or_ambiguous`, `conflict`, `write_failed`. The update keeps the file's newline style and BOM. |
| Agent-side chart-fix workflow: repository tools, lint, Helm render, fresh submission of the same profile | Done. Instructions in `.github/copilot-instructions.md` ("Fix a chart"). Exercised in your exit test steps 8–9 on branch `selector-fix-demo`; the edit was then discarded. |
| `proof_render` removed now that all five actions are registered | Done. The stage 0 tests now use `submit_manifests`. |
| **Exit test** | Passed: your checks 6–11 in VS Code desktop (2026-11-04). |

### Versions

No new dependencies. The package is 6,018,362 bytes with `node_modules` (stage 3: 5,986,354) and 335,118 bytes without.

### Automated results (2026-11-04)

| Gate | Command | Expected | Actual |
| --- | --- | --- | --- |
| All unit and contract tests, Helm unreachable | `npm run test:no-helm` | All pass | 100 of 100 (stage 4 adds 18) |
| Staging → prod | `stage4.test.mjs` | Exactly: Deployment replicas 1 → 3, Ingress added, `routes_to` added. Computed from the full graphs while the view hides Ingress and Secret; render ID, revision and view unchanged | Passed |
| Identical manifests | `stage4.test.mjs` | `identical: true`, no changes | Passed |
| Variants | `stage4.test.mjs` | Broken selector → prod: only `selects_pods` added. Missing Secret → prod: Secret and `uses_secret` added | Passed |
| Evidence, ports, hooks | `stage4.test.mjs` | Each reported per field; evidence lists the removed `envFrom` pointer and the added volume pointer | Passed |
| Retention | `stage4.test.mjs` | 11 submissions keep 10; the evicted ID gives `UNKNOWN_SNAPSHOT` with the retained IDs in the hint | Passed |
| Large diff | `stage4.test.mjs` | 59 changes: 25 inline, under 16 KiB, all 59 in `detailsPath` | Passed |
| Publish bytes | `stage4.test.mjs` | Default path; file = served `diagram.svg` = response SHA-256, after the inputs were deleted; republish gives identical bytes; after a view change, the new revision's bytes; subfolder target and embed | Passed |
| Publish rules | `stage4.test.mjs` | `NOT_READY` before any submission and after a failed one; `STALE_REVISION`; 17 invalid targets refused with nothing written; junction out of `docs/diagrams` refused; a failed image write leaves the docs untouched; 8 concurrent publishes from 2 instances leave one whole image and no temporary files | Passed |
| Docs update | `stage4.test.mjs` | CRLF and BOM kept, only the marked lines change, second run `unchanged`. Missing file, no markers, other profile, duplicate, reversed, start only, indented and inline markers all give `missing_or_ambiguous` with the file unchanged. A concurrent edit gives `conflict` and keeps the other writer's text | Passed |
| Committed docs page | `stage4.test.mjs` | `docs/architecture.md` has one ordered `checkout-prod` pair and can be filled | Passed |
| Visual and panel (Edge) | `npm run test:visual` | Earlier checks, plus: Compare defaults and diff text; Publish writes the image and updates docs, republish `unchanged`, a bad target refused; Publish disabled after a failure; 420 px screenshots of both sections in light and dark | 19 of 19 |
| Mutation checks | Removed the docs re-read before commit; removed evidence comparison; removed the `docs/diagrams` containment check | Tests fail | Each broke its test (conflict, evidence, junction) |
| Offline renderer, fixtures | `npm run proof:offline`, `npm run fixtures:check` | Pass; 11 matches | Passed; 11 matches |
| Rehearsal of check 4 (mine) | `npm run ingest -- … --publish --update-docs`, twice | `updated` then `unchanged`; one line changed between the markers; file SHA-256 = response | Passed; prod with the default view is `69f7b52d…6cfa10` |

### Visual review (mine, 2026-11-04)

The Publish and Compare sections fit 420 px without horizontal scroll in light and dark. The SHA-256 wraps inside its column. Changes are marked `+`, `−` and `~` as well as described in words. The compare screenshot masks the snapshot selectors and the heading, because render IDs and receipt times differ on every run; the published SHA-256 is deterministic and stays visible.

### Findings for later stages

- **What compare covers.** Only the sanitized projection is compared. A change to an image tag, environment value or annotation gives an empty diff by design; the response and the panel say so.
- **Line endings in Git.** With `core.autocrlf=true`, a checked-out `docs/architecture.md` has CRLF. The docs update keeps whatever the file uses, so `git diff` shows only the replaced line. Published SVGs are marked `-text` so their bytes, and SHA-256, survive a checkout.
- **Panel writes.** The panel's Publish button writes into the workspace through the same handler as Copilot. It is protected like the other panel requests (instance token, exact Origin, JSON only).

### Exit test: your checks

Run 1–5 in a PowerShell terminal at the repository root. **Commit stage 4 before step 6**: the chart-fix steps use a temporary branch, and uncommitted work would travel with it.

| # | Command or step | Expected |
| --- | --- | --- |
| 1 | `npm run test:no-helm` | `pass 100`, `fail 0` |
| 2 | `npm run test:visual` | `19 passed` |
| 3 | `npm run ingest -- test/fixtures/rendered/staging/contract.json test/fixtures/rendered/prod/contract.json --compare` | `compare_snapshots` shows `"changeCount": 3`: Deployment `replicas` `1` → `3`, Ingress added, relationship added |
| 4 | `Copy-Item docs\architecture.md $env:TEMP\arch-before.md`<br>`npm run ingest -- test/fixtures/rendered/prod/contract.json --publish --update-docs`<br>`(Get-FileHash docs\diagrams\checkout-prod.svg).Hash.ToLower()`<br>`git diff --no-index $env:TEMP\arch-before.md docs\architecture.md`<br>Run the `npm run ingest` line again. Then restore:<br>`Copy-Item $env:TEMP\arch-before.md docs\architecture.md -Force; Remove-Item docs\diagrams -Recurse -Force` | First run: `"docsStatus": "updated"` and a `svgSha256` equal to the `Get-FileHash` output (`69f7b52d…6cfa10`). The diff shows one line removed (`_Not published yet…`) and one added (`![Checkout prod architecture](./diagrams/checkout-prod.svg)`). Second run: `"docsStatus": "unchanged"` |
| 5 | `npm run ingest -- test/fixtures/rendered/staging/contract.json test/fixtures/rendered/prod/contract.json --panel`, open the URL in Edge, click **Compare**. Press Ctrl+C when done; don't click Publish here. | Base is staging and Target is prod (active). The result says "3 changes." and lists "Deployment checkout: replicas 1 → 3", "Added Ingress checkout", "Added relationship: Ingress checkout routes to Service checkout". The status still says revision 2 |
| 6 | Commit stage 4. In VS Code press Ctrl+Shift+P → **Developer: Reload Window**, so the extension reloads. Open a new local Copilot chat and the Helm Architecture canvas. | The panel subtitle reads "Stage 4 build · compare and publish" |
| 7 | Ask: *Render the checkout chart in test/fixtures/source with staging values and then with prod values, submit both to the Helm Architecture canvas, and compare them.* | Copilot calls `compare_snapshots` with the two render IDs and reports 3 changes: one Ingress added, one relationship (Ingress routes to Service) added, Deployment replicas 1 → 3. The panel's Compare section shows the same |
| 8 | In the VS Code terminal: `git switch -c selector-fix-demo`. Ask: *Render prod again with variants/broken-selector.yaml applied after the prod values, submit it, and explain why the Service has no Pods.* | The panel shows 5 resources and 2 relationships. Copilot cites `app=checkout-wrong` at `/spec/selector/app` against the pod label `app=checkout` at `/spec/template/metadata/labels/app` |
| 9 | Ask: *Fix it.* Approve the edit and commands. Then run `git diff`. | Copilot changes the selector in `test/fixtures/source/variants/broken-selector.yaml`, runs `helm lint`, re-renders with the same values into a new directory, submits, and compares before and after: one `selects Pods` relationship added and no unmatched-selector diagnostic left. `git diff` shows only that file. Then discard it: `git restore test/fixtures/source/variants/broken-selector.yaml; git switch main; git branch -d selector-fix-demo` (the default branch is `main`; an earlier version of this step said `master`, which does not exist) |
| 10 | Ask: *Render prod again, submit it, then publish the diagram and update the docs.* | `docsStatus` is `updated`. The panel's Publish section shows `docs/diagrams/checkout-prod.svg` and a SHA-256 equal to `(Get-FileHash docs\diagrams\checkout-prod.svg).Hash.ToLower()`. With the default view that is `69f7b52d…6cfa10` |
| 11 | Ask: *Publish it again with the docs update.* Then run `git diff docs/architecture.md` and `(Select-String -Path docs\architecture.md -SimpleMatch '![Checkout prod architecture]').Count`. | `docsStatus` is `unchanged`. The diff shows only the line between the markers replaced by the embed, and the count is `1`. You can commit `docs/` afterwards as the published diagram |

| Date | Steps passed | Notes |
| --- | --- | --- |
| 2026-11-04 | 1–11 | Run on Windows: steps 1–5 in PowerShell and Edge, steps 6–11 in VS Code desktop with a live Copilot session. Step 9's cleanup first failed because the instructions named `master`; this repository's branch is `main`. The fix had already been discarded by `git restore`; `git switch main` and `git branch -d selector-fix-demo` completed it, and the instructions were corrected. Afterwards, on `main`: `docs/diagrams/checkout-prod.svg` has SHA-256 `69f7b52d8b154394c1e11f9c49485c2475a9c640469fa5d8af2fa64a3d6cfa10` (`-text` in Git). `docs/architecture.md` has one embed, and its diff is the single line between the `checkout-prod` markers. |

## Stage 5: Test the package and release

**Status: passed (2026-11-04). Release 1.0.0 is ready.** Automated checks pass, and your checks 1–5, the CI run (6) and the clean-install exit test in VS Code (7–12) passed.

Decisions (2026-11-04):
- **1a.** Playwright runs its own pinned Chromium and WebKit builds; the Edge channel and its screenshots were removed.
- **2a.** A GitHub Actions workflow runs the unit, fixture, visual and package jobs.
- **3a.** The release archive includes the pinned dependencies, so it works offline with no `npm` step.

| Checklist item | Status |
| --- | --- |
| Pin extension dependencies; document installation and test commands; Helm only for agent-side rendering; test the installed extension with no Helm on its PATH | Done. Exact pins and integrity checked by `npm run package` and `stage5.test.mjs`. README "Two separate setups"; `INSTALL.md` ships in the package. `package:verify` runs the unpacked extension with an empty PATH. |
| Package the entry, discovery metadata, local panel assets and fixed render worker; verify discovery from a clean install | Done: `npm run package`, `npm run package:verify`, and VS Code discovered the extension from a clean folder (steps 7–8). |
| Documented commands for unit and contract tests, Playwright and packaging, run against the release fixture; Chromium and WebKit with failure traces kept | Done locally and in CI (step 6), with Linux reference screenshots compared on every push. |
| Overlapping renders, two instances, recovery from failure, path escapes and the secret sentinel | Done: `reliability.spec.mjs` in both browsers, plus `stage3` and `stage4` unit tests and `package:verify`. |
| **Exit test** | Passed: your steps 7–12. |

### Release 1.0.0

| Item | Value |
| --- | --- |
| Archive | `dist/helm-architecture-1.0.0.zip`: 2,292,695 bytes, 308 files, 6,026,010 bytes unpacked |
| Archive SHA-256 (Windows build, this checkout) | `adae43da1daa7f801a54f176689a9acaad37dc5f44f0840988abc81a52443e7b`. Two builds gave the same bytes. |
| File list | `dist/helm-architecture-1.0.0.files.json` (a SHA-256 per file) |
| Bundled dependencies | `@viz-js/viz` 3.31.0 (MIT), `yaml` 2.9.1 (ISC); icons Apache-2.0 (kubernetes/community `a222663`) |
| Not shipped | `node_modules/.bin` (platform-specific npm shims); development files are refused |

### Versions

| Component | Version | Source |
| --- | --- | --- |
| `@playwright/test` | 1.64.1 | root `package-lock.json` |
| Chromium (Playwright build 1248) | 156.0.8078.4 | `browser.version()` |
| WebKit (Playwright build 2370) | 27.2 | `browser.version()` |
| Node.js for development and tests | v24.13.0 | `node --version` |
| VS Code (clean-install test) | 1.145.0 user setup, commit `a717861c`, 2026-11-03; Electron 43.8.3, Chromium 150.0.7871.250, V8 15.0.245.31 | Help → About |
| Node.js in the extension host | 24.22.1, the same as stage 0 | Help → About |
| Copilot in the host | `@github/copilot` 1.0.103, `@github/copilot-sdk` 1.0.27 (build `g3219c66`). Stage 0's bundle reported `0.0.0-dev`; this build carries a release number | Help → About |
| OS | Windows_NT x64 10.0.26300 | Help → About |
| CI | `ubuntu-latest` and `windows-latest`, Node.js 24, Helm v4.3.1. Actions on the Node 24 runtime: `checkout@v7`, `setup-node@v7`, `upload-artifact@v7`, `azure/setup-helm@v5` (the `@v4` versions ran on Node 20 and gave deprecation warnings on the first run). Job time limits 15 min, visual 20 min; Playwright stops after 5 failures in CI. Unit tests run on Node.js 24 (the line VS Code's host uses) and 26 (the newest LTS, 26.13.0). The visual job runs in `mcr.microsoft.com/playwright:v1.64.1-noble`, with browsers, system packages and fonts preinstalled. The first run had installed those at run time and was still going after 19 minutes | `.github/workflows/ci.yml` |

### Automated results (2026-11-04)

| Gate | Command | Expected | Actual |
| --- | --- | --- | --- |
| All unit and contract tests, Helm unreachable | `npm run test:no-helm` | All pass | 106 of 106 (stage 5 adds 6) |
| Archive format | `stage5.test.mjs` | Round trip; deterministic regardless of input order; unsafe names refused when writing and when reading a crafted archive; corruption, truncation and case-duplicate names detected | Passed |
| Release invariants | `stage5.test.mjs` | Exact pins with `sha512` integrity, versions agree, no dev dependencies or test files in the extension, generic shipped instructions, entry imports only the SDK and the canvas | Passed |
| Package | `npm run package` (twice) | Same SHA-256 both times | `adae43da…` both times |
| Clean install | `npm run package:verify` | Every file matches the list and the sources. Then, in an empty folder with PATH empty and the network blocked:<br>- the renderer and parser resolve inside the unpacked folder; 5 actions are registered<br>- staging gives 4/2 and prod 5/3, with the evidence pointers<br>- the view change reaches revision 3 with 1/1 hidden; a stale revision is refused<br>- compare finds 3 changes<br>- publish writes the exact bytes; docs `updated`, then `unchanged`, with one embed<br>- a path escape is refused; no sentinel appears<br>- close stops the server and workers; reopen is empty; no network attempt | 27 of 27 |
| Stale package | Edited `INSTALL.md` after packaging | `package:verify` refuses | Refused: "the package is older than the sources" |
| Browsers | `npm run test:visual` | 20 tests in each of Chromium and WebKit, through the `scripts/harness.mjs` webServer | 40 of 40 |
| Recovery and isolation | `reliability.spec.mjs` | Overlapping submits: the older is `SUPERSEDED`, the newer fails. Instance A keeps its revision 1 image labelled as older, with publish and view changes blocked; instance B is unaffected. A recovers to revision 2, and only revision 2 publishes. A path escape is shown. No sentinel in either page or state. Closing A disconnects its panel while B keeps working | Passed in both browsers |
| Earlier gates | `npm run proof:offline`, `npm run fixtures:check` | Pass; 11 matches | Passed; 11 matches |

### Visual review (mine, 2026-11-04)

The new Chromium and WebKit references (26 images) match the reviewed Edge ones in layout. WebKit draws the select boxes in its own native style, which is why each browser keeps separate references. Neither shows clipping or horizontal scroll at 420 px, in light or dark.

The Linux references (26 images, `*-chromium-linux.png` and `*-webkit-linux.png`) came from the CI run with update-screenshots ticked, and you reviewed them before committing. The magenta bars in the compare screenshots are Playwright masks over the snapshot pickers and the comparison heading, which hold render IDs and receipt times that change on every run.

### Findings

- **Network guard and loopback.** Binding the panel server to `127.0.0.1` resolves that literal through `dns.lookup`. The guard used by `proof:offline` and `package:verify` now lets loopback IP literals through and still blocks every other lookup and every outgoing connection.
- **Line endings and the archive.** `.gitattributes` pins LF for `.github/extensions/helm-architecture/**`, so a checkout on any OS packages the same bytes. The archive SHA-256 also depends on the zlib in Node.js; the per-file SHA-256 list is the platform-independent identity.
- **Stage 2's Markdown preview file** is now written per browser, as `test-results/stage2/<browser>/preview.md`.
- **Linux screenshots** cannot be produced on this machine, so CI produced them (step 6). To refresh them after an intended visual change, run the workflow with update-screenshots ticked, review the `linux-screenshots` artifact, and commit it.
- **Copilot app.** Only VS Code desktop is tested. The specification asks for a separate Copilot app smoke test before claiming compatibility with that host, so none is claimed.

### Exit test: your checks

Run 1–5 in PowerShell at the repository root.

| # | Command or step | Expected |
| --- | --- | --- |
| 1 | `npm run test:no-helm` | `pass 106`, `fail 0` |
| 2 | `npm run test:visual:install`, then `npm run test:visual` | `40 passed` (20 tests each in `[chromium]` and `[webkit]`) |
| 3 | `npm run package`, then run it again | Both print the same `SHA-256` |
| 4 | `npm run package:verify` | `27 passed, 0 failed` |
| 5 | Open `dist\helm-architecture-1.0.0.files.json` | `"version": "1.0.0"`, 308 entries under `files`, every path starting with `.github/extensions/helm-architecture/` |
| 6 | Commit and push. On GitHub, open **Actions** → **ci** and check the run. Then click **Run workflow** with **update-screenshots** ticked; download the `linux-screenshots` artifact, look at the images, copy them into `test/visual/screenshots/`, commit and push again. | First push: `unit` (2), `fixtures`, `visual` (with a warning that screenshots were skipped) and `package` (2) all green. After the Linux screenshots are committed, `visual` compares them and stays green |
| 7 | `npm run package:workspace -- <folder>`: any new or empty folder outside this repository (for example `D:\hc-clean`; quote paths with spaces). Use it in place of `D:\hc-clean` in steps 8–11 | "Clean workspace ready: <folder>" |
| 8 | In VS Code: **File → Open Folder…** → `D:\hc-clean` (a new window). Open a new local Copilot chat and ask: *Open the Helm Architecture canvas.* | The canvas opens; its subtitle says **Version 1.0.0**; Environment → Workspace root is `D:\hc-clean` |
| 9 | Ask: *Render the checkout chart with prod values and submit it to the Helm Architecture canvas.* | Revision 1, 5 resources and 3 relationships; Snapshot → Manifest SHA-256 `33ca12bcbfd6765a7cc50c0a5b77a8ef810cc4d23c08ba1aae1c5e6d642136cb` |
| 10 | Ask: *Why does the checkout Service connect to the Deployment?* Then: *Hide Secrets and lay the diagram out left to right.* | The answer cites `app=checkout` at `/spec/selector/app` and `/spec/template/metadata/labels/app`. Revision 2, "1 resources and 1 relationships hidden", left to right |
| 11 | Ask: *Publish the diagram and update the docs.* | `docsStatus` `updated`; `D:\hc-clean\docs\diagrams\checkout-prod.svg` exists, and its `(Get-FileHash …).Hash.ToLower()` equals the SHA-256 shown in the panel's Publish section |
| 12 | Close the canvas tab, then ask: *Open the Helm Architecture canvas.* Note **Help → About** (VS Code version) and the panel's Environment section (Node.js, Copilot SDK path). | A new panel at revision 0 on a different server port. Tell me the versions so I can record them |

| Date | Steps passed | Notes |
| --- | --- | --- |
| 2026-11-04 | 1–12 | All passed, as you reported. CI was green on every job, and after the Linux screenshots were committed, `visual` compared them with no warning. The clean install was in a folder you chose, opened in VS Code 1.145.0 with Node.js 24.22.1 and `@github/copilot-sdk` 1.0.27 (see Versions). |

## Specification v3

Entries above are the record of release 1.0.0 and are not rewritten. This section records stages 6 to 9 of `Helm-Canvas-Specification-v3.md`.

## Stage 6: Contract without a digest

The contract has three top-level fields (`schemaVersion`, `manifestPath`, `provenance`); `schemaVersion` stays `1`. The extension no longer hashes the manifest, and `manifestSha256` is gone from the snapshot, every response, the diagnostics report, both sides of `compare_snapshots`, the panel's Snapshot section and the diagram subtitle. A contract that still carries `manifestSha256` is rejected like any unknown field (`CONTRACT_INVALID`, `CONTRACT_UNKNOWN_FIELD` at `/manifestSha256`). The fixture contracts lost one line each; no `manifests.yaml` changed. `variants/digest-mismatch` and Harbor's `variants/digest-mismatch` are deleted.

### Automated results (2026-11-11)

| Check | Result |
| --- | --- |
| `npm test` | 166 tests, 165 pass, 0 fail, 1 skipped (same skip as before the change) |
| `npm run test:visual` | 40 passed |
| `npm run package`, `npm run package:verify` | Built; 27 passed, 0 failed |
| `npm run test:no-helm`, `npm run proof:offline` | Passed |
| `npm run ingest -- test/fixtures/rendered/prod/contract.json` | 5 nodes, 3 edges; no `manifestSha256` in the output |
| `npm run fixtures:check` (Helm v4.3.1+gc0d08d0) | All 10 cases match |
| Published `docs/diagrams/checkout-prod.svg` | SHA-256 `384cd6088cf963fef19e560a42a3cecd0d723478a058658c860d54d929da1480`, equal to `test/reference/prod.svg`. Release 1.0.0's was `69f7b52d…6cfa10`. |

### Differences from the plan

- **The diagram is 6 pt narrower, not only relabelled.** The old subtitle (`helm v4.3.1+gc0d08d0 · manifest 33ca12bcbfd6`) was the widest title line, so it set the image width. Without it the SVG is 250 pt wide instead of 256 pt, and every shape moves about 2.7 pt left. Nodes, edges, labels, the legend and the layout rules are unchanged. So the text diff shows the subtitle line, the ID prefix (`hc-dbc91e45-` → `hc-b6f373af-`) and these coordinates.
- **Eight section screenshots changed as well as the twelve diagram ones.** The Publish section shows the published image's SHA-256, which changes with the image (4 files). The Compare section shows `COMPARED_FIELDS_NOTE`, which no longer says "digests" (4 files). Each was checked with Playwright's diff image: only that text changed.
- **Windows screenshots updated: 14** (6 diagram, 4 Publish, 4 Compare). The matching 14 Linux screenshots must come from the `ci` workflow run with **update-screenshots** ticked.

### Visual review (mine, 2026-11-11)

`prod-standalone` and `panel-420-light` / `panel-420-dark` in Chromium and WebKit: the subtitle reads `helm v4.3.1+gc0d08d0`, with 5 resources and 3 relationships, the same icons and labels, and nothing clipped.

## Stage 7: One instruction file

`.github/extensions/helm-architecture/AGENT-INSTRUCTIONS.md` is the only copy of the agent workflow. `.github/copilot-instructions.md` is deleted from this repository. Its test-chart lines (release, chart path, namespace, values files, where the broken-selector fix lives) moved to `test/fixtures/README.md`, and the line quoting the prod manifest's SHA-256 was dropped. `AGENT-INSTRUCTIONS.md` lost its "copy this file" comment and its "Charts in this repository" placeholder, and gained "Finding the chart". The canvas description and the `submit_manifests` description end with `Full workflow: .github/extensions/helm-architecture/AGENT-INSTRUCTIONS.md.` `INSTALL.md` no longer has a copy step and says that an existing `.github/copilot-instructions.md` is left alone. `npm run package:workspace` no longer writes one.

### Automated results (2026-11-11)

| Check | Result |
| --- | --- |
| `npm test` | 170 tests, 169 pass, 0 fail, 1 skipped (same skip as before); adds C2-1 to C2-4 |
| `npm run test:visual` | 40 passed; no screenshot changed |
| `npm run package`, `npm run package:verify` | Built (311 files); 27 passed, 0 failed |
| `npm run test:no-helm`, `npm run proof:offline` | Passed |
| Description lengths (C2-5) | canvas 399, `submit_manifests` 1535, `inspect_graph` 1086, `set_view` 814, `compare_snapshots` 860, `publish_diagram` 943 characters; all under 2000 |
| Clean workspace (C2-6) | `npm run package:workspace -- <folder>`: `.github/` contains only `extensions/`; no `copilot-instructions.md` |

### Differences from the plan

- "Finding the chart" sits before "Render and submit a chart" rather than at the end where the placeholder was, so the agent reads it before rendering.

### Host exit test (2026-11-11)

Passed, as reported by the user. In a clean workspace from `npm run package:workspace`, with an added `.github/copilot-instructions.md` holding one unrelated sentence, Copilot rendered and submitted the checkout chart with prod values from the request *Render the checkout chart with prod values and submit it to the Helm Architecture canvas*. The fallback line in `INSTALL.md` was not needed.

## Stage 8: Saved view files

The view (grouping, direction, hidden kinds) is kept in `docs/diagrams/<release>-<profile>.view.yaml`. New module `lib/view-file.mjs` parses, validates and serializes it (no file access). `submit_manifests` loads it when the submitted release and profile is not the one already shown, before the first layout, and returns `view`, `hiddenKindCount`, `viewSource` and, for a loaded file, `viewPath`, `generatorMatches`, `unmatchedHiddenKinds` and `unmatchedHiddenKindCount`. An invalid file fails the submission. `publish_diagram` writes the view file after the image, under one lock per release and profile, and returns `viewPath` and `viewFileStatus`. The new action `save_view` and the panel's **Save view** button write the view file alone. `set_view` never writes it. The panel has a new "Saved view" section, and `state.json` has `viewFile`. `docs/diagrams/checkout-prod.view.yaml` was written by publishing prod with the default view; the published SVG stayed byte-identical (`384cd608…`).

### Automated results (2026-11-11)

| Check | Result |
| --- | --- |
| `npm test` | 198 tests, 197 pass, 0 fail, 1 skipped (same skip as before); `test/view-file.test.mjs` adds 28 tests (C3-1 to C3-25, C3-30 to C3-32) |
| `npm run test:visual` | 48 passed: the 40 existing tests unchanged, plus 8 in `view-file.spec.mjs` (C3-27, C3-28) |
| Screenshots | 4 new Windows files (`panel-420-{light,dark}-view-file-section-{chromium,webkit}-win32`). No existing screenshot changed. |
| `npm run package`, `npm run package:verify` | Built (312 files); 29 passed, 0 failed, including six actions and publish → close → reopen → submit bringing the view back (C3-29) |
| `npm run test:no-helm`, `npm run proof:offline` | Passed |
| Description lengths | canvas 439, `submit_manifests` 1769, `publish_diagram` 1086, `save_view` 733 characters; all under 2000 |

### Differences from the plan

- **One existing test changed order.** In `test/stage4.test.mjs`, "publish does not write through a link that leaves docs/diagrams/" created the link before submitting. Under v3 a `docs/diagrams` link that leaves the workspace fails the submission itself (C3-22), so the link is now made after the submission. The test still checks that publishing refuses to write through it and leaves the outside folder empty.
- **The new section's heading has a fixed 22 px line height.** At the default 1.5 line height its 15 px heading is 22.5 px tall. That half pixel moved every section below it and changed the anti-aliasing of 8 existing section screenshots (Outline, Publish). With a whole-pixel height those screenshots match byte for byte, as the regression guard requires.
- **`serializeViewFile` takes `{release, profile, view, generator}`**, not `(view, generator)`, because the `diagram` block is always written and needs the release and profile.
- **The version is still 1.0.0**, so `generator.extension` in `checkout-prod.view.yaml` reads `"1.0.0"`. Stage 9 bumps the version and republishes that file.
- Two Stage 6 leftovers fixed: `README.md` and `test/fixtures/README.md` said 17 Harbor variants; there are 16.

### Visual review (mine, 2026-11-11)

`panel-420-light` and `panel-420-dark` for `#view-file-section`, in Chromium and WebKit: the file path, "Loaded from this file at revision 1.", the unsaved note, the Save view button and the publishing hint, with nothing clipped and no horizontal scroll.

### Host exit test (2026-11-11)

Passed, as reported by the user. In a clean workspace from `npm run package:workspace`, Copilot showed checkout prod, hid Secrets and ConfigMaps, laid it out left to right and published; `docs/diagrams/checkout-prod.svg` and `checkout-prod.view.yaml` were written. After the canvas was closed and a second Secret added to the chart, a new canvas asked only *Show me the checkout chart with prod values.* showed the diagram left to right with no Secrets or ConfigMaps on first display, without a `set_view` call, and the view file was unchanged.

## Stage 9: Regression and release

Version 1.1.0: `package.json` and both `package-lock.json` entries, the release line in `extension.mjs` and `README.md`. `docs/diagrams/checkout-prod.view.yaml` was republished (`npm run ingest -- test/fixtures/rendered/prod/contract.json --publish`): only `generator.extension` changed, from `"1.0.0"` to `"1.1.0"`, and the SVG stayed byte-identical.

### Regression guard (2026-11-11)

| Check | How | Result |
| --- | --- | --- |
| Diagram | `sha256sum docs/diagrams/checkout-prod.svg test/reference/prod.svg` after republishing with 1.1.0 | Both `384cd6088cf963fef19e560a42a3cecd0d723478a058658c860d54d929da1480`, the stage 6 value. The extension version is not in the SVG, so the bump changed no byte. |
| Existing screenshots | `git diff --name-status` of `test/visual/screenshots/` from release 1.0.0 (`350d599`) and from stage 6 (`d76e083`) to stage 8 (`ac69e49`) | Since 1.0.0: 14 modified, all in stage 6 (6 diagram, 4 Publish, 4 Compare; see stage 6) and 4 added, all `view-file-section` in stage 8. Since stage 6: only the 4 additions. The other 12 Windows section screenshots are untouched. |
| Existing tests | `git diff 0ffcda5 ac69e49` of `test/*.mjs` (the commit before stage 6 to stage 8) | Every change to an existing test is a removed digest assertion or contract field, the action count, an instruction-file assertion, a publish test's `docs/diagrams/` listing, or a new assertion named in the specification. The one exception is the stage 8 `stage4` ordering change recorded there. |
| Response ceilings | `stage1`, `stage3`, `harbor` and `view-file` (C3-24) tests | Submit, `save_view` and error responses under 4 KiB, including `max-hidden-kinds` (50 kinds of 63 characters); detail responses under 16 KiB. Passed. |
| Unit tests | `npm test` | 199 tests, 198 pass, 0 fail, 1 skipped (same skip as before); 198 before the panel fix below |
| Without Helm | `npm run test:no-helm`, `npm run proof:offline` | 199 of 199; offline proof passed |
| Fixtures | `npm run fixtures:check` (Helm v4.3.1+gc0d08d0) | All 10 cases match |
| Browsers | `npm run test:visual` | 48 passed (24 each in Chromium and WebKit); no screenshot changed. Three full runs after the panel fix below: all passed. |
| Secret sentinel | `stage1`–`stage4`, `harbor`, `view-file` (C3-24), `reliability.spec.mjs`, `package:verify` | Absent from every response, state, SVG, report, log and view file. Passed. |
| Package | `npm run package` twice | `dist/helm-architecture-1.1.0.zip`: 2,310,903 bytes, 312 files, 6,084,073 bytes unpacked. SHA-256 `5d9546031093a95144bf4ff81f2911e9777b3e34e617a4af2ab6d5c44796afc3` both times, after the panel fix (before it: `f66041ac…a853`). |
| Clean install | `npm run package:verify` (PATH empty, network blocked) | 29 passed, 0 failed; the file list says `"version": "1.1.0"` |

### Panel fix: an action's result waited for the next poll

The first full `npm run test:visual` run after the version bump had one failure: `[webkit] view-file.spec.mjs` "the saved view is shown on first load; saving and publishing update the status". It passed in the next 5 full runs and 24 runs on its own, and its trace was lost. The CI run after the Linux screenshots were committed then failed "Compare and Publish at 420 px (dark)" in both browsers: the Compare section was 268 px tall instead of 539 px, because the comparison list was missing although "3 changes." was shown.

Cause: since `0ffcda5` (before v3), `refresh()` in `panel/panel.js` dropped every answer whose poll loop was not the current one, to ignore a late answer after Reconnect. `act()` refreshes with no loop, so the state after a panel action was dropped as well, and the result (a comparison, a published or saved view status) appeared only on the next 700 ms poll. A screenshot taken right after the action's message could miss it.

Fix: `refresh()` drops only answers from a replaced poll loop; the refresh after a panel action is drawn at once. New test in `review-fixes.test.mjs`, "an action's result is drawn at once, without waiting for the next poll", fails without the fix. The Reconnect tests still pass. After the fix: 199 unit tests (198 pass, 1 skipped), 199 of 199 without Helm, the offline proof, 3 full visual runs of 48 passed (1.0–1.2 min each, from 1.8 min), no screenshot changed, and `package:verify` 29 of 29. `panel.js` ships in the package, so the archive SHA-256 changed (below).

### Release 1.1.0

| Item | Value |
| --- | --- |
| Archive | `dist/helm-architecture-1.1.0.zip`: 2,310,903 bytes, 312 files, 6,084,073 bytes unpacked |
| Archive SHA-256 (Windows build, this checkout) | `5d9546031093a95144bf4ff81f2911e9777b3e34e617a4af2ab6d5c44796afc3`. Two builds gave the same bytes. |
| File list | `dist/helm-architecture-1.1.0.files.json` (a SHA-256 per file) |
| Published prod SVG | `384cd6088cf963fef19e560a42a3cecd0d723478a058658c860d54d929da1480` (1.0.0: `69f7b52d…6cfa10`) |
| Bundled dependencies | Unchanged: `@viz-js/viz` 3.31.0 (MIT), `yaml` 2.9.1 (ISC) |

### Linux screenshots

Done (2026-11-11), from the `ci` run with **update-screenshots** (the `linux-screenshots` artifact, 30 files). Each was compared byte for byte with the committed file:

- 14 differ: exactly the 14 that stage 6 changed on Windows (`prod-standalone`, `panel-420-{light,dark}`, and the Publish and Compare sections, each in Chromium and WebKit).
- 4 are new: `panel-420-{light,dark}-view-file-section-{chromium,webkit}-linux.png`.
- The other 12 are byte-identical to the committed 1.0.0 references.

Reviewed by me: the diagram subtitle reads `helm v4.3.1+gc0d08d0` with 5 resources and 3 relationships; the Publish section shows SHA-256 `384cd608…`; the Compare note no longer mentions digests; the Saved view section shows the path, "Loaded from this file at revision 1.", the unsaved note, the Save view button and the publishing hint in light and dark, with nothing clipped.

### Host exit test (2026-11-11)

Passed, as reported by the user: the v2 stage 5 exit test on the 1.1.0 package in a clean folder from `npm run package:workspace`. The canvas opened at Version 1.1.0; Copilot rendered and submitted checkout prod, explained the Service → Deployment link, hid Secrets and laid the diagram out left to right, and published. After the canvas was closed, a new canvas showed checkout prod with the published view (left to right, no Secrets) on first display. This ran on the build before the panel fix (`f66041ac…`); the fix changes only when the panel redraws after its own buttons, none of which the exit test used.

**Status: stages 6 to 9 of `Helm-Canvas-Specification-v3.md` passed. Release 1.1.0 is ready.**
