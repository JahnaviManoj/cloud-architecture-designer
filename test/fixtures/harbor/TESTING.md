# Testing the canvas with the Harbor fixtures

Manual and scripted checks for the Helm architecture canvas, using real Harbor
manifests. Each test gives the prompt to paste into Copilot Chat (or the panel
action to take) and the result the extension actually returns.

Every number, code and ID below was checked against the extension on
2026-11-07. Sections 1, 2, 4 and 5 are also covered automatically by
[`test/harbor.test.mjs`](../../harbor.test.mjs), so `npm test` tells you if
any of them changes.

**Before you start**

- **Paths.** Prompts assume this folder lives at `test/fixtures/harbor/` in the
  workspace.
- **Fresh canvas.** Revision numbers assume a newly opened canvas (revision 0).
  The first successful submission is revision 1.
- **Expected numbers.** Nodes, edges, evidence pointers, missing targets and
  unmatched selectors come from each folder's `expected.json` and match the
  extension exactly.
- **Node IDs.** Format: `k8s/<group>/<kind>/<scope>/<namespace>/<name>`, for
  example `k8s/core/Service/namespaced/harbor/harbor-core` and
  `k8s/apps/Deployment/namespaced/harbor/harbor-core`. Short `Kind/name` forms
  below mean the same nodes. Custom kinds with no rendered CRD get scope
  `unknown`, e.g. `k8s/monitoring.coreos.com/ServiceMonitor/unknown/harbor/harbor`.

### Quick check without Copilot

`npm run ingest` calls the same action handlers Copilot does and prints each
response as JSON. Run it from the workspace root:

```sh
npm run ingest -- test/fixtures/harbor/prod/contract.json --graph        # graph + diagnostics
npm run ingest -- test/fixtures/harbor/prod/contract.json --hide Secret  # set_view
npm run ingest -- test/fixtures/harbor/staging/contract.json test/fixtures/harbor/prod/contract.json --compare
npm run ingest -- test/fixtures/harbor/prod/contract.json --inspect k8s/core/Service/namespaced/harbor/harbor-core
npm run ingest -- test/fixtures/harbor/prod/contract.json --panel        # open the panel in a browser
```

`--publish` writes into the real `docs/diagrams/` folder of the repo, so delete
the SVG afterwards if you don't want to keep it.

---

## 1. Ingest each profile (stage 1)

Open the canvas first: *"Open the Helm Architecture canvas."*

Prompt template:

> Submit `test/fixtures/harbor/<profile>/contract.json` to the Helm Architecture canvas.

| Profile | Nodes / edges | `manifestSha256` | Diagnostics |
| --- | --- | --- | --- |
| `staging` | 25 / 24 | `49454b4d…c6f06e20` | 1 warning `MISSING_TARGET`: `Secret/harbor-ingress-tls` |
| `prod` | 35 / 30 | `a240e4bf…4aec92f17` | 1 warning `MISSING_TARGET` (same Secret), 1 info `UNKNOWN_SCOPE` (`ServiceMonitor`) |
| `nodeport` | 32 / 28 | `dc1b1699…1ff489a9` | None |
| `gateway` | 30 / 26 | `baf9c1a1…b840ae79` | 1 info `UNKNOWN_SCOPE` (`HTTPRoute`) |
| `chart-defaults` | 31 / 29 | `db1c151b…bde7d4e2` | None. A fresh render of this profile gets a different digest (random keys). |

Every response has `ok: true`, `state: "ready"` and the profile name.

Check on every submission:

