// The registered actions (submit_manifests, inspect_graph,
// set_view), shared handlers for the panel and the agent, render IDs and
// revisions, stale requests, report files, the panel's POST endpoint,
// instance isolation and cleanup.
// Run with `npm test`. No Copilot host, Helm or network is required.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { request } from "node:http";
import {
    cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createCanvasOptions } from "../.github/extensions/cloud-architecture-designer/lib/canvas.mjs";
import { AGENT_INSTRUCTIONS_PATH } from "../.github/extensions/cloud-architecture-designer/lib/extension-dir.mjs";
import { refreshPrompt } from "../.github/extensions/cloud-architecture-designer/lib/instance.mjs";
import { MAX_SUBMIT_RESPONSE_BYTES, ParseJobs } from "../.github/extensions/cloud-architecture-designer/lib/ingest.mjs";
import { WorkerJobs } from "../.github/extensions/cloud-architecture-designer/lib/worker-jobs.mjs";
import { MAX_DETAIL_RESPONSE_BYTES, PAGE_SIZE } from "../.github/extensions/cloud-architecture-designer/lib/inspect.mjs";
import { edgeId } from "../.github/extensions/cloud-architecture-designer/lib/graph.mjs";
import { compareGraphs } from "../.github/extensions/cloud-architecture-designer/lib/compare.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIX = "test/fixtures";
// The planted secret (raw and base64) and the fixture ConfigMap's data value: neither may ever come out.
const SENTINELS = [/HELM_ARCH_SENTINEL_9f2c41/, /SEVMTV9BUkNIX1NFTlRJTkVMXzlmMmM0MQ/, /Synthetic fixture for the Cloud Architecture Designer canvas/];

const ID = {
    deploy: "k8s/apps/Deployment/namespaced/shop/checkout",
    cm: "k8s/core/ConfigMap/namespaced/shop/fixture-info",
    secret: "k8s/core/Secret/namespaced/shop/checkout",
    svc: "k8s/core/Service/namespaced/shop/checkout",
    ing: "k8s/networking.k8s.io/Ingress/namespaced/shop/checkout",
};
const SELECTS = edgeId(ID.svc, "selects_pods", ID.deploy);
const USES_SECRET = edgeId(ID.deploy, "uses_secret", ID.secret);
const ROUTES = edgeId(ID.ing, "routes_to", ID.svc);

// --- Harness -------------------------------------------------------------------

const canvases = [];
const temps = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    for (const dir of temps) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

let nextId = 1;
/** Opens an instance and returns helpers that go through the registered action handlers, as Copilot does. */
async function open(workspace = ROOT, canvas) {
    const c = canvas ?? createCanvasOptions();
    if (!canvas) canvases.push(c);
    const instanceId = `s3-${nextId++}`;
    const ctx = { sessionId: "test", extensionId: "test", canvasId: "cloud-architecture-designer", instanceId, session: { workingDirectory: workspace } };
    const { url } = await c.options.open(ctx);
    const call = (name, input) => c.options.actions.find((a) => a.name === name).handler({ ...ctx, actionName: name, input });
    return { canvas: c, ctx, url, call, instance: await c.instances.get(instanceId) };
}

const submit = (h, path) => h.call("submit_manifests", { contractPath: path });
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));

function tempWorkspace() {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cloud-arch-s3-")));
    temps.push(dir);
    return dir;
}

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/** Writes manifests.yaml and contract.json (contract last) under <ws>/<dir>. Returns the contract path. */
function writeSubmission(ws, dir, manifest, provenanceOverrides = {}, extraContract = {}) {
    const abs = join(ws, dir);
    mkdirSync(abs, { recursive: true });
    const b = Buffer.from(manifest, "utf8");
    writeFileSync(join(abs, "manifests.yaml"), b);
    writeFileSync(join(abs, "contract.json"), JSON.stringify({
        schemaVersion: 1, manifestPath: "manifests.yaml",
        provenance: {
            producer: "helm", producerVersion: "v4.3.1", chart: "charts/big", release: "big", profile: "test", namespace: "shop",
            values: ["values/a.yaml"], sourceRevision: null, generatedAt: "2026-11-01T12:00:00Z", mode: "client", ...provenanceOverrides,
        },
        ...extraContract,
    }));
    return `${dir}/contract.json`;
}

const SECRET_DOC = "apiVersion: v1\nkind: Secret\nmetadata:\n  name: token\nstringData:\n  apiToken: HELM_ARCH_SENTINEL_9f2c41\n";

/** One Service selecting `count` Deployments on `keys` labels; names padded to `nameLength`. */
function wideManifest({ count = 40, keys = 13, nameLength = 20 } = {}) {
    const labels = Array.from({ length: keys }, (_, i) => `k${i}: v${i}`);
    const docs = [SECRET_DOC, [
        "apiVersion: v1", "kind: Service", "metadata:", "  name: front", "spec:", "  selector:",
        ...labels.map((l) => `    ${l}`), "  ports:", "  - port: 80",
    ].join("\n")];
    for (let i = 0; i < count; i++) {
        const name = `d-${String(i).padStart(2, "0")}-`.padEnd(nameLength, "x");
        docs.push([
            "apiVersion: apps/v1", "kind: Deployment", "metadata:", `  name: ${name}`, "spec:", "  template:", "    metadata:", "      labels:",
            ...labels.map((l) => `        ${l}`), "    spec:", "      containers:", "      - name: app", "        image: example",
            "        env:", "        - name: TOKEN", "          value: HELM_ARCH_SENTINEL_9f2c41",
            "        envFrom:", "        - secretRef:", "            name: token",
        ].join("\n"));
    }
    return docs.join("\n---\n") + "\n";
}

/** `count` Services without selectors: one SELECTORLESS_SERVICE diagnostic each. */
function selectorlessManifest(count) {
    return [SECRET_DOC, ...Array.from({ length: count }, (_, i) =>
        `apiVersion: v1\nkind: Service\nmetadata:\n  name: s-${String(i).padStart(2, "0")}\nspec:\n  ports:\n  - port: 80\n`)].join("---\n");
}

function http(url, { method = "GET", path = "", headers = {}, body } = {}) {
    const u = new URL(path, url);
    return new Promise((resolveReq, reject) => {
        const sent = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== undefined));
        const req = request({ hostname: u.hostname, port: u.port, path: u.pathname, method, headers: sent, agent: false }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => {
                const text = Buffer.concat(chunks).toString("utf8");
                let json = null;
                try { json = JSON.parse(text); } catch { /* not JSON */ }
                resolveReq({ status: res.statusCode, headers: res.headers, text, json });
            });
        });
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

