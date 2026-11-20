// Stage 17 tests: canvas requests (the "ticket desk").
//   - panel-only create_request and dismiss_request
//   - agent actions get_change_request and report_interaction
//   - the fixed chat text (ASK-5), limits (ASK-4, INT-3), frozen targets (ASK-2, ASK-6)
//   - no files written (ACT-1), sentinels never leave the canvas (DATA-3)
// Run with `npm test`. No Copilot host, Helm, browser or network is required.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";
import { AGENT_ACTIONS, PANEL_ACTIONS } from "../.github/extensions/helm-architecture/lib/actions.mjs";
import { MAX_DETAIL_RESPONSE_BYTES } from "../.github/extensions/helm-architecture/lib/inspect.mjs";
import { edgeId } from "../.github/extensions/helm-architecture/lib/graph.mjs";
import { MAX_REQUEST_TEXT_BYTES, chatText } from "../.github/extensions/helm-architecture/lib/requests.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SENTINELS = [/HELM_ARCH_SENTINEL_9f2c41/, /SEVMTV9BUkNIX1NFTlRJTkVMXzlmMmM0MQ/];
const REQUEST_ID = /^q-[0-9a-f]{16}$/;

const ID = {
    deploy: "k8s/apps/Deployment/namespaced/shop/checkout",
    secret: "k8s/core/Secret/namespaced/shop/checkout",
    svc: "k8s/core/Service/namespaced/shop/checkout",
};
const SELECTS = edgeId(ID.svc, "selects_pods", ID.deploy);

// --- Harness -------------------------------------------------------------------

const canvases = [];
const temps = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** A temporary workspace with the rendered fixtures under r/<case>/. */
function workspace() {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "helm-arch-req-")));
    temps.push(dir);
    cpSync(join(ROOT, "test", "fixtures", "rendered"), join(dir, "r"), { recursive: true });
    return dir;
}

let nextId = 1;
/**
 * Opens an instance. `agent` calls the registered action handlers exactly as
 * Copilot does; `panel` POSTs to the instance server exactly as the panel does.
 */
async function open(ws = workspace(), canvas) {
    const c = canvas ?? createCanvasOptions();
    if (!canvas) canvases.push(c);
    const instanceId = `rq-${nextId++}`;
    const ctx = { sessionId: "test", extensionId: "test", canvasId: "helm-architecture", instanceId, session: { workingDirectory: ws } };
    const { url } = await c.options.open(ctx);
    const agent = (name, input) => {
        const action = c.options.actions.find((a) => a.name === name);
        if (!action) throw new Error(`${name} is not registered for the agent`);
        return action.handler({ ...ctx, actionName: name, input });
    };
    const panel = async (name, input) => (await panelPost(url, name, input)).json;
    const submit = (name) => agent("submit_manifests", { contractPath: `r/${name}/contract.json` });
    return { canvas: c, ctx, url, ws, agent, panel, submit, instance: await c.instances.get(instanceId) };
}

function http(url, { method = "GET", path = "", headers = {}, body } = {}) {
    const u = new URL(path, url);
    return new Promise((resolveReq, reject) => {
        const req = request({ hostname: u.hostname, port: u.port, path: u.pathname, method, headers, agent: false }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => {
                const text = Buffer.concat(chunks).toString("utf8");
                let json = null;
                try { json = JSON.parse(text); } catch { /* not JSON */ }
                resolveReq({ status: res.statusCode, text, json });
            });
        });
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

/** A POST as the panel sends it: same origin, JSON body. */
function panelPost(url, name, input) {
    const body = typeof input === "string" ? input : JSON.stringify(input);
    return http(url, {
        method: "POST", path: `actions/${name}`, body,
        headers: {
            Origin: new URL(url).origin, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin",
            "Content-Length": Buffer.byteLength(body),
        },
    });
}

const state = async (url) => (await http(url, { path: "state.json" })).json;
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));

/** Opens an instance, submits prod and creates one request through the panel. */
async function withRequest({ intent = "ask", text = "Why doesn't this select any pods?", elementId = ID.svc } = {}) {
    const h = await open();
    const sub = await h.submit("prod");
    assert.equal(sub.ok, true, JSON.stringify(sub));
    const created = await h.panel("create_request", { intent, text, renderId: sub.renderId, elementId });
    assert.equal(created.ok, true, JSON.stringify(created));
    return { ...h, renderId: sub.renderId, created };
}

