// Development tool: converts the Kubernetes community icon set into the
// extension's trusted icon files. Run it only when updating the icons.
//
//   node scripts/import-k8s-icons.mjs <downloadDir>
//
// <downloadDir> holds the unlabeled resource SVGs downloaded from
// https://github.com/kubernetes/community/tree/<COMMIT>/icons/svg/resources/unlabeled
// (Apache License 2.0). Each file is reduced to plain drawing elements:
// editor metadata, ids, namespaces and text styling are removed, and style
// properties become presentation attributes. Anything unexpected stops the
// import instead of being copied. Output goes to assets/icons/ and the
// registry entries are rewritten.

import { readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SOURCE_COMMIT = "a222663ef579405457f78f9fe3c077894565a918";
const SOURCE_URL = `https://github.com/kubernetes/community/tree/${SOURCE_COMMIT}/icons/svg/resources/unlabeled`;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ICON_DIR = join(ROOT, ".github", "extensions", "helm-architecture", "assets", "icons");

/** Kubernetes kind → source file name. */
const KINDS = {
    ClusterRole: "c-role", ClusterRoleBinding: "crb", ConfigMap: "cm", CronJob: "cronjob",
    CustomResourceDefinition: "crd", DaemonSet: "ds", Deployment: "deploy", Endpoints: "ep",
    HorizontalPodAutoscaler: "hpa", Ingress: "ing", Job: "job", LimitRange: "limits", Namespace: "ns",
    NetworkPolicy: "netpol", PersistentVolume: "pv", PersistentVolumeClaim: "pvc", Pod: "pod",
    ReplicaSet: "rs", ResourceQuota: "quota", Role: "role", RoleBinding: "rb", Secret: "secret",
    Service: "svc", ServiceAccount: "sa", StatefulSet: "sts", StorageClass: "sc",
};

const DRAW = new Set(["path", "rect", "circle", "ellipse", "polygon", "polyline", "line"]);
const GROUPS = new Set(["g", "a"]); // <a> without a target is only a group in these files
const SKIP_SUBTREE = new Set(["metadata", "sodipodi:namedview", "defs", "title", "desc"]);
const GEOMETRY = new Set(["d", "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r", "points", "x1", "y1", "x2", "y2", "transform"]);
const PAINT = new Set(["fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-miterlimit", "stroke-linecap",
    "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "opacity"]);
const IGNORED_STYLE = /^(-inkscape-|font|text-|word-|letter-|line-height|writing-mode|baseline-shift|direction|enable-background|marker|overflow|visibility|color$|display$)/;
const SAFE_VALUE = /^[#A-Za-z0-9.,%\s+-]*$/;

function parseAttributes(text, where) {
    const attrs = [];
    const re = /\s*([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/y;
    let i = 0;
    for (;;) {
        re.lastIndex = i;
        const m = re.exec(text);
        if (!m) break;
        attrs.push([m[1], m[2]]);
        i = re.lastIndex;
    }
    if (text.slice(i).replace(/\/\s*$/, "").trim()) throw new Error(`${where}: unparsed attribute text`);
    return attrs;
}

function cleanAttributes(name, attrs, where) {
    const out = new Map();
    for (const [key, value] of attrs) {
        if (key === "style") {
            for (const decl of value.split(";").map((s) => s.trim()).filter(Boolean)) {
                const colon = decl.indexOf(":");
                const prop = decl.slice(0, colon).trim();
                const val = decl.slice(colon + 1).trim();
                if (prop === "display" && val === "none") return null; // hidden element
                if (IGNORED_STYLE.test(prop)) continue;
                if (!PAINT.has(prop)) throw new Error(`${where}: unexpected style property ${prop}`);
                if (!SAFE_VALUE.test(val)) throw new Error(`${where}: unsafe style value for ${prop}`);
                out.set(prop, val);
            }
            continue;
        }
        if (GEOMETRY.has(key) || PAINT.has(key)) {
            if (key !== "transform" && !SAFE_VALUE.test(value)) throw new Error(`${where}: unsafe value for ${key}`);
            if (key === "transform" &&!/^(matrix|translate|scale|rotate)\([0-9eE.,\s+-]*\)(\s+(matrix|translate|scale|rotate)\([0-9eE.,\s+-]*\))*$/.test(value)) {
                throw new Error(`${where}: unexpected transform`);
            }
            out.set(key, value);
            continue;
        }
        // Editor bookkeeping, and pointer-events, which has no effect in an image.
        if (key === "id" || key === "pointer-events" || key.startsWith("inkscape:") || key.startsWith("sodipodi:")) continue;
        throw new Error(`${where}: unexpected attribute ${key} on <${name}>`);
    }
    // Trim long decimals to keep the files small; 3 decimals is far below a pixel at icon size.
    return [...out].map(([k, v]) => `${k}="${v.replace(/(\d+\.\d{3})\d+/g, "$1")}"`).join(" ");
}

export function convertIcon(text, file) {
    const body = text
        .replace(/<\?xml[\s\S]*?\?>/g, "")
        .replace(/<!--[\s\S]*?-->/g, "");
    const root = /<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/.exec(body);
    if (!root) throw new Error(`${file}: no <svg> root`);
    const viewBox = /\sviewBox="([-0-9.\s]+)"/.exec(root[1]);
    if (!viewBox) throw new Error(`${file}: no viewBox`);

    const out = [];
    const stack = [];
    let skipDepth = 0;
    const tagRe = /<(\/?)([A-Za-z][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;
    for (const m of root[2].matchAll(tagRe)) {
        if (m[5] !== undefined) {
            if (m[5].trim() && !skipDepth) throw new Error(`${file}: unexpected text content`);
            continue;
        }
        const [, closing, name, attrText, selfClosing] = m;
        if (closing) {
            const open = stack.pop();
            if (open?.name !== name) throw new Error(`${file}: mismatched </${name}>`);
            if (open.skip) skipDepth--;
            else if (open.emitted && !open.leaf) out.push("</g>");
            continue;
        }
        if (skipDepth || SKIP_SUBTREE.has(name)) {
            if (!selfClosing) {
                stack.push({ name, skip: true });
                skipDepth++;
            }
            continue;
        }
        const where = `${file} <${name}>`;
        if (!DRAW.has(name) && !GROUPS.has(name)) throw new Error(`${where}: element not allowed`);
        const attrs = cleanAttributes(name, parseAttributes(attrText, where), where);
        if (attrs === null) { // display:none
            if (!selfClosing) {
                stack.push({ name, skip: true });
                skipDepth++;
            }
            continue;
        }
        const tag = GROUPS.has(name) ? "g" : name;
        if (selfClosing) {
            out.push(`<${tag}${attrs ? " " + attrs : ""}/>`);
        } else if (DRAW.has(name)) {
            // Drawing elements have no children we keep; emit self-closed and skip the content.
            out.push(`<${tag}${attrs ? " " + attrs : ""}/>`);
            stack.push({ name, skip: true });
            skipDepth++;
        } else {
            out.push(`<${tag}${attrs ? " " + attrs : ""}>`);
            stack.push({ name, emitted: true });
        }
    }
    if (stack.length) throw new Error(`${file}: unclosed elements`);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox[1].trim()}">\n${out.join("\n")}\n</svg>\n`;
}

function main() {
    const dir = process.argv[2];
    if (!dir) {
        console.error("Usage: node scripts/import-k8s-icons.mjs <downloadDir>");
        process.exit(2);
    }
    const registryPath = join(ICON_DIR, "registry.json");
    const registry = JSON.parse(readFileSync(registryPath, "utf8"));
    const icons = { generic: registry.icons.generic };

    for (const [kind, source] of Object.entries(KINDS)) {
        const text = readFileSync(join(dir, `${source}.svg`), "utf8");
        const svg = convertIcon(text, `${source}.svg`);
        const file = `k8s-${source}.svg`;
        writeFileSync(join(ICON_DIR, file), svg);
        icons[kind] = {
            file,
            origin: `Kubernetes community icon set, ${SOURCE_URL}/${source}.svg. Modified by scripts/import-k8s-icons.mjs: editor metadata, ids and text styling removed; style properties converted to attributes; decimals shortened.`,
            license: "Apache-2.0 (see LICENSE-kubernetes-community.txt)",
        };
        console.log(`${kind.padEnd(26)} ${file}  ${svg.length} bytes`);
    }
    const placeholder = join(ICON_DIR, "deployment.svg");
    if (existsSync(placeholder)) unlinkSync(placeholder);

    registry.icons = Object.fromEntries(Object.entries(icons).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    writeFileSync(registryPath, JSON.stringify(registry, null, 2) + "\n");
    console.log(`Wrote ${Object.keys(KINDS).length} icons and registry.json`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
