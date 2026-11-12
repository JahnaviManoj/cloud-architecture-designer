// Stage 4 tests: compare_snapshots (semantic diff of retained snapshots) and
// publish_diagram (exact SVG bytes below docs/diagrams/, optional marked
// docs section), plus retention, path rules, atomic writes and conflicts.
// Run with `npm test`. No Copilot host, Helm or network is required.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request } from "node:http";
import {
    cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";
import { MAX_INLINE_CHANGES, MAX_SNAPSHOTS } from "../.github/extensions/helm-architecture/lib/instance.mjs";
import { MAX_DETAIL_RESPONSE_BYTES } from "../.github/extensions/helm-architecture/lib/inspect.mjs";
import { markers, parseTarget, updateDocsSection } from "../.github/extensions/helm-architecture/lib/publish.mjs";
import { edgeId } from "../.github/extensions/helm-architecture/lib/graph.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SENTINELS = [/HELM_ARCH_SENTINEL_9f2c41/, /SEVMTV9BUkNIX1NFTlRJTkVMXzlmMmM0MQ/];
const ID = {
    deploy: "k8s/apps/Deployment/namespaced/shop/checkout",
    secret: "k8s/core/Secret/namespaced/shop/checkout",
    svc: "k8s/core/Service/namespaced/shop/checkout",
    ing: "k8s/networking.k8s.io/Ingress/namespaced/shop/checkout",
};
const PROD = { release: "checkout", profile: "prod" };
const START = "<!-- helm-architecture:checkout-prod:start -->";
const END = "<!-- helm-architecture:checkout-prod:end -->";

// --- Harness -------------------------------------------------------------------

const canvases = [];
const temps = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const bytes = (v) => Buffer.byteLength(JSON.stringify(v));

/** A temporary workspace holding copies of the rendered fixtures under r/<case>/. */
function workspace({ docs } = {}) {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), "helm-arch-s4-")));
    temps.push(ws);
    cpSync(join(ROOT, "test", "fixtures", "rendered"), join(ws, "r"), { recursive: true });
    if (docs !== undefined) {
        mkdirSync(join(ws, "docs"), { recursive: true });
        writeFileSync(join(ws, "docs", "architecture.md"), docs);
    }
    return ws;
}

let nextId = 1;
async function open(ws, canvas) {
    const c = canvas ?? createCanvasOptions();
    if (!canvas) canvases.push(c);
    const ctx = { instanceId: `s4-${nextId++}`, session: { workingDirectory: ws } };
    const { url } = await c.options.open(ctx);
    const call = (name, input) => c.options.actions.find((a) => a.name === name).handler({ ...ctx, input });
    return { canvas: c, ctx, url, call, instance: await c.instances.get(ctx.instanceId) };
}
const submit = (h, name) => h.call("submit_manifests", { contractPath: `r/${name}/contract.json` });

function writeSubmission(ws, dir, manifest, profile = "test") {
    mkdirSync(join(ws, dir), { recursive: true });
    const b = Buffer.from(manifest);
    writeFileSync(join(ws, dir, "manifests.yaml"), b);
    writeFileSync(join(ws, dir, "contract.json"), JSON.stringify({
        schemaVersion: 1, manifestPath: "manifests.yaml",
        provenance: { producer: "helm", release: "demo", profile, namespace: "shop", generatedAt: "2026-11-01T12:00:00Z", mode: "client" },
    }));
    return `${dir}/contract.json`;
}

function http(url, { method = "GET", path = "", headers = {}, body } = {}) {
    const u = new URL(path, url);
    return new Promise((resolveReq, reject) => {
        const req = request({ hostname: u.hostname, port: u.port, path: u.pathname, method, headers, agent: false }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => {
                const buf = Buffer.concat(chunks);
                let json = null;
                try { json = JSON.parse(buf.toString("utf8")); } catch { /* not JSON */ }
                resolveReq({ status: res.statusCode, buf, json });
            });
        });
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}
const panelPost = (url, name, input) => {
    const body = JSON.stringify(input);
    return http(url, {
        method: "POST", path: `actions/${name}`, body,
        headers: { Origin: new URL(url).origin, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
    });
};
const state = async (url) => (await http(url, { path: "state.json" })).json;
const noTempFiles = (dir) => assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), [], `no temporary files left in ${dir}`);
const assertNoSentinel = (label, text) => {
    for (const s of SENTINELS) assert.doesNotMatch(text, s, `${label} leaked the sentinel`);
};

// --- compare_snapshots -----------------------------------------------------------------------

