/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests shared error normalization and diagnostic operation identity across controller boundaries.
 * Distinguishes cancellation, permission errors, service failures and deadlines without inferring
 * an unsupported native cause.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../../../dist/index.js";
import { normalizeError } from "../../../dist/shared/media-error.js";
import { bounded } from "../../../dist/internal/async.js";
import { browser, Context, Recorder, Recognition, stream } from "../../helpers/browser.mjs";

test("MediaError exposes stable diagnostics and cancellation semantics", () => {
  const cause = new Error("Original failure");
  const error = new api.MediaError("cancelled", "Cancelled", cause, "camera-start");
  assert.ok(error instanceof Error);
  assert.ok(error instanceof api.MediaError);
  assert.equal(error.name, "MediaError");
  assert.equal(error.code, "cancelled");
  assert.equal(error.message, "Cancelled");
  assert.equal(error.cause, cause);
  assert.equal(error.operation, "camera-start");
  assert.equal(api.isMediaCancellation(error), true);
  assert.equal(normalizeError(error), error);
  assert.equal(api.isMediaCancellation({ name: "MediaError", code: "cancelled" }), false);
});

test("Native failures are normalized to the shared MediaError constructor", () => {
  const cause = new DOMException("Denied", "NotAllowedError");
  const error = normalizeError(cause, "unexpected", "media-acquisition");
  assert.ok(error instanceof api.MediaError);
  assert.equal(error.constructor, api.MediaError);
  assert.equal(error.code, "permission-denied");
  assert.equal(error.cause, cause);
});

test("Operation metadata is optional and normalization preserves existing typed errors", () => {
  const existing = new api.MediaError("unexpected", "Original failure");
  assert.equal(existing.operation, undefined);
  assert.equal(normalizeError(existing, "timeout", "camera-start"), existing);
  const cause = new DOMException("Denied", "NotAllowedError");
  const error = normalizeError(cause, "unexpected", "media-acquisition");
  assert.equal(error.code, "permission-denied");
  assert.equal(error.operation, "media-acquisition");
  assert.equal(error.cause, cause);
  assert.equal(normalizeError(error, "unexpected", "camera-start"), error);
  assert.equal(normalizeError({ name: "constructor" }).code, "unexpected");
  assert.equal(normalizeError({ name: "AbortError" }).code, "unexpected");
  assert.equal(api.isMediaCancellation(error), false);
});

test("Bounded operations retain their deadline identity and cancellation reason", async () => {
  const pending = new Promise(() => {});
  await assert.rejects(bounded(pending, 5, "Decode deadline", undefined, "audio-decode"), {
    code: "timeout",
    operation: "audio-decode"
  });
  const abort = new AbortController();
  const reason = new api.MediaError("timeout", "Startup deadline", undefined, "camera-start");
  abort.abort(reason);
  await assert.rejects(
    bounded(pending, 100, "Resume deadline", abort.signal, "audio-context-resume"),
    (error) => error === reason
  );
});

test("Acquisition failures keep native permission classification across controller boundaries", async (t) => {
  const { devices } = browser(t);
  const cause = new DOMException("Denied", "NotAllowedError");
  devices.getUserMedia = async () => {
    throw cause;
  };
  const camera = api.createCameraController();
  t.after(() => camera.dispose());
  await assert.rejects(
    camera.start(),
    (error) => error.code === "permission-denied" && error.operation === "media-acquisition" && error.cause === cause
  );
  assert.equal(camera.state, "idle");
});

test("Audio context creation failure is distinct from microphone acquisition", async (t) => {
  const cause = new Error("Native audio initialization failed");
  const { devices } = browser(t, {
    AudioContext: class {
      constructor() {
        throw cause;
      }
    }
  });
  const monitor = api.createAudioLevelMonitor();
  t.after(() => monitor.dispose());
  await assert.rejects(
    monitor.start(),
    (error) =>
      error.code === "audio-context-unavailable" && error.operation === "audio-context-create" && error.cause === cause
  );
  assert.equal(devices.getUserMedia.mock.callCount(), 0);
  assert.equal(monitor.state, "idle");
});

test("Audio resume errors retain the operation and release owned media", async (t) => {
  const cause = new Error("Native resume failed");
  class FailingContext extends Context {
    state = "suspended";
    async resume() {
      throw cause;
    }
  }
  const { devices } = browser(t, { AudioContext: FailingContext });
  const microphone = stream();
  devices.getUserMedia = async () => microphone;
  const monitor = api.createAudioLevelMonitor();
  t.after(() => monitor.dispose());
  await assert.rejects(
    monitor.start(),
    (error) =>
      error.code === "audio-context-unavailable" && error.operation === "audio-context-resume" && error.cause === cause
  );
  assert.equal(Context.current.state, "closed");
  assert.equal(microphone.track.stopped, 1);
  assert.equal(monitor.state, "idle");
});

test("A session-wide startup timeout does not falsely identify an audio backend cause", async (t) => {
  class SuspendedContext extends Context {
    state = "suspended";
    resume() {
      return new Promise(() => {});
    }
  }
  const { devices } = browser(t, { AudioContext: SuspendedContext });
  devices.getUserMedia = () => new Promise(() => {});
  const monitor = api.createAudioLevelMonitor();
  t.after(() => monitor.dispose());
  await assert.rejects(monitor.start({ startupTimeoutMs: 10 }), {
    code: "timeout",
    operation: "audio-monitor-start"
  });
  assert.equal(monitor.state, "idle");
});

test("Recording finalization timeout is distinguishable from startup timeout", async (t) => {
  class StuckRecorder extends Recorder {
    stop() {
      this.state = "inactive";
    }
  }
  browser(t, { MediaRecorder: StuckRecorder });
  const recorder = api.createAudioRecorder();
  t.after(() => recorder.dispose());
  await recorder.start({ stopTimeoutMs: 10 });
  await assert.rejects(recorder.stop(), { code: "timeout", operation: "audio-recording-finalize" });
  assert.equal(recorder.state, "idle");
});

test("Speech language query failures and active recognition failures identify different operations", async (t) => {
  class Speech extends Recognition {
    static async available() {
      throw new Error("Query failed");
    }
  }
  browser(t, { SpeechRecognition: Speech });
  await assert.rejects(api.getSpeechLanguageAvailability({ languages: ["en"] }), {
    code: "service-unavailable",
    operation: "speech-language-query"
  });
  const recognizer = api.createSpeechRecognizer();
  t.after(() => recognizer.dispose());
  let failure;
  recognizer.subscribe((event) => {
    if (event.type === "error") failure = event.error;
  });
  await recognizer.start({ language: "en", policy: "browser-default" });
  Recognition.current.dispatchEvent(Object.assign(new Event("error"), { error: "network" }));
  assert.equal(failure.code, "network-error");
  assert.equal(failure.operation, "speech-runtime");
  assert.equal(recognizer.state, "idle");
});
