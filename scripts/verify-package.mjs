// Clean-install verification of the release package.
//
//   npm run package:verify
//       Checks dist/helm-architecture-<version>.zip against its SHA-256 and file
//       list, and against the current sources (a stale package fails). It then
//       unpacks it into a new, empty folder outside this repository, adds the
//       release fixture as an agent would (two contract/manifest pairs under
//       .cache/helm-architecture/), and runs scripts/package-smoke.mjs there
//       with an empty PATH and network calls blocked. Writes
//       test-results/stage5/package-verify.json.
//
//   npm run package:workspace -- <empty or new folder>
//       Unpacks the package into <folder> and sets it up as a fresh repository
//       for the VS Code exit test: the checkout chart (charts/, values/,
//       variants/), docs/architecture.md with a marker pair, the agent
//       instructions in .github/copilot-instructions.md, .gitignore and
//       .gitattributes. Nothing is rendered or submitted.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readZip } from "./zip.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, ".github", "extensions", "helm-architecture");
const PREFIX = ".github/extensions/helm-architecture/";
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const fail = (message) => {
    console.error(`package:verify: ${message}`);
    process.exit(1);
};

const DOCS_TEMPLATE = `# Checkout architecture

The checkout chart, rendered with Helm and drawn by the Helm Architecture canvas.

## Prod diagram

<!-- helm-architecture:checkout-prod:start -->
_Not published yet._
<!-- helm-architecture:checkout-prod:end -->

Everything outside the two markers is left as it is when the diagram is published.
`;

// --- Archive integrity -----------------------------------------------------------

const version = JSON.parse(readFileSync(join(EXT, "package.json"), "utf8")).version;
const base = `helm-architecture-${version}`;
const zipPath = join(ROOT, "dist", `${base}.zip`);
if (!existsSync(zipPath)) fail(`dist/${base}.zip not found; run npm run package first`);
const zip = readFileSync(zipPath);
const manifest = JSON.parse(readFileSync(join(ROOT, "dist", `${base}.files.json`), "utf8"));
const recorded = readFileSync(join(ROOT, "dist", `${base}.zip.sha256`), "utf8").split(/\s+/)[0];
if (sha256(zip) !== recorded || recorded !== manifest.archiveSha256) fail("the archive's SHA-256 does not match its .sha256 file and file list");

const entries = readZip(zip);
const listed = new Map(manifest.files.map((f) => [f.path, f]));
if (entries.length !== listed.size) fail(`the archive has ${entries.length} files; the file list has ${listed.size}`);
for (const e of entries) {
    const f = listed.get(e.name);
    if (!f) fail(`unlisted file in the archive: ${e.name}`);
    if (!e.name.startsWith(PREFIX)) fail(`file outside ${PREFIX}: ${e.name}`);
    if (f.bytes !== e.data.length || f.sha256 !== sha256(e.data)) fail(`file differs from the list: ${e.name}`);
    const source = join(EXT, ...e.name.slice(PREFIX.length).split("/"));
    if (!existsSync(source) || !readFileSync(source).equals(e.data)) fail(`the package is older than the sources (${e.name}); run npm run package`);
}

function unpack(target) {
    for (const e of entries) {
        const out = join(target, ...e.name.split("/"));
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, e.data, { flag: "wx" });
    }
}

const fixtures = join(ROOT, "test", "fixtures");

// --- package:workspace -----------------------------------------------------------------

