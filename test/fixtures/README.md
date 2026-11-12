# Test fixtures

## Layout

```
source/                     a small "repository" that the agent renders from
  charts/checkout/          synthetic chart: Deployment, Service, Secret, optional Ingress
    charts/fixture-info/    vendored subchart: one unreferenced ConfigMap
  values/                   common.yaml, staging.yaml, prod.yaml (applied in that order)
  variants/                 extra values files that break one thing each
rendered/<case>/            Helm output (manifests.yaml) and its contract.json
variants/<case>/            hand-written manifests and contracts for edge cases and rejections
views/<case>.view.yaml      saved view files: valid and rejected cases (test/view-file.test.mjs)
harbor/                     real-world input: the upstream Harbor chart in 5 profiles plus 16 variants
                            (see harbor/README.md; checked by test/harbor.test.mjs)
```

`rendered/` and `variants/` are hashed byte for byte, so `.gitattributes` turns off line-ending conversion for them.

## How the rendered fixtures were produced

The fixtures are produced the way the agent would produce a submission. From `test/fixtures/source`:

```sh
helm template checkout charts/checkout --namespace shop --dry-run=client --include-crds \
  -f values/common.yaml -f values/prod.yaml > manifests.yaml
```

| Case | Values files, in order |
| --- | --- |
| `staging` | `values/common.yaml`, `values/staging.yaml` |
| `prod` | `values/common.yaml`, `values/prod.yaml` |
| `prod-broken-selector` | prod, then `variants/broken-selector.yaml` (Service selector `app=checkout-wrong`) |
| `prod-missing-secret` | prod, then `variants/missing-secret.yaml` (no Secret object) |

After Helm succeeds, the script writes the manifest and then `contract.json` last. `npm run fixtures:render` does all of this and `npm run fixtures:check` confirms the committed bytes still match a fresh render. Both need Helm; nothing else in the repository does.

Recorded with Helm v4.3.1+gc0d08d0 on Windows (win32-x64), 2026-11-03.

## Asking Copilot to render the test chart

The agent workflow is in `.github/extensions/helm-architecture/AGENT-INSTRUCTIONS.md`. In this repository, the test chart to name in a request is:

- release `checkout`, chart `charts/checkout`, namespace `shop`
- run from `test/fixtures/source`, with values `values/common.yaml` then `values/prod.yaml` (or `values/staging.yaml`)
- write the output to the workspace-root `.cache/` directory, not inside `test/fixtures`

The broken-selector case is rendered with `values/common.yaml`, `values/prod.yaml`, then `variants/broken-selector.yaml`. The fix is the selector in `variants/broken-selector.yaml`.

## The secret sentinel

`values.yaml` sets `secret.apiToken: HELM_ARCH_SENTINEL_9f2c41`. It reaches the rendered manifests in three places: Secret `stringData` (and base64 in `data`), a literal container environment value, and a Deployment annotation. Tests assert that neither the raw nor the base64 form appears in any response, snapshot, panel state or process output.

## Hand-written variants

| Case | What it checks |
| --- | --- |
| `kinds` | Lists, empty and non-object documents, cluster-scoped kinds with a namespace, a CRD and its custom resource, unknown kinds with and without a namespace, a `generateName`-only Job, a hook Job, CronJob nesting, projected volumes, PVCs, initContainer env and excluded `imagePullSecrets` |
| `malformed` | Invalid YAML after a valid document; the sentinel sits inside the broken part |
| `duplicate` | Two Services that normalize to the same identity |
| `graph` | Relationship rules: one Service matching a Deployment, a StatefulSet and a standalone Pod; a partial label match and a wrong-namespace match (no edges); a default backend with a port number; a missing backend Service; a resource backend; two references to one Secret merged into one edge; a PVC mount; a CronJob ConfigMap key; a hook Job; an unknown kind; Services with no and with an empty selector |
| `path-escape` | `manifestPath` climbs out of the workspace |
| `missing-manifest` | `manifestPath` names a file that does not exist |
