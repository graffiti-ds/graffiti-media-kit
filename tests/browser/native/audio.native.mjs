/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Strict native Web Audio and recording integration tests. Run on a media-capable host. */
import { test, expect } from "@playwright/test";
import { open, cleanup, installPlaygroundChecks } from "../helpers/playground-helpers.mjs";

installPlaygroundChecks();

test("native audio recording, pause, resume, playback result and cleanup", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "No portable simulated microphone configuration for WebKit.");

  await open(page);

  test.skip(
    !(await page.evaluate(
      () => typeof MediaRecorder !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function"
    )),
    "Recording API unavailable"
  );

  await page.locator("#probe-microphone").click();
  await expect(page.locator("#probe-microphone-result")).toContainText("Available");
  await page.locator("#record-start").click();
  await expect(page.locator("#record-state")).toHaveText("active");

  // Allow the native recorder to collect audio before pausing and after resuming.
  await page.waitForTimeout(600);
  await page.locator("#record-pause").click();
  await expect(page.locator("#record-state")).toHaveText("paused");
  await page.locator("#record-resume").click();
  await expect(page.locator("#record-state")).toHaveText("active");
  await page.waitForTimeout(400);

  await page.locator("#record-stop").click();
  await expect(page.locator("#audio-result")).toBeVisible();
  await expect(page.locator("#audio-download")).toHaveAttribute("download", /^recording\./);

  // Verify that the generated download contains actual recording data.
  const bytes = await page
    .locator("#audio-download")
    .evaluate(async (link) => (await (await fetch(link.href)).blob()).size);

  expect(bytes).toBeGreaterThan(0);

  await cleanup(page);
  await expect(page.locator("#audio-result")).toBeHidden();
  await expect(page.locator("#record-state")).toHaveText("idle");
});

test("native microphone level monitoring and release", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "No portable simulated microphone configuration for WebKit.");

  await open(page);

  test.skip(
    !(await page.evaluate(
      () => typeof AudioContext !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function"
    )),
    "Web Audio or getUserMedia unavailable"
  );

  const output = page.locator("#level-output");
  const resume = page.locator("#level-resume");

  await page.locator("#level-start").click();

  // Allow normal startup to complete. If the context requires renewed activation,
  // a normal page interaction must be sufficient to trigger MediaKit's recovery.
  try {
    await expect(output).toContainText("RMS", { timeout: 3_000 });
  } catch {
    if (await resume.isEnabled()) await page.locator("#audio-heading").click();
  }

  // A suspended context is not a successful measurement, even after recovery.
  await expect(output).toContainText("RMS");

  await cleanup(page);
  await expect(output).toHaveText("Not monitoring.");
});

test("native Web Audio processing without microphone acquisition", async ({ page }) => {
  await open(page);
  test.skip(!(await page.evaluate(() => typeof AudioContext !== "undefined")), "Web Audio unavailable");
  await page.locator("#probe-audio").click();
  await expect(page.locator("#probe-audio-result")).toContainText("Available");
  await expect(page.locator("#probe-audio-result")).toContainText("Clock advancing: yes");
  await cleanup(page);
});