test("staging → prod: one Ingress, one relationship added and the Deployment's replicas 1 → 3", async () => {
    const ws = workspace();
    const h = await open(ws);
    const st = await submit(h, "staging");
    const pr = await submit(h, "prod");
    await h.call("set_view", { expectedRevision: 2, changes: { hiddenKinds: ["Ingress", "Secret"] } });
    const before = await state(h.url);

    const res = await h.call("compare_snapshots", { baseRenderId: st.renderId, targetRenderId: pr.renderId });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.identical, false);
    assert.deepEqual(res.totals, {
        resources: { added: 1, removed: 0, changed: 1 },
        relationships: { added: 1, removed: 0, changed: 0 },
        changes: 3,
    });
    assert.deepEqual(res.changes, [
        { entry: "resource", change: "changed", id: ID.deploy, kind: "Deployment", name: "checkout", namespace: "shop", field: "replicas", before: 1, after: 3 },
        { entry: "resource", change: "added", id: ID.ing, kind: "Ingress", name: "checkout", namespace: "shop" },
        { entry: "relationship", change: "added", id: edgeId(ID.ing, "routes_to", ID.svc), type: "routes_to", from: ID.ing, to: ID.svc },
    ], "the comparison uses the full graphs, not the view that hides Ingress and Secret");
    assert.equal(res.changeCount, 3);
    assert.equal(res.changesTruncated, false);
    assert.equal(res.compared.base.renderId, st.renderId);
    assert.equal(res.compared.target.renderId, pr.renderId);
    assert.equal(res.compared.base.provenance.profile, "staging");
    assert.deepEqual(res.compared.target.provenance.values, ["values/common.yaml", "values/prod.yaml"]);
    for (const side of [res.compared.base, res.compared.target]) {
        assert.deepEqual(Object.keys(side), ["renderId", "receivedAt", "provenance"], "no manifest digest on either side");
    }
    assert.ok(bytes(res) <= MAX_DETAIL_RESPONSE_BYTES);

    // Read-only: the active render, revision and view are unchanged; the panel shows the comparison.
    const afterState = await state(h.url);
    for (const key of ["renderId", "revision", "view", "status"]) assert.deepEqual(afterState[key], before[key], key);
    assert.equal(res.revision, 3);
    assert.equal(afterState.comparison.totals.changes, 3);
    assert.equal(afterState.comparison.base.renderId, st.renderId);
});

test("identical manifests give an empty diff; IDs and times are not compared", async () => {
    const ws = workspace();
    const h = await open(ws);
    const a = await submit(h, "prod");
    const b = await submit(h, "prod");
    const res = await h.call("compare_snapshots", { baseRenderId: a.renderId, targetRenderId: b.renderId });
    assert.equal(res.identical, true);
    assert.deepEqual(res.changes, []);
    assert.equal(res.totals.changes, 0);
    assert.match(res.note, /not compared/);
    assert.equal((await h.call("compare_snapshots", { baseRenderId: a.renderId, targetRenderId: a.renderId })).identical, true);
});

test("the broken-selector and missing-Secret variants differ from prod only in their relationships and objects", async () => {
    const ws = workspace();
    const h = await open(ws);
    const prod = await submit(h, "prod");
    const broken = await submit(h, "prod-broken-selector");
    const missing = await submit(h, "prod-missing-secret");

    const fix = await h.call("compare_snapshots", { baseRenderId: broken.renderId, targetRenderId: prod.renderId });
    assert.deepEqual(fix.changes.map((c) => [c.entry, c.change, c.id]), [
        ["relationship", "added", edgeId(ID.svc, "selects_pods", ID.deploy)],
    ]);

    const secret = await h.call("compare_snapshots", { baseRenderId: missing.renderId, targetRenderId: prod.renderId });
    assert.deepEqual(secret.changes.map((c) => [c.entry, c.change, c.id]), [
        ["resource", "added", ID.secret],
        ["relationship", "added", edgeId(ID.deploy, "uses_secret", ID.secret)],
    ]);
});

