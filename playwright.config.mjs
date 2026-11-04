// Playwright: visual checks of the real panel and the standalone SVG.
//
//   npm run test:visual            compare against the accepted screenshots
//   npm run test:visual:update     accept new screenshots after an intended change (review them first)
//
// Uses the installed Microsoft Edge (channel "msedge"), so no browser download
// is needed. Chromium and WebKit runs are added in stage 5. Screenshots depend
// on the platform's fonts, so each platform keeps its own reference images.

import { defineConfig } from "@playwright/test";

export default defineConfig({
    testDir: "test/visual",
    testMatch: /.*\.spec\.mjs$/,
    outputDir: "test-results/playwright",
    snapshotPathTemplate: "test/visual/screenshots/{arg}-{platform}{ext}",
    reporter: [["list"]],
    fullyParallel: false,
    workers: 1,
    timeout: 60_000,
    expect: {
        toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: "disabled" },
    },
    use: {
        channel: "msedge",
        headless: true,
        deviceScaleFactor: 1,
        trace: "retain-on-failure",
    },
});
