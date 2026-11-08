#!/usr/bin/env node
// Renders the Harbor fixture profiles with Helm and writes, per profile,
// <profile>/manifests.yaml and <profile>/contract.json (schemaVersion 1).
//
// Usage: node <fixture-folder>/tools/render-fixtures.mjs <path-to-harbor-helm-checkout> [profile...]
//
// This plays the *agent* side of the workflow in Helm-Canvas-Specification-v2.md:
// render -> write manifest -> hash exact bytes -> write contract last (atomic rename).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), ".."); // fixture folder root
const RELEASE = "harbor";
const NAMESPACE = "harbor";

// Order of values files matters: later files override earlier ones.
const PROFILES = {
  "chart-defaults": [],
  staging: ["values/common.yaml", "values/staging.yaml"],
  prod: ["values/common.yaml", "values/prod.yaml"],
  nodeport: ["values/common.yaml", "values/nodeport.yaml"],
  gateway: ["values/common.yaml", "values/gateway.yaml"],
};

const [chartDir, ...only] = process.argv.slice(2);
if (!chartDir) {
  console.error("usage: render-fixtures.mjs <harbor-helm checkout> [profile...]");
  process.exit(2);
}

const helmVersion = execFileSync("helm", ["version", "--template", "{{.Version}}"], { encoding: "utf8" }).trim();
let sourceRevision = null;
try {
  const dirty = execFileSync("git", ["-C", chartDir, "status", "--porcelain"], { encoding: "utf8" }).trim();
  if (!dirty) sourceRevision = execFileSync("git", ["-C", chartDir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
} catch { /* not a git checkout: leave null */ }

for (const [profile, values] of Object.entries(PROFILES)) {
  if (only.length && !only.includes(profile)) continue;
  const outDir = join(here, profile);
  mkdirSync(outDir, { recursive: true });

  const args = ["template", RELEASE, chartDir, "--namespace", NAMESPACE, "--include-crds"];
  for (const v of values) args.push("-f", join(here, v));

  // execFileSync throws on non-zero exit, so partial output is never written.
  const manifest = execFileSync("helm", args, { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 });
  // A chart checked out with git core.autocrlf=true (the Windows default) leaks CRLF
  // into the render, so digests would depend on the machine. Refuse that.
  if (manifest.includes(0x0d)) {
    console.error(`${profile}: rendered output contains CR bytes. Re-clone the chart with:\n` +
      "  git clone --config core.autocrlf=false https://github.com/goharbor/harbor-helm");
    process.exit(1);
  }
  const tmpManifest = join(outDir, "manifests.yaml.tmp");
  writeFileSync(tmpManifest, manifest);
  renameSync(tmpManifest, join(outDir, "manifests.yaml"));

  const contract = {
    schemaVersion: 1,
    manifestPath: "manifests.yaml",
    manifestSha256: createHash("sha256").update(readFileSync(join(outDir, "manifests.yaml"))).digest("hex"),
    provenance: {
      producer: "helm",
      producerVersion: helmVersion,
      chart: "goharbor/harbor-helm",
      release: RELEASE,
      profile,
      namespace: NAMESPACE,
      values, // relative to the fixture folder; informational only
      sourceRevision,
      generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      mode: "client",
    },
  };
  const tmpContract = join(outDir, "contract.json.tmp");
  writeFileSync(tmpContract, JSON.stringify(contract, null, 2) + "\n");
  renameSync(tmpContract, join(outDir, "contract.json"));
  console.log(`${profile}: ${manifest.length} bytes, sha256 ${contract.manifestSha256.slice(0, 12)}…`);
}
