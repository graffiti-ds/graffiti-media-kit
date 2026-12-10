/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides numerical measurements of time-domain audio samples.
 *
 * Peak amplitude describes the largest absolute sample value, while root mean square (RMS)
 * amplitude represents the effective signal level. The corresponding decibel value is relative
 * to digital full scale (dBFS), not a measurement of physical sound pressure.
 *
 * The calculations operate on sample buffers without requiring a browser, microphone or audio
 * context. They can be used for both live monitoring and previously collected audio data.
 */

import type { AudioWaveform } from "./audio-waveform.js";

/**
 * Immutable snapshot of the measured audio signal.
 *
 * Peak and RMS amplitudes use a normalized linear scale from zero to one. Decibels
 * express the RMS amplitude relative to digital full scale rather than physical
 * sound pressure.
 */
export interface AudioLevel {
  /** Largest absolute sample amplitude within the measurement window. */
  readonly peak: number;

  /** Root mean square amplitude, representing the effective signal level. */
  readonly rms: number;

  /**
   * RMS amplitude expressed in decibels relative to full scale (dBFS).
   *
   * Zero represents full scale. Negative values represent quieter signals,
   * and negative infinity represents complete silence.
   */
  readonly decibels: number;

  /** Optional waveform representation of the measured sample window. */
  readonly waveform?: AudioWaveform;
}

/**
 * Calculates peak amplitude, RMS amplitude and RMS decibels from time-domain samples.
 *
 * Peak amplitude identifies the largest absolute sample value. RMS amplitude measures
 * the effective signal level by calculating the square root of the mean squared samples.
 *
 * Both linear amplitudes are limited to one. The RMS amplitude is converted to dBFS
 * using 20 × log10(RMS). Non-finite samples are ignored, including when calculating
 * the RMS denominator. Empty, entirely invalid or silent buffers produce zero linear
 * amplitudes and negative infinity in decibels.
 *
 * This function is independent of browser APIs and can also analyze previously
 * collected audio samples.
 *
 * @param samples - Normalized time-domain audio samples.
 * @returns Immutable audio level measurement without waveform information.
 */
export function measureAudioLevel(samples: Float32Array): AudioLevel {
  let peak = 0,
    sum = 0,
    count = 0;

  // Accumulate the largest absolute amplitude and the sum of squared samples in
  // a single pass, avoiding intermediate arrays and additional allocations.
  for (const sample of samples) {
    if (!Number.isFinite(sample)) continue;
    peak = Math.max(peak, Math.abs(sample));
    sum += sample * sample;
    count++;
  }

  // Avoid division by zero for empty buffers and limit the reported linear
  // amplitudes to the normalized range.
  const rms = Math.min(1, Math.sqrt(sum / (count || 1)));

  return Object.freeze({ peak: Math.min(1, peak), rms, decibels: rms ? 20 * Math.log10(rms) : -Infinity });
}
