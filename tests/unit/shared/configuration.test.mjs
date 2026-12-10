/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests controller defaults, session-specific overrides, cancellation, completion promises
 * and immutable result snapshots across media capabilities.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../../../dist/index.js";
import { browser, stream, Recorder, Context, Recognition, delay } from "../../helpers/browser.mjs";

test("Camera defaults are snapshotted, overridden per session, and never mutated", async (t) => {
  const { devices } = browser(t);
  const defaults = { deviceId: "default-camera", facingMode: "environment", constraints: { width: { ideal: 640 } } };
  const camera = api.createCameraController(defaults);

  // Mutate the caller's configuration after creating the controller.
  defaults.deviceId = "mutated";
  defaults.constraints.width.ideal = 999;

  await camera.start({ deviceId: "override", facingMode: "user", constraints: { height: { ideal: 480 } } });

  assert.deepEqual(devices.getUserMedia.mock.calls[0].arguments[0], {
    audio: false,
    video: { height: { ideal: 480 }, facingMode: { ideal: "user" }, deviceId: { exact: "override" } }
  });

  camera.stop();

  // Undefined overrides preserve the original defaults, including nested constraints.
  await camera.start({ deviceId: undefined });

  assert.deepEqual(devices.getUserMedia.mock.calls[1].arguments[0], {
    audio: false,
    video: { width: { ideal: 640 }, facingMode: { ideal: "environment" }, deviceId: { exact: "default-camera" } }
  });

  camera.dispose();
});

test("Recorder default MIME preferences, limits and filenames survive caller mutations", async (t) => {
  browser(t);

  const mimeTypes = ["audio/webm"];
  const recorder = api.createAudioRecorder({ mimeTypes, fileName: "default.webm", maxBytes: 20 });

  mimeTypes[0] = "audio/ogg";

  await recorder.start({ mimeTypes: [], fileName: "override.webm" });
  assert.equal((await recorder.stop()).file.name, "override.webm");

  await recorder.start();
  assert.equal(Recorder.current.mimeType, "audio/webm");
  assert.equal((await recorder.stop()).file.name, "default.webm");

  await recorder.start({ maxBytes: 3 });

  const pending = recorder.completion;
  Recorder.current.data("oversized");

  await assert.rejects(pending, { code: "limit-exceeded" });

  // A failed session must not modify the defaults used by subsequent sessions.
  await recorder.start();
  assert.equal((await recorder.stop()).file.name, "default.webm");

  recorder.dispose();
});

test("Monitor default sampling settings are reusable and overrides are session-specific", async (t) => {
  browser(t);

  const monitor = api.createAudioLevelMonitor({ fftSize: 512, intervalMs: 50 });

  await monitor.start({ fftSize: 256 });
  assert.equal(Context.current.analyser.fftSize, 256);

  await monitor.stop();

  await monitor.start();
  assert.equal(Context.current.analyser.fftSize, 512);

  await monitor.dispose();
});

test("Speech defaults supply language and policy; remote fallback remains per session", async (t) => {
  class Unavailable extends Recognition {
    static async available() {
      return "unavailable";
    }
  }

  browser(t, { SpeechRecognition: Unavailable });

  const recognizer = api.createSpeechRecognizer({ language: "de-de", policy: "local-preferred", continuous: false });

  await assert.rejects(recognizer.start(), { code: "language-unavailable" });

  await recognizer.start({ allowRemote: true, language: "en-us" });

  assert.equal(Recognition.current.lang, "en-US");
  assert.equal(Recognition.current.continuous, false);
  assert.equal(Recognition.current.processLocally, false);

  await recognizer.stop();

  // Remote authorization and language overrides must not carry over to another session.
  await assert.rejects(recognizer.start(), { code: "language-unavailable" });

  await recognizer.start({ allowRemote: true });
  assert.equal(Recognition.current.lang, "de-DE");

  await recognizer.stop();
  recognizer.dispose();
});

test("Session-only factory settings are rejected, including remote consent from JavaScript", () => {
  const signal = new AbortController().signal;

  // Enforce session-specific configuration restrictions at runtime, not only in TypeScript.
  assert.throws(() => api.createCameraController({ signal }), { code: "invalid-options" });
  assert.throws(() => api.createAudioRecorder({ stream: stream() }), { code: "invalid-options" });
  assert.throws(() => api.createAudioLevelMonitor({ stream: stream() }), { code: "invalid-options" });
  assert.throws(() => api.createSpeechRecognizer({ language: "de", allowRemote: true }), { code: "invalid-options" });
});

test("Missing recognition language rejects before starting any native session", async (t) => {
  browser(t);

  const recognizer = api.createSpeechRecognizer();

  await assert.rejects(recognizer.start(), { code: "invalid-options" });

  assert.equal(recognizer.state, "idle");
  assert.equal(recognizer.completion, undefined);

  recognizer.dispose();
});

test("Pre-aborted signals never request hardware or transition controllers", async (t) => {
  const { devices } = browser(t);
  const abort = new AbortController();

  abort.abort();

  // All controllers must reject an already cancelled session before emitting state changes.
  for (const controller of [
    api.createCameraController(),
    api.createAudioRecorder(),
    api.createAudioLevelMonitor(),
    api.createSpeechRecognizer({ language: "de" })
  ]) {
    const events = [];

    controller.subscribe((event) => events.push(event));

    await assert.rejects(controller.start({ signal: abort.signal }), { code: "cancelled" });

    assert.equal(controller.state, "idle");
    assert.deepEqual(events, []);

    await controller.dispose();
  }

  assert.equal(devices.getUserMedia.mock.callCount(), 0);
});