/** A POST as the panel sends it: same origin, JSON body. */
function panelPost(url, name, input, headerOverrides = {}) {
    const origin = new URL(url).origin;
    const body = typeof input === "string" ? input : JSON.stringify(input);
    return http(url, {
        method: "POST", path: `actions/${name}`, body,
        headers: { Origin: origin, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "Content-Length": Buffer.byteLength(body), ...headerOverrides },
    });
}

const state = async (url) => (await http(url, { path: "state.json" })).json;
const assertNoSentinel = (label, text) => {
    for (const s of SENTINELS) assert.doesNotMatch(text, s, `${label} leaked the sentinel`);
};

// --- Action declarations ---------------------------------------------------------------

test("submit_manifests, inspect_graph and set_view are registered with strict schemas", () => {
    const c = createCanvasOptions();
    canvases.push(c);
    const byName = Object.fromEntries(c.options.actions.map((a) => [a.name, a]));
    assert.deepEqual(byName.submit_manifests.inputSchema.required, ["contractPath"]);
    // requestId and role are optional; contractPath alone stays the only required input.
    assert.deepEqual(Object.keys(byName.submit_manifests.inputSchema.properties), ["contractPath", "requestId", "role"]);
    assert.deepEqual(byName.inspect_graph.inputSchema.required, ["renderId"]);
    assert.deepEqual(Object.keys(byName.inspect_graph.inputSchema.properties), ["renderId", "id", "cursor"]);
    assert.deepEqual(byName.set_view.inputSchema.required, ["expectedRevision", "changes"]);
    const changes = byName.set_view.inputSchema.properties.changes;
    assert.equal(changes.additionalProperties, false);
    assert.deepEqual(changes.properties.groupBy.enum, ["namespace", "none"]);
    assert.deepEqual(changes.properties.direction.enum, ["TB", "LR"]);
    for (const a of c.options.actions) {
        assert.equal(a.inputSchema.additionalProperties, false, `${a.name} rejects unexpected properties`);
        for (const key of Object.keys(a.inputSchema.properties)) assert.ok(!/instance/i.test(key), "no caller-supplied instance identity");
    }
});

test("every description stays under the 2000 characters the host accepts, even with a long install path", () => {
    // The descriptions name AGENT-INSTRUCTIONS.md by its full path, which depends on where the extension is
    // installed. A VS Code 1.149 marketplace install on Windows gave a 277-character path, so sizes are checked
    // as if it were 300 characters long.
    const c = createCanvasOptions();
    canvases.push(c);
    const worstCase = (text) => text.split(AGENT_INSTRUCTIONS_PATH).join("x".repeat(300)).length;
    assert.ok(worstCase(c.options.description) < 2000, "canvas description");
    for (const a of c.options.actions) {
        assert.ok(worstCase(a.description) < 2000, `${a.name}: ${worstCase(a.description)} characters`);
        for (const [prop, schema] of Object.entries(a.inputSchema.properties)) {
            if (schema.description) assert.ok(schema.description.length < 500, `${a.name}.${prop}`);
        }
    }
});

test("actions need an open instance; inputs cannot name one", async () => {
    const c = createCanvasOptions();
    canvases.push(c);
    const res = await c.options.actions[0].handler({ instanceId: "never-opened", input: { contractPath: "x" } });
    assert.equal(res.code, "NO_INSTANCE");
    assert.equal(res.ok, false);

    const h = await open();
    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const bad = await h.call("inspect_graph", { renderId: r.renderId, instanceId: "other" });
    assert.equal(bad.code, "INVALID_INPUT");
    assert.match(bad.message, /Unexpected properties: instanceId/);
});

// --- submit_manifests ------------------------------------------------------------------------

test("submit is path-only and returns bounded metadata under 4 KiB", async () => {
    const h = await open();
    const before = await h.call("inspect_graph", { renderId: "r-0000000000000000" });
    assert.equal(before.code, "UNKNOWN_SNAPSHOT");
    assert.equal(before.renderId, null);
    assert.equal(before.revision, 0);
    assert.equal(before.state, "idle");

    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(bytes(r) < MAX_SUBMIT_RESPONSE_BYTES, `${bytes(r)} bytes`);
    assert.match(r.renderId, /^r-[0-9a-f]{16}$/);
    assert.equal(r.revision, 1);
    assert.equal(r.profile, "prod");
    assert.deepEqual({ nodes: r.counts.nodes, edges: r.counts.edges }, { nodes: 5, edges: 3 });
    for (const key of ["svg", "resources", "edges", "provenance"]) assert.ok(!(key in r), `no ${key} in the response`);

    for (const input of [{}, { contractPath: 7 }, { contractPath: "a", extra: 1 }, { contractPath: "C:\\abs\\contract.json" }]) {
        const bad = await h.call("submit_manifests", input);
        assert.equal(bad.code, "INVALID_INPUT", JSON.stringify(input));
    }
    // A rejected submission leaves the active render as it was.
    assert.equal((await state(h.url)).renderId, r.renderId);
});

test("an older overlapping submission is superseded; the newest one is installed", async () => {
    const h = await open();
    const [a, b] = await Promise.all([
        submit(h, `${FIX}/rendered/staging/contract.json`),
        submit(h, `${FIX}/rendered/prod/contract.json`),
    ]);
    assert.equal(a.code, "SUPERSEDED");
    assert.equal(b.ok, true);
    const s = await state(h.url);
    assert.equal(s.renderId, b.renderId);
    assert.equal(s.revision, 1);
    assert.equal(s.snapshot.provenance.profile, "prod");
    // The superseded submission installed no snapshot of its own.
    assert.equal(h.instance.snapshots.size, 1);
});

// --- Worker jobs (W5) --------------------------------------------------------------------------

/** A worker that echoes its payload, spins forever on "spin" and exits on "exit". */
const TEST_WORKER = `import { parentPort } from "node:worker_threads";
parentPort.on("message", ({ id, payload }) => {
    if (payload === "spin") for (;;) {}
    if (payload === "exit") process.exit(1);
    parentPort.postMessage({ id, ok: true, result: payload });
});
`;

