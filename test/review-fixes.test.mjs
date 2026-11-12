// Regression tests for the findings in issues.md (reviews of 2026-11-06 and 2026-11-07).
// Each test names the finding it covers and follows its "Regression check".

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { monitorEventLoopDelay } from "node:perf_hooks";
import vm from "node:vm";

import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";
import { parseManifest } from "../.github/extensions/helm-architecture/lib/manifests.mjs";
import { buildEdges } from "../.github/extensions/helm-architecture/lib/graph.mjs";
import { CodedError, WorkerJobs } from "../.github/extensions/helm-architecture/lib/worker-jobs.mjs";
import { markers, withPathLock, writeAtomic } from "../.github/extensions/helm-architecture/lib/publish.mjs";
import { projectView } from "../.github/extensions/helm-architecture/lib/view.mjs";
import { isInside, resolveRelative } from "../.github/extensions/helm-architecture/lib/paths.mjs";
import { loadPanelAssets, panelAssetProvider } from "../.github/extensions/helm-architecture/lib/panel-assets.mjs";
import { startInstanceServer } from "../.github/extensions/helm-architecture/lib/server.mjs";
import * as inspect from "../.github/extensions/helm-architecture/lib/inspect.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, ".github", "extensions", "helm-architecture");

const canvases = [];
const temps = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = "helm-arch-fix-") {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
    temps.push(dir);
    return dir;
}

let nextId = 1;
async function open(workspace, canvas = createCanvasOptions()) {
    canvases.push(canvas);
    const instanceId = `fix-${nextId++}`;
    const ctx = { sessionId: "test", extensionId: "test", canvasId: "helm-architecture", instanceId, session: { workingDirectory: workspace } };
    const { url } = await canvas.options.open(ctx);
    const call = (name, input) => canvas.options.actions.find((a) => a.name === name).handler({ ...ctx, actionName: name, input });
    return { canvas, ctx, url, call, instance: await canvas.instances.get(instanceId) };
}


/** Writes manifests.yaml and contract.json (contract last) under <ws>/<dir>. Returns the contract path. */
function writeSubmission(ws, dir, manifest) {
    const abs = join(ws, ...dir.split("/"));
    mkdirSync(abs, { recursive: true });
    const b = Buffer.from(manifest, "utf8");
    writeFileSync(join(abs, "manifests.yaml"), b);
    writeFileSync(join(abs, "contract.json"), JSON.stringify({
        schemaVersion: 1, manifestPath: "manifests.yaml",
        provenance: {
            producer: "helm", producerVersion: "v4.3.1", chart: "charts/fix", release: "fix", profile: "test", namespace: "shop",
            values: [], sourceRevision: null, generatedAt: "2026-11-01T12:00:00Z", mode: "client",
        },
    }));
    return `${dir}/contract.json`;
}

const service = (name, selector) => ({ apiVersion: "v1", kind: "Service", metadata: { name }, spec: { selector, ports: [{ port: 80 }] } });
const pod = (name, labels) => ({ apiVersion: "v1", kind: "Pod", metadata: { name, labels }, spec: { containers: [{ name: "app", image: "x" }] } });
const manifest = (...objects) => objects.map((o) => JSON.stringify(o)).join("\n---\n") + "\n";
const keyed = (n, value = () => "match") => Object.fromEntries(Array.from({ length: n }, (_, i) => [`key${i}`, value(i)]));
const reversed = (obj) => Object.fromEntries(Object.entries(obj).reverse());

function graphOf(text, limits) {
    const parsed = parseManifest(Buffer.from(text), { defaultNamespace: "shop" });
    const graph = buildEdges({ renderId: "r-0000000000000000", provenance: { chart: null }, resources: parsed.resources }, limits);
    return { parsed, graph, diagnostics: [...parsed.diagnostics, ...(graph.diagnostics ?? [])] };
}

// --- P1-01 ---------------------------------------------------------------------------

test("P1-01: a selector cut at the entry limit infers no Pods, whatever the property order", () => {
    const selector = keyed(1001);
    const labels = keyed(1001, (i) => (i === 1000 ? "different" : "match"));
    for (const [label, s, p] of [
        ["as written", selector, labels],
        ["Service reversed", reversed(selector), labels],
        ["Pod reversed", selector, reversed(labels)],
        ["both reversed", reversed(selector), reversed(labels)],
    ]) {
        const { parsed, graph, diagnostics } = graphOf(manifest(service("wide", s), pod("p", p)));
        assert.equal(graph.edges.filter((e) => e.type === "selects_pods").length, 0, `${label}: no invented edge`);
        const svc = parsed.resources.find((r) => r.kind === "Service");
        assert.equal(svc.attributes.selector.incomplete, true, label);
        assert.ok(diagnostics.some((d) => d.code === "LIST_TRUNCATED" && d.pointer === "/spec/selector"), `${label}: the cut is reported`);
        assert.ok(diagnostics.some((d) => d.code === "SELECTOR_INCOMPLETE" && d.objectId === svc.id), `${label}: no inference is explained`);
    }
});

