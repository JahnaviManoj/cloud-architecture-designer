// The before/after workflow in a real browser.
//   - the "Potentially stale" badge, set by a change request and cleared only by its working-tree render
//   - the captured commit, the automatic comparison and its coverage, under "Checked by the canvas"
//   - Copilot's own reports only under "Reported by Copilot"
//   - an associated baseline kept but not shown, and "Show the request's render again" (keyboard only)
//   - an evicted render: the composer asks for a new selection and refuses to copy or send
// Agent actions go through the test harness exactly as Copilot calls them. Workspaces are
// temporary git repositories holding copies of the rendered fixtures.

import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openCanvas, removeTempWorkspaces, tempWorkspace } from "./harness-client.mjs";

const PANEL_WIDTH = 420;
const PROD_VALUES = ["values/common.yaml", "values/prod.yaml"];
const COVERAGE = "Only resources, relationships, replicas, Service ports, Helm hooks and relationship evidence are compared.";

const opened = [];
test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((c) => c.close()));
    removeTempWorkspaces();
});

function git(ws, ...args) {
    return execFileSync("git", args, { cwd: ws, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A temporary git repository with the fixtures committed. Returns { ws, head }. */
function gitWorkspace() {
    const ws = tempWorkspace();
    git(ws, "init", "-q");
    git(ws, "config", "user.email", "test@example.invalid");
    git(ws, "config", "user.name", "Test");
    git(ws, "config", "commit.gpgsign", "false");
    git(ws, "config", "core.hooksPath", ".no-hooks");
    git(ws, "add", "-A");
    git(ws, "commit", "-q", "-m", "fixtures");
    return { ws, head: git(ws, "rev-parse", "HEAD") };
}

/** Copies fixture `from` to r/<name>/ with changed provenance; values default to prod's. Returns the contract path. */
function variant(ws, from, name, provenance = {}) {
    const dst = join(ws, "r", name);
    mkdirSync(dst, { recursive: true });
    cpSync(join(ws, "r", from, "manifests.yaml"), join(dst, "manifests.yaml"));
    const contract = JSON.parse(readFileSync(join(ws, "r", from, "contract.json"), "utf8"));
    contract.provenance = { ...contract.provenance, values: PROD_VALUES, ...provenance };
    writeFileSync(join(dst, "contract.json"), JSON.stringify(contract, null, 2));
    return `r/${name}/contract.json`;
}

async function stubClipboard(page) {
    await page.addInitScript(() => {
        window.__copied = [];
        Object.defineProperty(navigator, "clipboard", {
            configurable: true, value: { writeText: async (text) => { window.__copied.push(text); } },
        });
    });
}

/** A workspace (a git repository unless git is false) with prod submitted and the panel loaded. */
async function setup(page, { session = "none", git: useGit = true } = {}) {
    const { ws, head } = useGit ? gitWorkspace() : { ws: tempWorkspace(), head: null };
    const canvas = await openCanvas({ workspace: ws, session });
    opened.push(canvas);
    const prod = await canvas.submit("r/prod/contract.json");
    expect(prod.ok, JSON.stringify(prod)).toBe(true);
    await stubClipboard(page);
    await page.setViewportSize({ width: PANEL_WIDTH, height: 1600 });
    await page.goto(canvas.url);
    await expect(page.locator("#outline-count")).toHaveText("5 resources, the same as the image.");
    const state = async () => (await fetch(new URL("state.json", canvas.url))).json();
    const associated = async (path, role) => {
        const { requests } = await state();
        const res = await canvas.agent("submit_manifests", { contractPath: path, requestId: requests.find((r) => r.intent === "change").requestId, role });
        expect(res.ok, JSON.stringify(res)).toBe(true);
        return res;
    };
    return { ws, head, canvas, prod, state, associated };
}

const outline = (page) => page.getByRole("region", { name: "Outline" });
const outlineItem = (page, name) => outline(page).getByRole("button", { name, exact: true });
const composer = (page) => page.getByRole("region", { name: /^(Ask Copilot|Suggest a change|Refresh)$/ });
const requests = (page) => page.getByRole("region", { name: "Requests" });
const checked = (page) => requests(page).getByRole("group", { name: "Checked by the canvas" });
const reported = (page) => requests(page).getByRole("group", { name: "Reported by Copilot" });
const badge = (page) => page.getByRole("region", { name: "Diagram" }).getByText(/^Potentially stale/);

async function select(page, name) {
    await outlineItem(page, name).click();
    await expect(page.getByRole("region", { name: "Selected" }).getByRole("heading", { name, exact: true })).toBeVisible();
}

async function openComposer(page, name, intent = "Ask Copilot", text = "What does this do?") {
    await select(page, name);
    await page.getByRole("button", { name: intent, exact: true }).click();
    await expect(composer(page)).toBeVisible();
    await composer(page).getByRole("textbox").fill(text);
}

/** Suggest a change about `name`, copied to the clipboard. */
async function copyChange(page, name = "Service checkout") {
    await openComposer(page, name, "Suggest a change", "Make this Service select the API.");
    await composer(page).getByRole("button", { name: "Copy request" }).click();
    await expect(requests(page).getByRole("heading", { name: `Suggest a change: ${name}` })).toBeVisible();
}

async function tabTo(page, name) {
    for (let i = 0; i < 120; i++) {
        await page.keyboard.press("Tab");
        const text = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
        if (text === name) return;
    }
    throw new Error(`Tab never reached ${name}`);
}

// --- Stale marker ------------------------------------------------------------

test("the Potentially stale badge appears after Copy and disappears after the working-tree render", async ({ page }) => {
    const { ws, associated } = await setup(page);
    await expect(badge(page)).toBeHidden();
    await copyChange(page);
    await expect(badge(page)).toBeVisible();
    await associated(variant(ws, "prod", "wt"), "working_tree");
    await expect(badge(page)).toBeHidden();
    await expect(checked(page)).toContainText("Working tree received");
});

test("an unrelated render (no requestId) leaves the Potentially stale badge in place", async ({ page }) => {
    const { ws, canvas } = await setup(page);
    await copyChange(page);
    const res = await canvas.submit(variant(ws, "prod", "unrelated"));
    expect(res.ok).toBe(true);
    await expect(page.locator("#status")).toHaveText(`Ready at revision ${res.revision}.`);
    await expect(badge(page)).toBeVisible();
});

// --- Checked by the canvas, reported by Copilot ------------------

test("the request shows the captured commit ID", async ({ page }) => {
    const { head } = await setup(page);
    await copyChange(page);
    await expect(checked(page)).toContainText(`Last commit: ${head.slice(0, 7)}`);
});

test("the automatic comparison appears under Checked by the canvas, with the coverage text", async ({ page }) => {
    const { ws, head, associated } = await setup(page);
    await copyChange(page);
    await associated(variant(ws, "prod-broken-selector", "base", { sourceRevision: head }), "baseline");
    await expect(checked(page)).toContainText(`Baseline received (commit ${head.slice(0, 7)}). Not shown.`);
    await expect(checked(page)).toContainText("The baseline render is supplied by Copilot; the canvas checks its commit ID, not how it was rendered.");
    await associated(variant(ws, "prod", "wt"), "working_tree");
    await expect(checked(page).getByRole("heading", { name: "Last-commit comparison" })).toBeVisible();
    await expect(checked(page)).toContainText("Added relationship: Service checkout selects Pods Deployment checkout");
    await expect(checked(page)).toContainText(COVERAGE);
    await expect(checked(page)).not.toContainText(/identical/i);
});

test("without a captured commit, the panel says the baseline and its revision were not checked", async ({ page }) => {
    const { ws, associated } = await setup(page, { git: false });
    await copyChange(page);
    await associated(variant(ws, "prod-broken-selector", "base", { sourceRevision: "v1.2.0" }), "baseline");
    await expect(checked(page)).toContainText("Baseline received (chosen by Copilot: v1.2.0).");
    await expect(checked(page)).toContainText("The baseline render and its revision are supplied by Copilot; the canvas has not checked them.");
    await expect(checked(page)).not.toContainText("checks its commit ID");
});

test("a Copilot report appears only under Reported by Copilot", async ({ page }) => {
    const { canvas, state } = await setup(page);
    await copyChange(page);
    await expect(reported(page)).toContainText("Nothing reported yet.");
    const { requests: list } = await state();
    const res = await canvas.agent("report_interaction", { requestId: list[0].requestId, status: "finished" });
    expect(res.ok).toBe(true);
    await expect(reported(page)).toContainText("This does not mean the problem is fixed.");
    await expect(checked(page)).not.toContainText("finished");
});

// --- Which diagram is shown ------------------------------------------------------

test("an associated baseline without Secret checkout leaves the diagram and the composer as they were", async ({ page }) => {
    const { ws, head, associated, state } = await setup(page);
    await copyChange(page, "Secret checkout");
    await openComposer(page, "Secret checkout", "Ask Copilot", "Is this mounted?");
    const before = await state();
    await associated(variant(ws, "prod-missing-secret", "base", { sourceRevision: head }), "baseline");
    await expect(checked(page)).toContainText(`Baseline received (commit ${head.slice(0, 7)}). Not shown.`);
    await expect(page.locator("#status")).toHaveText(`Ready at revision ${before.revision}.`);
    await expect(outlineItem(page, "Secret checkout")).toBeVisible();
    await expect(composer(page)).toContainText("About: Secret checkout");
    await expect(composer(page).getByRole("textbox")).toHaveValue("Is this mounted?");
    await expect(composer(page)).not.toContainText("The diagram now shows another render");
});

test("after an unassociated render drops Secret checkout, Show the request's render again brings it back (keyboard only)", async ({ page }) => {
    const { canvas, prod } = await setup(page);
    await openComposer(page, "Secret checkout");
    const other = await canvas.submit("r/prod-missing-secret/contract.json");
    expect(other.ok).toBe(true);
    await expect(page.locator("#status")).toHaveText(`Ready at revision ${other.revision}.`);
    await expect(outlineItem(page, "Secret checkout")).toHaveCount(0);
    await expect(composer(page)).toContainText("About: Secret checkout");
    await expect(composer(page)).toContainText(`The diagram now shows another render. Your request is about Secret checkout in render ${prod.renderId}.`);

    // The note sits above the text box, so Tab starts above it, at the outline search.
    await outline(page).getByRole("searchbox").focus();
    await tabTo(page, "Show the request's render again");
    await page.keyboard.press("Enter");
    await expect(page.locator("#status")).toHaveText(`Ready at revision ${other.revision + 1}.`);
    await expect(outlineItem(page, "Secret checkout")).toBeVisible();
    await expect(page.getByRole("region", { name: "Selected" }).getByRole("heading", { name: "Secret checkout", exact: true })).toBeVisible();
    await expect(composer(page)).not.toContainText("The diagram now shows another render");
    await expect(composer(page).getByRole("textbox")).toHaveValue("What does this do?");
});

test("once the request's render is evicted, the composer asks for a new selection and Copy and Send are disabled", async ({ page }) => {
    const { ws, canvas } = await setup(page, { session: "fake" });
    await openComposer(page, "Service checkout");
    await expect(composer(page).getByRole("button", { name: "Send to Copilot" })).toBeEnabled();
    const filler = variant(ws, "prod", "filler");
    let last;
    for (let i = 0; i < 10; i++) last = await canvas.submit(filler);
    await expect(page.locator("#status")).toHaveText(`Ready at revision ${last.revision}.`);
    await expect(composer(page)).toContainText(/select an item/i);
    await expect(composer(page).getByRole("button", { name: "Copy request" })).toBeDisabled();
    await expect(composer(page).getByRole("button", { name: "Send to Copilot" })).toBeDisabled();
    await expect(composer(page).getByRole("button", { name: "Show the request's render again" })).toBeHidden();
});