/** The real parse worker, except that a manifest containing STALL_THIS_PARSE blocks its thread forever. */
const PARSE_WORKER_HREF = new URL("../.github/extensions/cloud-architecture-designer/lib/parse-worker.mjs", import.meta.url).href;
const STALLING_PARSE_WORKER = `import { parentPort } from "node:worker_threads";
const on = parentPort.on.bind(parentPort);
let real;
parentPort.on = (event, fn) => { if (event === "message") real = fn; else on(event, fn); return parentPort; };
await import(${JSON.stringify(PARSE_WORKER_HREF)});
parentPort.on = on;
on("message", (message) => {
    if (Buffer.from(message.payload.bytes).toString("utf8").includes("STALL_THIS_PARSE")) for (;;) {}
    real(message);
});
`;

function writeWorker(source) {
    const file = join(tempWorkspace(), "worker.mjs");
    writeFileSync(file, source);
    return pathToFileURL(file);
}

test("a stuck or crashed job fails alone; queued jobs run on a fresh worker", async () => {
    const jobs = new WorkerJobs({
        workerUrl: writeWorker(TEST_WORKER), timeoutMs: 1500,
        timeoutCode: "TEST_TIMEOUT", timeoutMessage: (ms) => `over ${ms} ms`, crashCode: "TEST_CRASH", label: "test",
    });
    try {
        // A blocks its worker's thread; B waits in the queue, and its timer has not started.
        const a = jobs.run("spin");
        const b = jobs.run("b");
        assert.equal(jobs.activeJobs, 2);
        await assert.rejects(a, { code: "TEST_TIMEOUT" });
        assert.equal(await b, "b", "the queued job ran on a fresh worker");

        // A retry right after a timeout succeeds.
        assert.equal(await jobs.run("again"), "again");

        // A crash fails only the running job.
        const c = jobs.run("exit");
        const d = jobs.run("d");
        await assert.rejects(c, { code: "TEST_CRASH" });
        assert.equal(await d, "d");

        // Dispose cancels the running job and every queued one.
        const settled = Promise.allSettled([jobs.run("spin"), jobs.run("f")]);
        await jobs.dispose();
        for (const r of await settled) assert.equal(r.reason?.code, "CANCELLED");
        assert.equal(jobs.activeJobs, 0);
        assert.equal(jobs.workerRunning, false);
        await assert.rejects(jobs.run("late"), { code: "CANCELLED" });
    } finally {
        await jobs.dispose();
    }
});

test("a stalled older submission does not fail the newer one", async () => {
    const ws = tempWorkspace();
    const h = await open(ws);
    await h.instance.parseJobs.dispose();
    h.instance.parseJobs = new ParseJobs({ timeoutMs: 1500, workerUrl: writeWorker(STALLING_PARSE_WORKER) });

    const prod = readFileSync(join(ROOT, FIX, "rendered", "prod", "manifests.yaml"), "utf8");
    const stalled = writeSubmission(ws, "stalled", `# STALL_THIS_PARSE\n${prod}`);
    const fresh = writeSubmission(ws, "fresh", prod);
    const [older, newer] = await Promise.all([submit(h, stalled), submit(h, fresh)]);
    assert.equal(older.code, "SUPERSEDED");
    assert.equal(newer.ok, true, `${newer.code}: ${newer.message}`);
    assert.equal(newer.revision, 1);
    assert.equal(newer.counts.nodes, 5);
    assert.equal(h.instance.activeRenderId, newer.renderId);
    assert.equal(h.instance.snapshots.size, 1);
});

// --- inspect_graph -----------------------------------------------------------------------------

test("the outline page lists exactly what the image shows, in display order", async () => {
    const h = await open();
    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const page = await h.call("inspect_graph", { renderId: r.renderId });
    assert.equal(page.ok, true);
    assert.equal(page.revision, 1);
    assert.equal(page.nextCursor, null);
    assert.deepEqual(page.page, { offset: 0, count: 8, total: 8 });
    assert.deepEqual(page.entries.map((e) => e.id), [ID.deploy, USES_SECRET, ID.cm, ID.secret, ID.svc, SELECTS, ID.ing, ROUTES]);
    assert.deepEqual(page.totals, { visible: { nodes: 5, edges: 3 }, hidden: { nodes: 0, edges: 0, byKind: {} } });

    // The same resources as the panel's outline and the SVG.
    const s = await state(h.url);
    const outlineIds = s.diagram.outline.groups.flatMap((g) => [...g.resources, ...g.hooks]).map((x) => x.id);
    assert.deepEqual(page.entries.filter((e) => e.entry === "resource").map((e) => e.id), outlineIds);
    assert.ok(bytes(page) <= MAX_DETAIL_RESPONSE_BYTES);
});

test("exit test: why the Service connects to the Deployment, with the evidence the panel shows", async () => {
    const h = await open();
    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);

    const svc = await h.call("inspect_graph", { renderId: r.renderId, id: ID.svc });
    assert.equal(svc.ok, true);
    assert.equal(svc.selected, ID.svc);
    assert.deepEqual(svc.detail.attributes.selector, { pointer: "/spec/selector", matchLabels: { app: "checkout" } });
    assert.deepEqual(svc.detail.outgoing.map((e) => [e.id, e.resource.id]), [[SELECTS, ID.deploy]]);
    assert.deepEqual(svc.detail.incoming.map((e) => e.id), [ROUTES]);
    assert.equal(svc.detail.sources[0].template, "checkout/templates/service.yaml");

    const edge = await h.call("inspect_graph", { renderId: r.renderId, id: SELECTS });
    assert.equal(edge.detail.type, "selects_pods");
    assert.match(edge.detail.meaning, /not observed traffic/);
    assert.deepEqual(edge.detail.evidence.map((e) => [e.objectId, e.pointer, e.field, e.value]), [
        [ID.deploy, "/spec/template/metadata/labels/app", "pod label app", "checkout"],
        [ID.svc, "/spec/selector/app", "selector app", "checkout"],
    ]);

    // The panel shows the same element and the same evidence (its complete form).
    const s = await state(h.url);
    assert.equal(s.selection.detail.id, SELECTS);
    assert.deepEqual(s.selection.detail.evidence, edge.detail.evidence);

    const deploy = await h.call("inspect_graph", { renderId: r.renderId, id: ID.deploy });
    assert.deepEqual(deploy.detail.attributes.podTemplate.labels, { app: "checkout" });
    assert.equal(deploy.detail.attributes.podTemplate.labelsPointer, "/spec/template/metadata/labels");
    assert.match(deploy.detail.attributes.podTemplate.labelsNote, /selector/);
    assert.deepEqual(deploy.detail.attributes.replicas, { value: 3, pointer: "/spec/replicas" });
});