test("P1-01: a selector with an ignored entry infers no Pods", () => {
    const { graph, diagnostics } = graphOf(manifest(service("s", { app: "a", tier: { nested: true } }), pod("p", { app: "a" })));
    assert.equal(graph.edges.length, 0);
    assert.ok(diagnostics.some((d) => d.code === "INVALID_FIELD" && d.pointer === "/spec/selector/tier"));
    assert.ok(diagnostics.some((d) => d.code === "SELECTOR_INCOMPLETE"));
});

test("P1-01: unrelated Pod labels cannot push a selected key past the entry limit", () => {
    // 1200 unrelated labels inserted before the three the Service selects.
    const labels = { ...Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`noise${i}`, "x"])), app: "a", tier: "web", zone: "z" };
    const { graph, diagnostics } = graphOf(manifest(service("s", { zone: "z", app: "a", tier: "web" }), pod("p", labels)));
    assert.equal(graph.edges.filter((e) => e.type === "selects_pods").length, 1);
    assert.ok(!diagnostics.some((d) => d.code === "LIST_TRUNCATED"), "only selector keys are read from the Pod");
});

test("P1-01: a selector of exactly the entry limit still matches", () => {
    const { graph } = graphOf(manifest(service("s", keyed(1000)), pod("p", reversed(keyed(1000)))));
    const [edge] = graph.edges;
    assert.equal(edge.type, "selects_pods");
    assert.equal(edge.evidence.length, 2000);
});

test("P1-01: other cut relationship lists are reported", () => {
    const env = Array.from({ length: 1001 }, (_, i) => ({ name: `E${i}`, value: "x" }));
    const p = { apiVersion: "v1", kind: "Pod", metadata: { name: "p" }, spec: { containers: [{ name: "app", image: "x", env }] } };
    const { diagnostics } = graphOf(manifest(p));
    assert.ok(diagnostics.some((d) => d.code === "LIST_TRUNCATED" && d.pointer === "/spec/containers/0/env"));
});

// --- P1-02 ---------------------------------------------------------------------------

/** `n` Services and `n` Pods sharing the same `keys` labels: n × n edges. */
const denseManifest = (n = 80, keys = 50) => {
    const labels = Object.fromEntries(Array.from({ length: keys }, (_, i) => [`k${i}`, `v${i}`]));
    return manifest(
        ...Array.from({ length: n }, (_, i) => service(`s${i}`, labels)),
        ...Array.from({ length: n }, (_, i) => pod(`p${i}`, labels)),
    );
};

test("P1-02: the edge budget is checked before an edge's evidence is built", () => {
    // Two Services select one Pod on 30 keys: 60 evidence items per edge. With room for one
    // edge and 70 items, the second edge must fail on the edge budget, before any of its evidence.
    const labels = keyed(30);
    const { graph } = graphOf(manifest(service("a", labels), service("b", labels), pod("p", labels)), { maxEdges: 1, maxEvidence: 70 });
    assert.equal(graph.fatal.code, "LIMIT_EXCEEDED");
    assert.match(graph.fatal.message, /more than 1 edges/);

    const evidence = graphOf(manifest(service("a", labels), pod("p", labels)), { maxEvidence: 59 });
    assert.match(evidence.graph.fatal.message, /more than 59 evidence entries/);

    const checks = graphOf(manifest(service("a", labels), pod("p", labels)), { maxSelectorChecks: 10 });
    assert.match(checks.graph.fatal.message, /more than 10 comparisons/);
});

test("P1-02: a dense graph fails with LIMIT_EXCEEDED without blocking the extension thread", async () => {
    const ws = tempDir();
    const h = await open(ws);
    const contract = writeSubmission(ws, "dense", denseManifest());
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const r = await h.call("submit_manifests", { contractPath: contract });
    delay.disable();
    assert.equal(r.ok, false);
    assert.equal(r.code, "LIMIT_EXCEEDED");
    // 6400 matches of 100 evidence items each: the evidence budget stops it at edge 500, long before 6400.
    assert.match(r.message, /the limit for one diagram/);
    // Graph derivation runs in the parse worker; before the fix it held the main thread for ~0.8 s.
    assert.ok(delay.max / 1e6 < 400, `main thread blocked for ${Math.round(delay.max / 1e6)} ms`);
});

// --- P1-03 ---------------------------------------------------------------------------

