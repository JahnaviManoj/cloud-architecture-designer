// Stage 4 panel checks in a real browser: the Compare and Publish sections.
// Each test uses a temporary workspace with copies of the rendered fixtures,
// so publishing never touches this repository's docs/.

import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvasOptions } from "../../.github/extensions/helm-architecture/lib/canvas.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PANEL_WIDTH = 420;
const START = "<!-- helm-architecture:checkout-prod:start -->";
const END = "<!-- helm-architecture:checkout-prod:end -->";

let canvas;
const temps = [];
let nextId = 1;
test.beforeAll(() => {
    canvas = createCanvasOptions();
});
test.afterAll(async () => {
    await canvas.closeAll();
    for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** Temporary workspace with r/<case>/ fixtures and a docs page; submits staging then prod. */
async function openStagingThenProd() {
    const ws = realpathSync.native(mkdtempSync(join(tmpdir(), "helm-arch-pw4-")));
    temps.push(ws);
    cpSync(join(ROOT, "test", "fixtures", "rendered"), join(ws, "r"), { recursive: true });
    mkdirSync(join(ws, "docs"));
    writeFileSync(join(ws, "docs", "architecture.md"), `# Docs\n\nBefore.\n\n${START}\n_Not published yet._\n${END}\n\nAfter.\n`);
    const ctx = { instanceId: `pw4-${nextId++}`, session: { workingDirectory: ws } };
    const { url } = await canvas.options.open(ctx);
    const agent = (name, input) => canvas.options.actions.find((a) => a.name === name).handler({ ...ctx, input });
    const staging = await agent("submit_manifests", { contractPath: "r/staging/contract.json" });
    const prod = await agent("submit_manifests", { contractPath: "r/prod/contract.json" });
    expect(prod.ok).toBe(true);
    return { ws, url, agent, staging, prod };
}

async function load(page, url, revision = 2) {
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(url);
    await expect(page.locator("#diagram-note")).toContainText(`Revision ${revision}`);
}

test("Compare defaults to the previous and active snapshots and shows the staging → prod diff", async ({ page }) => {
    const { url, staging, prod } = await openStagingThenProd();
    await load(page, url);
    await expect(page.locator("#compare-base")).toHaveValue(staging.renderId);
    await expect(page.locator("#compare-target")).toHaveValue(prod.renderId);
    await expect(page.locator("#compare-target option:checked")).toContainText("checkout / prod");
    await expect(page.locator("#compare-target option:checked")).toContainText("(active)");

    await page.locator("#compare-run").click();
    await expect(page.locator("#compare-message")).toHaveText("3 changes.");
    const result = page.locator("#comparison");
    await expect(result.locator("h3")).toHaveText(`checkout / staging (${staging.renderId}) → checkout / prod (${prod.renderId})`);
    await expect(result).toContainText("Resources: 1 added, 0 removed, 1 changed. Relationships: 1 added, 0 removed, 0 with changed evidence.");
    await expect(result.locator("li")).toHaveText([
        "Deployment checkout: replicas 1 → 3",
        "Added Ingress checkout",
        "Added relationship: Ingress checkout routes to Service checkout",
    ]);
    // Read-only: the diagram stays at its revision.
    await expect(page.locator("#status")).toHaveText("Ready at revision 2.");

    // Same snapshot on both sides.
    await page.locator("#compare-base").selectOption(prod.renderId);
    await page.locator("#compare-run").click();
    await expect(page.locator("#comparison")).toContainText("No differences in the compared fields.");
});

test("Publish writes the shown image and updates the marked docs section", async ({ page }) => {
    const { ws, url, prod } = await openStagingThenProd();
    await load(page, url);
    await expect(page.locator("#publish-target")).toHaveAttribute("placeholder", "docs/diagrams/checkout-prod.svg");
    await expect(page.locator("#publish-run")).toHaveText("Publish revision 2");

    await page.locator("#publish-docs").check();
    await page.locator("#publish-run").click();
    await expect(page.locator("#publish-message")).toHaveText("Wrote docs/diagrams/checkout-prod.svg from revision 2.");
    await expect(page.locator("#publish-facts")).toContainText("updated");
    await expect(page.locator("#publish-markdown")).toHaveValue("![Checkout prod architecture](./diagrams/checkout-prod.svg)");
    const file = readFileSync(join(ws, "docs", "diagrams", "checkout-prod.svg"));
    expect(createHash("sha256").update(file).digest("hex")).toBe(prod.svgSha256);
    expect(readFileSync(join(ws, "docs", "architecture.md"), "utf8")).toBe(
        `# Docs\n\nBefore.\n\n${START}\n![Checkout prod architecture](./diagrams/checkout-prod.svg)\n${END}\n\nAfter.\n`);

    // Publishing again changes nothing; a bad target is refused with its reason.
    await page.locator("#publish-run").click();
    await expect(page.locator("#publish-facts")).toContainText("unchanged");
    await page.locator("#publish-target").fill("../outside.svg");
    await page.locator("#publish-run").click();
    await expect(page.locator("#publish-message")).toContainText("INVALID_INPUT");
});

test("Publish is disabled while the last submission has failed", async ({ page }) => {
    const { ws, url, agent } = await openStagingThenProd();
    cpSync(join(ROOT, "test", "fixtures", "variants", "malformed"), join(ws, "r", "malformed"), { recursive: true });
    await load(page, url);
    await agent("submit_manifests", { contractPath: "r/malformed/contract.json" });
    await expect(page.locator("#status")).toContainText("The last request failed.");
    await expect(page.locator("#publish-run")).toBeDisabled();
    await expect(page.locator("#publish-message")).toHaveText("Publishing is possible once a submission is ready.");
});

for (const colorScheme of ["light", "dark"]) {
    test(`Compare and Publish at ${PANEL_WIDTH} px (${colorScheme})`, async ({ browser }) => {
        const { url } = await openStagingThenProd();
        const context = await browser.newContext({ colorScheme, viewport: { width: PANEL_WIDTH, height: 1600 } });
        const page = await context.newPage();
        await page.goto(url);
        await expect(page.locator("#diagram-note")).toContainText("Revision 2");
        await page.locator("#publish-docs").check();
        await page.locator("#publish-run").click();
        await expect(page.locator("#publish-facts")).toContainText("updated");
        await page.locator("#compare-run").click();
        await expect(page.locator("#compare-message")).toHaveText("3 changes.");
        await page.mouse.move(0, 0);

        const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(pageWidth, "no horizontal page scroll").toBeLessThanOrEqual(PANEL_WIDTH);
        // Render IDs and receipt times differ per run, so they are masked. The SHA-256 is stable
        // (the same snapshot and view give the same bytes), so it stays visible.
        await expect(page.locator("#publish-section")).toHaveScreenshot(`panel-${PANEL_WIDTH}-${colorScheme}-publish-section.png`);
        await expect(page.locator("#compare-section")).toHaveScreenshot(`panel-${PANEL_WIDTH}-${colorScheme}-compare-section.png`, {
            mask: [page.locator("#compare-base"), page.locator("#compare-target"), page.locator("#comparison h3")],
        });
        await context.close();
    });
}
