// The before/after workflow.
//   - submissions tied to a request with requestId + role (baseline or working_tree), checked before ingestion
//   - the "potentially stale" marker, cleared only by a working-tree render for that request or by dismissal
//   - the baseline commit captured with git, HEAD changes, and "Use the new commit as baseline"
//   - the automatic last-commit comparison, its coverage, and "inconclusive" when the renders differ
//   - an associated baseline kept but not shown, and show_render to go back to a request's render
// Uses real git in temporary repositories. Run with `npm test`. No Copilot host, Helm, browser or network is required.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCanvasOptions } from "../.github/extensions/cloud-architecture-designer/lib/canvas.mjs";
import { MAX_SNAPSHOTS } from "../.github/extensions/cloud-architecture-designer/lib/instance.mjs";
import { edgeId } from "../.github/extensions/cloud-architecture-designer/lib/graph.mjs";
import { COVERAGE_TEXT, readHead } from "../.github/extensions/cloud-architecture-designer/lib/lifecycle.mjs";
import { cacheIgnoredByGit } from "../.github/extensions/cloud-architecture-designer/lib/reports.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SENTINELS = [/HELM_ARCH_SENTINEL_9f2c41/, /SEVMTV9BUkNIX1NFTlRJTkVMXzlmMmM0MQ/];
const PROD_VALUES = ["values/common.yaml", "values/prod.yaml"];

const ID = {
    deploy: "k8s/apps/Deployment/namespaced/shop/checkout",
    secret: "k8s/core/Secret/namespaced/shop/checkout",
    svc: "k8s/core/Service/namespaced/shop/checkout",
};
const SELECTS = edgeId(ID.svc, "selects_pods", ID.deploy);

// --- Harness -------------------------------------------------------------------

