/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Configures the explicitly selected native audio integration suite for MediaKit.
 *
 * Reuses the default browser projects, playground server, timeouts and diagnostics while
 * selecting only native tests. Unlike deterministic audio fixtures, these tests exercise
 * actual Web Audio processing, recorder encoding and microphone monitoring in the browser.
 *
 * Simulated capture devices do not guarantee that the host audio backend is operational.
 * Run npm run test:browser:native on a media-capable host. This command builds the playground
 * before launching Playwright. Unsupported capture scenarios are skipped by the tests.
 */

import { defineConfig } from "@playwright/test";
import config from "./playwright.config.mjs";

export default defineConfig({
  // Inherit the shared configuration rather than duplicating browser and server settings.
  ...config,
  // Select native tests exclusively; the ordinary deterministic suite remains separate.
  testDir: "./tests/browser/native",
  testMatch: "**/*.native.mjs",
  // Keep native failures and reports separate from the default suite's artifacts.
  outputDir: "artifacts/reports/browser-native/results",
  reporter: [["list"], ["html", { open: "never", outputFolder: "artifacts/reports/browser-native/html" }]]
});
