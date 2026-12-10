/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides waveform generation for live audio samples and previously recorded audio files.
 *
 * Waveforms represent audio signals as compact sequences of peak amplitudes, suitable for
 * visualizations such as recording previews, timelines and live microphone displays.
 *
 * Live waveform measurements operate directly on normalized PCM samples. Offline waveform
 * generation uses the native Web Audio API to decode complete audio files locally, without
 * requesting microphone access, playing audio or transmitting data to external services.
 *
 * Configurable limits restrict input file size, decoded duration and waveform resolution.
 * Native audio decoding itself cannot be cancelled or constrained before allocation.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { bounded, checkAbort, DEFAULT_STARTUP_TIMEOUT_MS } from "../internal/async.js";
import { requireBrowser } from "../internal/environment.js";
import { positive, timeoutMs } from "../internal/validation.js";

/** Maximum number of amplitude buckets allowed in a waveform. */
const MAX_SAMPLES = 4096;

/** Default number of amplitude buckets used for waveform generation. */
const DEFAULT_SAMPLE_COUNT = 100;

/** Default maximum encoded audio file size, in bytes (16 MiB). */
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;

/** Default maximum decoded audio duration, in milliseconds (five minutes). */
const DEFAULT_MAX_DURATION_MS = 5 * 60_000;

/**
 * Sample rate used for offline audio decoding.
 *
 * A reduced sample rate limits the size of decoded sample buffers while providing
 * sufficient temporal resolution for waveform visualization.
 */
const DECODE_SAMPLE_RATE = 16_000;

/**
 * Immutable waveform represented as an ordered sequence of normalized peak amplitudes.
 *
 * Each value represents the largest absolute amplitude within a corresponding time bucket.
 * Values range from zero (silence) to one (full scale).
 *
 * The waveform contains no timing or playback information. Consumers can associate its
 * buckets with a known recording duration to position them along a timeline.
 */
export type AudioWaveform = readonly number[];

/**
 * Validates the requested number of waveform amplitude buckets.
 *
 * The upper limit prevents excessive waveform allocations and processing overhead,
 * particularly when waveform generation is used for continuous microphone monitoring.
 *
 * @param count - Requested number of waveform buckets.
 * @throws {MediaError} If the count is not an integer between 1 and 4096.
 */
export function validateSampleCount(count: number): void {
  if (!Number.isInteger(count) || count < 1 || count > MAX_SAMPLES)
    throw new MediaError("invalid-options", `sampleCount must be an integer between 1 and ${MAX_SAMPLES}.`);
}

/**
 * Reduces normalized PCM audio samples to a compact envelope of peak amplitudes.
 *
 * The input samples are distributed across approximately equal-sized time buckets.
 * Each bucket retains the largest absolute sample amplitude, preserving prominent
 * signal peaks even when the waveform has a much lower resolution than the input.
 *
 * Non-finite sample values are ignored, and valid amplitudes are clamped to one.
 * Short input buffers produce fewer buckets than requested, avoiding artificial
 * interpolation or duplicated samples. Empty input produces an empty waveform.
 *
 * This function is independent of browser APIs and can be used for both live audio
 * monitoring and offline processing.
 *
 * @param samples - Normalized time-domain PCM audio samples.
 * @param sampleCount - Maximum number of waveform buckets. Defaults to 100.
 * @returns Immutable sequence of normalized peak amplitudes.
 * @throws {MediaError} If the requested sample count is invalid.
 */
export function measureAudioWaveform(samples: Float32Array, sampleCount = DEFAULT_SAMPLE_COUNT): AudioWaveform {
  validateSampleCount(sampleCount);

  // Avoid generating more waveform buckets than there are available input samples.
  const count = Math.min(samples.length, sampleCount);
  const peaks = Array<number>(count).fill(0);

  // Assign each input sample to its proportional time bucket and retain the largest
  // absolute amplitude. This reduces the complete signal in a single pass.
  for (let i = 0; i < samples.length; i++) {
    const bucket = Math.min(count - 1, Math.floor((i * count) / samples.length));
    const value = samples[i]!;

    // Ignore invalid samples and constrain the resulting amplitudes to full scale.
    if (Number.isFinite(value)) peaks[bucket] = Math.max(peaks[bucket]!, Math.min(1, Math.abs(value)));
  }

  return Object.freeze(peaks);
}

/**
 * Configures offline waveform generation from a complete encoded audio file.
 *
 * Encoded file size is checked before decoding. Duration and channel limits are checked
 * after native decoding because the decoded audio metadata is not available beforehand.
 *
 * These limits restrict accepted input and output but do not guarantee an upper bound
 * on memory allocated internally by the browser's audio decoder.
 */
export interface AudioWaveformOptions {
  /**
   * Maximum number of amplitude buckets in the generated waveform.
   *
   * Must be an integer between 1 and 4096. Defaults to 100.
   */
  sampleCount?: number;

  /**
   * Maximum accepted size of the encoded audio file, in bytes.
   *
   * Defaults to 16 MiB. Files exceeding this limit are rejected before their
   * contents are read into memory.
   */
  maxBytes?: number;

