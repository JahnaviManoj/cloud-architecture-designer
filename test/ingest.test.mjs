// Contract validation, workspace paths, YAML parsing, Kubernetes projection, limits, panel state and secret hygiene.
// Run with `npm test`. No Copilot host, Helm or network is required.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { request } from "node:http";
import {
    cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCanvasOptions } from "../.github/extensions/cloud-architecture-designer/lib/canvas.mjs";
import { parseContract, isRfc3339 } from "../.github/extensions/cloud-architecture-designer/lib/contract.mjs";
import { parseStrictJson } from "../.github/extensions/cloud-architecture-designer/lib/strict-json.mjs";
import {
    DEFAULT_LIMITS, ParseJobs, fitResponse,
} from "../.github/extensions/cloud-architecture-designer/lib/ingest.mjs";
import { parseManifest } from "../.github/extensions/cloud-architecture-designer/lib/manifests.mjs";
import { CACHE_GITIGNORE, ReportStore } from "../.github/extensions/cloud-architecture-designer/lib/reports.mjs";
import { readWorkspaceFile } from "../.github/extensions/cloud-architecture-designer/lib/paths.mjs";
import {
    resourceId, splitApiVersion, isValidLabelKey, BUILTIN_SCOPES,
} from "../.github/extensions/cloud-architecture-designer/lib/kubernetes.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIX = "test/fixtures";
const SENTINELS = [/HELM_ARCH_SENTINEL_9f2c41/, /SEVMTV9BUkNIX1NFTlRJTkVMXzlmMmM0MQ/]; // raw and base64

const PROD_IDS = [
    "k8s/apps/Deployment/namespaced/shop/checkout",
    "k8s/core/ConfigMap/namespaced/shop/fixture-info",
    "k8s/core/Secret/namespaced/shop/checkout",
    "k8s/core/Service/namespaced/shop/checkout",
    "k8s/networking.k8s.io/Ingress/namespaced/shop/checkout",
];
const STAGING_IDS = PROD_IDS.filter((id) => !id.includes("/Ingress/"));

// --- Harness -------------------------------------------------------------------

const canvases = [];
const temps = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    for (const dir of temps) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

let nextId = 1;
async function openInstance(workspace = ROOT, opts = {}) {
    const c = createCanvasOptions(opts);
    canvases.push(c);
    const instanceId = `s1-${nextId++}`;
    const { url } = await c.options.open({ instanceId, session: { workingDirectory: workspace } });
    return { instance: await c.instances.get(instanceId), url, canvas: c, instanceId };
}

function tempWorkspace() {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cloud-arch-ws-")));
    temps.push(dir);
    return dir;
}

const provenance = (overrides = {}) => ({
    producer: "helm", producerVersion: "v4.3.1", chart: "charts/checkout", release: "checkout", profile: "prod",
    namespace: "shop", values: ["values/common.yaml", "values/prod.yaml"], sourceRevision: null,
    generatedAt: "2026-11-01T12:00:00Z", mode: "client", ...overrides,
});

/** Writes manifests.yaml and contract.json (contract last) under <ws>/<dir>. Returns the contract path. */
function writeSubmission(ws, dir, manifest, { contract = {}, rawContract } = {}) {
    const abs = join(ws, dir);
    mkdirSync(abs, { recursive: true });
    const bytes = Buffer.isBuffer(manifest) ? manifest : Buffer.from(manifest, "utf8");
    writeFileSync(join(abs, "manifests.yaml"), bytes);
    const body = rawContract ?? JSON.stringify({
        schemaVersion: 1, manifestPath: "manifests.yaml", provenance: provenance(), ...contract,
    });
    writeFileSync(join(abs, "contract.json"), body);
    return `${dir}/contract.json`;
}