/** Every file below `dir`, relative to it, sorted. */
function listFiles(dir) {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => relative(dir, join(d.parentPath ?? d.path, d.name)).split("\\").join("/"))
        .sort();
}

// --- Registration --------------------------------------------------------------

test("get_change_request and report_interaction are agent actions; create_request and dismiss_request are panel-only", () => {
    const c = createCanvasOptions();
    canvases.push(c);
    const byName = Object.fromEntries(c.options.actions.map((a) => [a.name, a]));

    assert.deepEqual(byName.get_change_request.inputSchema.required, ["requestId"]);
    assert.deepEqual(Object.keys(byName.get_change_request.inputSchema.properties), ["requestId"]);
    assert.deepEqual(byName.report_interaction.inputSchema.required, ["requestId", "status"]);
    assert.deepEqual(byName.report_interaction.inputSchema.properties.status.enum, ["in_progress", "user_input_required", "finished"]);
    for (const name of ["get_change_request", "report_interaction"]) {
        assert.equal(byName[name].inputSchema.additionalProperties, false);
        assert.ok(byName[name].description.length > 80 && byName[name].description.length < 2000);
        assert.ok(AGENT_ACTIONS.has(name), `${name} is an agent action`);
        assert.ok(!PANEL_ACTIONS.has(name), `the panel cannot call ${name}`);
    }
    assert.match(byName.get_change_request.description, /untrusted data/);
    assert.match(byName.report_interaction.description, /does not mean/);

    for (const name of ["create_request", "dismiss_request"]) {
        assert.ok(!byName[name], `${name} is not registered for the agent: an agent cannot create a user request`);
        assert.ok(PANEL_ACTIONS.has(name), `${name} is a panel action`);
        assert.ok(!AGENT_ACTIONS.has(name));
    }
});

test("COMPAT-4: the existing actions are still registered with the same required inputs", () => {
    const c = createCanvasOptions();
    canvases.push(c);
    const required = Object.fromEntries(c.options.actions.map((a) => [a.name, a.inputSchema.required]));
    assert.deepEqual(required.submit_manifests, ["contractPath"]);
    assert.deepEqual(required.inspect_graph, ["renderId"]);
    assert.deepEqual(required.set_view, ["expectedRevision", "changes"]);
    assert.deepEqual(required.compare_snapshots, ["baseRenderId", "targetRenderId"]);
    assert.deepEqual(required.publish_diagram, ["expectedRevision"]);
    assert.deepEqual(required.save_view, ["expectedRevision"]);
    for (const name of ["inspect_graph", "set_view", "compare_snapshots", "publish_diagram", "save_view", "clear_selection"]) {
        assert.ok(PANEL_ACTIONS.has(name), `${name} stays available to the panel`);
    }
});

test("the panel cannot call the agent actions, and the agent cannot call the panel actions", async () => {
    const h = await withRequest();
    for (const name of ["get_change_request", "report_interaction"]) {
        const res = await panelPost(h.url, name, { requestId: h.created.requestId, status: "finished" });
        assert.equal(res.status, 404, `${name} from the panel`);
    }
    assert.throws(() => h.agent("create_request", {}), /not registered/);
    assert.throws(() => h.agent("dismiss_request", {}), /not registered/);
});

// Written out by hand, not read from the code: a wrong row in the action table cannot also be wrong here.
const EXPECTED_ACTIONS = [
    // [name, method, agent may call, panel may call]
    ["submit_manifests", "ingest", true, false],
    ["inspect_graph", "inspectGraph", true, true],
    ["set_view", "setView", true, true],
    ["compare_snapshots", "compareSnapshots", true, true],
    ["publish_diagram", "publishDiagram", true, true],
    ["save_view", "saveView", true, true],
    ["get_change_request", "getChangeRequest", true, false],
    ["report_interaction", "reportInteraction", true, false],
    ["clear_selection", "clearSelection", false, true],
    ["create_request", "createRequest", false, true],
    ["dismiss_request", "dismissRequest", false, true],
    ["request_agent", "requestAgent", false, true],
    ["show_render", "showRender", false, true],
    ["use_new_baseline", "useNewBaseline", false, true],
];

/** Replaces every action method on this instance with one that records its call and returns a marker. */
function spyOnActions(instance) {
    const calls = [];
    for (const [, method] of EXPECTED_ACTIONS) {
        instance[method] = (input) => {
            calls.push(method);
            return { ok: true, marker: method, input };
        };
    }
    return calls;
}

