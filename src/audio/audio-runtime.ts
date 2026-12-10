/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides explicit runtime verification of the native Web Audio processing environment.
 *
 * Unlike passive browser capability detection, runtime verification creates a temporary
 * audio context and checks whether its native processing clock actually advances.
 * This allows applications to distinguish API availability from operational availability.
 *
 * The verification uses a muted oscillator without acquiring a microphone, requesting
 * device permissions or intentionally producing audible sound.
 *
 * Temporary audio resources are owned by the probe. Resource release is attempted on
 * every execution path, including cancellation, activation failure and processing timeout.
 * Results are not cached because runtime conditions may change between invocations.
 */

import { normalizeError } from "../shared/media-error.js";
import { checkAbort } from "../internal/async.js";
import { requireBrowser } from "../internal/environment.js";
import { timeoutMs } from "../internal/validation.js";
import type { MediaRuntimeResult } from "../shared/media-runtime.js";
import { waitForAudioClock } from "./audio-clock.js";
import { closeAudioContext, createSilentAudioContext, verifyAudioContextActivation } from "./audio-context.js";

/**
 * Configures an explicit Web Audio runtime probe without acquiring a microphone.
 */
export interface AudioRuntimeProbeOptions {
  /**
   * Maximum time allowed for audio context activation and processing clock verification,
   * in milliseconds. Defaults to 5000. Resource cleanup has a separate deadline.
   */
  timeoutMs?: number;

  /**
   * Cancels the pending observation. Cancellation does not prevent the probe from attempting
   * to release its native audio resources.
   */
  signal?: AbortSignal;
}

/**
 * Snapshot of native audio context information collected during runtime verification.
 *
 * The snapshot reflects the context before its temporary resources are released.
 * It remains available for diagnostic purposes after the context has been closed.
 */
export interface AudioRuntimeDetails {
  /**
   * Native context state at the time of the observation, including the interrupted state
   * exposed by some browser implementations.
   */
  readonly contextState: AudioContextState | "interrupted";

  /** Native audio processing sample rate, in samples per second. */
  readonly sampleRate: number;

  /** Whether advancement of the native audio processing clock was verified. */
  readonly clockAdvancing: boolean;
}

/**
 * Verifies whether the browser can establish a functioning Web Audio processing environment.
 *
 * The probe creates a temporary audio context, connects a zero-gain oscillator to its
 * destination, attempts context activation and verifies that the native processing clock
 * advances within the configured deadline.
 *
 * Invoke this function directly from a user interaction because browser audio activation
 * policies may prevent an audio context from starting without user activation.
 *
 * A successful result confirms native audio processing, but does not establish physical
 * speaker output, microphone availability, recording encoder functionality or speech
 * recognition availability.
 *
 * Operational failures are returned as structured diagnostic results. Suspended or
 * interrupted contexts, permission restrictions and processing failures are classified
 * according to observable browser behavior without inferring an operating system cause.
 *
 * Resource cleanup is attempted on every execution path using a separate bounded deadline.
 * A successful processing observation is reported as unsuccessful if native context
 * closure cannot be confirmed.
 *
 * Invalid options and explicit cancellation reject the promise instead of returning
 * an unsuccessful runtime observation.
 *
 * @param options - Activation deadline and optional cancellation signal.
 * @returns A promise resolving to the observed runtime status, operation identifier and
 * available diagnostic details.
 * @throws {MediaError} If the options are invalid or the operation is cancelled.
 */
export async function probeAudioRuntime(
  options: AudioRuntimeProbeOptions = {}
): Promise<MediaRuntimeResult<AudioRuntimeDetails>> {
  timeoutMs(options.timeoutMs, "timeoutMs");
  const signal = options.signal;
  checkAbort(signal);

  // Context activation and clock verification share one deadline so that each asynchronous
  // operation cannot independently consume the entire configured timeout.
  const deadline = performance.now() + (options.timeoutMs ?? 5000);
  let context: AudioContext | undefined;
  let oscillator: OscillatorNode | undefined;
  let gain: GainNode | undefined;
  let operation: MediaRuntimeResult["operation"] = "audio-context-create";
  let advancing = false;
  let result: MediaRuntimeResult<AudioRuntimeDetails>;

  /**
   * Captures an immutable snapshot of the native context before resource cleanup.
   *
   * Diagnostic details are unavailable if native context creation has not succeeded.
   *
   * @returns Observed context information, or undefined if no context exists.
   */
  const details = (): AudioRuntimeDetails | undefined =>
    context
      ? Object.freeze({
          contextState: context.state,
          sampleRate: context.sampleRate,
          clockAdvancing: advancing
        })
      : undefined;

  try {
    requireBrowser();
    context = createSilentAudioContext();

    // Connect a continuously processing but muted audio graph to the native destination.
    // This verifies the processing environment independently of microphone input and signal
    // amplitude.
    oscillator = context.createOscillator();
    gain = context.createGain();
    gain.gain.value = 0;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();

    // Attempt activation before yielding control to preserve the original user activation
    // wherever the browser requires it.
    operation = "audio-context-resume";
    await verifyAudioContextActivation(context, Math.max(1, deadline - performance.now()), signal);
    checkAbort(signal);

    // A running context alone does not establish that native audio processing is progressing.
    operation = "audio-context-runtime";
    await waitForAudioClock(context, Math.max(1, deadline - performance.now()), signal);
    advancing = true;
    result = { operation, status: "available", details: details()! };
  } catch (failure) {
    // Explicit cancellation takes precedence over an unsuccessful runtime observation.
    checkAbort(signal);
    const error = normalizeError(failure, "audio-context-unavailable", operation);
    const observation = details();

    // Distinguish permission restrictions, temporary context interruptions and unsuccessful
    // runtime verification without claiming knowledge of the underlying operating system
    // audio infrastructure.
    result = {
      operation: error.operation ?? operation,
      status:
        error.code === "permission-denied" || error.code === "insecure-context"
          ? "blocked"
          : error.code === "timeout"
            ? observation?.contextState === "suspended" || observation?.contextState === "interrupted"
              ? "interrupted"
              : "timeout"
            : "unavailable",
      ...(observation ? { details: observation } : {}),
      error
    };
  } finally {
    // Attempt each cleanup operation independently. A failed node operation must not prevent
    // the remaining nodes from being disconnected or the native context from being closed.
    try {
      oscillator?.stop();
    } catch {
      /* The oscillator may not have started. */
    }
    try {
      oscillator?.disconnect();
    } catch {
      /* Still attempt context closure. */
    }
    try {
      gain?.disconnect();
    } catch {
      /* Still attempt context closure. */
    }

    if (context && context.state !== "closed") {
      try {
        // Cleanup uses an independent deadline and ignores the observation's cancellation
        // signal so that cancellation cannot prevent native resource release attempts.
        await closeAudioContext(context);
      } catch (failure) {
        // Preserve the observed runtime details, but report the cleanup failure as the final
        // outcome. Successful audio processing does not establish successful resource release.
        const error = normalizeError(failure, "audio-context-unavailable", "audio-context-close");
        result = {
          ...result!,
          operation: "audio-context-close",
          status: error.code === "timeout" ? "timeout" : "unavailable",
          error
        };
      }
    }
  }

  // Cancellation may have occurred while native resource cleanup was pending.
  checkAbort(signal);
  return Object.freeze(result);
}
