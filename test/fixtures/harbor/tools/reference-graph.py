"""Reference graph for the Harbor fixtures, following the v1 rules in
Helm-Canvas-Specification-v2.md (routes_to, selects_pods, uses_configmap,
uses_secret, mounts_pvc). This is a cross-check, not the implementation:
diagnostic codes here are descriptive labels, not the extension's codes.

Usage: py -I tools/reference-graph.py <manifests.yaml> <namespace> > expected.json
Needs PyYAML.
"""
import json
import sys

import yaml

POD_PATHS = {  # kind -> (pod spec path, pod metadata path)
    "Pod": (["spec"], ["metadata"]),
    "Deployment": (["spec", "template", "spec"], ["spec", "template", "metadata"]),
    "StatefulSet": (["spec", "template", "spec"], ["spec", "template", "metadata"]),
    "DaemonSet": (["spec", "template", "spec"], ["spec", "template", "metadata"]),
    "Job": (["spec", "template", "spec"], ["spec", "template", "metadata"]),
    "CronJob": (["spec", "jobTemplate", "spec", "template", "spec"],
                ["spec", "jobTemplate", "spec", "template", "metadata"]),
}


def dig(o, path):
    for p in path:
        if not isinstance(o, dict):
            return None
        o = o.get(p)
    return o


def ptr(*parts):
    return "/" + "/".join(str(p).replace("~", "~0").replace("/", "~1") for p in parts)


class StrictLoader(yaml.SafeLoader):
    """SafeLoader that rejects duplicate mapping keys, as the spec requires.
    Plain safe_load keeps the last value silently."""


def _strict_mapping(loader, node, deep=False):
    seen = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in seen:
            raise yaml.constructor.ConstructorError(
                None, None, f"duplicate mapping key {key!r}", key_node.start_mark)
        seen.add(key)
    return loader.construct_mapping(node, deep=deep)


StrictLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _strict_mapping)