test("changed evidence, Service ports and hooks are reported per field", async () => {
    const ws = workspace();
    const h = await open(ws);
    const doc = ({ via, port, hook }) => [
        "apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n",
        `apiVersion: v1\nkind: Service\nmetadata:\n  name: web\nspec:\n  selector:\n    app: web\n  ports:\n  - name: http\n    port: ${port}\n    targetPort: 8080\n`,
        "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n"
            + (hook ? `  annotations:\n    helm.sh/hook: ${hook}\n` : "")
            + "spec:\n  template:\n    metadata:\n      labels:\n        app: web\n    spec:\n      containers:\n      - name: c\n        image: x\n"
            + (via === "envFrom" ? "        envFrom:\n        - secretRef:\n            name: s\n"
                : "      volumes:\n      - name: v\n        secret:\n          secretName: s\n"),
    ].join("---\n");
    const a = await h.call("submit_manifests", { contractPath: writeSubmission(ws, "a", doc({ via: "envFrom", port: 80 })) });
    const b = await h.call("submit_manifests", { contractPath: writeSubmission(ws, "b", doc({ via: "volume", port: 8080, hook: "pre-install" })) });
    const res = await h.call("compare_snapshots", { baseRenderId: a.renderId, targetRenderId: b.renderId });
    const deploy = "k8s/apps/Deployment/namespaced/shop/web";
    const fields = res.changes.map((c) => [c.id, c.field]);
    assert.deepEqual(fields, [
        [deploy, "hook"],
        ["k8s/core/Service/namespaced/shop/web", "ports"],
        [edgeId(deploy, "uses_secret", "k8s/core/Secret/namespaced/shop/s"), "evidence"],
    ]);
    assert.deepEqual([res.changes[0].before, res.changes[0].after], [null, ["pre-install"]]);
    assert.equal(res.changes[1].before[0].port, 80);
    assert.equal(res.changes[1].after[0].port, 8080);
    const ev = res.changes[2];
    assert.deepEqual(ev.removed.map((e) => e.pointer), ["/spec/template/spec/containers/0/envFrom/0/secretRef/name"]);
    assert.deepEqual(ev.added.map((e) => e.pointer), ["/spec/template/spec/volumes/0/secret/secretName"]);
    assert.deepEqual(res.totals.resources, { added: 0, removed: 0, changed: 2 });
    assert.deepEqual(res.totals.relationships, { added: 0, removed: 0, changed: 1 });
});

test("compare rejects evicted, unknown and malformed render IDs; 10 snapshots are kept", async () => {
    const ws = workspace();
    const h = await open(ws);
    const ids = [];
    for (let i = 0; i < MAX_SNAPSHOTS + 1; i++) ids.push((await submit(h, i % 2 ? "prod" : "staging")).renderId);
    assert.equal(h.instance.snapshots.size, MAX_SNAPSHOTS);

    const evicted = await h.call("compare_snapshots", { baseRenderId: ids[0], targetRenderId: ids.at(-1) });
    assert.equal(evicted.code, "UNKNOWN_SNAPSHOT");
    assert.match(evicted.message, /last 10 submissions/);
    assert.ok(evicted.hint.includes(ids[1]) && !evicted.hint.includes(ids[0]));
    assert.equal((await h.call("compare_snapshots", { baseRenderId: ids[1], targetRenderId: "r-0123456789abcdef" })).code, "UNKNOWN_SNAPSHOT");
    assert.equal((await h.call("compare_snapshots", { baseRenderId: ids[1], targetRenderId: ids[2] })).ok, true, "oldest retained still works");
    for (const input of [{ baseRenderId: ids[1] }, { baseRenderId: "staging", targetRenderId: ids[2] }, { baseRenderId: ids[1], targetRenderId: ids[2], view: 1 }]) {
        assert.equal((await h.call("compare_snapshots", input)).code, "INVALID_INPUT", JSON.stringify(input));
    }
    // (s.retained) The panel's snapshot selector lists the retained submissions with the active one marked.
    const s = await state(h.url);
    assert.deepEqual(s.retained.map((r) => r.renderId), ids.slice(1));
    assert.deepEqual(s.retained.filter((r) => r.active).map((r) => r.renderId), [ids.at(-1)]);
});

test("more than 25 changes: the response is bounded and detailsPath holds all of them", async () => {
    const ws = workspace();
    const h = await open(ws);
    const many = (n) => Array.from({ length: n }, (_, i) => `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: cm-${String(i).padStart(3, "0")}\n`).join("---\n");
    const a = await h.call("submit_manifests", { contractPath: writeSubmission(ws, "a", many(1)) });
    const b = await h.call("submit_manifests", { contractPath: writeSubmission(ws, "b", many(60)) });
    const res = await h.call("compare_snapshots", { baseRenderId: a.renderId, targetRenderId: b.renderId });
    assert.equal(res.changeCount, 59);
    assert.equal(res.changes.length, MAX_INLINE_CHANGES);
    assert.equal(res.changesTruncated, true);
    assert.ok(bytes(res) <= MAX_DETAIL_RESPONSE_BYTES);
    const report = JSON.parse(readFileSync(join(ws, res.detailsPath), "utf8"));
    assert.equal(report.changes.length, 59);
    assert.equal(report.base.renderId, a.renderId);
});

