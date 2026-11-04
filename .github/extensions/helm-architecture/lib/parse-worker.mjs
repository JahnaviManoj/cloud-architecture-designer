// Fixed manifest parse worker. Receives verified manifest bytes (transferred,
// not copied), returns only the sanitized projection. Raw YAML never leaves
// this thread. Protocol: see worker-jobs.mjs.

import { parentPort } from "node:worker_threads";
import { parseManifest } from "./manifests.mjs";

parentPort.on("message", ({ id, payload: { bytes, options } }) => {
    try {
        const result = parseManifest(new Uint8Array(bytes), options);
        parentPort.postMessage({ id, ok: true, result });
    } catch (err) {
        // Only coded failures carry a message; anything else is replaced by a fixed one.
        const coded = typeof err?.code === "string" && Array.isArray(err?.diagnostics);
        parentPort.postMessage({
            id,
            ok: false,
            error: coded
                ? { code: err.code, message: err.message, diagnostics: err.diagnostics }
                : { code: err instanceof RangeError ? "LIMIT_EXCEEDED" : "YAML_PARSE_FAILED",
                    message: err instanceof RangeError
                        ? "The manifest is nested too deeply to process."
                        : "The manifest could not be processed." },
        });
    }
});
