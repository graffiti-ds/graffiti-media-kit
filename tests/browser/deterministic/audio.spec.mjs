/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Deterministic browser integration tests independent of the host audio backend. */
import { test, expect } from "@playwright/test";
import { open, cleanup, installPlaygroundChecks } from "../helpers/playground-helpers.mjs";
import { simulateAudio } from "./audio-fixture.mjs";

installPlaygroundChecks();

test("audio monitoring and runtime probe select silent processing and release resources", async ({ page }) => {
  await simulateAudio(page);
  await open(page);
  expect(await page.evaluate(() => [window.testAudio.contexts.length, window.testAudio.tracks.length])).toEqual([0, 0]);
  await page.locator("#level-start").click();
  await expect(page.locator("#level-output")).toContainText("RMS 0.250");
  await expect(page.locator("#monitor-health")).toHaveText("Healthy");
  expect(
    await page.evaluate(() => {
      const context = window.testAudio.contexts[0];
      return { sink: context.sinkId, gain: context.gainNode.gain.value, tracks: window.testAudio.tracks.length };
    })
  ).toEqual({ sink: { type: "none" }, gain: 0, tracks: 1 });
  await cleanup(page);
  await expect(page.locator("#level-output")).toHaveText("Not monitoring.");
  await page.locator("#probe-audio").click();
  await expect(page.locator("#probe-audio-result")).toContainText("Available");
  await expect(page.locator("#probe-audio-result")).toContainText("Clock advancing: yes");
  expect(
    await page.evaluate(() => ({
      closed: window.testAudio.contexts.every((context) => context.state === "closed"),
      released: window.testAudio.tracks.every((track) => track.readyState === "ended"),
      contexts: window.testAudio.contexts.length,
      tracks: window.testAudio.tracks.length
    }))
  ).toEqual({ closed: true, released: true, contexts: 2, tracks: 1 });
});

test("suspended monitoring recovers on an ordinary trusted interaction", async ({ page }) => {
  await simulateAudio(page, "suspended");
  await open(page);
  await page.locator("#level-start").click();
  await expect(page.locator("#level-output")).toContainText("Audio context suspended");
  await expect(page.locator("#monitor-health")).toContainText("Interrupted");
  // Wait for the acquisition and recovery throttle, then allow activation without
  // invoking the explicit resume action or starting a replacement session.
  await expect.poll(() => page.evaluate(() => !!window.testAudio.contexts[0].gainNode)).toBe(true);
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    window.testAudio.mode = "running";
  });
  await page.locator("#audio-heading").click();
  await expect(page.locator("#level-output")).toContainText("RMS 0.250");
  expect(await page.evaluate(() => [window.testAudio.contexts.length, window.testAudio.tracks.length])).toEqual([1, 1]);
  await cleanup(page);
});

test("stalled audio processing fails without stale measurements or leaked resources", async ({ page }) => {
  await simulateAudio(page, "stalled");
  await open(page);
  await page.locator("#level-start").click();
  await expect(page.locator("#monitor-health")).toContainText("Failed");
  await expect(page.locator("#status")).toContainText("processing-stalled");
  await expect(page.locator("#level-output")).toHaveText("Not monitoring.");
  expect(
    await page.evaluate(() => ({
      closed: window.testAudio.contexts.every((context) => context.state === "closed"),
      released: window.testAudio.tracks.every((track) => track.readyState === "ended")
    }))
  ).toEqual({ closed: true, released: true });
  await page.locator("#probe-audio").click();
  await expect(page.locator("#probe-audio-result")).toContainText("Unavailable");
  await expect(page.locator("#probe-audio-result")).toContainText("processing-stalled");
  await expect(page.locator("#probe-audio-result")).toContainText("Clock advancing: no");
  await cleanup(page);
});

test("recording, pause, resume and finalization remain available when live monitoring fails", async ({ page }) => {
  await simulateAudio(page, "stalled");
  await open(page);
  await page.locator("#probe-microphone").click();
  await expect(page.locator("#probe-microphone-result")).toContainText("Available");
  await page.locator("#record-start").click();
  await expect(page.locator("#record-state")).toHaveText("active");
  await expect(page.locator("#monitor-health")).toContainText("Failed");
  await expect(page.locator("#status")).toContainText("processing-stalled");
  // Failed monitoring releases its context but not the recorder's borrowed microphone.
  expect(await page.evaluate(() => window.testAudio.tracks.at(-1).readyState)).toBe("live");
  await page.locator("#record-pause").click();
  await expect(page.locator("#record-state")).toHaveText("paused");
  await page.locator("#record-resume").click();
  await expect(page.locator("#record-state")).toHaveText("active");
  await page.locator("#record-stop").click();
  await expect(page.locator("#audio-result")).toBeVisible();
  await expect(page.locator("#audio-download")).toHaveAttribute("download", /^recording\.wav$/);
  expect(
    await page.locator("#audio-download").evaluate(async (link) => (await (await fetch(link.href)).blob()).size)
  ).toBe(1644);
  await cleanup(page);
  await expect(page.locator("#audio-result")).toBeHidden();
  expect(await page.evaluate(() => window.testAudio.tracks.every((track) => track.readyState === "ended"))).toBe(true);
});