const REPRO_WORKER = new URL("data:text/javascript," + encodeURIComponent(
    "import { parentPort } from 'node:worker_threads';"
    + "parentPort.on('message', ({ id, payload }) => { if (payload === 'hang') { for (;;) {} }"
    + " parentPort.postMessage({ id, ok: true, result: 'recovered' }); });",
));
const reproJobs = () => new WorkerJobs({
    workerUrl: REPRO_WORKER, timeoutMs: 200, timeoutCode: "TIMEOUT", timeoutMessage: (ms) => `over ${ms} ms`,
    crashCode: "CRASH", label: "repro",
});

test("P1-03: a retry right after a timeout runs on a fresh worker and succeeds", async () => {
    const jobs = reproJobs();
    try {
        await assert.rejects(jobs.run("hang"), (e) => e instanceof CodedError && e.code === "TIMEOUT");
        // Immediately: the retired worker is still terminating, and its exit must not touch this job.
        assert.equal(await jobs.run("ok"), "recovered");
        assert.equal(await jobs.run("ok"), "recovered");
    } finally {
        await jobs.dispose();
    }
});

test("P1-03: jobs overlapping a timeout on the replacement worker are not failed by the retired one", async () => {
    const jobs = reproJobs();
    try {
        const hung = jobs.run("hang");
        await assert.rejects(hung, (e) => e.code === "TIMEOUT");
        const results = await Promise.all([jobs.run("a"), jobs.run("b"), jobs.run("c")]);
        assert.deepEqual(results, ["recovered", "recovered", "recovered"]);
    } finally {
        await jobs.dispose();
    }
});

test("P1-03: dispose still rejects every outstanding job", async () => {
    const jobs = reproJobs();
    const pending = assert.rejects(jobs.run("hang"), (e) => e.code === "CANCELLED");
    await jobs.dispose();
    await pending;
    await assert.rejects(jobs.run("ok"), (e) => e.code === "CANCELLED");
    assert.equal(jobs.activeJobs, 0);
});

// --- P2-01 ---------------------------------------------------------------------------

test("P2-01: a rename retry re-runs the commit check and aborts without replacing the file", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "out.svg"), "old");
    let revision = 1;
    let attempts = 0;
    let checks = 0;
    const write = writeAtomic(dir, "out.svg", Buffer.from("new"), {
        beforeCommit: () => {
            checks++;
            if (revision !== 1) throw new CodedError("STALE_REVISION", "moved on");
        },
        rename: (from, to) => {
            attempts++;
            if (attempts === 1) {
                setTimeout(() => { revision = 2; }, 0); // the state changes during the retry delay
                throw Object.assign(new Error("busy"), { code: "EBUSY" });
            }
            renameSync(from, to);
        },
    });
    await assert.rejects(write, (e) => e.code === "STALE_REVISION");
    assert.equal(attempts, 1, "no second rename after the check failed");
    assert.equal(checks, 2, "checked before each attempt");
    assert.equal(readFileSync(join(dir, "out.svg"), "utf8"), "old");
    assert.deepEqual(readdirSync(dir), ["out.svg"], "the temporary file was removed");
});

test("P2-01: a rename retry still commits when nothing changed", async () => {
    const dir = tempDir();
    let attempts = 0;
    let checks = 0;
    await writeAtomic(dir, "out.svg", Buffer.from("new"), {
        beforeCommit: () => { checks++; },
        rename: (from, to) => {
            if (++attempts === 1) throw Object.assign(new Error("busy"), { code: "EBUSY" });
            renameSync(from, to);
        },
    });
    assert.equal(checks, 2);
    assert.equal(readFileSync(join(dir, "out.svg"), "utf8"), "new");
});

// --- P2-02 ---------------------------------------------------------------------------

test("P2-02: diagnostic totals survive the retention limit", async () => {
    const ws = tempDir();
    const h = await open(ws);
    const docs = [...Array.from({ length: 1500 }, (_, i) => String(i)), "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c"];
    const r = await h.call("submit_manifests", { contractPath: writeSubmission(ws, "many", docs.join("\n---\n") + "\n") });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 500));
    assert.equal(r.diagnosticCount, 1500);
    assert.equal(r.diagnosticsRetainedTruncated, true);
    assert.equal(r.diagnosticsRetained, 1000);
    assert.equal(r.diagnosticsTruncated, true);
    assert.ok(r.diagnostics.length <= 10);

    const report = JSON.parse(readFileSync(join(ws, r.detailsPath), "utf8"));
    assert.equal(report.diagnosticCount, 1500);
    assert.equal(report.diagnosticsRetained, 1000);
    assert.equal(report.diagnosticsRetainedTruncated, true);
    assert.equal(report.diagnostics.length, 1000);

    const page = await h.call("inspect_graph", { renderId: r.renderId });
    assert.equal(page.diagnosticCount, 1500);
    assert.equal(page.diagnosticsRetainedTruncated, true);
    assert.equal(h.instance.snapshot().snapshot.diagnosticTotal, 1500, "the panel shows the full total");
});