test("inspect accepts only the active render ID, known IDs and its own cursors", async () => {
    const h = await open();
    const first = await submit(h, `${FIX}/rendered/staging/contract.json`);
    const second = await submit(h, `${FIX}/rendered/prod/contract.json`);

    const stale = await h.call("inspect_graph", { renderId: first.renderId });
    assert.equal(stale.code, "STALE_RENDER");
    assert.ok(stale.hint.includes(second.renderId));
    assert.equal((await h.call("inspect_graph", { renderId: "r-0123456789abcdef" })).code, "UNKNOWN_SNAPSHOT");
    assert.equal((await h.call("inspect_graph", { renderId: "latest" })).code, "INVALID_INPUT");
    assert.equal((await h.call("inspect_graph", { renderId: second.renderId, id: "k8s/core/Service/namespaced/shop/nope" })).code, "UNKNOWN_ID");
    assert.equal((await h.call("inspect_graph", { renderId: second.renderId, id: ID.svc, cursor: "c1.x.y" })).code, "INVALID_INPUT");
    assert.equal((await h.call("inspect_graph", { renderId: second.renderId, cursor: "c1.e30.AAAAAAAAAAAAAAAAAAAAAA" })).code, "INVALID_INPUT");
});

test("outline pages hold 25 entries; cursors are bound to the render ID and revision", async () => {
    const ws = tempWorkspace();
    const h = await open(ws);
    const r = await submit(h, writeSubmission(ws, "sub", wideManifest({ count: 30, keys: 1 })));
    assert.equal(r.ok, true, JSON.stringify(r));

    const seen = [];
    let page = await h.call("inspect_graph", { renderId: r.renderId });
    const firstCursor = page.nextCursor;
    for (;;) {
        assert.equal(page.ok, true, JSON.stringify(page).slice(0, 300));
        assert.ok(page.entries.length <= PAGE_SIZE);
        assert.ok(bytes(page) <= MAX_DETAIL_RESPONSE_BYTES);
        seen.push(...page.entries.map((e) => e.id));
        if (!page.nextCursor) break;
        page = await h.call("inspect_graph", { renderId: r.renderId, cursor: page.nextCursor });
    }
    // 1 Secret + 1 Service + 30 Deployments, 30 selects_pods and 30 uses_secret edges: each entry exactly once.
    assert.equal(seen.length, 92);
    assert.equal(new Set(seen).size, 92);

    // A tampered cursor is rejected; a cursor from an older revision is stale.
    const tampered = firstCursor.slice(0, -2) + (firstCursor.endsWith("AA") ? "BB" : "AA");
    assert.equal((await h.call("inspect_graph", { renderId: r.renderId, cursor: tampered })).code, "INVALID_INPUT");
    await h.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    const old = await h.call("inspect_graph", { renderId: r.renderId, cursor: firstCursor });
    assert.equal(old.code, "STALE_CURSOR");
    assert.match(old.hint, /without a cursor/);
});

// --- set_view -----------------------------------------------------------------------------

test("set_view: hiding Secrets keeps the render ID, takes the next revision and is reported in totals", async () => {
    const h = await open();
    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const svgBefore = (await http(h.url, { path: "diagram.svg" })).text;

    const v = await h.call("set_view", { expectedRevision: 1, changes: { hiddenKinds: ["Secret"] } });
    assert.equal(v.ok, true, JSON.stringify(v));
    assert.equal(v.changed, true);
    assert.equal(v.renderId, r.renderId);
    assert.equal(v.revision, 2);
    assert.deepEqual(v.view, { groupBy: "namespace", direction: "TB", hiddenKinds: ["Secret"] });
    assert.deepEqual(v.visible, { nodes: 4, edges: 2 });
    assert.deepEqual(v.hidden, { nodes: 1, edges: 1, byKind: { Secret: 1 } });
    const svgAfter = (await http(h.url, { path: "diagram.svg" })).text;
    assert.notEqual(svgAfter, svgBefore);
    assert.equal(sha256(svgAfter), v.svgSha256);

    // The outline drops the Secret and its edge; explicit inspection still works and says it is hidden.
    const page = await h.call("inspect_graph", { renderId: r.renderId });
    assert.ok(!page.entries.some((e) => e.id === ID.secret || e.id === USES_SECRET));
    assert.deepEqual(page.totals.hidden, { nodes: 1, edges: 1, byKind: { Secret: 1 } });
    const secret = await h.call("inspect_graph", { renderId: r.renderId, id: ID.secret });
    assert.equal(secret.detail.visible, false);
    assert.deepEqual(secret.detail.attributes, {}, "metadata only: Secret contents never enter the graph");
    assert.equal(secret.detail.incoming[0].visible, false);

    // An identical view is a no-op; omitted fields keep their values.
    const same = await h.call("set_view", { expectedRevision: 2, changes: { hiddenKinds: ["Secret"], groupBy: "namespace" } });
    assert.equal(same.changed, false);
    assert.equal(same.revision, 2);
    const lr = await h.call("set_view", { expectedRevision: 2, changes: { direction: "LR" } });
    assert.deepEqual(lr.view, { groupBy: "namespace", direction: "LR", hiddenKinds: ["Secret"] });
    assert.equal(lr.revision, 3);

    // A new submission keeps the view and gets a new render ID and the next revision.
    const again = await submit(h, `${FIX}/rendered/prod/contract.json`);
    assert.notEqual(again.renderId, r.renderId);
    assert.equal(again.revision, 4);
    assert.deepEqual(again.hidden, { nodes: 1, edges: 1 });
    assert.deepEqual((await state(h.url)).view, lr.view);
});

test("set_view rejects stale revisions, invalid changes and non-ready states", async () => {
    const h = await open();
    assert.equal((await h.call("set_view", { expectedRevision: 0, changes: { direction: "LR" } })).code, "NOT_READY");
    await submit(h, `${FIX}/rendered/prod/contract.json`);

    const stale = await h.call("set_view", { expectedRevision: 0, changes: { direction: "LR" } });
    assert.equal(stale.code, "STALE_REVISION");
    assert.equal(stale.revision, 1);
    for (const input of [
        { expectedRevision: 1 },
        { expectedRevision: "1", changes: {} },
        { expectedRevision: 1, changes: { direction: "RL" } },
        { expectedRevision: 1, changes: { groupBy: "kind" } },
        { expectedRevision: 1, changes: { hiddenKinds: "Secret" } },
        { expectedRevision: 1, changes: { hiddenKinds: ["not a kind"] } },
        { expectedRevision: 1, changes: { zoom: 2 } },
        { expectedRevision: 1, changes: {}, extra: true },
    ]) {
        assert.equal((await h.call("set_view", input)).code, "INVALID_INPUT", JSON.stringify(input));
    }
    assert.equal((await state(h.url)).revision, 1, "rejected changes do not move the revision");

    // Two changes against the same revision: one wins, the other is stale.
    const [a, b] = await Promise.all([
        h.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } }),
        h.call("set_view", { expectedRevision: 1, changes: { groupBy: "none" } }),
    ]);
    assert.deepEqual([a.ok, b.code], [true, "STALE_REVISION"]);

    // After a failed submission the view cannot change until a good one arrives.
    await submit(h, `${FIX}/variants/malformed/contract.json`);
    const blocked = await h.call("set_view", { expectedRevision: 2, changes: { groupBy: "none" } });
    assert.equal(blocked.code, "NOT_READY");
    assert.equal(blocked.state, "failed");
});