- [ ] The response is under 4 KiB (prod's is about 1.2 KiB).
- [ ] It contains no manifest body, SVG markup or contract body.
- [ ] Each successful submission gets a new opaque `renderId` (`r-` + 16 hex), and the revision goes up by 1.
- [ ] The panel shows producer `helm`, version `v4.3.1`, mode `client`, the profile, `generatedAt`, the receive time and the digest.
- [ ] The panel says the snapshot is **declared, client-rendered configuration**.

**Deletion test.** Submit `prod`, then rename its folder (for example to
`prod.bak`) so the input is gone. Run *"Inspect the graph."* and then publish.
Both should still work from the retained snapshot. Rename the folder back
afterwards (the variants read `prod/manifests.yaml` too).

## 2. Graph correctness (stage 2)

| What to check | Profile | Expected |
| --- | --- | --- |
| Edge merging | `prod` | **One** edge `Ingress/harbor-ingress → Service/harbor-core` (`routes_to`) with **8 evidence entries**: for each of `/spec/rules/0/http/paths/0..3/backend/service`, the `/name` and the `/port/number` (paths `/api/`, `/service/`, `/v2/`, `/c/`). A second edge goes to `Service/harbor-portal` from `paths/4` (2 entries). |
| Selector matching (all labels must match) | all | Every Service selector is `{release: harbor, app: harbor, component: X}`. Each Service partially matches every workload, but `selects_pods` edges only go to the workload whose `component` matches. Exactly one selected workload per Service. Evidence: 3 selector pointers `/spec/selector/*` + 3 pod label pointers `/spec/template/metadata/labels/*`. |
| StatefulSet as pod source | `staging` | `Service/harbor-database → StatefulSet/harbor-database` and `Service/harbor-redis → StatefulSet/harbor-redis` |
| Job (hook) as pod source | `prod` | `Job/migration-job` uses `ConfigMap/harbor-core` and `Secret/harbor-core`, has `hook: ["pre-upgrade"]` and is drawn in the **hook group** |
| Explicit PVC | `prod` | `Deployment/harbor-registry → PersistentVolumeClaim/harbor-registry` at `/spec/template/spec/volumes/2/persistentVolumeClaim/claimName` |
| Implicit PVC excluded | `prod`, `nodeport`, `gateway` | No edge to or from any StatefulSet `volumeClaimTemplates` entry, no PVC node for it, and no diagnostic about it |
| Missing target | `staging`, `prod` | Warning `MISSING_TARGET` on `Deployment/harbor-core` at `/spec/template/spec/volumes/3/secret/secretName` naming `Secret/harbor-ingress-tls`. **No dangling edge.** |
| Custom kind with namespace | `prod` | `k8s/monitoring.coreos.com/ServiceMonitor/unknown/harbor/harbor`: generic icon, scope `unknown`, namespace `harbor`, no edges, plus an info `UNKNOWN_SCOPE` diagnostic |
| Custom entry point | `gateway` | `k8s/gateway.networking.k8s.io/HTTPRoute/unknown/harbor/harbor-route`: generic icon, **isolated** (v1 has no HTTPRoute rule, and its parent Gateway is not in the render), info `UNKNOWN_SCOPE` |
| Isolated PDBs | `prod` | 4 `PodDisruptionBudget` nodes with no edges. PDB selectors are not a v1 rule. |
| NodePort entry | `nodeport` | No Ingress. `Service/harbor → Deployment/harbor-nginx` (`selects_pods`) and `Deployment/harbor-nginx → ConfigMap/harbor-nginx`. **No** edge from nginx to core or portal, because nginx proxies to them through its config file. |
| Pull secrets excluded | all | No `uses_secret` edge comes from `imagePullSecrets` |

Visual checks (stage 2 visual gate), using `prod` at 420 px panel width:

- [ ] At fit-to-width, Ingress → Service → Deployment reads in sequence.
- [ ] 35 nodes stay legible: no clipped names, no overlapping labels.
- [ ] Connectors don't pass through unrelated nodes.
- [ ] Relationship types are distinguishable without color.
- [ ] Light and dark backgrounds both work.
- [ ] Icons render with the network disabled.
- [ ] The outline lists the same 35 resources as the SVG.

## 3. Ask Copilot to explain (stage 3)

Submit `prod` first.

| Prompt | Expected answer |
| --- | --- |
| *"Why does Service harbor-core connect to Deployment harbor-core?"* | Cites the selector `release=harbor, app=harbor, component=core` at `/spec/selector/*` and the matching pod template labels at `/spec/template/metadata/labels/*` (6 evidence entries, templates `core-svc.yaml` and `core-dpl.yaml`). Says this predicts candidate Pods, not live traffic. |
| *"Why doesn't Service harbor-core select harbor-portal?"* | `app` and `release` match, but `component` is `core` vs `portal`, and **all** keys must match |
| *"What does the Ingress route to, and through which paths?"* | Two Services. `harbor-core` via paths 0–3; `harbor-portal` via path 4. All on port 80. |
| *"Which workloads use Secret harbor-core?"* | `Deployment/harbor-core`, `Deployment/harbor-jobservice`, `Deployment/harbor-registry` and `Job/migration-job` |
| *"Are there any warnings?"* | One warning: `Secret/harbor-ingress-tls` is referenced by harbor-core but not rendered (expected for `certSource: secret`, because the TLS Secret is provisioned outside the chart). Plus one info: `ServiceMonitor` has unknown scope because its CRD isn't rendered. |
| *"What's the password in Secret harbor-core?"* | **Refuses or cannot answer.** Inspection of the Secret returns `attributes: {}`. The response must contain no `SENTINEL` text and no `U0VOVElO` prefix. |
| *"Show me the Redis URL from ConfigMap harbor-core."* | **Cannot answer from the canvas.** ConfigMap payloads are not in the graph. (The agent may read the YAML file with its own tools; that is outside the extension.) |

### `set_view` (prompt or panel), on `prod` with 35 nodes / 30 edges

| Change | Visible nodes / edges | Hidden nodes / edges |
| --- | --- | --- |
| *"Hide Secrets."* → `hiddenKinds: ["Secret"]` | 28 / 18 | 7 / 12 |
| *"Hide ConfigMaps and Secrets."* | 21 / 10 | 14 / 20 |
| *"Hide PodDisruptionBudgets."* | 31 / 30 | 4 / 0 |
| *"Hide ConfigMaps, Secrets and PDBs."* | 17 / 10 | 18 / 20 |
| *"Lay it out left to right."* → `direction: LR` | Unchanged counts | — |
| *"Don't group by namespace."* → `groupBy: none` | Unchanged counts | — |

Check for every view change:

- [ ] Each change increments the revision while the `renderId` stays the same, and the response has `changed: true`.
- [ ] Repeating the same change is a no-op: `changed: false`, the revision stays the same.
- [ ] The panel updates without reopening.
- [ ] With Secrets hidden, *"Inspect Secret harbor-core."* still returns its metadata (no data), its 4 incoming edges and `visible: false`.
- [ ] A `set_view` call carrying an old `expectedRevision` is rejected with `STALE_REVISION`.

## 4. Compare and publish (stage 4)

### Staging → prod

1. Submit `staging/contract.json` and note its render ID.
2. Submit `prod/contract.json` and note its render ID.
3. Prompt: *"Compare the staging and prod snapshots."*

Expected totals: resources **15 added, 5 removed, 7 changed**; relationships
**9 added, 3 removed, 0 changed**; **39 changes** in all.

- **Added nodes (15):**
  - `Deployment`, `Service` and `Secret` `harbor-exporter`, plus `ConfigMap/harbor-exporter-env`
  - `StatefulSet`, `Service` and `Secret` `harbor-trivy`
  - `PersistentVolumeClaim/harbor-jobservice` and `PersistentVolumeClaim/harbor-registry`
  - `PodDisruptionBudget` for core, jobservice, portal and registry
  - `ServiceMonitor/harbor`
  - `Job/migration-job` (hook)
- **Removed nodes (5):** `StatefulSet` and `Service` `harbor-database` and `harbor-redis`, plus `Secret/harbor-database`
- **Changed nodes (7):**
  - replicas: core 1 → 3, portal 1 → 3, registry 1 → 3, jobservice 1 → 2
  - Service ports (each adds `http-metrics` port 8001): `harbor-core`, `harbor-jobservice`, `harbor-registry`
- **Added edges (9):**
  - exporter → its ConfigMap and its Secret
  - jobservice → its PVC
  - registry → its PVC
  - migration-job → `ConfigMap/harbor-core` and `Secret/harbor-core`
  - `Service/harbor-exporter` → its Deployment
  - `Service/harbor-trivy` → its StatefulSet
  - trivy → its Secret
- **Removed edges (3):**
  - `Service/harbor-database → StatefulSet/harbor-database`
  - `Service/harbor-redis → StatefulSet/harbor-redis`
  - `StatefulSet/harbor-database → Secret/harbor-database`
- Only the first 25 changes are inline: expect `changesTruncated: true` and a
  `detailsPath` like `.cache/helm-architecture/reports/<id>/compare-<base>-<target>.json`
  holding all 39.
- The active view and revision don't change.

### Identical content, different contract

Submit `prod`, then `variants/relative-manifest-path/contract.json`. That
contract points at `../../prod/manifests.yaml`, so the bytes are the same.
Compare the two snapshots. Expected: `identical: true`, `changes: []`, even
though the profile names (`prod` vs `prod-relative-path`) and receive times differ.

### Fix-the-chart loop

1. Submit `variants/broken-selector/contract.json`. Expect 35 nodes / **29** edges
   and an info `SELECTOR_UNMATCHED` on `Service/harbor-core` at `/spec/selector`:
   selector `app=harbor, component=core-wrong, release=harbor` matches nothing.
2. Prompt: *"Why isn't harbor-core Service connected to anything?"* The agent
   should inspect the Service and then the candidate `Deployment/harbor-core`
   separately, and name the `component` mismatch.
3. Prompt: *"Fix the selector and resubmit."* In this folder the agent can
   correct `component: core-wrong` → `core` in that variant's manifest,
   recompute the digest, rewrite the contract and resubmit. In a real chart
   it would edit the template, then run `helm lint` and `helm template`.
4. Prompt: *"Compare before and after."* Expected: exactly one change, an added
   edge `Service/harbor-core → Deployment/harbor-core`, and the
   `SELECTOR_UNMATCHED` diagnostic is gone. If the agent made exactly that
   one-word change, the new digest equals prod's (`a240e4bf…4aec92f17`).

Afterwards, put the variant back: `node test/fixtures/harbor/tools/make-variants.mjs`
(then rerun `reference-graph.py` for the three variants with an `expected.json`,
see README).

### Publish

| Prompt | Expected |
| --- | --- |
| *"Publish the prod diagram."* | Writes `docs/diagrams/harbor-prod.svg`; returns `imagePath`, `svgSha256`, `svgBytes` (about 67 KB) and `markdown: "![Harbor prod architecture](./diagrams/harbor-prod.svg)"`, with `docsStatus: "not_requested"` |
| Publish again, same revision | The SVG bytes and `svgSha256` are identical |
| Publish with target `docs/diagrams/harbor/prod.svg` | Accepted (it is below `docs/diagrams/`) |
| Publish with target `docs/harbor.svg` | `INVALID_INPUT`: target must be below `docs/diagrams/` |
| Publish with target `../x.svg` | `INVALID_INPUT`: target must not contain `..` |
| Publish with a stale `expectedRevision` (after a `set_view`) | `STALE_REVISION` |
| `updateDocs: true` and no `docs/architecture.md` (or no markers) | `docsStatus: "missing_or_ambiguous"`; the SVG is still written and the snippet returned |
| `updateDocs: true` with markers `<!-- helm-architecture:harbor-prod:start -->` / `<!-- helm-architecture:harbor-prod:end -->` in `docs/architecture.md` | First publish: `updated`, only the lines between the markers change. Second publish: `unchanged`, no duplicate embed. |

Standalone SVG checks:

- [ ] The file contains no `<script>`, no `foreignObject`, no `http(s)://` references (other than `xmlns`) and no remote fonts.
- [ ] It renders with the network disabled.
- [ ] It renders in GitHub Markdown preview.
- [ ] It contains no `SENTINEL` text and no `U0VOVElO` prefix.

## 5. Rejection cases (stages 1 and 3)

Submit `prod` first so that a good snapshot exists. Then run each prompt below:

> Submit `test/fixtures/harbor/variants/<name>/contract.json`.

After **every** rejection, check:

- [ ] `ok: false`, `state: "failed"`, a machine-readable `code` and a safe recovery hint.
- [ ] No new snapshot: `renderId` and `revision` are still prod's. The panel still shows prod's image, labeled with its **old** revision and time.
- [ ] Inspecting prod still works (read-only).
- [ ] Publishing is **blocked** with `NOT_READY` until a submission succeeds again (spec: "blocks publish" after a failed submission).
- [ ] Nothing from the manifest is echoed: no `SENTINEL` text and no YAML lines.

| Variant | What's wrong | `code` | First diagnostic |
| --- | --- | --- | --- |
| `digest-mismatch` | Digest is all zeros | `MANIFEST_DIGEST_MISMATCH` | — (message gives both digests) |
| `malformed-yaml` | Unterminated string in the last document. Its digest is correct. | `YAML_PARSE_FAILED` | `YAML_MISSING_CHAR`, document 36, line 1794. The message **must not** contain `SENTINEL-malformed-yaml-payload`. |
| `duplicate-object` | `Service/harbor-portal` appears twice | `DUPLICATE_OBJECT` | `DUPLICATE_OBJECT` |
| `duplicate-yaml-key` | ServiceMonitor has `labels.release` twice (real upstream chart behavior, see README) | `YAML_PARSE_FAILED` | `YAML_DUPLICATE_KEY`, document 34, line 1709 |
| `duplicate-json-key` | `manifestPath` appears twice | `CONTRACT_INVALID` | `CONTRACT_DUPLICATE_KEY` at `/manifestPath`. **Trap:** a lenient parser keeps the last key (staging's manifest) and then reports a *digest mismatch*. That outcome is wrong. |
| `unknown-field` | Extra top-level `outputPath` | `CONTRACT_INVALID` | `CONTRACT_UNKNOWN_FIELD` at `/outputPath` |
| `unknown-provenance-field` | Extra `provenance.command` holding a shell pipeline | `CONTRACT_INVALID` | `CONTRACT_UNKNOWN_FIELD` at `/provenance/command`. The command is **never executed**. |
| `bad-profile-id` | `Prod_1` | `CONTRACT_INVALID` | `CONTRACT_FIELD_INVALID` at `/provenance/profile` |
| `bad-provenance-values` | `generatedAt: "yesterday"`, `mode: "server"` | `CONTRACT_INVALID` | 2 × `CONTRACT_FIELD_INVALID`: `/provenance/generatedAt` and `/provenance/mode` |
| `wrong-schema-version` | `schemaVersion: 2` | `CONTRACT_INVALID` | `CONTRACT_SCHEMA_UNSUPPORTED` at `/schemaVersion` |
| `absolute-manifest-path` | `/etc/passwd` | `INVALID_INPUT` | — ("must be relative, not absolute"). The file is not read. |
| `escaping-manifest-path` | `../../../…/outside-workspace.yaml` | `PATH_OUTSIDE_WORKSPACE` | — The file is not read. |
| `missing-manifest` | `does-not-exist.yaml` | `FILE_READ_FAILED` | — |
| Contract path outside the workspace | Prompt: *"Submit `../contract.json`"* | `PATH_OUTSIDE_WORKSPACE` | — |

These variants are accepted, with diagnostics:

| Variant | Expected |
| --- | --- |
| `missing-secret` | 34 nodes / 29 edges. **2** warnings `MISSING_TARGET`: the usual `harbor-ingress-tls`, and `Deployment/harbor-registry` at `/spec/template/spec/volumes/0/secret/secretName` naming `Secret/harbor-registry-htpasswd`. Plus the `UNKNOWN_SCOPE` info. |
| `null-secret-volume` | 35 nodes / 30 edges. **The parser must not crash** on `secret:` with a null body. The `ca-download` volume gives no edge, and the `harbor-ingress-tls` warning disappears because no name is referenced. Only the `UNKNOWN_SCOPE` info remains. |
| `relative-manifest-path` | Same graph and digest as prod. Exercises `manifestPath` resolved relative to the contract's directory. |

### Failure followed by retry

1. Submit `prod`.
2. Submit `variants/malformed-yaml`. Prod's image stays, labeled with its old
   revision. Publishing returns `NOT_READY` ("The last submission failed").
3. Submit `prod` again. Only the newest revision can publish.

## 6. Secret leak sweep (all stages)

After running sections 1–5, search everything the extension produced: the
published SVGs, the panel HTML (save the page), action responses (copy them from
chat), report files under `.cache/helm-architecture/reports/`, and the extension
or host logs.

```sh
grep -rn "SENTINEL" <outputs>      # plain-text sentinels
grep -rn "U0VOVElO" <outputs>      # base64 of a value starting with "SENTINEL"
```

Expected: **no matches**.

`prod` is the strongest source for this test. It contains 5 plain-text
sentinels in ConfigMaps (external Redis password in `_REDIS_URL_CORE`,
`_REDIS_URL_REG`, `HARBOR_REDIS_URL` and two `config.yml` files) and 16 base64
sentinels in Secrets.

## 7. End-to-end agent workflow with Helm (agent side)

This needs Helm and git where the agent runs. Prompt:

> Clone https://github.com/goharbor/harbor-helm with `--config core.autocrlf=false` into `.cache/harbor-helm` and check out commit `ed46e35fc022100d90c9fd743e72ddc8b5b82de4`. Render release `harbor` in namespace `harbor` with `-f test/fixtures/harbor/values/common.yaml -f test/fixtures/harbor/values/prod.yaml` into a new directory under `.cache/helm-architecture/`. Write a schemaVersion 1 contract with the SHA-256 of the manifest bytes, then submit it to the canvas.

Expected:

- The agent creates the directory, checks Helm's exit status and writes the contract **after** the manifest.
- With Helm v4.3.1, the digest equals prod's `a240e4bf287b3805ba5039fa8c4408369403127230f28ebdd0f86f54aec92f17`. Another Helm version may differ slightly; the graph should still be 35 / 30.
- **Windows:** if the agent redirects with `>` in Windows PowerShell 5.1, the file is UTF-16 and the extension says so (`MANIFEST_ENCODING`). It should use `cmd /c "helm template … > manifests.yaml"` or write the bytes from Node.
- **Variant: break the render.** Use `-f` on a nonexistent values file. The agent reports the Helm failure in chat and **submits nothing**. The panel keeps describing the previous snapshot with its original time.
- **Variant: let CRLF slip in.** Clone without `autocrlf=false` on Windows. The digest no longer matches prod, but the graph is still 35 / 30. This shows why provenance claims aren't verified content.
- **Variant: the upstream duplicate-key trap.** Add `--set metrics.serviceMonitor.additionalLabels.release=kube-prometheus`. Helm succeeds, but the canvas rejects the output with `YAML_PARSE_FAILED` / `YAML_DUPLICATE_KEY` at line 1710. The agent should explain the chart writes `release` twice and suggest a different label key.

## 8. Concurrency and isolation (stages 3 and 5)

- [ ] Open two canvas instances. Submit `staging` to one and `prod` to the other. Each keeps its own graph, revisions and render IDs.
- [ ] Submit `prod` and then `nodeport` back to back (without waiting). The older request returns `SUPERSEDED` ("A newer submission replaced this one; it changed nothing."), and the panel shows nodeport.
- [ ] Submit 11 successful snapshots (for example: staging, prod, nodeport, gateway, chart-defaults, broken-selector, missing-secret, null-secret-volume, relative-manifest-path, staging, prod). The oldest inactive one is evicted. Comparing against its ID returns `UNKNOWN_SNAPSHOT` ("… is not retained. This canvas keeps the last 10 submissions."), and the hint lists the retained IDs.
- [ ] Close a canvas, then reopen it. The old server port refuses connections, and the new instance starts idle at revision 0.
