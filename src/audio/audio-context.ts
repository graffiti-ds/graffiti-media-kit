/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared native audio context creation, activation and closure utilities.
 *
 * Silent processing prefers a context without an output device when supported by the browser.
 * A conventional context is used as a fallback; callers remain responsible for muting the graph.
 * Native running state is checked independently of resume promise settlement, and context closure
 * is bounded and verified explicitly.
 *
 * These utilities do not acquire a microphone or select a physical output device. Callers retain
 * ownership of the context and must verify processing clock progression when operational evidence
 * is required.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { abortable, abortError, bounded, deferred, DEFAULT_STOP_TIMEOUT_MS } from "../internal/async.js";

/**
 * Creates a real-time context, preferring processing without an output device when
 * the browser exposes the sink selection API. Older DOM declarations may not yet
 * describe the constructor's sinkId option, so keep its type local to this module.
 *
 * A rejected sinkless constructor falls back synchronously to a conventional context
 * while the original user activation is still available. An accepted constructor is
 * not proof of operational availability; callers must verify its processing clock.
 *
 * @returns Newly allocated native audio context owned by the caller.
 * @throws {MediaError} If the browser does not support Web Audio or context creation fails.
 */
export function createSilentAudioContext(): AudioContext {
  try {
    if (typeof AudioContext === "undefined")
      throw new MediaError("unsupported", "Web Audio is unavailable.", undefined, "audio-context-create");

    if ("sinkId" in AudioContext.prototype && "setSinkId" in AudioContext.prototype) {
      const options: AudioContextOptions & { sinkId: { type: "none" } } = { sinkId: { type: "none" } };
      try {
        return new AudioContext(options);
      } catch {
        // Some implementations expose the API but reject this constructor option.
        // The conventional graph remains muted by its caller.
      }
    }
    return new AudioContext();
  } catch (failure) {
    throw normalizeError(failure, "audio-context-unavailable", "audio-context-create");
  }
}

/**
 * Requests activation synchronously and accepts native running-state evidence even when
 * the resume promise remains pending. A settled resume alone is not sufficient.
 * The supplied state observer belongs to the caller's context lifecycle.
 *
 * @param context - Existing audio context to activate.
 * @param running - Promise observing the native running state.
 * @param reconcile - Callback that reconciles the caller's state observer.
 * @param signal - Optional cancellation signal.
 * @returns Promise resolving when native running state is confirmed.
 */
export async function resumeAudioContext(
  context: AudioContext,
  running: Promise<void>,
  reconcile: () => void,
  signal?: AbortSignal
): Promise<void> {
  const wait = (promise: Promise<void>) => (signal ? abortable(promise, signal) : promise);
  try {
    if (signal?.aborted) throw abortError(signal);
    reconcile();
    if (signal?.aborted) throw abortError(signal);
    if (context.state === "running") return;
    if (context.state === "closed")
      throw new MediaError(
        "audio-context-unavailable",
        "Audio context closed during activation.",
        undefined,
        "audio-context-resume"
      );
    await wait(Promise.race([context.resume(), running]));
    reconcile();
    await wait(running);
  } catch (failure) {
    throw normalizeError(failure, "audio-context-unavailable", "audio-context-resume");
  }
}

/**
 * Confirms activation for a short-lived diagnostic context. The bounded observation
 * releases its state listener and polling timer even if native resume never settles.
 *
 * @param context - Diagnostic context owned by the caller.
 * @param timeout - Maximum activation verification duration, in milliseconds.
 * @param signal - Optional cancellation signal.
 * @returns Promise resolving when activation is confirmed.
 * @throws {MediaError} If activation fails, is cancelled or exceeds the deadline.
 */
export async function verifyAudioContextActivation(
  context: AudioContext,
  timeout: number,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) throw abortError(signal);
  if (context.state === "running") return;

  const running = deferred<void>();
  const reconcile = () => {
    if (context.state === "running") running.resolve();
    else if (context.state === "closed")
      running.reject(
        new MediaError(
          "audio-context-unavailable",
          "Audio context closed during activation.",
          undefined,
          "audio-context-resume"
        )
      );
  };
  context.addEventListener("statechange", reconcile);
  const timer = setInterval(reconcile, Math.min(20, timeout));
  try {
    await bounded(
      resumeAudioContext(context, running.promise, reconcile, signal),
      timeout,
      "Audio context did not resume.",
      signal,
      "audio-context-resume"
    );
  } finally {
    clearInterval(timer);
    context.removeEventListener("statechange", reconcile);
    // Settle any internal wait left pending after the deadline, without closing the
    // context here. Resource ownership and closure remain with the caller.
    running.reject(new MediaError("timeout", "Audio activation observation ended.", undefined, "audio-context-resume"));
  }
}

/**
 * Closes a native audio context within the shared shutdown deadline.
 *
 * An already closed context requires no further work. A resolved native close promise
 * is not sufficient unless the context also reports the closed state.
 *
 * @param context - Audio context to close.
 * @returns Promise resolving when closure is confirmed.
 */
export async function closeAudioContext(context: AudioContext): Promise<void> {
  if (context.state === "closed") return;
  await bounded(
    context.close(),
    DEFAULT_STOP_TIMEOUT_MS,
    "Audio context did not close.",
    undefined,
    "audio-context-close"
  );
  if ((context.state as AudioContextState) !== "closed")
    throw new MediaError(
      "audio-context-unavailable",
      "Audio context closure was not confirmed.",
      undefined,
      "audio-context-close"
    );
}
