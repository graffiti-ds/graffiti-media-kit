/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests recording cancellation during acquisition, bounded finalization, stream health and
 * resource release when native cleanup fails.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioRecorder } from "../../../dist/index.js";
import { browser, stream, Recorder, delay } from "../../helpers/browser.mjs";
import { errorsOf, mute } from "../../helpers/controllers.mjs";

test("Recorder: stop during permission cancels startup and releases late microphone", async (t) => {
  const { devices } = browser(t);
  const recorder = createAudioRecorder();

  t.after(() => recorder.dispose());

  let grant;
  devices.getUserMedia = () => new Promise((resolve) => (grant = resolve));

  const pending = recorder.start();

  await assert.rejects(recorder.stop(), { code: "cancelled" });
  await assert.rejects(pending, { code: "cancelled" });

  const late = stream();
  grant(late);

  await delay(0);

  assert.equal(late.track.stopped, 1);
  assert.equal(recorder.state, "idle");
});

test("Recorder: empty finalization rejects with a typed error and no result", async (t) => {
  class EmptyRecorder extends Recorder {
    stop() {
      this.state = "inactive";

      // Complete the native stop sequence without producing any recording data.
      queueMicrotask(() => {
        this.data("");
        this.dispatchEvent(new Event("stop"));
      });
    }
  }

  browser(t, { MediaRecorder: EmptyRecorder });

  const recorder = createAudioRecorder();

  t.after(() => recorder.dispose());

  const errors = errorsOf(recorder);

  await recorder.start();

  const microphone = recorder.stream;

  await assert.rejects(recorder.stop(), { code: "empty-recording" });

  assert.equal(recorder.result, undefined);
  assert.equal(recorder.state, "idle");
  assert.equal(microphone.track.stopped, 1);
  assert.deepEqual(errors, ["empty-recording"]);
});

test("Recorder: missing native stop event times out, releases stream and ignores late chunks", async (t) => {
  class StuckRecorder extends Recorder {
    stop() {
      this.state = "inactive";
    }
  }

  browser(t, { MediaRecorder: StuckRecorder });

  const recorder = createAudioRecorder();

  t.after(() => recorder.dispose());

  await recorder.start({ stopTimeoutMs: 20 });

  const old = Recorder.current;
  const microphone = recorder.stream;

  await assert.rejects(recorder.stop(), { code: "timeout" });

  assert.equal(microphone.track.stopped, 1);

  globalThis.MediaRecorder = Recorder;

  await recorder.start();

  // Late chunks and stop events must not affect the replacement recording.
  old.data("late");
  old.dispatchEvent(new Event("stop"));

  assert.equal(await (await recorder.stop()).blob.text(), "data");
});

test("Recorder retains a borrowed stream through interruption, pause and recovery", async (t) => {
  browser(t);
  const microphone = stream();
  const recorder = createAudioRecorder();
  t.after(() => recorder.dispose());
  await recorder.start({ stream: microphone });
  mute(microphone.track, true);
  assert.deepEqual(recorder.health, { status: "interrupted", reason: "track-muted" });
  assert.equal(recorder.state, "active");
  recorder.pause();
  assert.equal(recorder.health.status, "unknown");
  recorder.resume();
  assert.equal(recorder.health.status, "interrupted");
  mute(microphone.track, false);
  assert.equal(recorder.health.status, "healthy");
  assert.ok((await recorder.stop()).size > 0);
  assert.equal(recorder.health.status, "unknown");
  assert.equal(microphone.track.stopped, 0);
});

test("Recorder retains a valid recording when owned track release fails", async (t) => {
  const { devices } = browser(t);
  const acquired = stream();
  const extra = stream("video").track;
  acquired.getTracks = () => [acquired.track, extra];
  acquired.track.stop = () => {
    throw new Error("stop failed");
  };
  devices.getUserMedia = async () => acquired;
  const recorder = createAudioRecorder();
  const errors = [];
  recorder.subscribe((event) => {
    if (event.type === "error") errors.push(event.error.operation);
  });
  await recorder.start();
  const result = await recorder.stop();
  assert.ok(result.size > 0);
  assert.equal(await recorder.completion, result);
  assert.equal(recorder.result, result);
  assert.equal(extra.stopped, 1);
  assert.equal(recorder.state, "idle");
  assert.deepEqual(recorder.health, { status: "failed", reason: "resource-release-failed" });
  assert.deepEqual(errors, ["audio-recording-release"]);
  recorder.dispose();
});

test("Recorder cancellation settles completion and reports exceptional native release", async (t) => {
  const { devices } = browser(t);
  const acquired = stream();
  const extra = stream("video").track;
  acquired.getTracks = () => [acquired.track, extra];
  acquired.track.stop = () => {
    throw new Error("stop failed");
  };
  devices.getUserMedia = async () => acquired;
  const recorder = createAudioRecorder();
  await recorder.start();
  const completion = recorder.completion;
  assert.throws(() => recorder.cancel(), { operation: "audio-recording-release" });
  await assert.rejects(completion, { code: "cancelled" });
  assert.equal(extra.stopped, 1);
  assert.equal(recorder.state, "idle");
  assert.equal(recorder.health.reason, "resource-release-failed");
  recorder.dispose();
});