function get(url) {
    const u = new URL(url);
    return new Promise((resolveGet, reject) => {
        const req = request({ hostname: u.hostname, port: u.port, path: u.pathname, agent: false }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolveGet({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
        });
        req.on("error", reject);
        req.end();
    });
}

const ids = (snapshot) => snapshot.resources.map((r) => r.id);
const assertNoSentinel = (label, text) => {
    for (const s of SENTINELS) assert.doesNotMatch(text, s, `${label} leaked the sentinel`);
};

// --- Fixture ingestion -----------------------------------------------------------

test("staging and prod fixtures ingest through contract paths without a digest", async () => {
    const { instance, url } = await openInstance(ROOT, { now: () => new Date("2026-11-03T10:00:00Z") });

    const staging = await instance.ingest({ contractPath: `${FIX}/rendered/staging/contract.json` });
    assert.equal(staging.ok, true, JSON.stringify(staging));
    assert.equal(staging.revision, 1);
    assert.equal(staging.profile, "staging");
    assert.match(staging.renderId, /^r-[0-9a-f]{16}$/);
    const stagingSnap = instance.activeSnapshot;
    assert.deepEqual(ids(stagingSnap), STAGING_IDS);

    const prod = await instance.ingest({ contractPath: `${FIX}/rendered/prod/contract.json` });
    assert.equal(prod.ok, true, JSON.stringify(prod));
    assert.equal(prod.revision, 2);
    assert.notEqual(prod.renderId, staging.renderId);
    const prodSnap = instance.activeSnapshot;
    assert.deepEqual(ids(prodSnap), PROD_IDS);
    assert.deepEqual(ids(prodSnap).filter((id) => !ids(stagingSnap).includes(id)),
        ["k8s/networking.k8s.io/Ingress/namespaced/shop/checkout"], "Ingress is the only prod-only resource");

    assert.equal(stagingSnap.resources.length, 4);
    assert.equal(prodSnap.resources.length, 5);

    // Contracts have three top-level fields.
    for (const [name, snap] of [["staging", stagingSnap], ["prod", prodSnap]]) {
        const bytes = readFileSync(join(ROOT, FIX, "rendered", name, "manifests.yaml"));
        const contract = JSON.parse(readFileSync(join(ROOT, FIX, "rendered", name, "contract.json"), "utf8"));
        assert.deepEqual(Object.keys(contract), ["schemaVersion", "manifestPath", "provenance"]);
        assert.equal(snap.manifestBytes, bytes.length);
        assert.deepEqual(snap.provenance, { ...contract.provenance });
    }
    assert.equal(prodSnap.receivedAt, "2026-11-03T10:00:00.000Z");
    assert.equal(instance.snapshots.size, 2, "both snapshots are retained");
});

test("prod projection keeps identity, template provenance and allowlisted fields only", async () => {
    const { instance } = await openInstance();
    await instance.ingest({ contractPath: `${FIX}/rendered/prod/contract.json` });
    const byKind = Object.fromEntries(instance.activeSnapshot.resources.map((r) => [r.kind, r]));

    assert.deepEqual(byKind.Deployment.sources, [{ document: 4, item: null, template: "checkout/templates/deployment.yaml" }]);
    assert.equal(byKind.ConfigMap.sources[0].template, "checkout/charts/fixture-info/templates/configmap.yaml", "subchart template path");
    for (const r of Object.values(byKind)) {
        assert.equal(r.namespace, "shop", "namespace from provenance fallback");
        assert.equal(r.scope, "namespaced");
    }
    assert.deepEqual(byKind.Deployment.attributes, {
        replicas: { value: 3, pointer: "/spec/replicas" },
        podTemplate: { pointer: "/spec/template", labelsPointer: "/spec/template/metadata/labels", labels: { app: "checkout" } },
        references: [{ type: "secret", name: "checkout", pointer: "/spec/template/spec/containers/0/envFrom/0/secretRef/name" }],
    }, "tier label is dropped because no Service selects on it");
    assert.deepEqual(byKind.Service.attributes, {
        selector: { pointer: "/spec/selector", matchLabels: { app: "checkout" } },
        ports: [{ name: "http", protocol: "TCP", port: 80, targetPort: "http", pointer: "/spec/ports/0" }],
    });
    assert.deepEqual(byKind.Ingress.attributes, {
        backends: [{ service: "checkout", port: { name: "http" }, pointer: "/spec/rules/0/http/paths/0/backend/service" }],
        resourceBackends: [],
    });
    assert.deepEqual(byKind.Secret.attributes, {}, "no Secret payload or keys are retained");
    assert.deepEqual(byKind.ConfigMap.attributes, {}, "no ConfigMap payload is retained");
});

test("staging declares 1 replica; the broken-selector and missing-Secret variants ingest", async () => {
    const { instance } = await openInstance();
    await instance.ingest({ contractPath: `${FIX}/rendered/staging/contract.json` });
    const deployment = instance.activeSnapshot.resources.find((r) => r.kind === "Deployment");
    assert.equal(deployment.attributes.replicas.value, 1);

    const broken = await instance.ingest({ contractPath: `${FIX}/rendered/prod-broken-selector/contract.json` });
    assert.equal(broken.ok, true);
    assert.deepEqual(ids(instance.activeSnapshot), PROD_IDS);
    const service = instance.activeSnapshot.resources.find((r) => r.kind === "Service");
    assert.deepEqual(service.attributes.selector.matchLabels, { app: "checkout-wrong" });

    const missing = await instance.ingest({ contractPath: `${FIX}/rendered/prod-missing-secret/contract.json` });
    assert.equal(missing.ok, true);
    assert.deepEqual(ids(instance.activeSnapshot), PROD_IDS.filter((id) => !id.includes("/Secret/")));
    const dep = instance.activeSnapshot.resources.find((r) => r.kind === "Deployment");
    assert.equal(dep.attributes.references[0].name, "checkout", "the dangling reference is kept for the graph to report");
});

test("the canvas makes Git ignore its folder, never replaces an existing .gitignore and never writes through a link", async (t) => {
    const ws = tempWorkspace();
    await openInstance(ws);
    const ignore = join(ws, ".cache", "cloud-architecture-designer", ".gitignore");
    assert.equal(readFileSync(ignore, "utf8"), CACHE_GITIGNORE);

    const own = tempWorkspace();
    mkdirSync(join(own, ".cache", "cloud-architecture-designer"), { recursive: true });
    writeFileSync(join(own, ".cache", "cloud-architecture-designer", ".gitignore"), "mine\n");
    await openInstance(own);
    assert.equal(readFileSync(join(own, ".cache", "cloud-architecture-designer", ".gitignore"), "utf8"), "mine\n");

    // Its folder is a link to another folder of the project: nothing is written there.
    const linked = tempWorkspace();
    mkdirSync(join(linked, "src"));
    mkdirSync(join(linked, ".cache"));
    symlinkSync(join(linked, "src"), join(linked, ".cache", "cloud-architecture-designer"), process.platform === "win32" ? "junction" : "dir");
    await openInstance(linked);
    assert.deepEqual(readdirSync(join(linked, "src")), []);

    // Git itself agrees, in a repository with no .gitignore of its own.
    if (spawnSync("git", ["init", "-q"], { cwd: ws }).status !== 0) {
        t.diagnostic("git is not available; the check-ignore step was skipped");
        return;
    }
    const render = ".cache/cloud-architecture-designer/checkout-prod-001/manifests.yaml";
    assert.equal(spawnSync("git", ["check-ignore", "-q", render], { cwd: ws }).status, 0, "a render file is ignored");

    // A .gitignore that ignores nothing: each submission warns until Git ignores the folder.
    const notIgnored = (res) => res.diagnostics.some((d) => d.code === "CACHE_NOT_IGNORED");
    spawnSync("git", ["init", "-q"], { cwd: own });
    cpSync(join(ROOT, "test", "fixtures", "rendered", "prod"), join(own, "prod"), { recursive: true });
    const { instance } = await openInstance(own);
    const first = await instance.ingest({ contractPath: "prod/contract.json" });
    assert.equal(first.ok, true, first.message);
    assert.ok(notIgnored(first), JSON.stringify(first.diagnostics));
    writeFileSync(join(own, ".gitignore"), ".cache/\n");
    assert.ok(!notIgnored(await instance.ingest({ contractPath: "prod/contract.json" })), "no warning once .cache/ is ignored");
});

test("on macOS and Linux the canvas's folder is readable only by its owner", { skip: process.platform === "win32" && "Windows has no POSIX permissions" }, async () => {
    const ws = tempWorkspace();
    mkdirSync(join(ws, ".cache", "cloud-architecture-designer"), { recursive: true, mode: 0o755 });
    await openInstance(ws);
    assert.equal(statSync(join(ws, ".cache", "cloud-architecture-designer")).mode & 0o777, 0o700);
});

test("a snapshot survives deletion of its contract and manifest files", async () => {
    const ws = tempWorkspace();
    const dir = join(ws, ".cache", "cloud-architecture-designer", "checkout-prod-001");
    mkdirSync(dir, { recursive: true });
    cpSync(join(ROOT, FIX, "rendered", "prod"), dir, { recursive: true });
    const { instance, url } = await openInstance(ws);

    const res = await instance.ingest({ contractPath: ".cache/cloud-architecture-designer/checkout-prod-001/contract.json" });
    assert.equal(res.ok, true, JSON.stringify(res));
    rmSync(join(ws, ".cache"), { recursive: true, force: true });

    const snap = instance.snapshots.get(res.renderId);
    assert.deepEqual(ids(snap), PROD_IDS);
    const state = JSON.parse((await get(url + "state.json")).body);
    assert.equal(state.snapshot.renderId, res.renderId);
    assert.equal(state.snapshot.resources.length, 5);
});

test("edge-case kinds: Lists, empty documents, scopes, CRDs, hooks, CronJob nesting and references", async () => {
    const { instance } = await openInstance();
    const res = await instance.ingest({ contractPath: `${FIX}/variants/kinds/contract.json` });
    assert.equal(res.ok, true, JSON.stringify(res));
    const snap = instance.activeSnapshot;
    assert.deepEqual(ids(snap), [
        "k8s/apiextensions.k8s.io/CustomResourceDefinition/cluster/~/widgets.example.com",
        "k8s/batch/CronJob/namespaced/jobs/nightly",
        "k8s/batch/Job/namespaced/shop/migrate",
        "k8s/core/ConfigMap/namespaced/shop/from-list",
        "k8s/core/Namespace/cluster/~/shop",
        "k8s/core/Pod/namespaced/jobs/debug",
        "k8s/core/Service/namespaced/jobs/nightly",
        "k8s/core/ServiceAccount/namespaced/shop/from-list",
        "k8s/example.com/Widget/namespaced/shop/blue",
        "k8s/other.example.com/Gadget/unknown/tools/explicit",
        "k8s/other.example.com/Gadget/unknown/~/floating",
        "k8s/rbac.authorization.k8s.io/ClusterRole/cluster/~/reader",
    ]);
    const find = (id) => snap.resources.find((r) => r.id.endsWith(id));

    assert.deepEqual(find("ConfigMap/namespaced/shop/from-list").sources, [{ document: 1, item: 0, template: null }]);
    assert.equal(find("ClusterRole/cluster/~/reader").namespace, null);
    assert.equal(find("Namespace/cluster/~/shop").sources[0].template, "edge/templates/namespace.yaml");
    assert.deepEqual(find("Job/namespaced/shop/migrate").hook, { events: ["pre-install", "pre-upgrade"] });

    const cron = find("CronJob/namespaced/jobs/nightly");
    assert.equal(cron.attributes.podTemplate.pointer, "/spec/jobTemplate/spec/template");
    assert.deepEqual(cron.attributes.podTemplate.labels, { app: "nightly" }, "only selector keys are kept");
    assert.deepEqual(cron.attributes.references.map((r) => `${r.type}:${r.name}`).sort(), [
        "configMap:nightly-config", "configMap:nightly-env", "persistentVolumeClaim:nightly-data",
        "secret:init-secret", "secret:nightly-secret",
    ], "volumes, projected sources, envFrom and initContainer env; no imagePullSecrets");
    assert.ok(cron.attributes.references.every((r) => r.pointer.startsWith("/spec/jobTemplate/spec/template/spec/")));
    assert.deepEqual(find("Pod/namespaced/jobs/debug").attributes.podTemplate.labels, { app: "nightly" });

    // Ingestion diagnostics only; the graph adds MISSING_TARGET for the CronJob's five unrendered references.
    assert.equal(snap.diagnostics.filter((d) => d.code === "MISSING_TARGET").length, 5);
    const codes = snap.diagnostics.filter((d) => d.code !== "MISSING_TARGET").map((d) => `${d.code}@${d.document}`);
    assert.deepEqual(codes, [
        "UNSUPPORTED_OBJECT@9", "UNSUPPORTED_DOCUMENT@14", "NAMESPACE_IGNORED@4", "UNKNOWN_SCOPE@7", "UNKNOWN_SCOPE@8",
    ]);
    assert.match(snap.diagnostics[0].message, /generateName/);
});

// --- Rejections ------------------------------------------------------------------

test("rejected submissions return distinct codes and install no snapshot", async () => {
    const { instance } = await openInstance();
    const cases = [
        [{ contractPath: `${FIX}/variants/path-escape/contract.json` }, "PATH_OUTSIDE_WORKSPACE"],
        [{ contractPath: `${FIX}/variants/missing-manifest/contract.json` }, "FILE_READ_FAILED"],
        [{ contractPath: `${FIX}/variants/malformed/contract.json` }, "YAML_PARSE_FAILED"],
        [{ contractPath: `${FIX}/variants/duplicate/contract.json` }, "DUPLICATE_OBJECT"],
        [{ contractPath: "test/fixtures/does-not-exist/contract.json" }, "FILE_READ_FAILED"],
        [{ contractPath: "../outside/contract.json" }, "PATH_OUTSIDE_WORKSPACE"],
        [{ contractPath: "a/../../outside.json" }, "PATH_OUTSIDE_WORKSPACE"],
        [{ contractPath: "C:/Windows/win.ini" }, "INVALID_INPUT"],
        [{ contractPath: "C:relative.json" }, "INVALID_INPUT"],
        [{ contractPath: "/etc/passwd" }, "INVALID_INPUT"],
        [{ contractPath: "\\\\server\\share\\c.json" }, "INVALID_INPUT"],
        [{ contractPath: "file:///etc/passwd" }, "INVALID_INPUT"],
        [{ contractPath: "" }, "INVALID_INPUT"],
        [{ contractPath: "a\u0000b" }, "INVALID_INPUT"],
        [{ contractPath: "." }, "FILE_READ_FAILED"],
        [{ contractPath: `${FIX}/rendered` }, "FILE_READ_FAILED"],
        [{}, "INVALID_INPUT"],
        [{ contractPath: 3 }, "INVALID_INPUT"],
        [{ contractPath: "x.json", instanceId: "other" }, "INVALID_INPUT"],
        [[], "INVALID_INPUT"],
    ];
    for (const [input, code] of cases) {
        const res = await instance.ingest(input);
        assert.equal(res.ok, false, JSON.stringify(input));
        assert.equal(res.code, code, `${JSON.stringify(input)} → ${res.code}: ${res.message}`);
        assert.equal(res.renderId, null);
        assert.equal(res.revision, 0);
        assert.ok(Buffer.byteLength(JSON.stringify(res)) < 4096);
    }
    assert.equal(instance.snapshots.size, 0);
});

test("malformed YAML reports a position without echoing the payload", async () => {
    const { instance } = await openInstance();
    const res = await instance.ingest({ contractPath: `${FIX}/variants/malformed/contract.json` });
    assert.equal(res.code, "YAML_PARSE_FAILED");
    assert.ok(res.diagnostics.length >= 1);
    const first = res.diagnostics[0];
    assert.equal(first.document, 2);
    assert.equal(first.line, 19);
    assert.match(first.code, /^YAML_/);
    assertNoSentinel("malformed response", JSON.stringify(res));
    assertNoSentinel("malformed panel state", JSON.stringify(instance.snapshot()));
});

test("a failure after a success keeps the last good snapshot and its revision", async () => {
    const { instance, url } = await openInstance();
    const good = await instance.ingest({ contractPath: `${FIX}/rendered/prod/contract.json` });
    const bad = await instance.ingest({ contractPath: `${FIX}/variants/malformed/contract.json` });
    assert.equal(bad.ok, false);
    assert.equal(bad.state, "failed");
    assert.equal(bad.renderId, good.renderId);
    assert.equal(bad.revision, good.revision);

    const state = JSON.parse((await get(url + "state.json")).body);
    assert.equal(state.status, "failed");
    assert.equal(state.error.code, "YAML_PARSE_FAILED");
    assert.ok(state.errorDiagnostics.length >= 1);
    assert.equal(state.snapshot.renderId, good.renderId, "panel still describes the last good snapshot");
    assert.equal(state.snapshot.activatedAtRevision, good.revision);
    assertNoSentinel("state.json", JSON.stringify(state));

    const again = await instance.ingest({ contractPath: `${FIX}/rendered/prod/contract.json` });
    assert.equal(again.ok, true);
    assert.equal(again.revision, good.revision + 1);
    assert.notEqual(again.renderId, good.renderId, "every successful submission gets a new render ID");
});

test("at most 10 snapshots are retained; the active one is never evicted", async () => {
    const { instance } = await openInstance();
    const renderIds = [];
    for (let i = 0; i < 12; i++) {
        const res = await instance.ingest({ contractPath: `${FIX}/rendered/${i % 2 ? "prod" : "staging"}/contract.json` });
        renderIds.push(res.renderId);
    }
    assert.equal(instance.snapshots.size, 10);
    assert.deepEqual([...instance.snapshots.keys()], renderIds.slice(2), "oldest evicted first");
    assert.equal(instance.activeRenderId, renderIds.at(-1));
});

test("a named pipe or a folder is refused at once, without waiting for a writer", { skip: process.platform === "win32" && "named pipes (FIFOs) do not exist on Windows" }, async () => {
    const ws = tempWorkspace();
    const mkfifo = (rel) => {
        const r = spawnSync("mkfifo", [join(ws, rel)]);
        assert.equal(r.status, 0, `mkfifo ${rel}: ${r.stderr}`);
    };
    const { instance } = await openInstance(ws);
    const refuseQuickly = async (contractPath, field) => {
        const started = Date.now();
        const res = await instance.ingest({ contractPath });
        assert.ok(Date.now() - started < 1000, `${field} was refused within one second`);
        assert.equal(res.code, "FILE_READ_FAILED", res.message);
        assert.match(res.message, new RegExp(`^${field} is not a regular file`));
    };

    // The contract itself is a FIFO with no writer.
    mkdirSync(join(ws, "fifo-contract"));
    mkfifo("fifo-contract/contract.json");
    await refuseQuickly("fifo-contract/contract.json", "contractPath");

    // A valid contract whose manifest is a FIFO.
    const contractPath = writeSubmission(ws, "fifo-manifest", readFileSync(join(ROOT, FIX, "rendered/prod/manifests.yaml")));
    rmSync(join(ws, "fifo-manifest", "manifests.yaml"));
    mkfifo("fifo-manifest/manifests.yaml");
    await refuseQuickly(contractPath, "manifestPath");

    // A folder is refused the same way (also pinned by the rejection table above).
    mkdirSync(join(ws, "folder-contract", "contract.json"), { recursive: true });
    await refuseQuickly("folder-contract/contract.json", "contractPath");

    // The extension is not stuck: a valid submission still succeeds.
    const ok = await instance.ingest({ contractPath: writeSubmission(ws, "valid", readFileSync(join(ROOT, FIX, "rendered/prod/manifests.yaml"))) });
    assert.equal(ok.ok, true, ok.message);
    assert.equal(ok.revision, 1);
});

// --- Contract validation ---------------------------------------------------------

test("contract validation rejects unknown, missing and malformed fields with pointers", () => {
    const base = { schemaVersion: 1, manifestPath: "manifests.yaml", provenance: provenance() };
    const parse = (value) => parseContract(Buffer.from(typeof value === "string" ? value : JSON.stringify(value)));
    assert.equal(parse(base).provenance.release, "checkout");
    // Release names follow Helm's rule; profiles keep the canvas's own.
    for (const release of ["2fa-service", "payments.eu", "r".repeat(53)]) {
        assert.equal(parse({ ...base, provenance: provenance({ release }) }).provenance.release, release);
    }
    for (const release of ["-bad", "bad-", "a..b", ".a", "r".repeat(54)]) {
        assert.throws(() => parse({ ...base, provenance: provenance({ release }) }),
            (e) => e.diagnostics.some((d) => d.pointer === "/provenance/release"), release);
    }

    const bad = [
        [{ ...base, extra: 1 }, "/extra", "CONTRACT_UNKNOWN_FIELD"],
        [{ ...base, provenance: provenance({ cmd: "rm -rf /" }) }, "/provenance/cmd", "CONTRACT_UNKNOWN_FIELD"],
        [{ ...base, schemaVersion: 2 }, "/schemaVersion", "CONTRACT_SCHEMA_UNSUPPORTED"],
        [{ ...base, schemaVersion: "1" }, "/schemaVersion", "CONTRACT_SCHEMA_UNSUPPORTED"],
        [(({ manifestPath, ...rest }) => rest)(base), "/manifestPath", "CONTRACT_MISSING_FIELD"],
        [{ ...base, provenance: provenance({ release: "Checkout" }) }, "/provenance/release", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ profile: "prod_eu" }) }, "/provenance/profile", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ profile: "p".repeat(41) }) }, "/provenance/profile", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ namespace: "Shop" }) }, "/provenance/namespace", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ producer: "kustomize" }) }, "/provenance/producer", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ mode: "server" }) }, "/provenance/mode", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ generatedAt: "2026-02-30T00:00:00Z" }) }, "/provenance/generatedAt", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ generatedAt: "yesterday" }) }, "/provenance/generatedAt", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ values: "values/prod.yaml" }) }, "/provenance/values", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ sourceRevision: 42 }) }, "/provenance/sourceRevision", "CONTRACT_FIELD_INVALID"],
        [{ ...base, provenance: provenance({ chart: "a\u202Eb" }) }, "/provenance/chart", "CONTRACT_FIELD_INVALID"],
    ];
    for (const [value, pointer, code] of bad) {
        assert.throws(() => parse(value), (err) => {
            assert.equal(err.code, "CONTRACT_INVALID");
            assert.ok(err.diagnostics.some((d) => d.pointer === pointer && d.code === code),
                `${pointer} ${code} in ${JSON.stringify(err.diagnostics)}`);
            return true;
        });
    }
    const { generatedAt, ...noTime } = provenance();
    assert.throws(() => parse({ ...base, provenance: noTime }), (e) => e.diagnostics[0].pointer === "/provenance/generatedAt");
    // Optional fields may be absent and normalize to null.
    const minimal = parse({ ...base, provenance: { producer: "other", release: "r", profile: "p", namespace: "n", generatedAt, mode: "unknown" } });
    assert.deepEqual([minimal.provenance.chart, minimal.provenance.values, minimal.provenance.sourceRevision, minimal.provenance.producerVersion], [null, null, null, null]);
});

