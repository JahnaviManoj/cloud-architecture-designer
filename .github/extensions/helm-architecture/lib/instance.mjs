// One canvas instance: its state, render jobs, loopback server, report files and publication.
//
// Agent actions and panel requests call the same handlers through
// handleAction(), so both get identical validation, state rules and responses.
//
// State rules (Helm-Canvas-Specification-v2.md, "State rules"):
//   - an instance opens idle at revision 0 with no render ID
//   - a successful submission gets a new render ID and the next revision
//   - a view change keeps the render ID and takes the next revision; an identical view is a no-op
//   - only the newest submission may install results or report a failure; older ones get SUPERSEDED
//   - view changes are serialized and need a ready state and the current revision, checked again at commit
//   - after a failure the last good image stays, labelled with its own revision, and stays inspectable

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startInstanceServer } from "./server.mjs";
import { RenderJobs, assembleSvg } from "./renderer.mjs";
import {
    DEFAULT_LIMITS, ParseJobs, fitResponse, ingestSubmission, snapshotSummary, submissionResponseFields,
} from "./ingest.mjs";
import { CodedError } from "./worker-jobs.mjs";
import { MAX_INLINE_DIAGNOSTICS, MAX_RETAINED_DIAGNOSTICS, boundDiagnostics, isPrintable, safeText, sortDiagnostics } from "./diagnostics.mjs";
import { DEFAULT_VIEW, normalizeView, projectView } from "./view.mjs";
import { buildDiagram } from "./diagram.mjs";
import { ReportStore } from "./reports.mjs";
import {
    CursorCodec, MAX_DETAIL_RESPONSE_BYTES, MAX_EVIDENCE, PAGE_SIZE, boundDetail, elementDetail, outlineEntries,
} from "./inspect.mjs";
import { COMPARED_FIELDS_NOTE, compareGraphs } from "./compare.mjs";
import {
    defaultTarget, markdownEmbed, parseTarget, prepareDiagramDir, updateDocsSection, withPathLock, writeAtomic,
} from "./publish.mjs";

/** Inline changes in a compare_snapshots response; the complete list goes to a report file. */
export const MAX_INLINE_CHANGES = 25;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** Successful submissions kept per instance for inspection and comparison. */
export const MAX_SNAPSHOTS = 10;

/** Actions the panel may call through the loopback server. Submissions come from the agent only. */
export const PANEL_ACTIONS = new Set(["inspect_graph", "set_view", "compare_snapshots", "publish_diagram", "clear_selection"]);
/** Actions registered with Copilot. */
export const AGENT_ACTIONS = new Set(["submit_manifests", "inspect_graph", "set_view", "compare_snapshots", "publish_diagram"]);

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

const RENDER_ID = /^r-[0-9a-f]{16}$/;
const MAX_ID_LENGTH = 2048;
const MAX_CURSOR_LENGTH = 512;

/** Checks that `input` is a plain object with only `allowed` keys. Returns the object. */
function objectInput(input, allowed) {
    const value = input ?? {};
    if (typeof value !== "object" || Array.isArray(value)) {
        throw new CodedError("INVALID_INPUT", "Input must be a JSON object.");
    }
    const unexpected = Object.keys(value).filter((k) => !allowed.includes(k));
    if (unexpected.length) {
        throw new CodedError("INVALID_INPUT",
            `Unexpected properties: ${unexpected.slice(0, 5).map((k) => safeText(k, 40)).join(", ")}. Accepted: ${allowed.join(", ")}.`);
    }
    return value;
}

export function validateInspectInput(input) {
    const value = objectInput(input, ["renderId", "id", "cursor"]);
    if (typeof value.renderId !== "string" || !RENDER_ID.test(value.renderId)) {
        throw new CodedError("INVALID_INPUT", "renderId is required: the renderId returned by the latest submit_manifests call.");
    }
    if (value.id !== undefined && (typeof value.id !== "string" || !value.id || value.id.length > MAX_ID_LENGTH || !isPrintable(value.id))) {
        throw new CodedError("INVALID_INPUT", "id must be a resource ID or relationship ID taken from the outline.");
    }
    if (value.cursor !== undefined && (typeof value.cursor !== "string" || value.cursor.length > MAX_CURSOR_LENGTH)) {
        throw new CodedError("INVALID_INPUT", "cursor must be the nextCursor value from a previous inspect_graph response.");
    }
    if (value.id !== undefined && value.cursor !== undefined) {
        throw new CodedError("INVALID_INPUT", "Pass either id (one element) or cursor (the next outline page), not both.");
    }
    return value;
}