def main(path, ns_default):
    objs, dupes = {}, []
    for d in yaml.load_all(open(path, encoding="utf-8"), Loader=StrictLoader):
        if not d:
            continue
        key = (d.get("kind"), dig(d, ["metadata", "namespace"]) or ns_default, dig(d, ["metadata", "name"]))
        if key in objs:
            dupes.append(f"{key[0]}/{key[2]}")
        objs[key] = d

    edges, diags = {}, []

    def add_edge(src, etype, dst, evidence):
        e = edges.setdefault((src, etype, dst), set())
        e.update(evidence)

    def ref(key, kind, name, etype, pointer, extra=()):
        src = f"{key[0]}/{key[2]}"
        if (kind, key[1], name) in objs:
            add_edge(src, etype, f"{kind}/{name}", [f"{src}#{pointer}"] + [f"{src}#{p}" for p in extra])
        else:
            diags.append({"severity": "warning", "label": "missing_target", "object": src,
                          "pointer": pointer, "target": f"{kind}/{name}"})

    for key, d in objs.items():
        kind = key[0]
        if kind == "Ingress":
            # Evidence is the backend Service name plus its port (number or name), as the extension records it.
            def backend(svc, base):
                if not (svc or {}).get("name"):
                    return
                port = svc.get("port") or {}
                pk = "number" if "number" in port else "name" if "name" in port else None
                ref(key, "Service", svc["name"], "routes_to", ptr(*base, "name"),
                    [ptr(*base, "port", pk)] if pk else [])
            backend(dig(d, ["spec", "defaultBackend", "service"]), ["spec", "defaultBackend", "service"])
            for ri, r in enumerate(dig(d, ["spec", "rules"]) or []):
                for pi, p in enumerate(dig(r, ["http", "paths"]) or []):
                    backend(dig(p, ["backend", "service"]), ["spec", "rules", ri, "http", "paths", pi, "backend", "service"])
        if kind == "Service":
            sel = dig(d, ["spec", "selector"]) or {}
            if sel:
                hit = False
                for k2, d2 in objs.items():
                    if k2[0] not in POD_PATHS or k2[1] != key[1]:
                        continue
                    mpath = POD_PATHS[k2[0]][1]
                    labels = dig(d2, mpath + ["labels"]) or {}
                    if all(labels.get(a) == b for a, b in sel.items()):
                        hit = True
                        ev = [f"Service/{key[2]}#{ptr('spec', 'selector', a)}" for a in sel]
                        ev += [f"{k2[0]}/{k2[2]}#{ptr(*mpath, 'labels', a)}" for a in sel]
                        add_edge(f"Service/{key[2]}", "selects_pods", f"{k2[0]}/{k2[2]}", ev)
                if not hit:
                    diags.append({"severity": "info", "label": "unmatched_selector", "object": f"Service/{key[2]}",
                                  "pointer": ptr("spec", "selector"), "selector": sel})
        if kind in POD_PATHS:
            sp = POD_PATHS[kind][0]
            ps = dig(d, sp) or {}
            for vi, v in enumerate(ps.get("volumes") or []):
                if (v.get("configMap") or {}).get("name"):
                    ref(key, "ConfigMap", v["configMap"]["name"], "uses_configmap", ptr(*sp, "volumes", vi, "configMap", "name"))
                if (v.get("secret") or {}).get("secretName"):
                    ref(key, "Secret", v["secret"]["secretName"], "uses_secret", ptr(*sp, "volumes", vi, "secret", "secretName"))
                if (v.get("persistentVolumeClaim") or {}).get("claimName"):
                    ref(key, "PersistentVolumeClaim", v["persistentVolumeClaim"]["claimName"], "mounts_pvc",
                        ptr(*sp, "volumes", vi, "persistentVolumeClaim", "claimName"))
                for si, s in enumerate(dig(v, ["projected", "sources"]) or []):
                    if (s.get("configMap") or {}).get("name"):
                        ref(key, "ConfigMap", s["configMap"]["name"], "uses_configmap", ptr(*sp, "volumes", vi, "projected", "sources", si, "configMap", "name"))
                    if (s.get("secret") or {}).get("name"):
                        ref(key, "Secret", s["secret"]["name"], "uses_secret", ptr(*sp, "volumes", vi, "projected", "sources", si, "secret", "name"))
            for group in ("containers", "initContainers"):
                for ci, c in enumerate(ps.get(group) or []):
                    for ei, ef in enumerate(c.get("envFrom") or []):
                        if (ef.get("configMapRef") or {}).get("name"):
                            ref(key, "ConfigMap", ef["configMapRef"]["name"], "uses_configmap", ptr(*sp, group, ci, "envFrom", ei, "configMapRef", "name"))
                        if (ef.get("secretRef") or {}).get("name"):
                            ref(key, "Secret", ef["secretRef"]["name"], "uses_secret", ptr(*sp, group, ci, "envFrom", ei, "secretRef", "name"))
                    for ei, e in enumerate(c.get("env") or []):
                        vf = e.get("valueFrom") or {}
                        if (vf.get("configMapKeyRef") or {}).get("name"):
                            ref(key, "ConfigMap", vf["configMapKeyRef"]["name"], "uses_configmap", ptr(*sp, group, ci, "env", ei, "valueFrom", "configMapKeyRef", "name"))
                        if (vf.get("secretKeyRef") or {}).get("name"):
                            ref(key, "Secret", vf["secretKeyRef"]["name"], "uses_secret", ptr(*sp, group, ci, "env", ei, "valueFrom", "secretKeyRef", "name"))
            for ti, t in enumerate(dig(d, ["spec", "volumeClaimTemplates"]) or []):
                diags.append({"severity": "note", "label": "implicit_pvc_not_drawn", "object": f"{kind}/{key[2]}",
                              "pointer": ptr("spec", "volumeClaimTemplates", ti), "claimTemplate": t["metadata"]["name"]})

    nodes = []
    for key, d in sorted(objs.items(), key=lambda kv: (kv[0][0], kv[0][2])):
        n = {"kind": key[0], "name": key[2], "apiVersion": d.get("apiVersion")}
        hook = dig(d, ["metadata", "annotations", "helm.sh/hook"])
        if hook:
            n["hook"] = hook
        if key[0] in ("Deployment", "StatefulSet") and dig(d, ["spec", "replicas"]) is not None:
            n["replicas"] = d["spec"]["replicas"]
        nodes.append(n)
    edge_list = [{"from": a, "type": t, "to": b, "evidence": sorted(ev)} for (a, t, b), ev in sorted(edges.items())]
    print(json.dumps({
        "note": "Reference cross-check from tools/reference-graph.py; not normative.",
        "counts": {"nodes": len(nodes), "edges": len(edge_list)},
        "duplicateObjects": dupes,
        "nodes": nodes,
        "edges": edge_list,
        "diagnostics": sorted(diags, key=lambda x: (x["severity"], x["object"], x["pointer"])),
    }, indent=2))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