// --- P2-03 ---------------------------------------------------------------------------

test("P2-03: a child folder whose name starts with two dots is inside the workspace", () => {
    const root = tempDir();
    assert.equal(isInside(root, join(root, "..review-data", "contract.json")), true);
    assert.equal(resolveRelative(root, root, "..review-data/contract.json", "contractPath"), join(root, "..review-data", "contract.json"));
    assert.equal(isInside(root, join(root, "...")), true);

    assert.equal(isInside(root, dirname(root)), false);
    assert.equal(isInside(root, join(dirname(root), "sibling")), false);
    assert.throws(() => resolveRelative(root, root, "../outside/contract.json", "contractPath"), (e) => e.code === "PATH_OUTSIDE_WORKSPACE");
    assert.throws(() => resolveRelative(root, root, "..", "contractPath"), (e) => e.code === "PATH_OUTSIDE_WORKSPACE");
    if (process.platform === "win32") {
        const other = root.startsWith("C:") ? "D:\\data\\x" : "C:\\data\\x";
        assert.equal(isInside(root, other), false, "another drive is outside");
    }
});

// --- P2-04 ---------------------------------------------------------------------------

test("P2-04: missing panel files give one actionable startup error, and nothing starts", async () => {
    const empty = tempDir();
    writeFileSync(join(empty, "index.html"), "<!doctype html>");
    assert.throws(() => loadPanelAssets(empty), (e) => e.code === "PANEL_ASSETS_MISSING"
        && /panel\/panel\.css, panel\/panel\.js, panel\/fixture\.svg/.test(e.message) && /Reinstall the extension/.test(e.message));

    const canvas = createCanvasOptions({ panelAssets: panelAssetProvider(empty) });
    canvases.push(canvas);
    const ctx = { instanceId: "fix-missing-assets", session: { workingDirectory: tempDir() } };
    await assert.rejects(canvas.options.open(ctx), (e) => e.code === "PANEL_ASSETS_MISSING");
    assert.equal(canvas.instances.size, 0, "the failed instance is not kept");

    const bundled = panelAssetProvider();
    assert.equal(bundled.load(), bundled.load(), "a successful load is cached");
    assert.deepEqual([...bundled.load().keys()].sort(), ["fixture.svg", "index.html", "panel.css", "panel.js"]);
});

test("P2-04/P2-05: importing modules reads no panel files, and DOT generation does not import the renderer", () => {
    const instance = readFileSync(join(EXT, "lib", "instance.mjs"), "utf8");
    assert.doesNotMatch(instance, /readFileSync/);
    const diagram = readFileSync(join(EXT, "lib", "diagram.mjs"), "utf8");
    assert.doesNotMatch(diagram, /from "\.\/renderer\.mjs"/);
});

// --- P3-01 and P3-02: the panel's own functions with a minimal DOM ---------------------

class FakeText {
    constructor(text) { this.textContent = String(text); }
}
class FakeElement {
    constructor(tag = "div") {
        this.tagName = tag.toUpperCase();
        this.childNodes = [];
        this.dataset = {};
        this.attrs = {};
        this.listeners = {};
        this.hidden = false;
        this.disabled = false;
        this.checked = false;
        this.value = "";
        this.own = "";
        this.classList = { toggle: () => false, add() {}, remove() {}, contains: () => false };
    }
    append(...nodes) { for (const n of nodes) this.childNodes.push(typeof n === "string" ? new FakeText(n) : n); }
    replaceChildren(...nodes) { this.childNodes = []; this.own = ""; this.append(...nodes); }
    get firstChild() { return this.childNodes[0] ?? null; }
    get lastChild() { return this.childNodes.at(-1) ?? null; }
    get textContent() { return this.own + this.childNodes.map((c) => c.textContent).join(""); }
    set textContent(v) { this.childNodes = []; this.own = String(v); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === "value") this.value = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    querySelectorAll(selector) {
        const [tag, pseudo] = selector.split(":");
        const out = [];
        const walk = (n) => {
            for (const c of n.childNodes ?? []) {
                if (c instanceof FakeElement) {
                    if (c.tagName === tag.toUpperCase() && (pseudo !== "checked" || c.checked)) out.push(c);
                    walk(c);
                }
            }
        };
        walk(this);
        return out;
    }
    focus() {}
    select() {}
}