test("contract JSON is strict: duplicate keys, syntax errors and encodings", () => {
    const parse = (text) => parseContract(Buffer.from(text));
    assert.throws(() => parse('{"schemaVersion":1,"schemaVersion":1}'), (e) =>
        e.code === "CONTRACT_INVALID" && e.diagnostics[0].code === "CONTRACT_DUPLICATE_KEY" && e.diagnostics[0].pointer === "/schemaVersion");
    assert.throws(() => parse('{"provenance":{"release":"a","release":"b"}}'), (e) => e.diagnostics[0].pointer === "/provenance/release");
    assert.throws(() => parse('{"a":1,}'), (e) => e.diagnostics[0].code === "CONTRACT_JSON_SYNTAX" && e.diagnostics[0].line === 1);
    assert.throws(() => parse("{\n  'a': 1\n}"), (e) => e.diagnostics[0].line === 2 && e.diagnostics[0].column === 3);
    assert.throws(() => parse('{"__proto__": {"polluted": true}}'), (e) => e.diagnostics.some((d) => d.code === "CONTRACT_UNKNOWN_FIELD"));
    assert.equal(({}).polluted, undefined);
    assert.throws(() => parseContract(Buffer.from([0x7b, 0xff, 0x7d])), (e) => e.code === "CONTRACT_INVALID" && /UTF-8/.test(e.message));
    // A byte-order mark (as PowerShell writes) is accepted.
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(readFileSync(join(ROOT, FIX, "rendered/prod/contract.json")))]);
    assert.equal(parseContract(bom).provenance.profile, "prod");
    // Same values as JSON.parse on valid input.
    for (const text of ['{"a":[1,-2.5e3,true,false,null,"x\\u00e9\\n"],"b":{}}', "[]", '"s"', "0"]) {
        assert.deepEqual(JSON.parse(JSON.stringify(parseStrictJson(text))), JSON.parse(text));
    }
    assert.throws(() => parseStrictJson("[".repeat(40) + "]".repeat(40)), /deeper/);
});

