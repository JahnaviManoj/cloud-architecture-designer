// Extension: helm-architecture
// Render-only Copilot canvas for agent-rendered Kubernetes manifests.
// See Helm-Canvas-Specification-v2.md. Current build: stage 3 (panel and agent actions).
//
// stdout carries the JSON-RPC connection to Copilot: never write to it.

import { joinSession, createCanvas } from "@github/copilot-sdk/extension";
import { createCanvasOptions } from "./lib/canvas.mjs";

const { options, closeAll } = createCanvasOptions();

await joinSession({ canvases: [createCanvas(options)] });

// Copilot sends SIGTERM and follows with SIGKILL after 5 s, so teardown must be quick.
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => {
        closeAll().finally(() => process.exit(0));
    });
}