export function validateSetViewInput(input) {
    const value = objectInput(input, ["expectedRevision", "changes"]);
    if (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0) {
        throw new CodedError("INVALID_INPUT", "expectedRevision is required: the current revision, a whole number.");
    }
    const changes = value.changes;
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
        throw new CodedError("INVALID_INPUT", "changes is required: an object with any of groupBy, direction and hiddenKinds.");
    }
    objectInput(changes, ["groupBy", "direction", "hiddenKinds"]);
    return value;
}

export function validateCompareInput(input) {
    const value = objectInput(input, ["baseRenderId", "targetRenderId"]);
    for (const key of ["baseRenderId", "targetRenderId"]) {
        if (typeof value[key] !== "string" || !RENDER_ID.test(value[key])) {
            throw new CodedError("INVALID_INPUT", `${key} is required: a renderId returned by submit_manifests.`);
        }
    }
    return value;
}

export function validatePublishInput(input) {
    const value = objectInput(input, ["expectedRevision", "target", "updateDocs"]);
    if (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0) {
        throw new CodedError("INVALID_INPUT", "expectedRevision is required: the revision whose image should be published.");
    }
    if (value.updateDocs !== undefined && typeof value.updateDocs !== "boolean") {
        throw new CodedError("INVALID_INPUT", "updateDocs must be true or false.");
    }
    if (value.target !== undefined) parseTarget(value.target);
    return value;
}

/** Provenance trimmed for responses: lists and strings bounded. */
function provenanceSummary(p) {
    return {
        producer: p.producer,
        producerVersion: p.producerVersion ? safeText(p.producerVersion, 80) : null,
        chart: p.chart ? safeText(p.chart, 200) : null,
        release: p.release,
        profile: p.profile,
        namespace: p.namespace,
        values: (p.values ?? []).slice(0, 20).map((v) => safeText(v, 200)),
        sourceRevision: p.sourceRevision ? safeText(p.sourceRevision, 100) : null,
        generatedAt: p.generatedAt,
        mode: p.mode,
    };
}

/** A prompt the user can paste into chat to re-render the active snapshot's chart. Built from provenance only. */
export function refreshPrompt(p) {
    const parts = [`Re-render the ${p.release} Helm chart`];
    if (p.chart) parts.push(` at ${safeText(p.chart, 200)}`);
    parts.push(` for the ${p.profile} profile in namespace ${p.namespace}`);
    if (p.values?.length) parts.push(` with the values files ${p.values.map((v) => safeText(v, 200)).join(", ")} (in that order)`);
    parts.push(", write a fresh submission under .cache/helm-architecture/, and submit it to the Helm Architecture canvas.");
    return parts.join("");
}

