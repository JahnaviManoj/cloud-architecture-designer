// The extension wherever it is installed, with or without its libraries.
//   - copied outside this repository (as a plugin is installed), it starts even before `npm ci`,
//     and the panel and submit_manifests give the install command for that folder
//   - its action descriptions name the AGENT-INSTRUCTIONS.md next to it, which exists
//   - after its libraries are installed, the same copy draws a diagram
//   - installed versions that differ from the pinned ones give a warning, and the diagram is still drawn
// Run with `npm test`. No Copilot host, Helm or network is required.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createCanvasOptions } from "../.github/extensions/cloud-architecture-designer/lib/canvas.mjs";
import { checkRendererAssets } from "../.github/extensions/cloud-architecture-designer/lib/renderer.mjs";
import { installCommand, installHint } from "../.github/extensions/cloud-architecture-designer/lib/extension-dir.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, ".github", "extensions", "cloud-architecture-designer");
const PROD = join(ROOT, "test", "fixtures", "rendered", "prod");

const temps = [];
const canvases = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    for (const dir of temps) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** A temporary folder whose name has a space, as user folders often do. */
function tempDir(prefix) {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `${prefix} `)));
    temps.push(dir);
    return dir;
}

/** Copies the extension, without node_modules, to where a plugin install puts it. */
function installedCopy() {
    const dir = join(tempDir("cloud arch plugin"), "com.github.copilot", "extensions", "cloud-architecture-designer");
    cpSync(EXT, dir, { recursive: true, filter: (p) => !p.split(sep).includes("node_modules") });
    return dir;
}

/** A workspace with the prod fixture in prod/. */
function workspace() {
    const ws = tempDir("cloud arch ws");
    cpSync(PROD, join(ws, "prod"), { recursive: true });
    return ws;
}

// Runs in a fresh Node process, so nothing is shared with this test's own module graph:
// imports the copied canvas.mjs, opens a canvas, submits prod/contract.json and reports.
// It runs from a file, not --eval: worker threads inherit the process's flags, and
// --input-type would stop the parse worker from starting.
const PROBE = `
import { pathToFileURL } from "node:url";
import { join } from "node:path";
const [extDir, ws] = process.argv.slice(2);
const { createCanvasOptions } = await import(pathToFileURL(join(extDir, "lib", "canvas.mjs")).href);
const c = createCanvasOptions();
const ctx = { sessionId: "probe", extensionId: "probe", canvasId: "cloud-architecture-designer", instanceId: "i-1", session: { workingDirectory: ws } };
await c.options.open(ctx);
const instance = await c.instances.get("i-1");
const submit = await c.options.actions.find((a) => a.name === "submit_manifests")
    .handler({ ...ctx, actionName: "submit_manifests", input: { contractPath: "prod/contract.json" } });
const descriptions = [c.options.description, ...c.options.actions.map((a) => a.description)];
const error = instance.error;
await c.closeAll();
process.stdout.write(JSON.stringify({ submit, error, descriptions }));
`;