test("RFC 3339 timestamps", () => {
    for (const ok of ["2026-11-01T12:00:00Z", "2026-11-01t12:00:00.123456z", "2024-02-29T23:59:60+05:30", "2026-01-01T00:00:00-00:00"]) {
        assert.ok(isRfc3339(ok), ok);
    }
    for (const bad of ["2026-11-01", "2026-11-01 12:00:00Z", "2026-13-01T00:00:00Z", "2025-02-29T00:00:00Z", "2026-11-01T24:00:00Z", "2026-11-01T12:00:00+24:00", "2026-11-01T12:00:00"]) {
        assert.ok(!isRfc3339(bad), bad);
    }
});

// --- Paths and links -------------------------------------------------------------

/**
 * Prepares `rel` in `ws` to be swapped for a link to `target`: the link is made at a spare name now
 * (null when links cannot be made here), and the returned function swaps it into place.
 */
function swapForLink(ws, rel, target) {
    const spare = join(ws, `${rel}-link`);
    try {
        // A directory junction needs no elevation on Windows; elsewhere this is a directory symlink.
        symlinkSync(target, spare, process.platform === "win32" ? "junction" : "dir");
    } catch {
        return null;
    }
    return () => {
        renameSync(join(ws, rel), join(ws, `${rel}-old`));
        renameSync(spare, join(ws, rel));
    };
}

