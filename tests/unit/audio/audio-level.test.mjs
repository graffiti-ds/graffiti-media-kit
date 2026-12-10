/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests peak and RMS calculation for finite, non-finite, empty and silent sample buffers, including
 * output amplitude clamping.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { measureAudioLevel } from "../../../dist/index.js";

test("Audio levels ignore non-finite samples in both peak and RMS calculations", () => {
  const samples = new Float32Array([NaN, 0.5, Infinity, -0.5, -Infinity]);
  const level = measureAudioLevel(samples);
  assert.deepEqual(level, { peak: 0.5, rms: 0.5, decibels: 20 * Math.log10(0.5) });
  assert.ok(Object.isFrozen(level));
  assert.deepEqual(samples, new Float32Array([NaN, 0.5, Infinity, -0.5, -Infinity]));
});

test("Empty, silent and entirely invalid sample buffers produce silence", () => {
  for (const samples of [[], [0, -0], [NaN, Infinity, -Infinity], [NaN, 0]]) {
    assert.deepEqual(measureAudioLevel(new Float32Array(samples)), { peak: 0, rms: 0, decibels: -Infinity });
  }
});

test("Audio levels preserve finite sample RMS and clamp the resulting amplitudes", () => {
  assert.deepEqual(measureAudioLevel(new Float32Array([2, -2, Infinity])), { peak: 1, rms: 1, decibels: 0 });
  const rms = Math.sqrt((1 + 0.25 + 0) / 3);
  assert.deepEqual(measureAudioLevel(new Float32Array([1, -0.5, 0, NaN])), {
    peak: 1,
    rms,
    decibels: 20 * Math.log10(rms)
  });
});
