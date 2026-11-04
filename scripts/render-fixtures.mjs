// Fixture generator: plays the agent's side of the workflow.
//
//   npm run fixtures:render   re-render the Helm fixtures and rewrite any contract whose manifest changed
//   npm run fixtures:check    re-render in memory and compare with the committed bytes (no writes)
//
// Helm is needed only here, never by the extension or `npm test`. For each
// case this runs, from test/fixtures/source:
//
//   helm template checkout charts/checkout --namespace shop --dry-run=client --include-crds \
//     -f values/common.yaml -f values/<profile>.yaml [-f variants/<variant>.yaml]
//
// then writes manifests.yaml through a temporary file and rename, computes its
// SHA-256 and writes contract.json last, the same order the agent follows.
// Hand-written variants under test/fixtures/variants only get their contracts
// (re)written here.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(ROOT, "test", "fixtures", "source");
const RENDERED = join(ROOT, "test", "fixtures", "rendered");
const VARIANTS = join(ROOT, "test", "fixtures", "variants");
const HELM_TIMEOUT_MS = 30_000;

const RELEASE = "checkout";
const NAMESPACE = "shop";
const CHART = "charts/checkout";

/** Rendered by Helm. */
const HELM_CASES = [
    { name: "staging", profile: "staging", values: ["values/common.yaml", "values/staging.yaml"] },
    { name: "prod", profile: "prod", values: ["values/common.yaml", "values/prod.yaml"] },
    { name: "prod-broken-selector", profile: "prod", values: ["values/common.yaml", "values/prod.yaml", "variants/broken-selector.yaml"] },
    { name: "prod-missing-secret", profile: "prod", values: ["values/common.yaml", "values/prod.yaml", "variants/missing-secret.yaml"] },
];

const FIXED_TIME = "2026-11-03T00:00:00Z";
const handProvenance = (release, profile) => ({
    producer: "other", release, profile, namespace: NAMESPACE, sourceRevision: null, generatedAt: FIXED_TIME, mode: "unknown",
});

/** Hand-written. `manifestSha256: null` means "compute it from manifestPath". */
const HAND_CASES = [
    { name: "kinds", manifestPath: "manifests.yaml", manifestSha256: null, provenance: handProvenance("edge", "kinds") },
    { name: "malformed", manifestPath: "manifests.yaml", manifestSha256: null, provenance: handProvenance(RELEASE, "prod") },
    { name: "duplicate", manifestPath: "manifests.yaml", manifestSha256: null, provenance: handProvenance(RELEASE, "prod") },
    { name: "graph", manifestPath: "manifests.yaml", manifestSha256: null, provenance: handProvenance("graph", "cases") },
    // Points at the real prod manifest with a digest that cannot match.
    { name: "digest-mismatch", manifestPath: "../../rendered/prod/manifests.yaml", manifestSha256: "0".repeat(64), provenance: handProvenance(RELEASE, "prod") },
    // Climbs out of the workspace; rejected before any read.
    { name: "path-escape", manifestPath: "../../../../../outside.yaml", manifestSha256: "0".repeat(64), provenance: handProvenance(RELEASE, "prod") },
    { name: "missing-manifest", manifestPath: "not-here.yaml", manifestSha256: "0".repeat(64), provenance: handProvenance(RELEASE, "prod") },
];

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function writeAtomic(path, bytes) {
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, path);
}

/** Rewrites contract.json unless only generatedAt would change. */
function writeContract(dir, contract) {
    const path = join(dir, "contract.json");
    if (existsSync(path)) {
        const existing = JSON.parse(readFileSync(path, "utf8"));
        const strip = (c) => JSON.stringify({ ...c, provenance: { ...c.provenance, generatedAt: null } });
        if (strip(existing) === strip(contract)) return "unchanged";
    }
    writeAtomic(path, JSON.stringify(contract, null, 2) + "\n");
    return "written";
}

function helm(args) {
    const r = spawnSync("helm", args, { cwd: SOURCE, timeout: HELM_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
    if (r.error?.code === "ENOENT") {
        console.error("Helm was not found on PATH. Install it (for example `winget install Helm.Helm`) to render fixtures.");
        process.exit(2);
    }
    if (r.error || r.status !== 0) {
        console.error(`helm ${args.join(" ")} failed (exit ${r.status ?? r.error?.code}).`);
        console.error(String(r.stderr ?? "").slice(0, 2000));
        process.exit(1);
    }
    return r.stdout;
}

function main() {
    const check = process.argv.includes("--check");
    const helmVersion = String(helm(["version", "--short"])).trim();
    console.log(`Using Helm ${helmVersion}${check ? " (check only)" : ""}`);
    let failures = 0;

    for (const c of HELM_CASES) {
        const args = ["template", RELEASE, CHART, "--namespace", NAMESPACE, "--dry-run=client", "--include-crds",
            ...c.values.flatMap((v) => ["-f", v])];
        const bytes = helm(args);
        const dir = join(RENDERED, c.name);
        const manifestPath = join(dir, "manifests.yaml");
        const digest = sha256(bytes);

        if (check) {
            const committed = existsSync(manifestPath) ? readFileSync(manifestPath) : null;
            const contract = existsSync(join(dir, "contract.json")) ? JSON.parse(readFileSync(join(dir, "contract.json"), "utf8")) : null;
            const same = committed && Buffer.compare(committed, bytes) === 0 && contract?.manifestSha256 === digest;
            console.log(`${same ? "match   " : "MISMATCH"} ${c.name}  ${digest}`);
            if (!same) failures++;
            continue;
        }

        mkdirSync(dir, { recursive: true });
        writeAtomic(manifestPath, bytes);
        const status = writeContract(dir, {
            schemaVersion: 1,
            manifestPath: "manifests.yaml",
            manifestSha256: digest,
            provenance: {
                producer: "helm",
                producerVersion: helmVersion,
                chart: CHART,
                release: RELEASE,
                profile: c.profile,
                namespace: NAMESPACE,
                values: c.values,
                sourceRevision: null,
                generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
                mode: "client",
            },
        });
        console.log(`rendered ${c.name}  ${digest}  contract ${status}`);
    }

    for (const c of HAND_CASES) {
        const dir = join(VARIANTS, c.name);
        const digest = c.manifestSha256 ?? sha256(readFileSync(join(dir, c.manifestPath)));
        const contract = { schemaVersion: 1, manifestPath: c.manifestPath, manifestSha256: digest, provenance: c.provenance };
        if (check) {
            const existing = existsSync(join(dir, "contract.json")) ? JSON.parse(readFileSync(join(dir, "contract.json"), "utf8")) : null;
            const same = existing?.manifestSha256 === digest;
            console.log(`${same ? "match   " : "MISMATCH"} variants/${c.name}`);
            if (!same) failures++;
            continue;
        }
        mkdirSync(dir, { recursive: true });
        console.log(`contract variants/${c.name}  ${writeContract(dir, contract)}`);
    }

    if (failures) {
        console.error(`${failures} fixture(s) differ from a fresh render. Run \`npm run fixtures:render\` and review the diff.`);
        process.exit(1);
    }
}

main();
