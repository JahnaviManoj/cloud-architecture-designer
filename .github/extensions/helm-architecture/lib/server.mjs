// Loopback server for one canvas instance.
//   - binds 127.0.0.1 on an ephemeral port
//   - every URL lives under /s/<token>/, so the panel's relative asset and
//     state URLs carry the credential without cookies or logging it
//   - checks the Host header on every request (DNS-rebinding defence)
//   - read-only in stage 0: only GET and HEAD are accepted

import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";

export const PANEL_CSP = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
].join("; ");

const COMMON_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": PANEL_CSP,
};

function tokenMatches(candidate, token) {
    const a = Buffer.from(candidate ?? "");
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
}

function send(res, status, type, body, method) {
    res.writeHead(status, { ...COMMON_HEADERS, "Content-Type": type });
    res.end(method === "HEAD" ? undefined : body);
}

/**
 * @param {(path: string) => ({ type: string, body: string|Buffer } | null)} route
 *   Maps a token-relative path such as "state.json" to a response, or null for 404.
 */
export async function startInstanceServer(route) {
    const token = randomBytes(24).toString("base64url");
    let expectedHost = null;

    const server = createServer((req, res) => {
        if (req.headers.host !== expectedHost) return send(res, 403, "text/plain", "Forbidden", req.method);
        if (req.method !== "GET" && req.method !== "HEAD") {
            res.setHeader("Allow", "GET, HEAD");
            return send(res, 405, "text/plain", "Method not allowed", req.method);
        }
        let pathname;
        try {
            pathname = new URL(req.url, `http://${expectedHost}`).pathname;
        } catch {
            return send(res, 400, "text/plain", "Bad request", req.method);
        }
        const [, scope, candidate, ...rest] = pathname.split("/");
        if (scope !== "s" || !tokenMatches(candidate, token)) return send(res, 404, "text/plain", "Not found", req.method);
        const relative = rest.join("/") || "index.html";
        let result;
        try {
            result = route(relative);
        } catch {
            return send(res, 500, "text/plain", "Internal error", req.method);
        }
        if (!result) return send(res, 404, "text/plain", "Not found", req.method);
        send(res, 200, result.type, result.body, req.method);
    });

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address();
    expectedHost = `127.0.0.1:${port}`;

    return {
        port,
        url: `http://${expectedHost}/s/${token}/`,
        async close() {
            if (!server.listening) return;
            const closed = new Promise((resolve) => server.close(() => resolve()));
            // The panel polls with keep-alive connections; close() alone would wait on them.
            server.closeAllConnections();
            await closed;
        },
        get listening() {
            return server.listening;
        },
    };
}