test("a submission that starts during a view change wins; image and view stay consistent", async () => {
    const h = await open();
    await submit(h, `${FIX}/rendered/staging/contract.json`);
    const [view, sub] = await Promise.all([
        h.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } }),
        submit(h, `${FIX}/rendered/prod/contract.json`),
    ]);
    assert.equal(sub.ok, true);
    assert.ok(view.ok === false && ["STALE_REVISION", "NOT_READY"].includes(view.code), JSON.stringify(view));
    const s = await state(h.url);
    assert.deepEqual(s.diagram.view, s.view, "the image was drawn with the view the instance reports");
    assert.equal(s.revision, 2);
});

test("after a failure the last good image keeps its revision and stays inspectable", async () => {
    const h = await open();
    const good = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const bad = await submit(h, `${FIX}/variants/malformed/contract.json`);
    assert.equal(bad.code, "YAML_PARSE_FAILED");
    assert.equal(bad.renderId, good.renderId);
    assert.equal(bad.revision, 1);

    const s = await state(h.url);
    assert.equal(s.status, "failed");
    assert.deepEqual(s.lastGood, { revision: 1, renderId: good.renderId, kind: "diagram" });
    assert.equal((await http(h.url, { path: "diagram.svg" })).status, 200);
    const read = await h.call("inspect_graph", { renderId: good.renderId, id: ID.svc });
    assert.equal(read.ok, true);
    assert.equal(read.state, "failed");

    const fixed = await submit(h, `${FIX}/rendered/prod/contract.json`);
    assert.equal(fixed.revision, 2);
    assert.equal((await state(h.url)).status, "ready");
});

// --- Selection ---------------------------------------------------------------------------------

test("the selection is shared by the panel and the agent and cleared when the view hides it", async () => {
    const h = await open();
    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);
    await h.call("inspect_graph", { renderId: r.renderId, id: ID.secret });
    let s = await state(h.url);
    assert.equal(s.selection.detail.id, ID.secret);

    await h.call("set_view", { expectedRevision: 1, changes: { hiddenKinds: ["Secret"] } });
    s = await state(h.url);
    assert.equal(s.selection, null, "hiding the selected kind clears the selection");

    // The panel selects through the same handler.
    const res = await panelPost(h.url, "inspect_graph", { renderId: r.renderId, id: ID.svc });
    assert.equal(res.status, 200);
    assert.equal(res.json.selected, ID.svc);
    assert.equal((await state(h.url)).selection.detail.id, ID.svc);
    const cleared = await panelPost(h.url, "clear_selection", {});
    assert.equal(cleared.json.ok, true);
    assert.equal((await state(h.url)).selection, null);

    // A refresh keeps a selection whose element still exists.
    await h.call("inspect_graph", { renderId: r.renderId, id: ID.deploy });
    await submit(h, `${FIX}/rendered/prod/contract.json`);
    assert.equal((await state(h.url)).selection.detail.id, ID.deploy);
    // ... and drops it when the element is gone.
    const r3 = await submit(h, `${FIX}/rendered/staging/contract.json`);
    await h.call("inspect_graph", { renderId: r3.renderId, id: ID.secret });
    await submit(h, `${FIX}/rendered/prod-missing-secret/contract.json`);
    assert.equal((await state(h.url)).selection, null);
});

// --- Panel requests over the loopback server ------------------------------------------------------

