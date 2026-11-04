// Stage 0 offline renderer proof.
//
//   npm run proof:offline
//
// Runs the real renderer in a child process whose PATH is empty (so Helm,
// Python and system Graphviz cannot be found) and whose network calls throw.
// Writes test-results/stage0/offline-icon.svg for you to open on its own,
// and test-results/stage0/offline-proof.json with versions and sizes.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, ".github", "extensions", "helm-architecture");
const OUT_DIR = join(ROOT, "test-results", "stage0");
const TOOLS = ["helm", "python", "python3", "dot"];

async function child() {
    const absent = TOOLS.map((tool) => {
        const r = spawnSync(tool, ["--version"], { encoding: "utf8" });
        return { tool, absent: r.error?.code === "ENOENT" };
    });
    const extUrl = (p) => pathToFileURL(join(EXT, "lib", p)).href;
    const { RenderJobs, buildProofGraph, assembleSvg, checkRendererAssets } = await import(extUrl("renderer.mjs"));
    const { loadIconRegistry } = await import(extUrl("icons.mjs"));
    const { findSvgProblems } = await import(extUrl("svg-safety.mjs"));

    const assets = checkRendererAssets();
    const registry = loadIconRegistry();
    const jobs = new RenderJobs();
    try {
        const { dot, images } = buildProofGraph(registry, { kind: "Deployment", name: "offline-proof" });
        const svg = assembleSvg(await jobs.render(dot, images), registry);
        process.stdout.write(JSON.stringify({
            absent, assets, svg, graphvizVersion: jobs.graphvizVersion,
            problems: findSvgProblems(svg), networkAttempts: globalThis.__networkAttempts ?? null,
        }));
    } finally {
        await jobs.dispose();
    }
}

function onPath(tool) {
    const finder = process.platform === "win32" ? "where.exe" : "which";
    const r = spawnSync(finder, [tool], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null;
}

function dirSize(dir, skip = new Set()) {
    let total = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const p = join(dir, entry.name);
        total += entry.isDirectory() ? dirSize(p, skip) : statSync(p).size;
    }
    return total;
}

function parent() {
    const hostTools = Object.fromEntries(TOOLS.map((t) => [t, onPath(t)]));
    const emptyDir = mkdtempSync(join(tmpdir(), "helm-arch-offline-"));
    let result;
    try {
        const env = { PATH: emptyDir };
        if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
        const run = spawnSync(process.execPath, [
            "--import", pathToFileURL(join(ROOT, "scripts", "network-guard.mjs")).href,
            fileURLToPath(import.meta.url), "--child",
        ], { cwd: emptyDir, env, encoding: "utf8", timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
        if (run.status !== 0) {
            console.error("Offline child failed:", run.error?.message ?? run.stderr);
            process.exit(1);
        }
        result = JSON.parse(run.stdout);
    } finally {
        rmSync(emptyDir, { recursive: true, force: true });
    }

    mkdirSync(OUT_DIR, { recursive: true });
    const svgPath = join(OUT_DIR, "offline-icon.svg");
    writeFileSync(svgPath, result.svg);

    const summary = {
        date: new Date().toISOString(),
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        vizVersion: result.assets.vizVersion ?? null,
        graphvizVersion: result.graphvizVersion,
        rendererAssets: result.assets.ok ? "ok" : result.assets.code,
        toolsOnHostPath: hostTools,
        toolsAbsentInProof: Object.fromEntries(result.absent.map((a) => [a.tool, a.absent])),
        networkAttempts: result.networkAttempts,
        svgPath: svgPath.slice(ROOT.length + 1).replaceAll("\\", "/"),
        svgBytes: Buffer.byteLength(result.svg),
        svgSha256: createHash("sha256").update(result.svg).digest("hex"),
        svgProblems: result.problems,
        packageBytesWithoutNodeModules: dirSize(EXT, new Set(["node_modules"])),
        packageBytesWithNodeModules: dirSize(EXT),
    };
    writeFileSync(join(OUT_DIR, "offline-proof.json"), JSON.stringify(summary, null, 2) + "\n");
    console.log(JSON.stringify(summary, null, 2));

    const passed = result.assets.ok
        && result.absent.every((a) => a.absent)
        && Array.isArray(result.networkAttempts) && result.networkAttempts.length === 0
        && result.problems.length === 0;
    console.log(passed ? "\nOFFLINE PROOF PASSED" : "\nOFFLINE PROOF FAILED");
    process.exit(passed ? 0 : 1);
}

if (process.argv[2] === "--child") await child();
else parent();
