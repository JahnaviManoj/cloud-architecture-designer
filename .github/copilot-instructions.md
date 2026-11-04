# Helm Architecture canvas: agent workflow

This repository has a Copilot canvas, **Helm Architecture**, that draws Kubernetes manifests as an architecture diagram. The canvas never runs Helm. You render charts with your own terminal tools, then pass the canvas one file path.

## Render and submit a chart

1. Check that `helm` is available (`helm version`). If it is not, say so and stop. The canvas itself does not need Helm.
2. Create a **new** directory for every render, for example `.cache/helm-architecture/checkout-prod-001/`. Never reuse or overwrite an earlier one. `.cache/` is ignored by Git.
3. Render client-side, with the values files in precedence order:
   ```sh
   helm template <release> <chart> --namespace <ns> --dry-run=client --include-crds -f <values-1> -f <values-2> > <dir>/manifests.yaml
   ```
   **On Windows, run the redirect through `cmd`:** `cmd /c "helm template ... > <dir>\manifests.yaml"`. Windows PowerShell's `>` re-encodes the output (as UTF-16, or UTF-8 with a byte-order mark), which the canvas rejects or which no longer matches Helm's bytes.

   For the test chart in this repository:
   - release `checkout`, chart `charts/checkout`, namespace `shop`
   - run from `test/fixtures/source`, with values `values/common.yaml` then `values/prod.yaml` (or `values/staging.yaml`)
   - write the output to the workspace-root `.cache/` directory, not inside `test/fixtures`

   A correct prod render has SHA-256 `33ca12bcbfd6765a7cc50c0a5b77a8ef810cc4d23c08ba1aae1c5e6d642136cb`, the same as `test/fixtures/rendered/prod/manifests.yaml`.
4. Check the exit status. If Helm failed, explain the error and **do not submit**: never submit partial output or an empty file.
5. Compute the SHA-256 of the exact bytes of `manifests.yaml`, as 64 lowercase hex characters. On Windows, use `(Get-FileHash <file> -Algorithm SHA256).Hash.ToLower()`. Do not re-encode or rewrite the file afterwards.
6. Write `contract.json` **last**, in the same directory:
   ```json
   {
     "schemaVersion": 1,
     "manifestPath": "manifests.yaml",
     "manifestSha256": "<hex>",
     "provenance": {
       "producer": "helm", "producerVersion": "<output of helm version --short>",
       "chart": "charts/checkout", "release": "checkout", "profile": "prod", "namespace": "shop",
       "values": ["values/common.yaml", "values/prod.yaml"], "sourceRevision": null,
       "generatedAt": "<current time, RFC 3339, e.g. 2026-11-03T10:00:00Z>", "mode": "client"
     }
   }
   ```
   `release` and `profile` must match `^[a-z][a-z0-9-]{0,39}$`. No other fields are allowed. Use `sourceRevision: null` unless you know the exact source snapshot, and remember that a commit hash does not describe uncommitted changes.
7. Call `submit_manifests` with only `contractPath`, the workspace-relative path to `contract.json`. Keep the returned `renderId` and `revision`.

## Explain, inspect and change the view

- **Explaining a relationship:** call `inspect_graph` with the `renderId` and the element's `id`. This works for a resource ID such as `k8s/core/Service/namespaced/shop/checkout`, or for a relationship ID from the outline.
  - Cite the evidence it returns: the field, its value and its JSON Pointer (for example `/spec/selector/app` on the Service and `/spec/template/metadata/labels/app` on the Deployment).
  - Say that relationships are inferred from declared configuration, not observed traffic.
- **Listing the diagram:** call `inspect_graph` without `id` and follow `nextCursor` to get further pages.
- **Changing the view:** call `set_view` with the latest `revision` and only the fields to change: `groupBy`, `direction`, or `hiddenKinds` (the complete list of kinds to hide).
  - On `STALE_REVISION`, read the current revision with `inspect_graph` and retry.
- **Reading full details:** when a response has `detailsPath`, the complete details are in that workspace JSON file. Read it with your file tools.
- **What the canvas shows:** the diagram is declared, client-rendered configuration, not the state of a cluster. Secret and ConfigMap contents are never read.

## Compare submissions

- Call `compare_snapshots` with two `renderId`s from earlier `submit_manifests` calls. The canvas keeps the last 10, so pass the earlier one as `baseRenderId`, for example staging, or the chart before a fix.
- It reports:
  - added and removed resources and relationships
  - changed Helm hooks, declared replicas and Service ports
  - changed relationship evidence
- Timestamps, digests and the view are ignored, so identical manifests give `identical: true`.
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

For the test chart, the broken-selector case is rendered with `values/common.yaml`, `values/prod.yaml`, then `variants/broken-selector.yaml`. The fix is the selector in `variants/broken-selector.yaml`.

## Publish the diagram

- Only publish when the user asks.
- Call `publish_diagram` with the latest `revision`. With no `target`, the image goes to `docs/diagrams/<release>-<profile>.svg`. Any `target` must be an `.svg` below `docs/diagrams/`.
- Pass `updateDocs: true` only when the user wants `docs/architecture.md` updated. The canvas replaces only the lines between its `<!-- helm-architecture:<release>-<profile>:start -->` and `:end -->` markers.
  - Report `docsStatus`.
  - If it is `missing_or_ambiguous` or `conflict`, give the user the returned `markdown` snippet. Do not add markers or edit the page yourself unless asked.
- Publishing the same revision again writes identical bytes and never adds a second embed.
