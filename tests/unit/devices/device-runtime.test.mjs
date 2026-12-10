/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests microphone and camera acquisition probes and non-owning video frame observation. Controlled
 * media streams and video elements expose deadlines, late acquisition, disconnection, actual frame
 * progression and cleanup failures.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { probeCamera, probeMicrophone, probeVideoFrames } from "../../../dist/index.js";
import { browser, stream } from "../../helpers/browser.mjs";

/**
 * Creates a minimal video element double with initial frame dimensions and observable pause state.
 *
 * @param {object} overrides - Properties or native methods replaced for a specific scenario.
 * @returns {object} A configurable video element stand-in.
 */
function video(overrides = {}) {
  return {
    readyState: 2,
    videoWidth: 640,
    videoHeight: 480,
    srcObject: null,
    src: "",
    currentSrc: "",
    paused: false,
    ended: false,
    error: null,
    play: async () => {},
    pause() {
      this.paused = true;
    },
    ...overrides
  };
}

test("device and video probes are safe outside a browser", async () => {
  for (const result of [await probeCamera(), await probeMicrophone(), await probeVideoFrames(video())]) {
    assert.equal(result.status, "unavailable");
    assert.equal(result.error.code, "unsupported");
  }
});

test("microphone probe acquires only audio, applies exact device ID and releases the track", async (t) => {
  const { devices } = browser(t);
  const acquired = stream();
  acquired.track.muted = false;
  devices.getUserMedia = async (constraints) => {
    assert.deepEqual(constraints, { audio: { echoCancellation: true, deviceId: { exact: "mic" } }, video: false });
    return acquired;
  };
  const result = await probeMicrophone({ deviceId: "mic", constraints: { echoCancellation: true } });
  assert.equal(result.status, "available");
  assert.deepEqual(result.details, { trackReadyState: "live", muted: false });
  assert.ok(Object.isFrozen(result.details));
  assert.ok(Object.isFrozen(result));
  assert.equal(acquired.track.stopped, 1);
});

test("muted live tracks are interrupted rather than failed or verified", async (t) => {
  const { devices } = browser(t);
  const acquired = stream();
  acquired.track.muted = true;
  devices.getUserMedia = async () => acquired;
  const result = await probeMicrophone();
  assert.equal(result.status, "interrupted");
  assert.equal(result.details.muted, true);
  assert.equal(acquired.track.stopped, 1);
});

test("camera acquisition does not create a preview by default", async (t) => {
  const { devices, inputs } = browser(t);
  const acquired = stream("video");
  devices.getUserMedia = async (constraints) => {
    assert.deepEqual(constraints, { audio: false, video: {} });
    return acquired;
  };
  const result = await probeCamera();
  assert.equal(result.status, "available");
  assert.equal(result.details.frames, undefined);
  assert.equal(inputs.length, 0);
  assert.equal(acquired.track.stopped, 1);
});

test("camera frame verification releases temporary video and stream", async (t) => {
  const preview = video();
  const { devices } = browser(t, {
    document: {
      createElement: (tag) => {
        assert.equal(tag, "video");
        return preview;
      }
    }
  });
  const acquired = stream("video");
  acquired.track.muted = false;
  devices.getUserMedia = async () => acquired;
  const result = await probeCamera({ verifyFrames: true });
  assert.equal(result.status, "available");
  assert.deepEqual(result.details.frames, { frameReceived: true, width: 640, height: 480, method: "readiness" });
  assert.equal(preview.muted, true);
  assert.equal(preview.paused, true);
  assert.equal(preview.srcObject, null);
  assert.equal(acquired.track.stopped, 1);
});

test("missing camera frames time out and release all owned resources", async (t) => {
  const preview = video({ readyState: 1 });
  const { devices } = browser(t, { document: { createElement: () => preview } });
  const acquired = stream("video");
  devices.getUserMedia = async () => acquired;
  const result = await probeCamera({ verifyFrames: true, timeoutMs: 30 });
  assert.equal(result.status, "timeout");
  assert.equal(result.error.code, "timeout");
  assert.equal(result.operation, "video-frame-verification");
  assert.equal(preview.srcObject, null);
  assert.equal(acquired.track.stopped, 1);
});

test("permission rejection is blocked, not unsupported", async (t) => {
  const { devices } = browser(t);
  devices.getUserMedia = async () => {
    throw new DOMException("denied", "NotAllowedError");
  };
  const result = await probeCamera();
  assert.equal(result.status, "blocked");
  assert.equal(result.error.code, "permission-denied");
  assert.equal(result.operation, "media-acquisition");
});

