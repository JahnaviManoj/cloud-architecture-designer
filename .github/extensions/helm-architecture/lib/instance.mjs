// One canvas instance: its state, render jobs and loopback server.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { startInstanceServer } from "./server.mjs";
import { RenderJobs, buildProofGraph, assembleSvg } from "./renderer.mjs";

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
    lastGood = null;
    #requestSeq = 0;
    #disposed = false;

    constructor({ instanceId, registry, rendererCheck, timeoutMs, environment }) {
        this.instanceId = instanceId;
        this.registry = registry;
        this.rendererCheck = rendererCheck;
        this.environment = environment;
        this.jobs = new RenderJobs({ timeoutMs });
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
            stage: 0,
            status: this.status,
            revision: this.revision,
            renderId: null,
            events: this.events,
            lastGood: this.lastGood,
            error: this.error,
            renderer: {
                ok: this.rendererCheck.ok,
                vizVersion: this.rendererCheck.vizVersion ?? null,
                graphvizVersion: this.jobs.graphvizVersion,
            },
            server: { port: this.server?.port ?? null },
            environment: this.environment,
        };
    }

    #envelope(fields) {
        return {
            state: this.status,
            renderId: null,
            revision: this.revision,
            diagnostics: [],
            diagnosticCount: 0,
            diagnosticsTruncated: false,
            ...fields,
        };
    }

    #fail(code, message, hint) {
        return this.#envelope({ ok: false, code, message, ...(hint ? { hint } : {}) });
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
            this.revision++;
            this.lastGood = { revision: this.revision, label };
            this.status = "ready";
            this.error = null;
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
        await this.jobs.dispose();
        await this.server?.close();
    }
}
