// Fixed render worker: runs Graphviz (Viz.js WASM) off the extension's main
// thread so a slow layout can be cancelled by terminating the worker.

import { parentPort } from "node:worker_threads";
import { instance } from "@viz-js/viz";

const vizReady = instance();

parentPort.on("message", async ({ id, dot, images }) => {
    try {
        const viz = await vizReady;
        const result = viz.render(dot, { format: "svg", images });
        if (result.status !== "success") {
            const errors = result.errors.filter((e) => e.level === "error").map((e) => e.message);
            parentPort.postMessage({ id, ok: false, errors: errors.length ? errors : ["Layout failed"] });
            return;
        }
        parentPort.postMessage({ id, ok: true, output: result.output, graphvizVersion: viz.graphvizVersion });
    } catch (err) {
        parentPort.postMessage({ id, ok: false, errors: [String(err?.message || err)] });
    }
});
