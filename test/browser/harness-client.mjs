// Client for scripts/harness.mjs, the test-only Copilot host stand-in that
// Playwright starts as its webServer. Tests open canvas instances and call
// agent actions through it; the browser drives the real panel.

import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASE = process.env.HC_HARNESS_URL;
const TOKEN = process.env.HC_HARNESS_TOKEN;

async function post(path, body) {
    const res = await fetch(`${BASE}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-harness-token": TOKEN },
        body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`harness ${path}: ${res.status} ${json.error}`);
    return json;
}

/**
 * Opens a canvas instance. Returns its panel URL and helpers:
 *   agent(name, input)  calls a registered action as Copilot would
 *   submit(path)        submit_manifests with a workspace-relative contract path
 *   close()
 */
export async function openCanvas({ workspace = ROOT, session = "none", assets = "installed" } = {}) {
    const { instanceId, url } = await post("/open", { workspace, session, assets });
    const agent = (name, input) => post("/action", { instanceId, name, input });
    return {
        instanceId,
        url,
        workspace,
        agent,
        submit: (contractPath) => agent("submit_manifests", { contractPath }),
        close: () => post("/close", { instanceId }),
    };
}

/** The harness's pretend Copilot session, shared by every canvas opened with session: "fake". */
export const fakeSession = {
    reset: () => post("/session/reset", {}),
    mode: (mode) => post("/session/mode", { mode }),
    sent: () => post("/session/sent", {}),
    emit: (type, data = {}, extra = {}) => post("/session/emit", { type, data, extra }),
};

const temps = [];
/** A temporary workspace with copies of the rendered fixtures under r/<case>/ and optional extra files. */
export function tempWorkspace(files = {}) {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), "cloud-arch-pw-")));
    temps.push(ws);
    cpSync(join(ROOT, "test", "fixtures", "rendered"), join(ws, "r"), { recursive: true });
    for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(ws, rel)), { recursive: true });
        writeFileSync(join(ws, rel), text);
    }
    return ws;
}

export function removeTempWorkspaces() {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
