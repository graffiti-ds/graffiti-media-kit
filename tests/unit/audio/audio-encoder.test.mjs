/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests the native recorder boundary independently of the recording controller. Covers lazy
 * allocation, format fallback, event forwarding and cleanup when native listener or stop operations
 * fail.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioEncoder } from "../../../dist/audio/audio-encoder.js";
import { browser, Recorder, stream } from "../../helpers/browser.mjs";

const noEvents = { data() {}, stop() {}, error() {} };
const unsupported = () => new DOMException("Unsupported encoder", "NotSupportedError");

test("Encoder allocates lazily and clamps native timeslices while omitting unspecified options", async (t) => {
  const attempts = [];
  class Candidate extends Recorder {
    constructor(s, options) {
      super(s, options);
      attempts.push({ options });
    }
    start(timeslice) {
      attempts.at(-1).timeslice = timeslice;
      super.start();
    }
  }
  browser(t, { MediaRecorder: Candidate });
  const microphone = stream();
  for (const [options, timeslice] of [
    [{}, 250],
    [{ timesliceMs: 0.1 }, 1],
    [{ timesliceMs: 2000, audioBitsPerSecond: 80000 }, 1000]
  ]) {
    const encoder = createAudioEncoder();
    assert.equal(encoder.recorder, undefined);
    await encoder.start(microphone, [undefined], options, noEvents);
    assert.deepEqual(attempts.at(-1), {
      options: options.audioBitsPerSecond ? { audioBitsPerSecond: 80000 } : {},
      timeslice
    });
    assert.throws(() => encoder.start(microphone, [undefined], {}, noEvents), { code: "invalid-state" });
    assert.deepEqual(encoder.release(), []);
    assert.deepEqual(encoder.release(), []);
    assert.throws(() => encoder.start(microphone, [undefined], {}, noEvents), { code: "invalid-state" });
  }
  assert.equal(microphone.track.stopped, 0);
});

test("Encoder forwards only selected-candidate events, including callbacks already captured before detachment", async (t) => {
  const rejected = [];
  class Candidate extends Recorder {
    listeners = new Map();
    addEventListener(type, listener) {
      this.listeners.set(type, listener);
      super.addEventListener(type, listener);
    }
    start() {
      if (this.mimeType === "audio/ogg") {
        rejected.push(this);
        throw unsupported();
      }
      super.start();
    }
  }
  browser(t, { MediaRecorder: Candidate });
  const events = [];
  const encoder = createAudioEncoder();
  await encoder.start(
    stream(),
    ["audio/ogg", "audio/webm"],
    {},
    {
      data: (chunk) => events.push(chunk.size),
      stop: () => events.push("stop"),
      error: () => events.push("error")
    }
  );
  const stale = rejected[0].listeners;
  stale.get("dataavailable")({ data: new Blob(["stale"]) });
  stale.get("start")();
  stale.get("stop")();
  stale.get("error")();
  const active = encoder.recorder;
  active.data("ok");
  active.dispatchEvent(new Event("error"));
  assert.deepEqual(events, [2, "error"]);
  assert.deepEqual(encoder.release(), []);
  active.listeners.get("stop")();
  assert.deepEqual(events, [2, "error"]);
});

test("Encoder never retries a format failure after native recording becomes active", (t) => {
  let attempts = 0;
  const cause = unsupported();
  class Candidate extends Recorder {
    start() {
      attempts++;
      this.state = "recording";
      throw cause;
    }
  }
  browser(t, { MediaRecorder: Candidate });
  const encoder = createAudioEncoder();
  assert.throws(
    () => encoder.start(stream(), ["audio/ogg", undefined], {}, noEvents),
    (error) => error === cause
  );
  assert.equal(attempts, 1);
  const native = encoder.recorder;
  assert.deepEqual(encoder.release(), []);
  assert.equal(native.state, "inactive");
});

test("Encoder releases partial listener initialization and aggregates removal and stop failures", (t) => {
  const setupFailure = new Error("setup");
  const removalFailure = new Error("remove");
  const stopFailure = new Error("stop");
  const removed = [];
  class Candidate extends Recorder {
    addEventListener(type, listener) {
      if (type === "error") {
        this.state = "recording";
        throw setupFailure;
      }
      super.addEventListener(type, listener);
    }
    removeEventListener(type, listener) {
      removed.push(type);
      if (type === "dataavailable") throw removalFailure;
      super.removeEventListener(type, listener);
    }
    stop() {
      throw stopFailure;
    }
  }
  browser(t, { MediaRecorder: Candidate });
  const encoder = createAudioEncoder();
  assert.throws(
    () => encoder.start(stream(), [undefined], {}, noEvents),
    (error) => error === setupFailure
  );
  assert.deepEqual(encoder.release(), [removalFailure, stopFailure]);
  assert.deepEqual(removed, ["start", "dataavailable", "stop", "error"]);
  assert.deepEqual(encoder.release(), []);
});

test("Encoder aborts format fallback when rejected candidate listeners cannot be removed", (t) => {
  let attempts = 0;
  const cause = new Error("remove");
  class Candidate extends Recorder {
    start() {
      attempts++;
      throw unsupported();
    }
    removeEventListener(type, listener) {
      if (type === "stop") throw cause;
      super.removeEventListener(type, listener);
    }
  }
  browser(t, { MediaRecorder: Candidate });
  const encoder = createAudioEncoder();
  assert.throws(
    () => encoder.start(stream(), ["audio/ogg", undefined], {}, noEvents),
    (error) => {
      assert.equal(error.operation, "audio-recording-release");
      assert.deepEqual(error.cause.errors, [cause]);
      return true;
    }
  );
  assert.equal(attempts, 1);
  assert.deepEqual(encoder.release(), []);
});
