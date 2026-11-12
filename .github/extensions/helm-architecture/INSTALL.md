# Installing the Helm Architecture canvas

The Helm Architecture canvas draws Kubernetes manifests as an inspectable architecture diagram inside VS Code's Copilot chat. It is a repository-scoped Copilot extension: it lives in your repository under `.github/extensions/helm-architecture/`.

## Requirements

| For | You need |
| --- | --- |
| The extension | VS Code desktop with Copilot, and the setting `chat.canvases.enabled` turned on. Tested with VS Code 1.144.1 and its bundled Copilot SDK. The extension runs on the Node.js that the Copilot host provides (tested with v24.22.1). It needs **no** Helm, Python, Graphviz or network access: the renderer (Viz.js, Graphviz compiled to WebAssembly) and the YAML parser are included. |
| Rendering charts | **Helm**, but only on the agent's side: Copilot runs `helm template` in your terminal. Tested with Helm v4.3.1. |

## Install

1. Unzip the release archive at the root of your repository. It contains only `.github/extensions/helm-architecture/`, which holds this file, the code, the panel, the icons and the pinned dependencies. Nothing needs to be installed with npm.
2. Optional, but recommended: check the files against the published list. Every file's SHA-256 is in `helm-architecture-<version>.files.json`, published next to the archive.
3. Add `.cache/` to your `.gitignore`. Copilot writes rendered manifests there, and the canvas writes its temporary report files there.
4. If you want published diagrams in your docs, create `docs/architecture.md` with one marker pair per release and profile:
   ```markdown
   <!-- helm-architecture:<release>-<profile>:start -->
   <!-- helm-architecture:<release>-<profile>:end -->
   ```
   Also add `docs/diagrams/** -text` to `.gitattributes`, so published images and their view files keep their exact bytes and SHA-256.
5. In VS Code, run **Developer: Reload Window**, open a new Copilot chat and ask it to open the **Helm Architecture** canvas.

The agent workflow needs no setup. It ships in [AGENT-INSTRUCTIONS.md](AGENT-INSTRUCTIONS.md), and the canvas's action descriptions point Copilot to it. Copilot finds your chart from what you ask, or by looking for a `Chart.yaml`.

Your own `.github/copilot-instructions.md`, if you have one, is left alone: installing or using the extension never creates, replaces or edits it.

## Use

Ask Copilot, for example: *Render the checkout chart with prod values and submit it to the Helm Architecture canvas.* Then:

- *Why does the checkout Service connect to the Deployment?* (`inspect_graph`)
- *Hide Secrets and lay it out left to right.* (`set_view`)
- *Compare staging and prod.* (`compare_snapshots`)
- *Publish the diagram and update the docs.* (`publish_diagram`)
- *Keep this view without publishing.* (`save_view`)

The panel offers the same inspection, view, compare, save and publish controls. The diagram shows declared, client-rendered configuration, not the state of a cluster.

## Saved views

Publishing writes two files that belong together: the image, `docs/diagrams/<release>-<profile>.svg`, and its view, `docs/diagrams/<release>-<profile>.view.yaml`. The view file records the grouping, the direction and the hidden kinds. Commit both.

- The next time that release and profile is shown in a new canvas, the saved view is applied automatically, before the diagram is first drawn.
- Changing the view does not write the file. Only publishing and `save_view` (the panel's **Save view** button) do.
- A kind the view hides stays hidden when the chart adds more resources of that kind.
- A view file from a newer version of the extension, or one that belongs to another release and profile, is never overwritten.

The view file makes the view reproducible, not the image bytes. Those also depend on the extension's renderer version, the Helm version and the chart. The file's `generator` block records the versions that wrote it, and `submit_manifests` reports `generatorMatches`.

## Uninstall

Delete `.github/extensions/helm-architecture/` and reload the VS Code window.
