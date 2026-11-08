#!/usr/bin/env node
// Derives negative and edge-case submissions from prod/manifests.yaml.
// No Helm needed. Usage: node <fixture-folder>/tools/make-variants.mjs
//
// Manifest edits are plain text edits on Helm's "---" document boundaries,
// so everything except the targeted bytes stays identical to prod.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "variants");
const prodManifest = readFileSync(join(root, "prod", "manifests.yaml"), "utf8");
const prodContract = JSON.parse(readFileSync(join(root, "prod", "contract.json"), "utf8"));
const sha = (s) => createHash("sha256").update(s).digest("hex");

// Helm separates documents with "---\n" lines; keep separators intact.
const docs = prodManifest.split(/(?=^---\n)/m);
const findDoc = (kind, name) => {
  const i = docs.findIndex((d) => new RegExp(`^kind: ${kind}$`, "m").test(d) && new RegExp(`^  name: "?${name}"?$`, "m").test(d));
  if (i < 0) throw new Error(`no ${kind}/${name} in prod manifest`);
  return i;
};

function contract(profile, manifestPath, manifestSha256, extra = {}) {
  return { ...prodContract, manifestPath, manifestSha256, provenance: { ...prodContract.provenance, profile }, ...extra };
}
function write(name, files) {
  const dir = join(out, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, body] of Object.entries(files)) {
    writeFileSync(join(dir, file), typeof body === "string" ? body : JSON.stringify(body, null, 2) + "\n");
  }
}

rmSync(out, { recursive: true, force: true });

// 1. Broken selector: harbor-core Service selects component=core-wrong.
{
  const d = [...docs];
  const i = findDoc("Service", "harbor-core");
  const before = d[i];
  d[i] = d[i].replace(/(selector:\n(?:    .*\n)*?    component: )core\n/, "$1core-wrong\n");
  if (d[i] === before) throw new Error("selector edit did not apply");
  const m = d.join("");
  write("broken-selector", { "manifests.yaml": m, "contract.json": contract("prod-broken-selector", "manifests.yaml", sha(m)) });
}

// 2. Missing Secret: drop Secret/harbor-registry-htpasswd (still referenced by harbor-registry).
{
  const d = [...docs];
  d.splice(findDoc("Secret", "harbor-registry-htpasswd"), 1);
  const m = d.join("");
  write("missing-secret", { "manifests.yaml": m, "contract.json": contract("prod-missing-secret", "manifests.yaml", sha(m)) });
}

// 3. Duplicate object identity: Service/harbor-portal appears twice.
{
  const d = [...docs];
  const i = findDoc("Service", "harbor-portal");
  d.splice(i + 1, 0, d[i]);
  const m = d.join("");
  write("duplicate-object", { "manifests.yaml": m, "contract.json": contract("prod-duplicate-object", "manifests.yaml", sha(m)) });
}

// 4. Malformed YAML (digest is correct, so failure must come from the parser).
//    The broken document carries a sentinel: it must not be echoed in errors.
{
  const m = prodManifest + `---
apiVersion: v1
kind: ConfigMap
metadata:
  name: broken
data:
  key: "SENTINEL-malformed-yaml-payload
  other: [unclosed
`;
  write("malformed-yaml", { "manifests.yaml": m, "contract.json": contract("prod-malformed", "manifests.yaml", sha(m)) });
}

// 4b. Null volume source: reproduces the upstream chart quirk where core's
//     "ca-download" volume renders as `secret:` with no body (YAML null).
{
  const d = [...docs];
  const i = findDoc("Deployment", "harbor-core");
  const before = d[i];
  d[i] = d[i].replace(/(      - name: ca-download\n        secret:\n)          secretName: [^\n]*\n/, "$1");
  if (d[i] === before) throw new Error("ca-download edit did not apply");
  const m = d.join("");
  write("null-secret-volume", { "manifests.yaml": m, "contract.json": contract("prod-null-secret", "manifests.yaml", sha(m)) });
}

// 4c. Duplicate YAML mapping key: reproduces the upstream chart quirk where
//     metrics.serviceMonitor.additionalLabels contains "release", which the
//     template appends after the chart's own labels.release. Lenient parsers
//     keep the last value; the spec requires rejecting duplicate keys.
{
  const d = [...docs];
  const i = findDoc("ServiceMonitor", "harbor");
  const before = d[i];
  d[i] = d[i].replace(/(    app\.kubernetes\.io\/version: [^\n]*\n)(?:    prometheus: kube-prometheus\n)?/, "$1    release: kube-prometheus\n");
  if (d[i] === before) throw new Error("ServiceMonitor label edit did not apply");
  const m = d.join("");
  write("duplicate-yaml-key", { "manifests.yaml": m, "contract.json": contract("prod-duplicate-yaml-key", "manifests.yaml", sha(m)) });
}

// The remaining variants reuse prod's manifest via a path relative to the contract's directory.
const prodRel = "../../prod/manifests.yaml";
const prodSha = sha(prodManifest);

// 5. Digest mismatch: valid manifest, wrong digest.
write("digest-mismatch", { "contract.json": contract("prod-digest-mismatch", prodRel, "0".repeat(64)) });

// 6. Valid cross-directory reference (should SUCCEED and equal prod semantically).
write("relative-manifest-path", { "contract.json": contract("prod-relative-path", prodRel, prodSha) });

// 7. Unknown top-level field.
write("unknown-field", { "contract.json": contract("prod-unknown-field", prodRel, prodSha, { outputPath: "docs/diagrams/x.svg" }) });

// 8. Unknown provenance field.
{
  const c = contract("prod-unknown-prov", prodRel, prodSha);
  c.provenance.command = "helm template harbor . | sh";
  write("unknown-provenance-field", { "contract.json": c });
}

// 9. Invalid profile ID (uppercase, underscore).
write("bad-profile-id", { "contract.json": contract("Prod_1", prodRel, prodSha) });

// 10. Absolute manifest path.
write("absolute-manifest-path", { "contract.json": contract("prod-absolute", "/etc/passwd", prodSha) });

// 11. Manifest path escaping the workspace.
write("escaping-manifest-path", {
  "contract.json": contract("prod-escape", "../".repeat(12) + "outside-workspace.yaml", prodSha),
});

// 12. Manifest file does not exist.
write("missing-manifest", { "contract.json": contract("prod-missing-file", "does-not-exist.yaml", prodSha) });

// 13. Wrong schema version.
write("wrong-schema-version", { "contract.json": { ...contract("prod-schema-2", prodRel, prodSha), schemaVersion: 2 } });

// 14. Duplicate JSON key (hand-written: JSON.stringify cannot produce one).
{
  const c = JSON.stringify(contract("prod-dup-key", prodRel, prodSha), null, 2);
  write("duplicate-json-key", {
    "contract.json": c.replace(`"manifestPath": "${prodRel}",`, `"manifestPath": "${prodRel}",\n  "manifestPath": "../../staging/manifests.yaml",`) + "\n",
  });
}

// 15. Bad timestamp and bad mode.
{
  const c = contract("prod-bad-meta", prodRel, prodSha);
  c.provenance.generatedAt = "yesterday";
  c.provenance.mode = "server";
  write("bad-provenance-values", { "contract.json": c });
}

console.log("variants written to", out);
