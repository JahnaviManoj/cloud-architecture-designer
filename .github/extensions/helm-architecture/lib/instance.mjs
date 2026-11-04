// One canvas instance: its state, render jobs and loopback server.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { startInstanceServer } from "./server.mjs";
import { RenderJobs, buildProofGraph, assembleSvg } from "./renderer.mjs";
import {
    DEFAULT_LIMITS, ParseJobs, fitResponse, ingestSubmission, snapshotSummary, submissionResponseFields,
} from "./ingest.mjs";
import { MAX_RETAINED_DIAGNOSTICS, boundDiagnostics, sortDiagnostics } from "./diagnostics.mjs";
import { DEFAULT_VIEW, projectView } from "./view.mjs";
import { buildDiagram } from "./diagram.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** Successful submissions kept per instance for inspection and comparison. */
export const MAX_SNAPSHOTS = 10;

const PANEL_DIR = new URL("../panel/", import.meta.url);
const PANEL_FILES = {
    "index.html": "text/html; charset=utf-8",
    "panel.css": "text/css; charset=utf-8",
    "panel.js": "text/javascript; charset=utf-8",
    "fixture.svg": "image/svg+xml",
};
const panelAssets = new Map(
    Object.entries(PANEL_FILES).map(([name, type]) => [name, { type, body: readFileSync(new URL(name, PANEL_DIR)) }]),
);

const PROOF_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

export function validateProofInput(input) {
    const value = input ?? {};
    if (typeof value !== "object" || Array.isArray(value)) return "Input must be an object.";
    const unexpected = Object.keys(value).filter((k) => k !== "label");
    if (unexpected.length) return `Unexpected properties: ${unexpected.join(", ")}.`;
    if (value.label !== undefined && (typeof value.label !== "string" || !PROOF_LABEL.test(value.label))) {
        return "label must be 1-40 characters: letters, digits, space, dot, underscore or hyphen, starting with a letter or digit.";
    }
    return null;
}

export class CanvasInstance {
    status = "idle"; // idle | rendering | ready | failed
    revision = 0;
    events = 0;
    error = null;
    svg = null;
    /** Legend, outline and metadata for the diagram in this.svg, or null for the stage 0 proof image. */
    diagram = null;
    lastGood = null;
    /** Presentation settings; kept across submissions. */
    view = DEFAULT_VIEW;
    errorDiagnostics = [];
    /** renderId -> snapshot, oldest first. */
    snapshots = new Map();
    activeRenderId = null;
    #activatedAt = new Map(); // renderId -> revision at which it became active
    #requestSeq = 0;
    #disposed = false;

    constructor({ instanceId, registry, rendererCheck, timeoutMs, environment, workspaceRoot, limits = DEFAULT_LIMITS, now }) {
        this.instanceId = instanceId;
        this.registry = registry;
        this.rendererCheck = rendererCheck;
        this.environment = environment;
        this.workspaceRoot = workspaceRoot ?? null;
        this.limits = limits;
        this.now = now;
        this.jobs = new RenderJobs({ timeoutMs });
        this.parseJobs = new ParseJobs({ timeoutMs: limits.parseTimeoutMs });
        if (!rendererCheck.ok) {
            this.error = { code: rendererCheck.code, message: rendererCheck.message, hint: rendererCheck.hint };
        }
    }

    async start() {
        this.server = await startInstanceServer((path) => this.#route(path));
        return this;
    }

    get url() {
        return this.server.url;
    }

    #route(path) {
        if (panelAssets.has(path)) return panelAssets.get(path);
        if (path === "state.json") return { type: "application/json", body: JSON.stringify(this.snapshot()) };
        if (path === "diagram.svg" && this.svg) return { type: "image/svg+xml", body: this.svg };
        return null;
    }

