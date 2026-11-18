// Stage 18: the panel's request composer in a real browser.
//   - Ask Copilot / Suggest a change / Refresh on the selected outline item (ASK-1, CHG-1, INT-1)
//   - a frozen target that agent inspections never move (ASK-2, ASK-3)
//   - drafts, search and focus that survive polling and redraws (INT-2, INT-4)
//   - copy to chat, the clipboard fallback and the Continue in Copilot chat notice (ASK-7, CHG-7)
//   - Copilot-reported status labelled as such, stale targets, keyboard-only use
// Agent actions go through the test harness exactly as Copilot calls them.
// The clipboard is replaced by a recorder (or a refusal) before the page loads,
// so results do not depend on the browser's clipboard permissions.

import { test, expect } from "@playwright/test";
import { openCanvas } from "./harness-client.mjs";

const PANEL_WIDTH = 420;
const SVC = "k8s/core/Service/namespaced/shop/checkout";
const DEPLOY = "k8s/apps/Deployment/namespaced/shop/checkout";
const PROD = "test/fixtures/rendered/prod/contract.json";
const COPIED = "Copied. Paste it into Copilot chat. Copying does not mean Copilot received it.";

const opened = [];
test.afterEach(() => Promise.all(opened.splice(0).map((c) => c.close())));

/** Replaces navigator.clipboard.writeText before any panel script runs. */
async function stubClipboard(page, { blocked = false } = {}) {
    await page.addInitScript((refuse) => {
        window.__copied = [];
        const writeText = async (text) => {
            if (refuse) throw new DOMException("Clipboard blocked by the host", "NotAllowedError");
            window.__copied.push(text);
        };
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    }, blocked);
}

/** Opens a canvas, submits prod and loads the panel. */
async function openProd(page, { blocked = false } = {}) {
    const canvas = await openCanvas();
    opened.push(canvas);
    const res = await canvas.submit(PROD);
    expect(res.ok, JSON.stringify(res)).toBe(true);
    await stubClipboard(page, { blocked });
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(canvas.url);
    await expect(page.locator("#outline-count")).toHaveText("5 resources, the same as the image.");
    const state = async () => (await fetch(new URL("state.json", canvas.url))).json();
    return { canvas, renderId: res.renderId, state };
}

const outline = (page) => page.getByRole("region", { name: "Outline" });
const outlineItem = (page, name) => outline(page).getByRole("button", { name, exact: true });
const composer = (page) => page.getByRole("region", { name: /^(Ask Copilot|Suggest a change|Refresh)$/ });
const requestText = (page) => composer(page).getByRole("textbox");
const copyButton = (page) => composer(page).getByRole("button", { name: "Copy request" });

async function select(page, name) {
    await outlineItem(page, name).click();
    await expect(page.getByRole("region", { name: "Selected" }).getByRole("heading", { name, exact: true })).toBeVisible();
}

async function startAsk(page, name = "Service checkout") {
    await select(page, name);
    await page.getByRole("button", { name: "Ask Copilot", exact: true }).click();
    await expect(composer(page)).toBeVisible();
}

/** Presses Tab until the focused element has `name` as its text, or fails after 80 presses. */
async function tabTo(page, name) {
    for (let i = 0; i < 80; i++) {
        await page.keyboard.press("Tab");
        const text = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
        if (text === name) return;
    }
    throw new Error(`Tab never reached ${name}`);
}

// --- Entry points ------------------------------------------------------------------

test("ASK-1: selecting an item offers the three intents and creates no request", async ({ page }) => {
    const { state } = await openProd(page);
    await expect(page.getByRole("button", { name: "Ask Copilot", exact: true })).toBeHidden();
    await select(page, "Service checkout");
    const intents = page.getByRole("group", { name: "Ask Copilot about this item" });
    for (const name of ["Ask Copilot", "Suggest a change", "Refresh"]) {
        await expect(intents.getByRole("button", { name, exact: true })).toBeVisible();
    }
    expect((await state()).requests).toEqual([]);
});

