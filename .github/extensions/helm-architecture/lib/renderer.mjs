// Renderer: bundled-asset check, cancellable layout jobs and SVG assembly.

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveIcon, resolveIconRef } from "./icons.mjs";
import { findSvgProblems } from "./svg-safety.mjs";
import { WorkerJobs, CodedError, ASSETS_HINT } from "./worker-jobs.mjs";

export const DEFAULT_RENDER_TIMEOUT_MS = 15_000;
const ICON_SIZE_PT = 36; // 48 CSS px
const WORKER_URL = new URL("./render-worker.mjs", import.meta.url);

/** Errors from layout and SVG assembly carry a stable code. */
export { CodedError as RenderError };

/** Bundled runtime packages the extension needs next to it (installed by `npm ci`). */
const BUNDLED_PACKAGES = [
    { name: "@viz-js/viz", key: "vizVersion" },
    { name: "yaml", key: "yamlVersion" },
];

/** Confirms the bundled Viz.js renderer and YAML parser are installed next to the extension. */
export function checkRendererAssets({ resolveFrom = import.meta.url } = {}) {
    const require = createRequire(resolveFrom);
    const found = { ok: true };
    const missing = [];
    for (const { name, key } of BUNDLED_PACKAGES) {
        try {
            // Resolve the package entry, then walk up to the package.json that names it.
            let dir = dirname(require.resolve(name));
            let pkg = null;
            for (let i = 0; i < 4 && !pkg; i++, dir = dirname(dir)) {
                try {
                    const candidate = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
                    if (candidate.name === name) pkg = candidate;
                } catch { /* keep walking */ }
            }
            if (!pkg) throw new Error("package.json not found");
            found[key] = pkg.version;
        } catch {
            missing.push(name);
        }
    }
    if (!missing.length) return found;
    return {
        ok: false,
        code: "RENDERER_ASSETS_MISSING",
        message: `Bundled dependencies were not found: ${missing.join(", ")}.`,
        hint: ASSETS_HINT,
    };
}

/** Graphviz layout jobs on one worker per canvas instance. */
export class RenderJobs extends WorkerJobs {
    graphvizVersion = null;

    constructor({ timeoutMs = DEFAULT_RENDER_TIMEOUT_MS, workerUrl = WORKER_URL } = {}) {
        super({
            workerUrl,
            timeoutMs,
            timeoutCode: "RENDER_LIMIT",
            timeoutMessage: (ms) => `Layout exceeded ${ms} ms and was stopped.`,
            crashCode: "LAYOUT_FAILED",
            label: "render",
        });
    }

    async render(dot, images = []) {
        const { output, graphvizVersion } = await this.run({ dot, images });
        this.graphvizVersion = graphvizVersion;
        return output;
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
            if (!Number.isFinite(value)) throw new CodedError("LAYOUT_FAILED", `Icon placement has a non-finite ${name}`);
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
    if (problems.length) throw new CodedError("LAYOUT_FAILED", `Rendered SVG failed safety checks: ${problems.join(", ")}`);
    return svg.trim() + "\n";
}
