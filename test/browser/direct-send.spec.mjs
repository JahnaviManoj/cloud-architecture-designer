// Stage 19: Send to Copilot in a real browser.
//   - no Send button without a session; Copy keeps working (SEC-5)
//   - Queued, then Sent once Copilot picks the message up (ASK-7, D12)
//   - Failed offers Copy and an explicit Send again; an unknown delivery is never resent
//   - Copilot asking for input in chat is shown
// The harness's pretend session (test/fake-session.mjs) stands in for Copilot.

import { test, expect } from "@playwright/test";
import { fakeSession, openCanvas } from "./harness-client.mjs";

const PANEL_WIDTH = 420;
const PROD = "test/fixtures/rendered/prod/contract.json";

const opened = [];
test.beforeEach(() => fakeSession.reset());
test.afterEach(() => Promise.all(opened.splice(0).map((c) => c.close())));

async function openProd(page, { session = "fake" } = {}) {
    const canvas = await openCanvas({ session });
    opened.push(canvas);
    expect((await canvas.submit(PROD)).ok).toBe(true);
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } });
    });
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1400 });
    await page.goto(canvas.url);
    await expect(page.locator("#outline-count")).toHaveText("5 resources, the same as the image.");
    return canvas;
}

const composer = (page) => page.getByRole("region", { name: /^(Ask Copilot|Suggest a change|Refresh)$/ });
const requests = (page) => page.getByRole("region", { name: "Requests" });

async function ask(page, text = "Why doesn't this select any pods?") {
    await page.getByRole("region", { name: "Outline" }).getByRole("button", { name: "Service checkout", exact: true }).click();
    await page.getByRole("button", { name: "Ask Copilot", exact: true }).click();
    await composer(page).getByRole("textbox").fill(text);
}

test("SEC-5: without a Copilot session there is no Send button, and Copy works", async ({ page }) => {
    await openProd(page, { session: "none" });
    await ask(page);
    await expect(composer(page).getByRole("button", { name: "Send to Copilot" })).toBeHidden();
    await composer(page).getByRole("button", { name: "Copy request" }).click();
    await expect(requests(page)).toContainText("Copied.");
    expect((await fakeSession.sent()).sent).toEqual([]);
});

test("D12: Send shows Queued until Copilot picks the message up, then Sent", async ({ page }) => {
    await openProd(page);
    await ask(page);
    await composer(page).getByRole("button", { name: "Send to Copilot" }).click();
    await expect(requests(page)).toContainText("Queued, waiting for Copilot.");
    await expect(page.getByRole("region", { name: "Continue in Copilot chat" })).toBeVisible();

    const { sent, lastMessageId } = await fakeSession.sent();
    expect(sent).toHaveLength(1);
    expect(sent[0].mode).toBe("enqueue");
    expect(sent[0].prompt).toMatch(/request q-[0-9a-f]{16}/);
    expect(sent[0].prompt.endsWith("Why doesn't this select any pods?")).toBe(true);

    await fakeSession.emit("user.message", { messageId: lastMessageId });
    await expect(requests(page)).toContainText("Sent: Copilot picked it up. It answers in chat.");
    await expect(requests(page).getByRole("button", { name: "Send again" })).toBeHidden();
});

test("a refused send says Failed and offers Copy again and Send again", async ({ page }) => {
    await openProd(page);
    await fakeSession.mode("refuse");
    await ask(page);
    await composer(page).getByRole("button", { name: "Send to Copilot" }).click();
    await expect(requests(page)).toContainText("Failed: Copilot did not take the message.");
    await expect(requests(page).getByRole("button", { name: "Copy again" })).toBeVisible();

    await fakeSession.mode("accept");
    await requests(page).getByRole("button", { name: "Send again" }).click();
    await expect(requests(page)).toContainText("Queued, waiting for Copilot.");
    expect((await fakeSession.sent()).sent).toHaveLength(2);
});

test("a busy Copilot that refuses is reported as busy", async ({ page }) => {
    await openProd(page);
    await fakeSession.mode("busy");
    await ask(page);
    await composer(page).getByRole("button", { name: "Send to Copilot" }).click();
    await expect(requests(page)).toContainText("Failed: Copilot is busy and did not take the message.");
});

test("an unconfirmed send says Not sure it arrived and is never sent again", async ({ page }) => {
    await openProd(page);
    await fakeSession.mode("no-id");
    await ask(page);
    await composer(page).getByRole("button", { name: "Send to Copilot" }).click();
    await expect(requests(page)).toContainText("Not sure it arrived");
    await expect(requests(page).getByRole("button", { name: "Send again" })).toBeHidden();
    for (let i = 0; i < 3; i++) await page.waitForResponse((r) => r.url().endsWith("/state.json"));
    expect((await fakeSession.sent()).sent).toHaveLength(1);
});

test("Copilot asking for input during this request is shown in the panel", async ({ page }) => {
    await openProd(page);
    await ask(page);
    await composer(page).getByRole("button", { name: "Send to Copilot" }).click();
    await expect(requests(page)).toContainText("Queued");
    await fakeSession.emit("user.message", { messageId: (await fakeSession.sent()).lastMessageId });
    await fakeSession.emit("user_input.requested", {});
    await expect(requests(page)).toContainText("Copilot needs your input in chat.");
    await fakeSession.emit("session.idle", {});
    await expect(requests(page)).not.toContainText("Copilot needs your input in chat.");
});
