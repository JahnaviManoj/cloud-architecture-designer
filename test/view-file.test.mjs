// Saved view files.
// docs/diagrams/<release>-<profile>.view.yaml is loaded by submit_manifests and
// written only by publish_diagram and save_view. Run with `npm test`; no
// Copilot host, Helm or network is required.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

import { createCanvasOptions } from "../.github/extensions/cloud-architecture-designer/lib/canvas.mjs";
import { AGENT_ACTIONS, PANEL_ACTIONS } from "../.github/extensions/cloud-architecture-designer/lib/actions.mjs";
import {
    MAX_VIEW_FILE_BYTES, VIEW_FILE_COMMENT, assertReplaceable, compareGenerator, parseViewFile, serializeViewFile, viewFilePath,
} from "../.github/extensions/cloud-architecture-designer/lib/view-file.mjs";
import { writeAtomic } from "../.github/extensions/cloud-architecture-designer/lib/publish.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VIEWS = join(ROOT, "test", "fixtures", "views");
const SENTINELS = [/HELM_ARCH_SENTINEL_9f2c41/, /SEVMTV9BUkNIX1NFTlRJTkVMXzlmMmM0MQ/];
const PROD = { release: "checkout", profile: "prod" };
const PROD_FILE = "docs/diagrams/checkout.prod.view.yaml";
const STAGING_FILE = "docs/diagrams/checkout.staging.view.yaml";
const LR_HIDDEN = { groupBy: "namespace", direction: "LR", hiddenKinds: ["ConfigMap", "Secret"] };
const DEFAULT = { groupBy: "namespace", direction: "TB", hiddenKinds: [] };

// --- Harness -------------------------------------------------------------------

const canvases = [];
const temps = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    // Retries: on Windows a file can stay busy for a moment (antivirus, a worker that just exited).
    for (const dir of temps) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const size = (v) => Buffer.byteLength(JSON.stringify(v));
const fixture = (name) => readFileSync(join(VIEWS, `${name}.view.yaml`));

/** A temporary workspace with the rendered fixtures under r/<case>/ and optional view files (path -> bytes). */
function workspace(files = {}) {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), "cloud-arch-vf-")));
    temps.push(ws);
    cpSync(join(ROOT, "test", "fixtures", "rendered"), join(ws, "r"), { recursive: true });
    for (const [rel, data] of Object.entries(files)) put(ws, rel, data);
    return ws;
}
function put(ws, rel, data) {
    mkdirSync(dirname(join(ws, rel)), { recursive: true });
    writeFileSync(join(ws, rel), data);
}
const read = (ws, rel) => readFileSync(join(ws, rel));
/** Bytes and modification time, to prove a file was not rewritten. */
const stamp = (ws, rel) => ({ bytes: sha256(read(ws, rel)), mtimeMs: statSync(join(ws, rel)).mtimeMs });

let nextId = 1;
async function open(ws, canvas, options) {
    const c = canvas ?? createCanvasOptions(options);
    if (!canvas) canvases.push(c);
    const ctx = { instanceId: `vf-${nextId++}`, session: { workingDirectory: ws } };
    const { url } = await c.options.open(ctx);
    const call = (name, input) => c.options.actions.find((a) => a.name === name).handler({ ...ctx, input });
    const instance = await c.instances.get(ctx.instanceId);
    return { canvas: c, ctx, url, call, instance, close: () => c.options.onClose(ctx) };
}
const submit = (h, name) => h.call("submit_manifests", { contractPath: `r/${name}/contract.json` });
const viewOf = (h) => h.instance.snapshot().viewFile;

/** A copy of the prod render under another release and profile. */
function pairSubmission(ws, release, profile) {
    const dir = `pairs/${release}-${profile}`;
    mkdirSync(join(ws, dir), { recursive: true });
    cpSync(join(ws, "r", "prod", "manifests.yaml"), join(ws, dir, "manifests.yaml"));
    const contract = JSON.parse(readFileSync(join(ws, "r", "prod", "contract.json"), "utf8"));
    contract.provenance.release = release;
    contract.provenance.profile = profile;
    writeFileSync(join(ws, dir, "contract.json"), JSON.stringify(contract));
    return `${dir}/contract.json`;
}

/** Parses a view file on disk. */
const parseOnDisk = (ws, rel) => parseViewFile(read(ws, rel), { path: rel });
/** Expects a submission rejected because of its view file. */
function assertRejected(res, code, diagnostic, pointer) {
    assert.equal(res.ok, false);
    assert.equal(res.code, code, res.message);
    if (diagnostic) {
        assert.ok(res.diagnostics.some((d) => d.code === diagnostic && (pointer === undefined || d.pointer === pointer)),
            `${diagnostic} ${pointer ?? ""} in ${JSON.stringify(res.diagnostics)}`);
    }
}

// --- Format --------------------------------------------------------------------

test("the serializer writes a fixed layout", () => {
    const out = serializeViewFile({
        ...PROD, view: { groupBy: "namespace", direction: "LR", hiddenKinds: ["Secret", "ConfigMap"] },
        generator: { extension: "1.1.0", viz: "3.31.0", graphviz: "12.2.1" },
    });
    assert.equal(out.toString("utf8"), [
        VIEW_FILE_COMMENT,
        "schemaVersion: 1",
        "diagram:",
        '  release: "checkout"',
        '  profile: "prod"',
        "view:",
        "  groupBy: namespace",
        "  direction: LR",
        "  hiddenKinds:",
        "    - ConfigMap",
        "    - Secret",
        "generator:",
        '  extension: "1.1.0"',
        '  viz: "3.31.0"',
        '  graphviz: "12.2.1"',
    ].join("\n") + "\n");
    assert.ok(!out.includes(Buffer.from("\r")) && out[0] !== 0xef, "LF only, no byte-order mark");

    const empty = serializeViewFile({ ...PROD, view: DEFAULT, generator: { extension: "1.1.0", viz: null, graphviz: "bad version" } }).toString();
    assert.match(empty, /\n {2}hiddenKinds: \[\]\ngenerator:\n {2}extension: "1\.1\.0"\n$/, "empty list as []; unknown and unsafe versions omitted");
    const none = serializeViewFile({ ...PROD, view: DEFAULT, generator: { extension: null } }).toString();
    assert.ok(none.endsWith("  hiddenKinds: []\n") && !none.includes("generator"), "no generator when no version is known");
});

test("release and profile names YAML could misread read back as the same names", () => {
    const owners = [{ release: "true", profile: "null" }, { release: "false", profile: "no" }, { release: "123", profile: "prod" }, { release: "1.5e3", profile: "prod" }];
    for (const owner of owners) {
        const bytes = serializeViewFile({ ...owner, view: DEFAULT, generator: {} });
        assert.deepEqual(parseViewFile(bytes, { path: PROD_FILE, owner }).diagram, owner);
        assert.doesNotThrow(() => assertReplaceable(bytes, { path: PROD_FILE, owner }), "a second save may replace it");
    }
});

test("every view survives a round trip, including kinds YAML could misread", () => {
    const kindSets = [[], ["Secret"], ["Null", "True", "No", "constructor", "Secret", "Y", "Off"]];
    for (const groupBy of ["namespace", "none"]) {
        for (const direction of ["TB", "LR"]) {
            for (const hiddenKinds of kindSets) {
                const view = { groupBy, direction, hiddenKinds: [...hiddenKinds].sort() };
                const parsed = parseViewFile(serializeViewFile({ ...PROD, view, generator: { extension: "1.1.0" } }), { path: PROD_FILE });
                assert.deepEqual(parsed.view, view);
                assert.deepEqual(parsed.diagram, PROD);
                assert.deepEqual(parsed.generator, { extension: "1.1.0" });
            }
        }
    }
    assert.match(serializeViewFile({ ...PROD, view: { ...DEFAULT, hiddenKinds: ["Null"] } }).toString(), /- "Null"\n/);
});

test("a hand-written file and a minimal file load", async () => {
    const hand = parseViewFile(fixture("valid-hand-written"), { path: PROD_FILE });
    assert.deepEqual(hand.view, LR_HIDDEN, "kinds sorted on load");
    assert.equal(hand.generator, null);
    assert.deepEqual(parseViewFile(fixture("valid-minimal"), { path: PROD_FILE }).view, DEFAULT);

    const ws = workspace({ [PROD_FILE]: fixture("valid-hand-written") });
    const h = await open(ws);
    const res = await submit(h, "prod");
    assert.equal(res.ok, true, res.message);
    assert.equal(res.viewSource, "file");
    assert.equal(res.generatorMatches, null);

    // Minimal: the default view, so a set_view to the default changes nothing.
    const ws2 = workspace({ [PROD_FILE]: fixture("valid-minimal") });
    const h2 = await open(ws2);
    const res2 = await submit(h2, "prod");
    assert.deepEqual(res2.view, DEFAULT);
    assert.equal((await h2.call("set_view", { expectedRevision: 1, changes: DEFAULT })).changed, false);
});

