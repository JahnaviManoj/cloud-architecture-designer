// Submission ingestion: contract path in, retained snapshot out.
//
//   1. resolve contractPath inside the workspace and read it (64 KiB ceiling)
//   2. validate the contract strictly
//   3. resolve manifestPath relative to the contract's directory, read it once (10 MiB ceiling)
//   4. verify SHA-256 over those exact bytes, before any parsing
//   5. parse and project the same bytes in a worker (15 s ceiling)
//   6. derive relationships (graph.mjs) under an opaque render ID, and assign receivedAt
//
// The caller (CanvasInstance) lays out the diagram next and installs the
// snapshot only if that succeeds too.
//
// The snapshot holds only the sanitized projection, so the contract and
// manifest files may be deleted after a successful submission.

import { createHash, randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { CodedError, WorkerJobs } from "./worker-jobs.mjs";
import { parseContract } from "./contract.mjs";
import { displayPath, readWorkspaceFile, realWorkspaceRoot, resolveRelative } from "./paths.mjs";
import { DEFAULT_PARSE_LIMITS } from "./manifests.mjs";
import { SCOPE_MAP_VERSION } from "./kubernetes.mjs";
import { DEFAULT_MAX_EDGES, buildEdges } from "./graph.mjs";
import { MAX_RETAINED_DIAGNOSTICS, boundDiagnostics, sortDiagnostics } from "./diagnostics.mjs";

export const DEFAULT_LIMITS = Object.freeze({
    contractBytes: 64 * 1024,
    manifestBytes: 10 * 1024 * 1024,
    parseTimeoutMs: 15_000,
    ...DEFAULT_PARSE_LIMITS,
    maxEdges: DEFAULT_MAX_EDGES,
});

const PARSE_WORKER_URL = new URL("./parse-worker.mjs", import.meta.url);

/** Manifest parse jobs on one worker per canvas instance. */
export class ParseJobs extends WorkerJobs {
    constructor({ timeoutMs = DEFAULT_LIMITS.parseTimeoutMs, workerUrl = PARSE_WORKER_URL } = {}) {
        super({
            workerUrl,
            timeoutMs,
            timeoutCode: "LIMIT_EXCEEDED",
            timeoutMessage: (ms) => `Parsing the manifest took longer than ${ms} ms and was stopped.`,
            crashCode: "YAML_PARSE_FAILED",
            label: "parse",
            resourceLimits: { maxOldGenerationSizeMb: 768 },
        });
    }

    /** Transfers the bytes to the worker; `bytes` is unusable afterwards. */
    parse(bytes, options) {
        const owned = new Uint8Array(bytes); // a private copy whose buffer can be transferred
        return this.run({ bytes: owned.buffer, options }, [owned.buffer]);
    }
}

/** Validates the action input shape: exactly { contractPath: string }. */
export function validateSubmitInput(input) {
    const value = input ?? {};
    if (typeof value !== "object" || Array.isArray(value)) {
        throw new CodedError("INVALID_INPUT", "Input must be an object with one property, contractPath.");
    }
    const unexpected = Object.keys(value).filter((k) => k !== "contractPath");
    if (unexpected.length) {
        throw new CodedError("INVALID_INPUT", `Unexpected properties: ${unexpected.slice(0, 5).join(", ")}. Only contractPath is accepted.`);
    }
    if (typeof value.contractPath !== "string") {
        throw new CodedError("INVALID_INPUT", "contractPath is required and must be a string.");
    }
    return value.contractPath;
}

export const newRenderId = () => "r-" + randomBytes(8).toString("hex");

/**
 * Reads, verifies and parses one submission. Throws CodedError on failure.
 * @returns {Promise<object>} the snapshot to retain
 */
export async function ingestSubmission({
    workspaceRoot,
    input,
    parseJobs,
    limits = DEFAULT_LIMITS,
    now = () => new Date(),
    makeRenderId = newRenderId,
}) {
    const contractPath = validateSubmitInput(input);
    const root = realWorkspaceRoot(workspaceRoot);

    const contractAbs = resolveRelative(root, root, contractPath, "contractPath");
    const contractFile = readWorkspaceFile(root, contractAbs, { maxBytes: limits.contractBytes, field: "contractPath" });
    const contract = parseContract(contractFile.buffer);

    const manifestAbs = resolveRelative(root, dirname(contractFile.realPath), contract.manifestPath, "manifestPath");
    const manifestFile = readWorkspaceFile(root, manifestAbs, { maxBytes: limits.manifestBytes, field: "manifestPath" });
    const manifestBytes = manifestFile.buffer.length;
    const actual = createHash("sha256").update(manifestFile.buffer).digest("hex");
    if (actual !== contract.manifestSha256) {
        throw new CodedError("MANIFEST_DIGEST_MISMATCH",
            `The manifest's SHA-256 is ${actual}, but the contract says ${contract.manifestSha256}. No snapshot was installed.`, {
                hint: "Compute the digest over the exact manifest bytes after Helm finishes, then write the contract last.",
            });
    }

    const parsed = await parseJobs.parse(manifestFile.buffer, {
        defaultNamespace: contract.provenance.namespace,
        maxDocuments: limits.maxDocuments,
        maxAliasCount: limits.maxAliasCount,
        maxResources: limits.maxResources,
    });

    const renderId = makeRenderId();
    const graph = buildEdges({ renderId, provenance: contract.provenance, resources: parsed.resources }, { maxEdges: limits.maxEdges });
    if (graph.fatal) throw new CodedError(graph.fatal.code, graph.fatal.message);

    const diagnostics = sortDiagnostics([...parsed.diagnostics, ...graph.diagnostics]);
    return {
        renderId,
        receivedAt: now().toISOString(),
        manifestSha256: actual,
        manifestBytes,
        documents: parsed.documents,
        contractPath: displayPath(root, contractAbs),
        provenance: contract.provenance,
        scopeMapVersion: SCOPE_MAP_VERSION,
        resources: parsed.resources,
        edges: graph.edges,
        diagnostics: diagnostics.slice(0, MAX_RETAINED_DIAGNOSTICS),
        diagnosticsRetainedTruncated: diagnostics.length > MAX_RETAINED_DIAGNOSTICS,
        counts: countsOf(parsed.resources, graph.edges),
    };
}

function countsOf(resources, edges) {
    const byKind = {};
    for (const r of resources) byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
    return {
        nodes: resources.length,
        edges: edges.length,
        byKind: Object.fromEntries(Object.entries(byKind).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    };
}

/** Compact metadata about a snapshot, safe to show in the panel and return to the agent. */
export function snapshotSummary(snapshot) {
    return {
        renderId: snapshot.renderId,
        receivedAt: snapshot.receivedAt,
        manifestSha256: snapshot.manifestSha256,
        manifestBytes: snapshot.manifestBytes,
        provenance: snapshot.provenance,
        counts: snapshot.counts,
    };
}

export const MAX_SUBMIT_RESPONSE_BYTES = 4096;
const MAX_INLINE_KINDS = 20;

/** The bounded fields an action response carries for a successful submission. */
export function submissionResponseFields(snapshot) {
    const kinds = Object.entries(snapshot.counts.byKind);
    return {
        renderId: snapshot.renderId,
        profile: snapshot.provenance.profile,
        release: snapshot.provenance.release,
        manifestSha256: snapshot.manifestSha256,
        receivedAt: snapshot.receivedAt,
        counts: {
            nodes: snapshot.counts.nodes,
            edges: snapshot.counts.edges,
            byKind: Object.fromEntries(kinds.slice(0, MAX_INLINE_KINDS)),
            ...(kinds.length > MAX_INLINE_KINDS ? { otherKinds: kinds.length - MAX_INLINE_KINDS } : {}),
        },
        ...boundDiagnostics(snapshot.diagnostics),
    };
}

/**
 * Drops inline diagnostics from the end until the serialized response fits,
 * marking the list truncated. diagnosticCount still reports the full total.
 */
export function fitResponse(response, maxBytes = MAX_SUBMIT_RESPONSE_BYTES) {
    const out = { ...response, diagnostics: [...(response.diagnostics ?? [])] };
    while (Buffer.byteLength(JSON.stringify(out)) > maxBytes && out.diagnostics.length) {
        out.diagnostics.pop();
        out.diagnosticsTruncated = true;
    }
    return out;
}
