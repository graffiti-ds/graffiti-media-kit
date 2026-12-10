/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests recording lifecycle when native state and event delivery diverge. Delayed startup and
 * finalization events exercise deadlines, cancellation, borrowed stream ownership and recovery from
 * missing encoded data.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioRecorder } from "../../../dist/index.js";
import { browser, Recorder, stream, delay } from "../../helpers/browser.mjs";
import { until } from "../../helpers/audio.mjs";

/**
 * Changes native recording state without emitting the start event, allowing tests to control
 * startup confirmation independently.
 */
class DelayedRecorder extends Recorder {
  start() {
    this.state = "recording";
  }
}

test("Recorder remains starting until its native start event arrives", async (t) => {
  browser(t, { MediaRecorder: DelayedRecorder });
  const recorder = createAudioRecorder();
  t.after(() => recorder.dispose());
  const pending = recorder.start({ stream: stream() });
  assert.equal(recorder.state, "starting");
  Recorder.current.dispatchEvent(new Event("start"));
  await pending;
  assert.equal(recorder.state, "active");
  assert.ok((await recorder.stop()).size > 0);
});

test("Recorder bounds a missing native start and leaves borrowed tracks untouched", async (t) => {
  browser(t, { MediaRecorder: DelayedRecorder });
  const microphone = stream();
  const recorder = createAudioRecorder();
  await assert.rejects(recorder.start({ stream: microphone, startupTimeoutMs: 40 }), {
    code: "timeout",
    operation: "audio-recording-start"
  });
  assert.equal(recorder.state, "idle");
  assert.equal(Recorder.current.state, "inactive");
  assert.equal(microphone.track.stopped, 0);
});

test("Recorder rejects a native stop before startup confirmation", async (t) => {
  browser(t, { MediaRecorder: DelayedRecorder });
  const recorder = createAudioRecorder();
  const pending = recorder.start({ stream: stream() });
  Recorder.current.stop();
  await assert.rejects(pending, { code: "service-unavailable", operation: "audio-recording-start" });
  assert.equal(recorder.state, "idle");
  assert.equal(recorder.result, undefined);
});

test("Recorder cancellation invalidates late native start events", async (t) => {
  browser(t, { MediaRecorder: DelayedRecorder });
  const recorder = createAudioRecorder();
  const microphone = stream();
  const pending = recorder.start({ stream: microphone });
  const old = Recorder.current;
  recorder.cancel();
  await assert.rejects(pending, { code: "cancelled" });
  const replacement = recorder.start({ stream: microphone });
  old.dispatchEvent(new Event("start"));
  assert.equal(recorder.state, "starting");
  Recorder.current.dispatchEvent(new Event("start"));
  await replacement;
  assert.equal(recorder.state, "active");
  recorder.cancel();
  assert.equal(microphone.track.stopped, 0);
});

test("Recorder reports microphone termination during native startup as a device failure", async (t) => {
  browser(t, { MediaRecorder: DelayedRecorder });
  const microphone = stream();
  const recorder = createAudioRecorder();
  const pending = recorder.start({ stream: microphone });
  microphone.track.end();
  await assert.rejects(pending, { code: "device-unavailable", operation: "audio-recording-start" });
  assert.equal(recorder.state, "idle");
  assert.equal(microphone.track.stopped, 0);
});

test("Recorder treats delayed encoded chunks as advisory and recovers when data arrives", async (t) => {
  browser(t);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const recorder = createAudioRecorder({ progressIntervalMs: 10 });
  t.after(() => recorder.dispose());
  await recorder.start({ stream: stream() });
  const advance = async (ms) => {
    now += ms;
    await delay(25);
  };
  for (let i = 0; i < 5; i++) await advance(1000);
  assert.deepEqual(recorder.health, { status: "degraded", reason: "processing-waiting" });
  assert.equal(recorder.state, "active");
  Recorder.current.data("");
  assert.equal(recorder.health.status, "degraded");
  Recorder.current.data("encoded");
  assert.equal(recorder.health.status, "healthy");
  document.visibilityState = "hidden";
  for (let i = 0; i < 6; i++) await advance(1000);
  assert.equal(recorder.health.status, "healthy");
  document.visibilityState = "visible";
  await advance(8000);
  assert.equal(recorder.health.status, "healthy");
  for (let i = 0; i < 5; i++) await advance(1000);
  assert.equal(recorder.health.status, "degraded");
  recorder.pause();
  assert.equal(recorder.health.status, "unknown");
  recorder.resume();
  assert.equal(recorder.health.status, "healthy");
  assert.ok((await recorder.stop()).size > 0);
});

test("Recorder detects native inactivity and bounds missing finalization without calling stop again", async (t) => {
  browser(t);
  const microphone = stream();
  const recorder = createAudioRecorder({ progressIntervalMs: 10, stopTimeoutMs: 40 });
  t.after(() => recorder.dispose());
  await recorder.start({ stream: microphone });
  const completion = recorder.completion;
  const native = Recorder.current;
  const stop = t.mock.method(native, "stop");
  native.state = "inactive";
  await assert.rejects(completion, { code: "timeout", operation: "audio-recording-finalize" });
  assert.equal(stop.mock.callCount(), 0);
  assert.equal(recorder.state, "idle");
  assert.equal(microphone.track.stopped, 0);
});

test("Recorder preserves late final data after observing unexpected native inactivity", async (t) => {
  browser(t);
  const recorder = createAudioRecorder({ progressIntervalMs: 10, stopTimeoutMs: 1000 });
  t.after(() => recorder.dispose());
  await recorder.start({ stream: stream() });
  const completion = recorder.completion;
  const native = Recorder.current;
  native.state = "inactive";
  await until(() => recorder.state === "stopping");
  native.data("final data");
  native.dispatchEvent(new Event("stop"));
  const recording = await completion;
  assert.equal(await recording.blob.text(), "final data");
  assert.equal(recording.reason, "stream-ended");
  assert.equal(recorder.state, "idle");
});