test("unknown fields are rejected with one diagnostic each and their pointers", () => {
    for (const [name, pointer] of [["unknown-top-level", "/theme"], ["unknown-view-field", "/view/zoom"], ["unknown-generator-field", "/generator/os"]]) {
        assert.throws(() => parseViewFile(fixture(name), { path: PROD_FILE }), (err) => {
            assert.equal(err.code, "VIEW_FILE_INVALID");
            assert.deepEqual(err.diagnostics.map((d) => [d.code, d.pointer]), [["VIEW_FILE_UNKNOWN_FIELD", pointer]]);
            assert.ok(err.message.includes(PROD_FILE));
            return true;
        }, name);
    }
    assert.throws(() => parseViewFile(Buffer.from("schemaVersion: 1\nview: {}\ntheme: x\nlayout: y\n"), { path: PROD_FILE }),
        (err) => err.diagnostics.filter((d) => d.code === "VIEW_FILE_UNKNOWN_FIELD").length === 2);
});

test("only schemaVersion 1 is read; a newer file reports only its version", () => {
    for (const value of ["2", '"1"', "1.5", "0"]) {
        assert.throws(() => parseViewFile(Buffer.from(`schemaVersion: ${value}\nview: {}\n`), { path: PROD_FILE, extensionVersion: "1.1.0" }), (err) => {
            assert.equal(err.code, "VIEW_FILE_SCHEMA_UNSUPPORTED", value);
            assert.ok(err.message.includes(PROD_FILE) && err.message.includes(value) && err.message.includes("schemaVersion 1"), err.message);
            assert.ok(err.message.includes("1.1.0"));
            return true;
        });
    }
    assert.throws(() => parseViewFile(fixture("schema-2"), { path: PROD_FILE }), (err) => err.code === "VIEW_FILE_SCHEMA_UNSUPPORTED" && !err.diagnostics);
    assert.throws(() => parseViewFile(fixture("missing-schema"), { path: PROD_FILE }),
        (err) => err.code === "VIEW_FILE_INVALID" && err.diagnostics[0].code === "VIEW_FILE_MISSING_FIELD" && err.diagnostics[0].pointer === "/schemaVersion");
    assert.throws(() => parseViewFile(fixture("missing-view"), { path: PROD_FILE }),
        (err) => err.diagnostics[0].code === "VIEW_FILE_MISSING_FIELD" && err.diagnostics[0].pointer === "/view");
});

test("wrong field values are rejected with their pointers", () => {
    const kinds51 = Array.from({ length: 51 }, (_, i) => `    - Kind${i}\n`).join("");
    const cases = [
        [fixture("bad-direction"), "/view/direction"],
        [fixture("bad-group"), "/view/groupBy"],
        [fixture("kinds-not-a-list"), "/view/hiddenKinds"],
        [Buffer.from(`schemaVersion: 1\nview:\n  hiddenKinds:\n${kinds51}`), "/view/hiddenKinds"],
        [fixture("kind-with-hyphen"), "/view/hiddenKinds/0"],
        [fixture("kind-null"), "/view/hiddenKinds/1"],
    ];
    for (const [bytes, pointer] of cases) {
        assert.throws(() => parseViewFile(bytes, { path: PROD_FILE }), (err) => {
            assert.equal(err.code, "VIEW_FILE_INVALID");
            assert.deepEqual(err.diagnostics.map((d) => [d.code, d.pointer]), [["VIEW_FILE_FIELD_INVALID", pointer]]);
            return true;
        }, pointer);
    }
    assert.throws(() => parseViewFile(fixture("kind-null"), { path: PROD_FILE }), (err) => err.diagnostics[0].message.includes('quote it: "Null"'));
});

test("syntax problems are rejected; a UTF-8 byte-order mark is accepted", async () => {
    const syntax = ["syntax-broken", "two-documents", "duplicate-key", "alias", "root-is-list"].map((n) => [n, fixture(n)]);
    syntax.push(["tag", Buffer.from("schemaVersion: 1\nview: !custom {}\n")]);
    syntax.push(["utf-16", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("schemaVersion: 1\nview: {}\n", "utf16le")])]);
    for (const [name, bytes] of syntax) {
        assert.throws(() => parseViewFile(bytes, { path: PROD_FILE }), (err) => {
            assert.equal(err.code, "VIEW_FILE_INVALID", name);
            assert.equal(err.diagnostics[0].code, "VIEW_FILE_SYNTAX", name);
            return true;
        }, name);
    }
    assert.throws(() => parseViewFile(fixture("syntax-broken"), { path: PROD_FILE }), (err) => Number.isInteger(err.diagnostics[0].line));
    assert.deepEqual(parseViewFile(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fixture("valid-lr-hidden")]), { path: PROD_FILE }).view, LR_HIDDEN);

    // Over 16 KiB: refused before parsing, through the submission.
    const big = Buffer.concat([fixture("valid-minimal"), Buffer.from(`# ${"x".repeat(MAX_VIEW_FILE_BYTES)}\n`)]);
    const h = await open(workspace({ [PROD_FILE]: big }));
    const res = await submit(h, "prod");
    assertRejected(res, "LIMIT_EXCEEDED");
    assert.ok(res.message.includes(PROD_FILE));

    // Present but not a regular file.
    const ws = workspace();
    mkdirSync(join(ws, PROD_FILE), { recursive: true });
    assertRejected(await submit(await open(ws), "prod"), "FILE_READ_FAILED");
});

// --- Loading -------------------------------------------------------------------

test("the first submission loads the saved view, lays out once and leaves the file alone", async () => {
    const ws = workspace({ [PROD_FILE]: fixture("valid-lr-hidden") });
    const before = stamp(ws, PROD_FILE);
    const h = await open(ws);
    let layouts = 0;
    const render = h.instance.jobs.render.bind(h.instance.jobs);
    h.instance.jobs.render = (...args) => { layouts++; return render(...args); };
    const res = await submit(h, "prod");
    assert.equal(res.ok, true, res.message);
    assert.equal(res.revision, 1);
    assert.equal(res.viewSource, "file");
    assert.equal(res.viewPath, PROD_FILE);
    assert.deepEqual(res.view, LR_HIDDEN);
    assert.equal(res.hiddenKindCount, 2);
    assert.deepEqual(res.hidden, { nodes: 2, edges: 1 });
    assert.deepEqual(h.instance.diagram.visible, { nodes: 3, edges: 2 });
    assert.equal(layouts, 1, "laid out once, already with the saved view");
    assert.deepEqual(stamp(ws, PROD_FILE), before, "loading never writes");
    assert.ok(size(res) < 4096);
});

test("without a view file the canvas uses the default view", async () => {
    const h = await open(workspace());
    const prod = await submit(h, "prod");
    assert.equal(prod.viewSource, "default");
    assert.equal(prod.svgSha256, sha256(readFileSync(join(ROOT, "test", "reference", "prod.svg"))), "the same SVG as before");
    assert.ok(!("viewPath" in prod) && !("generatorMatches" in prod) && !("unmatchedHiddenKinds" in prod));

    const h2 = await open(workspace());
    assert.equal((await submit(h2, "staging")).viewSource, "default");
    await h2.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    const next = await submit(h2, "prod");
    assert.equal(next.viewSource, "session");
    assert.equal(next.view.direction, "LR", "the session view is kept");
});

test("view changes made in the session win over the file on a refresh", async () => {
    const h = await open(workspace({ [PROD_FILE]: fixture("valid-lr-hidden") }));
    await submit(h, "prod");
    await h.call("set_view", { expectedRevision: 1, changes: { groupBy: "none", hiddenKinds: [] } });
    const again = await submit(h, "prod");
    assert.equal(again.viewSource, "session");
    assert.deepEqual(again.view, { groupBy: "none", direction: "LR", hiddenKinds: [] });
});

test("switching diagrams loads each one's own file", async () => {
    const staging = serializeViewFile({ release: "checkout", profile: "staging", view: { ...DEFAULT, groupBy: "none" } });
    const h = await open(workspace({ [PROD_FILE]: fixture("valid-lr-hidden"), [STAGING_FILE]: staging }));
    const results = [];
    for (const name of ["staging", "prod", "staging"]) results.push(await submit(h, name));
    assert.deepEqual(results.map((r) => [r.viewSource, r.view.direction, r.view.groupBy]),
        [["file", "TB", "none"], ["file", "LR", "namespace"], ["file", "TB", "none"]]);
});

