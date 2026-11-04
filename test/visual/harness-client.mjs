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
 *   diagram()           the bytes the panel serves as diagram.svg
 *   close()
 */
export async function openCanvas({ workspace = ROOT } = {}) {
    const { instanceId, url } = await post("/open", { workspace });
    const agent = (name, input) => post("/action", { instanceId, name, input });
    return {
        instanceId,
        url,
        workspace,
        agent,
        submit: (contractPath) => agent("submit_manifests", { contractPath }),
        diagram: async () => Buffer.from(await (await fetch(new URL("diagram.svg", url))).arrayBuffer()),
        close: () => post("/close", { instanceId }),
    };
}

const temps = [];
/** A temporary workspace with copies of the rendered fixtures under r/<case>/ and optional files. */
export function tempWorkspace(files = {}) {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), "helm-arch-pw-")));
    temps.push(ws);
    cpSync(join(ROOT, "test", "fixtures", "rendered"), join(ws, "r"), { recursive: true });
    cpSync(join(ROOT, "test", "fixtures", "variants"), join(ws, "v"), { recursive: true });
    for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(ws, rel)), { recursive: true });
        writeFileSync(join(ws, rel), text);
    }
    return ws;
}

export function removeTempWorkspaces() {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}