test("a folder swapped for a link between the checks and the open is not read", async (t) => {
    const ws = tempWorkspace();
    const outside = tempWorkspace();
    writeSubmission(ws, "run", "inside\n");
    writeSubmission(outside, "run", "outside: secret\n");
    const swap = swapForLink(ws, "run", join(outside, "run"));
    if (!swap) return t.skip("cannot create links here");
    assert.throws(() => readWorkspaceFile(ws, join(ws, "run", "manifests.yaml"), { maxBytes: 1000, field: "manifestPath", beforeOpen: swap }),
        (e) => e.code === "FILE_READ_FAILED" && /replaced/.test(e.message));
});

test("report files are not written or deleted through a report folder swapped for a link", async (t) => {
    const ws = tempWorkspace();
    const outside = tempWorkspace();
    const store = new ReportStore(ws);
    const name = store.write("first.json", { n: 1 }).split("/").at(-2); // .cache/cloud-architecture-designer/reports/<name>/first.json
    mkdirSync(join(outside, name));
    writeFileSync(join(outside, name, "keep.txt"), "keep");
    const swap = swapForLink(join(ws, ".cache", "cloud-architecture-designer"), "reports", outside);
    if (!swap) return t.skip("cannot create links here");
    swap();
    assert.throws(() => store.write("second.json", { n: 2 }), (e) => e.code === "WRITE_FAILED");
    store.dispose();
    assert.deepEqual(readdirSync(join(outside, name)), ["keep.txt"], "nothing written or deleted outside");
});

