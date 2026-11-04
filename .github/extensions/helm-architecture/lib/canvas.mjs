// Canvas definition, kept free of SDK imports so tests can drive it directly.

import { CanvasInstance } from "./instance.mjs";
import { checkRendererAssets, DEFAULT_RENDER_TIMEOUT_MS } from "./renderer.mjs";
import { loadIconRegistry } from "./icons.mjs";
import { DEFAULT_LIMITS } from "./ingest.mjs";

export const CANVAS_ID = "helm-architecture";

export function createCanvasOptions({
    rendererCheck = checkRendererAssets(),
    timeoutMs = DEFAULT_RENDER_TIMEOUT_MS,
    limits = DEFAULT_LIMITS,
    now,
} = {}) {
    const registry = loadIconRegistry();
    const instances = new Map(); // instanceId -> Promise<CanvasInstance>

    const getInstance = (ctx) => instances.get(ctx.instanceId) ?? null;

    const options = {
        id: CANVAS_ID,
        displayName: "Helm Architecture",
        description:
            "Shows Kubernetes architecture diagrams built from Helm-rendered manifests. " +
            "Stage 2 build: manifests are ingested and drawn by development tools; only the temporary proof_render action is available to Copilot.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        actions: [
            {
                name: "proof_render",
                description:
                    "TEMPORARY stage 0 check. Draws one Deployment icon with the given label in the open " +
                    "Helm Architecture panel and increases its revision. Returns the new revision.",
                inputSchema: {
                    type: "object",
                    properties: {
                        label: {
                            type: "string",
                            description: "Text under the icon. 1-40 letters, digits, spaces, dots, underscores or hyphens.",
                            pattern: "^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$",
                        },
                    },
                    additionalProperties: false,
                },
                handler: async (ctx) => {
                    const pending = getInstance(ctx);
                    if (!pending) {
                        return { ok: false, state: "idle", renderId: null, revision: 0, code: "NO_INSTANCE",
                            message: "Open the Helm Architecture canvas first.", diagnostics: [] };
                    }
                    return (await pending).proofRender(ctx.input);
                },
            },
        ],
        open: async (ctx) => {
            let pending = getInstance(ctx);
            if (!pending) {
                // Store the promise first so a second open of the same instance reuses it.
                pending = new CanvasInstance({
                    instanceId: ctx.instanceId,
                    registry,
                    rendererCheck,
                    timeoutMs,
                    limits,
                    now,
                    // One workspace root per instance. Multi-root selection arrives with the submit action (stage 3).
                    workspaceRoot: ctx.session?.workingDirectory ?? null,
                    environment: {
                        node: process.version,
                        platform: `${process.platform}-${process.arch}`,
                        sdkPath: process.env.COPILOT_SDK_PATH ?? null,
                        workingDirectory: ctx.session?.workingDirectory ?? null,
                    },
                }).start();
                instances.set(ctx.instanceId, pending);
                pending.catch(() => instances.delete(ctx.instanceId));
            }
            const instance = await pending;
            return {
                title: "Helm Architecture",
                url: instance.url,
                status: rendererCheck.ok ? "Waiting for a render" : "Renderer assets missing",
            };
        },
        onClose: async (ctx) => {
            const pending = getInstance(ctx);
            if (!pending) return;
            instances.delete(ctx.instanceId);
            const instance = await pending.catch(() => null);
            await instance?.dispose();
        },
    };

    async function closeAll() {
        const all = [...instances.values()];
        instances.clear();
        await Promise.all(all.map((p) => p.then((i) => i.dispose()).catch(() => {})));
    }

    return { options, closeAll, instances };
}
