// Stage 16 smoke test: the real panel in a real browser, driven through the
// test harness exactly as Copilot would drive it. If this fails, the browser
// test setup is broken, not a feature.

import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { openCanvas } from "./harness-client.mjs";

const PANEL_WIDTH = 420;
const VERSION = JSON.parse(readFileSync(new URL("../../.github/extensions/helm-architecture/package.json", import.meta.url), "utf8")).version;

const opened = [];
test.afterEach(() => Promise.all(opened.splice(0).map((c) => c.close())));

async function open(page) {
    const canvas = await openCanvas();
    opened.push(canvas);
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(canvas.url);
    return canvas;
}

test("the panel loads and waits for a render", async ({ page }) => {
    await open(page);
    // #status is the panel's role="status" live region.
    await expect(page.locator("#status")).toHaveText("Waiting for a render.");
    await expect(page.getByRole("heading", { name: "Helm Architecture", level: 1 })).toBeVisible();
    // The release from the extension's package.json (stage 21).
    await expect(page.locator("#version")).toHaveText(`Version ${VERSION}`);
});

test("after submitting prod, the outline lists its 5 resources", async ({ page }) => {
    const canvas = await open(page);
    const res = await canvas.submit("test/fixtures/rendered/prod/contract.json");
    expect(res.ok, JSON.stringify(res)).toBe(true);

    // The panel polls, so the outline appears without a reload.
    await expect(page.locator("#outline-count")).toHaveText("5 resources, the same as the image.");
    const outline = page.getByRole("region", { name: "Outline" });
    for (const name of ["Ingress checkout", "Service checkout", "Deployment checkout", "ConfigMap fixture-info", "Secret checkout"]) {
        await expect(outline.getByRole("button", { name, exact: true })).toBeVisible();
    }
});

test("selecting Service checkout shows its selector evidence", async ({ page }) => {
    const canvas = await open(page);
    await canvas.submit("test/fixtures/rendered/prod/contract.json");

    await page.getByRole("region", { name: "Outline" }).getByRole("button", { name: "Service checkout", exact: true }).click();
    const selected = page.getByRole("region", { name: "Selected" });
    await expect(selected.getByRole("heading", { name: "Service checkout" })).toBeVisible();
    await expect(selected).toContainText("/spec/selector/app");
});
