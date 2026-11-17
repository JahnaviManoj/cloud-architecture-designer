// Stage 16 tests: the Playwright test harness (scripts/harness.mjs), the
// test-only stand-in for the Copilot host. It must only answer requests that
// carry its token and the exact loopback Host, because it can open canvases
// and call every action on them.
// Run with `npm test`. No Copilot host, Helm, browser or network is required.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HARNESS = resolve(ROOT, "scripts", "harness.mjs");
const TOKEN = randomBytes(24).toString("hex");

let child;
let port;

/** A port that was free a moment ago. */
function freePort() {
    return new Promise((resolvePort, reject) => {
        const probe = createServer();
        probe.once("error", reject);
        probe.listen(0, "127.0.0.1", () => {
            const { port: p } = probe.address();
            probe.close(() => resolvePort(p));
        });
    });
}

/**
 * One HTTP request to the harness. node:http (not fetch) so a test can send
 * any Host header. Resolves to { status, body } with body parsed as JSON.
 */
function call(method, path, { body, token = TOKEN, host } = {}) {
    return new Promise((resolveCall, reject) => {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const headers = { "Content-Type": "application/json" };
        if (token) headers["x-harness-token"] = token;
        if (host) headers.Host = host;
        const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => {
                const text = Buffer.concat(chunks).toString("utf8");
                let parsed = null;
                try {
                    parsed = JSON.parse(text);
                } catch {
                    parsed = text;
                }
                resolveCall({ status: res.statusCode, body: parsed });
            });
        });
        req.on("error", reject);
        req.end(payload);
    });
}

before(async () => {
    port = await freePort();
    child = spawn(process.execPath, [HARNESS], {
        cwd: ROOT,
        env: { ...process.env, HC_HARNESS_PORT: String(port), HC_HARNESS_TOKEN: TOKEN },
        stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (c) => (stderr += c));
    const exited = new Promise((_, reject) => child.once("exit", (code) => reject(new Error(`harness exited with ${code}: ${stderr}`))));
    // Poll /ready until the harness listens (or it exits first).
    const ready = (async () => {
        for (let i = 0; i < 100; i++) {
            try {
                const res = await call("GET", "/ready", { token: null });
                if (res.status === 200) return;
            } catch {
                // not listening yet
            }
            await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error(`harness did not become ready: ${stderr}`);
    })();
    await Promise.race([ready, exited]);
});

after(() => {
    child?.kill();
});

test("harness: /ready answers without a token", async () => {
    const res = await call("GET", "/ready", { token: null });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ready: true });
});

test("harness: requests without the token are refused", async () => {
    const res = await call("POST", "/open", { body: {}, token: null });
    assert.equal(res.status, 403);
    const wrong = await call("POST", "/open", { body: {}, token: "x".repeat(48) });
    assert.equal(wrong.status, 403);
});

test("harness: a request with the wrong Host header is refused, even with the token", async () => {
    const res = await call("POST", "/open", { body: {}, host: `localhost:${port}` });
    assert.equal(res.status, 403);
    const ready = await call("GET", "/ready", { token: null, host: `evil.example:${port}` });
    assert.equal(ready.status, 403);
});

test("harness: /open returns a tokenized panel URL, and /close closes it", async () => {
    const opened = await call("POST", "/open", { body: {} });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.match(opened.body.instanceId, /^harness-\d+$/);
    assert.match(opened.body.url, /^http:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{16,}\/$/);

    const action = await call("POST", "/action", { body: { instanceId: opened.body.instanceId, name: "inspect_graph", input: { renderId: "r-0000000000000000" } } });
    assert.equal(action.status, 200);
    assert.equal(action.body.ok, false, "nothing was submitted, so inspection fails with an envelope");

    const closed = await call("POST", "/close", { body: { instanceId: opened.body.instanceId } });
    assert.equal(closed.status, 200);
    assert.deepEqual(closed.body, { closed: true });
});

test("harness: an unknown action name is a 404", async () => {
    const opened = await call("POST", "/open", { body: {} });
    const res = await call("POST", "/action", { body: { instanceId: opened.body.instanceId, name: "no_such_action", input: {} } });
    assert.equal(res.status, 404);
    await call("POST", "/close", { body: { instanceId: opened.body.instanceId } });
});

test("harness: the session option only accepts none or fake, and the fake's mode is a closed set", async () => {
    const bogus = await call("POST", "/open", { body: { session: "real" } });
    assert.equal(bogus.status, 400);
    const mode = await call("POST", "/session/mode", { body: { mode: "explode" } });
    assert.equal(mode.status, 400);
    const opened = await call("POST", "/open", { body: { session: "fake" } });
    assert.equal(opened.status, 200);
    await call("POST", "/close", { body: { instanceId: opened.body.instanceId } });
});