test("ASK-2: the composer names the item it is about and takes the focus", async ({ page }) => {
    await openProd(page);
    await startAsk(page);
    await expect(composer(page)).toContainText("About: Service checkout");
    await expect(requestText(page)).toBeFocused();
    await expect(page.getByLabel("Your question")).toBeVisible();
});

test("ASK-3: an agent inspection moves the selection but never the composer's target", async ({ page }) => {
    const { canvas, renderId } = await openProd(page);
    await startAsk(page);
    await requestText(page).fill("Why doesn't this select any pods?");

    await canvas.agent("inspect_graph", { renderId, id: DEPLOY });
    await expect(outlineItem(page, "Deployment checkout")).toHaveAttribute("aria-current", "true");
    await expect(composer(page)).toContainText("About: Service checkout");
    const retarget = composer(page).getByRole("button", { name: "Use the current selection instead" });
    await expect(retarget).toBeVisible();

    await retarget.click();
    await expect(composer(page)).toContainText("About: Deployment checkout");
    await expect(requestText(page)).toHaveValue("Why doesn't this select any pods?");
    await expect(retarget).toBeHidden();
});

// --- Surviving updates ---------------------------------------------------------------

test("INT-2: text, focus and the search query survive polling and agent view changes", async ({ page }) => {
    const { canvas } = await openProd(page);
    await outline(page).getByRole("searchbox").fill("checkout");
    await startAsk(page);
    await requestText(page).fill("Draft that must survive");
    await requestText(page).press("End");

    // Three polls of state.json, then a redraw caused by the agent.
    for (let i = 0; i < 3; i++) await page.waitForResponse((r) => r.url().endsWith("/state.json"));
    await canvas.agent("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    await expect(page.locator("#diagram-note")).toContainText("Revision 2");

    await expect(requestText(page)).toHaveValue("Draft that must survive");
    await expect(requestText(page)).toBeFocused();
    await expect(outline(page).getByRole("searchbox")).toHaveValue("checkout");
    await expect(composer(page)).toContainText("About: Service checkout");
});

test("INT-2: keyboard focus on an outline item survives a redraw", async ({ page }) => {
    const { canvas } = await openProd(page);
    await outlineItem(page, "Ingress checkout").focus();
    await canvas.agent("set_view", { expectedRevision: 1, changes: { direction: "LR" } });
    await expect(page.locator("#diagram-note")).toContainText("Revision 2");
    await expect(outlineItem(page, "Ingress checkout")).toBeFocused();
});

test("INT-2: on a wide panel a long outline scrolls in its card and keeps its place when an item is selected", async ({ page }) => {
    const canvas = await openCanvas();
    opened.push(canvas);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(canvas.url);
    expect((await canvas.submit("test/fixtures/harbor/prod/contract.json")).ok).toBe(true);
    await expect(page.locator("#outline-count")).toHaveText("35 resources, the same as the image.");

    const box = page.locator("#outline");
    const { client, scroll } = await box.evaluate((e) => ({ client: e.clientHeight, scroll: e.scrollHeight }));
    expect(scroll).toBeGreaterThan(client); // the list is longer than its card, so the card scrolls

    // Selecting redraws the outline; the list must not jump back to the top.
    const item = outlineItem(page, "Ingress harbor-ingress");
    await item.scrollIntoViewIfNeeded();
    const before = await box.evaluate((e) => e.scrollTop);
    expect(before).toBeGreaterThan(0);
    await item.click();
    await expect(page.getByRole("region", { name: "Selected" }).getByRole("heading", { name: "Ingress harbor-ingress", exact: true })).toBeVisible();
    expect(await box.evaluate((e) => e.scrollTop)).toBe(before);
    await expect(item).toBeInViewport();
});

test("INT-4: searching and navigating create no request and leave the image alone", async ({ page }) => {
    const { state } = await openProd(page);
    const before = await state();
    await outline(page).getByRole("searchbox").fill("fixture");
    await outline(page).getByRole("searchbox").fill("");
    await outlineItem(page, "Service checkout").focus();
    const after = await state();
    expect(after.requests).toEqual([]);
    expect(after.revision).toBe(before.revision);
    expect(after.diagram.svgSha256).toBe(before.diagram.svgSha256);
});

// --- Text limit -------------------------------------------------------------------------

test("ASK-4: the counter counts UTF-8 bytes and Copy is refused above 4 KiB", async ({ page }) => {
    await openProd(page);
    await startAsk(page);
    const count = composer(page).locator("#composer-count");
    await requestText(page).fill("日本");
    await expect(count).toHaveText("6 of 4096 bytes");
    await requestText(page).fill("a".repeat(4096));
    await expect(count).toHaveText("4096 of 4096 bytes");
    await expect(copyButton(page)).toBeEnabled();
    await requestText(page).fill("a".repeat(4097));
    await expect(count).toHaveText("4097 of 4096 bytes: 1 byte too long");
    await expect(copyButton(page)).toBeDisabled();
});

// --- Copy to chat --------------------------------------------------------------------------

test("ASK-7: Copy puts the fixed request on the clipboard and says copied, never sent", async ({ page }) => {
    const { state } = await openProd(page);
    await startAsk(page);
    await requestText(page).fill("Why doesn't this select any pods?");
    await copyButton(page).click();

    const requests = page.getByRole("region", { name: "Requests" });
    await expect(requests).toContainText(COPIED);
    const [open] = (await state()).requests;
    expect(open.intent).toBe("ask");
    expect(open.target.label).toBe("Service checkout");

    const copied = await page.evaluate(() => window.__copied);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain(open.requestId);
    expect(copied[0]).toContain("Why doesn't this select any pods?");
    expect(copied[0]).not.toContain("checkout");
    await expect(page.locator("main")).not.toContainText(/\bsent\b/i);
    await expect(composer(page)).toBeHidden();
});

test("ASK-7: when the clipboard is blocked, the request text is shown ready to copy by hand", async ({ page }) => {
    const { state } = await openProd(page, { blocked: true });
    await startAsk(page);
    await requestText(page).fill("Why?");
    await copyButton(page).click();

    const fallback = page.getByLabel(/Copying is blocked here/);
    await expect(fallback).toBeVisible();
    const [open] = (await state()).requests;
    await expect(fallback).toHaveValue(new RegExp(open.requestId));
    await expect(fallback).toHaveValue(/Why\?$/);
    await expect(fallback).toBeFocused();
});

test("CHG-7: the Continue in Copilot chat notice can be dismissed without closing the request", async ({ page }) => {
    const { state } = await openProd(page);
    await select(page, "Service checkout");
    await page.getByRole("button", { name: "Suggest a change", exact: true }).click();
    await expect(page.getByLabel("The change you want")).toBeFocused();
    await requestText(page).fill("Select the checkout workload.");
    await copyButton(page).click();

    const notice = page.getByRole("region", { name: "Continue in Copilot chat" });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Copilot answers in chat, not in this panel.");
    await notice.getByRole("button", { name: "Dismiss notice" }).click();
    await expect(notice).toBeHidden();
    expect((await state()).requests).toHaveLength(1);
});

test("dismissing a request closes it on the server", async ({ page }) => {
    const { state } = await openProd(page);
    await startAsk(page);
    await requestText(page).fill("x");
    await copyButton(page).click();
    const requests = page.getByRole("region", { name: "Requests" });
    await requests.getByRole("button", { name: "Dismiss request" }).click();
    await expect(requests).toBeHidden();
    expect((await state()).requests).toEqual([]);
});

test("INT-3: a second change request waits until the first is dismissed", async ({ page }) => {
    await openProd(page);
    await select(page, "Service checkout");
    await page.getByRole("button", { name: "Suggest a change", exact: true }).click();
    await requestText(page).fill("first");
    await copyButton(page).click();
    // Wait for the copy to finish, as a person would; the race itself is covered by the next test.
    await expect(page.getByRole("region", { name: "Requests" }).getByRole("heading", { name: "Suggest a change: Service checkout" })).toBeVisible();
    await page.getByRole("button", { name: "Suggest a change", exact: true }).click();
    await requestText(page).fill("second");
    await expect(composer(page)).toContainText("A change request is already open.");
    await expect(copyButton(page)).toBeDisabled();
});

test("a composer opened while a copy is still in flight is not closed when the copy finishes", async ({ page }) => {
    await openProd(page);
    // Hold create_request until the second composer is open, so the race happens every run.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/actions/create_request", async (route) => {
        await held;
        await route.continue();
    });
    await select(page, "Service checkout");
    await page.getByRole("button", { name: "Suggest a change", exact: true }).click();
    await requestText(page).fill("first");
    await copyButton(page).click();
    await page.getByRole("button", { name: "Ask Copilot", exact: true }).click();
    await requestText(page).fill("second");
    release();

    // The first request is created and copied ...
    await expect(page.getByRole("region", { name: "Requests" }).getByRole("heading", { name: "Suggest a change: Service checkout" })).toBeVisible();
    expect(await page.evaluate(() => window.__copied)).toEqual([expect.stringContaining("first")]);
    // ... and the composer the user opened afterwards stays open, with their text and the focus.
    await expect(page.getByRole("region", { name: "Ask Copilot" })).toBeVisible();
    await expect(requestText(page)).toHaveValue("second");
    await expect(requestText(page)).toBeFocused();
});

