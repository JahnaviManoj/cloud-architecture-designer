// Playwright test harness: a test-only stand-in for the Copilot host.
//
// Playwright Test starts it as its webServer (see playwright.config.mjs) and
// waits for GET /ready. Tests then open canvas instances and call the
// registered action handlers over HTTP, exactly as the SDK would, and drive
// the real panel in a browser. It cannot exercise Copilot's SDK registration
// or the native host lifecycle; those are checked by hand in VS Code.
//
//   GET  /ready                                   200 once the harness is listening (no token)
//   POST /open   { workspace? }                   -> { instanceId, url }   (workspace defaults to the repository)
//   POST /action { instanceId, name, input }      -> the action's JSON result
//   POST /close  { instanceId }                   -> { closed: true|false }
//
// Binds 127.0.0.1 only and checks the Host header on every request. Every
// request except /ready needs the header x-harness-token: $HC_HARNESS_TOKEN.
// Never run it outside tests: with the token, anyone can call every action.

import { createServer } from "node:http";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.HC_HARNESS_PORT ?? 47990);
const token = process.env.HC_HARNESS_TOKEN;
if (!token || token.length < 16) {
    console.error("harness: set HC_HARNESS_TOKEN (at least 16 characters).");
    process.exit(2);
}
const expectedHost = `127.0.0.1:${port}`;

const canvas = createCanvasOptions();
const contexts = new Map(); // instanceId -> ctx
let next = 1;

const httpError = (status, message) => Object.assign(new Error(message), { status });

function tokenMatches(candidate) {
    const a = Buffer.from(String(candidate ?? ""));
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
}

const routes = {
    async open({ workspace } = {}) {
        const dir = resolve(workspace ?? ROOT);
        if (!existsSync(dir) || !statSync(dir).isDirectory()) throw httpError(400, "workspace must be an existing folder");
        const ctx = {
            sessionId: "harness", extensionId: "helm-architecture", canvasId: "helm-architecture",
            instanceId: `harness-${next++}`, session: { workingDirectory: dir },
        };
        const { url } = await canvas.options.open(ctx);
        contexts.set(ctx.instanceId, ctx);
        return { instanceId: ctx.instanceId, url };
    },
    async action({ instanceId, name, input }) {
        const ctx = contexts.get(instanceId) ?? { instanceId };
        const action = canvas.options.actions.find((a) => a.name === name);
        if (!action) throw httpError(404, `unknown action ${name}`);
        return action.handler({ ...ctx, actionName: name, input });
    },
    async close({ instanceId }) {
        const ctx = contexts.get(instanceId);
        if (ctx) await canvas.options.onClose(ctx);
        contexts.delete(instanceId);
        return { closed: Boolean(ctx) };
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
    process.once(signal, () => canvas.closeAll().finally(() => process.exit(0)));
}
