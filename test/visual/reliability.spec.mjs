// Stage 5 recovery and isolation in a real browser, through the harness:
// two instances, overlapping submissions where the newest one fails, the
// stale image labelled with its revision, publishing blocked, the other
// instance unaffected, recovery, a path escape and the secret sentinel.

import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openCanvas, removeTempWorkspaces, tempWorkspace } from "./harness-client.mjs";

const SENTINELS = [/HELM_ARCH_SENTINEL_9f2c41/, /SEVMTV9BUkNIX1NFTlRJTkVMXzlmMmM0MQ/];
const opened = [];
test.afterAll(async () => {
    await Promise.all(opened.splice(0).map((c) => c.close()));
    removeTempWorkspaces();
});

async function open(ws) {
    const canvas = await openCanvas({ workspace: ws });
    opened.push(canvas);
    return canvas;
}

test("overlapping renders, a failed newest request, recovery, and an unaffected second instance", async ({ browser }) => {
    const ws = tempWorkspace();
    const a = await open(ws);
    const b = await open(ws);
    expect((await a.submit("r/staging/contract.json")).revision).toBe(1);
    expect((await b.submit("r/prod/contract.json")).revision).toBe(1);

    const context = await browser.newContext({ viewport: { width: 420, height: 1400 } });
    const pageA = await context.newPage();
    const pageB = await context.newPage();
    await pageA.goto(a.url);
    await pageB.goto(b.url);
    await expect(pageA.locator("#status")).toHaveText("Ready at revision 1.");
    await expect(pageB.locator("#status")).toHaveText("Ready at revision 1.");

    // Two overlapping submissions to A; the newer one is malformed.
    const [older, newer] = await Promise.all([a.submit("r/prod/contract.json"), a.submit("v/malformed/contract.json")]);
    expect(older.code).toBe("SUPERSEDED");
    expect(newer.code).toBe("YAML_PARSE_FAILED");

    // A: failed, the old image labelled with its revision, publishing and view changes blocked.
    await expect(pageA.locator("#status")).toHaveText(
        "The last request failed. The snapshot below is from revision 1, before the failure.");
    await expect(pageA.locator("#diagram-note")).toContainText("Revision 1 · checkout / staging");
    await expect(pageA.locator("#diagram-note")).toContainText("This image is from before the latest request.");
    await expect(pageA.locator("#error-diagnostics-section")).toBeVisible();
    await expect(pageA.locator("#publish-run")).toBeDisabled();
    await expect(pageA.locator("#view-direction")).toBeDisabled();
    expect((await a.agent("publish_diagram", { expectedRevision: 1 })).code).toBe("NOT_READY");
    expect((await a.agent("set_view", { expectedRevision: 1, changes: { direction: "LR" } })).code).toBe("NOT_READY");

    // B is untouched.
    await expect(pageB.locator("#status")).toHaveText("Ready at revision 1.");
    await expect(pageB.locator("#diagram-note")).toContainText("checkout / prod · 5 resources, 3 relationships");
    await expect(pageB.locator("#publish-run")).toBeEnabled();

    // Recovery: only the new revision can publish.
    const fixed = await a.submit("r/prod/contract.json");
    expect(fixed.revision).toBe(2);
    await expect(pageA.locator("#status")).toHaveText("Ready at revision 2.");
    await expect(pageA.locator("#error-diagnostics-section")).toBeHidden();
    expect((await a.agent("publish_diagram", { expectedRevision: 1 })).code).toBe("STALE_REVISION");
    const pub = await a.agent("publish_diagram", { expectedRevision: 2 });
    expect(pub.ok).toBe(true);
    expect(createHash("sha256").update(readFileSync(join(ws, pub.imagePath))).digest("hex")).toBe(fixed.svgSha256);

    // A path escape is refused and shown, without changing B.
    const escape = await a.submit("v/path-escape/contract.json");
    expect(escape.code).toBe("PATH_OUTSIDE_WORKSPACE");
    await expect(pageA.locator("#error")).toContainText("PATH_OUTSIDE_WORKSPACE");
    await expect(pageB.locator("#status")).toHaveText("Ready at revision 1.");

    for (const page of [pageA, pageB]) {
        const html = await page.content();
        const state = await (await page.request.get(new URL("state.json", page.url()).href)).text();
        for (const s of SENTINELS) {
            expect(html).not.toMatch(s);
            expect(state).not.toMatch(s);
        }
    }

    // Closing A stops its panel; B keeps working.
    await a.close();
    await expect(pageA.locator("#status")).toHaveText(/Disconnected/);
    expect((await b.agent("inspect_graph", { renderId: (await b.submit("r/prod/contract.json")).renderId })).ok).toBe(true);
    await expect(pageB.locator("#status")).toHaveText("Ready at revision 2.");
    await context.close();
});
