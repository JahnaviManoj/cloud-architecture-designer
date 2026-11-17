// Stage 19 tests: sending a canvas request straight to Copilot chat.
//   - the session sits behind an adapter; only code passes a session in (SEC-6)
//   - send states: sending, queued, sent, failed, delivery_unknown (ASK-7, D12)
//   - events only count for our own message ID; subagent events are ignored
//   - never resent automatically; at most 10 sends a minute, shared (SEC-8, D11)
//   - the prompt is exactly the fixed chat text (ASK-5); no authorization claims (SEC-3)
// A FakeSession stands in for Copilot. Run with `npm test`.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";
import { PANEL_ACTIONS } from "../.github/extensions/helm-architecture/lib/instance.mjs";
import { chatText } from "../.github/extensions/helm-architecture/lib/requests.mjs";
import { createSessionAdapter } from "../.github/extensions/helm-architecture/lib/session-adapter.mjs";
import { FakeSession } from "./fake-session.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SVC = "k8s/core/Service/namespaced/shop/checkout";

// --- Harness -------------------------------------------------------------------

const canvases = [];
const temps = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function workspace() {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "helm-arch-send-")));
    temps.push(dir);
    cpSync(join(ROOT, "test", "fixtures", "rendered"), join(dir, "r"), { recursive: true });
    return dir;
}

/** Canvas options with an optional session and a settable clock for the rate limit. */
function canvasWith({ session, sendTimeoutMs } = {}) {
    let clock = 1_000_000;
    const c = createCanvasOptions({ ...(session ? { session } : {}), sendClock: () => clock, ...(sendTimeoutMs ? { sendTimeoutMs } : {}) });
    canvases.push(c);
    return { c, advance: (ms) => { clock += ms; } };
}

let nextId = 1;
/** Opens an instance on `c`, submits prod and returns panel-style helpers. */
async function open(c) {
    const instanceId = `sa-${nextId++}`;
    await c.options.open({ instanceId, session: { workingDirectory: workspace() } });
    const instance = await c.instances.get(instanceId);
    const sub = await instance.handleAction("submit_manifests", { contractPath: "r/prod/contract.json" });
    assert.equal(sub.ok, true, JSON.stringify(sub));
    const panel = (name, input) => instance.handleAction(name, input);
    const create = async (text = "Why?", intent = "ask") => {
        const res = await panel("create_request", { intent, text, renderId: sub.renderId, elementId: SVC });
        assert.equal(res.ok, true, JSON.stringify(res));
        return res;
    };
    const delivery = (requestId) => instance.snapshot().requests.find((r) => r.requestId === requestId)?.delivery ?? null;
    return { instance, panel, create, delivery, renderId: sub.renderId };
}

/** Waits for `check` to return true, failing after about 2 seconds. */
async function until(check, what = "condition") {
    for (let i = 0; i < 200; i++) {
        if (check()) return;
        await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`timed out waiting for ${what}`);
}

const stateOf = (h, id) => h.delivery(id)?.state;

// --- Availability and wiring -----------------------------------------------------

test("request_agent is panel-only and not registered for the agent", () => {
    const { c } = canvasWith();
    assert.ok(PANEL_ACTIONS.has("request_agent"));
    assert.ok(!c.options.actions.some((a) => a.name === "request_agent"), "an agent cannot send a user message");
});

test("SEC-5: without a session, nothing is sent and copying still works", async () => {
    const { c } = canvasWith();
    const h = await open(c);
    assert.equal(h.instance.snapshot().directSend.available, false);
    const created = await h.create();
    assert.ok(created.chatText, "the copy fallback still gets its chat text");
    const res = await h.panel("request_agent", { requestId: created.requestId });
    assert.equal(res.code, "DIRECT_SEND_UNAVAILABLE");
});

test("SEC-4: a session without send() and on() makes direct send unavailable", async () => {
    assert.equal(createSessionAdapter({}), null);
    assert.equal(createSessionAdapter({ send: async () => "m-1" }), null);
    assert.equal(createSessionAdapter(null), null);
    const { c } = canvasWith({ session: { send: async () => "m-1" } });
    const h = await open(c);
    assert.equal(h.instance.snapshot().directSend.available, false);
});

test("SEC-6: environment variables can never turn sending on", async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { HELM_ARCH_DIRECT_SEND: "1", COPILOT_SESSION: "fake", DIRECT_SEND: "true" });
    try {
        const { c } = canvasWith();
        const h = await open(c);
        assert.equal(h.instance.snapshot().directSend.available, false);
        const created = await h.create();
        assert.equal((await h.panel("request_agent", { requestId: created.requestId })).code, "DIRECT_SEND_UNAVAILABLE");
    } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    }
});

