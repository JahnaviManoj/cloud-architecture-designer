// Stage 0 tests: canvas lifecycle, loopback server, the first action round trip, renderer.
// The temporary proof_render action was removed in stage 4; these tests use submit_manifests.
// Run with `npm test`. No Copilot host, Helm or network is required.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";
import {
    RenderJobs, buildProofGraph, assembleSvg, checkRendererAssets,
} from "../.github/extensions/helm-architecture/lib/renderer.mjs";
import { escapeHtmlLabel } from "../.github/extensions/helm-architecture/lib/dot-label.mjs";
import { loadIconRegistry } from "../.github/extensions/helm-architecture/lib/icons.mjs";
import { findSvgProblems } from "../.github/extensions/helm-architecture/lib/svg-safety.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROD = { contractPath: "test/fixtures/rendered/prod/contract.json" };
const canvases = [];
function newCanvas(opts) {
    const c = createCanvasOptions(opts);
    canvases.push(c);
    return c;
}
after(() => Promise.all(canvases.map((c) => c.closeAll())));

let nextId = 1;
const ctxFor = (instanceId, extra = {}) => ({ sessionId: "s", extensionId: "e", canvasId: "helm-architecture", instanceId, ...extra });
const freshId = () => `inst-${nextId++}`;

/** Raw HTTP GET so tests can control the Host header. */
function get(url, { host, method = "GET" } = {}) {
    const u = new URL(url);
    return new Promise((resolve, reject) => {
        const req = request({
            hostname: u.hostname, port: u.port, path: u.pathname + u.search, method,
            headers: host ? { Host: host } : {}, agent: false,
        }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        });
        req.on("error", reject);
        req.end();
    });
}

async function openCanvas(c, id = freshId(), workingDirectory = ROOT) {
    const result = await c.options.open(ctxFor(id, { session: { workingDirectory } }));
    return { id, ...result };
}
const submit = (c, id, input = PROD) => action(c, "submit_manifests").handler(ctxFor(id, { input }));

const action = (c, name) => c.options.actions.find((a) => a.name === name);
const decode = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const svgTexts = (svg) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => decode(m[1]));

// --- Canvas declaration -----------------------------------------------------

test("declares one canvas with the six production actions and no proof action", () => {
    const c = newCanvas();
    assert.equal(c.options.id, "helm-architecture");
    assert.deepEqual(c.options.actions.map((a) => a.name),
        ["submit_manifests", "inspect_graph", "set_view", "compare_snapshots", "publish_diagram", "save_view"]);
    for (const a of c.options.actions) {
        assert.ok(!a.name.startsWith("canvas."), "canvas. prefix is reserved");
        assert.equal(a.inputSchema.additionalProperties, false);
        assert.equal(typeof a.handler, "function");
    }
});

// --- Loopback server ----------------------------------------------------------

test("open starts a loopback server on an ephemeral port with a token path", async () => {
    const c = newCanvas();
    const { url, status } = await openCanvas(c);
    const u = new URL(url);
    assert.equal(u.hostname, "127.0.0.1");
    assert.ok(Number(u.port) > 0);
    assert.match(u.pathname, /^\/s\/[A-Za-z0-9_-]{32}\/$/);
    assert.equal(status, "Waiting for a render");

    const page = await get(url);
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /text\/html/);
    assert.match(page.headers["content-security-policy"], /default-src 'none'/);
    assert.match(page.body, /Helm Architecture/);

    const state = JSON.parse((await get(url + "state.json")).body);
    assert.equal(state.status, "idle");
    assert.equal(state.revision, 0);
    assert.equal(state.renderId, null);
    assert.equal(state.server.port, Number(u.port));
    assert.equal(state.environment.workingDirectory, ROOT);

    const fixture = await get(url + "fixture.svg");
    assert.equal(fixture.status, 200);
    assert.deepEqual(findSvgProblems(fixture.body), []);
});

test("server rejects a wrong token, wrong Host, mutations and unknown paths", async () => {
    const c = newCanvas();
    const { url } = await openCanvas(c);
    const u = new URL(url);
    const origin = `http://127.0.0.1:${u.port}`;

    assert.equal((await get(`${origin}/`)).status, 404);
    assert.equal((await get(`${origin}/s/wrong-token/`)).status, 404);
    assert.equal((await get(`${origin}/s/${"x".repeat(32)}/state.json`)).status, 404);
    assert.equal((await get(url, { host: `localhost:${u.port}` })).status, 403);
    assert.equal((await get(url, { host: "evil.example" })).status, 403);
    assert.equal((await get(url + "state.json", { method: "POST" })).status, 405);
    assert.equal((await get(url + "nope.js")).status, 404);
    assert.equal((await get(url + "%2e%2e/package.json")).status, 404);
    assert.equal((await get(url + "diagram.svg")).status, 404, "no diagram before the first render");
});

