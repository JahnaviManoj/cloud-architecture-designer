// Graph contract: relationships derived from the sanitized projection.
//
//   routes_to      Ingress → Service           named Service backends, same namespace
//   selects_pods   Service → Pod or workload   every selector pair matches the pod-template labels, same namespace
//   uses_configmap / uses_secret / mounts_pvc
//                  Pod or workload → resource  explicit references kept by the projection, same namespace
//
// Every edge carries evidence: the rendered object and the JSON Pointer of each
// field that produced it. A reference to a resource that was not rendered gives
// a diagnostic on the referencing object and no edge.

import { diagnostic, sortDiagnostics } from "./diagnostics.mjs";
import { resourceId } from "./kubernetes.mjs";
import { pointerToken } from "./strict-json.mjs";

export const EDGE_TYPES = ["routes_to", "selects_pods", "uses_configmap", "uses_secret", "mounts_pvc"];
export const DEFAULT_MAX_EDGES = 2000;

const REFERENCE_TARGETS = {
    configMap: { kind: "ConfigMap", type: "uses_configmap" },
    secret: { kind: "Secret", type: "uses_secret" },
    persistentVolumeClaim: { kind: "PersistentVolumeClaim", type: "mounts_pvc" },
};

function compareText(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Canonical edge ID: the JSON string of [from, type, to]. */
export function edgeId(from, type, to) {
    return JSON.stringify([from, type, to]);
}

const coreId = (kind, namespace, name) => resourceId({ group: "core", kind, scope: "namespaced", namespace, name });

/**
 * @param {object} snapshot  from ingestSubmission: renderId, provenance, resources
 * @param {{ maxEdges?: number }} [options]
 * @returns {{ edges: object[], diagnostics: object[], fatal?: { code: string, message: string } }}
 */
export function buildEdges(snapshot, { maxEdges = DEFAULT_MAX_EDGES } = {}) {
    const { resources, renderId } = snapshot;
    const chart = snapshot.provenance?.chart ?? null;
    const byId = new Map(resources.map((r) => [r.id, r]));
    const edges = new Map();
    const diagnostics = [];

    const evidence = (resource, pointer, field, value) => ({
        renderId,
        chart,
        template: resource.sources[0]?.template ?? null,
        objectId: resource.id,
        pointer,
        field,
        ...(value !== undefined ? { value } : {}),
    });
    const addEdge = (from, type, to, items) => {
        const id = edgeId(from, type, to);
        const edge = edges.get(id) ?? { id, from, to, type, evidence: [] };
        for (const item of items) {
            if (!edge.evidence.some((e) => e.objectId === item.objectId && e.pointer === item.pointer)) edge.evidence.push(item);
        }
        edges.set(id, edge);
    };
    const missing = (resource, pointer, kind, name, what) => {
        diagnostics.push(diagnostic({
            code: "MISSING_TARGET", severity: "warning", objectId: resource.id, pointer, target: { kind, name },
            message: `${resource.kind} ${resource.name} ${what} ${kind} ${name}`
                + (resource.namespace ? ` in namespace ${resource.namespace}` : "")
                + ", which is not in the rendered manifests; no edge is drawn.",
        }));
    };

    // routes_to
    for (const ingress of resources) {
        if (ingress.group !== "networking.k8s.io" || ingress.kind !== "Ingress") continue;
        for (const backend of ingress.attributes.backends ?? []) {
            const namePointer = `${backend.pointer}/name`;
            const target = coreId("Service", ingress.namespace, backend.service);
            if (!byId.has(target)) {
                missing(ingress, namePointer, "Service", backend.service, "routes to");
                continue;
            }
            const items = [evidence(ingress, namePointer, "backend service name", backend.service)];
            if (backend.port) {
                const portKey = "number" in backend.port ? "number" : "name";
                items.push(evidence(ingress, `${backend.pointer}/port/${portKey}`, `backend port ${portKey}`, backend.port[portKey]));
            }
            addEdge(ingress.id, "routes_to", target, items);
        }
        for (const pointer of ingress.attributes.resourceBackends ?? []) {
            diagnostics.push(diagnostic({
                code: "RESOURCE_BACKEND", severity: "info", objectId: ingress.id, pointer,
                message: "This Ingress backend points to a resource, not a Service; it is not drawn.",
            }));
        }
    }

    // selects_pods
    const podHolders = resources.filter((r) => r.attributes.podTemplate);
    for (const service of resources) {
        if (service.group !== "core" || service.kind !== "Service") continue;
        const selector = service.attributes.selector;
        const pairs = Object.entries(selector?.matchLabels ?? {});
        if (!pairs.length) {
            diagnostics.push(diagnostic({
                code: "SELECTORLESS_SERVICE", severity: "info", objectId: service.id, pointer: selector?.pointer,
                message: `Service ${service.name} has ${selector ? "an empty" : "no"} selector, so no Pods are inferred for it.`,
            }));
            continue;
        }
        let matched = 0;
        for (const holder of podHolders) {
            if (holder.namespace !== service.namespace) continue;
            const labels = holder.attributes.podTemplate.labels;
            if (!pairs.every(([k, v]) => Object.hasOwn(labels, k) && labels[k] === v)) continue;
            matched++;
            const items = [];
            for (const [k, v] of pairs) {
                items.push(evidence(service, `${selector.pointer}/${pointerToken(k)}`, `selector ${k}`, v));
                items.push(evidence(holder, `${holder.attributes.podTemplate.labelsPointer}/${pointerToken(k)}`, `pod label ${k}`, labels[k]));
            }
            addEdge(service.id, "selects_pods", holder.id, items);
        }
        if (!matched) {
            diagnostics.push(diagnostic({
                code: "SELECTOR_UNMATCHED", severity: "info", objectId: service.id, pointer: selector.pointer,
                message: `Service ${service.name} selects ${pairs.map(([k, v]) => `${k}=${v}`).join(", ")}, `
                    + `but no rendered Pod or pod template in namespace ${service.namespace} has all of these labels.`,
            }));
        }
    }

    // uses_configmap, uses_secret, mounts_pvc
    for (const holder of podHolders) {
        for (const ref of holder.attributes.references ?? []) {
            const { kind, type } = REFERENCE_TARGETS[ref.type];
            const target = coreId(kind, holder.namespace, ref.name);
            if (!byId.has(target)) {
                missing(holder, ref.pointer, kind, ref.name, "references");
                continue;
            }
            addEdge(holder.id, type, target, [evidence(holder, ref.pointer, `${kind} reference`, ref.name)]);
        }
    }

    if (edges.size > maxEdges) {
        return { fatal: { code: "LIMIT_EXCEEDED", message: `The graph has more than ${maxEdges} edges, the limit for one diagram.` } };
    }
    const sorted = [...edges.values()]
        .map((e) => ({ ...e, evidence: e.evidence.sort((a, b) => compareText(a.objectId, b.objectId) || compareText(a.pointer, b.pointer)) }))
        .sort((a, b) => compareText(a.from, b.from) || compareText(a.type, b.type) || compareText(a.to, b.to));
    return { edges: sorted, diagnostics: sortDiagnostics(diagnostics) };
}