// --- Send states -------------------------------------------------------------------

test("ASK-5: the prompt sent is exactly the fixed chat text, queued with mode enqueue", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    assert.equal(h.instance.snapshot().directSend.available, true);
    const created = await h.create("Why doesn't this select any pods?");
    const res = await h.panel("request_agent", { requestId: created.requestId });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(fake.sent, [{ prompt: chatText(created.requestId, "ask", "Why doesn't this select any pods?"), mode: "enqueue" }]);
    assert.equal(fake.sent[0].prompt, created.chatText);
});

test("D12: a returned message ID means queued; Copilot's user.message for it means sent", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    const { requestId } = await h.create();
    await h.panel("request_agent", { requestId });
    await until(() => stateOf(h, requestId) === "queued", "queued");

    fake.emit("user.message", { messageId: "m-somebody-else" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(stateOf(h, requestId), "queued", "another message being picked up changes nothing");

    fake.emit("user.message", { messageId: fake.lastMessageId });
    await until(() => stateOf(h, requestId) === "sent", "sent");
});

test("an assistant reply to our message also proves it was picked up", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    const { requestId } = await h.create();
    await h.panel("request_agent", { requestId });
    await until(() => stateOf(h, requestId) === "queued");
    fake.emit("assistant.message", { originatingMessageId: "m-other" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(stateOf(h, requestId), "queued");
    fake.emit("assistant.message", { originatingMessageId: fake.lastMessageId });
    await until(() => stateOf(h, requestId) === "sent");
});

test("events that arrive before send() returns its ID are not lost", async () => {
    const fake = new FakeSession();
    let release;
    fake.send = async ({ prompt, mode }) => {
        fake.sent.push({ prompt, mode });
        await new Promise((r) => { release = r; });
        return "m-early";
    };
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    const { requestId } = await h.create();
    await h.panel("request_agent", { requestId });
    assert.equal(stateOf(h, requestId), "sending");
    fake.emit("user.message", { messageId: "m-early" });
    release();
    await until(() => stateOf(h, requestId) === "sent", "sent from the buffered event");
});

test("a send that throws is failed; a busy host says so; an explicit retry is allowed", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    const { requestId } = await h.create();

    fake.mode = "busy";
    await h.panel("request_agent", { requestId });
    await until(() => stateOf(h, requestId) === "failed");
    assert.equal(h.delivery(requestId).reason, "busy");

    fake.mode = "refuse";
    const again = await h.panel("request_agent", { requestId });
    assert.equal(again.ok, true, "the user may press Send again after a failure");
    await until(() => h.delivery(requestId)?.reason === "refused");
    assert.equal(fake.sent.length, 2);
});

test("no message ID means delivery unknown, and the request is never sent again", async () => {
    const fake = new FakeSession();
    fake.mode = "no-id";
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    const { requestId } = await h.create();
    await h.panel("request_agent", { requestId });
    await until(() => stateOf(h, requestId) === "delivery_unknown");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fake.sent.length, 1, "no automatic retry");
    const again = await h.panel("request_agent", { requestId });
    assert.equal(again.code, "ALREADY_SENT", "an unknown delivery is not resent, even on request");
    assert.equal(fake.sent.length, 1);
});

test("a send that never answers becomes delivery unknown after the timeout", async () => {
    const fake = new FakeSession();
    fake.mode = "hang";
    const { c } = canvasWith({ session: fake, sendTimeoutMs: 50 });
    const h = await open(c);
    const { requestId } = await h.create();
    await h.panel("request_agent", { requestId });
    assert.equal(stateOf(h, requestId), "sending");
    await until(() => stateOf(h, requestId) === "delivery_unknown");
    assert.equal(h.delivery(requestId).reason, "timeout");
});

test("Copilot asking for input during our turn is shown; other turns and subagents are ignored", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    const { requestId } = await h.create();
    await h.panel("request_agent", { requestId });
    await until(() => stateOf(h, requestId) === "queued");

    fake.emit("user_input.requested", {});
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(!h.delivery(requestId).attention, "a question in someone else's turn is not ours");

    fake.emit("user.message", { messageId: fake.lastMessageId });
    await until(() => stateOf(h, requestId) === "sent");
    fake.emit("user_input.requested", {}, { agentId: "sub-1" });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(!h.delivery(requestId).attention, "a subagent's question is ignored");

    fake.emit("user_input.requested", {});
    await until(() => h.delivery(requestId).attention === true, "attention");
    fake.emit("user_input.completed", {});
    await until(() => h.delivery(requestId).attention === false, "attention cleared");
    fake.emit("user_input.requested", {});
    await until(() => h.delivery(requestId).attention === true);
    fake.emit("session.idle", {});
    await until(() => h.delivery(requestId).attention === false, "the turn ended");
    assert.equal(stateOf(h, requestId), "sent", "an idle session does not change sent into anything else");
});

