// Relationships and evidence, graph diagnostics, the view
// projection, diagram assembly, SVG safety and determinism.
// Run with `npm test`. No Copilot host, Helm or network is required.
//
// The reference SVG (test/reference/prod.svg) is the accepted render of the
// prod fixture. After an intended visual change, regenerate it with
//   UPDATE_REFERENCE=1 node --test test/render.test.mjs
// and review the new image before committing it.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCanvasOptions } from "../.github/extensions/cloud-architecture-designer/lib/canvas.mjs";
import { DEFAULT_LIMITS } from "../.github/extensions/cloud-architecture-designer/lib/ingest.mjs";
import { edgeId } from "../.github/extensions/cloud-architecture-designer/lib/graph.mjs";
import { DEFAULT_VIEW, normalizeView, projectView } from "../.github/extensions/cloud-architecture-designer/lib/view.mjs";
import { wrapName } from "../.github/extensions/cloud-architecture-designer/lib/diagram.mjs";
import { findSvgProblems } from "../.github/extensions/cloud-architecture-designer/lib/svg-safety.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIX = "test/fixtures";
const REFERENCE = join(ROOT, "test", "reference", "prod.svg");
const SENTINELS = [/HELM_ARCH_SENTINEL_9f2c41/, /SEVMTV9BUkNIX1NFTlRJTkVMXzlmMmM0MQ/];

const ID = {
    deploy: "k8s/apps/Deployment/namespaced/shop/checkout",
    cm: "k8s/core/ConfigMap/namespaced/shop/fixture-info",
    secret: "k8s/core/Secret/namespaced/shop/checkout",
    svc: "k8s/core/Service/namespaced/shop/checkout",
    ing: "k8s/networking.k8s.io/Ingress/namespaced/shop/checkout",
};

// --- Harness -------------------------------------------------------------------

const canvases = [];
after(() => Promise.all(canvases.map((c) => c.closeAll())));

let nextId = 1;
async function openInstance(opts = {}) {
    const c = createCanvasOptions(opts);
    canvases.push(c);
    const instanceId = `s2-${nextId++}`;
    const { url } = await c.options.open({ instanceId, session: { workingDirectory: ROOT } });
    return { instance: await c.instances.get(instanceId), url };
}

async function ingest(name, opts) {
    const { instance, url } = await openInstance(opts);
    const res = await instance.ingest({ contractPath: `${FIX}/${name}/contract.json` });
    return { instance, url, res, snap: instance.activeSnapshot };
}

function get(url) {
    const u = new URL(url);
    return new Promise((resolveGet, reject) => {
        const req = request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, agent: false }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolveGet({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        });
        req.on("error", reject);
        req.end();
    });
}

const edgeKeys = (snap) => snap.edges.map((e) => `${e.type} ${e.from} -> ${e.to}`);
const decode = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const svgTitles = (svg, cls) => [...svg.matchAll(new RegExp(`<g id="[^"]+" class="${cls}">\\s*<title>([^<]*)</title>`, "g"))].map((m) => decode(m[1]));
const svgTexts = (svg) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => decode(m[1]));

// --- Release fixture: exact graphs -------------------------------------------------

