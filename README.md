# Helm Architecture canvas

A render-only GitHub Copilot canvas that turns agent-rendered Kubernetes manifests into an inspectable architecture diagram. The design and staged plan are in [Helm-Canvas-Specification-v2.md](Helm-Canvas-Specification-v2.md); the evidence for every stage is in [ACCEPTANCE.md](ACCEPTANCE.md).

**Release 1.0.0.** Copilot renders a chart with Helm and submits the result. The extension then:
- reads the submission contract and its manifest from the workspace
- parses the YAML into a sanitized snapshot and derives relationships, each with its manifest evidence
- draws a self-contained SVG with Kubernetes icons, a legend and a text outline

Submissions can be inspected, re-viewed, compared and published into `docs/`.

## Two separate setups

| | Who needs it | What it needs |
| --- | --- | --- |
| **The extension** | Everyone who opens the canvas | VS Code desktop with Copilot and `chat.canvases.enabled`. Nothing else: no Helm, Python, Graphviz or network. The renderer (Viz.js 3.31.0, Graphviz compiled to WebAssembly) and the YAML parser (yaml 2.9.1) are pinned and bundled. |
| **Agent-side Helm** | The machine where Copilot runs `helm template` | Helm (tested with v4.3.1) on the PATH of VS Code's terminal. Restart VS Code after installing it. |

## Install the release

1. Get the release archive. Build it with `npm run package`, which writes `dist/helm-architecture-1.0.0.zip` next to its file list and SHA-256, or take the `release-package` artifact from a CI run.
2. Unzip it at the root of the repository that holds your charts. It contains only `.github/extensions/helm-architecture/`.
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
| `publish_diagram({expectedRevision, target?, updateDocs?})` | Writes the exact SVG of that revision below `docs/diagrams/`, by default `docs/diagrams/<release>-<profile>.svg`. Returns its SHA-256 and a Markdown embed. With `updateDocs`, it replaces only the marked section of [docs/architecture.md](docs/architecture.md). Also writes the view file (`viewFileStatus`). |
| `save_view({expectedRevision})` | Writes the current view to `docs/diagrams/<release>-<profile>.view.yaml` without publishing. |

Details that do not fit a response are written to `.cache/helm-architecture/reports/<instance>/`, and the response names the file as `detailsPath`. These files are deleted when the canvas closes.

Published images are written through a temporary file and a rename. The docs update needs exactly one pair of marker lines, re-reads the page just before writing, and never adds markers. `.gitattributes` keeps `docs/diagrams/**` byte-exact, so a committed image keeps the SHA-256 it was published with.

Each published image has a view file next to it, for example [docs/diagrams/checkout-prod.view.yaml](docs/diagrams/checkout-prod.view.yaml): the grouping, direction and hidden kinds that produced it. It is loaded automatically when that release and profile is next shown in a canvas, and written only by `publish_diagram` and `save_view`, never by a view change. It makes the view reproducible, not the image bytes, which also depend on the renderer, Helm and the chart; its `generator` block records the versions that wrote it. A view file from a newer extension, or one owned by another release and profile, is never overwritten.

The agent's workflow (find the chart, render with Helm, contract, submit, inspect, compare, fix, publish) is in [AGENT-INSTRUCTIONS.md](.github/extensions/helm-architecture/AGENT-INSTRUCTIONS.md), the only copy. It ships with the extension, and the action descriptions point Copilot to it, so nothing is copied into `.github/copilot-instructions.md`. On Windows, redirect Helm's output through `cmd /c "helm template … > manifests.yaml"`, because Windows PowerShell's `>` re-encodes it.

The workspace root is the Copilot session's working directory. In a multi-root workspace, that is the folder the session started in.

## Development commands

```sh
npm install                 # development tools (Playwright)
npm run setup               # the extension's pinned dependencies, into .github/extensions/helm-architecture
npm run test:visual:install # Playwright's pinned Chromium and WebKit, once
```

