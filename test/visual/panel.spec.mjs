// Stage 3 panel checks in a real browser: searchable outline, selection with
// evidence, view controls through the same handlers as Copilot, agent-side
// changes appearing without a reload, keyboard use and the refresh prompt.
// The canvas instance runs in this test process; agent actions go through the
// registered action handlers, exactly as Copilot calls them.

import { test, expect } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvasOptions } from "../../.github/extensions/helm-architecture/lib/canvas.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PANEL_WIDTH = 420;
const SVC = "k8s/core/Service/namespaced/shop/checkout";

let canvas;
let nextId = 1;
test.beforeAll(() => {
    canvas = createCanvasOptions();
});
test.afterAll(() => canvas.closeAll());

/** Opens an instance, submits prod through the registered action and returns an agent-side caller. */
async function openProd() {
    const ctx = { instanceId: `panel-${nextId++}`, session: { workingDirectory: ROOT } };
    const { url } = await canvas.options.open(ctx);
    const agent = (name, input) => canvas.options.actions.find((a) => a.name === name).handler({ ...ctx, input });
    const res = await agent("submit_manifests", { contractPath: "test/fixtures/rendered/prod/contract.json" });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    return { url, agent, renderId: res.renderId };
}

async function load(page, url) {
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    let navigations = 0;
    page.on("framenavigated", () => navigations++);
    await page.goto(url);
    await expect(page.locator("#diagram-note")).toContainText("Revision 1");
    return () => navigations;
}

test("outline search filters resources and reports the count", async ({ page }) => {
    const { url } = await openProd();
    await load(page, url);
    await expect(page.locator("#outline-count")).toHaveText("5 resources, the same as the image.");
    await page.locator("#outline-search").fill("fixture");
    await expect(page.locator("#outline-count")).toHaveText("1 of 5 resources match.");
    await expect(page.locator("#outline button.outline-node")).toHaveText(["ConfigMap fixture-info"]);
    await page.locator("#outline-search").fill("nothing-like-this");
    await expect(page.locator("#outline-count")).toHaveText("0 of 5 resources match.");
    await page.locator("#outline-search").fill("");
    await expect(page.locator("#outline button.outline-node")).toHaveCount(5);
});

test("selecting the Service and its relationship shows the selector, labels and pointers", async ({ page }) => {
    const { url } = await openProd();
    await load(page, url);

    await page.locator("#outline button.outline-node", { hasText: "Service checkout" }).click();
    const selection = page.locator("#selection");
    await expect(selection.locator("h3")).toHaveText("Service checkout");
    await expect(selection).toContainText("Selector (/spec/selector)");
    await expect(selection).toContainText("app = checkout");
    await expect(selection).toContainText("/spec/selector/app");
    await expect(page.locator(`#outline button[data-id="${SVC}"]`)).toHaveAttribute("aria-current", "true");

    await selection.locator("button", { hasText: "selects Pods → Deployment checkout" }).click();
    await expect(selection.locator("h3")).toHaveText("Service checkout selects Pods Deployment checkout");
    await expect(selection).toContainText("not observed traffic");
    await expect(selection).toContainText("selector app = checkout");
    await expect(selection).toContainText("pod label app = checkout");
    await expect(selection).toContainText("/spec/template/metadata/labels/app");

    await page.locator("#clear-selection").click();
    await expect(page.locator("#selection-section")).toBeHidden();
});

