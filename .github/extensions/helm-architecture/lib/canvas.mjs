// Canvas definition, kept free of SDK imports so tests can drive it directly.
//
// Every action is bound to the instance named by the host context
// (ctx.instanceId); inputs never name an instance. Handlers call
// CanvasInstance.handleAction, the same entry point the panel uses.

import { CanvasInstance } from "./instance.mjs";
import { checkRendererAssets, DEFAULT_RENDER_TIMEOUT_MS } from "./renderer.mjs";
import { loadIconRegistry } from "./icons.mjs";
import { DEFAULT_LIMITS } from "./ingest.mjs";

export const CANVAS_ID = "helm-architecture";

const SUBMIT_DESCRIPTION = [
    "Draws Kubernetes manifests that you rendered with Helm in the open Helm Architecture canvas. Pass only contractPath.",
    "Before calling: (1) create a NEW directory .cache/helm-architecture/<release>-<profile>-<n>/ in the workspace;",
    "(2) run `helm template <release> <chart> --namespace <ns> --dry-run=client --include-crds -f <values> ...` with the values files in precedence order, writing stdout to manifests.yaml in that directory (on Windows redirect through cmd /c \"... > manifests.yaml\", because PowerShell's > re-encodes the output);",
    "(3) check that Helm exited with status 0. If it failed, explain the error and do not submit;",
    "(4) compute the SHA-256 (lowercase hex) of the exact manifests.yaml bytes;",
    "(5) write contract.json LAST: {\"schemaVersion\":1,\"manifestPath\":\"manifests.yaml\",\"manifestSha256\":\"<hex>\",\"provenance\":{\"producer\":\"helm\",\"producerVersion\":\"<helm version>\",\"chart\":\"<chart path>\",\"release\":\"<release>\",\"profile\":\"<profile>\",\"namespace\":\"<ns>\",\"values\":[\"<values files in order>\"],\"sourceRevision\":null,\"generatedAt\":\"<RFC 3339 time>\",\"mode\":\"client\"}}.",
    "release and profile must match ^[a-z][a-z0-9-]{0,39}$. No other fields are accepted.",
    "Returns renderId and revision (use them with inspect_graph and set_view), node and edge counts, and up to 10 diagnostics; when there are more, detailsPath names a workspace JSON file with all of them.",
    "The diagram shows declared, client-rendered configuration, not live cluster state.",
].join(" ");

const INSPECT_DESCRIPTION = [
    "Reads the diagram shown in the Helm Architecture canvas. renderId is required: the one from the latest submit_manifests response.",
    "Without id: one page (up to 25 entries) of the visible outline in display order, where each resource entry is followed by the relationships it starts, plus visible and hidden totals;",
    "pass nextCursor back as cursor for the next page (a cursor expires when the revision changes).",
    "With id (a resource ID such as k8s/core/Service/namespaced/shop/checkout, or a relationship id from the outline): that element's sanitized fields, relationships and evidence, even when the view hides it, and the panel selects it.",
    "Evidence names the rendered object and the RFC 6901 JSON Pointer of each field (for example /spec/selector/app and /spec/template/metadata/labels/app). Cite these pointers and values when explaining a relationship.",
    "Relationships are inferred from declared configuration, not observed traffic. Secret and ConfigMap contents are never available.",
    "Long lists are cut to 25 entries; detailsPath then names a workspace JSON file with the complete detail.",
].join(" ");

const SET_VIEW_DESCRIPTION = [
    "Changes how the Helm Architecture canvas draws the current diagram; the chart and its data do not change.",
    "expectedRevision is the latest revision returned by submit_manifests, set_view or inspect_graph.",
    "changes may contain any of: groupBy (\"namespace\" or \"none\"), direction (\"TB\" top to bottom or \"LR\" left to right),",
    "hiddenKinds (the complete list of case-sensitive Kubernetes kinds to hide, for example [\"Secret\",\"ConfigMap\"]; [] shows every kind). Omitted fields keep their current value.",
    "A change returns the next revision with the same renderId; an identical view returns changed:false.",
    "STALE_REVISION means the canvas moved on: read the revision with inspect_graph and retry. NOT_READY means no successful submission is current.",
    "Hidden resources are counted in the hidden totals and remain inspectable by id.",
].join(" ");