export class CanvasInstance {
    status = "idle"; // idle | rendering | ready | failed
    revision = 0;
    events = 0;
    error = null;
    svg = null;
    /** Legend, outline and metadata for the diagram in this.svg, or null before the first render. */
    diagram = null;
    lastGood = null;
    /** Presentation settings; kept across submissions. */
    view = DEFAULT_VIEW;
    errorDiagnostics = [];
    /** Workspace-relative report of the last failure's complete diagnostics, if it had more than the inline limit. */
    errorDetailsPath = null;
    /** renderId -> snapshot, oldest first. */
    snapshots = new Map();
    activeRenderId = null;
    /** The element last inspected by ID, by the agent or the panel: { id } or null. */
    selection = null;
    /** The last comparison, by the agent or the panel, in full. */
    comparison = null;
    /** The last successful publication. */
    lastPublish = null;
    #activatedAt = new Map(); // renderId -> revision at which it became active
    #requestSeq = 0;
    #viewQueue = Promise.resolve();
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
        this.reports = new ReportStore(this.workspaceRoot);
        this.cursors = new CursorCodec(randomBytes(32));
        if (!rendererCheck.ok) {
            this.error = { code: rendererCheck.code, message: rendererCheck.message, hint: rendererCheck.hint };
        }
    }

    async start() {
        this.server = await startInstanceServer((path) => this.#route(path), {
            onAction: (name, input) => (PANEL_ACTIONS.has(name) ? this.handleAction(name, input) : null),
        });
        return this;
    }

    get url() {
        return this.server.url;
    }

    get disposed() {
        return this.#disposed;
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

    /**
     * The single entry point for agent actions and panel requests.
     * Never throws: failures come back as { ok: false, code, message } envelopes.
     */
    async handleAction(name, input) {
        try {
            switch (name) {
                case "submit_manifests": return await this.ingest(input);
                case "inspect_graph": return await this.inspectGraph(input);
                case "set_view": return await this.setView(input);
                case "compare_snapshots": return this.compareSnapshots(input);
                case "publish_diagram": return await this.publishDiagram(input);
                case "clear_selection": return this.clearSelection(input);
                default: return this.#fail("INVALID_INPUT", `Unknown action: ${safeText(name, 60)}.`);
            }
        } catch (err) {
            if (err instanceof CodedError) return this.#fail(err.code, err.message, err.hint);
            return this.#fail("INTERNAL_ERROR", "The request could not be processed.");
        }
    }

    snapshot() {
        const active = this.activeSnapshot;
        return {
            canvas: "helm-architecture",
            stage: 4,
            status: this.status,
            revision: this.revision,
            renderId: this.activeRenderId,
            events: this.events,
            lastGood: this.lastGood,
            error: this.error,
            errorDiagnostics: this.errorDiagnostics,
            errorDetailsPath: this.errorDetailsPath,
            snapshot: this.#panelSnapshot(),
            view: this.view,
            diagram: this.diagram,
            selection: this.#selectionDetail(),
            refreshPrompt: active ? refreshPrompt(active.provenance) : null,
            retainedSnapshots: this.snapshots.size,
            retained: [...this.snapshots.values()].map((s) => ({
                renderId: s.renderId, release: s.provenance.release, profile: s.provenance.profile,
                receivedAt: s.receivedAt, active: s.renderId === this.activeRenderId,
            })),
            comparison: this.comparison,
            publish: {
                defaultTarget: active ? defaultTarget(active.provenance) : null,
                last: this.lastPublish,
            },
            workspaceRoot: this.workspaceRoot,
            reportsDirectory: this.reports.directory,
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

    /** The complete detail of the selected element, as the panel shows it. */
    #selectionDetail() {
        const snap = this.activeSnapshot;
        if (!this.selection || !snap || !this.diagram) return null;
        const detail = elementDetail(snap, this.selection.id, new Set(this.diagram.view.hiddenKinds));
        return detail ? { renderId: snap.renderId, revision: this.revision, detail } : null;
    }

    #envelope(fields) {
        return {
            ok: fields.ok,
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

    /** Writes a report and returns { detailsPath }, or { detailsError } if it could not be written. */
    #report(name, data) {
        try {
            return { detailsPath: this.reports.write(name, data) };
        } catch (err) {
            return { detailsError: err instanceof CodedError ? err.code : "WRITE_FAILED" };
        }
    }

    #diagnosticsReport(snapshot) {
        return this.#report(`diagnostics-${snapshot.renderId}.json`, {
            kind: "helm-architecture diagnostics",
            renderId: snapshot.renderId,
            release: snapshot.provenance.release,
            profile: snapshot.provenance.profile,
            manifestSha256: snapshot.manifestSha256,
            diagnosticCount: snapshot.diagnostics.length,
            diagnosticsRetainedTruncated: snapshot.diagnosticsRetainedTruncated,
            diagnostics: snapshot.diagnostics,
        });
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

    #totals() {
        return {
            visible: this.diagram.visible,
            hidden: { ...this.diagram.hidden, byKind: this.diagram.outline.hidden.byKind },
        };
    }

    // --- submit_manifests ----------------------------------------------------------

    /**
     * submit_manifests: { contractPath } relative to the workspace root.
     * The snapshot is installed only after parsing, relationship building and
     * layout all succeed. Responses stay under 4 KiB.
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
            if (seq !== this.#requestSeq) return this.#fail("SUPERSEDED", "A newer submission replaced this one; it changed nothing.");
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
            this.errorDetailsPath = null;
            // A selection survives a refresh only if the element still exists.
            if (this.selection && !elementDetail(snapshot, this.selection.id, new Set())) this.selection = null;
            this.#changed();

            const response = this.#envelope({
                ok: true,
                ...submissionResponseFields(snapshot),
                hidden: diagram.hidden,
                svgSha256: diagram.svgSha256,
            });
            return this.#fitWithReport(response, () => this.#diagnosticsReport(snapshot), snapshot.diagnostics.length);
        } catch (err) {
            if (seq !== this.#requestSeq) return this.#fail("SUPERSEDED", "A newer submission replaced this one; it changed nothing.");
            if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
            // Only coded errors carry their own message; anything else could echo input, so it is replaced.
            const coded = typeof err?.code === "string";
            const code = coded ? err.code : "INTERNAL_ERROR";
            const message = coded ? String(err.message).slice(0, 400) : "The submission could not be processed.";
            this.status = "failed";
            this.error = { code, message, ...(err?.hint ? { hint: err.hint } : {}) };
            this.errorDiagnostics = sortDiagnostics(err?.diagnostics ?? []).slice(0, MAX_RETAINED_DIAGNOSTICS);
            this.errorDetailsPath = null;
            const report = () => {
                const r = this.#report(`failure-${seq}.json`, {
                    kind: "helm-architecture failed submission", code, message,
                    diagnosticCount: this.errorDiagnostics.length, diagnostics: this.errorDiagnostics,
                });
                this.errorDetailsPath = r.detailsPath ?? null;
                return r;
            };
            const response = this.#fitWithReport(this.#fail(code, message, err?.hint, this.errorDiagnostics), report, this.errorDiagnostics.length);
            this.#changed();
            return response;
        }
    }

    /**
     * Fits a response under 4 KiB. When diagnostics are cut (by the inline
     * limit or for size), the complete list is written to a report file and
     * its path is returned as detailsPath.
     */
    #fitWithReport(response, writeReport, total) {
        let out = fitResponse(response);
        if (total > MAX_INLINE_DIAGNOSTICS || out.diagnosticsTruncated) {
            out = fitResponse({ ...response, ...writeReport() });
        }
        return out;
    }

    // --- inspect_graph -------------------------------------------------------------

    /** Resolves the snapshot an inspect request addresses, or throws a coded error. */
    #inspectable(renderId) {
        if (!this.activeRenderId) {
            throw new CodedError("UNKNOWN_SNAPSHOT", "Nothing has been submitted to this canvas yet.", {
                hint: "Render the chart and call submit_manifests first.",
            });
        }
        if (renderId !== this.activeRenderId) {
            if (this.snapshots.has(renderId)) {
                throw new CodedError("STALE_RENDER", `${renderId} is an older submission; inspection reads the active one, ${this.activeRenderId}.`, {
                    hint: `Call inspect_graph with renderId ${this.activeRenderId}.`,
                });
            }
            throw new CodedError("UNKNOWN_SNAPSHOT", `No submission with renderId ${renderId} is retained by this canvas.`, {
                hint: `The active renderId is ${this.activeRenderId}.`,
            });
        }
        if (!this.diagram || this.diagram.renderId !== renderId) {
            throw new CodedError("NOT_READY", "The panel is not showing a diagram for this submission.", {
                hint: "Submit the manifests again to redraw the diagram.",
            });
        }
        return this.activeSnapshot;
    }

    /**
     * inspect_graph: { renderId, id?, cursor? }.
     * Without id, one page of the visible outline; with id, one element's detail.
     * Responses stay under 16 KiB; complete details go to a report file.
     */
    async inspectGraph(input) {
        if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
        const { renderId, id, cursor } = validateInspectInput(input);
        const snapshot = this.#inspectable(renderId);
        return id === undefined ? this.#outlinePage(snapshot, cursor) : this.#inspectElement(snapshot, id);
    }

    #outlinePage(snapshot, cursor) {
        const entries = outlineEntries(this.diagram.outline);
        let offset = 0;
        if (cursor !== undefined) {
            const c = this.cursors.decode(cursor);
            if (c.renderId !== snapshot.renderId || c.revision !== this.revision) {
                throw new CodedError("STALE_CURSOR",
                    `The cursor belongs to revision ${c.revision}; the canvas is now at revision ${this.revision}.`, {
                        hint: "Call inspect_graph without a cursor to read the current outline from the start.",
                    });
            }
            if (!Number.isSafeInteger(c.offset) || c.offset < 0 || c.offset > entries.length) {
                throw new CodedError("INVALID_INPUT", "cursor was not issued by this canvas instance.");
            }
            offset = c.offset;
        }
        const diagnostics = boundDiagnostics(snapshot.diagnostics);
        const details = snapshot.diagnostics.length > MAX_INLINE_DIAGNOSTICS ? this.#diagnosticsReport(snapshot) : {};
        const build = (count, withDiagnostics) => {
            const page = entries.slice(offset, offset + count);
            const next = offset + page.length;
            return this.#envelope({
                ok: true,
                view: this.diagram.view,
                totals: this.#totals(),
                page: { offset, count: page.length, total: entries.length },
                entries: page,
                nextCursor: next < entries.length ? this.cursors.encode({ renderId: snapshot.renderId, revision: this.revision, offset: next }) : null,
                ...(withDiagnostics ? diagnostics : { diagnostics: [], diagnosticCount: snapshot.diagnostics.length, diagnosticsTruncated: snapshot.diagnostics.length > 0 }),
                ...details,
            });
        };
        const fits = (r) => Buffer.byteLength(JSON.stringify(r)) <= MAX_DETAIL_RESPONSE_BYTES;
        // Fewer entries per page before dropping the inline diagnostics; the cursor reflects what was returned.
        for (let count = PAGE_SIZE; count >= 1; count = count > 5 ? count - 5 : count - 1) {
            const r = build(count, true);
            if (fits(r)) return r;
        }
        return build(1, false);
    }

    #inspectElement(snapshot, id) {
        const hiddenKinds = new Set(this.diagram.view.hiddenKinds);
        const full = elementDetail(snapshot, id, hiddenKinds);
        if (!full) {
            throw new CodedError("UNKNOWN_ID", `No resource or relationship with id ${safeText(id, 300)} exists in ${snapshot.renderId}.`, {
                hint: "Take IDs from the inspect_graph outline. Resource IDs look like k8s/core/Service/namespaced/shop/checkout.",
            });
        }
        if (this.selection?.id !== id) {
            this.selection = { id };
            this.#changed();
        }
        const diagnostics = boundDiagnostics(full.diagnostics);
        const fits = (r) => Buffer.byteLength(JSON.stringify(r)) <= MAX_DETAIL_RESPONSE_BYTES - 256; // room for detailsPath
        let response = null;
        let cut = diagnostics.diagnosticsTruncated;
        for (const cap of [MAX_EVIDENCE, 10, 3, 0]) {
            const { detail, truncated } = boundDetail(full, cap);
            const candidate = this.#envelope({ ok: true, selected: id, detail, ...diagnostics });
            if (fits(candidate)) {
                response = candidate;
                cut ||= truncated;
                break;
            }
        }
        if (!response) {
            // Identity only; everything else is in the report file.
            const { entry, kind, name, namespace, type, visible } = full;
            response = this.#envelope({
                ok: true, selected: id,
                detail: { entry, id, kind, name, namespace, type, visible, detailOmitted: true },
                ...boundDiagnostics(full.diagnostics, 3),
            });
            cut = true;
        }
        if (cut) {
            const name = `inspect-${snapshot.renderId}-r${this.revision}-${sha256(id).slice(0, 12)}.json`;
            Object.assign(response, this.#report(name, {
                kind: "helm-architecture inspection", renderId: snapshot.renderId, revision: this.revision, detail: full,
            }));
        }
        return response;
    }

    /** Panel-only: clears the selection shown in the panel. */
    clearSelection(input) {
        objectInput(input, []);
        if (this.selection) {
            this.selection = null;
            this.#changed();
        }
        return this.#envelope({ ok: true, selected: null });
    }

    // --- set_view ------------------------------------------------------------------

    /**
     * set_view: { expectedRevision, changes: { groupBy?, direction?, hiddenKinds? } }.
     * Serialized per instance; the revision and ready state are checked again
     * after layout, so a submission that starts meanwhile wins.
     */
    async setView(input) {
        if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
        const { expectedRevision, changes } = validateSetViewInput(input);
        const run = this.#viewQueue.then(() => this.#applyView(expectedRevision, changes));
        this.#viewQueue = run.catch(() => {});
        return run;
    }

    #requireCurrent(expectedRevision, what = "change the view") {
        if (this.#disposed) throw new CodedError("CANCELLED", "The canvas instance was closed.");
        if (this.status !== "ready" || !this.diagram || !this.activeSnapshot) {
            throw new CodedError("NOT_READY",
                this.status === "rendering" ? `A submission is in progress; you can ${what} once it is ready.`
                    : this.status === "failed" ? `The last submission failed. Submit valid manifests before you ${what}.`
                        : `There is no diagram yet, so you cannot ${what}.`, {
                    hint: "Submit manifests with submit_manifests, then retry with the revision it returns.",
                });
        }
        if (expectedRevision !== this.revision) {
            throw new CodedError("STALE_REVISION",
                `expectedRevision is ${expectedRevision}, but the canvas is at revision ${this.revision}.`, {
                    hint: "Check the current view with inspect_graph, then retry with its revision.",
                });
        }
    }

    async #applyView(expectedRevision, changes) {
        this.#requireCurrent(expectedRevision);
        const { view, error } = normalizeView({ ...this.view, ...changes });
        if (error) throw new CodedError("INVALID_INPUT", error);
        const snapshot = this.activeSnapshot;
        if (JSON.stringify(view) === JSON.stringify(this.view) && this.diagram.renderId === snapshot.renderId) {
            return this.#envelope({ ok: true, changed: false, view: this.view, ...this.#totals() });
        }
        const { svg, ...diagram } = await this.renderDiagram(snapshot, view);
        // Commit only if nothing moved on while the layout ran.
        this.#requireCurrent(expectedRevision);
        if (this.activeRenderId !== snapshot.renderId) {
            throw new CodedError("STALE_REVISION", "A new submission arrived while the view was being laid out.");
        }
        this.view = view;
        this.revision++;
        this.svg = svg;
        this.diagram = { ...diagram, revision: this.revision };
        this.lastGood = { revision: this.revision, renderId: snapshot.renderId, kind: "diagram" };
        // A filter change that hides the selected element clears the selection.
        if (this.selection && !elementDetail(snapshot, this.selection.id, new Set(view.hiddenKinds))?.visible) this.selection = null;
        this.#changed();
        return this.#envelope({ ok: true, changed: true, view, svgSha256: diagram.svgSha256, ...this.#totals() });
    }

    // --- compare_snapshots ---------------------------------------------------------

    /**
     * compare_snapshots: { baseRenderId, targetRenderId }, any two retained submissions.
     * Read-only: the active render, revision and view are unchanged. The panel
     * shows the complete result; responses stay under 16 KiB.
     */
    compareSnapshots(input) {
        if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
        const { baseRenderId, targetRenderId } = validateCompareInput(input);
        const missing = [baseRenderId, targetRenderId].filter((id) => !this.snapshots.has(id));
        if (missing.length) {
            const retained = [...this.snapshots.keys()];
            throw new CodedError("UNKNOWN_SNAPSHOT",
                `${[...new Set(missing)].join(" and ")} ${missing.length > 1 ? "are" : "is"} not retained. This canvas keeps the last ${MAX_SNAPSHOTS} submissions.`, {
                    hint: retained.length ? `Retained render IDs, oldest first: ${retained.join(", ")}.` : "Nothing has been submitted yet.",
                });
        }
        const base = this.snapshots.get(baseRenderId);
        const target = this.snapshots.get(targetRenderId);
        const { changes, totals } = compareGraphs(base, target);
        const side = (s) => ({
            renderId: s.renderId, receivedAt: s.receivedAt, manifestSha256: s.manifestSha256, provenance: provenanceSummary(s.provenance),
        });
        const compared = { base: side(base), target: side(target) };
        this.comparison = { ...compared, identical: changes.length === 0, totals, changes, note: COMPARED_FIELDS_NOTE };
        this.#changed();

        let details = {};
        const report = () => this.#report(`compare-${baseRenderId}-${targetRenderId}.json`, {
            kind: "helm-architecture comparison", ...this.comparison,
        });
        if (changes.length > MAX_INLINE_CHANGES) details = report();
        const build = (count) => this.#envelope({
            ok: true,
            compared,
            identical: changes.length === 0,
            totals,
            changes: changes.slice(0, count),
            changeCount: changes.length,
            changesTruncated: count < changes.length,
            note: COMPARED_FIELDS_NOTE,
            ...details,
        });
        for (let count = Math.min(MAX_INLINE_CHANGES, changes.length); count >= 0; count = count > 5 ? count - 5 : count - 1) {
            if (count < changes.length && !details.detailsPath && !details.detailsError) details = report();
            const response = build(count);
            if (Buffer.byteLength(JSON.stringify(response)) <= MAX_DETAIL_RESPONSE_BYTES) return response;
        }
        return build(0);
    }

    // --- publish_diagram -----------------------------------------------------------

    /**
     * publish_diagram: { expectedRevision, target?, updateDocs? }.
     * Writes the exact SVG of the current, ready revision. Serialized with
     * view changes; the revision is checked again just before the rename.
     */
    async publishDiagram(input) {
        if (this.#disposed) return this.#fail("CANCELLED", "The canvas instance was closed.");
        const request = validatePublishInput(input);
        const run = this.#viewQueue.then(() => this.#publish(request));
        this.#viewQueue = run.catch(() => {});
        return run;
    }

    async #publish({ expectedRevision, target, updateDocs = false }) {
        this.#requireCurrent(expectedRevision, "publish");
        const snapshot = this.activeSnapshot;
        const { svg, revision } = this;
        const p = snapshot.provenance;
        const segments = parseTarget(target ?? defaultTarget(p));
        const bytes = Buffer.from(svg, "utf8");
        const svgSha256 = sha256(bytes);

        const { realDir } = prepareDiagramDir(this.workspaceRoot, segments);
        const name = segments.at(-1);
        await withPathLock(join(realDir, name), () => writeAtomic(realDir, name, bytes, {
            beforeCommit: () => {
                if (this.#disposed) throw new CodedError("CANCELLED", "The canvas instance was closed; nothing was published.");
                if (this.revision !== revision || this.svg !== svg) {
                    throw new CodedError("STALE_REVISION", `The canvas moved past revision ${revision} while publishing; nothing was written.`);
                }
            },
        }));

        const imagePath = segments.join("/");
        const markdown = markdownEmbed(segments, p);
        // The image is written; the document is attempted only now, so a failed image never edits the docs.
        const docs = updateDocs
            ? { docsPath: "docs/architecture.md", ...(await updateDocsSection(this.workspaceRoot, p, markdown)) }
            : { docsStatus: "not_requested" };
        this.lastPublish = {
            revision, renderId: snapshot.renderId, imagePath, svgSha256, svgBytes: bytes.length, markdown, ...docs,
            publishedAt: new Date().toISOString(),
        };
        this.#changed();
        return this.#envelope({ ok: true, imagePath, svgSha256, svgBytes: bytes.length, markdown, ...docs });
    }

    async dispose() {
        if (this.#disposed) return;
        this.#disposed = true;
        await Promise.all([this.jobs.dispose(), this.parseJobs.dispose()]);
        await this.server?.close();
        this.reports.dispose();
    }
}