test("prod: 5 nodes, 3 edges with exact evidence", async () => {
    const { res, snap } = await ingest("rendered/prod");
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.counts, { nodes: 5, edges: 3, byKind: { ConfigMap: 1, Deployment: 1, Ingress: 1, Secret: 1, Service: 1 } });
    assert.deepEqual(snap.edges, [
        {
            id: edgeId(ID.deploy, "uses_secret", ID.secret), from: ID.deploy, to: ID.secret, type: "uses_secret",
            evidence: [{
                renderId: snap.renderId, chart: "charts/checkout", template: "checkout/templates/deployment.yaml", objectId: ID.deploy,
                pointer: "/spec/template/spec/containers/0/envFrom/0/secretRef/name", field: "Secret reference", value: "checkout",
            }],
        },
        {
            id: edgeId(ID.svc, "selects_pods", ID.deploy), from: ID.svc, to: ID.deploy, type: "selects_pods",
            evidence: [
                { renderId: snap.renderId, chart: "charts/checkout", template: "checkout/templates/deployment.yaml", objectId: ID.deploy,
                    pointer: "/spec/template/metadata/labels/app", field: "pod label app", value: "checkout" },
                { renderId: snap.renderId, chart: "charts/checkout", template: "checkout/templates/service.yaml", objectId: ID.svc,
                    pointer: "/spec/selector/app", field: "selector app", value: "checkout" },
            ],
        },
        {
            id: edgeId(ID.ing, "routes_to", ID.svc), from: ID.ing, to: ID.svc, type: "routes_to",
            evidence: [
                { renderId: snap.renderId, chart: "charts/checkout", template: "checkout/templates/ingress.yaml", objectId: ID.ing,
                    pointer: "/spec/rules/0/http/paths/0/backend/service/name", field: "backend service name", value: "checkout" },
                { renderId: snap.renderId, chart: "charts/checkout", template: "checkout/templates/ingress.yaml", objectId: ID.ing,
                    pointer: "/spec/rules/0/http/paths/0/backend/service/port/name", field: "backend port name", value: "http" },
            ],
        },
    ]);
    assert.equal(JSON.parse(snap.edges[0].id).length, 3, "edge ID is the canonical JSON of [from, type, to]");
    assert.deepEqual(snap.diagnostics, []);
});

test("staging: 4 nodes, 2 edges; the ConfigMap stays as an isolated node", async () => {
    const { res, snap } = await ingest("rendered/staging");
    assert.deepEqual([res.counts.nodes, res.counts.edges], [4, 2]);
    assert.deepEqual(edgeKeys(snap), [`uses_secret ${ID.deploy} -> ${ID.secret}`, `selects_pods ${ID.svc} -> ${ID.deploy}`]);
    assert.ok(snap.resources.some((r) => r.id === ID.cm));
});

test("broken selector: 5 nodes, 2 edges and an informational unmatched-selector diagnostic", async () => {
    const { res, snap } = await ingest("rendered/prod-broken-selector");
    assert.deepEqual([res.counts.nodes, res.counts.edges], [5, 2]);
    assert.ok(!snap.edges.some((e) => e.type === "selects_pods"));
    assert.deepEqual(snap.diagnostics.map(({ code, severity, objectId, pointer }) => ({ code, severity, objectId, pointer })), [
        { code: "SELECTOR_UNMATCHED", severity: "info", objectId: ID.svc, pointer: "/spec/selector" },
    ]);
    assert.match(snap.diagnostics[0].message, /app=checkout-wrong/);
});

test("missing Secret: 4 nodes, 2 edges and a warning naming the target and the referencing field", async () => {
    const { res, snap } = await ingest("rendered/prod-missing-secret");
    assert.deepEqual([res.counts.nodes, res.counts.edges], [4, 2]);
    assert.deepEqual(snap.diagnostics.map(({ code, severity, objectId, pointer, target }) => ({ code, severity, objectId, pointer, target })), [{
        code: "MISSING_TARGET", severity: "warning", objectId: ID.deploy,
        pointer: "/spec/template/spec/containers/0/envFrom/0/secretRef/name", target: { kind: "Secret", name: "checkout" },
    }]);
    assert.ok(snap.edges.every((e) => snap.resources.some((r) => r.id === e.to)), "no dangling edge");
});

// --- Relationship rules ------------------------------------------------------------

