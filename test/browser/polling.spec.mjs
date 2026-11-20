// Stage 23: the panel never draws an older state over a newer one.
//   - a state.json answer that arrives late (after a newer one was drawn) is not drawn
//   - it does not bring back an earlier selection or request status either
//   - after a failed request the panel still redraws the same state once
// A state.json request is held with page.route: its real answer is fetched at once,
// but delivered only when the test says so. Every value the panel shows is recorded
// by a MutationObserver, so a brief wrong redraw is caught even if it is fixed later.

import { test, expect } from "@playwright/test";
import { openCanvas } from "./harness-client.mjs";

const PANEL_WIDTH = 420;
const PROD = "test/fixtures/rendered/prod/contract.json";

const opened = [];
test.afterEach(() => Promise.all(opened.splice(0).map((c) => c.close())));

/** Records what the panel shows each time the page changes: revision, selection, reported status, status line. */
async function recordPanel(page) {
    await page.addInitScript(() => {
        window.__log = [];
        const snap = () => ({
            rev: document.getElementById("revision")?.textContent ?? "",
            sel: document.getElementById("selection-section")?.hidden === false
                ? document.querySelector("#selection h3")?.textContent ?? "" : "",
            rep: document.querySelector("#requests .reported")?.textContent ?? "",
            status: document.getElementById("status")?.textContent ?? "",
        });
        let last = "";
        new MutationObserver(() => {
            const s = snap();
            const key = JSON.stringify(s);
            if (key !== last) {
                last = key;
                window.__log.push(s);
            }
        }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    });
}

/**
 * Routes state.json. Requests pass through until hold() is called; the next one is then held:
 * its real answer is fetched at once (`held` resolves), and delivered after release().
 */
async function stateRoute(page) {
    let armed = null;
    let responses = 0;
    page.on("response", (r) => { if (r.url().endsWith("/state.json")) responses++; });
    await page.route("**/state.json", async (route) => {
        const hold = armed;
        if (!hold) return route.continue();
        armed = null;
        const response = await route.fetch();
        hold.fetched();
        await hold.gate;
        await route.fulfill({ response });
    });
    return {
        responses: () => responses,
        hold() {
            let fetched;
            let release;
            const held = new Promise((r) => { fetched = r; });
            const gate = new Promise((r) => { release = r; });
            armed = { fetched, gate };
            return { held, release };
        },
    };
}

/** Opens a canvas with prod submitted (revision 1) and loads the panel with the recorder and the route. */
async function openProd(page) {
    const canvas = await openCanvas();
    opened.push(canvas);
    const res = await canvas.submit(PROD);
    expect(res.ok, JSON.stringify(res)).toBe(true);
    await recordPanel(page);
    await page.addInitScript(() => {
        const writeText = async () => {};
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    });
    const route = await stateRoute(page);
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(canvas.url);
    await expect(page.locator("#outline-count")).toHaveText("5 resources, the same as the image.");
    const state = async () => (await fetch(new URL("state.json", canvas.url))).json();
    return { canvas, route, state };
}

const outlineItem = (page, name) => page.getByRole("region", { name: "Outline" }).getByRole("button", { name, exact: true });
const log = (page) => page.evaluate(() => window.__log);

/** Delivers the held answer and waits for it and one more state.json answer, which proves it was processed. */
async function deliver(route, release) {
    const before = route.responses();
    release();
    await expect.poll(() => route.responses()).toBeGreaterThanOrEqual(before + 2);
}

function noDisconnect(entries) {
    const bad = entries.filter((e) => e.status.startsWith("Disconnected"));
    expect(bad, "the held answer timed out, so this test no longer checks ordering").toEqual([]);
}

test("an older state answer that arrives late is not drawn", async ({ page }) => {
    const { canvas, route } = await openProd(page);
    await expect(page.locator("#revision")).toHaveText("1");

    // The next poll is held; its answer is revision 1.
    const { held, release } = route.hold();
    await held;
    expect((await canvas.agent("set_view", { expectedRevision: 1, changes: { direction: "LR" } })).ok).toBe(true);
    await outlineItem(page, "Service checkout").click(); // its own refresh is not held
    await expect(page.locator("#revision")).toHaveText("2");

    await deliver(route, release);
    const entries = await log(page);
    noDisconnect(entries);
    const revisions = entries.map((e) => Number(e.rev));
    for (let i = 1; i < revisions.length; i++) {
        expect(revisions[i], `revisions shown: ${revisions.join(", ")}`).toBeGreaterThanOrEqual(revisions[i - 1]);
    }
    await expect(page.locator("#revision")).toHaveText("2");
});

test("an older state answer does not bring back an earlier selection or request status", async ({ page }) => {
    const { canvas, route, state } = await openProd(page);
    // A request created from the panel, then nothing selected.
    await outlineItem(page, "Service checkout").click();
    await page.getByRole("button", { name: "Ask Copilot", exact: true }).click();
    await page.getByRole("region", { name: "Ask Copilot" }).getByRole("textbox").fill("x");
    await page.getByRole("region", { name: "Ask Copilot" }).getByRole("button", { name: "Copy request" }).click();
    const [request] = (await state()).requests;
    expect(request).toBeTruthy();
    await page.locator("#clear-selection").click();
    await expect(page.locator("#selection-section")).toBeHidden();
    await expect(page.getByRole("region", { name: "Requests" })).toContainText("Nothing reported yet.");

    // The next poll is held; its answer has nothing selected and nothing reported.
    const { held, release } = route.hold();
    await held;
    const start = (await log(page)).length;
    expect((await canvas.agent("report_interaction", { requestId: request.requestId, status: "in_progress" })).ok).toBe(true);
    await outlineItem(page, "Deployment checkout").click(); // its own refresh is not held
    const selected = page.getByRole("region", { name: "Selected" });
    await expect(selected.getByRole("heading", { name: "Deployment checkout" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Requests" })).toContainText("Reported by Copilot: it is working on it.");

    await deliver(route, release);
    const entries = (await log(page)).slice(start);
    noDisconnect(entries);
    const sels = entries.map((e) => e.sel);
    const reps = entries.map((e) => e.rep);
    const firstSel = sels.indexOf("Deployment checkout");
    const firstRep = reps.findIndex((r) => r.includes("working on it"));
    expect(firstSel).toBeGreaterThanOrEqual(0);
    expect(firstRep).toBeGreaterThanOrEqual(0);
    expect(sels.slice(firstSel), `selections shown: ${sels.join(" | ")}`).not.toContain("");
    expect(reps.slice(firstRep), `statuses shown: ${reps.join(" | ")}`).not.toContain("");
    expect(new Set(entries.map((e) => e.rev))).toEqual(new Set(["1"]));
});

test("after a failed request the panel redraws the same state", async ({ page }) => {
    const canvas = await openCanvas();
    opened.push(canvas);
    expect((await canvas.submit(PROD)).ok).toBe(true);
    let abortNext = false;
    await page.route("**/state.json", (route) => {
        if (abortNext) {
            abortNext = false;
            return route.abort();
        }
        return route.continue();
    });
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(canvas.url);
    await expect(page.locator("#status")).toHaveText("Ready at revision 1.");

    abortNext = true;
    await expect(page.locator("#status")).toContainText("Disconnected: retrying");
    // Nothing changes on the server: the same state must still be drawn again, which re-enables the controls.
    // (A <fieldset> is checked by its attribute: Playwright's toBeDisabled does not count fieldsets.)
    await expect(page.locator("#status")).toHaveText("Ready at revision 1.");
    await expect(page.locator("#view-controls")).not.toHaveAttribute("disabled");
});
