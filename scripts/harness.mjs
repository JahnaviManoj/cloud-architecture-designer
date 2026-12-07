// Playwright test harness: a test-only stand-in for the Copilot host.
//
// Playwright Test starts it as its webServer (see playwright.config.mjs) and
// waits for GET /ready. Tests then open canvas instances and call the
// registered action handlers over HTTP, exactly as the SDK would, and drive
// the real panel in a browser. It cannot exercise Copilot's SDK registration
// or the native host lifecycle; those are checked by hand in VS Code.
//
//   GET  /ready                                   200 once the harness is listening (no token)
//   POST /open   { workspace?, session?, assets? } -> { instanceId, url }   (workspace defaults to the repository)
//   POST /action { instanceId, name, input }      -> the action's JSON result
//   POST /close  { instanceId }                   -> { closed: true|false }
//
// session: "none" (default) opens a canvas without a Copilot session, so direct
// send is unavailable; "fake" opens it on a canvas set whose session is the
// harness's FakeSession (test/fake-session.mjs). These control the fake:
//   POST /session/reset                            -> { reset: true }   (accept mode, nothing sent, a fresh send limit)
//   POST /session/mode  { mode }                   -> { mode }          (accept, busy, refuse, no-id, hang)
//   POST /session/sent                             -> { sent, lastMessageId }
//   POST /session/emit  { type, data?, extra? }    -> { emitted: true }
//
// Binds 127.0.0.1 only and checks the Host header on every request. Every
// request except /ready needs the header x-harness-token: $HC_HARNESS_TOKEN.
// Never run it outside tests: with the token, anyone can call every action.

import { createServer } from "node:http";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { createCanvasOptions } from "../.github/extensions/cloud-architecture-designer/lib/canvas.mjs";
import { installCommand, installHint } from "../.github/extensions/cloud-architecture-designer/lib/extension-dir.mjs";
import { FakeSession } from "../test/fake-session.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.HC_HARNESS_PORT ?? 47990);
const token = process.env.HC_HARNESS_TOKEN;
if (!token || token.length < 16) {
    console.error("harness: set HC_HARNESS_TOKEN (at least 16 characters).");
    process.exit(2);
}
const expectedHost = `127.0.0.1:${port}`;

const fake = new FakeSession();
// The fake set's send-limit clock jumps a minute ahead on every /session/reset, so each
// test starts with the full limit of 10 sends a minute (the limit itself is unchanged).
let clockOffset = 0;
// Two canvas sets, as two extension processes would be: one without a session, one on the fake.
const canvasSets = {
    none: createCanvasOptions(),
    fake: createCanvasOptions({ session: fake, sendClock: () => Date.now() + clockOffset }),
    // assets: "missing" opens a canvas as it starts before `npm ci`: its dependency check failed.
    missing: missingAssets(String.raw`C:\Example Folder\cloud-architecture-designer`),
    // assets: "missing-odd-path": the same, installed in a folder whose path a shell could misread.
    "missing-odd-path": missingAssets(String.raw`C:\Users\Ana$(calc)\cloud-architecture-designer`),
};

function missingAssets(folder) {
    return createCanvasOptions({
        rendererCheck: {
            ok: false, code: "RENDERER_ASSETS_MISSING", message: "Bundled dependencies were not found: @viz-js/viz, yaml.",
            hint: installHint(folder), command: installCommand(folder), folder,
        },
    });
}
const contexts = new Map(); // instanceId -> { ctx, canvas }
let next = 1;

const httpError = (status, message) => Object.assign(new Error(message), { status });

function tokenMatches(candidate) {
    const a = Buffer.from(String(candidate ?? ""));
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
}

const routes = {
    async open({ workspace, session = "none", assets = "installed" } = {}) {
        if (!["installed", "missing", "missing-odd-path"].includes(assets)) throw httpError(400, "assets must be installed, missing or missing-odd-path");
        if (assets !== "installed" && session !== "none") throw httpError(400, "missing assets are only available without a session");
        const canvas = assets !== "installed" ? canvasSets[assets] : session === "none" || session === "fake" ? canvasSets[session] : null;
        if (!canvas) throw httpError(400, "session must be none or fake");
        const dir = resolve(workspace ?? ROOT);
        if (!existsSync(dir) || !statSync(dir).isDirectory()) throw httpError(400, "workspace must be an existing folder");
        const ctx = {
            sessionId: "harness", extensionId: "cloud-architecture-designer", canvasId: "cloud-architecture-designer",
            instanceId: `harness-${next++}`, session: { workingDirectory: dir },
        };
        const { url } = await canvas.options.open(ctx);
        contexts.set(ctx.instanceId, { ctx, canvas });
        return { instanceId: ctx.instanceId, url };
    },
    async action({ instanceId, name, input }) {
        const { ctx, canvas } = contexts.get(instanceId) ?? { ctx: { instanceId }, canvas: canvasSets.none };
        const action = canvas.options.actions.find((a) => a.name === name);
        if (!action) throw httpError(404, `unknown action ${name}`);
        return action.handler({ ...ctx, actionName: name, input });
    },
    async close({ instanceId }) {
        const entry = contexts.get(instanceId);
        if (entry) await entry.canvas.options.onClose(entry.ctx);
        contexts.delete(instanceId);
        return { closed: Boolean(entry) };
    },
    "session/reset"() {
        fake.reset();
        clockOffset += 60_000;
        return { reset: true };
    },
    "session/mode"({ mode }) {
        if (!["accept", "busy", "refuse", "no-id", "hang"].includes(mode)) throw httpError(400, "unknown mode");
        fake.mode = mode;
        return { mode };
    },
    "session/sent"() {
        return { sent: fake.sent, lastMessageId: fake.lastMessageId };
    },
    "session/emit"({ type, data = {}, extra = {} }) {
        if (typeof type !== "string") throw httpError(400, "type is required");
        fake.emit(type, data, extra);
        return { emitted: true };
    },
};

const server = createServer(async (req, res) => {
    const send = (status, body) => {
        res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(body));
    };
    if (req.headers.host !== expectedHost) return send(403, { error: "forbidden host" });
    const path = new URL(req.url, `http://${expectedHost}`).pathname;
    if (req.method === "GET" && path === "/ready") return send(200, { ready: true });
    if (!tokenMatches(req.headers["x-harness-token"])) return send(403, { error: "missing or wrong token" });
    const route = req.method === "POST" && Object.hasOwn(routes, path.slice(1)) && routes[path.slice(1)];
    if (!route) return send(404, { error: "not found" });
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body;
    try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    } catch {
        return send(400, { error: "body must be JSON" });
    }
    try {
        send(200, await route(body ?? {}));
    } catch (err) {
        send(err.status ?? 500, { error: String(err.message ?? err) });
    }
});

server.listen(port, "127.0.0.1", () => console.log(`harness ready on http://${expectedHost}`));
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => Promise.all(Object.values(canvasSets).map((c) => c.closeAll())).finally(() => process.exit(0)));
}
