/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides utilities for verifying and observing native Web Audio processing clock
 * progression.
 *
 * A running audio context does not necessarily guarantee that audio processing is
 * progressing. Observing AudioContext.currentTime provides additional evidence that
 * the native audio processing environment is operational.
 *
 * Clock observation is independent of audio signal amplitude. A silent microphone
 * is therefore not interpreted as a processing failure.
 *
 * These utilities operate on existing audio contexts without acquiring media hardware,
 * changing audio graph configuration or taking ownership of native audio resources.
 */

import { MediaError } from "../shared/media-error.js";
import { abortError } from "../internal/async.js";

/**
 * Default time, in milliseconds, allowed for a running audio context to demonstrate
 * processing clock progression before being considered stalled.
 */
export const DEFAULT_AUDIO_STALL_TIMEOUT_MS = 3000;

/**
 * Creates a stateful observer for native audio processing clock progression.
 *
 * The observer compares successive values of AudioContext.currentTime and tracks
 * the elapsed time since the last confirmed processing progress.
 *
 * Each observation produces one of three results:
 *
 * - progressing indicates that the native audio processing clock has advanced.
 * - waiting indicates that progression cannot currently be confirmed.
 * - stalled indicates that the configured stall deadline has been exceeded.
 *
 * Suspended contexts, hidden documents and long JavaScript scheduling gaps reset
 * the observation baseline to avoid incorrectly classifying temporary interruptions
 * or browser scheduling restrictions as processing failures.
 *
 * The observer does not create timers or automatically sample the audio context.
 * The caller determines when observations are performed and can explicitly reset
 * the observation baseline when monitoring conditions change.
 *
 * @param context - Existing native audio context to observe.
 * @param stallMs - Maximum time without confirmed processing progress, in milliseconds.
 * @returns Stateful observer providing sampling and baseline reset operations.
 */
export function observeAudioClock(context: AudioContext, stallMs: number) {
  let previous = context.currentTime;
  let progressedAt = performance.now();
  let observedAt = progressedAt;

  return {
    /**
     * Resets the observation baseline using the current native audio processing clock.
     *
     * Use this operation after context resumption or other changes that invalidate
     * previously collected timing information.
     */
    reset() {
      previous = context.currentTime;
      progressedAt = observedAt = performance.now();
    },

    /**
     * Evaluates native audio processing progress since the previous observation.
     *
     * A finite, increasing clock value confirms processing progress only while the
     * audio context reports a running state.
     *
     * Temporary interruptions and scheduling restrictions are treated as waiting
     * conditions rather than immediate processing failures.
     *
     * @returns Current processing clock observation.
     */
    sample(): "progressing" | "waiting" | "stalled" {
      const now = performance.now();
      const time = context.currentTime;
      const gap = now - observedAt;
      observedAt = now;

      if (context.state === "running" && Number.isFinite(time) && time > previous) {
        previous = time;
        progressedAt = now;
        return "progressing";
      }

      // Reset the observation baseline when suspension or scheduling restrictions make
      // elapsed wall-clock time unreliable as evidence of a processing stall.
      // A progressing background context remains eligible for normal measurements.
      if (context.state !== "running" || document.visibilityState === "hidden" || gap > stallMs) {
        previous = time;
        progressedAt = now;
        return "waiting";
      }

      return now - progressedAt >= stallMs ? "stalled" : "waiting";
    }
  };
}

/**
 * Waits for confirmed advancement of the native audio processing clock.
 *
 * This operation periodically inspects AudioContext.currentTime until the clock
 * advances while the context is running, the configured deadline expires, the
 * context closes or the caller cancels the observation.
 *
 * A running context that does not demonstrate processing progress before the deadline
 * is classified as stalled when the document is visible. Other unsuccessful deadline
 * observations are classified as timeouts because suspension or browser scheduling
 * restrictions may prevent reliable verification.
 *
 * The operation removes its observation timer, deadline timer and cancellation
 * listener before settling the returned promise.
 *
 * This utility does not resume, suspend or close the supplied audio context.
 * Ownership and lifecycle management remain the responsibility of the caller.
 *
 * @param context - Existing native audio context whose processing clock is verified.
 * @param timeout - Maximum verification duration, in milliseconds.
 * @param signal - Optional cancellation signal for the pending verification.
 * @returns A promise resolving when native audio processing progress is confirmed.
 * @throws {MediaError} If verification fails, times out or is cancelled.
 */
export function waitForAudioClock(context: AudioContext, timeout: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const initial = context.currentTime;
    let timer: ReturnType<typeof setInterval> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;

    // Centralize promise settlement and observation resource cleanup so successful
    // verification, native failure, timeout and cancellation follow the same path.
    const finish = (error?: MediaError) => {
      clearInterval(timer);
      clearTimeout(deadline);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };

    const abort = () => finish(abortError(signal!));

    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });

    // Inspect the native clock at short intervals to detect processing progress without
    // depending on audio samples, signal amplitude or application rendering activity.
    timer = setInterval(
      () => {
        if (context.state === "closed") {
          finish(
            new MediaError(
              "audio-context-unavailable",
              "Audio context closed during verification.",
              undefined,
              "audio-context-runtime"
            )
          );
        } else if (context.state === "running" && context.currentTime > initial) {
          finish();
        }
      },
      Math.min(20, timeout)
    );

    deadline = setTimeout(() => {
      // Check the native clock once more because browser timer throttling may have
      // prevented the observation interval from executing before the deadline.
      if (context.state === "running" && context.currentTime > initial) return finish();

      // Classify missing progression as a processing stall only when the context is
      // running and the document is visible. Otherwise report an inconclusive timeout.
      finish(
        new MediaError(
          context.state === "running" && document.visibilityState !== "hidden" ? "processing-stalled" : "timeout",
          "Audio processing clock did not advance before the deadline.",
          undefined,
          "audio-context-runtime"
        )
      );
    }, timeout);
  });
}
