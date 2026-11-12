// Stage 5 tests: the release archive format and the invariants the package
// depends on. Building and clean-installing the real package is
// `npm run package` and `npm run package:verify`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertSafeName, readZip, writeZip } from "../scripts/zip.mjs";
import { createCanvasOptions } from "../.github/extensions/helm-architecture/lib/canvas.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, ".github", "extensions", "helm-architecture");

test("zip round trip: names, bytes and order; the same input gives the same archive", () => {
    const entries = [
        { name: "b/second.txt", data: Buffer.from("second\n") },
        { name: "a/first.json", data: Buffer.from(JSON.stringify({ x: 1 })) },
        { name: "a/empty", data: Buffer.alloc(0) },
        { name: "a/ünïcode.md", data: Buffer.from("text ".repeat(1000)) },
    ];
    const zip = writeZip(entries);
    assert.ok(writeZip([...entries].reverse()).equals(zip), "deterministic regardless of input order");
    const back = readZip(zip);
    assert.deepEqual(back.map((e) => e.name), ["a/empty", "a/first.json", "a/ünïcode.md", "b/second.txt"]);
    for (const e of entries) assert.ok(back.find((b) => b.name === e.name).data.equals(e.data), e.name);
});

test("zip refuses unsafe names when writing and reading", () => {
    for (const name of ["/abs", "C:/x", "a\\b", "../up", "a/../b", "a//b", "./a", "a/", "", "nul\0"]) {
        assert.throws(() => assertSafeName(name), /Unsafe/, JSON.stringify(name));
        assert.throws(() => writeZip([{ name, data: Buffer.from("x") }]), JSON.stringify(name));
    }
    // A crafted archive whose entry name climbs out is rejected on read.
    const zip = writeZip([{ name: "aa/evil.txt", data: Buffer.from("x") }]);
    const crafted = Buffer.from(zip.toString("latin1").replaceAll("aa/evil.txt", "../evil.txt"), "latin1");
    assert.throws(() => readZip(crafted), /Unsafe/);
});

test("zip detects corruption and duplicate entries", () => {
    const zip = writeZip([{ name: "f.txt", data: Buffer.from("hello world, hello world") }]);
    const flipped = Buffer.from(zip);
    flipped[40] ^= 0xff; // inside the compressed data
    assert.throws(() => readZip(flipped));
    assert.throws(() => readZip(zip.subarray(0, zip.length - 30)), /end-of-central-directory/);
    const twice = writeZip([{ name: "A.txt", data: Buffer.from("1") }, { name: "a.txt", data: Buffer.from("2") }]);
    assert.throws(() => readZip(twice), /Duplicate/);
});

test("release invariants: exact dependency pins, matching lockfile, version, and no development files", () => {
    const pkg = JSON.parse(readFileSync(join(EXT, "package.json"), "utf8"));
    const lock = JSON.parse(readFileSync(join(EXT, "package-lock.json"), "utf8"));
    assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
    assert.equal(lock.version, pkg.version);
    assert.equal(lock.packages[""].version, pkg.version);
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@viz-js/viz", "yaml"]);
    for (const [name, version] of Object.entries(pkg.dependencies)) {
        assert.match(version, /^\d+\.\d+\.\d+$/, `${name} is pinned exactly`);
        assert.equal(lock.packages[`node_modules/${name}`].version, version);
        assert.match(lock.packages[`node_modules/${name}`].integrity, /^sha512-/);
    }
    assert.ok(!pkg.devDependencies, "the extension has no development dependencies");

    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        if (e.name === "node_modules") return [];
        return e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)];
    });
    const files = walk(EXT).map((f) => f.slice(EXT.length + 1).replaceAll("\\", "/"));
    assert.deepEqual(files.filter((f) => /\.(test|spec)\.m?js$/.test(f)), []);
    for (const f of ["INSTALL.md", "AGENT-INSTRUCTIONS.md", "extension.mjs", "assets/icons/LICENSE-kubernetes-community.txt"]) {
        assert.ok(files.includes(f), `${f} ships with the extension`);
    }
});

