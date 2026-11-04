# Helm Architecture canvas

A render-only GitHub Copilot canvas that turns agent-rendered Kubernetes manifests into an inspectable architecture diagram. The design and staged plan are in [Helm-Canvas-Specification-v2.md](Helm-Canvas-Specification-v2.md); progress is in [ACCEPTANCE.md](ACCEPTANCE.md).

**Current build: stage 2** (graph and diagram). The extension reads a submission contract and its manifest from the workspace, verifies the manifest digest, parses the YAML into a sanitized snapshot, derives relationships with evidence, and draws a self-contained SVG with Kubernetes icons, a legend and a text outline. Copilot still sees only the temporary `proof_render` action; `submit_manifests`, `inspect_graph` and `set_view` are registered in stage 3. Until then, use `npm run ingest`.

## Setup

```sh
npm run setup   # installs the extension's pinned dependencies (Viz.js, yaml) into .github/extensions/helm-architecture
npm install     # development tools only (Playwright); the extension does not need them
```

Then open this folder in VS Code with `chat.canvases.enabled` turned on. Copilot discovers the extension from `.github/extensions/`.

The extension never runs Helm. Helm is needed only on the agent side, to render charts, and in this repository only by `npm run fixtures:render` and `fixtures:check`.

## Commands

| Command | What it does |
| --- | --- |
| `npm test` | Unit and contract tests. Needs no Copilot host, Helm or network. |
| `npm run test:no-helm` | The same tests with an empty PATH, plus a check that `helm` cannot be started. |
| `npm run test:visual` | Playwright checks of the real panel (420 px, light and dark) and the standalone SVG, against accepted screenshots in `test/visual/screenshots/`. Uses the installed Microsoft Edge. `test:visual:update` accepts new screenshots after an intended change. |
| `npm run ingest -- <contractPath>...` | Submits contracts to a real canvas instance and prints each response. Options: `--resources` (resource IDs), `--graph` (relationships, evidence and diagnostics), `--svg <file>` (save the diagram), `--hide <Kind,...>` (hide kinds), `--panel` (keep running and print the panel URL). |
| `npm run fixtures:render` | Re-renders the Helm fixtures and rewrites their contracts (needs Helm). |
| `npm run fixtures:check` | Re-renders in memory and compares with the committed fixtures (needs Helm). |
| `npm run proof:offline` | Renders an icon with Helm, Python and Graphviz unreachable and the network blocked. Writes `test-results/stage0/`. |

## Submission contract (schema version 1)

The agent writes the manifest first, then the contract last, into a fresh directory inside the workspace (for example `.cache/helm-architecture/checkout-prod-001/`). `manifestPath` is relative to the contract's directory, and `manifestSha256` is the SHA-256 of the manifest's exact bytes.

```json
{
  "schemaVersion": 1,
  "manifestPath": "manifests.yaml",
  "manifestSha256": "<64 lowercase hex characters>",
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

Required provenance fields are `producer` (`helm` or `other`), `release`, `profile` (both `^[a-z][a-z0-9-]{0,39}$`), `namespace`, `generatedAt` (RFC 3339) and `mode` (`client` or `unknown`). Unknown fields and duplicate keys are rejected. Provenance paths are displayed, never opened.

Ceilings: 64 KiB per contract, 10 MiB per manifest, 15 s per parse and per layout, 2,000 YAML documents, 500 resources, 2,000 relationships and 100 alias expansions per document.

## Layout

```
.github/extensions/helm-architecture/   the installed extension
  extension.mjs        SDK entry point (the only file that imports the SDK)
  lib/                 canvas, instance, loopback server, renderer, icons, SVG safety,
                       ingestion (paths, contract, manifests, kubernetes, diagnostics, workers),
                       graph (relationships), view, diagram (DOT, legend, outline)
  panel/               panel HTML, CSS, JS and the bundled fixture image
  assets/icons/        Kubernetes icons (Apache-2.0, kubernetes/community), registry.json with origin and license per icon
test/                  node:test suites
test/fixtures/         the checkout chart, its rendered output and edge-case variants (see its README)
test/reference/        the accepted prod SVG, compared byte for byte
test/visual/           Playwright specs and accepted screenshots
scripts/               development tools: ingest, fixture rendering, icon import, Helm-free test run, offline proof
```