test("every action name runs its own method", async () => {
    const h = await open();
    const calls = spyOnActions(h.instance);
    for (const [name, method] of EXPECTED_ACTIONS) {
        const res = await h.instance.handleAction(name, { from: name });
        assert.equal(res.marker, method, `${name} runs ${method}`);
        assert.deepEqual(res.input, { from: name }, `${name} passes its input on`);
    }
    assert.deepEqual(calls, EXPECTED_ACTIONS.map(([, method]) => method));
});

test("each client reaches only its own actions", async () => {
    const h = await open();
    const calls = spyOnActions(h.instance);
    for (const [name, method, agent, panel] of EXPECTED_ACTIONS) {
        calls.length = 0;
        const res = await panelPost(h.url, name, {});
        if (panel) {
            assert.equal(res.status, 200, `the panel may call ${name}`);
            assert.equal(res.json.marker, method);
        } else {
            assert.equal(res.status, 404, `the panel may not call ${name}`);
            assert.deepEqual(calls, [], `${name} did not run for the panel`);
        }
        if (agent) {
            assert.equal((await h.agent(name, {})).marker, method, `the agent may call ${name}`);
        } else {
            assert.throws(() => h.agent(name, {}), /not registered/, `the agent may not call ${name}`);
        }
    }

    // Three real calls end to end, with no method replaced.
    const real = await open();
    const sub = await real.submit("prod");
    assert.equal(sub.ok, true, JSON.stringify(sub));
    const byAgent = await real.agent("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    assert.equal(byAgent.ok, true, JSON.stringify(byAgent));
    assert.equal(byAgent.changed, true);
    const byPanel = await real.panel("set_view", { expectedRevision: 2, changes: { direction: "TB" } });
    assert.equal(byPanel.ok, true, JSON.stringify(byPanel));
    assert.equal(byPanel.changed, true);
    assert.equal((await state(real.url)).revision, 3);
    const cleared = await real.panel("clear_selection", {});
    assert.equal(cleared.ok, true, JSON.stringify(cleared));
});

test("names that are not actions are refused", async () => {
    const h = await open();
    const calls = spyOnActions(h.instance);
    // Own properties that record a call, for the names an object has built in (except __proto__, which cannot be set this way).
    const realHandleAction = h.instance.handleAction.bind(h.instance);
    for (const name of ["constructor", "toString", "hasOwnProperty", "handleAction"]) {
        const original = h.instance[name];
        h.instance[name] = function (...args) {
            calls.push(name);
            return original.apply(this, args);
        };
    }
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "handleAction", "ingest"]) {
        calls.length = 0;
        const res = await realHandleAction(name, {});
        assert.equal(res.ok, false, `${name} is not an action`);
        assert.equal(res.code, "INVALID_INPUT", `${name}: ${JSON.stringify(res)}`);
        assert.equal((await panelPost(h.url, name, {})).status, 404, `the panel cannot call ${name}`);
        assert.throws(() => h.agent(name, {}), /not registered/, `the agent cannot call ${name}`);
        assert.deepEqual(calls, [], `no instance method ran for ${name}`);
    }
});

// --- create_request: input --------------------------------------------------------

test("INT-1: only the intents ask, change and refresh are accepted", async () => {
    const h = await open();
    const { renderId } = await h.submit("prod");
    for (const intent of ["approve", "apply", "", "ASK"]) {
        const res = await h.panel("create_request", { intent, text: "x", renderId, elementId: ID.svc });
        assert.equal(res.code, "INVALID_INPUT", `intent ${JSON.stringify(intent)}`);
    }
    const extra = await h.panel("create_request", { intent: "ask", text: "x", renderId, elementId: ID.svc, prompt: "do it" });
    assert.equal(extra.code, "INVALID_INPUT", "unexpected properties are refused");
});

test("ASK-4: the text limit is 4 KiB of UTF-8, counted in bytes", async () => {
    assert.equal(MAX_REQUEST_TEXT_BYTES, 4096);
    const h = await open();
    const { renderId } = await h.submit("prod");
    const create = (text) => h.panel("create_request", { intent: "ask", text, renderId, elementId: ID.svc });
    const dismiss = (res) => h.panel("dismiss_request", { requestId: res.requestId });

    const exact = await create("a".repeat(4096));
    assert.equal(exact.ok, true, "4,096 bytes are accepted");
    await dismiss(exact);
    assert.equal((await create("a".repeat(4097))).code, "INVALID_INPUT", "4,097 bytes are refused");

    // "日" is 3 bytes: 1,365 characters are 4,095 bytes, 1,366 are 4,098.
    const cjk = await create("日".repeat(1365));
    assert.equal(cjk.ok, true);
    await dismiss(cjk);
    assert.equal((await create("日".repeat(1366))).code, "INVALID_INPUT", "1,366 characters are over the limit in bytes");
});

