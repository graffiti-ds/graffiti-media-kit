/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Cross-browser integration tests for the MediaKit playground.
 *
 * Exercises real browser APIs with simulated camera devices, controlled file picker
 * interactions and synthetic speech recognition events. Physical hardware, operating
 * system dialogs and external speech services require separate manual verification.
 */

import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

import { open, cleanup, installPlaygroundChecks } from "../helpers/playground-helpers.mjs";

installPlaygroundChecks();

/** Simulate the native dialog boundary while preserving the actual input and event handlers. */
async function simulateFilePicker(page) {
  await page.addInitScript(() => {
    const prototype = HTMLInputElement.prototype;
    const nativeShowPicker = prototype.showPicker;
    const nativeClick = prototype.click;

    // Preserve non-file input behavior and the library's showPicker/click fallback.
    if (typeof nativeShowPicker === "function") {
      prototype.showPicker = function () {
        if (this.type !== "file") return nativeShowPicker.call(this);
        this.setAttribute("data-test-picker-open", "");
      };
    }

    prototype.click = function () {
      if (this.type !== "file") return nativeClick.call(this);
      this.setAttribute("data-test-picker-open", "");
    };
  });
}

test("static playground initializes passively and handles files, transfers and private diagnostics", async ({
  page,
  browserName
}) => {
  // Count hardware acquisition requests without replacing native acquisition behavior.
  await page.addInitScript(() => {
    window.mediaRequests = 0;
    const devices = navigator.mediaDevices;
    if (devices?.getUserMedia) {
      const native = devices.getUserMedia.bind(devices);
      devices.getUserMedia = (...args) => {
        window.mediaRequests++;
        return native(...args);
      };
    }
  });

  // Firefox may cancel intercepted choosers prematurely; WebKit may not emit filechooser.
  if (browserName !== "chromium") await simulateFilePicker(page);

  await open(page);
  expect(await page.evaluate(() => window.mediaRequests)).toBe(0);
  await expect(page.locator("#probe-audio-result")).toHaveText("Not checked.");
  await expect(page.locator("#probe-microphone-result")).toHaveText("Not checked.");
  await expect(page.locator("#probe-camera-result")).toHaveText("Not checked.");
  await expect(page.locator("#camera-health")).toHaveText("Not established");

  const file = { name: "private-demo.txt", mimeType: "text/plain", buffer: Buffer.from("demo") };
  const input = page.locator('input[type="file"]');
  const simulatedPicker = page.locator('input[type="file"][data-test-picker-open]');

  await expect(input).toHaveCount(0);
  await expect(page.locator("#attachments")).toBeVisible();
  for (const id of ["files", "media", "native-photo"]) await expect(page.locator(`#${id}`)).toBeHidden();
  await page.locator("#file-strategy").selectOption("separate");
  await expect(page.locator("#attachments")).toBeHidden();
  for (const id of ["files", "media", "native-photo"]) await expect(page.locator(`#${id}`)).toBeVisible();
  await page.locator("#file-strategy").selectOption("native");

  if (browserName === "chromium") {
    // Retain native chooser interception coverage in Chromium.
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator("#attachments").click()]);
    await chooser.setFiles(file);
  } else {
    await page.locator("#attachments").click();
    await expect(simulatedPicker).toHaveCount(1);
    await expect(page.locator("#cancel-picker")).toBeEnabled();
    await simulatedPicker.setInputFiles(file);
  }

  await expect(page.locator("#file-output")).toContainText("private-demo.txt");
  await expect(input).toHaveCount(0);
  await expect(page.locator("#attachments")).toBeEnabled();

  // Verify cancellation and temporary input cleanup without opening another OS dialog.
  if (browserName !== "chromium") {
    await page.locator("#attachments").click();
    await expect(simulatedPicker).toHaveCount(1);
    await simulatedPicker.dispatchEvent("cancel");
    await expect(page.locator("#file-output")).toHaveText("Selection cancelled.");
    await expect(input).toHaveCount(0);
    await expect(page.locator("#attachments")).toBeEnabled();
  }

  const paste = await page.evaluate(() => {
    const target = document.querySelector("#transfer-target");
    target.value = "Existing text";

    // Work around Firefox discarding ClipboardEventInit data (Mozilla bug 2027025).
    // Attach the DataTransfer directly without accessing the operating system clipboard.
    function dispatchPaste(data) {
      const event = new ClipboardEvent("paste", { cancelable: true, bubbles: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      return target.dispatchEvent(event);
    }

    const image = new DataTransfer();
    image.items.add(new File(["image"], "private-screenshot.png", { type: "image/png" }));
    const pasteConsumed = !dispatchPaste(image);
    const preserved = target.value === "Existing text";

    const text = new DataTransfer();
    text.setData("text/plain", "ordinary text");
    const plainAllowed = dispatchPaste(text);

    return { pasteConsumed, preserved, plainAllowed };
  });

  expect(paste).toEqual({ pasteConsumed: true, preserved: true, plainAllowed: true });

  // Verify the paste result before the next transfer overwrites it.
  await expect(page.locator("#file-output")).toContainText("Clipboard");
  await expect(page.locator("#file-output")).toContainText("private-screenshot.png");
  await expect(page.locator("#transfer-target")).toHaveValue("Existing text");

  const drop = await page.evaluate(() => {
    const target = document.querySelector("#transfer-target");
    const files = new DataTransfer();
    files.items.add(new File(["a"], "private-first.txt"));
    files.items.add(new File(["b"], "private-second.txt"));

    const dragAccepted = !target.dispatchEvent(
      new DragEvent("dragover", { dataTransfer: files, cancelable: true, bubbles: true })
    );

    const dropConsumed = !target.dispatchEvent(
      new DragEvent("drop", { dataTransfer: files, cancelable: true, bubbles: true })
    );

    return { dragAccepted, dropConsumed };
  });

  expect(drop).toEqual({ dragAccepted: true, dropConsumed: true });
  await expect(page.locator("#file-output")).toContainText("Drag and drop");
  await expect(page.locator("#file-output")).toContainText("private-first.txt");
  await expect(page.locator("#file-output")).toContainText("private-second.txt");

  await cleanup(page);
  await expect(page.locator("#file-output")).toHaveText("No files selected.");

  // Verify diagnostic filtering, bounded history and privacy-preserving export.
  await page.locator("#diagnostic-filter").selectOption("files");
  await expect(page.locator("#diagnostic-events strong").first()).toContainText("files ·");

  const download = page.waitForEvent("download");
  await page.locator("#diagnostic-export").click();
  const json = await readFile(await (await download).path(), "utf8");
  const report = JSON.parse(json);

  expect(report.schemaVersion).toBe(1);
  expect(report.events.some((event) => event.source === "files")).toBe(true);
  expect(report.events.some((event) => event.source === "playground")).toBe(true);
  expect(report.events.length).toBeLessThanOrEqual(200);
  expect(json).not.toContain("private-");

  await page.locator("#diagnostic-clear").click();
  await expect(page.locator("#diagnostic-events li")).toHaveCount(0);
});