const wsIndex = process.argv.indexOf("--workspace");
if (wsIndex >= 0) {
    const target = resolve(process.argv[wsIndex + 1] ?? fail("--workspace needs a folder"));
    if (existsSync(target) && readdirSync(target).length) fail(`${target} is not empty`);
    const rel = relative(ROOT, target);
    if (!rel.startsWith("..") && !isAbsolute(rel)) fail("choose a folder outside this repository");
    mkdirSync(target, { recursive: true });
    unpack(target);
    for (const dir of ["charts", "values", "variants"]) cpSync(join(fixtures, "source", dir), join(target, dir), { recursive: true });
    mkdirSync(join(target, "docs"), { recursive: true });
    writeFileSync(join(target, "docs", "architecture.md"), DOCS_TEMPLATE);
    const agent = readFileSync(join(EXT, "AGENT-INSTRUCTIONS.md"), "utf8")
        .replace(/^<!-- Copy this file's contents.*-->\n/, "")
        .replace(/<!-- Fill in one entry per chart[\s\S]*?-->\n/,
            "- checkout: chart `charts/checkout`, release `checkout`, namespace `shop`, run from the repository root; "
            + "profiles: staging = `values/common.yaml`, `values/staging.yaml`; prod = `values/common.yaml`, `values/prod.yaml`. "
            + "The broken-selector case adds `variants/broken-selector.yaml` after the prod values.\n");
    writeFileSync(join(target, ".github", "copilot-instructions.md"), agent);
    writeFileSync(join(target, ".gitignore"), ".cache/\n");
    writeFileSync(join(target, ".gitattributes"), "docs/diagrams/** -text\n");
    console.log(`Clean workspace ready: ${target}`);
    console.log(`  .github/extensions/helm-architecture/  from dist/${base}.zip (${entries.length} files, SHA-256 ${recorded.slice(0, 12)}…)`);
    console.log("  charts/, values/, variants/           the checkout chart");
    console.log("  docs/architecture.md                  with the checkout-prod marker pair");
    console.log("  .github/copilot-instructions.md       from AGENT-INSTRUCTIONS.md, with the checkout chart filled in");
    process.exit(0);
}

// --- package:verify --------------------------------------------------------------------

const ws = mkdtempSync(join(tmpdir(), "helm-arch-clean-"));
let report;
try {
    unpack(ws);
    for (const [profile, dir] of [["staging", "checkout-staging-001"], ["prod", "checkout-prod-001"]]) {
        cpSync(join(fixtures, "rendered", profile), join(ws, ".cache", "helm-architecture", dir), { recursive: true });
    }
    mkdirSync(join(ws, "docs"));
    writeFileSync(join(ws, "docs", "architecture.md"), DOCS_TEMPLATE);

    const emptyBin = mkdtempSync(join(tmpdir(), "helm-arch-empty-path-"));
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
    env.PATH = emptyBin;
    const r = spawnSync(process.execPath, [
        "--import", pathToFileURL(join(ROOT, "scripts", "network-guard.mjs")).href,
        join(ROOT, "scripts", "package-smoke.mjs"), ws,
    ], { cwd: ws, env, encoding: "utf8", timeout: 120_000 });
    rmSync(emptyBin, { recursive: true, force: true });
    if (r.status !== 0 || !r.stdout) fail(`the smoke run failed (exit ${r.status}):\n${r.stderr}`);
    report = JSON.parse(r.stdout);
} finally {
    rmSync(ws, { recursive: true, force: true });
}

const out = join(ROOT, "test-results", "stage5");
mkdirSync(out, { recursive: true });
const result = { archive: `dist/${base}.zip`, archiveSha256: recorded, files: entries.length, ...report };
writeFileSync(join(out, "package-verify.json"), JSON.stringify(result, null, 2) + "\n");

console.log(`Verified dist/${base}.zip  SHA-256 ${recorded}`);
console.log(`${entries.length} files match the file list and the sources. Unpacked into an empty folder; Node.js ${report.node} (${report.platform}), PATH empty, network blocked.\n`);
for (const c of report.checks) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok || c.detail === undefined ? "" : `  (${JSON.stringify(c.detail)})`}`);
const failed = report.checks.filter((c) => !c.ok).length;
console.log(`\n${report.checks.length - failed} passed, ${failed} failed. Report: test-results/stage5/package-verify.json`);
process.exit(failed ? 1 : 0);
