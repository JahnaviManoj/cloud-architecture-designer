// Stage 8 panel checks in a real browser: the "Saved view" section. Each test
// uses a temporary workspace with a saved view file, so nothing here touches
// this repository's docs/.

import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, openCanvas, removeTempWorkspaces, tempWorkspace } from "./harness-client.mjs";

const PANEL_WIDTH = 420;
const VIEW_FILE = "docs/diagrams/checkout-prod.view.yaml";
const SAVED = readFileSync(join(ROOT, "test", "fixtures", "views", "valid-lr-hidden.view.yaml"));

const opened = [];
test.afterAll(async () => {
    await Promise.all(opened.splice(0).map((c) => c.close()));
    removeTempWorkspaces();
});

/** A workspace whose prod view file hides ConfigMap and Secret, left to right; prod submitted once. */
async function openWithSavedView() {
    const ws = tempWorkspace({ [VIEW_FILE]: SAVED });
    const canvas = await openCanvas({ workspace: ws });
    opened.push(canvas);
    const prod = await canvas.submit("r/prod/contract.json");
    expect(prod.viewSource).toBe("file");
    return { ws, url: canvas.url };
}

test("the saved view is shown on first load; saving and publishing update the status", async ({ page }) => {
    const { url } = await openWithSavedView();
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(url);
    await expect(page.locator("#status")).toHaveText("Ready at revision 1.");

    // Already showing the saved view, and the controls match it.
    await expect(page.locator("#view-direction")).toHaveValue("LR");
    await expect(page.locator('#view-kinds input[value="ConfigMap"]')).toBeChecked();
    await expect(page.locator('#view-kinds input[value="Secret"]')).toBeChecked();
    await expect(page.locator('#view-kinds input[value="Service"]')).not.toBeChecked();
    await expect(page.locator("#diagram-note")).toContainText("3 resources, 2 relationships shown");
    await expect(page.locator("#view-file-path")).toHaveText(VIEW_FILE);
    await expect(page.locator("#view-file-status")).toHaveText("Loaded from this file at revision 1.");
    await expect(page.locator("#view-file-unsaved")).toBeHidden();

    // A view change is not saved by itself.
    await page.locator("#view-direction").selectOption("TB");
    await expect(page.locator("#status")).toHaveText("Ready at revision 2.");
    await expect(page.locator("#view-file-unsaved")).toBeVisible();
    await expect(page.locator("#view-file-unsaved")).toHaveText("The view has changed since then. It is not saved yet.");

    // Keyboard only: reach the button, press it, hear the result.
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    for (let i = 0; i < 80; i++) {
        if (await page.evaluate(() => document.activeElement?.id) === "view-file-save") break;
        await page.keyboard.press("Tab");
    }
    await expect(page.locator("#view-file-save")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#view-file-message")).toHaveText("Saved.");
    await expect(page.locator("#view-file-message")).toHaveAttribute("aria-live", "polite");
    await expect(page.locator("#view-file-unsaved")).toBeHidden();
    await expect(page.locator("#view-file-status")).toHaveText("Saved at revision 2.");

    await page.locator("#view-file-save").click();
    await expect(page.locator("#view-file-message")).toHaveText("Already up to date.");

    await page.locator("#publish-run").click();
    await expect(page.locator("#publish-message")).toHaveText("Wrote docs/diagrams/checkout-prod.svg from revision 2.");
    await expect(page.locator("#view-file-status")).toHaveText("Saved with the published image at revision 2.");
});

test("Save view is disabled while the last submission has failed", async ({ page }) => {
    const ws = tempWorkspace({ [VIEW_FILE]: SAVED });
    const canvas = await openCanvas({ workspace: ws });
    opened.push(canvas);
    await canvas.submit("r/prod/contract.json");
    await canvas.agent("submit_manifests", { contractPath: "v/malformed/contract.json" });
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(canvas.url);
    await expect(page.locator("#status")).toContainText("The last request failed.");
    await expect(page.locator("#view-file-save")).toBeDisabled();
});

for (const colorScheme of ["light", "dark"]) {
    test(`Saved view at ${PANEL_WIDTH} px (${colorScheme})`, async ({ browser }) => {
        const { url } = await openWithSavedView();
        const context = await browser.newContext({ colorScheme, viewport: { width: PANEL_WIDTH, height: 1400 } });
        const page = await context.newPage();
        await page.goto(url);
        await expect(page.locator("#view-file-status")).toHaveText("Loaded from this file at revision 1.");
        await page.locator("#view-direction").selectOption("TB");
        await expect(page.locator("#view-file-unsaved")).toBeVisible();
        await page.mouse.move(0, 0);

        const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(pageWidth, "no horizontal page scroll").toBeLessThanOrEqual(PANEL_WIDTH);
        await expect(page.locator("#view-file-section")).toHaveScreenshot(`panel-${PANEL_WIDTH}-${colorScheme}-view-file-section.png`);
        await context.close();
    });
}