export function createCanvasOptions({
    rendererCheck = checkRendererAssets(),
    timeoutMs = DEFAULT_RENDER_TIMEOUT_MS,
    limits = DEFAULT_LIMITS,
    now,
} = {}) {
    const registry = loadIconRegistry();
    const instances = new Map(); // instanceId -> Promise<CanvasInstance>

    const getInstance = (ctx) => instances.get(ctx.instanceId) ?? null;

    const handler = (name) => async (ctx) => {
        const pending = getInstance(ctx);
        if (!pending) {
            return {
                ok: false, state: "idle", renderId: null, revision: 0, code: "NO_INSTANCE",
                message: "The Helm Architecture canvas is not open.", hint: "Open the Helm Architecture canvas, then retry.",
                diagnostics: [], diagnosticCount: 0, diagnosticsTruncated: false,
            };
        }
        const instance = await pending;
        return instance.handleAction(name, ctx.input);
    };

    const options = {
        id: CANVAS_ID,
        displayName: "Helm Architecture",
        description:
            "Draws an inspectable architecture diagram from Kubernetes manifests that the agent renders with Helm; "
            + "the agent submits them (submit_manifests), explains relationships with their manifest evidence (inspect_graph) and changes the view (set_view).",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        actions: [
            {
                name: "submit_manifests",
                description: SUBMIT_DESCRIPTION,
                inputSchema: {
                    type: "object",
                    properties: {
                        contractPath: {
                            type: "string",
                            minLength: 1,
                            maxLength: 1024,
                            description: "Workspace-relative path of contract.json, e.g. .cache/helm-architecture/checkout-prod-001/contract.json.",
                        },
                    },
                    required: ["contractPath"],
                    additionalProperties: false,
                },
                handler: handler("submit_manifests"),
            },
            {
                name: "inspect_graph",
                description: INSPECT_DESCRIPTION,
                inputSchema: {
                    type: "object",
                    properties: {
                        renderId: { type: "string", pattern: "^r-[0-9a-f]{16}$", description: "renderId from the latest submit_manifests response." },
                        id: { type: "string", minLength: 1, maxLength: 2048, description: "Resource ID or relationship ID to inspect. Omit to list the outline." },
                        cursor: { type: "string", maxLength: 512, description: "nextCursor from the previous outline page. Not combined with id." },
                    },
                    required: ["renderId"],
                    additionalProperties: false,
                },
                handler: handler("inspect_graph"),
            },
            {
                name: "set_view",
                description: SET_VIEW_DESCRIPTION,
                inputSchema: {
                    type: "object",
                    properties: {
                        expectedRevision: { type: "integer", minimum: 0, description: "The current revision." },
                        changes: {
                            type: "object",
                            properties: {
                                groupBy: { type: "string", enum: ["namespace", "none"] },
                                direction: { type: "string", enum: ["TB", "LR"] },
                                hiddenKinds: {
                                    type: "array",
                                    maxItems: 50,
                                    items: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9]{0,62}$" },
                                    description: "Complete list of kinds to hide; [] shows all.",
                                },
                            },
                            additionalProperties: false,
                        },
                    },
                    required: ["expectedRevision", "changes"],
                    additionalProperties: false,
                },
                handler: handler("set_view"),
            },
            {
                name: "proof_render",
                description:
                    "TEMPORARY stage 0 host check, removed in stage 4. Do not use it for charts: it replaces the diagram with one test icon. "
                    + "Only call it when the user explicitly asks for the proof render.",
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
                handler: handler("proof_render"),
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
                    // One workspace root per instance: the session's working directory. The host does not
                    // list workspace folders, so a multi-root workspace uses the folder the session started in.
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
                status: !rendererCheck.ok ? "Renderer assets missing"
                    : instance.status === "ready" ? `Revision ${instance.revision}` : "Waiting for a render",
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