const INVALID = [
    ["unknown-top-level", "VIEW_FILE_INVALID", "VIEW_FILE_UNKNOWN_FIELD"],
    ["schema-2", "VIEW_FILE_SCHEMA_UNSUPPORTED"],
    ["missing-view", "VIEW_FILE_INVALID", "VIEW_FILE_MISSING_FIELD"],
    ["bad-direction", "VIEW_FILE_INVALID", "VIEW_FILE_FIELD_INVALID"],
    ["kind-null", "VIEW_FILE_INVALID", "VIEW_FILE_FIELD_INVALID"],
    ["two-documents", "VIEW_FILE_INVALID", "VIEW_FILE_SYNTAX"],
    ["alias", "VIEW_FILE_INVALID", "VIEW_FILE_SYNTAX"],
    ["generator-bad-chars", "VIEW_FILE_INVALID", "VIEW_FILE_FIELD_INVALID"],
    ["bad-diagram-block", "VIEW_FILE_INVALID", "VIEW_FILE_UNKNOWN_FIELD"],
];

test("an invalid view file fails the submission; the last good image stays", async () => {
    for (const [name, code, diagnostic] of INVALID) {
        const h = await open(workspace({ [PROD_FILE]: fixture(name) }));
        const res = await submit(h, "prod");
        assertRejected(res, code, diagnostic);
        assert.ok(res.message.includes(PROD_FILE), `${name}: the message names the file`);
        assert.equal(h.instance.activeRenderId, null, `${name}: no snapshot installed`);
        assert.ok(size(res) < 4096);
    }

    // After a good submission of another diagram.
    const ws = workspace({ [PROD_FILE]: fixture("bad-direction") });
    const h = await open(ws);
    const staging = await submit(h, "staging");
    const good = { svg: h.instance.svg, view: h.instance.view, lastGood: h.instance.lastGood };
    const failed = await submit(h, "prod");
    assertRejected(failed, "VIEW_FILE_INVALID", "VIEW_FILE_FIELD_INVALID", "/view/direction");
    assert.equal(h.instance.status, "failed");
    assert.equal(h.instance.svg, good.svg);
    assert.deepEqual(h.instance.view, good.view);
    assert.deepEqual(h.instance.lastGood, good.lastGood);
    assert.equal(h.instance.activeRenderId, staging.renderId);
    assert.equal((await h.call("publish_diagram", { expectedRevision: 1 })).code, "NOT_READY");
    rmSync(join(ws, PROD_FILE));
    const fixed = await submit(h, "prod");
    assert.equal(fixed.ok, true);
    assert.equal(fixed.viewSource, "session");

    // Same-diagram refresh: a file damaged after loading is not read, and the next publish repairs it.
    const ws2 = workspace({ [PROD_FILE]: fixture("valid-lr-hidden") });
    const h2 = await open(ws2);
    await submit(h2, "prod");
    put(ws2, PROD_FILE, "view: [broken\n");
    const refresh = await submit(h2, "prod");
    assert.equal(refresh.ok, true);
    assert.equal(refresh.viewSource, "session");
    const pub = await h2.call("publish_diagram", { expectedRevision: refresh.revision });
    assert.equal(pub.viewFileStatus, "written");
    assert.deepEqual(parseOnDisk(ws2, PROD_FILE).view, LR_HIDDEN);
});

test("of two overlapping submissions only the newer one's view is installed", async () => {
    const staging = serializeViewFile({ release: "checkout", profile: "staging", view: { ...DEFAULT, groupBy: "none" } });
    const h = await open(workspace({ [PROD_FILE]: fixture("valid-lr-hidden"), [STAGING_FILE]: staging }));
    const [older, newer] = await Promise.all([submit(h, "prod"), submit(h, "staging")]);
    assert.equal(older.code, "SUPERSEDED");
    assert.equal(newer.ok, true);
    assert.deepEqual(h.instance.view, { ...DEFAULT, groupBy: "none" });
    assert.equal(viewOf(h).path, STAGING_FILE);
});

test("no action except publish and save rewrites the view file", async () => {
    const ws = workspace({ [PROD_FILE]: fixture("valid-lr-hidden") });
    const before = stamp(ws, PROD_FILE);
    const h = await open(ws);
    const staging = await submit(h, "staging");
    const prod = await submit(h, "prod");
    assert.deepEqual(stamp(ws, PROD_FILE), before);
    await h.call("set_view", { expectedRevision: prod.revision, changes: { direction: "TB" } });
    assert.deepEqual(stamp(ws, PROD_FILE), before);
    await h.call("set_view", { expectedRevision: prod.revision + 1, changes: { hiddenKinds: [] } });
    assert.deepEqual(stamp(ws, PROD_FILE), before);
    await h.call("inspect_graph", { renderId: prod.renderId });
    assert.deepEqual(stamp(ws, PROD_FILE), before);
    await h.call("compare_snapshots", { baseRenderId: staging.renderId, targetRenderId: prod.renderId });
    assert.deepEqual(stamp(ws, PROD_FILE), before);
    await submit(h, "prod");
    assert.deepEqual(stamp(ws, PROD_FILE), before);
});

// --- Saving --------------------------------------------------------------------

test("publish writes the image and the view file; again is unchanged", async () => {
    const ws = workspace();
    const h = await open(ws);
    await submit(h, "prod");
    const view = await h.call("set_view", { expectedRevision: 1, changes: { direction: "LR", hiddenKinds: ["Secret"] } });
    const pub = await h.call("publish_diagram", { expectedRevision: 2 });
    assert.equal(pub.ok, true, pub.message);
    assert.equal(pub.viewPath, PROD_FILE);
    assert.equal(pub.viewFileStatus, "written");
    assert.equal(sha256(read(ws, "docs/diagrams/checkout.prod.svg")), view.svgSha256);
    const expected = serializeViewFile({
        ...PROD, view: { groupBy: "namespace", direction: "LR", hiddenKinds: ["Secret"] },
        generator: { extension: h.instance.version, viz: h.instance.rendererCheck.vizVersion, graphviz: h.instance.jobs.graphvizVersion },
    });
    assert.ok(read(ws, PROD_FILE).equals(expected), "the serializer's fixed form of the current view");

    const before = { view: stamp(ws, PROD_FILE), svg: read(ws, "docs/diagrams/checkout.prod.svg") };
    const again = await h.call("publish_diagram", { expectedRevision: 2 });
    assert.equal(again.viewFileStatus, "unchanged");
    assert.deepEqual(stamp(ws, PROD_FILE), before.view);
    assert.ok(read(ws, "docs/diagrams/checkout.prod.svg").equals(before.svg));

    // A custom target moves the image, not the view file.
    const custom = await h.call("publish_diagram", { expectedRevision: 2, target: "docs/diagrams/other/x.svg" });
    assert.equal(custom.viewPath, PROD_FILE);
    assert.ok(!existsSync(join(ws, "docs/diagrams/other/x.view.yaml")));

    const saved = await h.call("save_view", { expectedRevision: 2 });
    assert.equal(saved.viewFileStatus, "unchanged");
    assert.ok(!("view" in saved), "save_view does not echo the view");
});

test("a failed image write writes no view file; a failed view write is reported", async () => {
    const ws = workspace();
    mkdirSync(join(ws, "docs", "diagrams", "checkout.prod.svg"), { recursive: true });
    const h = await open(ws);
    await submit(h, "prod");
    assert.equal((await h.call("publish_diagram", { expectedRevision: 1 })).code, "WRITE_FAILED");
    assert.ok(!existsSync(join(ws, PROD_FILE)), "no view file without the image");

    const docs = (body) => `# Docs\n\n<!-- cloud-architecture-designer:checkout.prod:start -->\n${body}\n<!-- cloud-architecture-designer:checkout.prod:end -->\n`;
    const ws2 = workspace();
    put(ws2, "docs/architecture.md", docs("old"));
    const h2 = await open(ws2);
    await submit(h2, "prod");
    // After the submission: a folder there before it would fail the submission itself (FILE_READ_FAILED).
    mkdirSync(join(ws2, PROD_FILE), { recursive: true });
    const lastBefore = viewOf(h2).last;
    const pub = await h2.call("publish_diagram", { expectedRevision: 1, updateDocs: true });
    assert.equal(pub.ok, true);
    assert.equal(pub.viewFileStatus, "write_failed");
    assert.match(pub.viewFileMessage, /folder/);
    assert.equal(pub.docsStatus, "updated", "the docs update does not depend on the view file");
    assert.equal(sha256(read(ws2, "docs/diagrams/checkout.prod.svg")), pub.svgSha256);
    const state = viewOf(h2);
    assert.equal(state.problem.action, "published");
    assert.equal(state.problem.code, "WRITE_FAILED");
    assert.deepEqual(state.last, lastBefore);
    assert.equal(state.exists, false);

    rmSync(join(ws2, PROD_FILE), { recursive: true });
    const again = await h2.call("publish_diagram", { expectedRevision: 1, updateDocs: true });
    assert.equal(again.viewFileStatus, "written");
    assert.equal(again.docsStatus, "unchanged");
    assert.equal(viewOf(h2).problem, null);
    assert.deepEqual(viewOf(h2).last, { action: "published", revision: 1, status: "written" });
});