test("compare still works after a failed submission (read-only)", async () => {
    const ws = workspace();
    cpSync(join(ROOT, "test", "fixtures", "variants", "malformed"), join(ws, "r", "malformed"), { recursive: true });
    const h = await open(ws);
    const st = await submit(h, "staging");
    const pr = await submit(h, "prod");
    assert.equal((await submit(h, "malformed")).code, "YAML_PARSE_FAILED");
    const res = await h.call("compare_snapshots", { baseRenderId: st.renderId, targetRenderId: pr.renderId });
    assert.equal(res.ok, true);
    assert.equal(res.state, "failed");
});

// --- publish_diagram --------------------------------------------------------------------------

test("publish writes the exact SVG of the revision to the default path, even after the inputs are deleted", async () => {
    const ws = workspace();
    const h = await open(ws);
    const pr = await submit(h, "prod");
    rmSync(join(ws, "r"), { recursive: true, force: true }); // the agent may delete its submission files

    const res = await h.call("publish_diagram", { expectedRevision: 1 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.imagePath, "docs/diagrams/checkout-prod.svg");
    assert.equal(res.markdown, "![Checkout prod architecture](./diagrams/checkout-prod.svg)");
    assert.equal(res.docsStatus, "not_requested");
    assert.equal(res.renderId, pr.renderId);
    assert.equal(res.revision, 1);
    const file = readFileSync(join(ws, res.imagePath));
    const served = (await http(h.url, { path: "diagram.svg" })).buf;
    assert.ok(file.equals(served), "published bytes are the served bytes");
    assert.equal(sha256(file), res.svgSha256);
    assert.equal(res.svgSha256, pr.svgSha256, "same image as the submission reported");
    assert.equal(res.svgBytes, file.length);
    assertNoSentinel("published SVG", file.toString("utf8"));
    noTempFiles(join(ws, "docs", "diagrams"));

    // Again: identical bytes. After a view change: the new revision's image.
    const again = await h.call("publish_diagram", { expectedRevision: 1 });
    assert.equal(again.svgSha256, res.svgSha256);
    const v = await h.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    const lr = await h.call("publish_diagram", { expectedRevision: 2 });
    assert.equal(lr.svgSha256, v.svgSha256);
    assert.notEqual(lr.svgSha256, res.svgSha256);
    assert.equal(sha256(readFileSync(join(ws, res.imagePath))), lr.svgSha256);

    const sub = await h.call("publish_diagram", { expectedRevision: 2, target: "docs\\diagrams\\team\\checkout.svg" });
    assert.equal(sub.imagePath, "docs/diagrams/team/checkout.svg");
    assert.equal(sub.markdown, "![Checkout prod architecture](./diagrams/team/checkout.svg)");
    assert.ok(existsSync(join(ws, "docs", "diagrams", "team", "checkout.svg")));

    const s = await state(h.url);
    assert.equal(s.publish.last.imagePath, "docs/diagrams/team/checkout.svg");
    assert.equal(s.publish.defaultTarget, "docs/diagrams/checkout-prod.svg");
});

test("publish needs a ready, current revision", async () => {
    const ws = workspace();
    cpSync(join(ROOT, "test", "fixtures", "variants", "malformed"), join(ws, "r", "malformed"), { recursive: true });
    const h = await open(ws);
    assert.equal((await h.call("publish_diagram", { expectedRevision: 0 })).code, "NOT_READY");
    await submit(h, "prod");
    const stale = await h.call("publish_diagram", { expectedRevision: 0 });
    assert.equal(stale.code, "STALE_REVISION");
    await submit(h, "malformed");
    const failed = await h.call("publish_diagram", { expectedRevision: 1 });
    assert.equal(failed.code, "NOT_READY");
    assert.match(failed.message, /last submission failed/);
    assert.ok(!existsSync(join(ws, "docs")), "nothing was written");

    // Only a new, valid submission can publish again, and only its revision.
    const ok = await submit(h, "prod");
    assert.equal((await h.call("publish_diagram", { expectedRevision: 1 })).code, "STALE_REVISION");
    assert.equal((await h.call("publish_diagram", { expectedRevision: ok.revision })).ok, true);
});

test("publish targets must be .svg files below docs/diagrams/ in the workspace", async () => {
    const ws = workspace();
    const h = await open(ws);
    await submit(h, "prod");
    for (const target of [
        "/tmp/x.svg", "C:\\x.svg", "C:x.svg", "\\\\server\\share\\x.svg", "file:///x.svg",
        "docs/diagrams/../../x.svg", "docs/x.svg", "diagrams/x.svg", "docs/diagrams", "docs/diagrams/x.png", "docs/diagrams/.svg",
        "docs/diagrams/con.svg", "docs/diagrams/a b.svg", "docs/diagrams/.hidden.svg", "Docs/diagrams/x.svg", "docs/diagrams/x.svg\u0000",
        "",
    ]) {
        const res = await h.call("publish_diagram", { expectedRevision: 1, target });
        assert.equal(res.code, "INVALID_INPUT", JSON.stringify(target));
    }
    for (const input of [{ expectedRevision: 1, updateDocs: "yes" }, { expectedRevision: "1" }, { expectedRevision: 1, path: "x" }]) {
        assert.equal((await h.call("publish_diagram", input)).code, "INVALID_INPUT", JSON.stringify(input));
    }
    assert.ok(!existsSync(join(ws, "docs")), "nothing was written");
    assert.deepEqual(parseTarget("./docs/diagrams//a/b.svg"), ["docs", "diagrams", "a", "b.svg"]);
});

test("publish does not write through a link that leaves docs/diagrams/", async (t) => {
    const ws = workspace();
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "helm-arch-s4-out-")));
    temps.push(outside);
    // Linked after the submission: a link there also stops the saved view from loading (view-file.test.mjs, C3-22).
    const h = await open(ws);
    await submit(h, "prod");
    mkdirSync(join(ws, "docs"));
    try {
        symlinkSync(outside, join(ws, "docs", "diagrams"), process.platform === "win32" ? "junction" : "dir");
    } catch (err) {
        t.skip(`cannot create links here: ${err.code}`);
        return;
    }
    const res = await h.call("publish_diagram", { expectedRevision: 1 });
    assert.equal(res.code, "PATH_OUTSIDE_WORKSPACE");
    assert.deepEqual(readdirSync(outside), []);
});