test("relationship cases: multiple matches, partial match, wrong namespace, merging, CronJob, hooks", async () => {
    const { res, snap } = await ingest("variants/graph");
    assert.equal(res.ok, true, JSON.stringify(res));
    const S = "k8s/core/Service/namespaced/shop/api";
    const D = "k8s/apps/Deployment/namespaced/shop/api";
    assert.equal(res.counts.nodes, 15);
    assert.deepEqual(edgeKeys(snap), [
        `mounts_pvc ${D} -> k8s/core/PersistentVolumeClaim/namespaced/shop/api-data`,
        `uses_configmap ${D} -> k8s/core/ConfigMap/namespaced/shop/api-config`,
        `uses_secret ${D} -> k8s/core/Secret/namespaced/shop/api-creds`,
        "uses_configmap k8s/batch/CronJob/namespaced/shop/report -> k8s/core/ConfigMap/namespaced/shop/api-config",
        "uses_secret k8s/batch/Job/namespaced/shop/migrate -> k8s/core/Secret/namespaced/shop/api-creds",
        `selects_pods ${S} -> ${D}`,
        `selects_pods ${S} -> k8s/apps/StatefulSet/namespaced/shop/api-store`,
        `selects_pods ${S} -> k8s/core/Pod/namespaced/shop/api-debug`,
        `routes_to k8s/networking.k8s.io/Ingress/namespaced/shop/front -> ${S}`,
    ], "no edge to the partial-match DaemonSet or the Deployment in namespace other");

    const find = (type, to) => snap.edges.find((e) => e.type === type && e.to.endsWith(to));
    assert.deepEqual(find("uses_secret", "api-creds").evidence.filter((e) => e.objectId === D).map((e) => e.pointer), [
        "/spec/template/spec/containers/0/envFrom/0/secretRef/name",
        "/spec/template/spec/volumes/1/secret/secretName",
    ], "two references to one Secret merge into one edge with sorted evidence");
    assert.deepEqual(find("routes_to", "shop/api").evidence.map((e) => [e.pointer, e.value]), [
        ["/spec/defaultBackend/service/name", "api"],
        ["/spec/defaultBackend/service/port/number", 8080],
    ]);
    assert.deepEqual(find("selects_pods", "api-debug").evidence.map((e) => e.pointer), [
        "/metadata/labels/app", "/metadata/labels/tier", "/spec/selector/app", "/spec/selector/tier",
    ], "both sides of a match are evidence");
    assert.equal(find("uses_configmap", "api-config").evidence[0].pointer, "/spec/template/spec/volumes/0/configMap/name");

    const diag = snap.diagnostics.map((d) => `${d.severity} ${d.code} ${d.objectId ?? ""} ${d.pointer ?? ""}`.trim());
    assert.deepEqual(diag, [
        "warning MISSING_TARGET k8s/apps/Deployment/namespaced/other/api /spec/template/spec/containers/0/envFrom/0/configMapRef/name",
        "warning MISSING_TARGET k8s/networking.k8s.io/Ingress/namespaced/shop/front /spec/rules/0/http/paths/0/backend/service/name",
        "info UNKNOWN_SCOPE",
        "info SELECTORLESS_SERVICE k8s/core/Service/namespaced/shop/empty-selector /spec/selector",
        "info SELECTORLESS_SERVICE k8s/core/Service/namespaced/shop/external-db",
        "info RESOURCE_BACKEND k8s/networking.k8s.io/Ingress/namespaced/shop/front /spec/rules/0/http/paths/1/backend/resource",
    ]);
    assert.match(snap.diagnostics[0].message, /in namespace other/);
});

test("ReplicaSet and ReplicationController: selected by a Service, with their Secret, ConfigMap and PVC references", async () => {
    const { res, snap } = await ingest("variants/replicasets");
    assert.equal(res.ok, true, JSON.stringify(res));
    const S = "k8s/core/Service/namespaced/shop/web";
    const RS = "k8s/apps/ReplicaSet/namespaced/shop/web-rs";
    const RC = "k8s/core/ReplicationController/namespaced/shop/web-rc";
    const refs = (w) => [
        `mounts_pvc ${w} -> k8s/core/PersistentVolumeClaim/namespaced/shop/data`,
        `uses_configmap ${w} -> k8s/core/ConfigMap/namespaced/shop/conf`,
        `uses_secret ${w} -> k8s/core/Secret/namespaced/shop/creds`,
    ];
    assert.deepEqual(edgeKeys(snap), [...refs(RS), ...refs(RC), `selects_pods ${S} -> ${RS}`, `selects_pods ${S} -> ${RC}`]);
    assert.deepEqual(snap.diagnostics, [], "no unmatched-selector diagnostic for the Service");
    const secret = snap.edges.find((e) => e.type === "uses_secret" && e.from === RC);
    assert.equal(secret.evidence[0].pointer, "/spec/template/spec/containers/0/envFrom/0/secretRef/name");
});

