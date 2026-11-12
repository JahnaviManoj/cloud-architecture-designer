// Development command: submit contracts to a real canvas instance through the
// registered actions (the same handlers Copilot calls) and print each response.
//
//   npm run ingest -- <contractPath> [<contractPath> ...] [options]
//
//   contractPath          relative to the workspace (default: the current directory)
//   --resources           after each success, list the retained resource IDs
//   --graph               after each success, list the relationships and diagnostics
//   --hide <Kind,...>     after the submissions, hide these kinds with set_view (for example --hide Secret,ConfigMap)
//   --inspect <id>        then call inspect_graph with this resource or relationship ID;
//                         "outline" reads every outline page instead
//   --compare             compare_snapshots: the first successful submission against the last
//   --publish             publish_diagram for the current revision (default docs/diagrams/<release>-<profile>.svg)
//   --target <path>       with --publish: a different .svg path below docs/diagrams/
//   --update-docs         with --publish: also replace the marked section of docs/architecture.md
//   --save-view           save_view: write the current view to docs/diagrams/<release>-<profile>.view.yaml without publishing
//   --svg <file>          finally, write the current diagram to <file>
//   --panel               keep the instance running and print its panel URL (Ctrl+C to stop)
//   --workspace <dir>     workspace root (default: the current directory)
//
// Responses go to stdout as JSON. Exit code is 0 when every action succeeded.

import { writeFileSync } from "node:fs";
import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";

const args = process.argv.slice(2);
const VALUE_FLAGS = new Set(["--svg", "--workspace", "--hide", "--inspect", "--target"]);
const flags = new Map();
const contracts = [];
for (let i = 0; i < args.length; i++) {
    if (VALUE_FLAGS.has(args[i])) flags.set(args[i], args[++i]);
    else if (args[i].startsWith("--")) flags.set(args[i], true);
    else contracts.push(args[i]);
}

if (!contracts.length) {
    console.error("Usage: npm run ingest -- <contractPath> [<contractPath> ...] [--resources] [--graph] "
        + "[--hide <Kind,...>] [--inspect <id|outline>] [--compare] [--publish [--target <path>] [--update-docs]] [--save-view] [--svg <file>] [--panel] [--workspace <dir>]");
    process.exit(2);
}

const workspace = flags.get("--workspace") ?? process.cwd();
const canvas = createCanvasOptions();
const ctx = { sessionId: "dev", extensionId: "dev", canvasId: "helm-architecture", instanceId: "dev-ingest", session: { workingDirectory: workspace } };
const { url } = await canvas.options.open(ctx);
const instance = await canvas.instances.get(ctx.instanceId);
const action = (name, input) => canvas.options.actions.find((a) => a.name === name).handler({ ...ctx, actionName: name, input });

let failed = 0;
const submitted = [];
function show(title, response) {
    if (!response.ok) failed++;
    console.log(`\n# ${title}  (${Buffer.byteLength(JSON.stringify(response))} bytes)`);
    console.log(JSON.stringify(response, null, 2));
}

for (const contractPath of contracts) {
    const response = await action("submit_manifests", { contractPath });
    show(`submit_manifests ${contractPath}`, response);
    if (!response.ok) continue;
    submitted.push(response.renderId);
    const snap = instance.activeSnapshot;
    if (flags.has("--resources")) {
        console.log("Resources:");
        for (const r of snap.resources) console.log(`  ${r.id}${r.hook ? "  (hook)" : ""}`);
    }
    if (flags.has("--graph")) {
        console.log(`Relationships (${snap.edges.length}):`);
        for (const e of snap.edges) {
            console.log(`  ${e.type.padEnd(14)} ${e.from}\n  ${"".padEnd(14)} → ${e.to}`);
            for (const ev of e.evidence) console.log(`  ${"".padEnd(16)}${ev.pointer}  (${ev.field}${ev.value !== undefined ? ` = ${ev.value}` : ""})`);
        }
        console.log(`Diagnostics (${snap.diagnostics.length}):`);
        for (const d of snap.diagnostics) console.log(`  ${d.severity.toUpperCase()} ${d.code}: ${d.message}${d.pointer ? `  [${d.pointer}]` : ""}`);
    }
}

if (flags.has("--hide")) {
    const changes = { hiddenKinds: String(flags.get("--hide")).split(",").filter(Boolean) };
    show(`set_view ${JSON.stringify(changes)}`, await action("set_view", { expectedRevision: instance.revision, changes }));
}

if (flags.has("--inspect")) {
    const target = String(flags.get("--inspect"));
    const renderId = instance.activeRenderId ?? "r-0000000000000000";
    if (target === "outline") {
        let cursor;
        do {
            const response = await action("inspect_graph", { renderId, ...(cursor ? { cursor } : {}) });
            show("inspect_graph (outline page)", response);
            cursor = response.nextCursor;
        } while (cursor);
    } else {
        show(`inspect_graph ${target}`, await action("inspect_graph", { renderId, id: target }));
    }
}

if (flags.has("--compare")) {
    if (submitted.length < 2) {
        console.error("--compare needs at least two successful submissions.");
        failed++;
    } else {
        const input = { baseRenderId: submitted[0], targetRenderId: submitted.at(-1) };
        show(`compare_snapshots ${input.baseRenderId} → ${input.targetRenderId}`, await action("compare_snapshots", input));
    }
}

if (flags.has("--publish")) {
    const input = {
        expectedRevision: instance.revision,
        ...(flags.has("--target") ? { target: String(flags.get("--target")) } : {}),
        ...(flags.has("--update-docs") ? { updateDocs: true } : {}),
    };
    show(`publish_diagram ${JSON.stringify(input)}`, await action("publish_diagram", input));
}

if (flags.has("--save-view")) {
    show("save_view", await action("save_view", { expectedRevision: instance.revision }));
}

if (flags.has("--svg") && instance.svg && instance.diagram) {
    writeFileSync(flags.get("--svg"), instance.svg);
    console.log(`\nWrote ${flags.get("--svg")} (revision ${instance.diagram.revision}, ${instance.diagram.svgBytes} bytes, sha256 ${instance.diagram.svgSha256})`);
}

if (flags.has("--panel")) {
    console.log(`\nPanel: ${url}\nOpen it in a browser. Press Ctrl+C to stop.`);
    process.on("SIGINT", () => canvas.closeAll().finally(() => process.exit(failed ? 1 : 0)));
} else {
    await canvas.closeAll();
    process.exit(failed ? 1 : 0);
}
