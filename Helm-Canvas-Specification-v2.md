# Helm architecture canvas specification v2

> **Notice:** Release 1.1.0 and later do not use `manifestSha256`. New contracts omit it; contracts that still contain it are accepted and the field is ignored. See `Helm-Canvas-Specification-v4.md`.

**Document version** 2.0  
**Contract schema version** 1  
**Status** Ready for implementation. Runtime acceptance tests are pending.  
**Primary host** VS Code desktop using a local Copilot harness session.

This standalone specification consolidates the agreed file-based workflow. The agent runs Helm, writes manifests and a JSON contract, and submits the contract path. The extension previews an icon-based SVG. A separate publish call supplies the output path and saves the current preview.

Document version 2.0 identifies this design revision. `schemaVersion: 1` identifies the first file contract implemented by this design. Keep these version numbers independent.

**Assignment:** Build the Kubernetes-manifest release with the Helm agent workflow described here, starting with stage 0. Treat the contracts and exit tests as acceptance criteria. Examples illustrate the contracts; they do not expand the supported platform matrix. Keep cloud providers behind the graph contract until the Helm release gates pass.

Specification and staged delivery plan for a render-only GitHub Copilot extension. The first release turns Kubernetes YAML supplied by an agent into an inspectable diagram. The agent runs Helm with the selected chart and values in its own execution environment. The agent can explain the diagram, change its presentation, or help fix the chart through the normal repository editing workflow.

## The first release

Open the checkout chart with production values. See how its Ingress reaches a Service and which workload pod templates match that Service. Select a relationship to inspect the manifest fields behind it. Ask Copilot to simplify the view, then publish the same image to the architecture document.

| Decision | Proposed implementation |
| --- | --- |
| Source of truth | The agent selects and renders chart inputs. Each submission carries provenance. The extension owns graph snapshots and per-instance presentation settings. |
| Rendering | Node.js hosts the panel and parses submitted Kubernetes manifests. A bundled Node.js renderer uses Viz.js (Graphviz compiled to WebAssembly) for layout and produces a self-contained SVG with Kubernetes resource icons. The extension runs with its bundled JavaScript and WASM dependencies. Helm is required only in the environment where the agent renders a chart. |
| User interaction | Ask the agent to render or refresh a chart; use the panel to filter, inspect, compare received snapshots and publish. The diagram displays declared configuration. |
| Agent interaction | The agent runs Helm using its existing command tools, submits manifests, reads the graph and revises presentation. Its repository tools handle chart changes. |
| First release gate | Install in VS Code desktop, explain one edge, refresh after a chart fix, and publish a reproducible image from the selected profile. |

### Release boundary

The first implementation accepts client-rendered Kubernetes YAML with provenance, starting with Helm as the documented agent workflow. Live cluster inspection, deployment, arbitrary render scripts, drag-to-edit infrastructure and cloud adapters are outside this release. One diagram may show resources from multiple subcharts and namespaces.

## File input and output workflow

| Step | Owner | Input | Output |
| --- | --- | --- | --- |
| Render source | Agent | Chart, ordered values files, release and namespace | `manifests.yaml` |
| Prepare submission | Agent | Manifest bytes and known provenance | `contract.json` with manifest path and digest |
| Submit and preview | Extension | `submit_manifests({contractPath})` | Snapshot ID, revision, counts and panel SVG |
| Inspect or refine | User or agent through extension | Snapshot ID or current revision plus presentation changes | Updated view or bounded structured details |
| Save diagram | Extension | `publish_diagram({expectedRevision, target})` | SVG file, its digest and a Markdown embed |

The input contract path is mandatory on submission. The SVG output path is optional on publication; omission selects the documented default. Preview generation and publishing are separate actions. Publication writes the exact SVG already associated with the specified current revision.

### Path rules

| Field | Resolved relative to | Constraints |
| --- | --- | --- |
| `contractPath` | Selected workspace root | Existing JSON file inside the workspace |
| Contract `manifestPath` | Contract file directory | Existing YAML file inside the workspace |
| `publish_diagram.target` | Selected workspace root | SVG destination below `docs/diagrams/` |
| Returned `imagePath` or `detailsPath` | Selected workspace root | Workspace-relative file path for the agent's file tools |
| Paths in provenance | Producer environment | Informational only; never opened by the extension |

The contract does not select an export destination. The caller chooses it at publication. Contract and manifest files may be removed after a successful submission, while retained snapshots remain available for the life of the instance.

### Example action exchange

Call `submit_manifests` with:

```json
{
  "contractPath": ".cache/helm-architecture/checkout-prod-001/contract.json"
}
```

An illustrative successful response is:

```json
{
  "ok": true,
  "state": "ready",
  "renderId": "r-example-001",
  "revision": 1,
  "profile": "prod",
  "manifestSha256": "ACTUAL_VERIFIED_MANIFEST_SHA256",
  "counts": {"nodes": 5, "edges": 3},
  "diagnostics": [],
  "diagnosticCount": 0,
  "diagnosticsTruncated": false
}
```

