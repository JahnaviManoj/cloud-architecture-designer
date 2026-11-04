// Panel: polls this instance's state and redraws when its event counter moves.
// All URLs are relative, so they stay under this instance's /s/<token>/ path.

const POLL_MS = 700;
const $ = (id) => document.getElementById(id);
let lastEvents = -1;

const STATUS_TEXT = {
    idle: "Waiting for a render.",
    rendering: "Rendering…",
    ready: "Ready.",
    failed: "The last request failed.",
};

function fact(term, value) {
    const row = document.createElement("div");
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = term;
    dd.textContent = value ?? "unknown";
    row.append(dt, dd);
    return row;
}

function setStatus(state, text) {
    const status = $("status");
    status.dataset.state = state;
    status.textContent = text;
}

function listItem(text, className) {
    const li = document.createElement("li");
    li.textContent = text;
    if (className) li.className = className;
    return li;
}

function describeDiagnostic(d) {
    const where = [
        d.objectId,
        d.pointer,
        d.document ? `document ${d.document}` : null,
        d.line ? `line ${d.line}, column ${d.column}` : null,
    ].filter(Boolean).join(" · ");
    return `${d.severity.toUpperCase()} ${d.code}: ${d.message}${where ? ` (${where})` : ""}`;
}

function modeText(p) {
    if (p.producer === "helm" && p.mode === "client") {
        return "Declared, client-rendered configuration (helm template). It shows what the chart declares, not what is running in a cluster.";
    }
    if (p.mode === "client") return "Declared, client-rendered configuration. It shows what was declared, not what is running in a cluster.";
    return "Declared configuration; the producer did not say how it was rendered.";
}

function renderSnapshot(s) {
    const snap = s.snapshot;
    $("snapshot-body").hidden = !snap;
    if (!snap) {
        $("snapshot-note").textContent = "No manifests received yet.";
        return;
    }
    const p = snap.provenance;
    // A failed or in-progress submission never makes an older snapshot look current.
    $("snapshot-note").textContent = s.status === "ready"
        ? `Active since revision ${snap.activatedAtRevision}.`
        : `Showing the last snapshot that was received successfully (revision ${snap.activatedAtRevision}). `
            + "It describes the chart as it was submitted then, not its current state.";
    $("snapshot-mode").textContent = modeText(p);
    $("snapshot-facts").replaceChildren(
        fact("Release / profile", `${p.release} / ${p.profile}`),
        fact("Namespace (default)", p.namespace),
        fact("Producer", p.producerVersion ? `${p.producer} ${p.producerVersion}` : p.producer),
        fact("Mode", p.mode),
        fact("Generated (producer clock)", p.generatedAt),
        fact("Received (this extension)", snap.receivedAt),
        fact("Manifest SHA-256 (verified)", snap.manifestSha256),
        fact("Source revision", p.sourceRevision ?? "not supplied"),
        fact("Chart", p.chart ?? "not supplied"),
        fact("Values (in order)", p.values?.length ? p.values.join(", ") : "not supplied"),
        fact("Render ID", snap.renderId),
        fact("Contract", snap.contractPath),
    );
    $("resources-summary").textContent = `Resources (${snap.resources.length})`;
    $("resources").replaceChildren(...snap.resources.map((r) => listItem(
        `${r.id}${r.hook ? `  [hook: ${r.hook.join(", ")}]` : ""}${r.template ? `  ← ${r.template}` : ""}`,
    )));
    $("diagnostics-summary").textContent = `Diagnostics (${snap.diagnostics.length})`;
    $("diagnostics").replaceChildren(...snap.diagnostics.map((d) => listItem(describeDiagnostic(d), `sev-${d.severity}`)));
}

const LINE_TEXT = { solid: "Solid line", dashed: "Dashed line", dotted: "Dotted line" };

function outlineEntry(r) {
    const li = document.createElement("li");
    const head = document.createElement("span");
    head.className = "outline-node";
    head.textContent = `${r.kind} ${r.name}${r.hook ? ` (hook: ${r.hook.join(", ")})` : ""}`;
    head.title = r.id;
    li.append(head);
    const rels = [
        ...r.outgoing.map((e) => `${e.label} → ${e.name}`),
        ...r.incoming.map((e) => `← ${e.label} from ${e.name}`),
    ];
    if (rels.length) {
        const ul = document.createElement("ul");
        ul.append(...rels.map((t) => listItem(t)));
        li.append(ul);
    }
    return li;
}

