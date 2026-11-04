// Playwright development harness: a test-only stand-in for the Copilot host.
//
// Started by Playwright Test's webServer (see playwright.config.mjs), which
// waits for GET /ready. Tests then open canvas instances and call the
// registered action handlers over HTTP, exactly as the SDK would, and drive
// the real panel in a browser. It cannot exercise Copilot's SDK registration
// or native host lifecycle; the VS Code exit tests cover those.
//
//   GET  /ready                                   200 once the harness is listening (no token)
//   POST /open   { workspace? }                   -> { instanceId, url }   (workspace defaults to the repository)
//   POST /action { instanceId, name, input }      -> the action's JSON result
//   POST /close  { instanceId }                   -> { closed: true }
//
// Binds 127.0.0.1 only. Every request except /ready needs the header
// x-harness-token: $HC_HARNESS_TOKEN.

import { createServer } from "node:http";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.HC_HARNESS_PORT ?? 47990);
const token = process.env.HC_HARNESS_TOKEN;
if (!token || token.length < 16) {
    console.error("harness: set HC_HARNESS_TOKEN (at least 16 characters).");
    process.exit(2);
}

const canvas = createCanvasOptions();
const contexts = new Map(); // instanceId -> ctx
let next = 1;

const routes = {
    async open({ workspace } = {}) {
        const dir = resolve(workspace ?? ROOT);
        if (!existsSync(dir) || !statSync(dir).isDirectory()) throw Object.assign(new Error("workspace must be an existing folder"), { status: 400 });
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
        if (!action) throw Object.assign(new Error(`unknown action ${name}`), { status: 404 });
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
    if (req.headers.host !== `127.0.0.1:${port}`) return send(403, { error: "forbidden host" });
    const path = new URL(req.url, `http://127.0.0.1:${port}`).pathname;
    if (req.method === "GET" && path === "/ready") return send(200, { ready: true });
    if (req.headers["x-harness-token"] !== token) return send(403, { error: "missing or wrong token" });
    const route = req.method === "POST" && routes[path.slice(1)];
    if (!route) return send(404, { error: "not found" });
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
        send(200, await route(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}));
    } catch (err) {
        send(err.status ?? 500, { error: String(err.message ?? err) });
    }
});

server.listen(port, "127.0.0.1", () => console.log(`harness ready on http://127.0.0.1:${port}`));
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => canvas.closeAll().finally(() => process.exit(0)));
}