test("save_view writes only the view file and rejects what it should", async () => {
    const ws = workspace();
    const h = await open(ws);
    const input = { expectedRevision: 0 };
    assert.equal((await h.call("save_view", input)).code, "NOT_READY", "idle");
    assert.ok(!existsSync(join(ws, "docs")));
    await submit(h, "prod");
    await h.call("set_view", { expectedRevision: 1, changes: { groupBy: "none" } });
    const svg = h.instance.svg;
    assert.equal((await h.call("save_view", { expectedRevision: 1 })).code, "STALE_REVISION");
    assert.equal((await h.call("save_view", { expectedRevision: 2, viewPath: "x.view.yaml" })).code, "INVALID_INPUT");
    assert.ok(!existsSync(join(ws, PROD_FILE)), "rejected calls write nothing");

    const saved = await h.call("save_view", { expectedRevision: 2 });
    assert.deepEqual([saved.ok, saved.viewFileStatus, saved.viewPath, saved.revision], [true, "written", PROD_FILE, 2]);
    assert.equal(h.instance.revision, 2);
    assert.equal(h.instance.svg, svg);
    assert.deepEqual(readdirSync(join(ws, "docs", "diagrams")), ["checkout.prod.view.yaml"], "no image written");
    assert.equal((await h.call("save_view", { expectedRevision: 2 })).viewFileStatus, "unchanged");

    // A failed submission blocks saving.
    put(ws, "bad/contract.json", "{");
    await h.call("submit_manifests", { contractPath: "bad/contract.json" });
    const before = stamp(ws, PROD_FILE);
    assert.equal((await h.call("save_view", { expectedRevision: 2 })).code, "NOT_READY");
    assert.deepEqual(stamp(ws, PROD_FILE), before);
});

test("a published view comes back in a new canvas with the same image", async () => {
    const ws = workspace();
    const one = await open(ws);
    await submit(one, "prod");
    await one.call("set_view", { expectedRevision: 1, changes: { hiddenKinds: ["Secret", "ConfigMap"], direction: "LR" } });
    const pub = await one.call("publish_diagram", { expectedRevision: 2 });
    assert.equal(pub.viewFileStatus, "written");
    await one.close();

    const two = await open(ws);
    const res = await submit(two, "prod");
    assert.equal(res.viewSource, "file");
    assert.equal(res.revision, 1);
    assert.equal(res.svgSha256, sha256(read(ws, "docs/diagrams/checkout.prod.svg")), "settings survive: identical image");
});

test("a kind hidden by the saved view stays hidden when the chart adds it", async () => {
    const ws = workspace();
    const one = await open(ws);
    const missing = await submit(one, "prod-missing-secret");
    assert.equal(missing.counts.byKind.Secret, undefined);
    await one.call("set_view", { expectedRevision: 1, changes: { hiddenKinds: ["Secret"] } });
    assert.equal((await one.call("save_view", { expectedRevision: 2 })).viewFileStatus, "written");
    await one.close();

    const two = await open(ws);
    const res = await submit(two, "prod");
    assert.equal(res.counts.byKind.Secret, 1);
    assert.deepEqual(res.hidden, { nodes: 1, edges: 1 });
    assert.deepEqual(two.instance.diagram.visible, { nodes: 4, edges: 2 });
});

test("hidden kinds the graph does not contain are reported and kept", async () => {
    const file = "schemaVersion: 1\nview:\n  hiddenKinds:\n    - Secret\n    - Secrets\n";
    const h = await open(workspace({ [PROD_FILE]: file }));
    const res = await submit(h, "prod");
    assert.equal(res.ok, true);
    assert.deepEqual(res.unmatchedHiddenKinds, ["Secrets"]);
    assert.equal(res.unmatchedHiddenKindCount, 1);
    assert.deepEqual(res.view.hiddenKinds, ["Secret", "Secrets"]);
});

test("generator records the running versions and is compared, never applied", async () => {
    const ws = workspace();
    const h = await open(ws);
    await submit(h, "prod");
    await h.call("save_view", { expectedRevision: 1 });
    const recorded = parseOnDisk(ws, PROD_FILE).generator;
    assert.deepEqual(recorded, {
        extension: h.instance.version, viz: h.instance.rendererCheck.vizVersion, graphviz: h.instance.jobs.graphvizVersion,
    });
    assert.match(recorded.graphviz, /^\d+\.\d+/);

    const run = async (file, options) => {
        const h2 = await open(workspace({ [PROD_FILE]: file }), undefined, options);
        return submit(h2, "prod");
    };
    const old = await run(fixture("old-generator"));
    assert.equal(old.generatorMatches, false);
    assert.equal(old.view.direction, "LR", "applied anyway");
    const differs = old.diagnostics.filter((d) => d.code === "VIEW_FILE_GENERATOR_DIFFERS");
    assert.equal(differs.length, 1);
    assert.equal(differs[0].severity, "info");
    assert.match(differs[0].message, /0\.9\.0/);

    const viz = h.instance.rendererCheck.vizVersion;
    assert.equal((await run(`schemaVersion: 1\nview:\n  direction: LR\ngenerator:\n  viz: "${viz}"\n`)).generatorMatches, true);
    assert.equal((await run(fixture("generator-partial"))).generatorMatches, viz === "3.31.0");
    assert.equal((await run(fixture("generator-empty"))).generatorMatches, null);
    assert.equal((await run(fixture("valid-hand-written"))).generatorMatches, null);
    // The only recorded key's running version is unknown: nothing to compare.
    assert.equal((await run(fixture("old-generator"), { version: null })).generatorMatches, null);
    assert.equal(compareGenerator({ graphviz: "12.2.1" }, { graphviz: null }).matches, null);

    for (const bad of ['"1.1.0 beta"', '"1.1\\"0"', '"a\\\\b"']) {
        assert.throws(() => parseViewFile(Buffer.from(`schemaVersion: 1\nview: {}\ngenerator:\n  extension: ${bad}\n`), { path: PROD_FILE }),
            (err) => err.diagnostics[0].code === "VIEW_FILE_FIELD_INVALID" && err.diagnostics[0].pointer === "/generator/extension", bad);
    }
});

test("a docs/diagrams link that leaves the workspace is refused; no action takes a view path", async (t) => {
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "cloud-arch-vf-out-")));
    temps.push(outside);
    writeFileSync(join(outside, "checkout.prod.view.yaml"), fixture("valid-lr-hidden"));
    const ws = workspace();
    mkdirSync(join(ws, "docs"));
    try {
        symlinkSync(outside, join(ws, "docs", "diagrams"), process.platform === "win32" ? "junction" : "dir");
    } catch (err) {
        t.skip(`cannot create links here: ${err.code}`);
        return;
    }
    const h = await open(ws);
    assertRejected(await submit(h, "prod"), "PATH_OUTSIDE_WORKSPACE");

    // Linked after a submission: saving is refused too.
    const ws2 = workspace();
    const h2 = await open(ws2);
    await submit(h2, "prod");
    mkdirSync(join(ws2, "docs"));
    symlinkSync(outside, join(ws2, "docs", "diagrams"), process.platform === "win32" ? "junction" : "dir");
    assert.equal((await h2.call("save_view", { expectedRevision: 1 })).code, "PATH_OUTSIDE_WORKSPACE");
    assert.deepEqual(readdirSync(outside), ["checkout.prod.view.yaml"]);

    const schemas = Object.fromEntries(h.canvas.options.actions.map((a) => [a.name, a.inputSchema]));
    assert.deepEqual(Object.keys(schemas.save_view.properties), ["expectedRevision"]);
    assert.ok(!Object.keys(schemas.publish_diagram.properties).some((k) => /view/i.test(k)));
    assert.equal((await h2.call("publish_diagram", { expectedRevision: 1, viewPath: "docs/diagrams/x.view.yaml" })).code, "INVALID_INPUT");
});