test("a failed image write leaves the docs untouched", async () => {
    const docs = `# A\n\n${START}\nold\n${END}\n`;
    const ws = workspace({ docs });
    mkdirSync(join(ws, "docs", "diagrams", "checkout-prod.svg"), { recursive: true }); // a folder where the file should go
    const h = await open(ws);
    await submit(h, "prod");
    const res = await h.call("publish_diagram", { expectedRevision: 1, updateDocs: true });
    assert.equal(res.code, "WRITE_FAILED");
    assert.equal(readFileSync(join(ws, "docs", "architecture.md"), "utf8"), docs);
    noTempFiles(join(ws, "docs", "diagrams"));
});

test("two instances publishing to the same file take turns and leave one complete image", async () => {
    const ws = workspace();
    const c = createCanvasOptions();
    canvases.push(c);
    const a = await open(ws, c);
    const b = await open(ws, c);
    await submit(a, "prod");
    await submit(b, "prod");
    await b.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    const results = await Promise.all([
        ...Array.from({ length: 4 }, () => a.call("publish_diagram", { expectedRevision: 1 })),
        ...Array.from({ length: 4 }, () => b.call("publish_diagram", { expectedRevision: 2 })),
    ]);
    assert.ok(results.every((r) => r.ok), JSON.stringify(results.find((r) => !r.ok)));
    const final = sha256(readFileSync(join(ws, "docs", "diagrams", "checkout-prod.svg")));
    assert.ok([results[0].svgSha256, results[4].svgSha256].includes(final), "the file is one whole image");
    noTempFiles(join(ws, "docs", "diagrams"));
});

// --- docs/architecture.md ----------------------------------------------------------------------