// By default the panel's timers never run, so a test never leaves real timers behind.
function loadPanel({ fetch = () => new Promise(() => {}), setTimeout: schedule = () => 0, clearTimeout: unschedule = () => {} } = {}) {
    const byId = new Map();
    const document = {
        getElementById: (id) => {
            if (!byId.has(id)) byId.set(id, new FakeElement());
            return byId.get(id);
        },
        createElement: (tag) => new FakeElement(tag),
        createTextNode: (text) => new FakeText(text),
    };
    let finishCopy;
    const context = vm.createContext({
        document,
        navigator: { clipboard: { writeText: () => new Promise((r) => { finishCopy = r; }) } },
        fetch, // by default the panel's first poll never answers
        setTimeout: schedule,
        clearTimeout: unschedule,
        AbortController,
        console,
    });
    vm.runInContext(readFileSync(join(EXT, "panel", "panel.js"), "utf8"), context);
    return { context, $: document.getElementById, finishCopy: () => finishCopy() };
}

const panelState = (byKind, refreshPrompt = "prompt A") => ({
    status: "ready",
    view: { groupBy: "namespace", direction: "TB", hiddenKinds: [] },
    diagram: { revision: 1 },
    refreshPrompt,
    snapshot: {
        renderId: "r-0000000000000000", activatedAtRevision: 1, receivedAt: "2026-11-06T00:00:00Z",
        contractPath: "c/contract.json", counts: { byKind }, resources: [], diagnostics: [], diagnosticTotal: 0,
        provenance: { producer: "helm", mode: "client", release: "fix", profile: "test", namespace: "shop", generatedAt: "2026-11-06T00:00:00Z" },
    },
});

test("P3-01: hide-kind labels follow count changes and keep their checked state", () => {
    const { context, $ } = loadPanel();
    context.renderView(panelState({ Service: 1 }));
    const [label] = $("view-kinds").querySelectorAll("label");
    assert.equal(label.textContent, " Service (1)");

    const hidden = panelState({ Service: 4 });
    hidden.view.hiddenKinds = ["Service"];
    context.renderView(hidden);
    const [again] = $("view-kinds").querySelectorAll("label");
    assert.equal(again, label, "the control was updated in place, so focus is kept");
    assert.equal(again.textContent, " Service (4)");
    assert.equal(again.firstChild.checked, true);
});

test("P3-02: copy feedback clears when the prompt changes, and a late copy does not claim the new prompt", async () => {
    const { context, $, finishCopy } = loadPanel();
    context.renderSnapshot(panelState({}, "prompt A"));
    $("copy-message").textContent = "Copied.";
    context.renderSnapshot(panelState({}, "prompt B"));
    assert.equal($("refresh-prompt").value, "prompt B");
    assert.equal($("copy-message").textContent, "");

    // Copy B, but prompt C arrives before the clipboard call finishes.
    const clicked = $("copy-prompt").listeners.click[0]();
    context.renderSnapshot(panelState({}, "prompt C"));
    finishCopy();
    await clicked;
    assert.equal($("copy-message").textContent, "", "B was copied, not the C now shown");

    const again = $("copy-prompt").listeners.click[0]();
    finishCopy();
    await again;
    assert.equal($("copy-message").textContent, "Copied.");
});

// --- P3-03 ---------------------------------------------------------------------------

function raw(port, method, path) {
    return new Promise((resolveReq, reject) => {
        const req = request({ hostname: "127.0.0.1", port, path, method, agent: false }, (res) => {
            res.resume();
            res.on("end", () => resolveReq({ status: res.statusCode, allow: res.headers.allow }));
        });
        req.on("error", reject);
        req.end();
    });
}

test("P3-03: 405 responses advertise the methods of the requested route", async () => {
    const server = await startInstanceServer((path) => (path === "state.json" || path === "panel.css" ? { type: "text/plain", body: "x" } : null), {
        onAction: async () => ({ ok: true }),
    });
    try {
        const base = new URL(server.url).pathname;
        const cases = [
            ["PUT", "state.json", "GET, HEAD"],
            ["POST", "state.json", "GET, HEAD"],
            ["DELETE", "panel.css", "GET, HEAD"],
            ["PUT", "actions/inspect_graph", "POST"],
            ["GET", "actions/inspect_graph", "POST"],
        ];
        for (const [method, path, allow] of cases) {
            const res = await raw(server.port, method, base + path);
            assert.equal(res.status, 405, `${method} ${path}`);
            assert.equal(res.allow, allow, `${method} ${path}`);
        }
        assert.equal((await raw(server.port, "GET", base + "state.json")).status, 200);
    } finally {
        await server.close();
    }
});

// --- P4 ------------------------------------------------------------------------------