test("panel POSTs reach the same handlers; other origins, types and actions are refused", async () => {
    const h = await open();
    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);
    assert.equal(new URL(h.url).hostname, "127.0.0.1", "the server listens on loopback only");

    const viaPanel = await panelPost(h.url, "inspect_graph", { renderId: r.renderId });
    const viaAgent = await h.call("inspect_graph", { renderId: r.renderId });
    assert.equal(viaPanel.status, 200);
    assert.equal(viaPanel.headers["content-type"], "application/json");
    const strip = ({ nextCursor, ...rest }) => rest;
    assert.deepEqual(strip(viaPanel.json), strip(viaAgent));

    const view = await panelPost(h.url, "set_view", { expectedRevision: 1, changes: { groupBy: "none" } });
    assert.equal(view.json.revision, 2);
    assert.equal((await panelPost(h.url, "set_view", { expectedRevision: 1, changes: { groupBy: "namespace" } })).json.code, "STALE_REVISION");

    const origin = new URL(h.url).origin;
    const cases = [
        ["no Origin", panelPost(h.url, "inspect_graph", { renderId: r.renderId }, { Origin: undefined }), 403],
        ["foreign Origin", panelPost(h.url, "inspect_graph", { renderId: r.renderId }, { Origin: "http://evil.example" }), 403],
        ["localhost alias", panelPost(h.url, "inspect_graph", { renderId: r.renderId }, { Origin: origin.replace("127.0.0.1", "localhost") }), 403],
        ["cross-site fetch", panelPost(h.url, "inspect_graph", { renderId: r.renderId }, { "Sec-Fetch-Site": "cross-site" }), 403],
        ["form content type", panelPost(h.url, "inspect_graph", { renderId: r.renderId }, { "Content-Type": "text/plain" }), 415],
        ["submit from the panel", panelPost(h.url, "submit_manifests", { contractPath: `${FIX}/rendered/prod/contract.json` }), 404],
        ["proof from the panel", panelPost(h.url, "proof_render", {}), 404],
        ["unknown action", panelPost(h.url, "delete_everything", {}), 404],
        ["oversized body", panelPost(h.url, "inspect_graph", JSON.stringify({ renderId: r.renderId, id: "x".repeat(20_000) })), 413],
        ["duplicate keys", panelPost(h.url, "inspect_graph", `{"renderId":"${r.renderId}","renderId":"${r.renderId}"}`), 400],
        ["not JSON", panelPost(h.url, "inspect_graph", "renderId=1"), 400],
        ["wrong Host", http(h.url, { method: "POST", path: "actions/inspect_graph", headers: { Host: "attacker.example", Origin: origin, "Content-Type": "application/json" }, body: "{}" }), 403],
        ["preflight", http(h.url, { method: "OPTIONS", path: "actions/inspect_graph", headers: { Origin: "http://evil.example" } }), 405],
        ["POST to state.json", http(h.url, { method: "POST", path: "state.json", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}" }), 405],
        ["GET an action", http(h.url, { path: "actions/inspect_graph" }), 405], // actions take POST only
    ];
    for (const [label, pending, status] of cases) {
        const res = await pending;
        assert.equal(res.status, status, label);
        assert.ok(!res.headers["access-control-allow-origin"], `${label}: no CORS grant`);
    }
    const wrongToken = await panelPost(h.url.replace(/\/s\/[^/]+\//, "/s/AAAAAAAA/"), "inspect_graph", { renderId: r.renderId });
    assert.equal(wrongToken.status, 404);
    assert.equal((await state(h.url)).revision, 2, "refused requests changed nothing");
});

test("every panel response carries the strict Content-Security-Policy; the page has no inline script or style", async () => {
    const h = await open();
    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const responses = {
        "index.html": await http(h.url, { path: "index.html" }),
        "panel.js": await http(h.url, { path: "panel.js" }),
        "state.json": await http(h.url, { path: "state.json" }),
        "diagram.svg": await http(h.url, { path: "diagram.svg" }),
        "an action": await panelPost(h.url, "inspect_graph", { renderId: r.renderId }),
        "a refused action": await panelPost(h.url, "inspect_graph", {}, { Origin: "http://evil.example" }),
    };
    for (const [label, res] of Object.entries(responses)) {
        const csp = res.headers["content-security-policy"] ?? "";
        assert.match(csp, /default-src 'none'/, label);
        assert.match(csp, /script-src 'self'(;|$)/, label);
        assert.match(csp, /style-src 'self'(;|$)/, label);
        assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*/, label);
        assert.equal(res.headers["x-content-type-options"], "nosniff", label);
        assert.ok(!res.headers["access-control-allow-origin"], `${label}: no CORS grant`);
    }
    // The policy would block inline code, so the page must not depend on any.
    const html = responses["index.html"].text;
    assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=/i);
    for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        assert.match(attrs, /\ssrc=/, "every script is loaded from a file");
        assert.equal(body.trim(), "");
    }
});

// --- compare_snapshots ----------------------------------------------------------------------------

test("compare_snapshots reports an added relationship with its type and endpoint IDs", async () => {
    const h = await open();
    const base = await submit(h, `${FIX}/rendered/prod-broken-selector/contract.json`);
    const target = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const r = await h.call("compare_snapshots", { baseRenderId: base.renderId, targetRenderId: target.renderId });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.identical, false);
    assert.deepEqual(r.totals, {
        resources: { added: 0, removed: 0, changed: 0 },
        relationships: { added: 1, removed: 0, changed: 0 },
        changes: 1,
    });
    assert.equal(r.changeCount, 1);
    assert.equal(r.changesTruncated, false);
    assert.equal(r.changes.length, 1);
    const [c] = r.changes;
    assert.equal(c.entry, "relationship");
    assert.equal(c.change, "added");
    assert.equal(c.id, SELECTS);
    assert.equal(c.type, "selects_pods");
    assert.equal(c.from, ID.svc);
    assert.equal(c.to, ID.deploy);
});

test("a large comparison stays under 16 KiB and names a report file", async () => {
    const h = await open();
    const prod = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const harbor = await submit(h, `${FIX}/harbor/prod/contract.json`);
    assert.equal(harbor.ok, true, JSON.stringify(harbor));
    const r = await h.call("compare_snapshots", { baseRenderId: prod.renderId, targetRenderId: harbor.renderId });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(r.changeCount > 25, `more than 25 changes (${r.changeCount})`);
    assert.equal(r.changeCount, r.totals.changes, "changeCount is the full total");
    assert.equal(r.changesTruncated, true);
    assert.ok(r.changes.length < r.changeCount);
    assert.ok(bytes(r) <= MAX_DETAIL_RESPONSE_BYTES, `${bytes(r)} bytes`);
    assert.match(r.detailsPath, /^\.cache\/cloud-architecture-designer\/reports\/[0-9a-f]{12}\/compare-r-[0-9a-f]{16}-r-[0-9a-f]{16}\.json$/);
    const report = JSON.parse(readFileSync(join(ROOT, r.detailsPath), "utf8"));
    assert.equal(report.changes.length, r.changeCount, "the report file has every change");
});

test("a removed relationship names its endpoints from the base snapshot", async () => {
    const h = await open();
    const prod = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const missing = await submit(h, `${FIX}/rendered/prod-missing-secret/contract.json`);
    const r = await h.call("compare_snapshots", { baseRenderId: prod.renderId, targetRenderId: missing.renderId });
    assert.equal(r.ok, true, JSON.stringify(r));
    const removed = r.changes.find((c) => c.entry === "relationship" && c.change === "removed");
    assert.ok(removed, JSON.stringify(r.changes));
    // The Secret is not in the target: its name can only come from the base snapshot.
    assert.equal(removed.id, USES_SECRET);
    assert.equal(removed.label, "uses Secret");
    assert.equal(removed.fromLabel, "Deployment checkout");
    assert.equal(removed.toLabel, "Secret checkout");

    // An added relationship is named from the target snapshot.
    const broken = await submit(h, `${FIX}/rendered/prod-broken-selector/contract.json`);
    const again = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const added = (await h.call("compare_snapshots", { baseRenderId: broken.renderId, targetRenderId: again.renderId })).changes[0];
    assert.deepEqual([added.fromLabel, added.label, added.toLabel], ["Service checkout", "selects Pods", "Deployment checkout"]);

    // An endpoint missing from its snapshot is labeled with its ID; the comparison does not fail.
    const edge = { id: "e1", type: "routes_to", from: ID.ing, to: ID.svc, evidence: [] };
    const { changes } = compareGraphs({ resources: [], edges: [edge] }, { resources: [], edges: [] });
    assert.deepEqual([changes[0].fromLabel, changes[0].label, changes[0].toLabel], [ID.ing, "routes to", ID.svc]);

    // The same Service ports in another order are no change.
    const http = { name: "http", protocol: "TCP", port: 80, targetPort: 8080 };
    const https = { name: "https", protocol: "TCP", port: 443, targetPort: 8443 };
    const svc = (ports) => ({ resources: [{ id: ID.svc, kind: "Service", name: "checkout", attributes: { ports } }], edges: [] });
    assert.deepEqual(compareGraphs(svc([http, https]), svc([https, http])).changes, []);
});

