// Cancellable jobs on one worker thread. Shared by the layout renderer and the
// manifest parser, so blocking WASM layout or YAML parsing never runs on the
// extension's main thread and a runaway job can be stopped by terminating the
// worker.
//
// Worker protocol: the worker receives { id, payload } and replies with
// { id, ok: true, result } or { id, ok: false, error: { code, message, diagnostics? } }.

import { Worker } from "node:worker_threads";

export const ASSETS_HINT = "Run `npm ci` in .github/extensions/helm-architecture, then reload extensions.";

/** An error with a stable, machine-readable code and an optional safe diagnostic list. */
export class CodedError extends Error {
    constructor(code, message, { hint, diagnostics } = {}) {
        super(message);
        this.code = code;
        if (hint) this.hint = hint;
        if (diagnostics) this.diagnostics = diagnostics;
    }
}

/**
 * One worker per owner. Jobs share the worker; a timeout or dispose terminates
 * it, fails the jobs in flight and lets the next job start a fresh worker.
 *
 * Every job remembers the worker it was posted to. A worker's message, error
 * and exit events settle only that worker's jobs, so a retired worker that
 * finishes terminating late can never fail jobs running on its replacement.
 */
export class WorkerJobs {
    #worker = null;
    #pending = new Map();
    #nextId = 1;
    #disposed = false;
    #options;

    /**
     * @param {object} options
     * @param {URL} options.workerUrl
     * @param {number} options.timeoutMs
     * @param {string} options.timeoutCode   code for a job that exceeds timeoutMs
     * @param {(ms: number) => string} options.timeoutMessage
     * @param {string} options.crashCode     code when the worker fails or exits unexpectedly
     * @param {string} options.label         used in safe messages, e.g. "render" or "parse"
     * @param {object} [options.resourceLimits] passed to the Worker constructor
     */
    constructor(options) {
        this.#options = options;
    }

    get activeJobs() {
        return this.#pending.size;
    }

    get workerRunning() {
        return this.#worker !== null;
    }

    run(payload, transferList = []) {
        if (this.#disposed) return Promise.reject(new CodedError("CANCELLED", "The canvas instance was closed."));
        const worker = this.#ensureWorker();
        const id = this.#nextId++;
        const { timeoutMs, timeoutCode, timeoutMessage } = this.#options;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                // The worker is stuck: everything on it fails, and the next job gets a fresh one.
                this.#failAll(new CodedError(timeoutCode, timeoutMessage(timeoutMs)), worker);
                this.#stopWorker(worker);
            }, timeoutMs);
            this.#pending.set(id, { resolve, reject, timer, worker });
            worker.postMessage({ id, payload }, transferList);
        });
    }

    async dispose() {
        this.#disposed = true;
        this.#failAll(new CodedError("CANCELLED", "The canvas instance was closed."));
        await this.#stopWorker(this.#worker);
    }

    #ensureWorker() {
        if (this.#worker) return this.#worker;
        const { workerUrl, crashCode, label, resourceLimits } = this.#options;
        const worker = new Worker(workerUrl, resourceLimits ? { resourceLimits } : undefined);
        worker.on("message", ({ id, ok, result, error }) => {
            const job = this.#pending.get(id);
            if (!job || job.worker !== worker) return;
            this.#pending.delete(id);
            clearTimeout(job.timer);
            if (ok) job.resolve(result);
            else job.reject(new CodedError(
                error?.code ?? crashCode,
                error?.message ?? `The ${label} worker reported an unknown failure.`,
                { diagnostics: error?.diagnostics },
            ));
        });
        worker.on("error", (err) => {
            let failure;
            if (err?.code === "ERR_MODULE_NOT_FOUND") {
                failure = new CodedError("RENDERER_ASSETS_MISSING", `A bundled dependency of the ${label} worker could not be loaded.`, { hint: ASSETS_HINT });
            } else if (err?.code === "ERR_WORKER_OUT_OF_MEMORY") {
                failure = new CodedError("LIMIT_EXCEEDED", `The ${label} job ran out of its memory allowance and was stopped.`);
            } else {
                failure = new CodedError(crashCode, `The ${label} worker stopped unexpectedly.`);
            }
            this.#failAll(failure, worker);
            if (this.#worker === worker) this.#worker = null;
        });
        worker.on("exit", () => {
            if (this.#worker === worker) this.#worker = null;
            this.#failAll(new CodedError(crashCode, `The ${label} worker exited.`), worker);
        });
        this.#worker = worker;
        return worker;
    }

    /** Rejects the jobs posted to `worker`, or every job when no worker is given. */
    #failAll(error, worker) {
        for (const [id, job] of this.#pending) {
            if (worker && job.worker !== worker) continue;
            this.#pending.delete(id);
            clearTimeout(job.timer);
            job.reject(error);
        }
    }

    /** Terminates `worker`; the next job starts a fresh one if it was the current worker. */
    async #stopWorker(worker) {
        if (!worker) return;
        if (this.#worker === worker) this.#worker = null;
        await worker.terminate();
    }
}
