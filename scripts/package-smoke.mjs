// Child process of verify-package.mjs. Do not run it directly.
//
//   node --import ./network-guard.mjs package-smoke.mjs <clean workspace>
//
// Loads the extension from the unpacked archive in <clean workspace> (never
// from this repository) and drives it through the registered action handlers,
// as Copilot does. PATH is empty and network calls throw. Prints one JSON
// report on stdout.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ws = resolve(process.argv[2]);
const ext = join(ws, ".github", "extensions", "helm-architecture");
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const SENTINELS = [/HELM_ARCH_SENTINEL_9f2c41/, /SEVMTV9BUkNIX1NFTlRJTkVMXzlmMmM0MQ/];
const outputs = [];

// Tools and modules come from nowhere but the archive.
for (const tool of ["helm", "python", "python3", "dot"]) {
    check(`${tool} is not reachable`, spawnSync(tool, ["--version"]).error?.code === "ENOENT");
}
const req = createRequire(pathToFileURL(join(ext, "lib", "renderer.mjs")));
for (const dep of ["@viz-js/viz", "yaml"]) {
    const where = req.resolve(dep);
    check(`${dep} resolves inside the unpacked extension`, !relative(ext, where).startsWith(".."), relative(ws, where));
}
const entry = readFileSync(join(ext, "extension.mjs"), "utf8");
const imports = [...entry.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]).sort();
check("extension.mjs imports only the host SDK and the canvas module",
    JSON.stringify(imports) === JSON.stringify(["./lib/canvas.mjs", "@github/copilot-sdk/extension"]), imports);

const { createCanvasOptions } = await import(pathToFileURL(join(ext, "lib", "canvas.mjs")).href);
const canvas = createCanvasOptions();
const names = canvas.options.actions.map((a) => a.name);
check("six actions are registered", JSON.stringify(names) === JSON.stringify(
    ["submit_manifests", "inspect_graph", "set_view", "compare_snapshots", "publish_diagram", "save_view"]), names);

const ctx = { sessionId: "verify", extensionId: "helm-architecture", canvasId: "helm-architecture", instanceId: "verify-1", session: { workingDirectory: ws } };
const call = async (name, input) => {
    const res = await canvas.options.actions.find((a) => a.name === name).handler({ ...ctx, actionName: name, input });
    outputs.push(JSON.stringify(res));
    return res;
};

const opened = await canvas.options.open(ctx);
check("open returns a loopback panel URL", /^http:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{32}\/$/.test(opened.url), opened.url);
const instance = await canvas.instances.get(ctx.instanceId);
check("renderer assets are present", instance.rendererCheck.ok, instance.rendererCheck);

const staging = await call("submit_manifests", { contractPath: ".cache/helm-architecture/checkout-staging-001/contract.json" });
const prod = await call("submit_manifests", { contractPath: ".cache/helm-architecture/checkout-prod-001/contract.json" });
check("staging submits: 4 nodes, 2 edges", staging.ok && staging.counts.nodes === 4 && staging.counts.edges === 2, staging.code);
check("prod submits: 5 nodes, 3 edges, revision 2", prod.ok && prod.counts.nodes === 5 && prod.counts.edges === 3 && prod.revision === 2, prod.code);
check("submit response is under 4 KiB", Buffer.byteLength(outputs[1]) < 4096, Buffer.byteLength(outputs[1]));

const svc = "k8s/core/Service/namespaced/shop/checkout";
const edge = JSON.stringify([svc, "selects_pods", "k8s/apps/Deployment/namespaced/shop/checkout"]);
const page = await call("inspect_graph", { renderId: prod.renderId });
check("outline lists 8 entries", page.ok && page.page.total === 8, page.page);
const inspected = await call("inspect_graph", { renderId: prod.renderId, id: edge });
check("Service → Deployment evidence cites both pointers", inspected.ok
    && inspected.detail.evidence.map((e) => e.pointer).join(",") === "/spec/template/metadata/labels/app,/spec/selector/app");

const view = await call("set_view", { expectedRevision: 2, changes: { hiddenKinds: ["Secret"], direction: "LR" } });
check("set_view: revision 3, 1 node and 1 edge hidden", view.ok && view.revision === 3 && view.hidden.nodes === 1 && view.hidden.edges === 1, view.code);
const stale = await call("set_view", { expectedRevision: 2, changes: { groupBy: "none" } });
check("a stale revision is rejected", stale.code === "STALE_REVISION");

const cmp = await call("compare_snapshots", { baseRenderId: staging.renderId, targetRenderId: prod.renderId });
check("staging → prod: 3 changes (replicas 1 → 3, Ingress, routes_to)", cmp.ok && cmp.changeCount === 3
    && cmp.changes.some((c) => c.field === "replicas" && c.before === 1 && c.after === 3), cmp.totals);

const pub = await call("publish_diagram", { expectedRevision: 3, updateDocs: true });
const file = existsSync(join(ws, "docs", "diagrams", "checkout-prod.svg")) ? readFileSync(join(ws, "docs", "diagrams", "checkout-prod.svg")) : Buffer.alloc(0);
check("publish writes the revision's exact SVG", pub.ok && sha256(file) === pub.svgSha256 && pub.svgSha256 === view.svgSha256, pub.code);
check("docs section updated", pub.docsStatus === "updated", pub.docsStatus);
check("publish also writes the view file", pub.viewFileStatus === "written" && pub.viewPath === "docs/diagrams/checkout-prod.view.yaml"
    && existsSync(join(ws, "docs", "diagrams", "checkout-prod.view.yaml")), pub.viewFileStatus);
const again = await call("publish_diagram", { expectedRevision: 3, updateDocs: true });
check("publishing again is unchanged and byte-identical", again.docsStatus === "unchanged" && again.svgSha256 === pub.svgSha256);
const docs = readFileSync(join(ws, "docs", "architecture.md"), "utf8");
check("exactly one embed in the docs", docs.split("![Checkout prod architecture](./diagrams/checkout-prod.svg)").length === 2);

const escape = await call("submit_manifests", { contractPath: "../outside/contract.json" });
check("a path escape is refused", escape.code === "PATH_OUTSIDE_WORKSPACE", escape.code);
const fixtureState = JSON.stringify(instance.snapshot());
for (const text of [...outputs, fixtureState, file.toString("utf8"), docs]) {
    for (const s of SENTINELS) if (s.test(text)) check("sentinel absent", false, String(s));
}
check("the secret sentinel appears in no response, state, image or document", !checks.some((c) => c.name === "sentinel absent"));

// Close and reopen.
await canvas.options.onClose(ctx);
check("closing stops the server and workers", !instance.server.listening && !instance.jobs.workerRunning && !instance.parseJobs.workerRunning);
const reopened = await canvas.options.open(ctx);
const fresh = await canvas.instances.get(ctx.instanceId);
check("reopening gives a new, empty instance", reopened.url !== opened.url && fresh.revision === 0 && fresh.activeRenderId === null);
const back = await call("submit_manifests", { contractPath: ".cache/helm-architecture/checkout-prod-001/contract.json" });
check("the published view comes back in the new instance", back.ok && back.viewSource === "file" && back.revision === 1
    && back.view.direction === "LR" && back.view.hiddenKinds.join() === "Secret" && back.svgSha256 === pub.svgSha256, back.code ?? back.viewSource);
await canvas.closeAll();

check("no network access was attempted", (globalThis.__networkAttempts ?? []).length === 0, globalThis.__networkAttempts);
process.stdout.write(JSON.stringify({ node: process.version, platform: `${process.platform}-${process.arch}`, checks }));
