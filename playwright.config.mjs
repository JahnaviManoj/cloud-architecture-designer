// Playwright: browser checks of the real canvas panel.
//
//   npm run test:browser:install   once: download Playwright's pinned Chromium and WebKit
//   npm run test:browser           run every test/browser/*.spec.mjs in both browsers
//
// Browsers: Playwright's own pinned builds, not the system browser, so a
// browser update cannot change results. Chromium is the engine VS Code uses;
// WebKit catches code that only works in one engine. No screenshot
// comparisons: tests check what a user can read and do.
//
// webServer starts scripts/harness.mjs, the test-only stand-in for the
// Copilot host, and waits for its readiness URL. Tests open canvas instances
// and call actions through it (test/browser/harness-client.mjs).

import { defineConfig } from "@playwright/test";
import { randomBytes } from "node:crypto";

// Set once in the runner; worker processes inherit these values.
process.env.HC_HARNESS_PORT ??= "47990";
process.env.HC_HARNESS_TOKEN ??= randomBytes(24).toString("hex");
process.env.HC_HARNESS_URL ??= `http://127.0.0.1:${process.env.HC_HARNESS_PORT}`;

export default defineConfig({
    testDir: "test/browser",
    testMatch: /.*\.spec\.mjs$/,
    outputDir: "test-results/playwright",
    // In CI: annotations on the run page, and stop after 5 failures instead of letting every test time out.
    reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
    maxFailures: process.env.CI ? 5 : 0,
    forbidOnly: Boolean(process.env.CI),
    // One harness serves every test, so tests run one at a time.
    fullyParallel: false,
    workers: 1,
    timeout: 60_000,
    use: {
        headless: true,
        trace: "retain-on-failure",
    },
    projects: [
        { name: "chromium", use: { browserName: "chromium" } },
        { name: "webkit", use: { browserName: "webkit" } },
    ],
    webServer: {
        command: "node scripts/harness.mjs",
        url: `${process.env.HC_HARNESS_URL}/ready`,
        reuseExistingServer: false,
        timeout: 30_000,
        stdout: "ignore",
        stderr: "pipe",
        env: { HC_HARNESS_PORT: process.env.HC_HARNESS_PORT, HC_HARNESS_TOKEN: process.env.HC_HARNESS_TOKEN },
    },
});