test("P4-01/P4-02: the panel shows the package version and no development-stage wording", async () => {
    const html = readFileSync(join(EXT, "panel", "index.html"), "utf8");
    assert.doesNotMatch(html, /acceptance log|stage 0|Version \d/i);
    const { version } = JSON.parse(readFileSync(join(EXT, "package.json"), "utf8"));
    const h = await open(tempDir());
    assert.equal(h.instance.snapshot().version, version);
});

test("P4-03: one detail-entry limit is exported", () => {
    assert.equal(inspect.MAX_DETAIL_ENTRIES, 25);
    assert.equal("MAX_RELATIONSHIPS" in inspect, false);
    assert.equal("MAX_EVIDENCE" in inspect, false);
});

// =====================================================================================
// Second review (issues.md, 2026-11-06, P2-01 to P4-01)
// =====================================================================================

const tick = () => new Promise((r) => setImmediate(r));

test("review 2 P2-01: a publication waiting on a lock is not committed after a newer submission fails", async () => {
    const ws = tempDir();
    const h = await open(ws);
    const ok = await h.call("submit_manifests", { contractPath: writeSubmission(ws, "sub", manifest(service("s", { app: "a" }), pod("p", { app: "a" }))) });
    assert.equal(ok.ok, true, JSON.stringify(ok));

    // Another writer holds the destination, so the publication waits just before writing.
    const diagrams = join(ws, "docs", "diagrams");
    mkdirSync(diagrams, { recursive: true });
    let release;
    const held = new Promise((r) => { release = r; });
    const holder = withPathLock(join(realpathSync.native(diagrams), "fix-test.svg"), () => held);

    const publishing = h.call("publish_diagram", { expectedRevision: ok.revision });
    await tick(); // the publication has passed its first checks and is waiting on the lock
    const failed = await h.call("submit_manifests", { contractPath: 42 });
    assert.equal(failed.code, "INVALID_INPUT");
    assert.equal(h.instance.status, "failed");
    assert.equal(h.instance.revision, ok.revision, "a failed submission keeps the revision");

    release();
    await holder;
    const r = await publishing;
    assert.equal(r.ok, false);
    assert.equal(r.code, "NOT_READY");
    assert.match(r.message, /newer submission failed/);
    assert.deepEqual(readdirSync(diagrams), [], "nothing was written");
});

test("review 2 P2-01: an uncontended publication still succeeds", async () => {
    const ws = tempDir();
    const h = await open(ws);
    const ok = await h.call("submit_manifests", { contractPath: writeSubmission(ws, "sub", manifest(service("s", { app: "a" }), pod("p", { app: "a" }))) });
    const r = await h.call("publish_diagram", { expectedRevision: ok.revision });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(readFileSync(join(ws, "docs", "diagrams", "fix-test.svg"), "utf8"), h.instance.svg);
});

const REQUEST_TIMEOUT_MS = 5000; // the panel's per-request deadline

/**
 * A panel whose fetch answers from `responses` and whose timers run only when asked.
 * A response is "ok", an Error (rejects), "stall" (never answers) or "stall-body"
 * (answers, but its body never arrives). Poll timers go to `timers`; request
 * deadlines go to `deadlines` until cleared.
 */
async function pollingPanel(responses, idleState) {
    const timers = [];
    const deadlines = new Map();
    const requests = [];
    let calls = 0;
    let ids = 0;
    const never = () => new Promise(() => {});
    const panel = loadPanel({
        fetch: async (url, options) => {
            requests.push(options);
            const next = responses[Math.min(calls++, responses.length - 1)];
            if (next instanceof Error) throw next;
            if (next === "stall") return never();
            if (next === "stall-body") return { ok: true, json: never };
            return { ok: true, json: async () => structuredClone(idleState) };
        },
        setTimeout: (fn, ms) => {
            const id = ++ids;
            if (ms === REQUEST_TIMEOUT_MS) deadlines.set(id, fn);
            else timers.push({ fn, ms });
            return id;
        },
        clearTimeout: (id) => deadlines.delete(id),
    });
    await tick();
    return {
        ...panel,
        calls: () => calls,
        timers,
        deadlines,
        requests,
        async expireDeadline() {
            assert.equal(deadlines.size, 1, "one request deadline is pending");
            const [[id, fn]] = deadlines;
            deadlines.delete(id);
            fn();
            await tick();
        },
        async runNextTimer() {
            const t = timers.shift();
            t.fn();
            await tick();
            return t.ms;
        },
    };
}

