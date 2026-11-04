// Playwright: browser checks of the real panel and the standalone SVG.
//
//   npm run test:visual            compare against the accepted screenshots
//   npm run test:visual:update     accept new screenshots after an intended change (review them first)
//
// Browsers: Playwright's own pinned Chromium and WebKit builds
// (`npx playwright install chromium webkit`), not the system browser, so a
// browser update cannot change the screenshots. Screenshots depend on the
// browser and the platform's fonts, so each pair keeps its own reference
// images: test/visual/screenshots/<name>-<browser>-<platform>.png.
//
// webServer starts scripts/harness.mjs, the test-only stand-in for the
// Copilot host, and waits for its readiness URL. Tests open canvas instances
// and call actions through it (test/visual/harness-client.mjs).

import { defineConfig } from "@playwright/test";
import { randomBytes } from "node:crypto";

// Set once in the runner; worker processes inherit these values.
process.env.HC_HARNESS_PORT ??= "47990";
process.env.HC_HARNESS_TOKEN ??= randomBytes(24).toString("hex");
process.env.HC_HARNESS_URL ??= `http://127.0.0.1:${process.env.HC_HARNESS_PORT}`;

export default defineConfig({
    testDir: "test/visual",
    testMatch: /.*\.spec\.mjs$/,
    outputDir: "test-results/playwright",
    snapshotPathTemplate: "test/visual/screenshots/{arg}-{projectName}-{platform}{ext}",
    // In CI: annotations on the run page, and stop after 5 failures instead of letting every test time out.
    reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
    maxFailures: process.env.CI ? 5 : 0,
    forbidOnly: Boolean(process.env.CI),
    fullyParallel: false,
    workers: 1,
    timeout: 60_000,
    expect: {
        toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: "disabled" },
    },
    use: {
        headless: true,
        deviceScaleFactor: 1,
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