  /**
   * Maximum accepted duration of the decoded audio, in milliseconds.
   *
   * Defaults to five minutes. The limit is evaluated after native audio decoding.
   */
  maxDurationMs?: number;

  /**
   * Timeout for reading, decoding and processing the audio file, in milliseconds.
   *
   * Defaults to the library's standard startup timeout. A timeout rejects the
   * operation but cannot forcibly interrupt native audio decoding.
   */
  timeoutMs?: number;

  /**
   * Optional cancellation signal for the waveform generation operation.
   *
   * Cancellation rejects the returned promise and prevents further processing
   * of late decoding results. Native decoding may continue internally.
   */
  signal?: AbortSignal;
}

/**
 * Generates a waveform from a complete encoded audio file using the native Web Audio API.
 *
 * The file is decoded locally using an OfflineAudioContext with a reduced sample rate.
 * Each decoded channel is reduced to a peak envelope, and corresponding buckets are
 * combined by retaining the highest amplitude across all channels.
 *
 * Combining channel peaks rather than averaging channel samples preserves prominent
 * signals even when channels contain different or opposing waveforms.
 *
 * The operation does not require microphone permission, audio playback or a connection
 * to an external service. Audio formats are supported according to the browser's
 * native decoding capabilities.
 *
 * Cancellation and timeout handling prevent obsolete decoding results from being processed.
 * Because decodeAudioData() does not support cancellation, native decoding may continue
 * after the returned promise has been rejected.
 *
 * @param blob - Complete encoded audio file or recording.
 * @param options - Optional waveform resolution, decoding limits and cancellation settings.
 * @returns A promise resolving to an immutable peak envelope across all audio channels.
 * @throws {MediaError} If the input is empty, the options are invalid, browser audio
 *   decoding is unavailable, the format cannot be decoded, a configured limit is exceeded
 *   or the operation is cancelled or times out.
 */
export async function createAudioWaveform(blob: Blob, options: AudioWaveformOptions = {}): Promise<AudioWaveform> {
  const {
    sampleCount = DEFAULT_SAMPLE_COUNT,
    maxBytes = DEFAULT_MAX_BYTES,
    maxDurationMs = DEFAULT_MAX_DURATION_MS,
    timeoutMs: deadline = DEFAULT_STARTUP_TIMEOUT_MS,
    signal
  } = options;

  // Validate cancellation and configuration before allocating decoding resources.
  checkAbort(signal);
  validateSampleCount(sampleCount);
  positive(maxBytes, "maxBytes");
  positive(maxDurationMs, "maxDurationMs");
  timeoutMs(deadline, "timeoutMs");

  // Reject empty or oversized encoded files before reading their contents into memory.
  if (!blob.size) throw new MediaError("empty-recording", "Audio file is empty.");

  if (blob.size > maxBytes) throw new MediaError("limit-exceeded", "Audio file exceeds the decoding byte limit.");

  requireBrowser();

  if (typeof OfflineAudioContext === "undefined")
    throw new MediaError("unsupported", "Offline audio decoding is unavailable.");

  // Native decoding cannot be cancelled. Track whether the enclosing operation has
  // already finished so late asynchronous results do not trigger further processing.
  let finished = false;

  try {
    return await bounded(
      (async () => {
        const bytes = await blob.arrayBuffer();

        // Reading the file may complete after cancellation or expiration of the deadline.
        if (finished) throw new MediaError("cancelled", "Waveform processing ended.");

        checkAbort(signal);

        // Only decoding is required, so the offline rendering context itself needs
        // just one channel and one sample. Decoded audio retains its own channel count.
        const context = new OfflineAudioContext(1, 1, DECODE_SAMPLE_RATE);
        const audio = await context.decodeAudioData(bytes);

        // Do not process decoded samples when the enclosing operation has already ended.
        if (finished) throw new MediaError("cancelled", "Waveform processing ended.");

        checkAbort(signal);

        // These limits can only be evaluated after native decoding has produced
        // the complete AudioBuffer. They do not prevent the initial decoded allocation.
        if (audio.duration * 1000 > maxDurationMs || audio.numberOfChannels > 8)
          throw new MediaError("limit-exceeded", "Decoded audio exceeds the duration or channel limit.");

        const peaks = Array<number>(Math.min(sampleCount, audio.length)).fill(0);

        // Reduce each channel independently and retain its maximum contribution to
        // every shared waveform bucket. This avoids cancellation between channel signals.
        for (let channel = 0; channel < audio.numberOfChannels; channel++) {
          const values = measureAudioWaveform(audio.getChannelData(channel), sampleCount);

          for (let i = 0; i < values.length; i++) peaks[i] = Math.max(peaks[i]!, values[i]!);
        }

        return Object.freeze(peaks);
      })(),
      deadline,
      "Audio decoding did not finish.",
      signal,
      "audio-decode"
    );
  } catch (error) {
    // Translate native decoding failures into the library's format compatibility error.
    if ((error as { name?: string })?.name === "EncodingError")
      throw new MediaError("format-unsupported", "The audio file could not be decoded.", error, "audio-decode");

    throw normalizeError(error, "unexpected", "audio-decode");
  } finally {
    // Prevent any pending native operation from continuing waveform processing
    // after successful completion, failure, cancellation or timeout.
    finished = true;
  }
}