Use the returned revision, or the newer revision returned after a presentation change, in the publish call:

```json
{
  "expectedRevision": 1,
  "target": "docs/diagrams/checkout-prod.svg",
  "updateDocs": false
}
```

An illustrative successful publish response is:

```json
{
  "ok": true,
  "state": "ready",
  "renderId": "r-example-001",
  "revision": 1,
  "imagePath": "docs/diagrams/checkout-prod.svg",
  "svgSha256": "ACTUAL_SVG_SHA256",
  "markdown": "![Checkout prod architecture](./diagrams/checkout-prod.svg)",
  "docsStatus": "not_requested",
  "diagnostics": [],
  "diagnosticCount": 0,
  "diagnosticsTruncated": false
}
```

Response IDs are opaque and digest placeholders above represent values calculated by the implementation. The embed is relative to `docs/architecture.md`.

## Reference implementations

The following behaviors are visible in source or project documentation. The design choices in the right column are proposals for this extension.

| Example | Observed behavior | What to adopt |
| --- | --- | --- |
| Markdown Canvas [1] | Registers a canvas through the SDK, hosts a loopback server per instance, and polls a versioned content endpoint after update_content or load_file. | Keep the versioned read model and separate instances. Serve local panel assets and accept a workspace-relative contract path through a constrained schema. |
| Awesome Copilot Draw [2] | Returns a drawing outline with element IDs and selection, exposes edit and export actions, and protects its local server with a token and Host checks. | Return a compact resource outline and evidence IDs. Use a token per instance, check Host and restrict browser requests to the intended origin. |
| Chromium Control Canvas [3] | The panel and agent actions call common handlers. The extension imports Playwright to drive a separate browser. | Share action handlers between UI and agent. Put Playwright in development dependencies for this project. |
| GitHub canvas docs [4] | Custom extensions expose tools to an agent and open a shared panel. Repository-scoped extensions live under .github/extensions. | Test project-local discovery first. Package for distribution only after validating the installed bundle on a clean machine. |

### Proposed runtime

The SDK entry point creates an instance, starts its loopback server, returns its URL and closes its server and jobs on disposal. The panel is plain HTML and JavaScript with submission metadata, status, image and searchable text outline, plus presentation and publish controls. UI commands and Copilot actions use the same validation and execution path.

Bundle the UI locally. Record exact tested VS Code, harness/SDK and Node versions in stage 0. Pin extension dependencies and lockfile. Test the extension with Helm absent. Record the Helm version separately in the agent workflow integration test. On first open, check bundled renderer assets and report actionable errors. Use fixed renderer code supplied by the extension.

### Project layout

For a project pilot, place extension.mjs, the panel assets and the fixed render worker under .github/extensions/helm-architecture/. Keep fixtures and the Playwright harness in the development tree. Stage 0 verifies the installed SDK entry points, action schemas and discovery metadata against the current host.

### VS Code host and visual design

Target VS Code desktop with `chat.canvases.enabled` in a new local Copilot harness session. Send one message to initialize the session. Include a separate Copilot app smoke test before claiming compatibility with that host. [17]

Use the Mingrammer examples as a visual reference. Give each resource its Kubernetes icon, kind and object name. Group by namespace and emphasize the main Ingress → Service → workload path. Use lighter styling and explicit labels for configuration and storage references. Permit hiding configuration objects while displaying the hidden count.

Run Viz.js in the Node process. Provide known image dimensions to layout, then resolve the generated image references to trusted bundled artwork during SVG assembly. Use a small, curated icon registry with recorded origin and redistribution terms. Allowlist SVG elements and attributes, escape chart labels and disallow script, event handlers and remote asset references. Serve and publish the exact same finished SVG for a given revision. [9]

## From chart to diagram

### Submission contract

Use one workspace root per instance for contract ingestion and publication. In a multi-root workspace, select the root when opening the canvas. The extension receives rendered manifests from the agent. Chart selection, values precedence, dependency resolution and Helm errors belong to the agent workflow.

The action has one required field, `contractPath`, relative to the instance workspace root. The contract is a UTF-8 JSON file containing `schemaVersion: 1`, `manifestPath`, `manifestSha256` and `provenance`. The manifest is a separate UTF-8 YAML file. `manifestPath` is relative to the contract file's directory. Both resolved files must remain within the selected workspace. Reject absolute paths, escapes through symlinks, nonregular files, duplicate JSON keys and unknown contract fields.

The agent creates a unique submission directory, writes the manifest, calculates its SHA-256 over the exact bytes, then writes the contract last using an atomic rename. Treat the pair as immutable for the duration of ingestion. Example directory contents are `manifests.yaml` and `contract.json` under `.cache/helm-architecture/checkout-prod-001/`. A fresh render uses a fresh directory.

The action arguments stay small:

```json
{
  "contractPath": ".cache/helm-architecture/checkout-prod-001/contract.json"
}
```