test("a docs/diagrams folder swapped for a link while a publish waits receives nothing", async (t) => {
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "cloud-arch-vf-out-")));
    temps.push(outside);
    const ws = workspace();
    mkdirSync(join(ws, "docs", "diagrams"), { recursive: true });
    const spare = join(ws, "docs", "diagrams-link");
    try {
        symlinkSync(outside, spare, process.platform === "win32" ? "junction" : "dir");
    } catch (err) {
        t.skip(`cannot create links here: ${err.code}`);
        return;
    }
    const h = await open(ws);
    await submit(h, "prod");
    // After the folder was checked, before the image is written.
    h.instance.hooks.beforeImageWrite = () => {
        renameSync(join(ws, "docs", "diagrams"), join(ws, "docs", "diagrams-old"));
        renameSync(spare, join(ws, "docs", "diagrams"));
    };
    const pub = await h.call("publish_diagram", { expectedRevision: 1 });
    assert.equal(pub.code, "PATH_OUTSIDE_WORKSPACE", pub.message);
    assert.deepEqual(readdirSync(outside), []);
});

test("a docs page or view file that is a named pipe never stalls the extension", { skip: process.platform === "win32" && "named pipes (FIFOs) do not exist on Windows" }, async () => {
    const mkfifo = (ws, rel) => {
        mkdirSync(dirname(join(ws, rel)), { recursive: true });
        const r = spawnSync("mkfifo", [join(ws, rel)]);
        assert.equal(r.status, 0, `mkfifo ${rel}: ${r.stderr}`);
    };

    // docs/architecture.md is a FIFO: the image is published, the docs update reports the problem.
    const ws = workspace();
    mkfifo(ws, "docs/architecture.md");
    const h = await open(ws);
    await submit(h, "prod");
    let started = Date.now();
    const pub = await h.call("publish_diagram", { expectedRevision: 1, updateDocs: true });
    assert.ok(Date.now() - started < 1000, "the docs page was not waited on");
    assert.equal(pub.ok, true, pub.message);
    assert.equal(pub.docsStatus, "missing_or_ambiguous");
    assert.equal(sha256(read(ws, "docs/diagrams/checkout.prod.svg")), pub.svgSha256);

    // The view file is a FIFO at submission: refused at once.
    const ws2 = workspace();
    mkfifo(ws2, PROD_FILE);
    const h2 = await open(ws2);
    started = Date.now();
    const res = await submit(h2, "prod");
    assert.ok(Date.now() - started < 1000, "the view file was not waited on");
    assertRejected(res, "FILE_READ_FAILED");
    assert.match(res.message, /not a regular file/);
});

test("a docs link that leaves the workspace creates nothing outside; a missing docs folder is created", async (t) => {
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "cloud-arch-vf-out-")));
    temps.push(outside);
    const ws = workspace();
    try {
        symlinkSync(outside, join(ws, "docs"), process.platform === "win32" ? "junction" : "dir");
    } catch (err) {
        t.skip(`cannot create links here: ${err.code}`);
        return;
    }
    const h = await open(ws);
    const sub = await submit(h, "prod");
    assert.equal(sub.ok, true, sub.message);
    assert.equal((await h.call("publish_diagram", { expectedRevision: 1 })).code, "PATH_OUTSIDE_WORKSPACE");
    assert.equal((await h.call("publish_diagram", { expectedRevision: 1, target: "docs/diagrams/deep/er/x.svg" })).code, "PATH_OUTSIDE_WORKSPACE");
    assert.equal((await h.call("save_view", { expectedRevision: 1 })).code, "PATH_OUTSIDE_WORKSPACE");
    assert.deepEqual(readdirSync(outside), [], "no diagrams folder was created outside the workspace");

    // Without any docs folder, publishing creates docs/diagrams/ (and a nested target folder) as before.
    const ws2 = workspace();
    const h2 = await open(ws2);
    await submit(h2, "prod");
    const pub = await h2.call("publish_diagram", { expectedRevision: 1, target: "docs/diagrams/nested/checkout.svg" });
    assert.equal(pub.ok, true, pub.message);
    assert.equal(sha256(read(ws2, "docs/diagrams/nested/checkout.svg")), pub.svgSha256);
    assert.ok(existsSync(join(ws2, PROD_FILE)), "the view file is written at its default path");
});

test("concurrent saves and publishes leave one consistent pair", async () => {
    const ws = workspace();
    const h = await open(ws);
    await submit(h, "prod");
    await h.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    const saves = await Promise.all(Array.from({ length: 5 }, () => h.call("save_view", { expectedRevision: 2 })));
    assert.deepEqual(saves.map((s) => s.viewFileStatus).sort(), ["unchanged", "unchanged", "unchanged", "unchanged", "written"]);
    assert.equal(parseOnDisk(ws, PROD_FILE).view.direction, "LR");
    assert.deepEqual(readdirSync(join(ws, "docs", "diagrams")).filter((f) => f.endsWith(".tmp")), []);

    // A save queued behind a view change still carries the old revision.
    const [changed, stale] = await Promise.all([
        h.call("set_view", { expectedRevision: 2, changes: { groupBy: "none" } }),
        h.call("save_view", { expectedRevision: 2 }),
    ]);
    assert.equal(changed.revision, 3);
    assert.equal(stale.code, "STALE_REVISION");
    assert.equal(parseOnDisk(ws, PROD_FILE).view.groupBy, "namespace");

    // Closing the canvas during a save writes nothing.
    const ws2 = workspace();
    const h2 = await open(ws2);
    await submit(h2, "prod");
    h2.instance.hooks.beforeViewWrite = () => h2.close();
    assert.equal((await h2.call("save_view", { expectedRevision: 1 })).code, "CANCELLED");
    assert.ok(!existsSync(join(ws2, PROD_FILE)));

    // Two instances, one pair, publishing at once: the files on disk always come from one publish.
    const shared = workspace();
    const c = createCanvasOptions();
    canvases.push(c);
    const a = await open(shared, c);
    const b = await open(shared, c);
    await submit(a, "prod");
    await submit(b, "prod");
    const va = await a.call("set_view", { expectedRevision: 1, changes: { direction: "LR", hiddenKinds: ["Secret"] } });
    const vb = await b.call("set_view", { expectedRevision: 1, changes: { groupBy: "none" } });
    const byHash = new Map([[va.svgSha256, a.instance.view], [vb.svgSha256, b.instance.view]]);
    a.instance.hooks.beforeImageWrite = () => sleep(15);
    for (let run = 0; run < 20; run++) {
        const [pa, pb] = await Promise.all([
            a.call("publish_diagram", { expectedRevision: 2 }), b.call("publish_diagram", { expectedRevision: 2 }),
        ]);
        assert.ok(pa.ok && pb.ok);
        const svgView = byHash.get(sha256(read(shared, "docs/diagrams/checkout.prod.svg")));
        assert.deepEqual(parseOnDisk(shared, PROD_FILE).view, svgView, `run ${run}: the SVG and the view file come from one instance`);
    }

    // A's save during B's publish waits for both of B's files.
    a.instance.hooks.beforeImageWrite = undefined;
    b.instance.hooks.beforeImageWrite = () => sleep(30);
    let seenByB = null;
    b.instance.hooks.beforeViewWrite = () => { seenByB = parseOnDisk(shared, PROD_FILE).view; };
    put(shared, PROD_FILE, serializeViewFile({ ...PROD, view: DEFAULT }));
    const publishing = b.call("publish_diagram", { expectedRevision: 2 });
    await sleep(5);
    const saving = a.call("save_view", { expectedRevision: 2 });
    await Promise.all([publishing, saving]);
    assert.deepEqual(seenByB, DEFAULT, "A's save did not land between B's image and view file");
    assert.deepEqual(parseOnDisk(shared, PROD_FILE).view, a.instance.view, "A saved after B finished");
});