test("native camera frame capture and cleanup with simulated device", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "No portable simulated camera configuration for WebKit.");

  await open(page);

  test.skip(
    !(await page.evaluate(() => typeof navigator.mediaDevices?.getUserMedia === "function")),
    "getUserMedia is unavailable"
  );

  await page.locator("#probe-camera").click();
  await expect(page.locator("#probe-camera-result")).toContainText("Available");
  await page.locator("#camera-start").click();
  await expect(page.locator("#camera-state")).toHaveText("active");
  await expect(page.locator("#camera-health")).toHaveText("Healthy");

  // Wait for a decoded frame before attempting canvas capture.
  await expect.poll(() => page.locator("#preview").evaluate((video) => video.readyState)).toBeGreaterThanOrEqual(2);

  // Verify new frames on the existing, visible preview without acquiring another stream.
  await page.locator("#preview").scrollIntoViewIfNeeded();
  await page.locator("#probe-video").click();
  await expect(page.locator("#probe-video-result")).toContainText("Available");
  await expect(page.locator("#probe-video-result")).toContainText("Frames advancing: yes");

  await page.locator("#photo-method").selectOption("frame");
  await page.locator("#photo-width").fill("320");
  await page.locator("#camera-photo").click();
  await expect(page.locator("#photo-result")).toBeVisible();
  await expect.poll(() => page.locator("#photo").evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  expect(await page.locator("#photo").evaluate((image) => image.naturalWidth)).toBeLessThanOrEqual(320);

  // Retain the original stream to verify that cleanup actually stops its tracks.
  const stream = await page.evaluateHandle(() => document.querySelector("#preview").srcObject);

  await cleanup(page);

  expect(await stream.evaluate((value) => value.getTracks().every((track) => track.readyState === "ended"))).toBe(true);
  await expect(page.locator("#photo-result")).toBeHidden();
  expect(await page.locator("#preview").evaluate((video) => video.srcObject)).toBeNull();

  await stream.dispose();
});