function renderOutline(outline) {
    const parts = [];
    for (const group of outline.groups) {
        const h = document.createElement("h3");
        h.textContent = group.label;
        const ul = document.createElement("ul");
        ul.className = "list";
        ul.append(...group.resources.map(outlineEntry));
        parts.push(h, ul);
        if (group.hooks.length) {
            const hh = document.createElement("h4");
            hh.textContent = "Helm hooks";
            const hl = document.createElement("ul");
            hl.className = "list";
            hl.append(...group.hooks.map(outlineEntry));
            parts.push(hh, hl);
        }
    }
    return parts;
}

function renderDiagram(s) {
    const img = $("diagram");
    const d = s.diagram;
    const good = s.lastGood;
    $("diagram-tools").hidden = !good;
    if (!good) return;

    img.src = `diagram.svg?rev=${good.revision}`;
    img.hidden = false;
    if (good.kind === "proof") {
        img.alt = `Deployment icon labelled ${good.label}, revision ${good.revision}`;
        $("diagram-note").textContent = `Revision ${good.revision} · proof image labelled "${good.label}"`;
    } else if (d) {
        img.alt = d.alt;
        const p = s.snapshot?.provenance;
        const stale = s.status !== "ready" ? " This image is from before the latest request." : "";
        $("diagram-note").textContent = `Revision ${d.revision}${p ? ` · ${p.release} / ${p.profile}` : ""} · `
            + `${d.visible.nodes} resources, ${d.visible.edges} relationships shown`
            + (d.hidden.nodes ? ` · ${d.hidden.nodes} resources and ${d.hidden.edges} relationships hidden` : "")
            + `.${stale}`;
    }

    const legend = $("legend");
    legend.hidden = !d;
    $("outline-details").hidden = !d;
    if (!d) return;
    legend.replaceChildren(
        ...d.legend.entries.map((x) => listItem(`${LINE_TEXT[x.line]}: ${x.labels.join(", ")}`, `line-${x.line}`)),
        ...(d.legend.hidden ? [listItem(d.legend.hidden)] : []),
    );
    const count = d.outline.groups.reduce((n, g) => n + g.resources.length + g.hooks.length, 0);
    $("outline-summary").textContent = `Outline (${count} resources, same as the image)`;
    $("outline").replaceChildren(...renderOutline(d.outline));
}

// Fit-to-width by default; the button shows the image at its native size in a scrollable frame.
$("zoom").addEventListener("click", () => {
    const native = $("diagram-frame").classList.toggle("native");
    $("zoom").setAttribute("aria-pressed", String(native));
    $("zoom").textContent = native ? "Fit to width" : "Show at native size";
});

function render(s) {
    let text = STATUS_TEXT[s.status] ?? s.status;
    if (s.status === "ready") text = `Ready at revision ${s.revision}.`;
    if (s.status === "failed" && s.snapshot) text += ` The snapshot below is from revision ${s.snapshot.activatedAtRevision}, before the failure.`;
    else if (s.status === "failed" && s.lastGood) text += ` Showing revision ${s.lastGood.revision} from before the failure.`;
    setStatus(s.status, text);

    renderSnapshot(s);
    const errorDiagnostics = s.errorDiagnostics ?? [];
    $("error-diagnostics-section").hidden = !(s.status === "failed" && errorDiagnostics.length);
    $("error-diagnostics").replaceChildren(...errorDiagnostics.map((d) => listItem(describeDiagnostic(d), `sev-${d.severity}`)));

    const error = $("error");
    error.hidden = !s.error;
    error.textContent = s.error ? `${s.error.code}: ${s.error.message}${s.error.hint ? " " + s.error.hint : ""}` : "";

    $("revision").textContent = String(s.revision);
    $("port").textContent = String(s.server.port);
    $("renderer").textContent = s.renderer.ok
        ? `Viz.js ${s.renderer.vizVersion}` + (s.renderer.graphvizVersion ? ` · Graphviz ${s.renderer.graphvizVersion}` : "")
        : "Missing";

    renderDiagram(s);

    const env = $("environment");
    env.replaceChildren(
        fact("Node.js", s.environment.node),
        fact("Platform", s.environment.platform),
        fact("Working directory", s.environment.workingDirectory),
        fact("Copilot SDK path", s.environment.sdkPath),
    );
}

async function poll() {
    try {
        const res = await fetch("state.json", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const state = await res.json();
        if (state.events !== lastEvents) {
            lastEvents = state.events;
            render(state);
        }
    } catch {
        setStatus("disconnected", "Disconnected: this panel's server has stopped. Close and reopen the canvas.");
        return; // stop polling
    }
    setTimeout(poll, POLL_MS);
}

poll();