test("responses stay bounded, quote little and never leak the sentinel", async () => {
    const outputs = [];
    // Worst case: 50 hidden kinds of 63 characters, none in the graph, and 20 manifest diagnostics.
    const ws = workspace({ "docs/diagrams/demo.test.view.yaml": fixture("max-hidden-kinds") });
    const docs = Array.from({ length: 20 }, (_, i) => `apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w${i}\n  namespace: shop\n`).join("---\n");
    put(ws, "big/manifests.yaml", docs);
    put(ws, "big/contract.json", JSON.stringify({
        schemaVersion: 1, manifestPath: "manifests.yaml",
        provenance: { producer: "helm", release: "demo", profile: "test", namespace: "shop", generatedAt: "2026-11-01T12:00:00Z", mode: "client" },
    }));
    const h = await open(ws);
    const res = await h.call("submit_manifests", { contractPath: "big/contract.json" });
    outputs.push(res);
    assert.equal(res.ok, true, res.message);
    assert.ok(res.diagnosticCount >= 20, `diagnostics: ${res.diagnosticCount}`);
    assert.ok(size(res) < 4096, `submit response is ${size(res)} bytes`);
    assert.equal(res.view.hiddenKinds.length, 20);
    assert.equal(res.unmatchedHiddenKinds.length, 10);
    assert.equal(res.hiddenKindCount, 50);
    assert.equal(res.unmatchedHiddenKindCount, 50);
    assert.equal(res.hiddenKindsTruncated, true);
    const saved = await h.call("save_view", { expectedRevision: 1 });
    outputs.push(saved);
    assert.ok(size(saved) < 4096);

    // An error with many diagnostics.
    const many = `schemaVersion: 1\nview:\n  hiddenKinds:\n${Array.from({ length: 50 }, (_, i) => `    - bad-${i}\n`).join("")}`;
    const h2 = await open(workspace({ [PROD_FILE]: many }));
    const failed = await submit(h2, "prod");
    outputs.push(failed);
    assert.equal(failed.diagnosticCount, 50);
    assert.ok(size(failed) < 4096, `error response is ${size(failed)} bytes`);

    // A 5,000-character unknown key is cut.
    const longKey = "k".repeat(5000);
    // An explicit key (? ...): YAML refuses implicit keys over 1024 characters.
    const h3 = await open(workspace({ [PROD_FILE]: `schemaVersion: 1\n? ${longKey}\n: 1\nview: {}\n` }));
    const cut = await submit(h3, "prod");
    outputs.push(cut);
    assert.equal(cut.diagnostics[0].code, "VIEW_FILE_UNKNOWN_FIELD");
    assert.ok(!JSON.stringify(cut).includes("k".repeat(65)), "no quoted value longer than 64 characters");

    // Prod carries the secret sentinel; it reaches no response, state or view file.
    const ws4 = workspace();
    const h4 = await open(ws4);
    outputs.push(await submit(h4, "prod"));
    outputs.push(await h4.call("publish_diagram", { expectedRevision: 1 }));
    outputs.push(await h4.call("save_view", { expectedRevision: 1 }));
    const texts = [...outputs.map((o) => JSON.stringify(o)), JSON.stringify(h4.instance.snapshot()), read(ws4, PROD_FILE).toString()];
    for (const text of texts) for (const s of SENTINELS) assert.doesNotMatch(text, s);
});

test("save_view is registered for the agent and allowed from the panel", () => {
    assert.ok(AGENT_ACTIONS.has("save_view") && PANEL_ACTIONS.has("save_view"));
    assert.ok(!PANEL_ACTIONS.has("submit_manifests"));
});

// --- Ownership and versions -----------------------------------------------------

test("checkout-api/prod and checkout/api-prod get their own files", async () => {
    const ws = workspace();
    const a = await open(ws);
    assert.equal((await a.call("submit_manifests", { contractPath: pairSubmission(ws, "checkout-api", "prod") })).ok, true);
    assert.equal((await a.call("publish_diagram", { expectedRevision: 1 })).ok, true);
    const b = await open(ws);
    const res = await b.call("submit_manifests", { contractPath: pairSubmission(ws, "checkout", "api-prod") });
    assert.ok(!res.diagnostics.some((d) => d.code === "VIEW_FILE_OWNER_MISMATCH"), JSON.stringify(res.diagnostics));
    assert.equal((await b.call("publish_diagram", { expectedRevision: 1 })).ok, true);
    assert.deepEqual(readdirSync(join(ws, "docs", "diagrams")).sort(),
        ["checkout-api.prod.svg", "checkout-api.prod.view.yaml", "checkout.api-prod.svg", "checkout.api-prod.view.yaml"]);
});

test("a file owned by another release and profile is never loaded or overwritten, but the diagram is shown", async () => {
    const ws = workspace();
    const ab = await open(ws);
    await ab.call("submit_manifests", { contractPath: pairSubmission(ws, "a-b", "c") });
    await ab.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    assert.equal((await ab.call("publish_diagram", { expectedRevision: 2 })).viewFileStatus, "written");
    // Its files copied under the names of release a, profile b-c (renamed by hand, for example).
    const rel = "docs/diagrams/a.b-c.view.yaml";
    const svgRel = "docs/diagrams/a.b-c.svg";
    put(ws, rel, read(ws, "docs/diagrams/a-b.c.view.yaml"));
    put(ws, svgRel, read(ws, "docs/diagrams/a-b.c.svg"));
    const before = { view: stamp(ws, rel), svg: stamp(ws, svgRel) };

    const other = await open(ws);
    const res = await other.call("submit_manifests", { contractPath: pairSubmission(ws, "a", "b-c") });
    assert.equal(res.ok, true, res.message);
    assert.equal(res.viewSource, "default");
    assert.equal(res.view.direction, "TB", "the other diagram's saved view is not applied");
    const warning = res.diagnostics.find((d) => d.code === "VIEW_FILE_OWNER_MISMATCH");
    assert.equal(warning?.severity, "warning", JSON.stringify(res.diagnostics));
    assert.ok(warning.message.includes("release a-b, profile c") && warning.message.includes("release a, profile b-c"), warning.message);
    assert.equal(viewOf(other).problem.code, "VIEW_FILE_OWNER_MISMATCH");
    // Publishing and saving stay refused, and nothing is written.
    assert.equal((await other.call("publish_diagram", { expectedRevision: 1, updateDocs: true })).code, "VIEW_FILE_OWNER_MISMATCH");
    assert.equal((await other.call("save_view", { expectedRevision: 1 })).code, "VIEW_FILE_OWNER_MISMATCH");
    assert.deepEqual({ view: stamp(ws, rel), svg: stamp(ws, svgRel) }, before);
    assert.ok(!existsSync(join(ws, "docs/architecture.md")), "the docs page was not created");

    // Created mid-session instead.
    const ws2 = workspace();
    const mid = await open(ws2);
    await mid.call("submit_manifests", { contractPath: pairSubmission(ws2, "a", "b-c") });
    put(ws2, rel, read(ws, rel));
    const before2 = stamp(ws2, rel);
    assert.equal((await mid.call("save_view", { expectedRevision: 1 })).code, "VIEW_FILE_OWNER_MISMATCH");
    // The publish is refused before anything is written.
    const pub = await mid.call("publish_diagram", { expectedRevision: 1 });
    assert.equal(pub.ok, false);
    assert.equal(pub.code, "VIEW_FILE_OWNER_MISMATCH");
    assert.match(pub.message, /belongs to release a-b.*Nothing was published\.$/);
    assert.ok(!existsSync(join(ws2, svgRel)), "no image was written");
    assert.deepEqual(stamp(ws2, rel), before2);

    // A hand-written file without diagram loads and gains the block when saved.
    const ws3 = workspace({ [rel]: "schemaVersion: 1\nview:\n  direction: LR\n" });
    const h = await open(ws3);
    const loaded = await h.call("submit_manifests", { contractPath: pairSubmission(ws3, "a", "b-c") });
    assert.equal(loaded.viewSource, "file");
    assert.equal((await h.call("save_view", { expectedRevision: 1 })).viewFileStatus, "written");
    assert.deepEqual(parseOnDisk(ws3, rel).diagram, { release: "a", profile: "b-c" });

    assert.throws(() => parseViewFile(fixture("bad-diagram-block"), { path: PROD_FILE }),
        (err) => err.diagnostics[0].code === "VIEW_FILE_UNKNOWN_FIELD" && err.diagnostics[0].pointer === "/diagram/chart");
    assert.throws(() => parseViewFile(Buffer.from("schemaVersion: 1\ndiagram:\n  release: Checkout\n  profile: prod\nview: {}\n"), { path: PROD_FILE }),
        (err) => err.diagnostics[0].code === "VIEW_FILE_FIELD_INVALID" && err.diagnostics[0].pointer === "/diagram/release");
});

test("a file from a newer version is never overwritten", async () => {
    const ws = workspace();
    const h = await open(ws);
    await submit(h, "prod");
    put(ws, PROD_FILE, fixture("schema-2"));
    const before = stamp(ws, PROD_FILE);
    assert.equal((await h.call("save_view", { expectedRevision: 1 })).code, "VIEW_FILE_SCHEMA_UNSUPPORTED");
    // The publish is refused, and neither the image nor the view file is written.
    const pub = await h.call("publish_diagram", { expectedRevision: 1 });
    assert.equal(pub.ok, false);
    assert.equal(pub.code, "VIEW_FILE_SCHEMA_UNSUPPORTED");
    assert.ok(!existsSync(join(ws, "docs/diagrams/checkout.prod.svg")), "no image was written");
    assert.deepEqual(stamp(ws, PROD_FILE), before);

    const fresh = await open(ws);
    const res = await submit(fresh, "prod");
    assertRejected(res, "VIEW_FILE_SCHEMA_UNSUPPORTED");
    assert.match(res.hint, /Update the extension/);
    assert.match(res.hint, /delete or rename that file yourself/);
    assert.deepEqual(stamp(ws, PROD_FILE), before, "the extension neither deletes nor renames it");
});

