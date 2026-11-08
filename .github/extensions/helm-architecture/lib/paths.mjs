// Workspace-bound file access for submitted contracts and manifests.
//
// Paths arrive as workspace- or contract-relative strings. They are checked
// lexically, then again after resolving symlinks and junctions, and files are
// read once through a single descriptor with a byte ceiling.

import { closeSync, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { CodedError } from "./worker-jobs.mjs";
import { isPrintable, safeText } from "./diagnostics.mjs";

const MAX_PATH_LENGTH = 1024;

/** True when `target` is `root` itself or below it. Both must be absolute and canonical. */
export function isInside(root, target) {
    const rel = relative(root, target);
    if (rel === "") return true;
    // Only a whole ".." segment leaves root; a child named "..data" stays inside.
    // An absolute result means another drive or UNC share on Windows.
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Canonical absolute path of the workspace root. */
export function realWorkspaceRoot(root) {
    if (typeof root !== "string" || !root) {
        throw new CodedError("NO_WORKSPACE", "This canvas instance has no workspace folder.", {
            hint: "Open a folder in VS Code, then reopen the canvas.",
        });
    }
    try {
        return realpathSync.native(resolve(root));
    } catch {
        throw new CodedError("NO_WORKSPACE", "The workspace folder for this canvas instance could not be read.");
    }
}

/**
 * Resolves a relative path below `baseDir` and checks that it stays inside
 * `root` lexically. Accepts "/" and "\" as separators on every platform.
 * Returns an absolute path; the file is not touched.
 */
export function resolveRelative(root, baseDir, value, field) {
    if (typeof value !== "string" || value.length === 0) {
        throw new CodedError("INVALID_INPUT", `${field} must be a non-empty string.`);
    }
    if (value.length > MAX_PATH_LENGTH || !isPrintable(value)) {
        throw new CodedError("INVALID_INPUT", `${field} must be at most ${MAX_PATH_LENGTH} printable characters.`);
    }
    // Absolute POSIX or Windows paths, drive-relative "C:x", UNC and URL-like values.
    if (/^[\\/]/.test(value) || /^[A-Za-z]:/.test(value) || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value) || isAbsolute(value)) {
        throw new CodedError("INVALID_INPUT", `${field} must be relative, not absolute: ${safeText(value)}`, {
            hint: field === "contractPath"
                ? "Pass the contract path relative to the workspace root, e.g. .cache/helm-architecture/<run>/contract.json."
                : "Make manifestPath relative to the contract file's directory, e.g. manifests.yaml.",
        });
    }
    const segments = value.split(/[\\/]+/).filter((s) => s !== "" && s !== ".");
    const target = resolve(baseDir, ...segments);
    if (!isInside(root, target)) {
        throw new CodedError("PATH_OUTSIDE_WORKSPACE", `${field} resolves outside the workspace: ${safeText(value)}`, {
            hint: "Write the contract and manifest inside the workspace, e.g. under .cache/helm-architecture/.",
        });
    }
    return target;
}

/** Workspace-relative display form with forward slashes. */
export function displayPath(root, absolutePath) {
    return relative(root, absolutePath).split(sep).join("/");
}

/**
 * Reads one regular file inside the workspace, at most `maxBytes` bytes.
 * Symlinks and junctions are followed, and the final target must still be
 * inside `root`. Returns the bytes and the canonical path.
 */
export function readWorkspaceFile(root, absolutePath, { maxBytes, field }) {
    const shown = displayPath(root, absolutePath);
    let realPath;
    try {
        realPath = realpathSync.native(absolutePath);
    } catch (err) {
        throw new CodedError("FILE_READ_FAILED", `${field} could not be found: ${safeText(shown)}`, {
            hint: err?.code === "ENOENT" ? "Check the path, and that the file was written before submitting." : undefined,
        });
    }
    if (!isInside(root, realPath)) {
        throw new CodedError("PATH_OUTSIDE_WORKSPACE", `${field} links to a file outside the workspace: ${safeText(shown)}`);
    }

    let fd;
    try {
        fd = openSync(realPath, "r");
    } catch {
        throw new CodedError("FILE_READ_FAILED", `${field} could not be opened: ${safeText(shown)}`);
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) {
            throw new CodedError("FILE_READ_FAILED", `${field} is not a regular file: ${safeText(shown)}`);
        }
        if (stat.size > maxBytes) {
            throw new CodedError("LIMIT_EXCEEDED", `${field} is ${stat.size} bytes; the limit is ${maxBytes} bytes.`);
        }
        // Read through the same descriptor, one byte past the limit to catch growth since fstat.
        const buffer = Buffer.alloc(Math.min(stat.size, maxBytes) + 1);
        let length = 0;
        for (;;) {
            const n = readSync(fd, buffer, length, buffer.length - length, null);
            if (n === 0) break;
            length += n;
            if (length === buffer.length) break;
        }
        if (length > maxBytes) {
            throw new CodedError("LIMIT_EXCEEDED", `${field} is larger than the limit of ${maxBytes} bytes.`);
        }
        if (length !== stat.size) {
            throw new CodedError("FILE_READ_FAILED", `${field} changed while it was being read: ${safeText(shown)}`, {
                hint: "Write each submission to a fresh directory and do not modify it until the action returns.",
            });
        }
        return { buffer: buffer.subarray(0, length), realPath };
    } catch (err) {
        if (err instanceof CodedError) throw err;
        throw new CodedError("FILE_READ_FAILED", `${field} could not be read: ${safeText(shown)}`);
    } finally {
        closeSync(fd);
    }
}
