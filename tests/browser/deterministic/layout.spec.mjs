/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Verifies responsive layout and keyboard navigation in real browsers across light and dark themes.
 * Long results and preview surfaces are populated without acquiring media, so layout regressions
 * are independent of hardware availability.
 */

import { test, expect } from "@playwright/test";
import { open, installPlaygroundChecks } from "../helpers/playground-helpers.mjs";

installPlaygroundChecks();

for (const colorScheme of ["light", "dark"]) {
  test(`Playground reflows and preserves keyboard navigation in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 320, height: 800 });
    await open(page);

    // Exercise both the native and separate selection layouts without opening a picker.
    await expect(page.locator("#attachments")).toBeVisible();
    await expect(page.locator("#capture-preference")).toBeHidden();
    await page.locator("#file-strategy").selectOption("separate");
    await expect(page.locator("#capture-preference")).toBeVisible();
    await expect(page.locator("#attachments")).toBeHidden();

    // Populate long results and reveal preview surfaces without activating hardware.
    await page.evaluate(() => {
      document.getElementById("formats").textContent = "format".repeat(100);
      document.getElementById("file-output").textContent = "filename".repeat(100);
      document.getElementById("audio-result").hidden = false;
      document.getElementById("photo-result").hidden = false;
    });

    for (const width of [320, 390, 560, 768, 861, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const layout = await page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        columns: getComputedStyle(document.querySelector(".playground-grid")).gridTemplateColumns.split(" ").length,
        fontSize: parseFloat(getComputedStyle(document.getElementById("accept")).fontSize)
      }));
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width);
      expect(layout.columns).toBe(width <= 860 ? 1 : 2);
      if (width <= 560) expect(layout.fontSize).toBeGreaterThanOrEqual(16);
    }

    // The section anchor must be focusable without adding it to the normal tab sequence.
    const speech = page.locator('a[href="#speech-heading"]');
    await speech.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#speech-heading")).toBeFocused();
    await expect(page.locator("#speech-heading")).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Tab");
    await expect(page.locator("#lang")).toBeFocused();
  });
}