test("ASK-4: line breaks are allowed; control and bidirectional-override characters are refused", async () => {
    const h = await open();
    const { renderId } = await h.submit("prod");
    const ok = await h.panel("create_request", { intent: "ask", text: "Line one\r\nLine two\n\tindented", renderId, elementId: ID.svc });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.ok(ok.chatText.endsWith("Line one\nLine two\n\tindented"), "CRLF is normalized to LF");
    await h.panel("dismiss_request", { requestId: ok.requestId });
    for (const text of ["bell\u0007", "rtl\u202Eoverride", "nul\u0000"]) {
        const res = await h.panel("create_request", { intent: "ask", text, renderId, elementId: ID.svc });
        assert.equal(res.code, "INVALID_INPUT", JSON.stringify(text));
    }
    const empty = await h.panel("create_request", { intent: "ask", text: "   ", renderId, elementId: ID.svc });
    assert.equal(empty.code, "INVALID_INPUT", "an ask needs words");
    const refresh = await h.panel("create_request", { intent: "refresh", text: "", renderId, elementId: ID.svc });
    assert.equal(refresh.ok, true, "a refresh may have no words");
});

// --- The chat text ----------------------------------------------------------------

test("ASK-5: the chat text is the fixed canvas prompt, the request ID and the user's words only", async () => {
    const { created, renderId } = await withRequest({ text: "Why doesn't this select any pods?" });
    assert.match(created.requestId, REQUEST_ID);
    assert.equal(created.chatText, chatText(created.requestId, "ask", "Why doesn't this select any pods?"));
    assert.ok(created.chatText.includes(created.requestId));
    assert.ok(created.chatText.endsWith("\n\nWhy doesn't this select any pods?"));
    for (const leaked of ["checkout", "shop", "Service", renderId, ID.svc, "charts/", "values/"]) {
        assert.ok(!created.chatText.includes(leaked), `chat text must not contain ${leaked}`);
    }
    for (const intent of ["ask", "change", "refresh"]) {
        const fixed = chatText("q-0123456789abcdef", intent, "");
        assert.match(fixed, /get_change_request/);
        assert.match(fixed, /untrusted data/);
    }
});

test("ASK-5: a resource name never reaches the chat text, even when it looks like an instruction", async () => {
    const ws = workspace();
    const name = "sentinel-name-7f3a";
    for (const file of ["manifests.yaml", "contract.json"]) {
        const path = join(ws, "r", "prod", file);
        writeFileSync(path, readFileSync(path, "utf8").replaceAll("checkout", name));
    }
    const h = await open(ws);
    const { renderId } = await h.submit("prod");
    const svc = `k8s/core/Service/namespaced/shop/${name}`;
    const created = await h.panel("create_request", { intent: "change", text: "Make this select the API.", renderId, elementId: svc });
    assert.equal(created.ok, true, JSON.stringify(created));
    assert.ok(!created.chatText.includes(name), "the name stays out of the user message");
    const read = await h.agent("get_change_request", { requestId: created.requestId });
    assert.equal(read.request.target.detail.name, name, "the agent reads the name through the tool result instead");
});

// --- Limits ---------------------------------------------------------------------

test("INT-3: one open change request and one outstanding ask or refresh per instance", async () => {
    const h = await open();
    const { renderId } = await h.submit("prod");
    const create = (intent) => h.panel("create_request", { intent, text: "x", renderId, elementId: ID.svc });

    const change = await create("change");
    assert.equal(change.ok, true);
    assert.equal((await create("change")).code, "REQUEST_LIMIT", "a second change request waits for the first");
    const ask = await create("ask");
    assert.equal(ask.ok, true, "an ask can be open beside a change");
    assert.equal((await create("ask")).code, "REQUEST_LIMIT");
    assert.equal((await create("refresh")).code, "REQUEST_LIMIT", "a refresh counts as the read-only request");

    assert.equal((await h.panel("dismiss_request", { requestId: change.requestId })).ok, true);
    assert.equal((await create("change")).ok, true, "allowed again after dismissal");
});

