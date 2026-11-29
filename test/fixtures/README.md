# Test fixtures

## Layout

```
rendered/<case>/            Helm output (manifests.yaml) of the checkout test chart, and its contract.json
variants/<case>/            hand-written manifests and contracts for edge cases and rejections
views/<case>.view.yaml      saved view files: valid and rejected cases (test/view-file.test.mjs)
harbor/prod/                real-world input: the upstream Harbor chart's prod profile, kept as a manual demo
                            (see "Real-world demo: Harbor" in the repository README)
```

These are fixed inputs: they are no longer regenerated. The tests compare their bytes and the results drawn from them, so `.gitattributes` turns off line-ending conversion for every fixture folder.

## How the rendered fixtures were produced

The `rendered/` fixtures were produced the way the agent produces a submission, from a small synthetic chart (release `checkout`, chart `charts/checkout`, namespace `shop`; a Deployment, Service, Secret, an optional Ingress, and a vendored subchart with one unreferenced ConfigMap):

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

Recorded with Helm v4.3.1+gc0d08d0 on Windows (win32-x64), 2026-11-03. The chart source and the script that rendered it are in the Git history; they are not part of the current repository.

## The secret sentinel

The chart's `values.yaml` sets `secret.apiToken: HELM_ARCH_SENTINEL_9f2c41`. It reaches the rendered manifests in three places: Secret `stringData` (and base64 in `data`), a literal container environment value, and a Deployment annotation. Tests assert that neither the raw nor the base64 form appears in any response, snapshot, panel state or process output.

## Hand-written variants

| Case | What it checks |
| --- | --- |
| `kinds` | Lists, empty and non-object documents, cluster-scoped kinds with a namespace, a CRD and its custom resource, unknown kinds with and without a namespace, a `generateName`-only Job, a hook Job, CronJob nesting, projected volumes, PVCs, initContainer env and excluded `imagePullSecrets` |
| `malformed` | Invalid YAML after a valid document; the sentinel sits inside the broken part |
| `duplicate` | Two Services that normalize to the same identity |
| `graph` | Relationship rules: one Service matching a Deployment, a StatefulSet and a standalone Pod; a partial label match and a wrong-namespace match (no edges); a default backend with a port number; a missing backend Service; a resource backend; two references to one Secret merged into one edge; a PVC mount; a CronJob ConfigMap key; a hook Job; an unknown kind; Services with no and with an empty selector |
| `replicasets` | One Service selecting a ReplicaSet and a ReplicationController, each referencing a Secret, a ConfigMap and a PVC |
| `path-escape` | `manifestPath` climbs out of the workspace |
| `missing-manifest` | `manifestPath` names a file that does not exist |