test("the panel state's viewFile has the documented fields and values", async () => {
    const fields = ["path", "source", "exists", "last", "problem", "unsaved"];
    const ws = workspace({ [PROD_FILE]: fixture("valid-lr-hidden") });
    const fresh = await open(workspace());
    await submit(fresh, "prod");
    assert.deepEqual(viewOf(fresh), { path: PROD_FILE, source: "default", exists: false, last: null, problem: null, unsaved: false });

    const h = await open(ws);
    await submit(h, "prod");
    let s = viewOf(h);
    assert.deepEqual(Object.keys(s), fields);
    assert.deepEqual(s, { path: PROD_FILE, source: "file", exists: true, last: { action: "loaded", revision: 1, status: "loaded" }, problem: null, unsaved: false });

    const staging = await submit(h, "staging");
    s = viewOf(h);
    assert.deepEqual(s, { path: STAGING_FILE, source: "session", exists: false, last: null, problem: null, unsaved: false });
    assert.equal(staging.viewSource, "session");

    await submit(h, "prod");
    await h.call("set_view", { expectedRevision: 3, changes: { direction: "TB" } });
    assert.equal(viewOf(h).unsaved, true);
    // A failed save leaves unsaved, last and the baseline as they were.
    mkdirSync(join(ws, "docs", "diagrams", "blocker"), { recursive: true });
    rmSync(join(ws, PROD_FILE));
    mkdirSync(join(ws, PROD_FILE));
    const lastBefore = viewOf(h).last;
    assert.equal((await h.call("save_view", { expectedRevision: 4 })).code, "WRITE_FAILED");
    s = viewOf(h);
    assert.equal(s.unsaved, true);
    assert.deepEqual(s.last, lastBefore);
    assert.deepEqual(s.problem.action, "saved");
    rmSync(join(ws, PROD_FILE), { recursive: true });
    const ok = await h.call("save_view", { expectedRevision: 4 });
    assert.equal(ok.viewFileStatus, "written");
    s = viewOf(h);
    assert.deepEqual(s, { path: PROD_FILE, source: "file", exists: true, last: { action: "saved", revision: 4, status: "written" }, problem: null, unsaved: false });
    assert.equal(viewFilePath(PROD), PROD_FILE);
});

// --- The overwrite guard ---------------------------------------------------------

test("a publish that would replace another pair's image is refused before anything is written", async () => {
    const ws = workspace();
    const a = await open(ws);
    const b = await open(ws);
    // Both canvases have their submission before either publishes, so neither loaded a view file.
    assert.equal((await a.call("submit_manifests", { contractPath: pairSubmission(ws, "a-b", "c") })).ok, true);
    assert.equal((await b.call("submit_manifests", { contractPath: pairSubmission(ws, "a", "b-c") })).ok, true);

    const first = await a.call("publish_diagram", { expectedRevision: 1 });
    assert.equal(first.viewFileStatus, "written");
    // A's files, copied under B's names (renamed by hand, for example).
    const svg = "docs/diagrams/a.b-c.svg";
    const view = "docs/diagrams/a.b-c.view.yaml";
    put(ws, svg, read(ws, "docs/diagrams/a-b.c.svg"));
    put(ws, view, read(ws, "docs/diagrams/a-b.c.view.yaml"));
    const before = { svg: stamp(ws, svg), view: stamp(ws, view) };

    const second = await b.call("publish_diagram", { expectedRevision: 1 });
    assert.equal(second.ok, false);
    assert.equal(second.code, "VIEW_FILE_OWNER_MISMATCH");
    assert.ok(second.message.includes("release a-b, profile c") && second.message.includes("release a, profile b-c"), second.message);
    assert.match(second.message, /Nothing was published\.$/);
    assert.equal(second.state, "ready");
    assert.equal(second.revision, 1);
    assert.deepEqual(stamp(ws, svg), before.svg, "the first diagram's image is untouched");
    assert.equal(sha256(read(ws, svg)), first.svgSha256);
    assert.deepEqual(stamp(ws, view), before.view);
    assert.equal(b.instance.lastPublish, null);
    assert.equal(viewOf(b).problem.action, "published");
    assert.equal(viewOf(b).problem.code, "VIEW_FILE_OWNER_MISMATCH");
});

test("an existing image is not replaced when no view file names its owner", async () => {
    const svg = "docs/diagrams/a-b.c.svg";
    const view = "docs/diagrams/a-b.c.view.yaml";
    for (const [label, ownerless] of [["view file missing", null], ["view file without diagram", "schemaVersion: 1\nview: {}\n"]]) {
        const ws = workspace();
        const a = await open(ws);
        await a.call("submit_manifests", { contractPath: pairSubmission(ws, "a", "b-c") });
        assert.equal((await a.call("publish_diagram", { expectedRevision: 1 })).ok, true, label);
        // A's image copied under B's name (renamed by hand, for example).
        put(ws, svg, read(ws, "docs/diagrams/a.b-c.svg"));
        if (ownerless) put(ws, view, ownerless);
        const before = stamp(ws, svg);

        const b = await open(ws);
        await b.call("submit_manifests", { contractPath: pairSubmission(ws, "a-b", "c") });
        const pub = await b.call("publish_diagram", { expectedRevision: 1 });
        assert.equal(pub.code, "VIEW_FILE_OWNER_MISMATCH", label);
        assert.match(pub.message, /a-b\.c\.svg already exists and no view file names its release and profile.*Nothing was published\.$/, label);
        const saved = await b.call("save_view", { expectedRevision: 1 });
        assert.equal(saved.code, "VIEW_FILE_OWNER_MISMATCH", label);
        assert.deepEqual(stamp(ws, svg), before, `${label}: the image is untouched`);
        if (ownerless) assert.equal(read(ws, view).toString(), ownerless, `${label}: the view file is untouched`);
        else assert.ok(!existsSync(join(ws, view)), `${label}: no view file was created`);
    }
});

test("an existing image whose view file names this release and profile is replaced by a new canvas", async () => {
    const ws = workspace();
    const first = await open(ws);
    await submit(first, "prod");
    assert.equal((await first.call("publish_diagram", { expectedRevision: 1 })).ok, true);
    const second = await open(ws);
    await submit(second, "prod");
    await second.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    const pub = await second.call("publish_diagram", { expectedRevision: 2 });
    assert.equal(pub.ok, true, pub.message);
    assert.equal(sha256(read(ws, "docs/diagrams/checkout.prod.svg")), pub.svgSha256);
});

test("this diagram's view file does not vouch for another existing image", async () => {
    const other = "docs/diagrams/payments.prod.svg";
    const ws = workspace({ [other]: "<svg>payments</svg>" });
    const h = await open(ws);
    await submit(h, "prod");
    assert.equal((await h.call("publish_diagram", { expectedRevision: 1 })).viewFileStatus, "written");
    const before = stamp(ws, other);

    const pub = await h.call("publish_diagram", { expectedRevision: 1, target: other });
    assert.equal(pub.code, "VIEW_FILE_OWNER_MISMATCH");
    assert.deepEqual(stamp(ws, other), before, "the other diagram's image is untouched");
    // Only once the user agreed: overwrite replaces it.
    const replaced = await h.call("publish_diagram", { expectedRevision: 1, target: other, overwrite: true });
    assert.equal(replaced.ok, true, replaced.message);
    assert.equal(sha256(read(ws, other)), replaced.svgSha256);

    // A new file is fine, and so is publishing it again from the same render.
    const fresh = "docs/diagrams/checkout-copy.svg";
    assert.equal((await h.call("publish_diagram", { expectedRevision: 1, target: fresh })).ok, true);
    assert.equal((await h.call("publish_diagram", { expectedRevision: 1, target: fresh })).ok, true);
});

test("two diagrams publishing to the same new file: the second is refused, not written over the first", async () => {
    const ws = workspace();
    const target = "docs/diagrams/overview.svg";
    const a = await open(ws);
    const b = await open(ws);
    await submit(a, "prod");
    assert.equal((await b.call("submit_manifests", { contractPath: pairSubmission(ws, "payments", "prod") })).ok, true);
    // A has checked (no file yet) and waits; meanwhile B publishes to the same file.
    let bResult;
    a.instance.hooks.beforeImageWrite = async () => {
        bResult = await b.call("publish_diagram", { expectedRevision: 1, target });
    };
    const aResult = await a.call("publish_diagram", { expectedRevision: 1, target });
    assert.equal(bResult.ok, true, bResult.message);
    assert.equal(aResult.code, "VIEW_FILE_OWNER_MISMATCH");
    assert.equal(sha256(read(ws, target)), bResult.svgSha256, "B's image is untouched");
});

