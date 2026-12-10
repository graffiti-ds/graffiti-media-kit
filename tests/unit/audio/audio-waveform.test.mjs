/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Tests live and offline waveform generation. */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../../../dist/index.js";
import { browser, delay } from "../../helpers/browser.mjs";

test("Waveform buckets are bounded, frozen and handle empty or nonfinite samples", () => {
  // Include negative, out-of-range and nonfinite samples.
  const input = new Float32Array([0.25, -0.75, 0.5, 2, NaN, 0]);
  const peaks = api.measureAudioWaveform(input, 3);

  assert.deepEqual(peaks, [0.75, 1, 0]);
  assert.ok(Object.isFrozen(peaks));
  assert.deepEqual(api.measureAudioWaveform(new Float32Array()), []);
  assert.equal(api.measureAudioWaveform(input, 100).length, input.length);
  assert.throws(() => api.measureAudioWaveform(input, 4097), { code: "invalid-options" });
});

test("Live waveform is opt-in and shares level samples", async (t) => {
  browser(t);

  const monitor = api.createAudioLevelMonitor({ waveformSampleCount: 8, fftSize: 32, intervalMs: 50 });

  await monitor.start();

  try {
    // Allow at least one audio measurement interval to complete.
    await delay(80);

    assert.deepEqual(monitor.level.waveform, Array(8).fill(0.5));
    assert.ok(Object.isFrozen(monitor.level.waveform));
  } finally {
    await monitor.dispose();
  }
});

/** Creates a minimal decoded audio buffer with deterministic channel samples. */
function decoded(channels, duration = 1) {
  return {
    duration,
    numberOfChannels: channels.length,
    length: channels[0].length,
    getChannelData: (index) => new Float32Array(channels[index])
  };
}

test("Offline decoding reduces all channels without acquiring microphone", async (t) => {
  class Offline {
    async decodeAudioData() {
      return decoded([
        [0.5, 0, 0, 0.25],
        [0, -0.75, 1, 0]
      ]);
    }
  }

  const { devices } = browser(t, { OfflineAudioContext: Offline });

  assert.equal(api.getMediaCapabilities().audioWaveform, true);
  assert.deepEqual(await api.createAudioWaveform(new Blob(["audio"]), { sampleCount: 2 }), [0.75, 1]);
  assert.equal(devices.getUserMedia.mock.callCount(), 0);
});

test("Offline decoding checks input and decoded limits", async (t) => {
  let calls = 0;

  class Offline {
    async decodeAudioData() {
      calls++;
      return decoded([[0]], 600);
    }
  }

  browser(t, { OfflineAudioContext: Offline });

  // Invalid input must be rejected before invoking the native decoder.
  await assert.rejects(api.createAudioWaveform(new Blob(["abc"]), { maxBytes: 2 }), { code: "limit-exceeded" });
  await assert.rejects(api.createAudioWaveform(new Blob()), { code: "empty-recording" });
  assert.equal(calls, 0);

  // Decoded duration limits can only be checked after decoding completes.
  await assert.rejects(api.createAudioWaveform(new Blob(["audio"])), { code: "limit-exceeded" });
  assert.equal(calls, 1);
});

test("Offline decoding timeout and cancellation ignore late data", async (t) => {
  let resolve;

  class Offline {
    decodeAudioData() {
      return new Promise((r) => {
        resolve = r;
      });
    }
  }

  browser(t, { OfflineAudioContext: Offline });

  await assert.rejects(api.createAudioWaveform(new Blob(["audio"]), { timeoutMs: 20 }), { code: "timeout" });

  // Detect accidental processing of a native result arriving after the deadline.
  resolve({
    get duration() {
      assert.fail("Late decoded result must not be processed");
    }
  });

  const signal = new AbortController();
  const pending = api.createAudioWaveform(new Blob(["audio"]), { signal: signal.signal });

  await delay(0);
  signal.abort();

  await assert.rejects(pending, { code: "cancelled" });

  resolve(decoded([[1]]));
});

test("Offline decode failure and absent API remain typed", async (t) => {
  class Offline {
    async decodeAudioData() {
      throw new DOMException("bad data", "EncodingError");
    }
  }

  browser(t, { OfflineAudioContext: Offline });

  await assert.rejects(api.createAudioWaveform(new Blob(["bad"])), { code: "format-unsupported" });

  globalThis.OfflineAudioContext = undefined;

  await assert.rejects(api.createAudioWaveform(new Blob(["audio"])), { code: "unsupported" });
});