// --- Report files ---------------------------------------------------------------------------------

test("more than 10 diagnostics: the response stays small and detailsPath has the complete list", async () => {
    const ws = tempWorkspace();
    const h = await open(ws);
    const r = await submit(h, writeSubmission(ws, "sub", selectorlessManifest(15)));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.diagnostics.length, 10);
    assert.equal(r.diagnosticCount, 15);
    assert.equal(r.diagnosticsTruncated, true);
    assert.match(r.detailsPath, /^\.cache\/cloud-architecture-designer\/reports\/[0-9a-f]{12}\/diagnostics-r-[0-9a-f]{16}\.json$/);
    assert.ok(bytes(r) < MAX_SUBMIT_RESPONSE_BYTES);

    const report = JSON.parse(readFileSync(join(ws, r.detailsPath), "utf8"));
    assert.equal(report.renderId, r.renderId);
    assert.equal(report.diagnostics.length, 15);
    assert.ok(report.diagnostics.every((d) => d.code === "SELECTORLESS_SERVICE"));
    assertNoSentinel("diagnostics report", readFileSync(join(ws, r.detailsPath), "utf8"));

    // The outline page points at the same report.
    const page = await h.call("inspect_graph", { renderId: r.renderId });
    assert.equal(page.detailsPath, r.detailsPath);

    // Closing the instance deletes its report directory.
    const dir = join(ws, dirname(r.detailsPath));
    assert.ok(existsSync(dir));
    await h.canvas.options.onClose(h.ctx);
    assert.ok(!existsSync(dir), "report directory removed on close");
});

test("a UTF-16 manifest (Windows PowerShell redirect) is rejected with the fix in the message", async () => {
    const ws = tempWorkspace();
    const h = await open(ws);
    const text = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\n";
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
    mkdirSync(join(ws, "sub"));
    writeFileSync(join(ws, "sub", "manifests.yaml"), utf16);
    writeFileSync(join(ws, "sub", "contract.json"), JSON.stringify({
        schemaVersion: 1, manifestPath: "manifests.yaml",
        provenance: { producer: "helm", release: "a", profile: "b", namespace: "shop", generatedAt: "2026-11-01T12:00:00Z", mode: "client" },
    }));
    const r = await submit(h, "sub/contract.json");
    assert.equal(r.code, "YAML_PARSE_FAILED");
    assert.match(r.message, /UTF-16.*cmd \/c/);
    assert.equal(r.diagnostics[0].code, "MANIFEST_ENCODING");

    // A UTF-8 byte-order mark is accepted.
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]);
    mkdirSync(join(ws, "bom"));
    writeFileSync(join(ws, "bom", "manifests.yaml"), bom);
    writeFileSync(join(ws, "bom", "contract.json"), JSON.stringify({
        schemaVersion: 1, manifestPath: "manifests.yaml",
        provenance: { producer: "helm", release: "a", profile: "b", namespace: "shop", generatedAt: "2026-11-01T12:00:00Z", mode: "client" },
    }));
    assert.equal((await submit(h, "bom/contract.json")).ok, true);
});

test("a failed submission with many diagnostics writes a failure report", async () => {
    const ws = tempWorkspace();
    const h = await open(ws);
    const extra = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`unknown${i}`, i]));
    const r = await submit(h, writeSubmission(ws, "sub", "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\n", extra));
    assert.equal(r.code, "CONTRACT_INVALID");
    assert.equal(r.diagnosticCount, 12);
    assert.match(r.detailsPath, /failure-1\.json$/);
    const report = JSON.parse(readFileSync(join(ws, r.detailsPath), "utf8"));
    assert.equal(report.diagnostics.length, 12);
    assert.equal((await state(h.url)).errorDetailsPath, r.detailsPath);
});

test("oversized details are bounded at 25 entries and 16 KiB, with the complete detail in a report", async () => {
    const ws = tempWorkspace();
    const h = await open(ws);
    const r = await submit(h, writeSubmission(ws, "sub", wideManifest({ count: 40, keys: 13, nameLength: 200 })));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.counts.edges, 80);
    const svcId = "k8s/core/Service/namespaced/shop/front";

    const svc = await h.call("inspect_graph", { renderId: r.renderId, id: svcId });
    assert.equal(svc.ok, true, JSON.stringify(svc).slice(0, 400));
    assert.ok(bytes(svc) <= MAX_DETAIL_RESPONSE_BYTES, `${bytes(svc)} bytes`);
    assert.equal(svc.detail.outgoingCount, 40);
    assert.ok(svc.detail.outgoing.length <= 25);
    assert.equal(svc.detail.relationshipsTruncated, true);
    const full = JSON.parse(readFileSync(join(ws, svc.detailsPath), "utf8"));
    assert.equal(full.detail.outgoing.length, 40);
    assert.equal(Object.keys(full.detail.attributes.selector.matchLabels).length, 13);

    // 13 selector keys: 26 evidence entries on each selects_pods edge.
    const edge = await h.call("inspect_graph", { renderId: r.renderId, id: svc.detail.outgoing[0].id });
    assert.ok(bytes(edge) <= MAX_DETAIL_RESPONSE_BYTES);
    assert.equal(edge.detail.evidence.length, 25);
    assert.equal(edge.detail.evidenceCount, 26);
    assert.equal(edge.detail.evidenceTruncated, true);
    assert.equal(JSON.parse(readFileSync(join(ws, edge.detailsPath), "utf8")).detail.evidence.length, 26);

    // Long names shrink pages instead of overflowing; every element answers under 16 KiB.
    let page = await h.call("inspect_graph", { renderId: r.renderId });
    let total = 0;
    for (;;) {
        assert.ok(bytes(page) <= MAX_DETAIL_RESPONSE_BYTES, `page at ${page.page.offset}: ${bytes(page)} bytes`);
        total += page.entries.length;
        if (!page.nextCursor) break;
        page = await h.call("inspect_graph", { renderId: r.renderId, cursor: page.nextCursor });
    }
    assert.equal(total, page.page.total);
    for (const res of h.instance.activeSnapshot.resources) {
        const d = await h.call("inspect_graph", { renderId: r.renderId, id: res.id });
        assert.ok(d.ok && bytes(d) <= MAX_DETAIL_RESPONSE_BYTES, res.id);
        assertNoSentinel(res.id, JSON.stringify(d));
    }
    for (const file of readdirSync(join(ws, dirname(svc.detailsPath)))) {
        assertNoSentinel(file, readFileSync(join(ws, dirname(svc.detailsPath), file), "utf8"));
    }
});