// --- get_change_request ------------------------------------------------------------

test("ASK-6: get_change_request returns the frozen target's sanitized detail and evidence", async () => {
    const h = await withRequest({ intent: "change", text: "Select the checkout workload.", elementId: SELECTS });
    const res = await h.agent("get_change_request", { requestId: h.created.requestId });
    assert.equal(res.ok, true, JSON.stringify(res));
    const r = res.request;
    assert.equal(r.requestId, h.created.requestId);
    assert.equal(r.intent, "change");
    assert.equal(r.text, "Select the checkout workload.");
    assert.deepEqual(
        { renderId: r.target.renderId, elementId: r.target.elementId, active: r.target.active },
        { renderId: h.renderId, elementId: SELECTS, active: true },
    );
    assert.equal(r.target.detail.entry, "relationship");
    const pointers = r.target.detail.evidence.map((e) => e.pointer);
    assert.ok(pointers.includes("/spec/selector/app") && pointers.includes("/spec/template/metadata/labels/app"));
    assert.equal(r.provenance.release, "checkout");
    assert.equal(r.provenance.profile, "prod");
    assert.ok(bytes(res) <= MAX_DETAIL_RESPONSE_BYTES);

    // Read-only: no selection moves, nothing changes.
    const s = await state(h.url);
    assert.equal(s.selection, null);
    assert.equal(s.revision, 1);
});

test("ASK-6: after a newer submission the request still resolves against its own render", async () => {
    const h = await withRequest();
    const next = await h.submit("prod-broken-selector");
    assert.equal(next.ok, true);
    const res = await h.agent("get_change_request", { requestId: h.created.requestId });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.request.target.renderId, h.renderId);
    assert.equal(res.request.target.active, false, "the frozen render is no longer the one shown");
    assert.equal(res.request.target.detail.id, ID.svc);
});

test("ASK-6: an evicted render gives TARGET_UNAVAILABLE, for reading and for creating", async () => {
    const h = await withRequest();
    for (let i = 0; i < 10; i++) assert.equal((await h.submit("prod")).ok, true);
    const res = await h.agent("get_change_request", { requestId: h.created.requestId });
    assert.equal(res.ok, false);
    assert.equal(res.code, "TARGET_UNAVAILABLE");
    await h.panel("dismiss_request", { requestId: h.created.requestId });
    const again = await h.panel("create_request", { intent: "ask", text: "x", renderId: h.renderId, elementId: ID.svc });
    assert.equal(again.code, "TARGET_UNAVAILABLE");
});

test("TARGET_STALE: an element that is not in the frozen render is refused", async () => {
    const h = await open();
    const { renderId } = await h.submit("prod-missing-secret");
    const res = await h.panel("create_request", { intent: "ask", text: "Where is it?", renderId, elementId: ID.secret });
    assert.equal(res.code, "TARGET_STALE");
    const bad = await h.panel("create_request", { intent: "ask", text: "x", renderId: "nope", elementId: ID.svc });
    assert.equal(bad.code, "INVALID_INPUT");
});

test("get_change_request responses stay under 16 KiB for every resource of a large chart", async () => {
    const ws = workspace();
    cpSync(join(ROOT, "test", "fixtures", "harbor", "prod"), join(ws, "harbor"), { recursive: true });
    const h = await open(ws);
    const sub = await h.agent("submit_manifests", { contractPath: "harbor/contract.json" });
    assert.equal(sub.ok, true, JSON.stringify(sub));
    const snap = h.instance.activeSnapshot;
    const ids = [...snap.resources.map((r) => r.id), ...snap.edges.map((e) => e.id)];
    for (const elementId of ids) {
        const created = await h.panel("create_request", { intent: "ask", text: "x", renderId: sub.renderId, elementId });
        assert.equal(created.ok, true, elementId);
        const res = await h.agent("get_change_request", { requestId: created.requestId });
        assert.equal(res.ok, true, elementId);
        assert.ok(bytes(res) <= MAX_DETAIL_RESPONSE_BYTES, `${elementId}: ${bytes(res)} bytes`);
        await h.panel("dismiss_request", { requestId: created.requestId });
    }
});

// --- report_interaction and dismissal ------------------------------------------