test("Camera signal cancels pending acquisition and does not affect a newer session", async (t) => {
  const { devices } = browser(t);
  let resolve;

  devices.getUserMedia = () =>
    new Promise((r) => {
      resolve = r;
    });

  const camera = api.createCameraController();
  const abort = new AbortController();
  const pending = camera.start({ signal: abort.signal });

  abort.abort();

  await assert.rejects(pending, { code: "cancelled" });

  // Complete the cancelled native acquisition and start an independent session.
  const late = stream("video");
  resolve(late);

  devices.getUserMedia = async () => stream("video");

  const current = await camera.start();

  assert.equal(late.track.stopped, 1);
  assert.equal(current.track.stopped, 0);

  camera.dispose();
});

test("Monitor signal cancels active sampling, closes context and keeps borrowed stream", async (t) => {
  browser(t);

  const borrowed = stream();
  const abort = new AbortController();
  const monitor = api.createAudioLevelMonitor();
  const errors = [];

  monitor.subscribe((event) => {
    if (event.type === "error") errors.push(event);
  });

  await monitor.start({ stream: borrowed, signal: abort.signal });

  abort.abort();

  await monitor.stop();

  assert.equal(monitor.state, "idle");
  assert.equal(Context.current.state, "closed");
  assert.equal(borrowed.track.stopped, 0);

  // Explicit cancellation is not reported as a technical failure.
  assert.deepEqual(errors, []);

  await monitor.dispose();
});

test("Abort cancels recorder finalization and completion without stopping borrowed stream", async (t) => {
  browser(t);

  const borrowed = stream();
  const abort = new AbortController();
  const recorder = api.createAudioRecorder();

  await recorder.start({ stream: borrowed, signal: abort.signal });

  const pending = recorder.completion;

  assert.equal(recorder.stop(), pending);

  // Cancellation remains effective while the recorder is finalizing its result.
  abort.abort();

  await assert.rejects(pending, { code: "cancelled" });

  assert.equal(borrowed.track.stopped, 0);
  assert.equal(recorder.state, "idle");
  assert.equal(recorder.result, undefined);

  recorder.dispose();
});

test("Completed recording detaches signal and captured completion survives reuse", async (t) => {
  browser(t);

  const abort = new AbortController();
  const remove = t.mock.method(abort.signal, "removeEventListener");
  const recorder = api.createAudioRecorder({ maxDurationMs: 12, progressIntervalMs: 1000 });

  await recorder.start({ signal: abort.signal });

  const first = recorder.completion;
  const result = await first;

  assert.equal(result.reason, "duration-limit");
  assert.equal(recorder.completion, first);
  assert.ok(remove.mock.callCount() >= 1);

  await recorder.start({ maxDurationMs: 5000 });

  const second = recorder.completion;

  // Aborting a completed session must not affect its replacement.
  abort.abort();

  assert.equal(recorder.state, "active");
  assert.notEqual(first, second);

  // Previously captured completion promises retain their original results.
  assert.equal(await first, result);

  await recorder.stop();
  recorder.dispose();

  assert.equal(recorder.completion, undefined);
  assert.ok(Object.isFrozen(result));
});

test("Speech completion resolves natural end and rejects cancelled sessions", async (t) => {
  browser(t);

  const recognizer = api.createSpeechRecognizer({ language: "de" });

  await recognizer.start();

  const first = recognizer.completion;

  Recognition.current.results(["Hallo", true], [" Welt", false]);
  Recognition.current.dispatchEvent(new Event("end"));

  const result = await first;

  // Natural termination preserves finalized text but discards provisional results.
  assert.equal(result.finalTranscript, "Hallo");
  assert.equal(result.interimTranscript, "");
  assert.ok(Object.isFrozen(result));

  const abort = new AbortController();

  await recognizer.start({ signal: abort.signal });

  const second = recognizer.completion;

  abort.abort();

  await assert.rejects(second, { code: "cancelled" });

  assert.equal(await first, result);
  assert.equal(recognizer.state, "idle");

  recognizer.dispose();
});

test("Abort triggered by a starting event does not request hardware", async (t) => {
  const { devices } = browser(t);
  const abort = new AbortController();
  const camera = api.createCameraController();

  // Exercise cancellation triggered synchronously by a lifecycle subscriber.
  camera.subscribe((event) => {
    if (event.type === "state" && event.state === "starting") abort.abort();
  });

  await assert.rejects(camera.start({ signal: abort.signal }), { code: "cancelled" });

  assert.equal(devices.getUserMedia.mock.callCount(), 0);

  camera.dispose();
});

test("Capability and measured audio snapshots are frozen", (t) => {
  browser(t);

  const caps = api.getMediaCapabilities();

  assert.ok(Object.isFrozen(caps));
  assert.ok(Object.isFrozen(caps.audioMimeTypes));
  assert.throws(() => {
    caps.browser = false;
  }, TypeError);

  const level = api.measureAudioLevel(new Float32Array([0.5, -0.5]));

  assert.ok(Object.isFrozen(level));
  assert.equal(level.peak, 0.5);
});

test("Recorder progress interval rejects timer overflow and still reports progress", async (t) => {
  browser(t);

  const recorder = api.createAudioRecorder();

  // Reject intervals exceeding the signed 32-bit native timer range.
  await assert.rejects(recorder.start({ progressIntervalMs: 2 ** 31 }), { code: "invalid-options" });

  const events = [];

  recorder.subscribe((event) => {
    if (event.type === "progress") events.push(event);
  });

  await recorder.start({ progressIntervalMs: 20 });
  await delay(110);
  await recorder.stop();

  assert.ok(events.length >= 1);
  assert.ok(events.every((event) => event.elapsedMs >= 0));

  recorder.dispose();
});
