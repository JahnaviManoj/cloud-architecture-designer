// Renderer: renderer-asset check, cancellable layout jobs and SVG assembly.

import { Worker } from "node:worker_threads";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveIcon, resolveIconRef } from "./icons.mjs";
import { findSvgProblems } from "./svg-safety.mjs";

export const DEFAULT_RENDER_TIMEOUT_MS = 15_000;
const ICON_SIZE_PT = 36; // 48 CSS px
const WORKER_URL = new URL("./render-worker.mjs", import.meta.url);

export class RenderError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

const ASSETS_HINT = "Run `npm ci` in .github/extensions/helm-architecture, then reload extensions.";

/** Confirms the bundled Viz.js package is installed next to the extension. */
export function checkRendererAssets({ resolveFrom = import.meta.url } = {}) {
    try {
        const entry = createRequire(resolveFrom).resolve("@viz-js/viz");
        const pkg = JSON.parse(readFileSync(join(dirname(entry), "..", "package.json"), "utf8"));
        return { ok: true, vizVersion: pkg.version };
    } catch {
        return {
            ok: false,
            code: "RENDERER_ASSETS_MISSING",
            message: "The bundled Viz.js renderer was not found.",
            hint: ASSETS_HINT,
        };
    }
}

/**
 * One worker per canvas instance. Jobs share the worker; a timeout or dispose
 * terminates it, fails the jobs in flight and lets the next job start fresh.
 */
export class RenderJobs {
    #worker = null;
    #pending = new Map();
    #nextId = 1;
    #disposed = false;
    #timeoutMs;
    #workerUrl;
    graphvizVersion = null;

    constructor({ timeoutMs = DEFAULT_RENDER_TIMEOUT_MS, workerUrl = WORKER_URL } = {}) {
        this.#timeoutMs = timeoutMs;
        this.#workerUrl = workerUrl;
    }

    get activeJobs() {
        return this.#pending.size;
    }

    get workerRunning() {
        return this.#worker !== null;
    }

    render(dot, images = []) {
        if (this.#disposed) return Promise.reject(new RenderError("CANCELLED", "The canvas instance was closed."));
        const worker = this.#ensureWorker();
        const id = this.#nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#failAll(new RenderError("RENDER_LIMIT", `Layout exceeded ${this.#timeoutMs} ms and was stopped.`));
                this.#stopWorker();
            }, this.#timeoutMs);
            this.#pending.set(id, { resolve, reject, timer });
            worker.postMessage({ id, dot, images });
        });
    }

    async dispose() {
        this.#disposed = true;
        this.#failAll(new RenderError("CANCELLED", "The canvas instance was closed."));
        await this.#stopWorker();
    }

    #ensureWorker() {
        if (this.#worker) return this.#worker;
        const worker = new Worker(this.#workerUrl);
        worker.on("message", ({ id, ok, output, errors, graphvizVersion }) => {
            const job = this.#pending.get(id);
            if (!job) return;
            this.#pending.delete(id);
            clearTimeout(job.timer);
            if (ok) {
                this.graphvizVersion = graphvizVersion;
                job.resolve(output);
            } else {
                job.reject(new RenderError("LAYOUT_FAILED", errors.join("; ").slice(0, 300)));
            }
        });
        worker.on("error", (err) => {
            const missing = err?.code === "ERR_MODULE_NOT_FOUND";
            this.#failAll(missing
                ? new RenderError("RENDERER_ASSETS_MISSING", `The bundled Viz.js renderer could not be loaded. ${ASSETS_HINT}`)
                : new RenderError("LAYOUT_FAILED", "The render worker stopped unexpectedly."));
            if (this.#worker === worker) this.#worker = null;
        });
        worker.on("exit", () => {
            if (this.#worker === worker) this.#worker = null;
            this.#failAll(new RenderError("LAYOUT_FAILED", "The render worker exited."));
        });
        this.#worker = worker;
        return worker;
    }

    #failAll(error) {
        for (const job of this.#pending.values()) {
            clearTimeout(job.timer);
            job.reject(error);
        }
        this.#pending.clear();
    }

    async #stopWorker() {
        const worker = this.#worker;
        this.#worker = null;
        if (worker) await worker.terminate();
    }
}

/**
 * Text placed inside a Graphviz HTML-like label. Backslashes are doubled
 * because Graphviz expands \N, \G and \E (node, graph, edge names) even
 * inside HTML labels; XML entities alone do not prevent that.
 */
export function escapeHtmlLabel(text) {
    return String(text)
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\\/g, "\\\\")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** Stage 0 proof graph: one resource drawn as icon, kind and name. */
export function buildProofGraph(registry, { kind, name }) {
    const icon = resolveIcon(registry, kind);
    const dot = `digraph proof {
  graph [pad="0.25", bgcolor="white"];
  node [shape=none, margin=0, fontname="Arial", fontsize=12, fontcolor="#1f2328"];
  n0 [label=<<TABLE BORDER="0" CELLBORDER="0" CELLSPACING="2" CELLPADDING="0">
<TR><TD FIXEDSIZE="TRUE" WIDTH="${ICON_SIZE_PT}" HEIGHT="${ICON_SIZE_PT}"><IMG SRC="${icon.ref}"/></TD></TR>
<TR><TD><FONT POINT-SIZE="10" COLOR="#57606a">${escapeHtmlLabel(kind)}</FONT></TD></TR>
<TR><TD><B>${escapeHtmlLabel(name)}</B></TD></TR>
</TABLE>>];
}`;
    return { dot, images: [{ name: icon.ref, width: "48px", height: "48px" }] };
}

/**
 * Turns raw Graphviz SVG into the finished, self-contained file: strips the
 * prolog and comments, replaces image placeholders with bundled artwork
 * symbols, then rejects anything unsafe. Output is deterministic.
 */
export function assembleSvg(raw, registry) {
    let svg = raw
        .replace(/<\?xml[^>]*\?>\s*/g, "")
        .replace(/<!DOCTYPE[^>]*>\s*/gi, "")
        .replace(/<!--[\s\S]*?-->\s*/g, "");

    const used = new Map();
    svg = svg.replace(/<image\b([^>]*)\/>/g, (_, attrs) => {
        const attr = (name) => new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1];
        const icon = resolveIconRef(registry, attr("xlink:href") ?? attr("href") ?? "") ?? registry.fallback;
        used.set(icon.symbolId, icon);
        const num = (name) => {
            const value = Number.parseFloat(attr(name));
            if (!Number.isFinite(value)) throw new RenderError("LAYOUT_FAILED", `Icon placement has a non-finite ${name}`);
            return value;
        };
        const ref = `#${icon.symbolId}`;
        return `<use href="${ref}" xlink:href="${ref}" x="${num("x")}" y="${num("y")}" width="${num("width")}" height="${num("height")}"/>`;
    });

    const defs = [...used.values()]
        .sort((a, b) => a.symbolId.localeCompare(b.symbolId))
        .map((icon) => `<symbol id="${icon.symbolId}" viewBox="${icon.viewBox}">${icon.inner}</symbol>`)
        .join("\n");
    svg = svg.replace(/<svg\b[^>]*>/, (open) => `${open}\n<defs>\n${defs}\n</defs>`);

    const problems = findSvgProblems(svg);
    if (problems.length) throw new RenderError("LAYOUT_FAILED", `Rendered SVG failed safety checks: ${problems.join(", ")}`);
    return svg.trim() + "\n";
}