test("a protected view file also refuses a custom target and leaves the docs page alone", async () => {
    const docs = "# Architecture\n\n<!-- cloud-architecture-designer:checkout.prod:start -->\nold\n<!-- cloud-architecture-designer:checkout.prod:end -->\n";
    const ws = workspace({ "docs/architecture.md": docs });
    const h = await open(ws);
    await submit(h, "prod");
    put(ws, PROD_FILE, fixture("wrong-owner"));
    const before = { view: stamp(ws, PROD_FILE), docs: stamp(ws, "docs/architecture.md") };
    const res = await h.call("publish_diagram", { expectedRevision: 1, target: "docs/diagrams/custom/checkout.svg", updateDocs: true, overwrite: true });
    assert.equal(res.code, "VIEW_FILE_OWNER_MISMATCH");
    assert.ok(!existsSync(join(ws, "docs/diagrams/custom/checkout.svg")), "the custom target was not written");
    assert.deepEqual(stamp(ws, PROD_FILE), before.view);
    assert.deepEqual(stamp(ws, "docs/architecture.md"), before.docs);
});

test("an oversized or unreadable view file is left alone", async (t) => {
    const ws = workspace();
    const h = await open(ws);
    await submit(h, "prod");
    put(ws, PROD_FILE, Buffer.concat([fixture("valid-minimal"), Buffer.from(`# ${"x".repeat(MAX_VIEW_FILE_BYTES)}\n`)]));
    const big = stamp(ws, PROD_FILE);
    const saved = await h.call("save_view", { expectedRevision: 1 });
    assert.equal(saved.code, "LIMIT_EXCEEDED");
    assert.match(saved.message, /It was left as it is\.$/);
    assert.equal((await h.call("publish_diagram", { expectedRevision: 1 })).code, "LIMIT_EXCEEDED");
    assert.deepEqual(stamp(ws, PROD_FILE), big);
    assert.ok(!existsSync(join(ws, "docs/diagrams/checkout.prod.svg")));

    if (process.platform === "win32" || process.getuid?.() === 0) {
        t.diagnostic("the unreadable-file case needs POSIX permissions and a user other than root");
        return;
    }
    put(ws, PROD_FILE, fixture("valid-lr-hidden"));
    chmodSync(join(ws, PROD_FILE), 0o000);
    try {
        assert.equal((await h.call("save_view", { expectedRevision: 1 })).code, "FILE_READ_FAILED");
        assert.equal((await h.call("publish_diagram", { expectedRevision: 1 })).code, "FILE_READ_FAILED");
    } finally {
        chmodSync(join(ws, PROD_FILE), 0o644);
    }
    assert.ok(read(ws, PROD_FILE).equals(fixture("valid-lr-hidden")));
});

test("a view file that cannot be checked fails the submission without an absolute path", async (t) => {
    if (process.platform === "win32" || process.getuid?.() === 0) {
        t.skip("needs POSIX permissions and a user other than root");
        return;
    }
    const ws = workspace();
    put(ws, PROD_FILE, fixture("valid-lr-hidden"));
    const dir = join(ws, "docs", "diagrams");
    chmodSync(dir, 0o600); // listable, but nothing inside can be looked up
    try {
        const h = await open(ws);
        const res = await submit(h, "prod");
        assert.equal(res.code, "FILE_READ_FAILED");
        assert.ok(!res.message.includes(ws) && !JSON.stringify(h.instance.snapshot()).includes(ws), res.message);
    } finally {
        chmodSync(dir, 0o755);
    }
});

test("a newer version is recognized even where the strict parser fails", async () => {
    const files = {
        "anchor and alias": "schemaVersion: 2\nbase: &b {direction: LR}\nview: *b\n",
        "broken YAML": "schemaVersion: 3\nview: [broken\n",
        "duplicated key": "schemaVersion: 1\nschemaVersion: 2\nview: {}\n",
        "tagged version": "schemaVersion: !!str 1\nview: {}\n",
    };
    for (const [label, content] of Object.entries(files)) {
        const ws = workspace();
        const h = await open(ws);
        await submit(h, "prod");
        put(ws, PROD_FILE, content); // created after the canvas loaded the submission
        const before = stamp(ws, PROD_FILE);
        assert.equal((await h.call("save_view", { expectedRevision: 1 })).code, "VIEW_FILE_SCHEMA_UNSUPPORTED", label);
        assert.equal((await h.call("publish_diagram", { expectedRevision: 1 })).code, "VIEW_FILE_SCHEMA_UNSUPPORTED", label);
        assert.deepEqual(stamp(ws, PROD_FILE), before, label);
        assert.ok(!existsSync(join(ws, "docs/diagrams/checkout.prod.svg")), label);
    }
});

test("the owner is read from damaged files too; damaged files without evidence stay replaceable", () => {
    const check = (content) => assertReplaceable(Buffer.from(content), { path: PROD_FILE, owner: PROD });
    const owner = (err) => err.code === "VIEW_FILE_OWNER_MISMATCH";
    assert.throws(() => check("schemaVersion: 1\ndiagram:\n  release: other\n  profile: prod\nview: [broken\n"), owner);
    assert.throws(() => check("diagram: {release: other, profile: prod}\nview: [broken\n"), owner);
    assert.throws(() => check("schemaVersion: 1\ndiagram:\n  release: checkout\nview: {}\n"), owner, "a diagram block without a profile");
    assert.throws(() => check("schemaVersion: 1\ndiagram: checkout\nview: {}\n"), owner, "a diagram that is not a mapping");
    assert.throws(() => check("diagram:\n  release: checkout\n  profile: prod\n  release: other\nview: {}\n"), owner, "a repeated release");

    // Replaceable.
    for (const content of [
        "view: [broken\n",
        "# just a comment\n",
        "",
        "schemaVersion: 1\nview: {}\n",
        "schemaVersion: 1\ndiagram:\n  release: checkout\n  profile: prod\nview: [broken\n",
        serializeViewFile({ ...PROD, view: LR_HIDDEN }).toString(),
    ]) {
        assert.doesNotThrow(() => check(content), JSON.stringify(content));
    }
    assert.throws(() => check(fixture("schema-2").toString()), (err) => err.code === "VIEW_FILE_SCHEMA_UNSUPPORTED");
});

test("a view file that changes between the guard and the rename is never overwritten", async () => {
    const ws = workspace();
    const h = await open(ws);
    await submit(h, "prod");
    await h.call("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    /** Makes the next rename attempt find `content` on disk, written by "someone else". */
    const interfere = (content) => {
        let once = true;
        h.instance.hooks.beforeViewCommit = () => {
            if (once) put(ws, PROD_FILE, content);
            once = false;
        };
    };

    // Created by someone else while saving, where there was no file.
    interfere("created meanwhile\n");
    assert.equal((await h.call("save_view", { expectedRevision: 2 })).code, "VIEW_FILE_CONFLICT");
    assert.equal(read(ws, PROD_FILE).toString(), "created meanwhile\n");

    // Edited by someone else while saving.
    interfere("edited meanwhile\n");
    assert.equal((await h.call("save_view", { expectedRevision: 2 })).code, "VIEW_FILE_CONFLICT");
    assert.equal(read(ws, PROD_FILE).toString(), "edited meanwhile\n");

    // During a publish the image is already written, so the conflict is reported as write_failed.
    interfere("edited during publish\n");
    const pub = await h.call("publish_diagram", { expectedRevision: 2 });
    assert.equal(pub.ok, true);
    assert.equal(pub.viewFileStatus, "write_failed");
    assert.match(pub.viewFileMessage, /changed while it was being saved/);
    assert.equal(read(ws, PROD_FILE).toString(), "edited during publish\n");

    // Without interference the same save succeeds.
    h.instance.hooks.beforeViewCommit = undefined;
    assert.equal((await h.call("save_view", { expectedRevision: 2 })).viewFileStatus, "written");
    assert.equal(parseOnDisk(ws, PROD_FILE).view.direction, "LR");
});

test("a replaced file keeps its POSIX permission bits", { skip: process.platform === "win32" && "needs POSIX permissions" }, async () => {
    const ws = workspace();
    const file = join(ws, "a.svg");
    for (const mode of [0o600, 0o640]) {
        writeFileSync(file, "old");
        chmodSync(file, mode);
        await writeAtomic(ws, "a.svg", Buffer.from("new"));
        assert.equal(readFileSync(file, "utf8"), "new");
        assert.equal(statSync(file).mode & 0o777, mode, mode.toString(8));
    }
});