test("a link inside the workspace that points outside it is rejected", async (t) => {
    const ws = tempWorkspace();
    const outside = tempWorkspace();
    writeSubmission(outside, "sub", "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: x\n");
    try {
        // A directory junction needs no elevation on Windows; elsewhere this is a directory symlink.
        symlinkSync(join(outside, "sub"), join(ws, "linked"), process.platform === "win32" ? "junction" : "dir");
    } catch (err) {
        t.skip(`cannot create links here: ${err.code}`);
        return;
    }
    const { instance } = await openInstance(ws);
    const res = await instance.ingest({ contractPath: "linked/contract.json" });
    assert.equal(res.code, "PATH_OUTSIDE_WORKSPACE");

    // manifestPath may point anywhere inside the workspace, relative to the contract.
    const bytes = readFileSync(join(ROOT, FIX, "rendered/prod/manifests.yaml"));
    mkdirSync(join(ws, "m"), { recursive: true });
    writeFileSync(join(ws, "m", "prod.yaml"), bytes);
    writeSubmission(ws, "c/deep", "unused", { contract: { manifestPath: "../../m/prod.yaml" } });
    const ok = await instance.ingest({ contractPath: "c\\deep\\contract.json" });
    assert.equal(ok.ok, true, JSON.stringify(ok));

    writeSubmission(ws, "c/esc", "unused", { contract: { manifestPath: "../../../outside.yaml" } });
    assert.equal((await instance.ingest({ contractPath: "c/esc/contract.json" })).code, "PATH_OUTSIDE_WORKSPACE");
    writeSubmission(ws, "c/abs", "unused", { contract: { manifestPath: join(outside, "sub", "manifests.yaml") } });
    assert.equal((await instance.ingest({ contractPath: "c/abs/contract.json" })).code, "INVALID_INPUT");
});