function probe(extDir, ws) {
    const script = join(tempDir("cloud arch probe"), "probe.mjs");
    writeFileSync(script, PROBE);
    const run = spawnSync(process.execPath, [script, extDir, ws], { encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, `the copied extension failed to start:\n${run.stderr}`);
    return JSON.parse(run.stdout);
}

test("installed outside the repository and before npm ci, the canvas starts and gives the install command", () => {
    const ext = installedCopy();
    const out = probe(ext, workspace());
    const command = `npm ci --prefix "${ext}"`;

    assert.equal(out.submit.ok, false);
    assert.equal(out.submit.code, "RENDERER_ASSETS_MISSING");
    assert.match(out.submit.message, /@viz-js\/viz, yaml/);
    assert.ok(out.submit.hint.includes(command), out.submit.hint);
    assert.match(out.submit.hint, /only if they agree/);
    assert.match(out.submit.hint, /Developer: Reload Window/);
    // The panel's setup box gets the command on its own, ready to copy.
    assert.equal(out.error.code, "RENDERER_ASSETS_MISSING");
    assert.equal(out.error.command, command);
});

test("no install command is built for a folder path a shell could misread", () => {
    for (const dir of [String.raw`C:\Users\Jahnavi Manoj\(work)\cloud-architecture-designer`, "/home/zoë/.copilot/cloud-architecture-designer"]) {
        assert.equal(installCommand(dir), `npm ci --prefix "${dir}"`, dir);
    }
    for (const dir of [String.raw`C:\Users\Ana$(calc)\x`, "C:\\Users\\a`b\\x", String.raw`C:\Users\%USERNAME%\x`, '/home/a"b/x', "/home/a!b/x"]) {
        assert.equal(installCommand(dir), null, dir);
        const hint = installHint(dir);
        assert.ok(hint.includes(dir) && !hint.includes("--prefix"), hint);
    }
    // The panel's setup box then gets only the folder.
    const check = checkRendererAssets({ resolveFrom: pathToFileURL(join(tempDir("cloud arch empty"), "x.mjs")).href, dir: "/home/a$b/x" });
    assert.equal(check.command, null);
    assert.equal(check.folder, "/home/a$b/x");
});

test("the descriptions name the AGENT-INSTRUCTIONS.md of the copy they were loaded from", () => {
    const ext = installedCopy();
    const out = probe(ext, workspace());
    const instructions = join(ext, "AGENT-INSTRUCTIONS.md");
    assert.ok(existsSync(instructions));
    for (const d of out.descriptions.filter((text) => text.includes("AGENT-INSTRUCTIONS.md"))) {
        assert.ok(d.includes(`"${instructions}"`), d.slice(-300));
        assert.ok(!d.includes(".github/extensions/cloud-architecture-designer/AGENT-INSTRUCTIONS.md"), "no repository-relative path");
    }
    // The canvas, submit_manifests, get_change_request and report_interaction all point to it.
    assert.equal(out.descriptions.filter((text) => text.includes(instructions)).length, 4);
});

test("after its libraries are installed, the same copy draws the prod diagram", () => {
    const ext = installedCopy();
    // What `npm ci` would install: the repository's own pinned copies.
    cpSync(join(EXT, "node_modules"), join(ext, "node_modules"), { recursive: true });
    const out = probe(ext, workspace());
    assert.equal(out.submit.ok, true, JSON.stringify(out.submit));
    assert.equal(out.submit.counts.nodes, 5);
    assert.equal(out.error, null);
});

test("installed versions that differ from the pinned ones pass the check with a warning", () => {
    // A folder with stand-in packages at other versions.
    const dir = tempDir("cloud arch versions");
    for (const [name, version] of [["@viz-js/viz", "3.30.0"], ["yaml", "2.9.0"]]) {
        const pkg = join(dir, "node_modules", ...name.split("/"));
        mkdirSync(pkg, { recursive: true });
        writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, version, main: "index.js" }));
        writeFileSync(join(pkg, "index.js"), "module.exports = {};\n");
    }
    const check = checkRendererAssets({ resolveFrom: pathToFileURL(join(dir, "x.mjs")).href, dir });
    assert.equal(check.ok, true);
    assert.equal(check.warning.code, "RENDERER_VERSION_DIFFERS");
    assert.match(check.warning.message, /@viz-js\/viz 3\.30\.0 \(expected 3\.31\.0\), yaml 2\.9\.0 \(expected 2\.9\.1\)/);
    assert.equal(check.warning.command, installCommand(dir));

    // The pinned versions installed here give no warning.
    assert.equal(checkRendererAssets().warning, undefined);
});

test("a version warning reaches the submission's diagnostics, and the diagram is still drawn", async () => {
    const warning = {
        code: "RENDERER_VERSION_DIFFERS",
        message: "Installed versions differ from the pinned ones: yaml 2.9.0 (expected 2.9.1). Diagrams may differ from images published before.",
        hint: "unused here", command: 'npm ci --prefix "C:\\Example\\cloud-architecture-designer"',
    };
    const c = createCanvasOptions({ rendererCheck: { ...checkRendererAssets(), warning } });
    canvases.push(c);
    const ctx = { sessionId: "t", extensionId: "t", canvasId: "cloud-architecture-designer", instanceId: "w-1", session: { workingDirectory: ROOT } };
    await c.options.open(ctx);
    const res = await c.options.actions.find((a) => a.name === "submit_manifests")
        .handler({ ...ctx, actionName: "submit_manifests", input: { contractPath: "test/fixtures/rendered/prod/contract.json" } });
    assert.equal(res.ok, true, JSON.stringify(res));
    const found = res.diagnostics.find((d) => d.code === "RENDERER_VERSION_DIFFERS");
    assert.ok(found, JSON.stringify(res.diagnostics));
    assert.equal(found.severity, "warning");
    assert.ok(found.message.includes(warning.command), found.message);
    assert.equal(res.diagnosticCount, 1);
});
