// Runs the full test suite with an empty PATH, so Helm (and Python, Graphviz
// and every other tool) is unreachable. Sets HELM_ARCH_EXPECT_NO_HELM=1, which
// turns on the test that asserts `helm` cannot be started.
//
//   npm run test:no-helm

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const emptyBin = mkdtempSync(join(tmpdir(), "helm-arch-empty-path-"));

// Windows environment keys are case-insensitive: drop every spelling of PATH.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
env.PATH = emptyBin;
env.HELM_ARCH_EXPECT_NO_HELM = "1";

try {
    const r = spawnSync(process.execPath, ["--test", "test/**/*.test.mjs"], { cwd: ROOT, env, stdio: "inherit" });
    process.exitCode = r.status ?? 1;
} finally {
    rmSync(emptyBin, { recursive: true, force: true });
}