test("C2-1: this repository has no .github/copilot-instructions.md", () => {
    assert.ok(!existsSync(join(ROOT, ".github", "copilot-instructions.md")));
});

test("C2-2: the shipped instructions are the only copy and installing never edits the user's instructions file", () => {
    const agent = readFileSync(join(EXT, "AGENT-INSTRUCTIONS.md"), "utf8");
    assert.doesNotMatch(agent, /copilot-instructions/);
    assert.doesNotMatch(agent, /test\/fixtures/, "nothing that only makes sense in this repository");
    assert.match(agent, /## Finding the chart/);
    const install = readFileSync(join(EXT, "INSTALL.md"), "utf8");
    const paragraphs = install.split(/\r?\n\s*\r?\n/).filter((p) => p.includes("copilot-instructions"));
    assert.ok(paragraphs.length > 0, "INSTALL.md says the user's instructions file is left alone");
    for (const p of paragraphs) {
        assert.doesNotMatch(p, /copy|paste/i, `no instruction to copy into the user's instructions file: ${p}`);
        assert.match(p, /left alone/);
    }
});

test("C2-3: the canvas and submit_manifests descriptions point to AGENT-INSTRUCTIONS.md, which exists there", async () => {
    const pointer = ".github/extensions/helm-architecture/AGENT-INSTRUCTIONS.md";
    assert.ok(existsSync(join(ROOT, ...pointer.split("/"))), "the pointer is not dead");
    const c = createCanvasOptions();
    try {
        assert.ok(c.options.description.includes(`Full workflow: ${pointer}.`), "canvas description");
        const submit = c.options.actions.find((a) => a.name === "submit_manifests");
        assert.ok(submit.description.endsWith(`Full workflow: ${pointer}.`), "submit_manifests description");
    } finally {
        await c.closeAll();
    }
});

test("C2-4: every registered action is named in AGENT-INSTRUCTIONS.md", async () => {
    const agent = readFileSync(join(EXT, "AGENT-INSTRUCTIONS.md"), "utf8");
    const c = createCanvasOptions();
    try {
        assert.ok(c.options.actions.length >= 5);
        for (const a of c.options.actions) assert.ok(agent.includes(`\`${a.name}\``), `${a.name} is documented`);
    } finally {
        await c.closeAll();
    }
});

test("CI's Playwright image matches the pinned @playwright/test version", () => {
    const pinned = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).devDependencies["@playwright/test"];
    const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
    const tags = [...ci.matchAll(/mcr\.microsoft\.com\/playwright:v([0-9.]+)-/g)].map((m) => m[1]);
    assert.deepEqual(tags, [pinned], "bump the container tag together with @playwright/test");
    assert.doesNotMatch(ci, /@v[1-4]\b/, "no actions on the retired Node 20 runtime");
});

test("the extension entry imports only the host SDK and the canvas module", () => {
    const entry = readFileSync(join(EXT, "extension.mjs"), "utf8");
    const imports = [...entry.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]).sort();
    assert.deepEqual(imports, ["./lib/canvas.mjs", "@github/copilot-sdk/extension"]);
    assert.doesNotMatch(entry, /console\.log|process\.stdout/, "stdout belongs to the SDK's JSON-RPC connection");
});

test("C1-9: nothing shipped in the extension mentions a manifest digest", () => {
    const files = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === "node_modules") continue;
            const path = join(dir, entry.name);
            if (entry.isDirectory()) walk(path);
            else files.push(path);
        }
    };
    walk(EXT);
    assert.ok(files.some((f) => f.endsWith("contract.mjs")) && files.some((f) => f.endsWith("AGENT-INSTRUCTIONS.md")), "the search covers code and documents");
    for (const file of files) {
        const text = readFileSync(file, "utf8");
        for (const pattern of [/manifestSha256/, /MANIFEST_DIGEST_MISMATCH/, /manifest digest/i]) {
            assert.doesNotMatch(text, pattern, `${file.slice(EXT.length + 1)} mentions ${pattern}`);
        }
    }
});
