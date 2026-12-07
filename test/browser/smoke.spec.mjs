// Smoke test: the real panel in a real browser, driven through the
// test harness exactly as Copilot would drive it. If this fails, the browser
// test setup is broken, not a feature.

import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { openCanvas, removeTempWorkspaces, tempWorkspace } from "./harness-client.mjs";

const PANEL_WIDTH = 420;
const VERSION = JSON.parse(readFileSync(new URL("../../.github/extensions/cloud-architecture-designer/package.json", import.meta.url), "utf8")).version;

const opened = [];
test.afterEach(() => Promise.all(opened.splice(0).map((c) => c.close())));
test.afterAll(() => removeTempWorkspaces());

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
    await expect(page.getByRole("heading", { name: "Cloud Architecture Designer", level: 1 })).toBeVisible();
    // The release from the extension's package.json.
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

test("before npm ci, the panel opens and shows the install command to copy", async ({ page }) => {
    // The clipboard is replaced by a recorder, so the result does not depend on browser permissions.
    await page.addInitScript(() => {
        window.__copied = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__copied.push(text); } } });
    });
    const canvas = await openCanvas({ assets: "missing" });
    opened.push(canvas);
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(canvas.url);

    const command = 'npm ci --prefix "C:\\Example Folder\\cloud-architecture-designer"';
    const setup = page.getByRole("region", { name: "Setup needed" });
    await expect(setup).toBeVisible();
    await expect(setup.getByRole("textbox", { name: "Install command" })).toHaveValue(command);
    await expect(setup).toContainText("Developer: Reload Window");
    // The error line keeps the code and message; the command is shown once, in the setup box.
    await expect(page.locator("#error")).toHaveText("RENDERER_ASSETS_MISSING: Bundled dependencies were not found: @viz-js/viz, yaml.");

    await setup.getByRole("button", { name: "Copy command" }).click();
    await expect(setup.getByRole("status")).toHaveText("Copied.");
    expect(await page.evaluate(() => window.__copied)).toEqual([command]);

    // Copilot gets the same command, and is told to ask the user first.
    const res = await canvas.submit("test/fixtures/rendered/prod/contract.json");
    expect(res.code).toBe("RENDERER_ASSETS_MISSING");
    expect(res.hint).toContain(command);
    expect(res.hint).toMatch(/only if they agree/);
});

test("before npm ci in a folder a shell could misread, the panel shows the folder instead of a command", async ({ page }) => {
    await page.addInitScript(() => {
        window.__copied = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__copied.push(text); } } });
    });
    const canvas = await openCanvas({ assets: "missing-odd-path" });
    opened.push(canvas);
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(canvas.url);

    const folder = String.raw`C:\Users\Ana$(calc)\cloud-architecture-designer`;
    const setup = page.getByRole("region", { name: "Setup needed" });
    await expect(setup.getByRole("textbox", { name: "Extension folder" })).toHaveValue(folder);
    await expect(setup).toContainText("npm ci");
    await expect(setup.getByRole("button", { name: "Copy command" })).toHaveCount(0);
    await setup.getByRole("button", { name: "Copy folder path" }).click();
    expect(await page.evaluate(() => window.__copied)).toEqual([folder]);

    // Copilot is told the same, and gets no command to run.
    const res = await canvas.submit("test/fixtures/rendered/prod/contract.json");
    expect(res.hint).toContain(folder);
    expect(res.hint).not.toContain("--prefix");
});

test("a view file of another release and profile is reported, and the diagram is still shown", async ({ page }) => {
    const ws = tempWorkspace({
        "docs/diagrams/checkout-prod.view.yaml": readFileSync(new URL("../fixtures/views/wrong-owner.view.yaml", import.meta.url)),
    });
    const canvas = await openCanvas({ workspace: ws });
    opened.push(canvas);
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(canvas.url);
    expect((await canvas.submit("r/prod/contract.json")).ok).toBe(true);

    await expect(page.locator("#outline-count")).toHaveText("5 resources, the same as the image.");
    const saved = page.getByRole("region", { name: "Saved view" });
    await expect(saved).toContainText("belongs to release other, profile prod");
    await expect(saved).toContainText("publishing and saving this diagram are refused");
});

test("with the libraries installed, the setup box stays hidden", async ({ page }) => {
    await open(page);
    await expect(page.locator("#status")).toHaveText("Waiting for a render.");
    await expect(page.locator("#setup")).toBeHidden();
});