test("a status reported by Copilot is labelled as Copilot's report", async ({ page }) => {
    const { canvas, state } = await openProd(page);
    await startAsk(page);
    await requestText(page).fill("x");
    await copyButton(page).click();
    const [open] = (await state()).requests;
    await canvas.agent("report_interaction", { requestId: open.requestId, status: "user_input_required" });
    const requests = page.getByRole("region", { name: "Requests" });
    await expect(requests).toContainText("Reported by Copilot: it needs your answer in chat.");
    await canvas.agent("report_interaction", { requestId: open.requestId, status: "finished" });
    await expect(requests).toContainText("Reported by Copilot: it finished its turn. This does not mean the problem is fixed.");
});

// --- Stale targets ---------------------------------------------------------------------------

test("a composer whose render was evicted cannot be copied and offers retarget or cancel", async ({ page }) => {
    const { canvas } = await openProd(page);
    await startAsk(page);
    await requestText(page).fill("Still about the old render");
    for (let i = 0; i < 10; i++) expect((await canvas.submit(PROD)).ok).toBe(true);

    await expect(composer(page)).toContainText("The diagram this was about is no longer kept");
    await expect(copyButton(page)).toBeDisabled();
    await expect(requestText(page)).toHaveValue("Still about the old render");
    await composer(page).getByRole("button", { name: "Cancel" }).click();
    await expect(composer(page)).toBeHidden();
});

// --- Keyboard and accessibility --------------------------------------------------------------

test("keyboard only: select, ask, type, copy; Escape closes a composer", async ({ page }) => {
    await openProd(page);
    await outline(page).getByRole("searchbox").focus();
    await tabTo(page, "Service checkout");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "Selected" }).getByRole("heading", { name: "Service checkout" })).toBeVisible();

    await tabTo(page, "Ask Copilot");
    await page.keyboard.press("Enter");
    await expect(requestText(page)).toBeFocused();
    await page.keyboard.type("Typed without a mouse");
    await tabTo(page, "Copy request");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "Requests" })).toContainText(COPIED);

    await page.getByRole("button", { name: "Refresh", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(requestText(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(composer(page)).toBeHidden();
});

test("accessibility: the composer has a labelled text box and live status messages", async ({ page }) => {
    await openProd(page);
    await startAsk(page);
    await expect(requestText(page)).toHaveAccessibleName("Your question");
    await expect(requestText(page)).toHaveAccessibleDescription(/of 4096 bytes/);
    await expect(composer(page).locator("[aria-live]").first()).toBeAttached();
});
