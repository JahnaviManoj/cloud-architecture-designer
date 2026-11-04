// Visual checks for stage 2: the standalone SVG and the real panel.
// The canvas instance runs inside this test process, through the same code
// the extension uses; the browser only loads what the instance serves.

import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCanvasOptions } from "../../.github/extensions/helm-architecture/lib/canvas.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = join(ROOT, "test-results", "stage2");
const PANEL_WIDTH = 420;

let canvas;
let nextId = 1;
test.beforeAll(() => {
    canvas = createCanvasOptions();
});
test.afterAll(() => canvas.closeAll());

async function openWith(...fixtures) {
    const instanceId = `visual-${nextId++}`;
    const { url } = await canvas.options.open({ instanceId, session: { workingDirectory: ROOT } });
    const instance = await canvas.instances.get(instanceId);
    for (const f of fixtures) {
        const res = await instance.ingest({ contractPath: `test/fixtures/${f}/contract.json` });
        expect(res.ok, JSON.stringify(res)).toBe(true);
    }
    return { url, instance };
}

/** Displayed size of the image content (without the card's padding and border) relative to its natural size. */
const scaleOf = (page) => page.$eval("#diagram", (img) => {
    const cs = getComputedStyle(img);
    const chrome = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"].reduce((n, k) => n + parseFloat(cs[k]), 0);
    return (img.getBoundingClientRect().width - chrome) / img.naturalWidth;
});

async function waitForDiagram(page, revision) {
    await expect(page.locator("#diagram-note")).toContainText(`Revision ${revision}`);
    await page.waitForFunction(() => {
        const img = document.getElementById("diagram");
        return img && !img.hidden && img.complete && img.naturalWidth > 0;
    });
}

test("standalone prod SVG displays offline at native scale with every icon resolved", async ({ browser }) => {
    const { instance } = await openWith("rendered/prod");
    mkdirSync(OUT, { recursive: true });
    const file = join(OUT, "prod.svg");
    writeFileSync(file, instance.svg);
    // For the manual Markdown check: open this in a Markdown preview (or push it to GitHub).
    writeFileSync(join(OUT, "preview.md"), "# Checkout prod architecture\n\n![Checkout prod architecture](./prod.svg)\n");

    const context = await browser.newContext({ offline: true, viewport: { width: 800, height: 1000 } });
    const page = await context.newPage();
    const requests = [];
    page.on("request", (r) => requests.push(r.url()));
    await page.goto(pathToFileURL(file).href);

    const uses = await page.$$eval("use", (els) => els.map((u) => {
        const box = u.getBBox();
        return { href: u.getAttribute("href"), w: box.width, h: box.height, target: !!document.querySelector(u.getAttribute("href")) };
    }));
    expect(uses.length).toBe(5);
    for (const u of uses) {
        expect(u.target, `${u.href} resolves`).toBe(true);
        expect(u.w, `${u.href} draws`).toBeGreaterThan(0);
    }
    expect(requests.every((u) => u.startsWith("file:")), `only the file itself was requested: ${requests.join(", ")}`).toBe(true);

    // Shown through <img>, as GitHub Markdown does: image documents cannot fetch anything themselves.
    writeFileSync(join(OUT, "prod.html"),
        '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff"><img id="d" src="prod.svg" alt="prod"></body>');
    await page.goto(pathToFileURL(join(OUT, "prod.html")).href);
    await page.waitForFunction(() => document.getElementById("d").complete && document.getElementById("d").naturalWidth > 0);
    expect(requests.every((u) => u.startsWith("file:"))).toBe(true);
    await expect(page.locator("#d")).toHaveScreenshot("prod-standalone.png");
    await context.close();
});

for (const colorScheme of ["light", "dark"]) {
    test(`panel at ${PANEL_WIDTH} px (${colorScheme}): the prod diagram is readable at fit-to-width`, async ({ browser }) => {
        const { url } = await openWith("rendered/prod");
        const context = await browser.newContext({ colorScheme, viewport: { width: PANEL_WIDTH, height: 1100 } });
        const page = await context.newPage();
        await page.goto(url);
        await waitForDiagram(page, 1);

        const shown = await page.$eval("#diagram", (img) => img.getBoundingClientRect().width);
        const frame = await page.$eval("#diagram-frame", (f) => f.getBoundingClientRect().width);
        expect(shown).toBeLessThanOrEqual(frame + 0.5);
        // At fit-to-width the image is not shrunk below 90% of native size, so labels keep their native legibility.
        expect(await scaleOf(page)).toBeGreaterThanOrEqual(0.9);
        const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(pageWidth, "no horizontal page scroll").toBeLessThanOrEqual(PANEL_WIDTH);

        await page.locator("#outline-details summary").click();
        const outline = page.locator("#outline");
        for (const text of ["Ingress checkout", "Service checkout", "Deployment checkout", "Secret checkout", "ConfigMap fixture-info"]) {
            await expect(outline).toContainText(text);
        }
        await expect(outline).toContainText("routes to → Service checkout");
        await page.locator("#outline-details summary").click();

        await expect(page.locator("section[aria-labelledby=diagram-heading]")).toHaveScreenshot(`panel-${PANEL_WIDTH}-${colorScheme}.png`);
        await context.close();
    });
}

test("a wide diagram fits the panel width, and native size scrolls inside the frame", async ({ browser }) => {
    const { url } = await openWith("variants/graph");
    const context = await browser.newContext({ viewport: { width: PANEL_WIDTH, height: 900 } });
    const page = await context.newPage();
    await page.goto(url);
    await waitForDiagram(page, 1);

    expect(await scaleOf(page)).toBeLessThan(1);

    await page.locator("#zoom").click();
    await expect(page.locator("#zoom")).toHaveAttribute("aria-pressed", "true");
    expect(await scaleOf(page)).toBeCloseTo(1, 2);
    const scrolls = await page.$eval("#diagram-frame", (f) => f.scrollWidth > f.clientWidth);
    expect(scrolls).toBe(true);
    const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(pageWidth, "the page itself does not scroll sideways").toBeLessThanOrEqual(PANEL_WIDTH);
    await context.close();
});

test("a new submission updates the panel without a reload", async ({ page }) => {
    const { url, instance } = await openWith("rendered/staging");
    let navigations = 0;
    page.on("framenavigated", () => navigations++);
    await page.goto(url);
    await waitForDiagram(page, 1);
    const before = navigations;

    await instance.ingest({ contractPath: "test/fixtures/rendered/prod/contract.json" });
    await waitForDiagram(page, 2);
    await expect(page.locator("#diagram-note")).toContainText("5 resources, 3 relationships");
    expect(navigations).toBe(before);
});