The following is a contract template. Replace the uppercase digest placeholder with the actual 64-character lowercase hexadecimal SHA-256 before submission.

```json
{
  "schemaVersion": 1,
  "manifestPath": "manifests.yaml",
  "manifestSha256": "REPLACE_WITH_SHA256_OF_MANIFEST_BYTES",
  "provenance": {
    "producer": "helm",
    "producerVersion": "agent-recorded-helm-version",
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

Read the contract once and then read its manifest into one bounded buffer. Verify the supplied digest before parsing that same buffer. A mismatch returns `MANIFEST_DIGEST_MISMATCH` and installs no new snapshot. Assign an internal render ID only after successful parsing and rendering. Retain the verified digest and provenance with the sanitized graph. Paths and shell commands in file contents are data. A remote agent transfers the pair into the selected workspace before invoking the action. The agent may remove the pair after successful ingestion; the extension must remain able to inspect, compare and publish its retained snapshot.

Require `producer, release, profile, namespace, generatedAt, mode`. Producer is `helm` or `other`; mode is `client` or `unknown`. Require a valid RFC 3339 timestamp. Release and profile must each match `^[a-z][a-z0-9-]{0,39}$` for safe artifact names; reject incompatible identifiers rather than silently rewriting them. The namespace provides the fallback for known namespaced resources. Optional fields are `producerVersion, chart, values, sourceRevision`, with absent revision represented as null. Values is an ordered list of paths. Metadata paths describe the producer's environment and are never read or executed by the extension. Reject unknown input/provenance fields.

The agent records a source revision only when it knows the exact source snapshot. A Git commit alone is insufficient for dirty working files; use null or an agent-calculated input digest. The extension treats provenance as producer-supplied claims, computes its own `manifestSha256`, and assigns `receivedAt` and an opaque `renderId`. These identify the actual received content without claiming to verify its correspondence to the chart.

### Agent workflow for Helm

The agent checks Helm availability in its execution environment, selects the chart and values, resolves missing dependencies through its normal tools, and runs client-side template rendering. Preserve ordered values precedence. For example:

```sh
helm template checkout charts/checkout --namespace shop --dry-run=client --include-crds \
  -f values/common.yaml -f values/prod.yaml > .cache/helm-architecture/checkout-prod-001/manifests.yaml