test("synthetic speech lifecycle, incremental text and local restart", async ({ page }) => {
  await page.addInitScript(() => {
    // Replace native recognition with a deterministic, event-driven test implementation.
    class TestRecognition extends EventTarget {
      get processLocally() {
        return this.local ?? false;
      }

      set processLocally(value) {
        this.local = value;
      }

      static async available() {
        return "available";
      }

      start() {
        window.testRecognition = this;
        queueMicrotask(() => this.dispatchEvent(new Event("start")));
      }

      stop() {
        queueMicrotask(() => this.dispatchEvent(new Event("end")));
      }

      abort() {}

      results(...parts) {
        this.dispatchEvent(
          Object.assign(new Event("result"), {
            resultIndex: 0,
            results: parts.map(([transcript, isFinal]) => Object.assign([{ transcript, confidence: 1 }], { isFinal }))
          })
        );
      }
    }

    Object.defineProperty(window, "SpeechRecognition", { value: TestRecognition, configurable: true });
  });

  await open(page);

  await page.locator("#speech-restarts").fill("1");
  await page.locator("#speech-restart-delay").fill("100");
  await page.locator("#speech-start").click();
  await expect(page.locator("#speech-state")).toHaveText("active · local");

  // Provide both finalized and provisional recognition results.
  await page.evaluate(() => {
    window.previousRecognition = window.testRecognition;
    window.testRecognition.dispatchEvent(new Event("speechstart"));
    window.testRecognition.results(["Hello ", true], ["maybe", false]);
  });

  await expect(page.locator("#speech-delta")).toHaveValue("Hello ");
  await expect(page.locator("#partial")).toHaveValue("maybe");

  // Trigger a native end and verify that the replacement recognizer retains local processing.
  await page.evaluate(() => window.testRecognition.dispatchEvent(new Event("end")));
  await expect.poll(() => page.evaluate(() => window.testRecognition !== window.previousRecognition)).toBe(true);
  await expect(page.locator("#speech-state")).toHaveText("active · local");
  expect(await page.evaluate(() => window.testRecognition.processLocally)).toBe(true);

  // Interim text is discarded across restarts, while finalized text is preserved.
  await expect(page.locator("#partial")).toHaveValue("");
  await page.evaluate(() => window.testRecognition.results(["world", true]));
  await expect(page.locator("#speech-delta")).toHaveValue("world");
  await expect(page.locator("#final")).toHaveValue("Hello world");

  await page.locator("#speech-stop").click();
  await expect(page.locator("#speech-termination")).toContainText("stopped");
  await expect(page.locator("#speech-termination")).toContainText("1 restart(s)");

  await cleanup(page);
  await expect(page.locator("#speech-delta")).toHaveValue("");
});
