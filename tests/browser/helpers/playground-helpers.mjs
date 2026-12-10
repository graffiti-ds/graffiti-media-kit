/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Common playground setup, cleanup and browser error assertions. */
import { test, expect } from "@playwright/test";

/** Register the error checks for each spec file, even when this module is cached. */
export function installPlaygroundChecks() {
  // Collect uncaught browser errors and failed playground resource requests.
  test.beforeEach(async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400 && response.url().includes("/graffiti-media-kit/"))
        errors.push(`${response.status()} ${response.url()}`);
    });
    page.errors = errors;
  });

  test.afterEach(async ({ page }) => {
    expect(page.errors).toEqual([]);
  });
}

/**
 * Navigates to the configured playground base URL and verifies passive initialization before a test
 * interacts with media controls.
 *
 * @param {import("@playwright/test").Page} page - Browser page owned by the test.
 */
export async function open(page) {
  await page.goto("./");
  await expect(page.locator("#capabilities dt").first()).toBeVisible();
  await expect(page.locator("#camera-state")).toHaveText("idle");
  await expect(page.locator("#record-state")).toHaveText("idle");
  await expect(page.locator("#speech-state")).toHaveText("idle");
  await expect(page.locator("#diagnostic-events")).toContainText("ready");
}

/**
 * Invokes the public cleanup action and waits for both the status message and diagnostic event to
 * confirm completion.
 *
 * @param {import("@playwright/test").Page} page - Initialized playground page.
 */
export async function cleanup(page) {
  await page.locator("#cleanup").click();
  await expect(page.locator("#status")).toHaveText("Resources released.");
  await expect(page.locator("#diagnostic-events")).toContainText("cleanup-end");
}
