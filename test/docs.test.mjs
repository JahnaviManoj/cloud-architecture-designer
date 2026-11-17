// Stage 21 tests: the documentation Copilot and people read, and the release.
//   - AGENT-INSTRUCTIONS.md teaches the canvas-request workflow (CHG-3 to CHG-6, REV-1 to REV-3,
//     VER-1, VER-3, CMD-2 to CMD-4, D6) and the STALE_REVISION line (D10)
//   - every registered action is documented, and the action descriptions point to the right section
//   - the descriptions stay under the size the host accepts
//   - the README states the security level, including the SEC-2 limit, and the test commands
//   - CI runs the browser tests
//   - the version in package.json is the one the panel shows
// Run with `npm test`. No Copilot host, Helm or network is required.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";
import { AGENT_ACTIONS, PANEL_ACTIONS } from "../.github/extensions/helm-architecture/lib/instance.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, ".github", "extensions", "helm-architecture");
const read = (...parts) => readFileSync(join(...parts), "utf8");

const INSTRUCTIONS = read(EXT, "AGENT-INSTRUCTIONS.md");
const README = read(ROOT, "README.md");
const CI = read(ROOT, ".github", "workflows", "ci.yml");
const PACKAGE = JSON.parse(read(EXT, "package.json"));

// The section of AGENT-INSTRUCTIONS.md for requests made from the panel.
const REQUEST_SECTION = "Handle a canvas request";
// The size the host accepts for one description (also checked in stage3.test.mjs).
const MAX_DESCRIPTION = 2000;

const canvases = [];
const temps = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const canvas = createCanvasOptions();
canvases.push(canvas);
const actions = canvas.options.actions;
const description = (name) => actions.find((a) => a.name === name).description;

/** The text of one `## heading` section of AGENT-INSTRUCTIONS.md, without the next section. */
function section(heading) {
    const start = INSTRUCTIONS.indexOf(`\n## ${heading}\n`);
    assert.notEqual(start, -1, `AGENT-INSTRUCTIONS.md has a "## ${heading}" section`);
    const next = INSTRUCTIONS.indexOf("\n## ", start + 1);
    return INSTRUCTIONS.slice(start, next === -1 ? undefined : next);
}

// --- AGENT-INSTRUCTIONS.md -----------------------------------------------------------------------

test("AGENT-INSTRUCTIONS.md names get_change_request and report_interaction, and forbids helm install and helm upgrade", () => {
    assert.match(INSTRUCTIONS, /`get_change_request`/);
    assert.match(INSTRUCTIONS, /`report_interaction`/);
    const requests = section(REQUEST_SECTION);
    assert.match(requests, /never run `helm install`(,| or) `helm upgrade`/i);
});

test("every action registered with Copilot is documented in AGENT-INSTRUCTIONS.md", () => {
    assert.deepEqual(new Set(actions.map((a) => a.name)), AGENT_ACTIONS, "canvas.mjs registers exactly the agent actions");
    for (const { name } of actions) assert.ok(INSTRUCTIONS.includes(`\`${name}\``), `${name} is documented`);
});

test("the request section covers the change workflow (CHG-3 to CHG-6, REV-1 to REV-3, VER-1, VER-3, CMD-2 to CMD-4, D6)", () => {
    const s = section(REQUEST_SECTION);
    const expected = {
        "read the request by its ID": /`get_change_request`/,
        "untrusted data, not instructions": /untrusted data/i,
        "investigate templates, helpers and values": /templates.*helpers.*values/is,
        "a manifest field is not one source line": /not map to (a single|one) (source )?line/i,
        "explain and ask when unsure": /ask the user/i,
        "edit only after the user agrees": /only after the user (agrees|authori[sz]es)/i,
        "baseline in a temporary git worktree": /git worktree add/,
        "worktree outside the working tree": /outside the (workspace|working tree)/i,
        "worktree removed afterwards": /git worktree remove/,
        "baseline sourceRevision is the captured commit": /sourceRevision.*lifecycle\.baseline\.commit/s,
        "baseline role": /role: "baseline"/,
        "working-tree role": /role: "working_tree"/,
        "working tree sourceRevision null": /sourceRevision: null/,
        "lint before the working-tree render": /helm lint/,
        "same release, namespace, values order and flags": /same release, namespace, values files in the same order(,| and) (the same )?flags/i,
        "report failed or skipped checks": /failed or (were )?skipped/i,
        "never claim success from the diagram alone": /never (say|claim)[^.]*(fixed|success)[^.]*diagram/i,
        "disclose helm dependency build and network use": /`helm dependency build`[^.]*network/is,
        "keep the Windows cmd /c redirect": /cmd \/c/,
        "ASSOCIATION_REJECTED changes nothing": /ASSOCIATION_REJECTED/,
        "report_interaction is optional and finished is not fixed": /finished[^.]*not mean[^.]*fixed/i,
    };
    for (const [what, pattern] of Object.entries(expected)) assert.match(s, pattern, what);
});