test("view controls change the diagram through set_view without a reload", async ({ page }) => {
    const { url } = await openProd();
    const navigations = await load(page, url);
    const before = navigations();
    const src = await page.locator("#diagram").getAttribute("src");

    await page.locator("#view-direction").selectOption("LR");
    await expect(page.locator("#diagram-note")).toContainText("Revision 2");
    await expect(page.locator("#view-message")).toHaveText("View updated: revision 2.");
    expect(await page.locator("#diagram").getAttribute("src")).not.toBe(src);

    await page.locator("#view-kinds input[value=Secret]").check();
    await expect(page.locator("#diagram-note")).toContainText("Revision 3");
    await expect(page.locator("#diagram-note")).toContainText("4 resources, 2 relationships shown · 1 resources and 1 relationships hidden");
    await expect(page.locator("#outline")).not.toContainText("Secret checkout");
    await expect(page.locator("#legend")).toContainText("Hidden: 1 Secret; 1 relationship");
    expect(navigations()).toBe(before);
});

test("a view change from Copilot appears in the panel and its controls", async ({ page }) => {
    const { url, agent } = await openProd();
    const navigations = await load(page, url);
    const before = navigations();

    const res = await agent("set_view", { expectedRevision: 1, changes: { groupBy: "none", direction: "LR" } });
    expect(res.revision).toBe(2);
    await expect(page.locator("#diagram-note")).toContainText("Revision 2");
    await expect(page.locator("#view-group")).toHaveValue("none");
    await expect(page.locator("#view-direction")).toHaveValue("LR");
    await expect(page.locator("#status")).toHaveText("Ready at revision 2.");
    expect(navigations()).toBe(before);
});

test("an inspection by Copilot selects the element in the panel", async ({ page }) => {
    const { url, agent, renderId } = await openProd();
    await load(page, url);
    await agent("inspect_graph", { renderId, id: SVC });
    await expect(page.locator("#selection h3")).toHaveText("Service checkout");
    await expect(page.locator("#selection")).toContainText("/spec/selector/app");
});

test("the outline and controls work from the keyboard", async ({ page }) => {
    const { url } = await openProd();
    await load(page, url);
    const node = page.locator("#outline button.outline-node", { hasText: "Ingress checkout" });
    await node.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#selection h3")).toHaveText("Ingress checkout");
    await expect(page.locator("#selection")).toContainText("/spec/rules/0/http/paths/0/backend/service");

    await page.locator("#view-group").focus();
    await page.keyboard.press("ArrowDown"); // Namespace -> Nothing
    await expect(page.locator("#diagram-note")).toContainText("Revision 2");
});

test("the refresh prompt names the chart, profile and values in order", async ({ page, context }) => {
    const { url } = await openProd();
    await load(page, url);
    await expect(page.locator("#refresh-prompt")).toHaveValue(
        "Re-render the checkout Helm chart at charts/checkout for the prod profile in namespace shop with the values files "
        + "values/common.yaml, values/prod.yaml (in that order), write a fresh submission under .cache/helm-architecture/, "
        + "and submit it to the Helm Architecture canvas.");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
    await page.locator("#copy-prompt").click();
    await expect(page.locator("#copy-message")).toHaveText(/Copied\.|Selected\. Press Ctrl\+C/);
});

for (const colorScheme of ["light", "dark"]) {
    test(`panel controls, outline and selection at ${PANEL_WIDTH} px (${colorScheme})`, async ({ browser }) => {
        const { url } = await openProd();
        const context = await browser.newContext({ colorScheme, viewport: { width: PANEL_WIDTH, height: 1400 } });
        const page = await context.newPage();
        await page.goto(url);
        await expect(page.locator("#diagram-note")).toContainText("Revision 1");
        await page.locator("#outline button", { hasText: "selects Pods → Deployment checkout" }).first().click();
        await expect(page.locator("#selection")).toContainText("/spec/template/metadata/labels/app");
        await page.mouse.move(0, 0); // no hover styling in the screenshots

        const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(pageWidth, "no horizontal page scroll").toBeLessThanOrEqual(PANEL_WIDTH);
        for (const id of ["view-section", "outline-section", "selection-section"]) {
            await expect(page.locator(`#${id}`)).toHaveScreenshot(`panel-${PANEL_WIDTH}-${colorScheme}-${id}.png`);
        }
        await context.close();
    });
}