```

The agent creates the output directory first and checks the command exit status before submission. On failure it explains the problem and handles correction or retry. It never submits partial output or invents an empty graph to represent a failed command. Prefer writing to a temporary output then renaming after success. Write the digest and provenance to the contract only after Helm succeeds. Pass just its path to the action. Keep generated contract/manifest pairs out of commits; the agent owns their cleanup after ingestion. Use a fixture Helm invocation timeout of 30 seconds in integration tests; production agent execution follows its tool limits.

Label Helm client-mode results as **declared, client-rendered configuration**. Cluster lookups may select a different branch during local rendering, even when the command succeeds. The agent can explain that limitation. The extension displays the received mode and provenance; it cannot infer whether an external command was run correctly. [5, 6, 18]

### Refresh and profile changes

The panel shows the active release/profile, producer, generation time, receipt time, manifest digest and supplied source revision. Present the timestamped submission as a snapshot. Refreshing source or choosing new chart values is an agent request that ends with another `submit_manifests` call. The first implementation provides help text with a copyable refresh prompt. It does not depend on an unverified SDK mechanism for starting agent turns from the panel.

Filtering, grouping, inspection, comparison of stored snapshots and publication work locally on received data. The extension does not watch source files or know about an external Helm failure until new data is submitted. If the agent's Helm command fails, the prior snapshot stays available with its original provenance and time. The agent reports the failure in chat; the panel must not falsely label the old snapshot as current chart state.

### Graph contract

The Kubernetes adapter returns an unfiltered graph with `nodes[]`, `edges[]` and `diagnostics[]`. Core logic projects a view for rendering. Use the following identities consistently in comparisons, inspection, outline selection and deterministic sort order.

| Record | Required fields and rules |
| --- | --- |
| Node | `id, provider, group, kind, scope, namespace, name, attributes, sources[]`. For Kubernetes manifests, form the ID by joining individually percent-encoded `k8s/group/kind/scope/namespace/name` segments with slashes. Use `core` for the empty API group and `~` for an absent namespace. Scope is `namespaced`, `cluster` or `unknown`. Example: `k8s/apps/Deployment/namespaced/shop/checkout`. |
| Edge | `id, from, to, type, evidence[]`. ID is the canonical JSON string of `[from,type,to]`. Merge repeated occurrences into one edge, keeping all unique evidence, sorted by resource ID and field path. Both endpoints must exist. |
| Evidence | Include render ID, producer-supplied chart path when present, template identifier from Helm’s source comment when available, rendered object ID and RFC 6901 JSON Pointer. Point to the field in the rendered object, not a guessed line in a template or values file. |
| Diagnostic | Stable code, severity, safe message and optional object ID, pointer and target kind/name. A named target missing from the rendered set produces a warning on the source object and no dangling edge. A selector matching no supported Pod or rendered pod template produces an informational diagnostic. |

Parse multi-document YAML with safe limits; flatten Kubernetes `List.items`. Skip empty documents. Index identified resources before resolving edges. Fail on duplicate object identity; report objects missing kind or name (including generateName-only objects) as unsupported and skip them. Resolve namespace from the manifest or provenance namespace for known namespaced kinds. Keep a versioned scope map for supported built-ins and consult rendered CRDs for custom kinds. For an unrecognized kind with explicit namespace use that namespace; otherwise keep scope unknown rather than inventing one. Unknown kinds still get a generic icon. Hook annotations mark a resource for display in a separate group. Sort by ID before layout.

| Edge type and direction | How to derive it |
| --- | --- |
| `routes_to` · Ingress → Service | In the same namespace resolve named Service backends from `spec.defaultBackend` and `spec.rules[].http.paths[].backend`. Record the Service name and backend port pointer. A resource backend is outside this rule. [7] |
| `selects_pods` · Service → Pod or workload | For a nonempty selector, **all** key/value pairs must match labels of a standalone Pod or a supported workload pod template in the same namespace. Evaluate every candidate. Label the relationship “selects Pods”; matching templates predict candidate Pods, not live traffic. Empty/absent selectors create no inferred edges. [8] |
| `uses_configmap`, `uses_secret`, `mounts_pvc` · Pod/workload → resource | Inspect direct and projected volume references; inspect `envFrom` and `env[].valueFrom` on containers and initContainers. Resolve explicit names in the same namespace. Exclude registry pull secrets, implicit PVCs and inferred references in the first implementation. |

Use Pod `spec`; Deployment, StatefulSet, DaemonSet and Job `spec.template.spec`; CronJob `spec.jobTemplate.spec.template.spec`. Read labels from the corresponding pod metadata. Retain isolated nodes. For inspection, keep Service selector keys/values and candidate Pod/template labels only for selector keys used by Services in that namespace, each with its JSON Pointer. Keep both sides as evidence for matched edges. For the initial diff, allowlist resource identity, hook status, workload replica count where declared, and Service port name/protocol/port/targetPort. Incorporate relationship changes separately. Secret/ConfigMap payloads, literal environment values, raw manifest payloads and arbitrary annotations never enter the retained graph, export, logs or action responses. Raw input can transiently enter the extension for parsing and is released after projection; the action arguments carry only the contract path. Explain the projection in the UI so an empty diff is not mistaken for equivalence of all manifest contents.

### View and rendering

Keep view preferences in instance memory. Defaults are namespace grouping, top-to-bottom layout and all kinds visible. Hiding a kind removes its nodes and incident edges from the SVG and outline; report hidden counts and retain the full graph for explicit inspection. A new successful render keeps view preferences. Render the legend, equivalent outline and SVG from one projection. Only the asset registry creates artwork references. Viz.js image dimensions reserve layout space; they do not embed the asset. Assemble trusted artwork after layout, assign scoped SVG IDs, sanitize and test the standalone file. [9]

## Agent actions and review workflow

The five names below are **our extension actions**, not built-in SDK commands. Register typed input schemas using the pinned SDK. Bind the instance through the host context; reject caller-supplied instance identities. Reject unexpected properties. Return JSON with `ok`, `state`, `renderId`, `revision`, `diagnostics` and action-specific data. Before the first success return renderId=null and revision=0. Fatal errors include a machine-readable `code` and safe recovery hint.

| Action | Required behavior |
| --- | --- |
| `submit_manifests({contractPath})` | Read and validate the contract, verify manifest bytes, parse and render. Install a snapshot on success. Return the common envelope plus render ID, revision, profile, verified manifest digest, counts and a bounded diagnostic summary. |
| `inspect_graph({renderId, id?, cursor?})` | Without ID return the current **visible** outline, hidden counts and opaque next cursor. With ID return the full permitted node/edge detail and evidence, even if filtered. Page size 25. Bind cursors to render ID and revision. Selection in the outline invokes the same inspection path. The payload identifies the selected ID if any. A filter change clearing a selected element also clears the panel selection. |
| `set_view({expectedRevision, changes})` | Accept only `groupBy` (enum `namespace`, `none`), `direction` (enum `TB`, `LR`) and `hiddenKinds` (array of case-sensitive Kubernetes kind names). Apply supplied fields only. Return visible/hidden totals. Reject a stale revision. |
| `compare_snapshots({baseRenderId, targetRenderId})` | Compare two retained immutable graphs before view filtering. Return their provenance, added/removed IDs and changes to allowlisted attributes or relationship evidence, with totals. Limit inline details to the first 25 sorted changes and mark truncation. Reject an unknown/evicted ID. Active panel and revision remain unchanged. |
| `publish_diagram({expectedRevision, target?, updateDocs?})` | Require a ready, matching revision. Return image path, relative Markdown snippet, SVG digest and docs status. Defaults and destination policy are specified below. |

**Context budget.** Default action responses contain metadata, counts and at most 10 diagnostics. Exclude manifest bodies, SVG markup, full contracts and graph dumps. Return `diagnosticCount` and `diagnosticsTruncated` when relevant. Inspection returns only the requested page or element; use a page size of 25 entries, and bound evidence to 25 entries per element with an explicit truncation flag. Comparisons return totals plus up to 25 sorted details and a truncation flag. Store complete sanitized diagnostics and comparison reports as bounded JSON files in the instance's workspace cache and return a `detailsPath` only when needed. The agent can read selected ranges of these files through its normal tools. Keep report files under the same workspace path checks, strip raw input and retain them until instance disposal. Expose the complete sanitized detail in the panel. Verify normal submit responses stay under 4 KiB and detail action responses under 16 KiB by truncating variable-length messages and returning a file pointer.

**State rules.** Open an idle instance at revision 0 with no render ID. Increment a request sequence when a submission starts. Only the newest request may install results or report a failure. A successful submission gets a new opaque render ID and increments the revision; a view-only change increments the revision of the same render ID. An identical view change is a no-op. In `rendering` or `failed`, label the last successful image with its old revision and allow read-only inspection if available. Reject view changes and publication until a successful current render is ready. Inspect accepts only the active render ID and rejects a stale cursor. Snapshot comparison may address retained historical IDs. Closing the instance cancels work and discards its state.

Use distinct error codes for invalid input, file read failure, missing renderer assets, parse/layout failure, limits, unknown snapshot, stale revision, non-ready state and write failure. For an older overlapping request return `SUPERSEDED` without changing the panel. Serialize view and publish operations per instance and recheck the expected revision at commit. Retain up to 10 successfully submitted graphs per instance, evicting the oldest inactive one first. Discard transient raw YAML and retain the sanitized graph plus provenance. Provide a snapshot selector for comparison only, showing IDs, profile and received time. Explicit compare results include the IDs actually compared. Closing the instance discards retained snapshots. A compare operation is read-only with respect to the active view. Maintain a separate monotonically increasing event counter for the polled loopback endpoint. Increment it whenever a panel-visible status, revision or diagnostic changes.

### Agent action sequence

1. Render staging through the agent's command tools, write its contract and submit only the contract path. Save the returned render ID.
2. Render prod, write a new contract and submit its path. The prod snapshot becomes the active view. Save this second render ID.
3. Call `compare_snapshots` with those two IDs. Compare semantic graph content; exclude submission IDs, timestamps, digests and source-profile metadata from the diff. Identical manifests submitted twice must produce an empty semantic diff.
4. Use `inspect_graph` on the active prod render ID to explain a relationship. Use `set_view` with its current revision to simplify presentation.
5. Publish with the revision returned by the most recent successful submission or view change.

Ship these steps and the submission schema as extension action descriptions and a concise companion agent instruction. Setup instructions must distinguish extension installation from agent-side Helm setup. In the first implementation, a new submission is the way to make a prior source/profile active again.

### When the user asks to improve the chart

Example: a Service selects app=checkout-wrong while the Deployment pod template sets app=checkout. Inspect the Service for the unmatched-selector diagnostic, then inspect the candidate Deployment separately for the corresponding label. No edge exists until the selector matches. The agent explains the mismatch, checks the source templates and values, and proposes the smallest appropriate repository diff. An unmatched selector alone does not establish a bug.

For a requested fix, the agent edits the source through its ordinary repository tools, runs helm lint and helm template with the same inputs using its tools, submits the new manifests, and calls compare_snapshots using the before/after render IDs. Report which edge changed, whether other workloads now match and whether any diagnostics remain. Rendering never applies a release. [5, 6, 8]

### Publish behavior

Default output is `docs/diagrams/<release>-<profile>.svg`. An optional target must be an SVG below workspace `docs/diagrams/`. Generate alt text from the release and profile. From `docs/architecture.md` the example embed is:

```markdown
![Checkout prod architecture](./diagrams/checkout-prod.svg)
```

Write the exact current SVG bytes; reuse the stored snapshot and return its SHA-256. Create the destination directory if necessary, validate its resolved path and atomically rename a temporary file in that directory. Serialize extension writers by canonical output path across instances. Failed image write means no Markdown edit.

`updateDocs` defaults to false. When true, replace only the bytes **between** the following exact marker lines in existing `docs/architecture.md`. Require one ordered pair for the requested profile; preserve markers, newline convention and all outside content. Read the document afresh, check it again immediately before replacement and skip writing if it changed. Construct the marker prefix from the active release and profile IDs, independent of any custom export filename. For the example profile:

```markdown
<!-- helm-architecture:checkout-prod:start -->
![Checkout prod architecture](./diagrams/checkout-prod.svg)
<!-- helm-architecture:checkout-prod:end -->
```

An image may succeed independently of the document. Return `docsStatus` as `not_requested`, `updated`, `unchanged`, `missing_or_ambiguous`, `conflict` or `write_failed`. Return the snippet on every successful image write. Retrying the same revision writes identical image bytes and cannot duplicate the embed. Do not create or append markers implicitly.

## Delivery checklist

Work through stages in order. A stage is complete when its exit test passes. Record the command or host steps, fixture, observed result, and any remaining blocker. Leave unverified items unchecked. If the desktop host is unavailable, continue independent adapter work and leave host acceptance pending. Stage 0 may use a temporary proof action; remove it when the five production actions are registered. Verify the extension opens and ingests fixtures with Helm absent, then separately verify the agent workflow in an environment with Helm installed. Keep a single acceptance log with command/steps, versions, expected result, actual result and artifact or trace for each gate.

### Stage 0 — Prove the canvas host

- [ ] Read the target repository instructions and inspect its existing extension and test conventions.
- [ ] Register a project-local canvas with the installed SDK. Record the tested VS Code desktop, Copilot harness, SDK and Node.js versions.
- [ ] Start an instance-scoped loopback server and display a bundled fixture image. Verify that the instance action updates the panel revision.
- [ ] With Helm, Python and system Graphviz absent, load the packaged WASM from Node and render a labeled icon with the runtime offline. Open the exported SVG independently to verify its icon still displays. Record versions, package size and renderer-asset diagnostics.
- [ ] **Exit test:** Open the canvas in a local VS Code desktop Copilot harness session, invoke one named action, observe the panel change, then close and reopen. Verify the first server and its jobs have stopped.

### Stage 1 — Ingest manifests and provenance

- [ ] Commit pre-rendered staging/prod YAML fixtures and a small source chart with a vendored subchart. Document the agent-side commands used to produce them. Include malformed-manifest and broken-selector variants and a dummy secret sentinel.
- [ ] Implement path-only action input, versioned JSON contract validation, manifest path resolution relative to the contract, verified exact-byte digest and receiver-assigned IDs/timestamps. Never resolve provenance paths as commands or file reads.
- [ ] Parse multi-document YAML and Kubernetes Lists. Normalize namespaces, preserve cluster-scoped resources, stable object IDs and available template provenance.
- [ ] Return structured diagnostics for invalid YAML, unreadable inputs and limits. Display submitted producer/mode and snapshot time. Ensure input payloads and the sentinel never reach renderer output, responses or extension logs.
- [ ] **Exit test:** With Helm absent, ingest both fixtures through contract paths. Verify the digest and expected production-only resources. Delete accepted input files and verify the retained projection and digest remain accessible through adapter tests. Stages 3 and 4 test inspection and publication after this deletion. Reject missing files, path escapes, a mismatched digest and malformed YAML with bounded diagnostics.

### Stage 2 — Build the graph and render an image

- [ ] Implement the resource, relationship and evidence contracts above. Use deterministic ordering, stable IDs and an icon fallback.
- [ ] Cover named Ingress backends, namespace-scoped Service selectors, and explicit ConfigMap, Secret and PVC references. Include default backends and the CronJob pod-template path.
- [ ] Keep isolated resources. Distinguish unresolved references, selectorless Services and hooks in the output.
- [ ] Generate an SVG, legend and equivalent text outline from the same filtered graph. Preserve provenance through filtering. Validate SVG fragment IDs and finite coordinates, custom icon fallback and deterministic export on a pinned fixture.
- [ ] **Visual gate:** Review the checkout fixture at 420 px panel width and in GitHub Markdown. At fit-to-width a reviewer must identify Ingress, Service and Deployment in sequence without zooming; at native scale every label is readable. No clipped names, overlapping labels or connectors through unrelated nodes. Check light and dark backgrounds, distinguish relationship types without color alone, and verify icons load with the network disabled. Keep an accepted reference image for Playwright.
- [ ] **Exit test:** Assert exact nodes, edges and field paths for multiple matches, partial label matches, wrong namespaces, unknown kinds and missing targets. Render the fixture and verify that the image and outline agree.

### Stage 3 — Connect the panel and agent

- [ ] Add snapshot provenance, a copyable refresh prompt, status, image, searchable outline and selected-resource inspection.
- [ ] Expose `submit_manifests`, `inspect_graph` and `set_view`. Assert a path-only submit call and bounded metadata response; test report-file access for oversized sanitized details. Route UI and agent requests through the same validated handlers.
- [ ] Give each render an ID and each view a revision. Reject stale mutations and prevent an older render from replacing the most recent request.
- [ ] Preserve the last good image with its source revision after failure. Isolate concurrent instances and clean up on close.
- [ ] **Exit test:** Ask the agent why a Service connects to a workload. Verify its answer cites the same selector and labels shown in the panel. Change grouping through the agent and observe the new revision without reopening the canvas.

### Stage 4 — Compare snapshots and publish

- [ ] Implement `compare_snapshots` using submitted IDs, resource identities, typed edges and allowlisted attributes. Test the 10-snapshot retention/eviction rule. Preserve the active view.
- [ ] Implement `publish_diagram` for a specific ready revision. Verify default and explicit output paths and publication after input files have been deleted. Return the image path and Markdown snippet. Use workspace-bound paths and atomic image replacement.
- [ ] On explicit request, update only one uniquely marked section in the target document. Recheck the document before writing. If markers are missing, ambiguous or concurrently changed, return the snippet.
- [ ] Exercise the agent-side chart-fix workflow with repository tools, lint, Helm rendering and a fresh submission of the same profile. Distinguish the source diff from the presentation change.
- [ ] **Exit test:** Compare staging and production, repair the fixture selector, inspect the resulting edge, and publish twice. Verify the SVG matches the current view, there is one embed, and unrelated Markdown is byte-for-byte unchanged.

### Stage 5 — Test the package and release

- [ ] Pin extension dependencies and document installation/test commands. Document Helm availability only for agent-side chart generation. Test the installed extension with no Helm on its PATH.
- [ ] Package the extension entry, discovery metadata, local panel assets and fixed render worker. Verify discovery from a clean install.
- [ ] Provide documented commands for unit/contract tests, Playwright and release packaging. Run all against the release fixture. Run Chromium and WebKit and retain failure traces.
- [ ] Exercise overlapping renders, two instances, recovery from failure, path escapes and the secret sentinel.
- [ ] **Exit test:** In VS Code desktop, install, open, inspect, change the view, export, close and reopen. Record host and SDK versions plus the results before marking the release ready.

### Release fixture and expected results

Build a synthetic chart and commit the two rendered YAML outputs with provenance examples. In namespace `shop`, both profiles emit a Deployment, Service and Secret named `checkout`, plus an unreferenced ConfigMap `fixture-info` from a vendored subchart. The Service has `selector.app=checkout`, and the Deployment pod template sets the same label. The Deployment references the Secret by name from `envFrom`. Common values set replicas to 1. Staging inherits 1; prod overrides to 3 and adds an Ingress named `checkout` with one backend pointing to the Service. Disable optional chart resources in this fixture.

| Case | Expected result |
| --- | --- |
| Staging | 4 nodes, 2 edges: Service selects Deployment Pods; Deployment uses Secret. Isolated ConfigMap remains visible. |
| Prod | 5 nodes, 3 edges: staging relationships plus Ingress routes to Service. Compare staging → prod returns one added Ingress, one added edge and one changed Deployment (1 → 3 replicas). |
| Broken selector variant | Mutate only Service selector to `app=checkout-wrong`. In prod, 5 nodes and 2 edges; informational unmatched-selector diagnostic. Fixing the selector restores the missing edge. |
| Missing Secret variant | Remove the Secret object. In prod, 4 nodes and 2 edges; diagnostic identifies the missing name and the field that referenced it. |
| Failed submission followed by retry | Malformed YAML after a successful prod submission keeps its image labeled with the old revision, blocks publish and leaks no sentinel. Submit valid YAML; only the new revision can publish. |
| External Helm failure | Agent reports failure in chat and sends no submission. The panel continues to describe the last received snapshot with its original time; it makes no claim about freshness. |
| Hiding Secret in prod | Show 4 nodes and 2 edges, report one hidden node and one hidden edge. Explicit inspection of its ID gives metadata only. Compare still uses the full graph. |

Keep extra fixtures for cluster-scoped and unknown-scope resources, standalone Pods, namespace mismatches, CronJob nesting, projected volumes, duplicate IDs, hooks, two matching workloads and selectorless Services. Each fixture declares expected IDs, edge types, evidence pointers and diagnostics.

## Playwright and reliability

### Playwright development harness

Expose the real panel on a local test server using the same handlers as the extension. Configure Playwright Test webServer to start the harness and wait for a readiness URL. Use a test-only SDK adapter to open an instance and invoke agent actions. Run Chromium and WebKit in CI. Neither browser exercises Copilot’s SDK registration or native host lifecycle. [3, 11, 12]

| Test layer | Required checks |
| --- | --- |
| Unit and contract | Parse fixtures, assert exact nodes, edges and evidence, check action schemas, reject invalid IDs and conflicting revisions. Confirm that Secret data never appears in responses or exported labels. |
| Playwright browser | Submit the prod fixture through the test harness; wait for its ready revision; assert the image loaded and the text outline names the expected resources. Trigger set_view through the harness and observe the panel change without reloading. |
| Recovery and isolation | Start two instances, issue overlapping renders, fail the newest one, then recover. Verify stale state is labeled, publish is blocked for a failed current request and the other instance is unaffected. |
| Visual regression | Pin browser, toolchain and fonts. Compare one representative diagram and panel screenshot per browser on the same CI platform. Use semantic graph assertions for correctness. [13] |
| Actual Copilot host | Install, open from chat, invoke an action, close and reopen, and publish. Check permissions, local assets, image display and disposal in the desktop host. Record host and SDK versions. |

### Operational requirements

Bind to `127.0.0.1` on an ephemeral port. Keep credentials unique per instance, validate Host on every request, validate browser Origin on mutations, and authenticate state, actions and exports. Ensure panel navigation can bootstrap credentials in the supported host without writing them to logs. Deny unlisted asset paths and use a restrictive CSP. Bundle all assets locally; render the final SVG as an image and offer selection via the equivalent HTML outline. Include keyboard navigation and an announced status change.

Set default ceilings of 10 MiB per manifest input, 15 seconds per parse or layout job, 500 graph nodes and 2,000 edges. Limit contract JSON to 64 KiB. Stage 0 proves action registration and path transport. Stage 1 tests large-file ingestion at the adapter boundary; stage 3 verifies the same file through the registered path-only action. Terminate work at the ceiling, restrict YAML alias expansion and reject duplicate mapping keys. Run blocking WASM layout in a cancellable worker. Replace parser/renderer exceptions with safe codes and allowlisted location metadata; YAML diagnostics can echo payloads. Test that dummy secret bytes are absent from SVG, HTML, responses, traces and logs. Record any adjusted ceilings together with a failing and passing fixture.

Preserve standard GitHub Markdown image compatibility. The SVG must resolve all local icon IDs internally, with no remote fonts, script, foreignObject, external references or interaction required. Verify icons offline using a standalone copy. Use stable sorting and deterministic IDs for output. Require matching export bytes for the same snapshot; repeated render byte comparisons use a deterministic chart and pinned fonts/tool versions, since Helm charts can use time or random values.

Hold a last-good image with its source revision during errors. Write generated files through a temporary file and atomic rename. Validate the docs section before updating it, detect concurrent changes and leave the prior docs intact on conflict. Expose distinct errors for missing renderer assets, invalid inputs, render limits and stale revisions.

## Definition of done

- [ ] All six stage exit tests have evidence, including the real-host smoke test.
- [ ] A new developer can reproduce the checkout render and run the documented test commands on a clean setup.
- [ ] Both the user and Copilot can inspect an edge, change presentation, compare submitted snapshots and publish the selected revision.
- [ ] A requested chart fix is reviewable as a repository diff and verified by a fresh render. Rendering itself never deploys a release.
- [ ] The published image, accessible outline and agent responses agree on the same graph and revision.

## Future provider adapters

Add one adapter at a time behind the graph contract. The agent runs source-specific compilers or CLIs and supplies their outputs. Each supplies normalized nodes, typed edges, provenance and diagnostics. The panel, agent actions, export and renderer continue to consume the same graph. Use provider-specific namespaces for IDs and a generic fallback icon.

| Later adapter | First input and acceptance gate |
| --- | --- |
| AWS | CloudFormation template. Distinguish explicit deployment order from service references. Fixture asserts edge types and unresolved references. [14] |
| Azure | Agent-supplied ARM JSON compiled from Bicep. Preserve source provenance at the granularity the compiler supplies. Fixture includes a nested resource. [15] |
| Google Cloud | Agent-supplied Terraform plan JSON. Map provider resource types and configuration references to GCP icons. Exclude raw plan values from the view and logs. [16] |

## Source notes

- [1   Markdown Canvas implementation](https://github.com/bradygaster/copilot-markdown-canvas/blob/main/extension.mjs)

- [2   Draw extension and agent action reference](https://awesome-copilot.github.com/extension/draw/)

- [3   Chromium Control Canvas implementation](https://github.com/github/awesome-copilot/blob/main/extensions/chromium-control-canvas/extension.mjs)

- [4   GitHub canvas extension authoring](https://docs.github.com/en/copilot/how-tos/github-copilot-app/working-with-canvas-extensions)

- [5   Helm template command](https://helm.sh/docs/helm/helm_template/)

- [6   Helm template debugging](https://helm.sh/docs/chart_template_guide/debugging/)

- [7   Kubernetes Ingress](https://kubernetes.io/docs/concepts/services-networking/ingress/)

- [8   Kubernetes Services and selectors](https://kubernetes.io/docs/concepts/services-networking/service/)

- [9   Viz.js Graphviz WASM and rendering API](https://viz-js.com/api/)

- [10   Awesome Copilot packaging conventions](https://github.com/github/awesome-copilot/blob/main/CONTRIBUTING.md)

- [11   Playwright test web server](https://playwright.dev/docs/test-webserver)

- [12   Playwright browsers](https://playwright.dev/docs/browsers)

- [13   Playwright visual comparisons](https://playwright.dev/docs/test-snapshots)

- [14   CloudFormation dependencies](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-dependson.html)

- [15   Bicep CLI](https://learn.microsoft.com/en-us/azure/azure-resource-manager/bicep/bicep-cli)

- [16   Terraform plan JSON](https://developer.hashicorp.com/terraform/internals/json-format)

- [17   VS Code canvas prerequisites](https://code.visualstudio.com/docs/agents/run/canvases)

- [18   Helm lookup and client rendering](https://helm.sh/docs/chart_template_guide/functions_and_pipelines/)

- [Mingrammer visual examples](https://diagrams.mingrammer.com/docs/getting-started/examples)
