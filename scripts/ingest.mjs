// Development command: submit contracts to a real canvas instance, the same
// path the submit_manifests action will use in stage 3, and print each response.
//
//   npm run ingest -- <contractPath> [<contractPath> ...] [--resources] [--panel] [--workspace <dir>]
//
//   contractPath   relative to the workspace (default: the current directory)
//   --resources    after each success, also list the retained resource IDs
//   --panel        keep the instance running and print its panel URL (Ctrl+C to stop)
//
// Responses go to stdout as JSON. Exit code is 0 when every submission succeeded.

import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a === "--resources" || a === "--panel"));
const wsIndex = args.indexOf("--workspace");
const workspace = wsIndex >= 0 ? args[wsIndex + 1] : process.cwd();
const contracts = args.filter((a, i) => !a.startsWith("--") && !(wsIndex >= 0 && i === wsIndex + 1));

if (!contracts.length) {
    console.error("Usage: npm run ingest -- <contractPath> [<contractPath> ...] [--resources] [--panel] [--workspace <dir>]");
    process.exit(2);
}

const canvas = createCanvasOptions();
const ctx = { sessionId: "dev", extensionId: "dev", canvasId: "helm-architecture", instanceId: "dev-ingest", session: { workingDirectory: workspace } };
const { url } = await canvas.options.open(ctx);
const instance = await canvas.instances.get(ctx.instanceId);

let failed = 0;
for (const contractPath of contracts) {
    const response = await instance.ingest({ contractPath });
    if (!response.ok) failed++;
    console.log(`\n# ${contractPath}  (${Buffer.byteLength(JSON.stringify(response))} bytes)`);
    console.log(JSON.stringify(response, null, 2));
    if (response.ok && flags.has("--resources")) {
        console.log("Resources:");
        for (const r of instance.activeSnapshot.resources) console.log(`  ${r.id}${r.hook ? "  (hook)" : ""}`);
    }
}

if (flags.has("--panel")) {
    console.log(`\nPanel: ${url}\nOpen it in a browser. Press Ctrl+C to stop.`);
    process.on("SIGINT", () => canvas.closeAll().finally(() => process.exit(failed ? 1 : 0)));
} else {
    await canvas.closeAll();
    process.exit(failed ? 1 : 0);
}