| Command | What it does |
| --- | --- |
| `npm test` | Unit and contract tests. Needs no Copilot host, Helm or network. |
| `npm run test:no-helm` | The same tests with an empty PATH, plus a check that `helm` cannot be started. |
| `npm run test:visual` | Playwright in Chromium and WebKit: the real panel at 420 px in light and dark, the standalone SVG, panel interactions, and recovery and isolation. Playwright starts `scripts/harness.mjs`, a test-only stand-in for the Copilot host. Screenshots are compared with `test/visual/screenshots/<name>-<browser>-<platform>.png`, and traces of failed tests are kept in `test-results/playwright/`. `test:visual:update` accepts new screenshots after an intended change; review them before committing. |
| `npm run package` | Builds `dist/helm-architecture-<version>.zip` with its file list (`.files.json`, a SHA-256 per file) and `.zip.sha256`. Checks the exact dependency pins against the lockfile and `node_modules` first. The same sources give the same archive. |
| `npm run package:verify` | Checks the archive against its SHA-256, file list and the current sources. Unpacks it into an empty folder outside the repository and runs open → submit → inspect → set_view → compare → publish → close → reopen → submit (the saved view comes back), with an empty PATH and the network blocked. Writes `test-results/stage5/package-verify.json`. |
| `npm run package:workspace -- <folder>` | Unpacks the archive into a new folder set up as a fresh repository, for a clean VS Code install test. It adds the checkout chart, a docs page with markers, `.gitignore` and `.gitattributes`, and no Copilot instructions file. |
| `npm run ingest -- <contractPath>...` | Calls the registered actions on a real canvas instance and prints each response. Options:<br>- `--resources`, `--graph`<br>- `--hide <Kind,...>`, `--inspect <id\|outline>`<br>- `--compare`, `--publish` (with `--target <path>` and `--update-docs`)<br>- `--svg <file>`, `--panel`, `--workspace <dir>` |
| `npm run fixtures:render` / `fixtures:check` | Re-renders the Helm fixtures (needs Helm): `render` rewrites them, `check` compares byte for byte. |
| `npm run proof:offline` | Renders an icon with Helm, Python and Graphviz unreachable and the network blocked. Writes `test-results/stage0/`. |

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs four jobs:
- **unit:** the unit tests and the offline proof on Linux and Windows
- **fixtures:** the fixture check with Helm v4.3.1
- **visual:** Chromium and WebKit on Linux
- **package:** the package build and the clean-install check

The visual job compares Linux screenshots once they are committed. To create them, run the workflow manually with **update-screenshots**, then download, review and commit the `linux-screenshots` artifact.

## Real-world test chart: Harbor

Besides the small checkout test chart, the extension was tested against a real, public Helm chart: **[goharbor/harbor-helm](https://github.com/goharbor/harbor-helm)**, the official chart for the Harbor container registry.

Five profiles were rendered, each with its own `manifests.yaml`, `contract.json` and `expected.json`:

| Profile | Values | What it tests |
| --- | --- | --- |
| `staging` | common, staging | Ingress entry, internal Postgres and Redis |
| `prod` | common, prod | External DB and Redis, scaled replicas, PVCs, PDBs, a `ServiceMonitor`, a pre-upgrade hook `Job` |
| `nodeport` | common, nodeport | No Ingress: traffic enters through a NodePort Service |
| `gateway` | common, gateway | An `HTTPRoute` entry point (a custom kind) |
| `chart-defaults` | none | The chart exactly as shipped |

[test/fixtures/harbor/variants/](test/fixtures/harbor/variants/) adds 16 edge cases made from `prod`, such as a broken selector, a missing Secret, an unknown contract field and malformed YAML. Each one checks that the canvas draws the right warning or rejects the submission with the right error.

The rendered files are committed, so `npm test` runs [test/harbor.test.mjs](test/harbor.test.mjs) against them without Helm. How to re-render them, and the upstream chart quirks found along the way, are in [test/fixtures/harbor/README.md](test/fixtures/harbor/README.md). What to check by hand is in [test/fixtures/harbor/TESTING.md](test/fixtures/harbor/TESTING.md).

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
.github/extensions/helm-architecture/   the extension, as packaged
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
.github/workflows/ci.yml                continuous integration
docs/                  the checkout architecture page, its published diagram and the diagram's saved view
test/                  node:test suites, one per stage
test/fixtures/         the checkout chart, its rendered output and edge-case variants (see its README)
test/fixtures/harbor/  real goharbor/harbor-helm output: five profiles and 16 variants (see its README)
test/fixtures/views/   saved view files: valid and rejected cases for view-file.test.mjs
test/reference/        the accepted prod SVG, compared byte for byte
test/visual/           Playwright specs, the harness client and accepted screenshots
scripts/               development tools: ingest, fixtures, icons, Helm-free tests, offline proof,
                       harness (Playwright), package, package verification, zip
```