test("two canvases sharing one session only see their own message's events", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const a = await open(c);
    const b = await open(c);
    const ra = await a.create();
    const rb = await b.create();
    await a.panel("request_agent", { requestId: ra.requestId });
    const idA = fake.lastMessageId;
    await b.panel("request_agent", { requestId: rb.requestId });
    await until(() => stateOf(a, ra.requestId) === "queued" && stateOf(b, rb.requestId) === "queued");
    fake.emit("user.message", { messageId: idA });
    await until(() => stateOf(a, ra.requestId) === "sent");
    assert.equal(stateOf(b, rb.requestId), "queued");
});

test("a closed session leaves pending sends unknown; a new session starts clean", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    const { requestId } = await h.create();
    await h.panel("request_agent", { requestId });
    await until(() => stateOf(h, requestId) === "queued");

    fake.emit("session.shutdown", {});
    await until(() => stateOf(h, requestId) === "delivery_unknown");
    assert.equal(h.delivery(requestId).reason, "session_closed");
    assert.equal(h.instance.snapshot().directSend.available, false);

    const next = new FakeSession();
    c.attachSession(next);
    assert.equal(h.instance.snapshot().directSend.available, true);
    await h.panel("dismiss_request", { requestId });
    const second = await h.create("Again");
    await h.panel("request_agent", { requestId: second.requestId });
    assert.equal(next.sent.length, 1);
    assert.equal(fake.sent.length, 1, "nothing goes to the closed session");
});

// --- Limits and guards ---------------------------------------------------------------

test("SEC-8: the 11th send within a minute is refused; it is allowed again a minute later", async () => {
    const fake = new FakeSession();
    const { c, advance } = canvasWith({ session: fake });
    const h = await open(c);
    for (let i = 0; i < 10; i++) {
        const { requestId } = await h.create(`q${i}`);
        assert.equal((await h.panel("request_agent", { requestId })).ok, true, `send ${i + 1}`);
        await h.panel("dismiss_request", { requestId });
    }
    const { requestId } = await h.create("eleventh");
    const refused = await h.panel("request_agent", { requestId });
    assert.equal(refused.code, "RATE_LIMITED");
    assert.equal(fake.sent.length, 10);
    advance(60_000);
    assert.equal((await h.panel("request_agent", { requestId })).ok, true);
    assert.equal(fake.sent.length, 11);
});

test("D11: the limit is shared by every canvas panel of the extension", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const a = await open(c);
    const b = await open(c);
    const sendFrom = async (h, n) => {
        for (let i = 0; i < n; i++) {
            const { requestId } = await h.create(`x${i}`);
            const res = await h.panel("request_agent", { requestId });
            await h.panel("dismiss_request", { requestId });
            if (!res.ok) return res;
        }
        return { ok: true };
    };
    assert.equal((await sendFrom(a, 6)).ok, true);
    assert.equal((await sendFrom(b, 4)).ok, true);
    assert.equal((await sendFrom(b, 1)).code, "RATE_LIMITED", "the 11th, from either panel, is refused");
});

test("request_agent refuses dismissed requests and evicted targets without sending", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    const first = await h.create();
    await h.panel("dismiss_request", { requestId: first.requestId });
    assert.equal((await h.panel("request_agent", { requestId: first.requestId })).code, "REQUEST_NOT_FOUND");

    const second = await h.create();
    for (let i = 0; i < 10; i++) await h.instance.handleAction("submit_manifests", { contractPath: "r/prod/contract.json" });
    assert.equal((await h.panel("request_agent", { requestId: second.requestId })).code, "TARGET_UNAVAILABLE");
    assert.equal(fake.sent.length, 0);
});

test("SEC-3: no response or state claims that anyone authorized anything", async () => {
    const fake = new FakeSession();
    const { c } = canvasWith({ session: fake });
    const h = await open(c);
    const outputs = [];
    const created = await h.create("Please change it", "change");
    outputs.push(created, await h.panel("request_agent", { requestId: created.requestId }));
    fake.emit("user.message", { messageId: fake.lastMessageId });
    await until(() => stateOf(h, created.requestId) === "sent");
    outputs.push(h.instance.snapshot());
    for (const out of outputs) assert.doesNotMatch(JSON.stringify(out), /authori[sz]ed|approved/i);
});