test("deadline releases a stream acquired after the caller has stopped waiting", async (t) => {
  const { devices } = browser(t);
  let resolve;
  devices.getUserMedia = () =>
    new Promise((yes) => {
      resolve = yes;
    });
  const result = await probeMicrophone({ timeoutMs: 20 });
  assert.equal(result.status, "timeout");
  const acquired = stream();
  resolve(acquired);
  await Promise.resolve();
  assert.equal(acquired.track.stopped, 1);
});

test("external cancellation rejects and releases a late camera stream", async (t) => {
  const { devices } = browser(t);
  let resolve;
  devices.getUserMedia = () =>
    new Promise((yes) => {
      resolve = yes;
    });
  const abort = new AbortController();
  const pending = probeCamera({ signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, { code: "cancelled" });
  const acquired = stream("video");
  resolve(acquired);
  await Promise.resolve();
  assert.equal(acquired.track.stopped, 1);
});

test("invalid options and pre-aborted probes do not acquire hardware", async (t) => {
  const { devices } = browser(t);
  await assert.rejects(probeCamera({ timeoutMs: 0 }), { code: "invalid-options" });
  await assert.rejects(probeCamera({ verifyFrames: "yes" }), { code: "invalid-options" });
  await assert.rejects(probeMicrophone({ signal: AbortSignal.abort() }), { code: "cancelled" });
  assert.equal(devices.getUserMedia.mock.callCount(), 0);
});

test("video frame observation is non-owning and requires distinct native frame presentations", async (t) => {
  browser(t);
  const acquired = stream("video");
  let callback;
  const preview = video({
    srcObject: acquired,
    requestVideoFrameCallback(fn) {
      callback = fn;
      return 1;
    },
    cancelVideoFrameCallback() {
      callback = undefined;
    }
  });
  const pending = probeVideoFrames(preview);
  callback(0, { presentedFrames: 1 });
  callback(10, { presentedFrames: 1 });
  callback(20, { presentedFrames: 2 });
  const result = await pending;
  assert.equal(result.status, "available");
  assert.equal(result.details.framesAdvancing, true);
  assert.equal(result.details.method, "frame-callback");
  assert.equal(preview.srcObject, acquired);
  assert.equal(preview.paused, false);
  assert.equal(acquired.track.stopped, 0);
});

test("frame progression falls back to non-dropped video frame counters", async (t) => {
  browser(t);
  let total = 10;
  const preview = video({ getVideoPlaybackQuality: () => ({ totalVideoFrames: total, droppedVideoFrames: 2 }) });
  const pending = probeVideoFrames(preview, { timeoutMs: 500 });
  total++;
  const result = await pending;
  assert.equal(result.status, "available");
  assert.equal(result.details.method, "playback-quality");
});

test("frame readiness alone is not proof of progression", async (t) => {
  browser(t);
  const preview = video();
  const result = await probeVideoFrames(preview);
  assert.equal(result.status, "unknown");
  assert.equal(result.details.frameReceived, true);
  assert.equal(result.details.framesAdvancing, undefined);
  assert.equal((await probeVideoFrames(preview, { requireProgress: false })).status, "available");
});

test("frame callback is cancelled on timeout and cancellation", async (t) => {
  browser(t);
  const cancelled = [];
  const preview = video({ requestVideoFrameCallback: () => 7, cancelVideoFrameCallback: (id) => cancelled.push(id) });
  const result = await probeVideoFrames(preview, { timeoutMs: 20 });
  assert.equal(result.status, "timeout");
  assert.equal(result.details.framesAdvancing, false);
  const abort = new AbortController();
  const pending = probeVideoFrames(preview, { signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, { code: "cancelled" });
  assert.deepEqual(cancelled, [7, 7]);
});

test("preview replacement invalidates pending frame verification", async (t) => {
  browser(t);
  const preview = video({
    srcObject: stream("video"),
    requestVideoFrameCallback: () => 1,
    cancelVideoFrameCallback: () => {}
  });
  const pending = probeVideoFrames(preview, { timeoutMs: 500 });
  preview.srcObject = stream("video");
  const result = await pending;
  assert.equal(result.status, "unknown");
  assert.equal(result.error.code, "invalid-state");
  assert.equal(result.details, undefined);
  assert.equal(preview.srcObject.track.stopped, 0);
});

test("ended or replaced camera tracks cannot produce successful frame observations", async (t) => {
  const acquired = stream("video");
  const preview = video({
    play: async () => {
      acquired.track.stop();
    }
  });
  const { devices } = browser(t, { document: { createElement: () => preview } });
  devices.getUserMedia = async () => acquired;
  const result = await probeCamera({ verifyFrames: true });
  assert.equal(result.status, "unavailable");
  assert.equal(result.error.code, "device-unavailable");
  assert.equal(preview.srcObject, null);
});

test("temporary video playback errors still detach the preview and release hardware", async (t) => {
  const acquired = stream("video");
  const preview = video({
    play: async () => {
      throw new DOMException("blocked", "NotAllowedError");
    }
  });
  const { devices } = browser(t, { document: { createElement: () => preview } });
  devices.getUserMedia = async () => acquired;
  const result = await probeCamera({ verifyFrames: true });
  assert.equal(result.status, "blocked");
  assert.equal(result.operation, "video-frame-verification");
  assert.equal(preview.srcObject, null);
  assert.equal(acquired.track.stopped, 1);
});

test("cleanup failures are reported without preventing independent resource release", async (t) => {
  const acquired = stream("video");
  const preview = video({
    pause() {
      throw new Error("pause failed");
    }
  });
  const { devices } = browser(t, { document: { createElement: () => preview } });
  devices.getUserMedia = async () => acquired;
  const result = await probeCamera({ verifyFrames: true });
  assert.equal(result.status, "unavailable");
  assert.equal(result.operation, "media-probe-release");
  assert.equal(preview.srcObject, null);
  assert.equal(acquired.track.stopped, 1);
});

test("dropped frames and advancing playback time alone cannot establish frame delivery", async (t) => {
  browser(t);
  let total = 10;
  const preview = video({
    currentTime: 0,
    getVideoPlaybackQuality: () => ({ totalVideoFrames: total, droppedVideoFrames: total - 8 })
  });
  const pending = probeVideoFrames(preview, { timeoutMs: 30 });
  total++;
  preview.currentTime = 3;
  const result = await pending;
  assert.equal(result.status, "timeout");
  assert.equal(result.details.framesAdvancing, false);
});

test("camera disconnection aborts pending playback verification", async (t) => {
  const acquired = stream("video");
  let playbackStarted;
  const started = new Promise((resolve) => {
    playbackStarted = resolve;
  });
  const preview = video({
    play() {
      playbackStarted();
      return new Promise(() => {});
    }
  });
  const { devices } = browser(t, { document: { createElement: () => preview } });
  devices.getUserMedia = async () => acquired;
  const pending = probeCamera({ verifyFrames: true, timeoutMs: 1000 });
  await started;
  acquired.track.end();
  const result = await pending;
  assert.equal(result.status, "unavailable");
  assert.equal(result.error.code, "device-unavailable");
  assert.equal(result.operation, "video-frame-verification");
  assert.equal(preview.srcObject, null);
  assert.equal(acquired.track.stopped, 1);
});

test("track loss during frame observation retains the internal disconnection reason", async (t) => {
  const acquired = stream("video");
  const preview = video({
    readyState: 1,
    play: async () => {
      setTimeout(() => acquired.track.end(), 10);
    }
  });
  const { devices } = browser(t, { document: { createElement: () => preview } });
  devices.getUserMedia = async () => acquired;
  const result = await probeCamera({ verifyFrames: true, timeoutMs: 1000 });
  assert.equal(result.status, "unavailable");
  assert.equal(result.error.code, "device-unavailable");
  assert.equal(result.operation, "video-frame-verification");
  assert.equal(preview.srcObject, null);
});

test("Exceptional late track release does not skip other tracks or reject an unobserved promise", async (t) => {
  const { devices } = browser(t);
  let resolve;
  devices.getUserMedia = () =>
    new Promise((yes) => {
      resolve = yes;
    });
  const abort = new AbortController();
  const pending = probeMicrophone({ signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, { code: "cancelled" });
  const acquired = stream();
  const extra = stream("video").track;
  acquired.track.stop = () => {
    throw new Error("stop failed");
  };
  acquired.getTracks = () => [acquired.track, extra];
  resolve(acquired);
  await new Promise((yes) => setTimeout(yes, 20));
  assert.equal(extra.stopped, 1);
});