test("an instance without a workspace folder reports NO_WORKSPACE", async () => {
    const { instance } = await openInstance(null);
    const res = await instance.ingest({ contractPath: "x/contract.json" });
    assert.equal(res.code, "NO_WORKSPACE");
});

// --- Limits ----------------------------------------------------------------------

test("contract and manifest size ceilings are enforced before parsing", async () => {
    const ws = tempWorkspace();
    const { instance } = await openInstance(ws);

    mkdirSync(join(ws, "big-contract"));
    writeFileSync(join(ws, "big-contract", "contract.json"), " ".repeat(DEFAULT_LIMITS.contractBytes + 1));
    const c = await instance.ingest({ contractPath: "big-contract/contract.json" });
    assert.equal(c.code, "LIMIT_EXCEEDED");

    const big = Buffer.alloc(DEFAULT_LIMITS.manifestBytes + 1, 0x20);
    const path = writeSubmission(ws, "big-manifest", big);
    const m = await instance.ingest({ contractPath: path });
    assert.equal(m.code, "LIMIT_EXCEEDED");
    assert.match(m.message, /10485760/);

    // Exactly at the limit is accepted (all whitespace: one empty document).
    const atLimit = writeSubmission(ws, "at-limit", Buffer.alloc(DEFAULT_LIMITS.manifestBytes, 0x20));
    const ok = await instance.ingest({ contractPath: atLimit });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(ok.counts.nodes, 0);
});

test("alias expansion, document count, resource count and parse time are bounded", async () => {
    const ws = tempWorkspace();
    const { instance } = await openInstance(ws, {
        limits: { ...DEFAULT_LIMITS, maxDocuments: 5, maxResources: 3 },
    });
    const bomb = "a: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\n"
        + "d: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]\ne: [*d,*d,*d,*d,*d,*d,*d,*d,*d]\n";
    assert.equal((await instance.ingest({ contractPath: writeSubmission(ws, "bomb", bomb) })).code, "LIMIT_EXCEEDED");

    const docs = Array.from({ length: 6 }, () => "---\n").join("");
    assert.equal((await instance.ingest({ contractPath: writeSubmission(ws, "docs", docs) })).code, "LIMIT_EXCEEDED");

    const cms = Array.from({ length: 4 }, (_, i) => `---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c${i}\n`).join("");
    const many = await instance.ingest({ contractPath: writeSubmission(ws, "many", cms) });
    assert.equal(many.code, "LIMIT_EXCEEDED");
    assert.match(many.message, /more than 3 resources/);

    const unresolved = await instance.ingest({ contractPath: writeSubmission(ws, "alias", "a: *nope\n") });
    assert.equal(unresolved.code, "YAML_PARSE_FAILED");
    assert.equal(unresolved.diagnostics[0].code, "YAML_UNRESOLVED_ALIAS");

    const jobs = new ParseJobs({ timeoutMs: 1 });
    try {
        const text = Array.from({ length: 3000 }, (_, i) => `---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c${i}\n`).join("");
        await assert.rejects(jobs.parse(Buffer.from(text), { defaultNamespace: "shop" }), (e) => e.code === "LIMIT_EXCEEDED");
        assert.equal(jobs.workerRunning, false, "the worker is terminated at the ceiling");
    } finally {
        await jobs.dispose();
    }
});

test("invalid UTF-8 manifests are rejected", async () => {
    const ws = tempWorkspace();
    const { instance } = await openInstance(ws);
    const res = await instance.ingest({ contractPath: writeSubmission(ws, "utf", Buffer.from([0x61, 0x3a, 0x20, 0xc3, 0x28, 0x0a])) });
    assert.equal(res.code, "YAML_PARSE_FAILED");
    assert.equal(res.diagnostics[0].code, "MANIFEST_ENCODING");
});

// --- Projection details ------------------------------------------------------------

test("resource IDs, API versions and label keys", () => {
    assert.equal(resourceId({ group: "core", kind: "Service", scope: "namespaced", namespace: "shop", name: "checkout" }),
        "k8s/core/Service/namespaced/shop/checkout");
    assert.equal(resourceId({ group: "rbac.authorization.k8s.io", kind: "ClusterRole", scope: "cluster", namespace: null, name: "system:reader" }),
        "k8s/rbac.authorization.k8s.io/ClusterRole/cluster/~/system%3Areader");
    assert.equal(resourceId({ group: "x", kind: "K", scope: "unknown", namespace: null, name: "~" }), "k8s/x/K/unknown/~/%7E",
        "a literal ~ name cannot be confused with an absent namespace");
    assert.deepEqual(splitApiVersion("v1"), { group: "core", version: "v1" });
    assert.deepEqual(splitApiVersion("networking.k8s.io/v1"), { group: "networking.k8s.io", version: "v1" });
    assert.equal(splitApiVersion("Apps/v1"), null);
    assert.equal(splitApiVersion(undefined), null);
    assert.ok(isValidLabelKey("app.kubernetes.io/name"));
    assert.ok(!isValidLabelKey("__proto__"));
    assert.ok(!isValidLabelKey("-bad"));
    assert.equal(BUILTIN_SCOPES.get("core/Namespace"), "cluster");
    assert.equal(BUILTIN_SCOPES.get("batch/CronJob"), "namespaced");
});

