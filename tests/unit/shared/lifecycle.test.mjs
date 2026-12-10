/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests common controller contracts for acquisition deadlines, stream ownership, track termination
 * and invalid deadline options across media domains.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createCameraController,
  createAudioRecorder,
  createAudioLevelMonitor,
  createSpeechRecognizer
} from "../../../dist/index.js";
import { browser, stream, Track, delay } from "../../helpers/browser.mjs";
import { errorsOf, waitForIdle } from "../../helpers/controllers.mjs";

// Verify consistent acquisition timeout behavior across stream-based controllers.
for (const [name, create, kind] of [
  ["camera", createCameraController, "video"],
  ["recorder", createAudioRecorder, "audio"],
  ["monitor", createAudioLevelMonitor, "audio"]
]) {
  test(`${name}: pending permission times out, late stream is released, restart is isolated`, async (t) => {
    const { devices } = browser(t);
    const controller = create();

    t.after(() => controller.dispose());

    const errors = errorsOf(controller);

    let grant;
    devices.getUserMedia = () => new Promise((resolve) => (grant = resolve));

    await assert.rejects(controller.start({ startupTimeoutMs: 20 }), { code: "timeout" });

    assert.equal(controller.state, "idle");
    assert.deepEqual(errors, ["timeout"]);

    const late = stream(kind);
    devices.getUserMedia = async () => stream(kind);

    await controller.start();

    // Complete the expired acquisition after a replacement session has started.
    grant(late);
    await delay(0);

    assert.equal(late.track.stopped, 1);
    assert.equal(controller.state, "active");
  });
}

// MediaStreamTrack.stop() does not emit an ended event, requiring additional track monitoring.
for (const [name, create, kind] of [
  ["camera", createCameraController, "video"],
  ["recorder", createAudioRecorder, "audio"],
  ["monitor", createAudioLevelMonitor, "audio"]
]) {
  test(`${name}: silent track.stop is detected without an ended event`, async (t) => {
    const { devices } = browser(t);
    const controller = create();

    t.after(() => controller.dispose());

    const microphone = stream(kind);
    const errors = errorsOf(controller);

    if (kind === "video") {
      devices.getUserMedia = async () => microphone;
      await controller.start();
    } else await controller.start({ stream: microphone });

    const idle = waitForIdle(controller);

    microphone.track.stop();

    await idle;

    // Recording can finalize successfully when its source ends.
    if (name === "recorder") {
      assert.equal(controller.result.reason, "stream-ended");
      assert.deepEqual(errors, []);
    } else assert.deepEqual(errors, ["device-unavailable"]);

    // Borrowed microphone is not stopped again by library cleanup.
    if (kind === "audio") assert.equal(microphone.track.stopped, 1);
  });
}

for (const [name, create] of [
  ["recorder", createAudioRecorder],
  ["monitor", createAudioLevelMonitor]
]) {
  test(`${name}: reject multiple audio tracks without stopping caller-owned tracks`, async (t) => {
    browser(t);

    const controller = create();

    t.after(() => controller.dispose());

    const tracks = [new Track(), new Track()];
    const borrowed = { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [] };

    await assert.rejects(controller.start({ stream: borrowed }), { code: "invalid-options" });

    assert.equal(controller.state, "idle");
    assert.deepEqual(
      tracks.map((track) => track.stopped),
      [0, 0]
    );
  });
}

test("Deadline options reject invalid and overflowing values before native startup", async (t) => {
  const { devices } = browser(t);

  const camera = createCameraController();
  const recorder = createAudioRecorder();
  const monitor = createAudioLevelMonitor();
  const speech = createSpeechRecognizer();

  t.after(async () => {
    camera.dispose();
    recorder.dispose();
    await monitor.dispose();
    speech.dispose();
  });

  await assert.rejects(camera.start({ startupTimeoutMs: Infinity }), { code: "invalid-options" });
  await assert.rejects(recorder.start({ stopTimeoutMs: 0 }), { code: "invalid-options" });
  await assert.rejects(monitor.start({ startupTimeoutMs: -1 }), { code: "invalid-options" });
  await assert.rejects(speech.start({ language: "en", startupTimeoutMs: 2_147_483_648 }), { code: "invalid-options" });

  assert.equal(devices.getUserMedia.mock.calls.length, 0);
});

// Resource ownership is determined at acquisition, not from the stream's later track collection.
for (const [name, create, kind] of [
  ["camera", createCameraController, "video"],
  ["recorder", createAudioRecorder, "audio"],
  ["monitor", createAudioLevelMonitor, "audio"]
]) {
  test(`${name}: cleanup stops originally acquired tracks, not tracks later added by the caller`, async (t) => {
    const { devices } = browser(t);

    const original = new Track();
    const replacement = new Track();

    let tracks = [original];

    devices.getUserMedia = async () => ({
      getTracks: () => [...tracks],
      getAudioTracks: () => (kind === "audio" ? [...tracks] : []),
      getVideoTracks: () => (kind === "video" ? [...tracks] : [])
    });

    const controller = create();

    t.after(() => controller.dispose());

    await controller.start();

    const idle = waitForIdle(controller);

    tracks = [replacement];

    await idle;

    assert.equal(original.stopped, 1);
    assert.equal(replacement.stopped, 0);
  });
}