test("updateDocs replaces only the marked section, keeps CRLF and a BOM, and is idempotent", async () => {
    const docs = `\uFEFF# Architecture\r\n\r\nIntro with ${START.replace("start", "elsewhere")} text.\r\n\r\n${START}\r\nold line 1\r\nold line 2\r\n${END}\r\n\r\nTail stays.\r\n`;
    const ws = workspace({ docs });
    const h = await open(ws);
    await submit(h, "prod");
    const res = await h.call("publish_diagram", { expectedRevision: 1, updateDocs: true });
    assert.equal(res.docsStatus, "updated", JSON.stringify(res));
    assert.equal(res.docsPath, "docs/architecture.md");
    const after = readFileSync(join(ws, "docs", "architecture.md"), "utf8");
    assert.equal(after, docs.replace("old line 1\r\nold line 2\r\n", `${res.markdown}\r\n`));
    assert.equal(after.split(res.markdown).length - 1, 1, "exactly one embed");

    const again = await h.call("publish_diagram", { expectedRevision: 1, updateDocs: true });
    assert.equal(again.docsStatus, "unchanged");
    assert.equal(readFileSync(join(ws, "docs", "architecture.md"), "utf8"), after);
    noTempFiles(join(ws, "docs"));
});

test("missing, duplicate, reversed or foreign markers leave the document alone", async () => {
    const snippet = "![Checkout prod architecture](./diagrams/checkout-prod.svg)";
    const cases = {
        "no file": null,
        "no markers": "# Docs\n\nNothing here.\n",
        "other profile only": "<!-- helm-architecture:checkout-staging:start -->\nx\n<!-- helm-architecture:checkout-staging:end -->\n",
        "two start lines": `${START}\na\n${START}\nb\n${END}\n`,
        "two pairs": `${START}\na\n${END}\n${START}\nb\n${END}\n`,
        "reversed": `${END}\nx\n${START}\n`,
        "start only": `${START}\nx\n`,
        "indented markers": `  ${START}\nx\n  ${END}\n`,
        "markers inside a line": `See ${START} and ${END} inline.\n`,
    };
    for (const [label, docs] of Object.entries(cases)) {
        const ws = workspace(docs === null ? {} : { docs });
        const res = await updateDocsSection(ws, PROD, snippet);
        assert.equal(res.docsStatus, "missing_or_ambiguous", label);
        assert.match(res.docsMessage, /architecture\.md/);
        if (docs !== null) assert.equal(readFileSync(join(ws, "docs", "architecture.md"), "utf8"), docs, `${label}: unchanged`);
    }
});

test("a document that changes during the update is left as the other writer left it", async () => {
    const docs = `${START}\nold\n${END}\n`;
    const ws = workspace({ docs });
    const path = join(ws, "docs", "architecture.md");
    const theirs = `${START}\ntheirs\n${END}\nmore\n`;
    const res = await updateDocsSection(ws, PROD, "mine", { onBeforeCommit: () => writeFileSync(path, theirs) });
    assert.equal(res.docsStatus, "conflict");
    assert.equal(readFileSync(path, "utf8"), theirs);
    noTempFiles(join(ws, "docs"));
});

test("the committed docs/architecture.md has one checkout-prod marker pair that publishing can fill", async () => {
    const text = readFileSync(join(ROOT, "docs", "architecture.md"), "utf8");
    const { start, end } = markers(PROD);
    const lines = text.split(/\r?\n/);
    assert.equal(lines.filter((l) => l === start).length, 1);
    assert.equal(lines.filter((l) => l === end).length, 1);
    assert.ok(lines.indexOf(start) < lines.indexOf(end));

    // Whatever the section holds now (placeholder or a published embed), a different snippet replaces it.
    const ws = workspace({ docs: readFileSync(join(ROOT, "docs", "architecture.md")) });
    const res = await updateDocsSection(ws, PROD, "![Test only](./diagrams/test-only.svg)");
    assert.equal(res.docsStatus, "updated");
});

// --- Panel -----------------------------------------------------------------------------------

test("the panel compares and publishes through the same handlers", async () => {
    const ws = workspace({ docs: `${START}\nx\n${END}\n` });
    const h = await open(ws);
    const st = await submit(h, "staging");
    const pr = await submit(h, "prod");
    const cmp = await panelPost(h.url, "compare_snapshots", { baseRenderId: st.renderId, targetRenderId: pr.renderId });
    assert.equal(cmp.status, 200);
    assert.equal(cmp.json.totals.changes, 3);
    const pub = await panelPost(h.url, "publish_diagram", { expectedRevision: 2, updateDocs: true });
    assert.equal(pub.json.ok, true, JSON.stringify(pub.json));
    assert.equal(pub.json.docsStatus, "updated");
    assert.equal(sha256(readFileSync(join(ws, pub.json.imagePath))), pr.svgSha256);
    for (const r of [cmp.json, pub.json, await state(h.url)]) assertNoSentinel("panel response", JSON.stringify(r));
    assert.equal((await panelPost(h.url, "proof_render", {})).status, 404, "the proof action is gone");
});
