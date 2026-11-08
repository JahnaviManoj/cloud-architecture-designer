// Harbor fixtures: real upstream chart output (goharbor/harbor-helm) run through
// the registered actions. Checks every accepted profile and variant against its
// expected.json (nodes, edges, evidence pointers, missing targets, unmatched
// selectors), every rejection variant against its error code, the comparisons
// described in test/fixtures/harbor/TESTING.md, and the secret sentinels.
// No Helm needed: the manifests and contracts are committed.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HARBOR = "test/fixtures/harbor";
const LEAKS = [/SENTINEL/, /U0VOVElO/]; // raw, and base64 of a value starting with "SENTINEL"

// Copy the fixtures into a scratch workspace so report files and published SVGs stay out of the repo.
const workspace = mkdtempSync(join(tmpdir(), "helm-arch-harbor-"));
mkdirSync(join(workspace, "test/fixtures"), { recursive: true });
cpSync(join(ROOT, HARBOR), join(workspace, HARBOR), { recursive: true });

const canvas = createCanvasOptions();
after(async () => {
    await canvas.closeAll();
    rmSync(workspace, { recursive: true, force: true });
});

let nextId = 1;
async function open() {
    const ctx = { instanceId: `harbor-${nextId++}`, session: { workingDirectory: workspace } };
    await canvas.options.open(ctx);
    const instance = await canvas.instances.get(ctx.instanceId);
    const responses = [];
    const act = async (name, input) => {
        const r = await canvas.options.actions.find((a) => a.name === name).handler({ ...ctx, actionName: name, input });
        responses.push(r);
        return r;
    };
    const submit = (dir) => act("submit_manifests", { contractPath: `${HARBOR}/${dir}/contract.json` });
    return { instance, act, submit, responses };
}

const read = (rel) => readFileSync(join(workspace, HARBOR, rel), "utf8");
const short = (id) => { const p = id.split("/"); return `${p[2]}/${p.at(-1)}`; }; // k8s/<group>/<Kind>/<scope>/<ns>/<name> → Kind/name
const sorted = (xs) => [...xs].sort();
const assertNoLeak = (text, what) => { for (const re of LEAKS) assert.doesNotMatch(text, re, `${what} leaks ${re}`); };

// Accepted submissions: expected.json folder, contract folder, extension diagnostic codes (sorted).
const ACCEPTED = [
    ["staging", "staging", ["MISSING_TARGET"]],
    ["prod", "prod", ["MISSING_TARGET", "UNKNOWN_SCOPE"]],
    ["nodeport", "nodeport", []],
    ["gateway", "gateway", ["UNKNOWN_SCOPE"]],
    ["chart-defaults", "chart-defaults", []],
    ["variants/broken-selector", "variants/broken-selector", ["MISSING_TARGET", "SELECTOR_UNMATCHED", "UNKNOWN_SCOPE"]],
    ["variants/missing-secret", "variants/missing-secret", ["MISSING_TARGET", "MISSING_TARGET", "UNKNOWN_SCOPE"]],
    ["variants/null-secret-volume", "variants/null-secret-volume", ["UNKNOWN_SCOPE"]],
    ["prod", "variants/relative-manifest-path", ["MISSING_TARGET", "UNKNOWN_SCOPE"]],
];

test("harbor: accepted profiles and variants match expected.json", async (t) => {
    const { instance, submit } = await open();
    for (const [expectedDir, contractDir, codes] of ACCEPTED) {
        await t.test(contractDir, async () => {
            const r = await submit(contractDir);
            assert.equal(r.ok, true, `${r.code}: ${r.message}`);
            assert.ok(Buffer.byteLength(JSON.stringify(r)) < 4096, "submit response under 4 KiB");
            assert.equal(r.manifestSha256, JSON.parse(read(`${contractDir}/contract.json`)).manifestSha256);

            const exp = JSON.parse(read(`${expectedDir}/expected.json`));
            const snap = instance.activeSnapshot;
            assert.deepEqual({ nodes: r.counts.nodes, edges: r.counts.edges }, exp.counts);
            assert.deepEqual(sorted(snap.resources.map((x) => short(x.id))), sorted(exp.nodes.map((n) => `${n.kind}/${n.name}`)));

            const got = new Map(snap.edges.map((e) => [`${short(e.from)} ${e.type} ${short(e.to)}`, e]));
            assert.deepEqual(sorted(got.keys()), sorted(exp.edges.map((e) => `${e.from} ${e.type} ${e.to}`)));
            for (const e of exp.edges) {
                const edge = got.get(`${e.from} ${e.type} ${e.to}`);
                assert.deepEqual(sorted(edge.evidence.map((v) => `${short(v.objectId)}#${v.pointer}`)), e.evidence, `evidence of ${e.from} → ${e.to}`);
            }

            assert.deepEqual(sorted(snap.diagnostics.map((d) => d.code)), codes);
            const pick = (code) => sorted(snap.diagnostics.filter((d) => d.code === code).map((d) => `${short(d.objectId)}#${d.pointer}`));
            const expPick = (label) => sorted(exp.diagnostics.filter((d) => d.label === label).map((d) => `${d.object}#${d.pointer}`));
            assert.deepEqual(pick("MISSING_TARGET"), expPick("missing_target"));
            assert.deepEqual(pick("SELECTOR_UNMATCHED"), expPick("unmatched_selector"));
        });
    }
});

