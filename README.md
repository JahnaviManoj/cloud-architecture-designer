# Helm Architecture canvas

A render-only GitHub Copilot canvas that turns agent-rendered Kubernetes manifests into an inspectable architecture diagram. The design is in [Helm-Canvas-Specification-v2.md](Helm-Canvas-Specification-v2.md).

**Release 1.1.1.** Copilot renders a chart with Helm and submits the result. The extension then:
- reads the submission contract and its manifest from the workspace
- parses the YAML into a sanitized snapshot and derives relationships, each with its manifest evidence
- draws a self-contained SVG with Kubernetes icons, a legend and a text outline

Submissions can be inspected, re-viewed, compared and published into `docs/`.

## Two separate setups

| | Who needs it | What it needs |
| --- | --- | --- |
| **The extension** | Everyone who opens the canvas | VS Code desktop with Copilot and `chat.canvases.enabled`. Nothing else: no Helm, Python, Graphviz or network. The renderer (Viz.js 3.31.0, Graphviz compiled to WebAssembly) and the YAML parser (yaml 2.9.1) are pinned and bundled. |
| **Agent-side Helm** | The machine where Copilot runs `helm template` | Helm (tested with v4.3.1) on the PATH of VS Code's terminal. Restart VS Code after installing it. |

## Install

1. Copy the folder `.github/extensions/helm-architecture/` from this repository to the same place in the repository that holds your charts.
2. In the copied folder, run `npm ci` once to install its pinned dependencies.
3. Follow [.github/extensions/helm-architecture/INSTALL.md](.github/extensions/helm-architecture/INSTALL.md):
   - ignore `.cache/`
   - optionally add a `docs/architecture.md` with marker lines
4. In VS Code, run **Developer: Reload Window** and ask Copilot to open the **Helm Architecture** canvas.

In this repository the extension is already in place. Run `npm run setup` once to install its pinned dependencies, then open the folder in VS Code.

## What Copilot can do

Copilot drives the canvas through six actions. The panel's buttons use the same handlers.

| Action | What it does |
| --- | --- |
| `submit_manifests({contractPath})` | Ingests one agent-rendered submission. Applies the saved view of that release and profile when another one was shown (`viewSource`). Returns a render ID, a revision, counts, the view and up to 10 diagnostics, in under 4 KiB. |
| `inspect_graph({renderId, id?, cursor?})` | Without `id`, returns the visible outline 25 entries at a time. With `id`, returns one resource or relationship with its evidence: each field's JSON Pointer and value. Responses stay under 16 KiB. |
| `set_view({expectedRevision, changes})` | Changes `groupBy`, `direction` or `hiddenKinds`. A stale revision is rejected. |
| `compare_snapshots({baseRenderId, targetRenderId})` | Compares two of the last 10 submissions. Reports added and removed resources and relationships, changed hooks, replicas and Service ports, and changed relationship evidence. Read-only. |
| `publish_diagram({expectedRevision, target?, updateDocs?})` | Writes the exact SVG of that revision below `docs/diagrams/`, by default `docs/diagrams/<release>-<profile>.svg`. Returns its SHA-256 and a Markdown embed. With `updateDocs`, it replaces only the marked section of `docs/architecture.md`. Also writes the view file (`viewFileStatus`). Refused, with nothing written, when the existing view file is protected (see below). |
| `save_view({expectedRevision})` | Writes the current view to `docs/diagrams/<release>-<profile>.view.yaml` without publishing. |

Details that do not fit a response are written to `.cache/helm-architecture/reports/<instance>/`, and the response names the file as `detailsPath`. These files are deleted when the canvas closes.

Published images are written through a temporary file and a rename. The docs update needs exactly one pair of marker lines, re-reads the page just before writing, and never adds markers. `.gitattributes` keeps `docs/diagrams/**` byte-exact, so a committed image keeps the SHA-256 it was published with.

Each published image has a view file next to it: publishing release `checkout`, profile `prod` writes `docs/diagrams/checkout-prod.svg` and `docs/diagrams/checkout-prod.view.yaml`. The view file holds the grouping, direction and hidden kinds that produced the image. It is loaded automatically when that release and profile is next shown in a canvas, and written only by `publish_diagram` and `save_view`, never by a view change. It makes the view reproducible, not the image bytes, which also depend on the renderer, Helm and the chart; its `generator` block records the versions that wrote it.

An existing view file is never overwritten when it declares another schema version or belongs to another release and profile (also when its YAML is damaged), when it cannot be read or is larger than 16 KiB, or when it changes on disk while it is being saved (`VIEW_FILE_CONFLICT`). `publish_diagram` checks this before it writes the image, so a refused publish writes nothing.

The agent's workflow (find the chart, render with Helm, contract, submit, inspect, compare, fix, publish) is in [AGENT-INSTRUCTIONS.md](.github/extensions/helm-architecture/AGENT-INSTRUCTIONS.md), the only copy. It ships with the extension, and the action descriptions point Copilot to it, so nothing is copied into `.github/copilot-instructions.md`. On Windows, redirect Helm's output through `cmd /c "helm template … > manifests.yaml"`, because Windows PowerShell's `>` re-encodes it.

The workspace root is the Copilot session's working directory. In a multi-root workspace, that is the folder the session started in.