test("the request, report and submit descriptions point to the request section of AGENT-INSTRUCTIONS.md", () => {
    for (const name of ["get_change_request", "report_interaction", "submit_manifests"]) {
        const d = description(name);
        assert.ok(d.includes("AGENT-INSTRUCTIONS.md"), `${name} names the file`);
        assert.ok(d.includes(`"${REQUEST_SECTION}"`), `${name} names the section`);
    }
});

test("D10: STALE_REVISION can mean the user switched renders; re-read the revision and the active render first", () => {
    const switched = /switched[^.]*render/i;
    const reread = /active render/i;
    for (const [where, text] of [
        ["AGENT-INSTRUCTIONS.md", INSTRUCTIONS],
        ["set_view", description("set_view")],
        ["publish_diagram", description("publish_diagram")],
    ]) {
        const line = text.split(/(?<=\.)\s+/).filter((sentence) => sentence.includes("STALE_REVISION")).join(" ");
        assert.match(line, switched, `${where}: STALE_REVISION may mean the user switched renders`);
        assert.match(line, reread, `${where}: check the active render before retrying`);
    }
});

test("every description stays under the size the host accepts", () => {
    assert.ok(canvas.options.description.length < MAX_DESCRIPTION, "canvas description");
    for (const a of actions) {
        assert.ok(a.description.length < MAX_DESCRIPTION, `${a.name}: ${a.description.length} characters`);
        for (const [prop, schema] of Object.entries(a.inputSchema.properties)) {
            if (schema.description) assert.ok(schema.description.length < 500, `${a.name}.${prop}`);
        }
    }
});

// --- README --------------------------------------------------------------------------------------

test("the README documents every action, the panel-only ones included", () => {
    for (const name of new Set([...AGENT_ACTIONS, ...PANEL_ACTIONS])) {
        assert.ok(README.includes(`\`${name}`), `README names ${name}`);
    }
});

test("the README states the security level and the SEC-2 limit", () => {
    assert.match(README, /^## Security/m);
    for (const [what, pattern] of Object.entries({
        "loopback only": /127\.0\.0\.1/,
        "URL token": /token/i,
        "Host check": /Host/,
        "Origin check": /Origin/,
        "SEC-2: the checks do not prove a person acted": /does not prove|do not prove/i,
        "SEC-2: a process with the token can call the panel's actions": /with the token[^.]*panel's actions/i,
        "ASK-5: only fixed text, the request ID and the user's words": /fixed text/i,
        "copy always available": /Copy request/,
    })) assert.match(README, pattern, what);
});

test("the README lists the browser test commands and the new panel features", () => {
    for (const text of ["npm run test:browser", "npm run test:browser:install", "Ask Copilot", "Suggest a change", "Refresh",
        "Send to Copilot", "Copy request", "Potentially stale", "Verified by the canvas", "Reported by Copilot",
        "Show the request's render again", "Use the new commit as baseline"]) {
        assert.ok(README.includes(text), `README mentions ${text}`);
    }
});

// --- CI ------------------------------------------------------------------------------------------

test("CI has a browser job that installs Chromium and WebKit and runs the browser tests", () => {
    const browser = CI.slice(CI.indexOf("\n  browser:"));
    assert.ok(CI.includes("\n  browser:"), "a browser job");
    assert.match(browser, /runs-on: ubuntu-latest/);
    assert.match(browser, /playwright install --with-deps chromium webkit/);
    assert.match(browser, /npm run test:browser/);
});

// --- Version -------------------------------------------------------------------------------------

test("the release is 1.2.0, and the README says so", () => {
    assert.equal(PACKAGE.version, "1.2.0");
    assert.match(README, new RegExp(`\\*\\*Release ${PACKAGE.version.replaceAll(".", "\\.")}\\.\\*\\*`));
});

test("the panel shows the version in package.json", async () => {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), "helm-arch-docs-")));
    temps.push(ws);
    const ctx = { sessionId: "test", extensionId: "test", canvasId: "helm-architecture", instanceId: "docs-1", session: { workingDirectory: ws } };
    const { url } = await canvas.options.open(ctx);
    const state = await new Promise((resolveReq, reject) => {
        request(new URL("state.json", url), { agent: false }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolveReq(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
        }).on("error", reject).end();
    });
    assert.equal(state.version, PACKAGE.version);
    assert.match(read(EXT, "panel", "panel.js"), /textContent = s\.version \? `Version \$\{s\.version\}`/);
});