test("graph output is deterministic and every edge endpoint exists", async () => {
    const a = (await ingest("variants/graph")).snap;
    const b = (await ingest("variants/graph")).snap;
    const strip = (s) => JSON.stringify({ resources: s.resources, edges: s.edges.map((e) => ({ ...e, evidence: e.evidence.map(({ renderId, ...rest }) => rest) })) });
    assert.equal(strip(a), strip(b));
    const ids = new Set(a.resources.map((r) => r.id));
    for (const e of a.edges) assert.ok(ids.has(e.from) && ids.has(e.to), e.id);
});

test("the edge ceiling is enforced", async () => {
    const { res } = await ingest("rendered/prod", { limits: { ...DEFAULT_LIMITS, maxEdges: 2 } });
    assert.equal(res.code, "LIMIT_EXCEEDED");
    assert.match(res.message, /more than 2 edges/);
});

// --- View projection ---------------------------------------------------------------

test("hiding Secret in prod: 4 nodes and 2 edges shown, 1 node and 1 edge hidden; the full graph is kept", async () => {
    const { instance, snap } = await ingest("rendered/prod");
    const projection = projectView(snap, normalizeView({ hiddenKinds: ["Secret"] }).view);
    assert.deepEqual([projection.nodes.length, projection.edges.length], [4, 2]);
    assert.deepEqual(projection.hidden, { nodes: 1, edges: 1, byKind: { Secret: 1 } });
    assert.equal(snap.resources.length, 5, "the retained graph is unfiltered");

    // Through the instance: the view persists across submissions and the response reports hidden totals.
    instance.view = normalizeView({ hiddenKinds: ["Secret"] }).view;
    const res = await instance.ingest({ contractPath: `${FIX}/rendered/prod/contract.json` });
    assert.deepEqual(res.hidden, { nodes: 1, edges: 1 });
    assert.deepEqual(instance.diagram.visible, { nodes: 4, edges: 2 });
    assert.ok(!svgTexts(instance.svg).includes("Secret"), "no Secret label in the image");
    assert.ok(!svgTitles(instance.svg, "node").includes(ID.secret));
    const outlineIds = instance.diagram.outline.groups.flatMap((g) => [...g.resources, ...g.hooks]).map((r) => r.id);
    assert.ok(!outlineIds.includes(ID.secret));
    assert.equal(instance.diagram.legend.hidden, "Hidden: 1 Secret; 1 relationship");
});

test("view validation", () => {
    assert.deepEqual(normalizeView({}).view, { groupBy: "namespace", direction: "TB", hiddenKinds: [] });
    assert.deepEqual(normalizeView({ hiddenKinds: ["Secret", "ConfigMap", "Secret"] }).view.hiddenKinds, ["ConfigMap", "Secret"]);
    assert.ok(normalizeView({ groupBy: "kind" }).error);
    assert.ok(normalizeView({ direction: "BT" }).error);
    assert.ok(normalizeView({ hiddenKinds: "Secret" }).error);
    assert.ok(normalizeView({ hiddenKinds: ["not a kind"] }).error);
    assert.deepEqual(DEFAULT_VIEW.hiddenKinds, []);
});

// --- Diagram -----------------------------------------------------------------------

