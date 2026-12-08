# Installing the Cloud Architecture Designer canvas

The Cloud Architecture Designer canvas draws Kubernetes manifests as an inspectable architecture diagram inside VS Code's Copilot chat. It is a repository-scoped Copilot extension: it lives in your repository under `.github/extensions/cloud-architecture-designer/`.

## Requirements

| For | You need |
| --- | --- |
| The extension | VS Code desktop with Copilot, and the setting `chat.canvases.enabled` turned on. Tested with VS Code 1.144.1 and its bundled Copilot SDK. The extension runs on the Node.js that the Copilot host provides (tested with v24.22.1). Once `npm ci` has installed its two pinned dependencies (step 2 below: the renderer, Viz.js with Graphviz compiled to WebAssembly, and the YAML parser), it needs **no** Helm, Python, Graphviz or network access. |
| Rendering charts | **Helm**, but only on the agent's side: Copilot runs `helm template` in your terminal. Tested with Helm v4.3.1. |

## Install

1. Copy the folder `.github/extensions/cloud-architecture-designer/` into the same place in your repository. It holds this file, the code, the panel and the icons.
2. In the copied folder, run `npm ci` once. It installs the two pinned dependencies (the renderer and the YAML parser) exactly as recorded in its `package-lock.json`. If you forget, the canvas still opens and shows a **Setup needed** box with the command to copy, `npm ci --prefix "<the extension folder>"`.
3. If you want published diagrams in your docs, create `docs/architecture.md` with one marker pair per release and profile:
   ```markdown
   <!-- cloud-architecture-designer:<release>-<profile>:start -->
   <!-- cloud-architecture-designer:<release>-<profile>:end -->
   ```
   Also add `docs/diagrams/** -text` to `.gitattributes`, so published images and their view files keep their exact bytes and SHA-256.
4. In VS Code, run **Developer: Reload Window**, open a new Copilot chat and ask it to open the **Cloud Architecture Designer** canvas.

The agent workflow needs no setup. It ships in [AGENT-INSTRUCTIONS.md](AGENT-INSTRUCTIONS.md), and the canvas's action descriptions point Copilot to it. Copilot finds your chart from what you ask, or by looking for a `Chart.yaml`.

Your own `.github/copilot-instructions.md`, if you have one, is left alone: installing or using the extension never creates, replaces or edits it.

## Use

Ask Copilot, for example: *Render the checkout chart with prod values and submit it to the Cloud Architecture Designer canvas.* Then:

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
- A view file from a newer version of the extension, or one that belongs to another release and profile, is never overwritten. When two releases and profiles give the same file name (`checkout-api`/`prod` and `checkout`/`api-prod`), the second diagram is still shown, without the first one's view, and cannot be published until one of them is renamed.

The view file makes the view reproducible, not the image bytes. Those also depend on the extension's renderer version, the Helm version and the chart. The file's `generator` block records the versions that wrote it, and `submit_manifests` reports `generatorMatches`.

## Rendered files

Copilot renders each chart into a new folder under `.cache/cloud-architecture-designer/`. Helm's output can contain **real secret values** from your values files, so treat these folders like the values files themselves.

- When the canvas opens in a workspace, it writes `.cache/cloud-architecture-designer/.gitignore` containing `*` if that file is missing, so Git ignores the whole folder without any setup. An existing file at that name is never replaced. Ignoring keeps the folders out of commits, but does not encrypt or remove them. If Git still does not ignore the folder, each submission shows a `CACHE_NOT_IGNORED` warning: add `.cache/` to your `.gitignore`.
- On macOS and Linux, Copilot renders with `umask 077`, and the canvas makes `.cache/cloud-architecture-designer/` readable only by you, so other accounts on the computer cannot open the renders. On Windows, the folder has the same permissions as your project folder: keep projects with secrets inside your user folder.
- Copilot deletes each render folder as soon as the canvas has received it. The canvas keeps what it needs in memory and never reads the folder again. If Helm fails, Copilot deletes that folder without submitting it.
- The canvas's own report files, in `.cache/cloud-architecture-designer/reports/`, hold only sanitized details (never Secret values) and are deleted when the canvas closes.
- To remove anything left over, for example after an interrupted chat, delete `.cache/cloud-architecture-designer/` while the canvas is closed.

## Uninstall

1. Delete `.github/extensions/cloud-architecture-designer/`.
2. Delete `.cache/cloud-architecture-designer/`, which may hold leftover rendered manifests (see [Rendered files](#rendered-files)).
3. Reload the VS Code window.