// --- First action round trip ---------------------------------------------------

test("an action updates revision, event counter and served diagram", async () => {
    const c = newCanvas();
    const { id, url } = await openCanvas(c);
    const before = JSON.parse((await get(url + "state.json")).body);

    const res = await submit(c, id);
    assert.equal(res.ok, true);
    assert.equal(res.state, "ready");
    assert.equal(res.revision, 1);
    assert.match(res.renderId, /^r-[0-9a-f]{16}$/);
    assert.match(res.svgSha256, /^[0-9a-f]{64}$/);
    assert.ok(JSON.stringify(res).length < 4096, "response stays under 4 KiB");
    assert.ok(!JSON.stringify(res).includes("<svg"), "response carries no SVG markup");

    const after = JSON.parse((await get(url + "state.json")).body);
    assert.equal(after.revision, 1);
    assert.ok(after.events > before.events);
    assert.deepEqual(after.lastGood, { revision: 1, renderId: res.renderId, kind: "diagram" });
    assert.match(after.renderer.graphvizVersion, /^\d+\.\d+/);

    const diagram = await get(url + "diagram.svg?rev=1");
    assert.equal(diagram.status, 200);
    assert.match(diagram.headers["content-type"], /image\/svg\+xml/);
    assert.ok(svgTexts(diagram.body).includes("checkout"));

    const again = await submit(c, id);
    assert.equal(again.revision, 2);
});

test("an action rejects invalid input without changing state", async () => {
    const c = newCanvas();
    const { id } = await openCanvas(c);
    const run = (input) => submit(c, id, input);
    for (const input of [{ contractPath: "ok", extra: 1 }, { contractPath: "" }, { contractPath: 5 }, {}, ["contractPath"], "contractPath"]) {
        const res = await run(input);
        assert.equal(res.ok, false, JSON.stringify(input));
        assert.equal(res.code, "INVALID_INPUT");
        assert.equal(res.revision, 0);
    }
});

test("an action without an open instance returns NO_INSTANCE", async () => {
    const c = newCanvas();
    const res = await submit(c, "never-opened");
    assert.equal(res.ok, false);
    assert.equal(res.code, "NO_INSTANCE");
});

// --- Lifecycle ----------------------------------------------------------------

test("re-opening an existing instance returns the same panel", async () => {
    const c = newCanvas();
    const first = await openCanvas(c);
    const second = await c.options.open(ctxFor(first.id));
    assert.equal(second.url, first.url);
});

test("close stops the server and render worker; reopen gets a new server", async () => {
    const c = newCanvas();
    const { id, url } = await openCanvas(c);
    await submit(c, id);
    const instance = await c.instances.get(id);
    assert.equal(instance.jobs.workerRunning, true);

    await c.options.onClose(ctxFor(id));
    assert.equal(instance.server.listening, false);
    assert.equal(instance.jobs.workerRunning, false);
    assert.equal(instance.jobs.activeJobs, 0);
    await assert.rejects(get(url), (err) => err.code === "ECONNREFUSED");

    const reopened = await c.options.open(ctxFor(id));
    assert.notEqual(reopened.url, url);
    const state = JSON.parse((await get(reopened.url + "state.json")).body);
    assert.equal(state.revision, 0, "closing discards state");
});

test("instances are isolated", async () => {
    const c = newCanvas();
    const a = await openCanvas(c);
    const b = await openCanvas(c);
    assert.notEqual(a.url, b.url);
    await submit(c, a.id);
    const stateA = JSON.parse((await get(a.url + "state.json")).body);
    const stateB = JSON.parse((await get(b.url + "state.json")).body);
    assert.equal(stateA.revision, 1);
    assert.equal(stateB.revision, 0);
    // One instance's token does not open another instance's server.
    const tokenA = new URL(a.url).pathname;
    assert.equal((await get(`http://127.0.0.1:${new URL(b.url).port}${tokenA}`)).status, 404);
});

