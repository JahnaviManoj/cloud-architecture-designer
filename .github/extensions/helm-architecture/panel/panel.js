// Panel: polls this instance's state and redraws when its event counter moves.
// All URLs are relative, so they stay under this instance's /s/<token>/ path.

const POLL_MS = 700;
const $ = (id) => document.getElementById(id);
let lastEvents = -1;

const STATUS_TEXT = {
    idle: "Waiting for a render.",
    rendering: "Rendering…",
    ready: "Ready.",
    failed: "The last render failed.",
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

function render(s) {
    let text = STATUS_TEXT[s.status] ?? s.status;
    if (s.status === "ready") text = `Ready at revision ${s.revision}.`;
    if (s.status === "failed" && s.lastGood) text += ` Showing revision ${s.lastGood.revision} from before the failure.`;
    setStatus(s.status, text);

    const error = $("error");
    error.hidden = !s.error;
    error.textContent = s.error ? `${s.error.code}: ${s.error.message}${s.error.hint ? " " + s.error.hint : ""}` : "";

    $("revision").textContent = String(s.revision);
    $("port").textContent = String(s.server.port);
    $("renderer").textContent = s.renderer.ok
        ? `Viz.js ${s.renderer.vizVersion}` + (s.renderer.graphvizVersion ? ` · Graphviz ${s.renderer.graphvizVersion}` : "")
        : "Missing";

    const img = $("diagram");
    if (s.lastGood) {
        img.src = `diagram.svg?rev=${s.lastGood.revision}`;
        img.alt = `Deployment icon labelled ${s.lastGood.label}, revision ${s.lastGood.revision}`;
        img.hidden = false;
        $("diagram-note").textContent = `Revision ${s.lastGood.revision} · label "${s.lastGood.label}"`;
    }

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