const canvases = [];
const temps = [];
after(async () => {
    await Promise.all(canvases.map((c) => c.closeAll()));
    for (const dir of temps) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** A temporary workspace with the rendered fixtures under r/<case>/. Not a git repository. */
function workspace() {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cloud-arch-life-")));
    temps.push(dir);
    cpSync(join(ROOT, "test", "fixtures", "rendered"), join(dir, "r"), { recursive: true });
    return dir;
}

function git(ws, ...args) {
    return execFileSync("git", args, { cwd: ws, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A git repository holding the fixtures in one commit. Its own hooks folder is empty, so no hook runs. */
function gitWorkspace({ commit = true } = {}) {
    const ws = workspace();
    git(ws, "init", "-q");
    git(ws, "config", "user.email", "test@example.invalid");
    git(ws, "config", "user.name", "Test");
    git(ws, "config", "commit.gpgsign", "false");
    git(ws, "config", "core.hooksPath", ".no-hooks");
    if (!commit) return { ws, head: null };
    git(ws, "add", "-A");
    git(ws, "commit", "-q", "-m", "fixtures");
    return { ws, head: git(ws, "rev-parse", "HEAD") };
}

/** A new commit in `ws`. Returns its ID. */
function commitMore(ws, name = "more.txt") {
    writeFileSync(join(ws, name), `${name}\n`);
    git(ws, "add", name);
    git(ws, "commit", "-q", "-m", name);
    return git(ws, "rev-parse", "HEAD");
}

/**
 * Copies the rendered fixture `from` to r/<name>/, with the provenance changed by `provenance`.
 * The values files default to prod's, so renders of different fixtures were made "the same way".
 */
function variant(ws, from, name, provenance = {}) {
    const dst = join(ws, "r", name);
    mkdirSync(dst, { recursive: true });
    cpSync(join(ws, "r", from, "manifests.yaml"), join(dst, "manifests.yaml"));
    const contract = JSON.parse(readFileSync(join(ws, "r", from, "contract.json"), "utf8"));
    contract.provenance = { ...contract.provenance, values: PROD_VALUES, ...provenance };
    writeFileSync(join(dst, "contract.json"), JSON.stringify(contract, null, 2));
    return `r/${name}/contract.json`;
}

let nextId = 1;
async function open(ws) {
    const c = createCanvasOptions();
    canvases.push(c);
    const instanceId = `life-${nextId++}`;
    const ctx = { sessionId: "test", extensionId: "test", canvasId: "cloud-architecture-designer", instanceId, session: { workingDirectory: ws } };
    const { url } = await c.options.open(ctx);
    const agent = (name, input) => {
        const action = c.options.actions.find((a) => a.name === name);
        if (!action) throw new Error(`${name} is not registered for the agent`);
        return action.handler({ ...ctx, actionName: name, input });
    };
    const panel = async (name, input) => (await panelPost(url, name, input)).json;
    const submit = (contractPath, extra = {}) => agent("submit_manifests", { contractPath, ...extra });
    const state = async () => (await http(url, { path: "state.json" })).json;
    return { canvas: c, ws, url, agent, panel, submit, state, instance: await c.instances.get(instanceId) };
}

function http(url, { method = "GET", path = "", headers = {}, body } = {}) {
    const u = new URL(path, url);
    return new Promise((resolveReq, reject) => {
        const req = request({ hostname: u.hostname, port: u.port, path: u.pathname, method, headers, agent: false }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => {
                const text = Buffer.concat(chunks).toString("utf8");
                let json = null;
                try { json = JSON.parse(text); } catch { /* not JSON */ }
                resolveReq({ status: res.statusCode, text, json });
            });
        });
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

function panelPost(url, name, input) {
    const body = JSON.stringify(input);
    return http(url, {
        method: "POST", path: `actions/${name}`, body,
        headers: {
            Origin: new URL(url).origin, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin",
            "Content-Length": Buffer.byteLength(body),
        },
    });
}

function ok(res) {
    assert.equal(res.ok, true, JSON.stringify(res));
    return res;
}

/**
 * A git workspace with prod submitted (unassociated) and one request created through the panel.
 * Returns the harness plus { head, renderId, requestId, req: () => the request in state.json }.
 */
async function withChange({ intent = "change", elementId = ID.svc, git: useGit = true } = {}) {
    const { ws, head } = useGit ? gitWorkspace() : { ws: workspace(), head: null };
    const h = await open(ws);
    const { renderId } = ok(await h.submit("r/prod/contract.json"));
    const created = ok(await h.panel("create_request", { intent, text: intent === "refresh" ? "" : "Make this Service select the API.", renderId, elementId }));
    const req = async () => (await h.state()).requests.find((r) => r.requestId === created.requestId);
    return { ...h, head, renderId, requestId: created.requestId, req };
}

const baselineOf = (h, path) => h.submit(path, { requestId: h.requestId, role: "baseline" });
const workingTreeOf = (h, path) => h.submit(path, { requestId: h.requestId, role: "working_tree" });

// --- Inputs ------------------------------------------------------------------------

test("requestId without role, role without requestId, or an unknown role is INVALID_INPUT and changes nothing", async () => {
    const h = await withChange();
    const before = await h.state();
    for (const extra of [{ requestId: h.requestId }, { role: "baseline" }, { requestId: h.requestId, role: "after" }, { requestId: "q-1", role: "baseline" }]) {
        const res = await h.submit("r/prod/contract.json", extra);
        assert.equal(res.ok, false, JSON.stringify(extra));
        assert.equal(res.code, "INVALID_INPUT", JSON.stringify(extra));
    }
    const now = await h.state();
    assert.equal(now.revision, before.revision);
    assert.equal(now.status, "ready");
    assert.equal(now.retainedSnapshots, before.retainedSnapshots);
});

// --- Stale marker ----------------------------------------------------------------

test("stale after the request is made; still stale after a failed render and a baseline; fresh after its working tree", async () => {
    const h = await withChange();
    assert.equal((await h.req()).lifecycle.stale, true, "creating a change request (to copy or send it) marks the diagram stale");

    // A failed working-tree render: the association is fine, but the manifest is missing.
    const broken = variant(h.ws, "prod", "wt-broken");
    rmSync(join(h.ws, "r", "wt-broken", "manifests.yaml"));
    const failed = await workingTreeOf(h, broken);
    assert.equal(failed.ok, false);
    assert.notEqual(failed.code, "ASSOCIATION_REJECTED");
    assert.equal((await h.req()).lifecycle.stale, true, "a failed render leaves it stale");

    ok(await baselineOf(h, variant(h.ws, "prod-broken-selector", "base", { sourceRevision: h.head })));
    assert.equal((await h.req()).lifecycle.stale, true, "a baseline render does not make it fresh");

    const wt = ok(await workingTreeOf(h, variant(h.ws, "prod", "wt")));
    const life = (await h.req()).lifecycle;
    assert.equal(life.stale, false);
    assert.equal(life.slots.workingTree.renderId, wt.renderId);
});

test("an ask request has no stale marker and no lifecycle; a refresh request is stale until its working tree arrives", async () => {
    const ask = await withChange({ intent: "ask" });
    assert.equal((await ask.req()).lifecycle, null);
    const refresh = await withChange({ intent: "refresh" });
    assert.equal((await refresh.req()).lifecycle.stale, true);
    ok(await workingTreeOf(refresh, variant(refresh.ws, "prod", "wt")));
    assert.equal((await refresh.req()).lifecycle.stale, false);
});

test("an unrelated render (same release and profile, no requestId) keeps the marker, fills no slot, starts no comparison", async () => {
    const h = await withChange();
    ok(await h.submit(variant(h.ws, "prod", "unrelated")));
    const life = (await h.req()).lifecycle;
    assert.equal(life.stale, true);
    assert.equal(life.slots.baseline, null);
    assert.equal(life.slots.workingTree, null);
    assert.equal(life.comparison, null);
});

test("a render naming a dismissed, unknown or question request is ASSOCIATION_REJECTED; nothing changes", async () => {
    const h = await withChange();
    const refresh = ok(await h.panel("create_request", { intent: "refresh", text: "", renderId: h.renderId, elementId: ID.deploy }));
    ok(await h.panel("dismiss_request", { requestId: refresh.requestId }));
    const before = await h.state();
    const path = variant(h.ws, "prod", "wt");
    for (const requestId of [refresh.requestId, "q-0000000000000000"]) {
        const res = await h.submit(path, { requestId, role: "working_tree" });
        assert.equal(res.code, "ASSOCIATION_REJECTED", JSON.stringify(res));
    }
    ok(await h.panel("dismiss_request", { requestId: h.requestId }));
    const ask = ok(await h.panel("create_request", { intent: "ask", text: "Why?", renderId: h.renderId, elementId: ID.svc }));
    const res = await h.submit(path, { requestId: ask.requestId, role: "working_tree" });
    assert.equal(res.code, "ASSOCIATION_REJECTED", "a question has no before and after");
    const now = await h.state();
    assert.equal(now.renderId, before.renderId);
    assert.equal(now.revision, before.revision);
    assert.equal(now.status, "ready");
    assert.equal(now.retainedSnapshots, before.retainedSnapshots);
});

test("wrong role data is rejected before ingestion: baseline commit, working-tree revision, other profile", async () => {
    const h = await withChange();
    const before = await h.state();
    const cases = [
        [variant(h.ws, "prod", "b-other", { sourceRevision: "0".repeat(40) }), "baseline"],
        [variant(h.ws, "prod", "b-null", { sourceRevision: null }), "baseline"],
        [variant(h.ws, "prod", "w-rev", { sourceRevision: h.head }), "working_tree"],
        [variant(h.ws, "staging", "w-staging"), "working_tree"],
        [variant(h.ws, "prod", "w-release", { release: "payments" }), "working_tree"],
    ];
    for (const [path, role] of cases) {
        const res = await h.submit(path, { requestId: h.requestId, role });
        assert.equal(res.code, "ASSOCIATION_REJECTED", `${path} as ${role}: ${JSON.stringify(res)}`);
    }
    const now = await h.state();
    assert.equal(now.revision, before.revision);
    assert.equal(now.retainedSnapshots, before.retainedSnapshots);
    assert.equal(now.status, "ready");
    assert.equal(now.events, before.events, "not even the state counter moved");
    assert.equal((await h.req()).lifecycle.stale, true);
});

test("Dismiss clears the stale marker and keeps the retained renders", async () => {
    const h = await withChange();
    ok(await baselineOf(h, variant(h.ws, "prod", "base", { sourceRevision: h.head })));
    const before = await h.state();
    ok(await h.panel("dismiss_request", { requestId: h.requestId }));
    const now = await h.state();
    assert.equal(now.requests.length, 0);
    assert.equal(now.retainedSnapshots, before.retainedSnapshots);
    assert.equal(now.renderId, before.renderId);
});

// --- Baseline commit --------------------------------------------------------

test("the captured commit is git rev-parse HEAD, shown short; get_change_request names it", async () => {
    const h = await withChange();
    const life = (await h.req()).lifecycle;
    assert.deepEqual(life.baseline, { status: "captured", commit: h.head, shortCommit: h.head.slice(0, 7), reason: null });
    const got = ok(await h.agent("get_change_request", { requestId: h.requestId }));
    assert.equal(got.request.lifecycle.baseline.commit, h.head);
    assert.equal(got.request.lifecycle.stale, true);
    assert.deepEqual(got.request.lifecycle.slots, { baseline: null, workingTree: null });
});

test("no repository, or a repository without commits, gives 'unavailable' and no guess", async () => {
    const plain = await withChange({ git: false });
    const life = (await plain.req()).lifecycle;
    assert.equal(life.baseline.status, "unavailable");
    assert.equal(life.baseline.commit, null);
    assert.ok(life.baseline.reason);

    const { ws } = gitWorkspace({ commit: false });
    const h = await open(ws);
    const { renderId } = ok(await h.submit("r/prod/contract.json"));
    const created = ok(await h.panel("create_request", { intent: "change", text: "x", renderId, elementId: ID.svc }));
    const req = (await h.state()).requests.find((r) => r.requestId === created.requestId);
    assert.equal(req.lifecycle.baseline.status, "unavailable");
    assert.equal(req.lifecycle.baseline.reason, "no_commit");

    // A repository with commits that Git refuses to read is a Git failure, not "no commit yet".
    const broken = gitWorkspace();
    git(broken.ws, "config", "core.repositoryformatversion", "99");
    const b = await open(broken.ws);
    const sub = ok(await b.submit("r/prod/contract.json"));
    const made = ok(await b.panel("create_request", { intent: "change", text: "x", renderId: sub.renderId, elementId: ID.svc }));
    const failed = (await b.state()).requests.find((r) => r.requestId === made.requestId);
    assert.equal(failed.lifecycle.baseline.reason, "git_failed");
});

test("a git.exe in the workspace is never run instead of Git", { skip: process.platform !== "win32" && "only Windows looks for programs in the working folder" }, async (t) => {
    const ws = mkdtempSync(join(tmpdir(), "cad-git-exe-"));
    // A stand-in that is not Git: Windows' hostname.exe, which fails on any argument.
    cpSync(join(process.env.SystemRoot, "System32", "HOSTNAME.EXE"), join(ws, "git.exe"));
    // This setting stops Windows from looking in the working folder; computers usually do not have it.
    const setting = process.env.NoDefaultCurrentDirectoryInExePath;
    delete process.env.NoDefaultCurrentDirectoryInExePath;
    t.after(() => {
        if (setting !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = setting;
        rmSync(ws, { recursive: true, force: true });
    });
    assert.deepEqual(await readHead(ws), { status: "unavailable", reason: "not_a_repository" });
    assert.equal(await cacheIgnoredByGit(ws), true, "no repository: nothing to commit by accident");
});

test("without a captured commit, any baseline is accepted and labeled a chosen baseline, never the last commit", async () => {
    const h = await withChange({ git: false });
    ok(await baselineOf(h, variant(h.ws, "prod-broken-selector", "base", { sourceRevision: "v1.2.0" })));
    ok(await workingTreeOf(h, variant(h.ws, "prod", "wt")));
    const life = (await h.req()).lifecycle;
    assert.equal(life.slots.baseline.chosen, true);
    assert.equal(life.comparison.label, "chosen_baseline");
});

test("a new commit after capture shows HEAD changed and keeps the captured commit", async () => {
    const h = await withChange();
    const next = commitMore(h.ws);
    ok(await h.submit(variant(h.ws, "prod", "any")));
    const life = (await h.req()).lifecycle;
    assert.equal(life.baseline.commit, h.head);
    assert.deepEqual(life.headChanged, { commit: next, shortCommit: next.slice(0, 7) });
});

test("Use the new commit as baseline records it, empties the baseline slot, drops the comparison and offers a refresh", async () => {
    const h = await withChange();
    ok(await baselineOf(h, variant(h.ws, "prod-broken-selector", "base", { sourceRevision: h.head })));
    ok(await workingTreeOf(h, variant(h.ws, "prod", "wt")));
    assert.ok((await h.req()).lifecycle.comparison);
    const next = commitMore(h.ws);
    const res = ok(await h.panel("use_new_baseline", { requestId: h.requestId }));
    assert.equal(res.baseline.commit, next);
    const life = (await h.req()).lifecycle;
    assert.equal(life.baseline.commit, next);
    assert.equal(life.headChanged, null);
    assert.equal(life.slots.baseline, null);
    assert.equal(life.comparison, null, "nothing labeled 'last commit' remains from the old baseline");
    assert.equal(life.baselineNeeded, "new_commit");
    assert.match(life.followUpText, new RegExp(h.requestId));
    assert.match(life.followUpText, /role baseline/);
    assert.doesNotMatch(life.followUpText, new RegExp(next), "the commit reaches Copilot through get_change_request, not the chat text");
    // The old baseline's commit no longer passes the association check.
    const old = await baselineOf(h, "r/base/contract.json");
    assert.equal(old.code, "ASSOCIATION_REJECTED");
    ok(await baselineOf(h, variant(h.ws, "prod-broken-selector", "base2", { sourceRevision: next })));
    assert.equal((await h.req()).lifecycle.comparison.label, "last_commit");
});

test("a baseline parsed for the old commit does not fill the slot after Use the new commit as baseline", async () => {
    const h = await withChange();
    // Hold the parse: it finishes only when the test says so. No production hook is needed.
    const jobs = h.instance.parseJobs;
    const realParse = jobs.parse.bind(jobs);
    let entered;
    const parseEntered = new Promise((r) => { entered = r; });
    let release;
    const gate = new Promise((r) => { release = r; });
    jobs.parse = async (...args) => {
        entered();
        const result = await realParse(...args);
        await gate;
        return result;
    };
    const retainedBefore = h.instance.snapshots.size;

    // A baseline for commit A passes the first check, then waits in the parser.
    const pending = baselineOf(h, variant(h.ws, "prod-broken-selector", "base", { sourceRevision: h.head }));
    await parseEntered;
    // Meanwhile the user moves the request to commit B.
    const next = commitMore(h.ws);
    ok(await h.panel("use_new_baseline", { requestId: h.requestId }));
    release();

    const res = await pending;
    assert.equal(res.code, "ASSOCIATION_REJECTED", JSON.stringify(res));
    const life = (await h.req()).lifecycle;
    assert.equal(life.baseline.commit, next);
    assert.equal(life.slots.baseline, null, "the commit A render must not fill the commit B slot");
    assert.equal(life.baselineNeeded, "new_commit");
    assert.equal(h.instance.snapshots.size, retainedBefore, "the rejected render is not retained");
});

// --- Comparison -------------------------------------------------

test("an associated baseline and working tree start a last-commit comparison with the added relationship", async () => {
    const h = await withChange();
    const base = ok(await baselineOf(h, variant(h.ws, "prod-broken-selector", "base", { sourceRevision: h.head })));
    assert.equal((await h.req()).lifecycle.comparison, null, "one render alone is not compared");
    const wt = ok(await workingTreeOf(h, variant(h.ws, "prod", "wt")));
    const cmp = (await h.req()).lifecycle.comparison;
    assert.equal(cmp.label, "last_commit");
    assert.equal(cmp.baseRenderId, base.renderId);
    assert.equal(cmp.targetRenderId, wt.renderId);
    assert.deepEqual(cmp.inconclusive, []);
    assert.equal(cmp.coverage, COVERAGE_TEXT);
    assert.ok(cmp.changes.some((c) => c.entry === "relationship" && c.change === "added" && c.id === SELECTS), JSON.stringify(cmp.changes));
    assert.ok(wt.association && wt.association.comparison.changeCount >= 1, JSON.stringify(wt.association));
});

test("a second working-tree render replaces the first, and the comparison is run again against it", async () => {
    const h = await withChange();
    ok(await baselineOf(h, variant(h.ws, "prod-broken-selector", "base", { sourceRevision: h.head })));
    ok(await workingTreeOf(h, variant(h.ws, "prod-broken-selector", "wt1")));
    assert.equal((await h.req()).lifecycle.comparison.changes.length, 0);
    const wt2 = ok(await workingTreeOf(h, variant(h.ws, "prod", "wt2")));
    const life = (await h.req()).lifecycle;
    assert.equal(life.slots.workingTree.renderId, wt2.renderId);
    assert.equal(life.comparison.targetRenderId, wt2.renderId);
    assert.ok(life.comparison.changes.length > 0);
});

test("an empty comparison states its coverage and never says identical", async () => {
    const h = await withChange();
    ok(await baselineOf(h, variant(h.ws, "prod", "base", { sourceRevision: h.head })));
    ok(await workingTreeOf(h, variant(h.ws, "prod", "wt")));
    const cmp = (await h.req()).lifecycle.comparison;
    assert.deepEqual(cmp.changes, []);
    assert.equal(cmp.coverage, COVERAGE_TEXT);
    assert.ok(!("identical" in cmp));
    assert.doesNotMatch(JSON.stringify(cmp), /identical/i);
});

test("renders made with a different values order are inconclusive, with the reason", async () => {
    const h = await withChange();
    ok(await baselineOf(h, variant(h.ws, "prod", "base", { sourceRevision: h.head })));
    ok(await workingTreeOf(h, variant(h.ws, "prod", "wt", { values: [...PROD_VALUES].reverse(), producerVersion: "v4.4.0" })));
    const cmp = (await h.req()).lifecycle.comparison;
    const fields = cmp.inconclusive.map((d) => d.field).sort();
    assert.deepEqual(fields, ["producerVersion", "values"]);
    assert.ok(cmp.inconclusive.every((d) => typeof d.message === "string" && d.message.length > 0));
});

test("renders that both leave out the Helm version and render mode are inconclusive", async () => {
    const h = await withChange();
    const unknown = { producerVersion: undefined, mode: "unknown" }; // undefined: left out of contract.json
    ok(await baselineOf(h, variant(h.ws, "prod", "base", { sourceRevision: h.head, ...unknown })));
    ok(await workingTreeOf(h, variant(h.ws, "prod", "wt", unknown)));
    const fields = (await h.req()).lifecycle.comparison.inconclusive.map((d) => d.field).sort();
    assert.deepEqual(fields, ["mode", "producerVersion"]);
});

// --- Which diagram is shown ----------------------------------------------

test("an associated baseline is kept but not shown; diagram, revision, selection and the request stay", async () => {
    const h = await withChange({ elementId: ID.secret });
    ok(await h.panel("inspect_graph", { renderId: h.renderId, id: ID.secret }));
    const before = await h.state();
    const base = ok(await baselineOf(h, variant(h.ws, "prod-missing-secret", "base", { sourceRevision: h.head })));
    assert.equal(base.association.role, "baseline");
    assert.equal(base.association.shown, false);
    const now = await h.state();
    assert.equal(now.renderId, before.renderId);
    assert.equal(now.revision, before.revision);
    assert.equal(now.diagram.svgSha256, before.diagram.svgSha256);
    assert.equal(now.selection.detail.id, ID.secret);
    assert.ok(now.retained.some((r) => r.renderId === base.renderId && !r.active));
    const life = (await h.req()).lifecycle;
    assert.equal(life.slots.baseline.renderId, base.renderId);
    const got = ok(await h.agent("get_change_request", { requestId: h.requestId }));
    assert.equal(got.request.target.detail.id, ID.secret);
    assert.equal(got.request.target.active, true);
});

test("an unassociated render that drops the target is shown; show_render brings the request's render back and selects it", async () => {
    const h = await withChange({ elementId: ID.secret });
    ok(await h.panel("inspect_graph", { renderId: h.renderId, id: ID.secret }));
    const other = ok(await h.submit("r/prod-missing-secret/contract.json"));
    let s = await h.state();
    assert.equal(s.renderId, other.renderId);
    assert.equal(s.selection, null, "nothing selects the request's element in a render that may not contain it");
    assert.equal((await h.req()).target.renderId, h.renderId, "the request stays frozen to its own render");

    const shown = ok(await h.panel("show_render", { renderId: h.renderId, elementId: ID.secret }));
    s = await h.state();
    assert.equal(s.renderId, h.renderId);
    assert.equal(s.revision, other.revision + 1);
    assert.equal(shown.revision, s.revision);
    assert.equal(s.selection.detail.id, ID.secret);
    assert.ok(s.diagram.outline.groups.some((g) => g.resources.some((r) => r.id === ID.secret)));

    const unknown = await h.panel("show_render", { renderId: h.renderId, elementId: "k8s/core/Secret/namespaced/shop/nope" });
    assert.equal(unknown.code, "TARGET_STALE");
});

test("once the request's render is evicted, it cannot be shown, copied or sent, and the baseline is reported missing", async () => {
    const h = await withChange({ elementId: ID.secret });
    ok(await baselineOf(h, variant(h.ws, "prod", "base", { sourceRevision: h.head })));
    const path = variant(h.ws, "prod", "filler");
    for (let i = 0; i < MAX_SNAPSHOTS; i++) ok(await h.submit(path));
    const s = await h.state();
    assert.ok(!s.retained.some((r) => r.renderId === h.renderId));
    assert.equal((await h.panel("show_render", { renderId: h.renderId, elementId: ID.secret })).code, "TARGET_UNAVAILABLE");
    assert.equal((await h.panel("request_agent", { requestId: h.requestId })).code, "TARGET_UNAVAILABLE");
    assert.equal((await h.panel("create_request", { intent: "ask", text: "x", renderId: h.renderId, elementId: ID.secret })).code, "TARGET_UNAVAILABLE");
    const life = (await h.req()).lifecycle;
    assert.equal(life.slots.baseline.retained, false);
    assert.equal(life.baselineNeeded, "evicted");
    assert.match(life.followUpText, new RegExp(h.requestId));
});

test("show_render keeps the current view, even when the saved view file says otherwise", async () => {
    const { ws } = gitWorkspace();
    const h = await open(ws);
    const prod = ok(await h.submit("r/prod/contract.json"));
    let r = ok(await h.agent("set_view", { expectedRevision: prod.revision, changes: { groupBy: "none" } }));
    ok(await h.agent("save_view", { expectedRevision: r.revision }));
    r = ok(await h.agent("set_view", { expectedRevision: r.revision, changes: { groupBy: "namespace", direction: "LR", hiddenKinds: ["Secret"] } }));
    const wanted = (await h.state()).view;
    ok(await h.submit("r/staging/contract.json"));
    ok(await h.panel("show_render", { renderId: prod.renderId }));
    const s = await h.state();
    assert.equal(s.renderId, prod.renderId);
    assert.deepEqual(s.view, wanted);
    assert.deepEqual(s.view.hiddenKinds, ["Secret"]);
    assert.equal(s.view.direction, "LR");
});

test("show_render of the render already shown changes nothing but the selection", async () => {
    const h = await withChange();
    const before = await h.state();
    const res = ok(await h.panel("show_render", { renderId: h.renderId, elementId: ID.deploy }));
    assert.equal(res.changed, false);
    const s = await h.state();
    assert.equal(s.revision, before.revision);
    assert.equal(s.selection.detail.id, ID.deploy);
});

// --- Data hygiene ----------------------------------------------------------------------------

test("sentinels stay out of the association responses, the comparison and state.json", async () => {
    const h = await withChange({ elementId: ID.secret });
    const responses = [
        ok(await baselineOf(h, variant(h.ws, "prod-broken-selector", "base", { sourceRevision: h.head }))),
        ok(await workingTreeOf(h, variant(h.ws, "prod", "wt"))),
        ok(await h.agent("get_change_request", { requestId: h.requestId })),
        await h.state(),
    ];
    for (const r of responses) for (const s of SENTINELS) assert.doesNotMatch(JSON.stringify(r), s);
});