test("closeAll disposes every instance", async () => {
    const c = createCanvasOptions();
    const a = await openCanvas(c);
    const b = await openCanvas(c);
    await c.closeAll();
    await assert.rejects(get(a.url), (err) => err.code === "ECONNREFUSED");
    await assert.rejects(get(b.url), (err) => err.code === "ECONNREFUSED");
});

// --- Renderer -----------------------------------------------------------------

test("labels are rendered literally, including Graphviz escape sequences", async () => {
    const registry = loadIconRegistry();
    const jobs = new RenderJobs();
    try {
        const name = String.raw`a\Nb \G \E <x> & "q" 'r'`;
        const { dot, images } = buildProofGraph(registry, { kind: "Deployment", name });
        const svg = assembleSvg(await jobs.render(dot, images), registry);
        assert.ok(svgTexts(svg).includes(name), `expected literal label, got ${JSON.stringify(svgTexts(svg))}`);
        assert.equal(escapeHtmlLabel("a\nb"), "a b");
    } finally {
        await jobs.dispose();
    }
});

test("assembled SVG is self-contained, safe and deterministic", async () => {
    const registry = loadIconRegistry();
    const jobs = new RenderJobs();
    try {
        const graph = buildProofGraph(registry, { kind: "Deployment", name: "checkout" });
        const one = assembleSvg(await jobs.render(graph.dot, graph.images), registry);
        const two = assembleSvg(await jobs.render(graph.dot, graph.images), registry);
        assert.equal(one, two, "same input gives identical bytes");
        assert.deepEqual(findSvgProblems(one), []);
        assert.match(one, /^<svg\b/);
        assert.match(one, /<symbol id="hc-icon-deployment" viewBox="[0-9. ]+">/);
        assert.match(one, /<use href="#hc-icon-deployment"/);
        assert.doesNotMatch(one, /icon:/);
    } finally {
        await jobs.dispose();
    }
});

test("unknown kinds fall back to the generic icon", async () => {
    const registry = loadIconRegistry();
    const jobs = new RenderJobs();
    try {
        const graph = buildProofGraph(registry, { kind: "WidgetThing", name: "w" });
        const svg = assembleSvg(await jobs.render(graph.dot, graph.images), registry);
        assert.match(svg, /<use href="#hc-icon-generic"/);
        assert.ok(svgTexts(svg).includes("WidgetThing"));
    } finally {
        await jobs.dispose();
    }
});

test("safety checks reject unsafe SVG constructs", () => {
    const bad = [
        "<svg><script>x</script></svg>",
        '<svg><rect onload="x"/></svg>',
        '<svg><use href="https://example.com/a.svg#i"/></svg>',
        "<svg><foreignObject/></svg>",
        '<svg><image xlink:href="icon:Deployment"/></svg>',
        '<svg><rect style="fill:url(http://x)"/></svg>',
    ];
    for (const svg of bad) assert.notDeepEqual(findSvgProblems(svg), [], svg);
});

test("a layout that exceeds the time limit is stopped", async () => {
    const jobs = new RenderJobs({ timeoutMs: 1 });
    try {
        await assert.rejects(jobs.render("digraph { a -> b }"), (err) => err.code === "RENDER_LIMIT");
        assert.equal(jobs.workerRunning, false);
        assert.equal(jobs.activeJobs, 0);
    } finally {
        await jobs.dispose();
    }
});

test("missing renderer assets give an actionable error and the canvas still opens", async () => {
    const empty = mkdtempSync(join(tmpdir(), "helm-arch-noassets-"));
    try {
        const check = checkRendererAssets({ resolveFrom: pathToFileURL(join(empty, "x.mjs")).href });
        assert.equal(check.ok, false);
        assert.equal(check.code, "RENDERER_ASSETS_MISSING");
        assert.match(check.hint, /npm ci/);

        const c = newCanvas({ rendererCheck: check });
        const { id, url, status } = await openCanvas(c);
        assert.equal(status, "Renderer assets missing");
        const state = JSON.parse((await get(url + "state.json")).body);
        assert.equal(state.error.code, "RENDERER_ASSETS_MISSING");
        const res = await submit(c, id);
        assert.equal(res.code, "RENDERER_ASSETS_MISSING");
        assert.equal(res.revision, 0);
    } finally {
        rmSync(empty, { recursive: true, force: true });
    }
});

test("the real renderer assets are present", () => {
    const check = checkRendererAssets();
    assert.equal(check.ok, true);
    assert.equal(check.vizVersion, "3.31.0");
});
