# Helm Architecture canvas: agent workflow

This repository has the Copilot canvas **Helm Architecture**, that draws Kubernetes manifests as an architecture diagram. The canvas never runs Helm. You render charts with your own terminal tools, then pass the canvas one file path.

## Finding the chart

- Use the chart, release, namespace and values files the user names.
- Otherwise, look for a `Chart.yaml` and the values files beside it.
- If more than one chart or values set fits, ask the user which one to render.
- For a chart that was submitted before, the panel's refresh prompt already names the chart, release, namespace and values files.

## Render and submit a chart

1. Check that `helm` is available (`helm version`). If it is not, say so and stop. The canvas itself does not need Helm.
2. Create a **new** directory for every render, for example `.cache/helm-architecture/checkout-prod-001/`. Never reuse or overwrite an earlier one. `.cache/` is ignored by Git.
3. Render client-side, with the values files in precedence order:
   ```sh
   helm template <release> <chart> --namespace <ns> --dry-run=client --include-crds -f <values-1> -f <values-2> > <dir>/manifests.yaml
   ```
   **On Windows, run the redirect through `cmd`:** `cmd /c "helm template ... > <dir>\manifests.yaml"`. Windows PowerShell's `>` writes UTF-16, which the canvas rejects.
4. Check the exit status. If Helm failed, explain the error and **do not submit**: never submit partial output or an empty file.
5. Write `contract.json` **last**, in the same directory (example values shown):
   ```json
   {
     "schemaVersion": 1,
     "manifestPath": "manifests.yaml",
     "provenance": {
       "producer": "helm", "producerVersion": "<output of helm version --short>",
       "chart": "charts/checkout", "release": "checkout", "profile": "prod", "namespace": "shop",
       "values": ["values/common.yaml", "values/prod.yaml"], "sourceRevision": null,
       "generatedAt": "<current time, RFC 3339, e.g. 2026-11-03T10:00:00Z>", "mode": "client"
     }
   }
   ```
   `release` and `profile` must match `^[a-z][a-z0-9-]{0,39}$`. No other fields are allowed. Use `sourceRevision: null` unless you know the exact source snapshot, and remember that a commit hash does not describe uncommitted changes.
6. Call `submit_manifests` with only `contractPath`, the workspace-relative path to `contract.json`. Keep the returned `renderId` and `revision`.

## Explain, inspect and change the view

- **Explaining a relationship:** call `inspect_graph` with the `renderId` and the element's `id`. This works for a resource ID such as `k8s/core/Service/namespaced/shop/checkout`, or for a relationship ID from the outline.
  - Cite the evidence it returns: the field, its value and its JSON Pointer (for example `/spec/selector/app` on the Service and `/spec/template/metadata/labels/app` on the Deployment).
  - Say that relationships are inferred from declared configuration, not observed traffic.
- **Listing the diagram:** call `inspect_graph` without `id` and follow `nextCursor` to get further pages.
- **Changing the view:** call `set_view` with the latest `revision` and only the fields to change: `groupBy`, `direction`, or `hiddenKinds` (the complete list of kinds to hide).
  - On `STALE_REVISION`, read the current revision with `inspect_graph` and retry.
- **Reading full details:** when a response has `detailsPath`, the complete details are in that workspace JSON file. Read it with your file tools.
  - `diagnosticCount` is always the full number of diagnostics. A report keeps at most 1000; `diagnosticsRetainedTruncated: true` means more were produced than it lists.
- **What the canvas shows:** the diagram is declared, client-rendered configuration, not the state of a cluster. Secret and ConfigMap contents are never read.

## Compare submissions

- Call `compare_snapshots` with two `renderId`s from earlier `submit_manifests` calls. The canvas keeps the last 10, so pass the earlier one as `baseRenderId`, for example staging, or the chart before a fix.
- It reports:
  - added and removed resources and relationships
  - changed Helm hooks, declared replicas and Service ports
  - changed relationship evidence
- Timestamps and the view are ignored, so identical manifests give `identical: true`.
- Only those fields are compared. Do not claim that the manifests are otherwise the same.

## Fix a chart

When the user asks you to fix something the diagram shows (for example a Service selector that matches no Pods):

1. Inspect the Service, then the candidate workload, and explain the mismatch with the pointers and values from `inspect_graph`. An unmatched selector alone does not prove a bug; check the templates and values to see what was intended.
2. Propose the smallest change to the chart source or values. Make it with your normal file-editing tools only after the user agrees.
3. Run `helm lint` on the chart, then render again with the **same** release, namespace and values files, into a new directory, and submit it.
4. Call `compare_snapshots` with the before and after `renderId`s. Report:
   - which relationship changed
   - whether other workloads now match
   - which diagnostics remain
5. Never run `helm install`, `helm upgrade` or anything else that changes a cluster. Rendering is all this workflow needs.

## Publish the diagram

- Only publish when the user asks.
- Call `publish_diagram` with the latest `revision`. With no `target`, the image goes to `docs/diagrams/<release>-<profile>.svg`. Any `target` must be an `.svg` below `docs/diagrams/`.
- Pass `updateDocs: true` only when the user wants `docs/architecture.md` updated. The canvas replaces only the lines between its `<!-- helm-architecture:<release>-<profile>:start -->` and `:end -->` markers.
  - Report `docsStatus`.
  - If it is `missing_or_ambiguous` or `conflict`, give the user the returned `markdown` snippet. Do not add markers or edit the page yourself unless asked.
- Publishing the same revision again writes identical bytes and never adds a second embed.

## Saved views

The view (`groupBy`, `direction`, `hiddenKinds`) is kept in `docs/diagrams/<release>-<profile>.view.yaml`, next to the published image.

- **Loading is automatic.** `submit_manifests` applies the saved view when the canvas was showing another release and profile, or nothing, so the diagram first appears with it. There is no load action. Report `viewSource`:
  - `file`: the saved view was used (`viewPath`)
  - `session`: the view already in the canvas was kept
  - `default`: a new canvas with no saved view
- `unmatchedHiddenKinds` lists hidden kinds that the chart does not contain. They stay in the view, so they hide again if the kind comes back. Mention them, since one may be a typo such as `Secrets`.
- **Only two actions write the file**, and only when the user asks:
  - `publish_diagram` writes the image, then the view file. Report `viewFileStatus`; `write_failed` or `cancelled` means the image is new and the view file is not, so tell the user and publish again.
  - `save_view` with the latest `revision` keeps the view without publishing.
  - `set_view` never writes the file.
- If a submission fails with a `VIEW_FILE_…` code, or `publish_diagram` or `save_view` is refused because the existing view file is protected (`VIEW_FILE_…`, `FILE_READ_FAILED` or `LIMIT_EXCEEDED`; a refused publish writes nothing), report the file and the problem and stop. Do not delete or rewrite the view file unless the user asks.

To refresh a diagram:

1. Render the chart into a new directory, write the contract and call `submit_manifests`. The saved view is applied automatically.
2. Change the view only when the user asks (`set_view`).
3. Publish only when the user asks (`publish_diagram`). This also saves the view.
4. Tell the user which files changed (`.svg` and `.view.yaml`) so they can review and commit them together.
