/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests the native recognition engine boundary independently of logical speech sessions. Captured
 * callbacks and failing native cleanup operations expose listener ownership, late event suppression
 * and error normalization.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpeechEngine, recognitionError } from "../../../dist/speech/speech-engine.js";
import { Recognition } from "../../helpers/browser.mjs";

/** Records native listener registrations, removals and even already-captured callbacks. */
class Native extends Recognition {
  captured = new Map();
  removed = [];
  aborts = 0;
  stops = 0;
  quality = "command";

  addEventListener(name, listener) {
    this.captured.set(name, listener);
    super.addEventListener(name, listener);
  }
  removeEventListener(name, listener) {
    this.removed.push(name);
    super.removeEventListener(name, listener);
  }
  stop() {
    this.stops++;
    super.stop();
  }
  abort() {
    this.aborts++;
    this.dispatchEvent(new Event("end"));
  }
}

const callbacks = (events) => ({
  started: () => events.push("start"),
  received: (event) => events.push(event.results[0][0].transcript),
  ended: () => events.push("end"),
  failed: () => events.push("error"),
  activity: (type) => events.push(type)
});

test("Speech engine configures and starts a single native instance, then detaches without abort after normal end", async () => {
  const native = new Native();
  const engine = createSpeechEngine(native);
  const events = [];
  assert.equal(engine.native, native);
  assert.equal(native.started, undefined);
  engine.configureProcessing(true);
  engine.start("de-DE", { continuous: false, interimResults: false, quality: "dictation" }, callbacks(events));
  assert.equal(native.processLocally, true);
  assert.equal(native.lang, "de-DE");
  assert.equal(native.continuous, false);
  assert.equal(native.interimResults, false);
  assert.equal(native.maxAlternatives, 1);
  assert.equal(native.quality, "dictation");
  assert.throws(() => engine.configureProcessing(false), { code: "invalid-state" });
  assert.throws(() => engine.start("de", {}, callbacks(events)), { code: "invalid-state" });
  await Promise.resolve();
  native.results(["Hello", true]);
  native.dispatchEvent(new Event("nomatch"));
  engine.stop();
  await Promise.resolve();
  assert.deepEqual(events, ["start", "Hello", "no-match", "end"]);
  engine.release(false);
  engine.release(true);
  engine.stop();
  assert.equal(native.aborts, 0);
  assert.equal(native.stops, 1);
  assert.equal(native.removed.length, 11);
});

test("Released speech engine suppresses all captured native callbacks and abort events", async () => {
  const native = new Native();
  const engine = createSpeechEngine(native);
  const events = [];
  engine.configureProcessing(false);
  engine.start("en", {}, callbacks(events));
  assert.equal(native.continuous, true);
  assert.equal(native.interimResults, true);
  engine.release(true);
  engine.release(true);
  for (const [name, listener] of native.captured) listener(new Event(name));
  await Promise.resolve();
  assert.deepEqual(events, []);
  assert.equal(native.aborts, 1);
  assert.throws(() => engine.start("en", {}, callbacks(events)), { code: "invalid-state" });
  assert.throws(() => engine.configureProcessing(true), { code: "invalid-state" });
});

test("Speech engine cleans up partial listener registration even when removal and abort fail", () => {
  class Faulty extends Native {
    addEventListener(name, listener) {
      super.addEventListener(name, listener);
      if (name === "end") throw Error("listener setup failed");
    }
    removeEventListener(name, listener) {
      if (name === "start") {
        this.removed.push(name);
        throw Error("listener cleanup failed");
      }
      super.removeEventListener(name, listener);
    }
    abort() {
      super.abort();
      throw Error("abort failed");
    }
  }
  const native = new Faulty();
  const engine = createSpeechEngine(native);
  const events = [];
  engine.configureProcessing(true);
  assert.throws(() => engine.start("en", {}, callbacks(events)), /listener setup failed/);
  engine.release(true);
  assert.deepEqual(native.removed, ["start", "result", "end"]);
  assert.equal(native.aborts, 1);
  for (const [name, listener] of native.captured) listener(new Event(name));
  native.dispatchEvent(new Event("start"));
  assert.deepEqual(events, []);
});

test("Native speech error mapping preserves the native cause and operation", () => {
  for (const [nativeCode, code] of [
    ["not-allowed", "permission-denied"],
    ["service-not-allowed", "permission-denied"],
    ["audio-capture", "device-unavailable"],
    ["language-not-supported", "language-unavailable"],
    ["no-speech", "no-speech"],
    ["network", "network-error"],
    ["aborted", "service-unavailable"],
    ["other", "unexpected"],
    [undefined, "unexpected"]
  ]) {
    const event = Object.assign(new Event("error"), { error: nativeCode });
    const error = recognitionError(event, "speech-finalize");
    assert.equal(error.code, code);
    assert.equal(error.operation, "speech-finalize");
    assert.equal(error.cause, event);
    assert.equal(error.message, nativeCode ?? "Speech recognition failed.");
  }
});