    #changed() {
        this.events++;
    }

    snapshot() {
        return {
            canvas: "helm-architecture",
            stage: 2,
            status: this.status,
            revision: this.revision,
            renderId: this.activeRenderId,
            events: this.events,
            lastGood: this.lastGood,
            error: this.error,
            errorDiagnostics: this.errorDiagnostics,
            snapshot: this.#panelSnapshot(),
            view: this.view,
            diagram: this.diagram,
            retainedSnapshots: this.snapshots.size,
            renderer: {
                ok: this.rendererCheck.ok,
                vizVersion: this.rendererCheck.vizVersion ?? null,
                graphvizVersion: this.jobs.graphvizVersion,
            },
            server: { port: this.server?.port ?? null },
            environment: this.environment,
        };
    }

    get activeSnapshot() {
        return this.activeRenderId ? this.snapshots.get(this.activeRenderId) ?? null : null;
    }

    /** Everything the panel shows about the active snapshot. Sanitized data only. */
    #panelSnapshot() {
        const snap = this.activeSnapshot;
        if (!snap) return null;
        return {
            ...snapshotSummary(snap),
            contractPath: snap.contractPath,
            activatedAtRevision: this.#activatedAt.get(snap.renderId),
            scopeMapVersion: snap.scopeMapVersion,
            resources: snap.resources.map((r) => ({
                id: r.id, kind: r.kind, namespace: r.namespace, name: r.name, scope: r.scope,
                hook: r.hook?.events ?? null, template: r.sources[0]?.template ?? null,
            })),
            diagnostics: snap.diagnostics,
        };
    }

    #envelope(fields) {
        return {
            state: this.status,
            renderId: this.activeRenderId,
            revision: this.revision,
            diagnostics: [],
            diagnosticCount: 0,
            diagnosticsTruncated: false,
            ...fields,
        };
    }

    #fail(code, message, hint, diagnostics = []) {
        return this.#envelope({ ok: false, code, message, ...(hint ? { hint } : {}), ...boundDiagnostics(diagnostics) });
    }

    /**
     * Lays out one snapshot under a view: the SVG, legend and outline come from
     * the same projection. Fragment IDs are scoped by a digest of the layout
     * input, so the same snapshot and view always give the same bytes.
     */
    async renderDiagram(snapshot, view) {
        const projection = projectView(snapshot, view);
        const { dot, images, legend, outline } = buildDiagram(projection, snapshot, this.registry);
        const p = snapshot.provenance;
        const alt = `Architecture of ${p.release} ${p.profile}: ${projection.nodes.length} resources and `
            + `${projection.edges.length} relationships. The outline lists every resource and relationship.`;
        const svg = assembleSvg(await this.jobs.render(dot, images), this.registry, {
            idPrefix: `hc-${sha256(dot).slice(0, 8)}-`,
            title: alt,
        });
        return {
            renderId: snapshot.renderId,
            view,
            svg,
            svgSha256: sha256(svg),
            svgBytes: Buffer.byteLength(svg),
            alt,
            legend,
            outline,
            visible: { nodes: projection.nodes.length, edges: projection.edges.length },
            hidden: { nodes: projection.hidden.nodes, edges: projection.hidden.edges },
        };
    }

    /** Keeps at most MAX_SNAPSHOTS, evicting the oldest one that is not active. */
    #retain(snapshot) {
        this.snapshots.set(snapshot.renderId, snapshot);
        while (this.snapshots.size > MAX_SNAPSHOTS) {
            const oldest = [...this.snapshots.keys()].find((id) => id !== this.activeRenderId && id !== snapshot.renderId);
            this.snapshots.delete(oldest);
            this.#activatedAt.delete(oldest);
        }
    }

    /**
     * Ingests one submission: { contractPath } relative to the workspace root.
     * The snapshot is installed only after parsing, relationship building and
     * layout all succeed. Stage 3 exposes this as submit_manifests.
     */
    async ingest(input) {
        if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
        if (!this.rendererCheck.ok) return this.#fail(this.rendererCheck.code, this.rendererCheck.message, this.rendererCheck.hint);

        const seq = ++this.#requestSeq;
        this.status = "rendering";
        this.#changed();
        try {
            const snapshot = await ingestSubmission({
                workspaceRoot: this.workspaceRoot,
                input,
                parseJobs: this.parseJobs,
                limits: this.limits,
                ...(this.now ? { now: this.now } : {}),
            });
            // A snapshot is installed only together with its diagram.
            const { svg, ...diagram } = await this.renderDiagram(snapshot, this.view);
            if (seq !== this.#requestSeq) return this.#fail("SUPERSEDED", "A newer request replaced this one.");
            if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
            this.activeRenderId = snapshot.renderId;
            this.#retain(snapshot);
            this.revision++;
            this.#activatedAt.set(snapshot.renderId, this.revision);
            this.svg = svg;
            this.diagram = { ...diagram, revision: this.revision };
            this.lastGood = { revision: this.revision, renderId: snapshot.renderId, kind: "diagram" };
            this.status = "ready";
            this.error = null;
            this.errorDiagnostics = [];
            this.#changed();
            return fitResponse(this.#envelope({
                ok: true,
                ...submissionResponseFields(snapshot),
                hidden: diagram.hidden,
                svgSha256: diagram.svgSha256,
            }));
        } catch (err) {
            if (seq !== this.#requestSeq) return this.#fail("SUPERSEDED", "A newer request replaced this one.");
            if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
            // Only coded errors carry their own message; anything else could echo input, so it is replaced.
            const coded = typeof err?.code === "string";
            const code = coded ? err.code : "INTERNAL_ERROR";
            const message = coded ? String(err.message).slice(0, 400) : "The submission could not be processed.";
            this.status = "failed";
            this.error = { code, message, ...(err?.hint ? { hint: err.hint } : {}) };
            this.errorDiagnostics = sortDiagnostics(err?.diagnostics ?? []).slice(0, MAX_RETAINED_DIAGNOSTICS);
            this.#changed();
            return fitResponse(this.#fail(code, message, err?.hint, this.errorDiagnostics));
        }
    }

    /** TEMPORARY stage 0 proof action. Removed when the five production actions land. */
    async proofRender(input) {
        if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
        const invalid = validateProofInput(input);
        if (invalid) return this.#fail("INVALID_INPUT", invalid);
        if (!this.rendererCheck.ok) return this.#fail(this.rendererCheck.code, this.rendererCheck.message, this.rendererCheck.hint);

        const label = input?.label ?? "proof";
        const seq = ++this.#requestSeq;
        this.status = "rendering";
        this.#changed();
        try {
            const { dot, images } = buildProofGraph(this.registry, { kind: "Deployment", name: label });
            const svg = assembleSvg(await this.jobs.render(dot, images), this.registry);
            if (seq !== this.#requestSeq) return this.#fail("SUPERSEDED", "A newer request replaced this one.");
            if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
            this.svg = svg;
            this.diagram = null;
            this.revision++;
            this.lastGood = { revision: this.revision, label, kind: "proof" };
            this.status = "ready";
            this.error = null;
            this.errorDiagnostics = [];
            this.#changed();
            return this.#envelope({
                ok: true,
                label,
                svgBytes: Buffer.byteLength(svg),
                svgSha256: createHash("sha256").update(svg).digest("hex"),
                note: "Temporary stage 0 proof action.",
            });
        } catch (err) {
            if (seq !== this.#requestSeq) return this.#fail("SUPERSEDED", "A newer request replaced this one.");
            if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
            this.status = "failed";
            this.error = { code: err.code ?? "LAYOUT_FAILED", message: String(err.message).slice(0, 300) };
            this.#changed();
            return this.#fail(this.error.code, this.error.message);
        }
    }

    async dispose() {
        if (this.#disposed) return;
        this.#disposed = true;
        await Promise.all([this.jobs.dispose(), this.parseJobs.dispose()]);
        await this.server?.close();
    }
}