test("review 2 P2-02: one failed refresh is retried, and updates resume when the server answers", async () => {
    const idle = JSON.parse(JSON.stringify((await open(tempDir())).instance.snapshot()));
    const panel = await pollingPanel([new Error("blip"), "ok"], idle);
    assert.equal(panel.calls(), 1);
    assert.match(panel.$("status").textContent, /retrying \(attempt 1 of 5\)/);
    assert.equal(panel.timers.length, 1, "a retry is scheduled");

    assert.equal(await panel.runNextTimer(), 1000, "the first retry waits 1 s");
    assert.equal(panel.calls(), 2);
    assert.equal(panel.$("status").textContent, "Waiting for a render.", "recovered");
    assert.equal(panel.timers[0].ms, 700, "normal polling resumes");
    assert.equal(panel.$("reconnect-tools").hidden, true, "no Reconnect button while automatic retries remain");
});

test("review 2 P2-02: after the retries run out, Reconnect starts polling again", async () => {
    const idle = JSON.parse(JSON.stringify((await open(tempDir())).instance.snapshot()));
    const down = new Error("down");
    const panel = await pollingPanel([down, down, down, down, down, down, "ok"], idle);
    const waits = [];
    while (panel.timers.length) waits.push(await panel.runNextTimer());
    assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000], "bounded backoff");
    assert.equal(panel.calls(), 6);
    assert.match(panel.$("status").textContent, /Press Reconnect/);
    assert.equal(panel.$("reconnect-tools").hidden, false, "the Reconnect button is shown");

    panel.$("reconnect").listeners.click[0]();
    await tick();
    assert.equal(panel.calls(), 7);
    assert.equal(panel.$("status").textContent, "Waiting for a render.");
    assert.equal(panel.$("reconnect-tools").hidden, true);
    assert.equal(panel.timers.length, 1, "exactly one poll loop is running");
});

test("review 2 P3-01: kinds named like Object properties are counted as numbers", async () => {
    const custom = (kind, name) => ({ apiVersion: "example.com/v1", kind, metadata: { name } });
    const text = manifest(custom("constructor", "a"), custom("toString", "b"), custom("toString", "c"), service("s", { app: "a" }));
    const { parsed } = graphOf(text);
    const projection = projectView({ resources: parsed.resources, edges: [] }, { groupBy: "namespace", direction: "TB", hiddenKinds: ["constructor", "toString", "Service"] });
    assert.deepEqual(projection.hidden.byKind, { constructor: 1, toString: 2, Service: 1 });

    const ws = tempDir();
    const h = await open(ws);
    const r = await h.call("submit_manifests", { contractPath: writeSubmission(ws, "sub", text) });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.counts.byKind, { Service: 1, constructor: 1, toString: 2 });

    // The panel's filter labels read only the snapshot's own counts.
    const { context, $ } = loadPanel();
    const state = panelState({ constructor: 1 });
    state.view.hiddenKinds = ["valueOf"];
    context.renderView(state);
    assert.deepEqual($("view-kinds").querySelectorAll("label").map((l) => l.textContent), [" constructor (1)", " valueOf (0)"]);
});


// =====================================================================================
// Third review (issues.md, 2026-11-07, P2-01 and P2-02)
// =====================================================================================

async function readyWithDocs(docsText) {
    const ws = tempDir();
    const h = await open(ws);
    const ok = await h.call("submit_manifests", { contractPath: writeSubmission(ws, "sub", manifest(service("s", { app: "a" }), pod("p", { app: "a" }))) });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    const docsPath = join(ws, "docs", "architecture.md");
    mkdirSync(dirname(docsPath), { recursive: true });
    writeFileSync(docsPath, docsText);
    // Another writer holds the document, so the docs step waits after the image is written.
    let release;
    const held = new Promise((r) => { release = r; });
    const holder = withPathLock(realpathSync.native(docsPath), () => held);
    return { ws, h, ok, docsPath, release: async () => { release(); await holder; } };
}

const { start: START, end: END } = markers({ release: "fix", profile: "test" });

test("review 3 P2-01: closing the canvas cancels a docs update still waiting for the file", async () => {
    const before = `# Architecture\n\n${START}\n_Not published yet._\n${END}\n`;
    const { ws, h, ok, docsPath, release } = await readyWithDocs(before);
    const publishing = h.call("publish_diagram", { expectedRevision: ok.revision, updateDocs: true });
    const svgPath = join(ws, "docs", "diagrams", "fix-test.svg");
    for (let i = 0; i < 200 && !existsSync(svgPath); i++) await tick();
    assert.equal(existsSync(svgPath), true, "the image is written first");

    await h.instance.dispose();
    assert.equal(readFileSync(docsPath, "utf8"), before);
    await release();
    const r = await publishing;

    assert.equal(readFileSync(docsPath, "utf8"), before, "the document is unchanged after closing");
    assert.equal(r.ok, true, "the image was written before closing");
    assert.equal(r.imagePath, "docs/diagrams/fix-test.svg");
    assert.equal(r.docsStatus, "cancelled");
    assert.match(r.docsMessage, /closed before docs\/architecture\.md was updated/);
    assert.equal(readFileSync(svgPath, "utf8"), h.instance.svg, "the reported image is the one on disk");
});