test("harbor: custom kinds, hook Job and isolated nodes in prod", async () => {
    const { instance, submit } = await open();
    assert.equal((await submit("prod")).ok, true);
    const snap = instance.activeSnapshot;
    const ids = new Set(snap.resources.map((r) => r.id));
    assert.ok(ids.has("k8s/monitoring.coreos.com/ServiceMonitor/unknown/harbor/harbor"), "ServiceMonitor keeps scope unknown");
    const job = snap.resources.find((r) => r.id === "k8s/batch/Job/namespaced/harbor/migration-job");
    assert.deepEqual(job.hook?.events, ["pre-upgrade"]);
    const touched = new Set(snap.edges.flatMap((e) => [e.from, e.to]));
    for (const id of ids) {
        if (/\/(PodDisruptionBudget|ServiceMonitor)\//.test(id)) assert.ok(!touched.has(id), `${id} is isolated`);
    }
    const ingress = snap.edges.find((e) => e.type === "routes_to" && e.to.endsWith("/harbor-core"));
    assert.equal(ingress.evidence.filter((v) => v.pointer.endsWith("/service/name")).length, 4, "one merged edge for 4 paths");
});

const REJECTED = [
    ["digest-mismatch", "MANIFEST_DIGEST_MISMATCH"],
    ["malformed-yaml", "YAML_PARSE_FAILED", "YAML_MISSING_CHAR"],
    ["duplicate-object", "DUPLICATE_OBJECT", "DUPLICATE_OBJECT"],
    ["duplicate-yaml-key", "YAML_PARSE_FAILED", "YAML_DUPLICATE_KEY"],
    ["duplicate-json-key", "CONTRACT_INVALID", "CONTRACT_DUPLICATE_KEY"],
    ["unknown-field", "CONTRACT_INVALID", "CONTRACT_UNKNOWN_FIELD"],
    ["unknown-provenance-field", "CONTRACT_INVALID", "CONTRACT_UNKNOWN_FIELD"],
    ["bad-profile-id", "CONTRACT_INVALID", "CONTRACT_FIELD_INVALID"],
    ["bad-provenance-values", "CONTRACT_INVALID", "CONTRACT_FIELD_INVALID"],
    ["wrong-schema-version", "CONTRACT_INVALID", "CONTRACT_SCHEMA_UNSUPPORTED"],
    ["absolute-manifest-path", "INVALID_INPUT"],
    ["escaping-manifest-path", "PATH_OUTSIDE_WORKSPACE"],
    ["missing-manifest", "FILE_READ_FAILED"],
];

test("harbor: rejection variants keep the last good snapshot and echo no payload", async (t) => {
    const { instance, submit, act } = await open();
    const good = await submit("prod");
    assert.equal(good.ok, true);
    for (const [variant, code, diagCode] of REJECTED) {
        await t.test(variant, async () => {
            const r = await submit(`variants/${variant}`);
            assert.equal(r.ok, false);
            assert.equal(r.code, code, r.message);
            if (diagCode) assert.equal(r.diagnostics[0]?.code, diagCode);
            assert.equal(r.state, "failed");
            assert.equal(instance.activeRenderId, good.renderId, "no new snapshot installed");
            assert.equal(r.revision, good.revision, "revision unchanged");
            assertNoLeak(JSON.stringify(r), variant);
            const pub = await act("publish_diagram", { expectedRevision: good.revision });
            assert.equal(pub.code, "NOT_READY", "publish is blocked after a failed submission");
        });
    }
    const outside = await act("submit_manifests", { contractPath: "../contract.json" });
    assert.equal(outside.code, "PATH_OUTSIDE_WORKSPACE");
});

test("harbor: comparisons from TESTING.md", async () => {
    const { submit, act } = await open();
    const staging = await submit("staging");
    const broken = await submit("variants/broken-selector");
    const prod = await submit("prod");
    const relative = await submit("variants/relative-manifest-path");

    const sp = await act("compare_snapshots", { baseRenderId: staging.renderId, targetRenderId: prod.renderId });
    assert.equal(sp.ok, true);
    assert.deepEqual(sp.totals, {
        resources: { added: 15, removed: 5, changed: 7 },
        relationships: { added: 9, removed: 3, changed: 0 },
        changes: 39,
    });
    assert.equal(sp.changesTruncated, true);
    assert.match(sp.detailsPath, /^\.cache\/helm-architecture\/reports\//);

    const same = await act("compare_snapshots", { baseRenderId: prod.renderId, targetRenderId: relative.renderId });
    assert.equal(same.identical, true);

    const fix = await act("compare_snapshots", { baseRenderId: broken.renderId, targetRenderId: prod.renderId });
    assert.deepEqual(fix.changes.map((c) => [c.change, short(c.from), c.type, short(c.to)]),
        [["added", "Service/harbor-core", "selects_pods", "Deployment/harbor-core"]]);
});

test("harbor: no sentinel reaches responses, inspection or the published SVG", async () => {
    const { submit, act, responses, instance } = await open();
    await submit("prod");
    for (const id of ["k8s/core/Secret/namespaced/harbor/harbor-core", "k8s/core/ConfigMap/namespaced/harbor/harbor-core"]) {
        const r = await act("inspect_graph", { renderId: instance.activeRenderId, id });
        assert.equal(r.ok, true);
    }
    const pub = await act("publish_diagram", { expectedRevision: instance.revision, target: "docs/diagrams/harbor-prod.svg" });
    assert.equal(pub.ok, true, pub.message);
    assertNoLeak(readFileSync(join(workspace, pub.imagePath), "utf8"), "published SVG");
    assertNoLeak(JSON.stringify(responses), "action responses");
    assertNoLeak(JSON.stringify(instance.activeSnapshot), "retained snapshot");
});