## Development commands

```sh
npm install      # the development tree (no dependencies of its own)
npm run setup    # the extension's pinned dependencies, into .github/extensions/helm-architecture
npm test         # the core tests
```

`npm test` runs the four core suites with Node's built-in test runner. They start real canvas instances and call the same handlers the panel and Copilot use. No Copilot host, browser, Helm or network is needed.

| Suite | What it covers |
| --- | --- |
| [test/stage1.test.mjs](test/stage1.test.mjs) | Contract and manifest ingestion, path and file checks, rejections |
| [test/stage2.test.mjs](test/stage2.test.mjs) | Graph construction and SVG rendering, compared byte for byte with [test/reference/prod.svg](test/reference/prod.svg) |
| [test/stage3.test.mjs](test/stage3.test.mjs) | The canvas actions, view changes, bounded responses, report files and worker jobs |
| [test/view-file.test.mjs](test/view-file.test.mjs) | Saved views: loading, saving, publishing and protecting existing view files |

A few tests need Linux or macOS (named pipes, file permissions) and are skipped on Windows. CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs `npm test` on Linux and Windows with Node.js 24 and 26.

## Real-world demo: Harbor

Besides the small checkout test chart, the extension was tried on a real, public Helm chart: **[goharbor/harbor-helm](https://github.com/goharbor/harbor-helm)**, the official chart for the Harbor container registry. Its rendered `prod` profile is kept as a manual demo in [test/fixtures/harbor/prod/](test/fixtures/harbor/prod/): external database and Redis, scaled replicas, PVCs, PodDisruptionBudgets, a `ServiceMonitor` and a pre-upgrade hook `Job`.

To try it, ask Copilot to submit `test/fixtures/harbor/prod/contract.json` to the Helm Architecture canvas. Expect 35 resources and 30 relationships, with two diagnostics:
- a warning: Deployment `harbor-core` references Secret `harbor-ingress-tls`, which the chart does not render, so no edge is drawn
- an informational note: `ServiceMonitor` is neither a built-in kind nor a rendered CRD, so its scope is unknown and its declared namespace is used

## Submission contract (schema version 1)

The agent writes the manifest first and the contract last, into a fresh directory inside the workspace (for example `.cache/helm-architecture/checkout-prod-001/`). `manifestPath` is relative to the contract's directory. The contract has exactly three top-level fields: `schemaVersion`, `manifestPath` and `provenance`.

```json
{
  "schemaVersion": 1,
  "manifestPath": "manifests.yaml",
  "provenance": {
    "producer": "helm",
    "producerVersion": "v4.3.1+gc0d08d0",
    "chart": "charts/checkout",
    "release": "checkout",
    "profile": "prod",
    "namespace": "shop",
    "values": ["values/common.yaml", "values/prod.yaml"],
    "sourceRevision": null,
    "generatedAt": "2026-11-01T12:00:00Z",
    "mode": "client"
  }
}
```

The required provenance fields are:
- `producer`: `helm` or `other`
- `release` and `profile`: both must match `^[a-z][a-z0-9-]{0,39}$`
- `namespace`
- `generatedAt`: an RFC 3339 timestamp
- `mode`: `client` or `unknown`

Unknown fields and duplicate keys are rejected. Provenance paths are displayed, never opened.

Contracts written to the v2 specification may still carry `manifestSha256`. It is accepted when it has its v2 form (64 lowercase hexadecimal characters) and then ignored: it is not compared with the manifest, kept or returned, and the response carries one informational `CONTRACT_FIELD_IGNORED` diagnostic. New contracts leave it out.

Ceilings:

| Limit | Value |
| --- | --- |
| Contract | 64 KiB |
| Manifest | 10 MiB |
| Parse, and layout | 15 s each |
| YAML documents | 2,000 |
| Resources | 500 |
| Relationships | 2,000 |
| Alias expansions per document | 100 |

## Layout

```
.github/extensions/helm-architecture/   the extension: copy this folder to install it
  extension.mjs        SDK entry point (the only file that imports the SDK)
  INSTALL.md           installation steps for another repository
  AGENT-INSTRUCTIONS.md the agent workflow, the only copy (the action descriptions point to it)
  lib/                 canvas (action declarations), instance (shared handlers), loopback server,
                       renderer, icons, SVG safety,
                       ingestion (paths, contract, manifests, kubernetes, diagnostics, workers),
                       graph (relationships), view, diagram (DOT, legend, outline),
                       inspect (outline pages, details, cursors), reports (detailsPath files),
                       compare (semantic diff), publish (target rules, atomic writes, docs markers)
  panel/               panel HTML, CSS, JS and the bundled fixture image
  assets/icons/        Kubernetes icons (Apache-2.0, kubernetes/community), registry.json with origin and license per icon
.github/workflows/ci.yml                continuous integration: npm test on Linux and Windows
test/                  the four core node:test suites
test/fixtures/         the checkout chart's rendered output and edge-case variants (see its README)
test/fixtures/harbor/  real goharbor/harbor-helm output: the prod profile, kept as a manual demo
test/fixtures/views/   saved view files: valid and rejected cases for view-file.test.mjs
test/reference/        the accepted prod SVG, compared byte for byte
```