test("YAML 1.2 core schema: yes/y/on and dates stay strings; values compare as text", () => {
    const yaml = [
        "apiVersion: v1", "kind: Service", "metadata:", "  name: s", "spec:", "  selector:", "    y: yes", "    on: 2026-01-01", "    n: 1",
        "---", "apiVersion: v1", "kind: Pod", "metadata:", "  name: p", "  labels:", "    y: yes", "    on: 2026-01-01", "    n: 1", "    __proto__: x",
    ].join("\n");
    const { resources, diagnostics } = parseManifest(Buffer.from(yaml), { defaultNamespace: "shop" });
    const svc = resources.find((r) => r.kind === "Service");
    const pod = resources.find((r) => r.kind === "Pod");
    assert.deepEqual(svc.attributes.selector.matchLabels, { n: "1", on: "2026-01-01", y: "yes" });
    assert.deepEqual(pod.attributes.podTemplate.labels, { n: "1", on: "2026-01-01", y: "yes" });
    assert.equal(diagnostics.length, 0, "__proto__ is not a selector key, so it is dropped without a warning");
});

test("merge keys are read as Kubernetes reads them, within the alias limit", () => {
    const yaml = [
        "apiVersion: apps/v1", "kind: Deployment", "metadata:", "  name: web", "  labels: &web", "    app: web",
        "spec:", "  selector:", "    matchLabels:", "      app: web", "  template:", "    metadata:", "      labels:",
        "        <<: *web", "        tier: frontend",
        "---", "apiVersion: v1", "kind: Service", "metadata:", "  name: web", "spec:", "  selector:", "    app: web",
    ].join("\n");
    const { resources } = parseManifest(Buffer.from(yaml), { defaultNamespace: "shop" });
    const deployment = resources.find((r) => r.kind === "Deployment");
    assert.deepEqual(deployment.attributes.podTemplate.labels, { app: "web" }, "the merged label is the one the Service selects");

    const bomb = "a: &a {k: 1}\n" + Array.from({ length: 101 }, (_, i) => `b${i}:\n  <<: *a\n`).join("");
    assert.throws(() => parseManifest(Buffer.from(bomb), { defaultNamespace: "shop" }), (e) => e.code === "LIMIT_EXCEEDED");
});

test("duplicate mapping keys in manifests are YAML errors", () => {
    assert.throws(() => parseManifest(Buffer.from("kind: A\nkind: B\n"), { defaultNamespace: "shop" }),
        (e) => e.code === "YAML_PARSE_FAILED" && e.diagnostics[0].code === "YAML_DUPLICATE_KEY" && e.diagnostics[0].line === 2);
});

// --- Response size and secret hygiene ----------------------------------------------

test("fitResponse trims inline diagnostics to stay under 4 KiB", () => {
    const d = { code: "X", severity: "warning", message: "m".repeat(300), objectId: "k8s/core/Pod/namespaced/a/" + "b".repeat(250) };
    const out = fitResponse({ ok: true, diagnostics: Array(10).fill(d), diagnosticCount: 37, diagnosticsTruncated: false });
    assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 4096);
    assert.ok(out.diagnostics.length < 10);
    assert.equal(out.diagnosticsTruncated, true);
    assert.equal(out.diagnosticCount, 37);

    // Without diagnostics, the longest kind names (63 characters) and a change request's summary
    // still fit: the kind lists are cut, and their counts stay.
    const kinds = (n, prefix) => Array.from({ length: n }, (_, i) => `${prefix}${i}`.padEnd(63, "x"));
    const big = fitResponse({
        ok: true, diagnostics: [], diagnosticCount: 0,
        counts: { nodes: 40, edges: 0, byKind: Object.fromEntries(kinds(20, "K").map((k) => [k, 2])) },
        view: { groupBy: "namespace", direction: "TB", hiddenKinds: kinds(20, "K") },
        hiddenKindCount: 50, unmatchedHiddenKinds: kinds(10, "U"), unmatchedHiddenKindCount: 30,
        association: { requestId: "r".repeat(40), role: "working_tree", comparison: { coverage: "c".repeat(300), inconclusive: [{ field: "values", note: "n".repeat(300) }] } },
    });
    assert.ok(Buffer.byteLength(JSON.stringify(big)) <= 4096);
    assert.equal(Object.keys(big.counts.byKind).length + (big.counts.otherKinds ?? 0), 20);
    assert.equal(big.hiddenKindCount, 50);
    assert.equal(big.unmatchedHiddenKindCount, 30);
});

test("the sentinel never reaches responses, snapshots, panel state or process output", async () => {
    const written = [];
    const capture = (stream) => {
        const original = stream.write;
        stream.write = function (chunk, ...rest) {
            written.push(String(chunk));
            return original.call(this, chunk, ...rest);
        };
        return () => { stream.write = original; };
    };
    const restoreOut = capture(process.stdout);
    const restoreErr = capture(process.stderr);
    try {
        const { instance, url } = await openInstance();
        const texts = [];
        for (const path of [
            "rendered/staging", "rendered/prod", "rendered/prod-broken-selector", "rendered/prod-missing-secret",
            "variants/malformed", "variants/kinds", "variants/duplicate",
        ]) {
            const res = await instance.ingest({ contractPath: `${FIX}/${path}/contract.json` });
            assert.ok(Buffer.byteLength(JSON.stringify(res)) < 4096, `${path} response is under 4 KiB`);
            texts.push(JSON.stringify(res), JSON.stringify(instance.snapshot()), (await get(url + "state.json")).body);
        }
        for (const snap of instance.snapshots.values()) texts.push(JSON.stringify(snap));
        texts.forEach((t, i) => assertNoSentinel(`output #${i}`, t));
    } finally {
        restoreOut();
        restoreErr();
    }
    assertNoSentinel("stdout/stderr", written.join(""));
    // The fixture really contains the sentinel, so the checks above are meaningful.
    assert.match(readFileSync(join(ROOT, FIX, "rendered/prod/manifests.yaml"), "utf8"), SENTINELS[0]);
});
