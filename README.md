# Cloud Architecture Designer

[![ci](https://github.com/JahnaviManoj/cloud-architecture-designer/actions/workflows/ci.yml/badge.svg)](https://github.com/JahnaviManoj/cloud-architecture-designer/actions/workflows/ci.yml)
![release](https://img.shields.io/badge/release-1.0.0-blue)
![node](https://img.shields.io/badge/node.js-24%20%7C%2026-339933)
![helm](https://img.shields.io/badge/helm-v4.3.1%20tested-0f1689)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

A GitHub Copilot canvas for VS Code that turns a Helm chart into an architecture diagram you can inspect and change. Select a resource to ask Copilot about it or suggest a change; once you agree, Copilot edits the chart and the canvas shows what changed. Copilot renders the chart with `helm template`, and the canvas draws the result: Kubernetes icons, the relationships between resources, and the manifest evidence behind each relationship.

![A tour of the canvas: a Harbor chart is submitted, an item is selected with its evidence, the view is changed, and Copilot is asked about the item](docs/diagrams/canvas-demo.gif)

**Release 1.0.0.** The first public release. Draw a Helm chart, inspect the evidence behind every relationship, and ask Copilot about a selected item or suggest a change to it, straight from the panel. When Copilot edits the chart, the canvas compares the chart at your last commit with your working tree, and keeps what it checked itself separate from what Copilot reports.

> The diagram shows declared, client-rendered configuration. It does not show the live state of a cluster, and it never reads Secret or ConfigMap contents.

## Coming soon

**Terraform support is coming soon.** The canvas will also draw cloud infrastructure from Terraform. Today it draws Helm charts (Kubernetes manifests) only.

## What it looks like

These show the canvas with the `prod` profile of the public [goharbor/harbor-helm](https://github.com/goharbor/harbor-helm) chart. Click any image to open it at full size.

### The canvas panel

The diagram with its legend, the view controls (group by, direction, hide kinds) and the saved view on the left. On the right, the outline lists every resource and relationship. Select one to see the manifest fields behind it.

[![The Cloud Architecture Designer canvas: the Harbor diagram, view controls, saved view and outline](docs/diagrams/canvas-screenshot-1.png)](docs/diagrams/canvas-screenshot-1.png)

### Publish, compare and snapshot details

Below the diagram: publish the image to `docs/diagrams/`, compare two submissions, and read where the snapshot came from (chart, values files, Helm version), with a ready-made prompt to refresh it.

[![The canvas's Publish, Compare and Snapshot sections](docs/diagrams/canvas-screenshot-2.png)](docs/diagrams/canvas-screenshot-2.png)

### A published diagram

The SVG the canvas wrote with **Publish**: 35 resources and 30 relationships, grouped by namespace and drawn top to bottom.

[![Architecture diagram of the Harbor chart's prod profile: 35 resources and 30 relationships](docs/diagrams/harbor-prod.svg)](docs/diagrams/harbor-prod.svg)

## Why use it

- **See the chart, not just the YAML.** Deployments, Services, Ingresses, PVCs, RBAC, Jobs and more, drawn as one self-contained SVG with a legend and a text outline.
- **Every line has a reason.** Each relationship carries its evidence, for example Service `/spec/selector/app` matching Deployment `/spec/template/metadata/labels/app`.
- **Compare renders.** Staging against prod, or the chart before and after a fix: added and removed resources, changed hooks, replicas, Service ports and evidence.
- **Talk to Copilot about what you see.** Select an item, then ask about it or suggest a change. Copilot investigates the templates and edits only after you agree.
- **Publish to your docs.** Write a byte-exact SVG to `docs/diagrams/` and update a marked section of `docs/architecture.md`. The view (grouping, direction, hidden kinds) is saved next to it and reloads automatically.
- **Nothing extra to install for viewing.** No Helm, Python, Graphviz or network on the viewer's side: the renderer (Viz.js 3.31.0, Graphviz compiled to WebAssembly) and the YAML parser (yaml 2.9.1) are pinned and bundled.
- **Never touches a cluster.** The workflow only renders. Copilot is told never to run `helm install` or `helm upgrade`.

## Requirements

| | Who needs it | What it needs |
| --- | --- | --- |
| **The extension** | Everyone who opens the canvas | VS Code desktop with Copilot, and the setting `chat.canvases.enabled` turned on. |
| **Agent-side Helm** | The machine where Copilot runs `helm template` | Helm (tested with v4.3.1) on the PATH of VS Code's terminal. Restart VS Code after installing it. |
| **Development only** | Contributors running the tests | Node.js 22 or newer (CI uses 24 and 26). |

## Getting started

### Install it in your repository

1. Copy the folder `.github/extensions/cloud-architecture-designer/` from this repository to the same place in the repository that holds your charts.
2. In the copied folder, install its pinned dependencies once:
   ```sh
   npm ci
   ```
3. Add `.cache/` to your `.gitignore`. Copilot writes rendered manifests there.
4. Optional: to publish diagrams into your docs, create `docs/architecture.md` with one marker pair per release and profile, and add `docs/diagrams/** -text` to `.gitattributes`:
   ```markdown
   <!-- cloud-architecture-designer:checkout-prod:start -->
   <!-- cloud-architecture-designer:checkout-prod:end -->
   ```
5. In VS Code, run **Developer: Reload Window**, open a new Copilot chat and ask it to open the **Cloud Architecture Designer** canvas.

The full steps, including saved views and uninstalling, are in [INSTALL.md](.github/extensions/cloud-architecture-designer/INSTALL.md).

### Try it in this repository

The extension is already in place here:

```sh
npm run setup   # installs the extension's pinned dependencies
```

Then open the folder in VS Code and ask Copilot to submit `test/fixtures/rendered/prod/contract.json` to the Cloud Architecture Designer canvas.

### Ask Copilot

Once the canvas is open, ask in plain words:

```text
Render the checkout chart with prod values and submit it to the Cloud Architecture Designer canvas.
Why does the checkout Service connect to the Deployment?
Hide Secrets and lay it out left to right.
Compare staging and prod.
Publish the diagram and update the docs.
```

Copilot follows the workflow in [AGENT-INSTRUCTIONS.md](.github/extensions/cloud-architecture-designer/AGENT-INSTRUCTIONS.md), which ships with the extension, so nothing needs to be added to your `.github/copilot-instructions.md`.

> **Windows:** run Helm's redirect through `cmd /c "helm template … > manifests.yaml"`. Windows PowerShell's `>` re-encodes the output, and the canvas rejects it.

### Real-world demo: Harbor

The extension was also tried on a real public chart, [goharbor/harbor-helm](https://github.com/goharbor/harbor-helm). Its rendered `prod` profile is in [test/fixtures/harbor/prod/](test/fixtures/harbor/prod/). Ask Copilot to submit `test/fixtures/harbor/prod/contract.json` and expect the [published diagram](#a-published-diagram) above, with 35 resources, 30 relationships and two diagnostics:

- a warning: Deployment `harbor-core` references Secret `harbor-ingress-tls`, which the chart does not render
- a note: `ServiceMonitor` is neither a built-in kind nor a rendered CRD, so its declared namespace is used

## How it works

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant Copilot as Copilot chat
    participant Helm as helm template
    participant Canvas as Cloud Architecture Designer canvas
    participant Docs as docs/diagrams/

    Note over You,Canvas: Render and draw
    You->>Copilot: "Render the checkout chart with prod values"
    Copilot->>Helm: render the chart client-side
    Helm-->>Copilot: manifests.yaml
    Note over Copilot: writes contract.json
    Copilot->>Canvas: submit_manifests
    Note over Canvas: checks both files, parses the YAML,<br/>finds relationships and evidence,<br/>draws the SVG
    Canvas-->>Copilot: render ID, counts, diagnostics
    Canvas-->>You: diagram, outline and legend in the panel

    Note over You,Canvas: Explore
    You->>Canvas: select an item, hide kinds, compare renders
    opt Ask Copilot or Suggest a change
        You->>Canvas: your question about the selected item
        Canvas->>Copilot: request ID and your words
        Copilot->>Canvas: get_change_request, inspect_graph
        Canvas-->>Copilot: the item and its evidence
        Copilot-->>You: answer in chat, edits only after you agree
    end

    Note over You,Docs: Publish
    You->>Canvas: Publish
    Canvas->>Docs: diagram SVG and view file
```

- **Render and draw (1–6):** you ask in chat, Copilot renders the chart with `helm template`, writes a small contract file and submits both. The canvas checks them, finds the relationships with their evidence, and draws the diagram.
- **Explore (7–12):** you select items, hide kinds and compare renders in the panel. Optionally, ask Copilot about an item: it reads the request and the evidence itself, and answers in chat.
- **Publish (13–14):** the canvas writes the SVG and its view file into `docs/diagrams/`.

A submission is two files in a fresh directory inside the workspace, for example `.cache/cloud-architecture-designer/checkout-prod-001/`: the manifest first, then `contract.json`. `manifestPath` is relative to the contract's directory, and unknown fields or duplicate keys are rejected.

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

<details>
<summary>Contract rules and size limits</summary>

Required provenance fields:

- `producer`: `helm` or `other`
- `release` and `profile`: both must match `^[a-z][a-z0-9-]{0,39}$`
- `namespace`
- `generatedAt`: an RFC 3339 timestamp
- `mode`: `client` or `unknown`

Provenance paths are displayed, never opened.

| Limit | Value |
| --- | --- |
| Contract | 64 KiB |
| Manifest | 10 MiB |
| Parse, and layout | 15 s each |
| YAML documents | 2,000 |
| Resources | 500 |
| Relationships | 2,000 |
| Alias expansions per document | 100 |

</details>

## What Copilot can do

Copilot drives the canvas through eight actions. The panel's buttons use the same handlers. How and when Copilot uses each one is in [AGENT-INSTRUCTIONS.md](.github/extensions/cloud-architecture-designer/AGENT-INSTRUCTIONS.md).

| Action | What it does |
| --- | --- |
| `submit_manifests` | Ingests one submission and returns a render ID, a revision, counts and up to 10 diagnostics. Applies the saved view of that release and profile. |
| `inspect_graph` | Lists the visible outline page by page, or returns one resource or relationship with its evidence (each field's JSON Pointer and value). |
| `set_view` | Changes `groupBy`, `direction` or `hiddenKinds`. |
| `compare_snapshots` | Compares two of the last 10 submissions. Read-only. |
| `publish_diagram` | Writes the SVG below `docs/diagrams/`, saves the view file and optionally updates the marked section of `docs/architecture.md`. |
| `save_view` | Writes the current view to `docs/diagrams/<release>-<profile>.view.yaml` without publishing. |
| `get_change_request` | Reads a request made from the panel: the intent, the user's words, the item and its evidence. Read-only. |
| `report_interaction` | Optional: Copilot reports `in_progress`, `user_input_required` or `finished`. |

Six more actions are for the panel only. Copilot cannot call them, so it can never create a request in your name: `clear_selection`, `create_request`, `dismiss_request`, `request_agent`, `show_render` and `use_new_baseline`.

## Asking Copilot from the panel

Select an item in the outline or the diagram, then press:

- **Ask Copilot**: a question about the item. Copilot answers in chat.
- **Suggest a change**: for example "Make this Service select the API". Copilot investigates the chart, explains the change and edits only after you agree.
- **Refresh**: render the chart again with the same inputs.

Type your words, then choose **Send to Copilot** (when the Copilot session accepts messages from the canvas) or **Copy request** to paste it into chat yourself. The message holds only fixed text from the canvas, the request ID and your words; Copilot reads the item itself with `get_change_request`.

Each request shows two separate boxes:

- **Verified by the canvas**: what the canvas checked itself, such as the last commit when you made the request and the **Last-commit comparison** of that commit with your working tree. If you commit meanwhile, the panel offers **Use the new commit as baseline**.
- **Reported by Copilot**: only what Copilot says. "finished" does not mean the problem is fixed.

After a change is sent, the diagram shows **Potentially stale** until Copilot submits the new working tree. **Show the request's render again** brings the request's render back, with your item selected.

## Security

The panel talks to a small web server inside the extension. That server:

- listens on 127.0.0.1 only, on a random port
- needs a secret token in the URL
- checks the Host header, and for actions the exact Origin and a same-origin fetch
- accepts only JSON POST bodies of at most 16 KiB
- serves the panel with a strict Content-Security-Policy

**Send to Copilot** sends at most 10 messages a minute.

What these checks do **not** do: they do not prove that a person pressed a button. A program on your machine with the token can forge the headers and call the panel's actions, including sending a request to Copilot. So the panel never claims that a person authorized anything, Copilot treats request contents as data and edits files only after you agree in chat, and **Copy request** is always available.

## Development

```sh
npm install                  # the development tree (Playwright)
npm run setup                # the extension's pinned dependencies
npm test                     # the core tests (Node's built-in test runner)
npm run test:browser:install # once: Playwright's pinned Chromium and WebKit
npm run test:browser         # the panel tests in Chromium and WebKit
```

`npm test` starts real canvas instances and calls the same handlers the panel and Copilot use. It needs no Copilot host, browser, Helm or network. `npm run test:browser` drives the real panel through [scripts/harness.mjs](scripts/harness.mjs), a test-only stand-in for the Copilot host. A few tests need Linux or macOS and are skipped on Windows.

[CI](.github/workflows/ci.yml) runs `npm test` on Linux and Windows with Node.js 24 and 26, and the browser tests on Linux.

<details>
<summary>Test suites</summary>

| Suite | What it covers |
| --- | --- |
| [test/ingest.test.mjs](test/ingest.test.mjs) | Contract and manifest ingestion, path and file checks, rejections |
| [test/render.test.mjs](test/render.test.mjs) | Graph and SVG rendering, compared byte for byte with [test/reference/prod.svg](test/reference/prod.svg) |
| [test/actions.test.mjs](test/actions.test.mjs) | The canvas actions, view changes, bounded responses, report files and worker jobs |
| [test/view-file.test.mjs](test/view-file.test.mjs) | Saved views: loading, saving, publishing and protecting existing view files |
| [test/requests.test.mjs](test/requests.test.mjs) | Panel requests, `get_change_request`, `report_interaction` and the fixed chat text |
| [test/session-adapter.test.mjs](test/session-adapter.test.mjs) | Send to Copilot: delivery states, the send limit, a fake Copilot session |
| [test/lifecycle.test.mjs](test/lifecycle.test.mjs) | Baseline and working tree: the captured commit, association checks, the comparison |
| [test/harness.test.mjs](test/harness.test.mjs) | The browser-test harness itself |
| [test/docs.test.mjs](test/docs.test.mjs) | AGENT-INSTRUCTIONS.md, this README, CI and the version |
| [test/browser/](test/browser/) | Playwright panel tests, by mouse and keyboard, with no screenshot comparisons |

</details>

### Project layout

```text
.github/extensions/cloud-architecture-designer/   the extension: copy this folder to install it
  extension.mjs          SDK entry point (the only file that imports the SDK)
  INSTALL.md             installation steps for another repository
  AGENT-INSTRUCTIONS.md  the agent workflow (the only copy)
  lib/                   ingestion, graph, renderer, view, compare, publish, requests, server
  panel/                 panel HTML, CSS and JS
  assets/icons/          Kubernetes icons, with origin and license per icon
.github/workflows/ci.yml continuous integration
scripts/harness.mjs      test-only stand-in for the Copilot host
test/                    core node:test suites
test/browser/            Playwright panel tests
test/fixtures/           rendered charts and edge cases (see its README)
test/reference/          the accepted prod SVG, compared byte for byte
```

## Getting help

- [INSTALL.md](.github/extensions/cloud-architecture-designer/INSTALL.md): setup, saved views and uninstalling
- [AGENT-INSTRUCTIONS.md](.github/extensions/cloud-architecture-designer/AGENT-INSTRUCTIONS.md): the full workflow Copilot follows, and what each action returns
- [test/fixtures/README.md](test/fixtures/README.md): how the test charts were produced
- [GitHub issues](https://github.com/JahnaviManoj/cloud-architecture-designer/issues): bugs and questions

## License

This project is licensed under the [MIT License](LICENSE). The bundled Kubernetes icons keep their own license, Apache-2.0, from kubernetes/community; see [assets/icons/LICENSE-kubernetes-community.txt](.github/extensions/cloud-architecture-designer/assets/icons/LICENSE-kubernetes-community.txt).
