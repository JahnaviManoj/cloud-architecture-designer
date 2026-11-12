# Harbor fixtures

Real-world input for the Helm architecture canvas. The manifests are rendered
from the upstream [goharbor/harbor-helm](https://github.com/goharbor/harbor-helm)
chart at commit `ed46e35fc022100d90c9fd743e72ddc8b5b82de4` with Helm v4.3.1.
Each submission is a `contract.json` (schemaVersion 1) plus the `manifests.yaml`
it points to. Release `harbor`, namespace `harbor` throughout.

**What to test and what to expect:** see [TESTING.md](TESTING.md).

## Folder layout

```text
harbor/
├── .gitattributes          keeps git from rewriting Helm's exact bytes
├── README.md, TESTING.md
├── values/                 Helm values: common.yaml + one override per profile
├── staging/ prod/ nodeport/ gateway/ chart-defaults/
│   ├── contract.json       submit this path
│   ├── manifests.yaml
│   └── expected.json       reference nodes, edges, evidence pointers, diagnostics
├── variants/               edge cases and rejection cases derived from prod
└── tools/
    ├── render-fixtures.mjs Helm → manifests.yaml + contract.json (needs Helm)
    ├── make-variants.mjs   prod → variants/ (no Helm needed)
    └── reference-graph.py  manifests.yaml → expected.json (needs PyYAML)
```

## Moving this folder

- **It works from any location.** Each contract's `manifestPath` is relative to
  the contract's own directory, and provenance `values` paths are relative to
  this folder (they are informational only).
- **Keep `.gitattributes`.** With `core.autocrlf=true`, git would convert
  line endings on checkout and the manifests would no longer be Helm's bytes.
- **Adjust `contractPath` to the new location.** It is relative to the
  workspace root. TESTING.md assumes `test/fixtures/harbor/`. If you place the
  folder elsewhere, find and replace that prefix.

## Profiles

| Profile | Values (in order) | Nodes | Edges | Exercises |
| --- | --- | --- | --- | --- |
| `staging` | common, staging | 25 | 24 | Ingress entry; internal Postgres and Redis StatefulSets; no PVCs; Trivy off |
| `prod` | common, prod | 35 | 30 | External DB and Redis; scaled replicas; PVCs; PDBs; exporter; `ServiceMonitor` (custom kind); pre-upgrade hook `Job` |
| `nodeport` | common, nodeport | 32 | 28 | No Ingress. Traffic enters at `Service/harbor` (NodePort) → `Deployment/harbor-nginx`. |
| `gateway` | common, gateway | 30 | 26 | `HTTPRoute` entry point. Custom kind with no CRD and no v1 edge rule, so it is isolated. |
| `chart-defaults` | *(none)* | 31 | 29 | The chart as shipped. **Random keys and certificates give different bytes on every render.** |

The counts come from `tools/reference-graph.py`, which applies the spec's v1
rules. Its nodes, edges and evidence pointers match the extension exactly, and
`test/harbor.test.mjs` asserts that on every `npm test`. Its diagnostic labels
are descriptive, not the extension's codes (`missing_target` =
`MISSING_TARGET`, `unmatched_selector` = `SELECTOR_UNMATCHED`; the extension
emits nothing for `implicit_pvc_not_drawn`).

## Secret sentinels

Every credential is a dummy `SENTINEL-…` string. Most appear only
base64-encoded inside `Secret.data` (search for the prefix `U0VOVElO`).
**In `prod`, Harbor writes the external Redis password in plain text** inside the
ConfigMaps `harbor-core`, `harbor-exporter-env`, `harbor-jobservice` and
`harbor-registry`. This is upstream behavior.

## Regenerating

```sh
# --config core.autocrlf=false is required on Windows. Without it, CRLF from the
# templates leaks into the render and the bytes become machine-specific.
# The script refuses CRLF output.
git clone --config core.autocrlf=false https://github.com/goharbor/harbor-helm /tmp/harbor-helm
git -C /tmp/harbor-helm checkout ed46e35fc022100d90c9fd743e72ddc8b5b82de4

node tools/render-fixtures.mjs /tmp/harbor-helm          # all profiles (or name some)
node tools/make-variants.mjs                             # rebuild variants/ from prod
py -I tools/reference-graph.py prod/manifests.yaml harbor > prod/expected.json
```

`make-variants.mjs` deletes and rebuilds `variants/`, so afterwards regenerate
`expected.json` for `variants/broken-selector`, `variants/missing-secret` and
`variants/null-secret-volume` the same way. Then run `npm test` from the
workspace root.

At the same commit and Helm version, every profile except `chart-defaults`
renders byte-identically. Only `generatedAt` changes. `render-fixtures.mjs` runs
`helm template harbor <chart> --namespace harbor --include-crds -f …`, writes the
manifest, hashes it, then writes the contract last with an atomic rename.

## Upstream chart quirks

- **`secret: null` volume.** With `expose.tls.certSource: secret` and no
  `caSecretName`, core's `ca-download` volume renders with no source. The
  `common.yaml` file avoids this; `variants/null-secret-volume` reproduces it.
- **`lookup` and random values.** `core-secret`, `registry-secret`,
  `jobservice-secrets` and `_helpers.tpl` call `lookup`. Rendered locally, they
  fall back to values or random strings.
- **bcrypt salt.** `registry.credentials.htpasswdString` must be pinned, or
  every render differs.
- **Duplicate `release` label.** The ServiceMonitor template appends
  `metrics.serviceMonitor.additionalLabels` verbatim after the chart's own
  labels, which already include `release`. Setting
  `additionalLabels.release` (the usual kube-prometheus-stack selector)
  renders a mapping with the key twice. Helm doesn't complain, but the spec
  requires rejecting duplicate YAML keys, so the canvas fails it with
  `YAML_DUPLICATE_KEY`. `prod.yaml` uses `prometheus: kube-prometheus`
  instead; `variants/duplicate-yaml-key` reproduces the quirk.
  `reference-graph.py` also rejects duplicate keys, because PyYAML's
  `safe_load` would silently keep the last one.