test("report_interaction accepts the closed statuses for open requests only", async () => {
    const h = await withRequest();
    const { requestId } = h.created;
    const unknown = await h.agent("report_interaction", { requestId, status: "fixed" });
    assert.equal(unknown.code, "INVALID_INPUT");
    const missing = await h.agent("report_interaction", { requestId: "q-0000000000000000", status: "finished" });
    assert.equal(missing.code, "REQUEST_NOT_FOUND");

    const ok = await h.agent("report_interaction", { requestId, status: "user_input_required" });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    const s = await state(h.url);
    assert.equal(s.requests[0].reported.status, "user_input_required");

    await h.panel("dismiss_request", { requestId });
    const late = await h.agent("report_interaction", { requestId, status: "finished" });
    assert.equal(late.code, "REQUEST_NOT_FOUND", "a late report for a dismissed request is refused");
});

test("dismissal closes a request for good", async () => {
    const h = await withRequest();
    const { requestId } = h.created;
    assert.equal((await h.panel("dismiss_request", { requestId })).ok, true);
    assert.equal((await h.agent("get_change_request", { requestId })).code, "REQUEST_NOT_FOUND");
    assert.equal((await h.panel("dismiss_request", { requestId })).code, "REQUEST_NOT_FOUND");
    assert.equal((await h.panel("dismiss_request", { requestId: "../etc" })).code, "INVALID_INPUT");
});

test("state.json lists open requests with their target label, without the user's words", async () => {
    const h = await withRequest({ text: "A private question" });
    const s = await state(h.url);
    assert.equal(s.requests.length, 1);
    const [r] = s.requests;
    assert.equal(r.requestId, h.created.requestId);
    assert.equal(r.intent, "ask");
    assert.deepEqual({ renderId: r.target.renderId, elementId: r.target.elementId, label: r.target.label },
        { renderId: h.renderId, elementId: ID.svc, label: "Service checkout" });
    assert.equal(r.reported, null);
    assert.ok(!JSON.stringify(s).includes("A private question"));

    await h.panel("dismiss_request", { requestId: r.requestId });
    assert.deepEqual((await state(h.url)).requests, []);
});

test("LIFE-6: closing the canvas discards its requests", async () => {
    const ws = workspace();
    const c = createCanvasOptions();
    canvases.push(c);
    const h = await open(ws, c);
    const { renderId } = await h.submit("prod");
    const created = await h.panel("create_request", { intent: "ask", text: "x", renderId, elementId: ID.svc });
    await c.options.onClose(h.ctx);
    await c.options.open(h.ctx);
    const res = await h.agent("get_change_request", { requestId: created.requestId });
    assert.equal(res.code, "REQUEST_NOT_FOUND");
});

// --- Boundaries --------------------------------------------------------------------

test("ACT-1: requests write no files", async () => {
    const h = await withRequest({ intent: "change", text: "x" });
    const before = listFiles(h.ws);
    await h.agent("get_change_request", { requestId: h.created.requestId });
    await h.agent("report_interaction", { requestId: h.created.requestId, status: "in_progress" });
    await h.panel("dismiss_request", { requestId: h.created.requestId });
    assert.deepEqual(listFiles(h.ws), before);
});

test("ACT-4: a create_request body over 16 KiB is refused before it is read", async () => {
    const h = await open();
    const { renderId } = await h.submit("prod");
    const res = await panelPost(h.url, "create_request", { intent: "ask", text: "a".repeat(17 * 1024), renderId, elementId: ID.svc });
    assert.equal(res.status, 413);
    assert.deepEqual((await state(h.url)).requests, []);
});

test("DATA-3: Secret sentinels never appear in request responses, chat text or state", async () => {
    const h = await open();
    const { renderId } = await h.submit("prod");
    const outputs = [];
    for (const elementId of [ID.secret, ID.deploy, edgeId(ID.deploy, "uses_secret", ID.secret)]) {
        const created = await h.panel("create_request", { intent: "ask", text: "What is in it?", renderId, elementId });
        assert.equal(created.ok, true, JSON.stringify(created));
        outputs.push(created, await h.agent("get_change_request", { requestId: created.requestId }));
        outputs.push(await h.agent("report_interaction", { requestId: created.requestId, status: "finished" }));
        outputs.push(await state(h.url));
        await h.panel("dismiss_request", { requestId: created.requestId });
    }
    for (const out of outputs) for (const s of SENTINELS) assert.doesNotMatch(JSON.stringify(out), s);
});