test("review 3 P2-01: the docs update still happens when the canvas stays open", async () => {
    const { h, ok, docsPath, release } = await readyWithDocs(`${START}\nold\n${END}\n`);
    const publishing = h.call("publish_diagram", { expectedRevision: ok.revision, updateDocs: true });
    await tick();
    await release();
    const r = await publishing;
    assert.equal(r.docsStatus, "updated", JSON.stringify(r));
    assert.match(readFileSync(docsPath, "utf8"), /\(\.\/diagrams\/fix-test\.svg\)/);
});

test("review 3 P2-02: a state request that never answers times out and enters the retry flow", async () => {
    const idle = JSON.parse(JSON.stringify((await open(tempDir())).instance.snapshot()));
    const panel = await pollingPanel(["stall", "ok"], idle);
    assert.equal(panel.calls(), 1);
    assert.ok(panel.requests[0].signal instanceof AbortSignal, "the request can be aborted");
    assert.equal(panel.timers.length, 0, "nothing is scheduled while the request is pending");

    await panel.expireDeadline();
    assert.equal(panel.requests[0].signal.aborted, true, "the stalled request is aborted");
    assert.match(panel.$("status").textContent, /retrying \(attempt 1 of 5\)/);
    assert.equal(panel.timers.length, 1);

    assert.equal(await panel.runNextTimer(), 1000);
    assert.equal(panel.calls(), 2);
    assert.equal(panel.$("status").textContent, "Waiting for a render.", "recovered");
    assert.equal(panel.timers[0].ms, 700, "normal polling resumes");
    assert.equal(panel.deadlines.size, 0, "the answered request's deadline was cleared");
});

test("review 3 P2-02: a response whose body never arrives also times out", async () => {
    const idle = JSON.parse(JSON.stringify((await open(tempDir())).instance.snapshot()));
    const panel = await pollingPanel(["stall-body", "ok"], idle);
    await panel.expireDeadline();
    assert.match(panel.$("status").textContent, /retrying \(attempt 1 of 5\)/);
    assert.equal(await panel.runNextTimer(), 1000);
    assert.equal(panel.$("status").textContent, "Waiting for a render.");
});

test("review 3 P2-02: Reconnect aborts a request still pending, and its late answer is ignored", async () => {
    const idle = JSON.parse(JSON.stringify((await open(tempDir())).instance.snapshot()));
    let answerLate;
    let calls = 0;
    const timers = [];
    const panel = loadPanel({
        fetch: () => {
            if (calls++ === 0) {
                const late = { ...structuredClone(idle), events: 999, status: "rendering" };
                return new Promise((r) => { answerLate = () => r({ ok: true, json: async () => late }); });
            }
            return Promise.resolve({ ok: true, json: async () => structuredClone(idle) });
        },
        setTimeout: (fn, ms) => { if (ms !== REQUEST_TIMEOUT_MS) timers.push(ms); return 0; },
    });
    await tick();
    panel.$("reconnect").listeners.click[0]();
    await tick();
    assert.equal(calls, 2);
    assert.equal(panel.$("status").textContent, "Waiting for a render.", "the aborted request is not counted as a failure");

    answerLate();
    await tick();
    assert.equal(panel.$("status").textContent, "Waiting for a render.", "the old loop's late answer did not overwrite the state");
    assert.deepEqual(timers, [700], "exactly one poll loop is running");
});

test("an action's result is drawn at once, without waiting for the next poll", async () => {
    // Regression: act() refreshed with no poll loop, and refresh() dropped that answer as stale,
    // so a button's result (a comparison, a saved view) appeared only on the next 700 ms poll.
    const idle = JSON.parse(JSON.stringify((await open(tempDir())).instance.snapshot()));
    const after = { ...structuredClone(idle), events: idle.events + 1, status: "rendering" };
    let acted = false;
    const timers = [];
    const panel = loadPanel({
        fetch: async (url) => {
            if (String(url).startsWith("actions/")) {
                acted = true;
                return { ok: true, json: async () => ({ ok: true }) };
            }
            return { ok: true, json: async () => structuredClone(acted ? after : idle) };
        },
        setTimeout: (fn, ms) => { if (ms !== REQUEST_TIMEOUT_MS) timers.push(ms); return 0; },
    });
    await tick();
    assert.equal(panel.$("status").textContent, "Waiting for a render.");
    const pollsBefore = timers.length;

    await panel.context.act("save_view", { expectedRevision: 0 });
    assert.equal(panel.$("status").textContent, "Rendering…", "the state after the action is drawn by the action's own refresh");
    assert.equal(timers.length, pollsBefore, "no poll ran in between");
});
