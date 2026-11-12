// Release packaging: builds the installable archive of the extension.
//
//   npm run package
//
// Writes, under dist/:
//   helm-architecture-<version>.zip          .github/extensions/helm-architecture/ with its pinned
//                                            production dependencies; unzip at a repository root
//   helm-architecture-<version>.files.json   every packaged file with its size and SHA-256
//   helm-architecture-<version>.zip.sha256   the archive's own SHA-256
//
// Before packaging, the script checks that package.json pins exact versions,
// that the lockfile and node_modules agree with them, and that no
// development-only files are inside the extension folder.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { writeZip } from "./zip.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, ".github", "extensions", "helm-architecture");
const PREFIX = ".github/extensions/helm-architecture/";
const DIST = join(ROOT, "dist");

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const fail = (message) => {
    console.error(`package: ${message}`);
    process.exit(1);
};

// Not shipped: platform-specific npm shims, and anything that should never be in a release.
const SKIP_DIRS = new Set([".bin", ".cache", "test-results"]);
const SKIP_FILES = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$|\.tmp$|\.log$/i;
const DEV_ONLY = /\.(test|spec)\.m?js$/;

function collect(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, entry.name);
        if (entry.isSymbolicLink()) fail(`symbolic links are not packaged: ${relative(EXT, abs)}`);
        if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name)) out.push(...collect(abs));
            continue;
        }
        const rel = relative(EXT, abs).split(sep).join("/");
        if (SKIP_FILES.test(rel)) continue;
        if (DEV_ONLY.test(rel)) fail(`development-only file inside the extension: ${rel}`);
        out.push(rel);
    }
    return out;
}

// --- Pinned dependencies -----------------------------------------------------------

const pkg = JSON.parse(readFileSync(join(EXT, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(EXT, "package-lock.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) fail(`package.json version must be x.y.z, not ${pkg.version}`);
if (lock.version !== pkg.version || lock.packages?.[""]?.version !== pkg.version) fail("package-lock.json version differs from package.json");
const dependencies = {};
for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
    if (!/^\d+\.\d+\.\d+$/.test(range)) fail(`${name} must be pinned to an exact version, not ${range}`);
    const locked = lock.packages?.[`node_modules/${name}`];
    if (locked?.version !== range) fail(`${name}: package-lock.json has ${locked?.version}, package.json pins ${range}`);
    const installedPath = join(EXT, "node_modules", ...name.split("/"), "package.json");
    if (!existsSync(installedPath)) fail(`${name} is not installed; run npm run setup`);
    const installed = JSON.parse(readFileSync(installedPath, "utf8")).version;
    if (installed !== range) fail(`${name}: node_modules has ${installed}, package.json pins ${range}; run npm run setup`);
    dependencies[name] = { version: range, integrity: locked.integrity };
}
const extraModules = Object.keys(lock.packages).filter((k) => k.startsWith("node_modules/") && !(k.slice(13) in dependencies));
if (extraModules.length) fail(`unexpected locked packages: ${extraModules.join(", ")}`);

// --- Archive -----------------------------------------------------------------------

const files = collect(EXT).sort();
for (const required of ["extension.mjs", "package.json", "package-lock.json", "INSTALL.md", "AGENT-INSTRUCTIONS.md",
    "lib/canvas.mjs", "lib/view-file.mjs", "lib/render-worker.mjs", "lib/parse-worker.mjs", "panel/index.html", "panel/panel.js", "panel/panel.css",
    "assets/icons/registry.json"]) {
    if (!files.includes(required)) fail(`missing required file: ${required}`);
}
const entries = files.map((rel) => ({ name: PREFIX + rel, data: readFileSync(join(EXT, ...rel.split("/"))) }));
const zip = writeZip(entries);

mkdirSync(DIST, { recursive: true });
const base = `helm-architecture-${pkg.version}`;
const manifest = {
    name: "helm-architecture",
    version: pkg.version,
    archive: `${base}.zip`,
    archiveSha256: sha256(zip),
    installAt: PREFIX,
    node: { tested: process.version },
    dependencies,
    files: entries.map((e) => ({ path: e.name, bytes: e.data.length, sha256: sha256(e.data) })),
    totalBytes: entries.reduce((n, e) => n + e.data.length, 0),
};
writeFileSync(join(DIST, `${base}.zip`), zip);
writeFileSync(join(DIST, `${base}.files.json`), JSON.stringify(manifest, null, 2) + "\n");
writeFileSync(join(DIST, `${base}.zip.sha256`), `${manifest.archiveSha256}  ${base}.zip\n`);

console.log(`Wrote dist/${base}.zip (${zip.length} bytes, ${entries.length} files, ${manifest.totalBytes} bytes unpacked)`);
console.log(`SHA-256 ${manifest.archiveSha256}`);
console.log(`File list: dist/${base}.files.json`);