test("prod diagram: image, outline and legend come from the same projection", async () => {
    const { instance, url, res } = await ingest("rendered/prod");
    const svg = instance.svg;
    assert.deepEqual(findSvgProblems(svg), []);
    assert.equal(res.svgSha256, instance.diagram.svgSha256);

    const nodeTitles = svgTitles(svg, "node").sort();
    const outlineIds = instance.diagram.outline.groups.flatMap((g) => [...g.resources, ...g.hooks]).map((r) => r.id).sort();
    assert.deepEqual(nodeTitles, Object.values(ID).sort(), "every visible node is drawn, titled by its resource ID");
    assert.deepEqual(outlineIds, nodeTitles, "outline and image list the same resources");
    assert.equal(svgTitles(svg, "edge").length, 3);

    const texts = svgTexts(svg);
    for (const t of ["Ingress", "Service", "Deployment", "Secret", "ConfigMap", "checkout", "fixture-info",
        "routes to", "selects Pods", "uses Secret", "namespace shop", "checkout · prod", "replicas 3"]) {
        assert.ok(texts.includes(t), `SVG shows "${t}"`);
    }
    for (const kind of ["ingress", "service", "deployment", "secret", "configmap"]) {
        assert.match(svg, new RegExp(`<symbol id="hc-[0-9a-f]{8}-icon-${kind}" viewBox=`), `${kind} icon is embedded`);
    }
    assert.match(svg, /^<svg role="img" aria-label="Architecture of checkout prod: 5 resources and 3 relationships\./);
    assert.deepEqual(instance.diagram.legend.entries, [
        { line: "solid", labels: ["routes to", "selects Pods"] },
        { line: "dashed", labels: ["uses Secret"] },
    ]);

    const ing = instance.diagram.outline.groups[0].resources.find((r) => r.kind === "Ingress");
    assert.deepEqual(ing.outgoing.map((e) => `${e.label} → ${e.name}`), ["routes to → Service checkout"]);

    const served = await get(url + `diagram.svg?rev=${res.revision}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers["content-type"], "image/svg+xml");
    assert.equal(served.body, svg, "the panel serves the exact bytes");
});

test("diagram bytes are deterministic for the same snapshot and view, and match the accepted reference", async () => {
    const { instance, snap } = await ingest("rendered/prod");
    const again = await instance.renderDiagram(snap, instance.view);
    assert.equal(again.svg, instance.svg);
    const other = (await ingest("rendered/prod")).instance.svg;
    assert.equal(other, instance.svg, "a second submission of the same manifest draws identical bytes");

    // The subtitle is the producer only; no manifest digest is drawn.
    const texts = svgTexts(instance.svg);
    const p = snap.provenance;
    assert.ok(texts.includes(`${p.producer} ${p.producerVersion}`), "producer line");
    assert.ok(!texts.some((t) => /manifest/i.test(t)), "no text mentions a manifest");

    if (process.env.UPDATE_REFERENCE === "1" || !existsSync(REFERENCE)) {
        mkdirSync(dirname(REFERENCE), { recursive: true });
        writeFileSync(REFERENCE, instance.svg);
    }
    assert.equal(instance.svg, readFileSync(REFERENCE, "utf8"), "matches test/reference/prod.svg");
});

test("unknown and custom kinds use the generic icon; hooks are drawn in their own group", async () => {
    const { instance } = await ingest("variants/graph");
    const svg = instance.svg;
    assert.deepEqual(findSvgProblems(svg), []);
    assert.match(svg, /-icon-generic"/);
    assert.ok(svgTexts(svg).includes("Helm hooks"));
    assert.ok(svgTexts(svg).includes("hook pre-install"));
    const hooks = instance.diagram.outline.groups.find((g) => g.label === "namespace shop").hooks;
    assert.deepEqual(hooks.map((h) => h.id), ["k8s/batch/Job/namespaced/shop/migrate"]);
    assert.deepEqual(instance.diagram.outline.groups.map((g) => g.label),
        ["namespace other", "namespace shop", "cluster-scoped and unscoped"]);
});

test("direction and grouping change the layout but not the content", async () => {
    const { instance, snap } = await ingest("rendered/prod");
    const lr = await instance.renderDiagram(snap, normalizeView({ direction: "LR", groupBy: "none" }).view);
    assert.notEqual(lr.svg, instance.svg);
    assert.deepEqual(svgTitles(lr.svg, "node").sort(), svgTitles(instance.svg, "node").sort());
    assert.ok(!svgTexts(lr.svg).includes("namespace shop"));
    assert.ok(svgTexts(lr.svg).some((t) => t.includes("ns shop")), "namespace moves into each node label");
});

test("a layout failure installs no snapshot", async () => {
    const { instance, res } = await ingest("rendered/prod", { timeoutMs: 1 });
    assert.equal(res.code, "RENDER_LIMIT");
    assert.equal(instance.snapshots.size, 0);
    assert.equal(instance.svg, null);
});

test("no sentinel in the SVG, legend, outline or panel state", async () => {
    for (const name of ["rendered/prod", "rendered/staging", "rendered/prod-missing-secret"]) {
        const { instance, url } = await ingest(name);
        const state = (await get(url + "state.json")).body;
        for (const s of SENTINELS) {
            assert.doesNotMatch(instance.svg, s);
            assert.doesNotMatch(state, s);
        }
    }
});

// --- Labels and SVG safety ---------------------------------------------------------

test("long names wrap at separators and are never silently clipped", () => {
    assert.deepEqual(wrapName("checkout"), ["checkout"]);
    assert.deepEqual(wrapName("checkout-payments-gateway-eu-west-1-primary"), ["checkout-payments-gateway-", "eu-west-1-primary"]);
    assert.deepEqual(wrapName("a".repeat(60)), ["a".repeat(28), "a".repeat(28), "aaaa"]);
    const long = wrapName("x".repeat(200));
    assert.equal(long.length, 3);
    assert.ok(long[2].endsWith("…"), "truncation is marked; the full name is in the outline and title");
});

test("SVG safety: allowlist, fragment IDs and finite numbers", () => {
    const ok = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><defs><symbol id="a" viewBox="0 0 1 1"><path d="M0 0"/></symbol></defs><use href="#a" x="0" y="0" width="1" height="1"/></svg>';
    assert.deepEqual(findSvgProblems(ok), []);
    const bad = {
        "duplicate id": ok.replace("<defs>", '<defs><g id="a"></g>'),
        "unresolved reference": ok.replace('href="#a"', 'href="#b"'),
        "non-finite": ok.replace('x="0"', 'x="NaN"'),
        "element <a> not allowed": ok.replace("<defs>", '<a><g></g></a><defs>'),
        "attribute class not allowed on <path>": ok.replace("<path ", '<path class="x" '),
        "attribute style not allowed": ok.replace("<path ", '<path style="fill:red" '),
        "namespace": ok.replace('xmlns="http://www.w3.org/2000/svg"', 'xmlns="http://evil.example/"'),
    };
    for (const [expect, svg] of Object.entries(bad)) {
        const problems = findSvgProblems(svg);
        assert.ok(problems.some((p) => p.includes(expect.split(" ")[0]) || p.includes(expect)), `${expect}: ${JSON.stringify(problems)}`);
    }
});

test("every bundled icon passes the allowlist and records its origin and license", () => {
    const registry = JSON.parse(readFileSync(join(ROOT, ".github/extensions/cloud-architecture-designer/assets/icons/registry.json"), "utf8"));
    const kinds = Object.keys(registry.icons);
    for (const k of ["Ingress", "Service", "Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob", "Pod", "ConfigMap", "Secret", "PersistentVolumeClaim"]) {
        assert.ok(kinds.includes(k), `${k} has an icon`);
    }
    for (const [kind, entry] of Object.entries(registry.icons)) {
        assert.ok(entry.origin && entry.license, kind);
        if (kind !== "generic") assert.match(entry.license, /^Apache-2\.0/);
        const text = readFileSync(join(ROOT, ".github/extensions/cloud-architecture-designer/assets/icons", entry.file), "utf8");
        const inner = /<svg\b[^>]*>([\s\S]*)<\/svg>/.exec(text)[1];
        assert.deepEqual(findSvgProblems(inner, { fragment: true }), [], entry.file);
    }
    assert.ok(existsSync(join(ROOT, ".github/extensions/cloud-architecture-designer/assets/icons/LICENSE-kubernetes-community.txt")));
});
