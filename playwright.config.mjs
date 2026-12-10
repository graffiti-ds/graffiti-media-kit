/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Configures cross-browser integration tests against the assembled MediaKit playground.
 *
 * The default suite runs in Chromium, Firefox and WebKit. Deterministic audio fixtures
 * exercise the application's media integration without requiring a working host audio
 * backend. Simulated camera and microphone devices are enabled where the browser supports
 * them, but physical hardware and operating system dialogs are not verified by this suite.
 *
 * The playground must be built before running Playwright. The npm test:browser command
 * performs this build automatically. The native audio suite inherits this configuration
 * through playwright.native.config.mjs and requires a functioning native media environment.
 */

import { defineConfig, devices } from "@playwright/test";

/** Dedicated HTTP port for the browser test server. */
const port = 4174;
/** Local playground URL, including the GitHub Pages deployment prefix. */
const url = `http://127.0.0.1:${port}/graffiti-media-kit/`;

export default defineConfig({
  // Keep the default suite independent of the explicitly selected native audio tests.
  testDir: "./tests/browser/deterministic",
  testMatch: "**/*.spec.mjs",
  // Bound each test and give asynchronous UI assertions their own shorter deadline.
  timeout: 45_000,
  expect: { timeout: 10_000 },

  // Use one worker across all browser projects to minimize interference between media sessions.
  fullyParallel: false,
  workers: 1,

  // Expose failures immediately and prevent accidentally committed test.only() calls in CI.
  retries: 0,
  forbidOnly: !!process.env.CI,

  // Keep browser test artifacts and reports separate from build output.
  outputDir: "artifacts/reports/browser/results",
  reporter: [["list"], ["html", { open: "never", outputFolder: "artifacts/reports/browser/html" }]],

  // Retain diagnostic artifacts only on failure and allow tests to inspect generated downloads.
  use: {
    baseURL: url,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    acceptDownloads: true
  },

  // Serve the assembled site under its deployment prefix. Never reuse an existing server,
  // since it might expose a different build or base path. Playwright owns the server lifecycle.
  webServer: {
    command: "node scripts/playground/serve.mjs",
    env: { PORT: String(port), PLAYGROUND_BASE_PATH: "/graffiti-media-kit/" },
    url,
    reuseExistingServer: false,
    timeout: 20_000
  },

  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],

        // Simulate camera and microphone devices and bypass interactive permission prompts.
        // This does not replace the browser's native audio processing or encoding backend.
        launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] }
      }
    },
    {
      name: "firefox",
      use: {
        ...devices["Desktop Firefox"],

        // Simulate capture devices and bypass permission prompts using Firefox preferences.
        // Native audio processing still depends on the underlying host audio environment.
        launchOptions: {
          firefoxUserPrefs: { "media.navigator.streams.fake": true, "media.navigator.permission.disabled": true }
        }
      }
    },

    // WebKit has no portable fake microphone configuration here. Individual native capture
    // tests skip unsupported scenarios; deterministic integration remains available.
    { name: "webkit", use: { ...devices["Desktop Safari"] } }
  ]
});