test("report files are not written through a link that leaves the workspace", async (t) => {
    const ws = tempWorkspace();
    const outside = tempWorkspace();
    try {
        symlinkSync(outside, join(ws, ".cache"), process.platform === "win32" ? "junction" : "dir");
    } catch (err) {
        t.skip(`cannot create links here: ${err.code}`);
        return;
    }
    mkdirSync(join(ws, "sub"));
    const h = await open(ws);
    const r = await submit(h, writeSubmission(ws, "sub", selectorlessManifest(12)));
    assert.equal(r.ok, true);
    assert.equal(r.detailsPath, undefined);
    assert.equal(r.detailsError, "WRITE_FAILED");
    // Folders are created one level at a time, so not even cloud-architecture-designer/ appears outside.
    assert.deepEqual(readdirSync(outside), []);
});

// --- Isolation, cleanup and hygiene ---------------------------------------------------------------

/** A temporary workspace with the rendered fixtures under r/<case>/. */
function fixtureWorkspace() {
    const ws = tempWorkspace();
    cpSync(join(ROOT, FIX, "rendered"), join(ws, "r"), { recursive: true });
    return ws;
}

test("the extension writes nothing to stdout, which belongs to the SDK's JSON-RPC connection", () => {
    // Run in a child process, so that the test runner's own output cannot mix in: its stdout must stay empty.
    const ws = fixtureWorkspace();
    const canvasHref = new URL("../.github/extensions/cloud-architecture-designer/lib/canvas.mjs", import.meta.url).href;
    const script = `
import { createCanvasOptions } from ${JSON.stringify(canvasHref)};
const fail = (what, r) => { process.stderr.write(what + ": " + JSON.stringify(r) + "\\n"); process.exit(1); };
const c = createCanvasOptions();
const ctx = { instanceId: "stdout-check", session: { workingDirectory: process.env.CLOUD_ARCH_TEST_WS } };
await c.options.open(ctx);
const call = async (name, input) => {
    const r = await c.options.actions.find((a) => a.name === name).handler({ ...ctx, input });
    if (!r.ok) fail(name, r);
    return r;
};
const a = await call("submit_manifests", { contractPath: "r/staging/contract.json" });
const b = await call("submit_manifests", { contractPath: "r/prod/contract.json" });
await call("inspect_graph", { renderId: b.renderId });
const v = await call("set_view", { expectedRevision: b.revision, changes: { direction: "LR" } });
await call("compare_snapshots", { baseRenderId: a.renderId, targetRenderId: b.renderId });
await call("save_view", { expectedRevision: v.revision });
await call("publish_diagram", { expectedRevision: v.revision });
await c.options.onClose(ctx);
await c.closeAll();
process.stderr.write("all six actions ran\\n");
`;
    // A script file, not -e: workers inherit the parent's execArgv, and an inherited -e would break them.
    const file = join(tempWorkspace(), "stdout-check.mjs");
    writeFileSync(file, script);
    const r = spawnSync(process.execPath, [file], {
        env: { ...process.env, CLOUD_ARCH_TEST_WS: ws }, encoding: "utf8", timeout: 60_000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /all six actions ran/);
    assert.equal(r.stdout, "", "nothing was written to stdout");
});

test("two instances are isolated; closing one leaves the other running", async () => {
    const c = createCanvasOptions();
    canvases.push(c);
    const a = await open(ROOT, c);
    const b = await open(ROOT, c);
    const ra = await submit(a, `${FIX}/rendered/prod/contract.json`);
    const rb = await submit(b, `${FIX}/rendered/staging/contract.json`);
    await a.call("set_view", { expectedRevision: 1, changes: { hiddenKinds: ["Secret"] } });
    await a.call("inspect_graph", { renderId: ra.renderId, id: ID.svc });

    const sb = await state(b.url);
    assert.deepEqual(sb.view.hiddenKinds, []);
    assert.equal(sb.revision, 1);
    assert.equal(sb.selection, null);
    assert.equal((await b.call("inspect_graph", { renderId: ra.renderId })).code, "UNKNOWN_SNAPSHOT", "render IDs are per instance");

    await c.options.onClose(a.ctx);
    assert.equal(a.instance.server.listening, false);
    assert.equal(a.instance.jobs.workerRunning, false);
    assert.equal((await a.call("inspect_graph", { renderId: ra.renderId })).code, "NO_INSTANCE");
    assert.equal((await b.call("inspect_graph", { renderId: rb.renderId })).ok, true);
    assert.equal((await http(b.url, { path: "state.json" })).status, 200);
});

test("the refresh prompt names only the render; Copilot reads its inputs from inspect_graph", async () => {
    const h = await open();
    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);
    const s = await state(h.url);
    assert.equal(s.refreshPrompt, refreshPrompt(r.renderId));
    assert.ok(s.refreshPrompt.includes(r.renderId));
    for (const path of ["charts/checkout", "values/common.yaml", "values/prod.yaml"]) {
        assert.ok(!s.refreshPrompt.includes(path), `no repository path in the prompt: ${path}`);
    }
    const outline = await h.call("inspect_graph", { renderId: r.renderId });
    assert.equal(outline.provenance.chart, "charts/checkout");
    assert.deepEqual(outline.provenance.values, ["values/common.yaml", "values/prod.yaml"]);
    assert.equal("stage" in s, false, "releases are identified by version, not a development stage");
});

test("the sentinel never reaches action responses, panel state or report files", async () => {
    const h = await open();
    const outputs = [];
    const r = await submit(h, `${FIX}/rendered/prod/contract.json`);
    outputs.push(r, await h.call("inspect_graph", { renderId: r.renderId }));
    for (const id of [...Object.values(ID), SELECTS, USES_SECRET, ROUTES]) outputs.push(await h.call("inspect_graph", { renderId: r.renderId, id }));
    outputs.push(await h.call("set_view", { expectedRevision: 1, changes: { groupBy: "none" } }));
    outputs.push(await submit(h, `${FIX}/variants/malformed/contract.json`));
    for (const o of outputs) assertNoSentinel("response", JSON.stringify(o));
    assertNoSentinel("state.json", (await http(h.url, { path: "state.json" })).text);
    assertNoSentinel("diagram.svg", (await http(h.url, { path: "diagram.svg" })).text);
});
