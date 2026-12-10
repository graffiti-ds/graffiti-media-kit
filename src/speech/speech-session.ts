/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides resource and result bookkeeping for one logical speech recognition session.
 *
 * A logical session may span several native recognition instances when automatic restarts are
 * enabled. The session retains committed transcripts, startup and completion promises, the selected
 * processing mode and the original duration budget across those instances.
 *
 * The public recognition controller decides lifecycle transitions, restart scheduling and terminal
 * notifications. This module owns the associated timers and native engine references.
 */

import { MediaError } from "../shared/media-error.js";
import { DEFAULT_STOP_TIMEOUT_MS, deferred, invalidState } from "../internal/async.js";
import { abortSessionOperations } from "../internal/session.js";
import type { NativeSpeechConstructor, NativeSpeechEvent } from "./speech-api.js";
import { createSpeechEngine } from "./speech-engine.js";
import type { SpeechRecognitionOptions } from "./speech-recognizer.js";
import { speechResult, snapshotSpeechSegments, type SpeechResult, type SpeechSegment } from "./speech-results.js";

/** Default delay before automatically restarting native recognition, in milliseconds. */
const DEFAULT_RESTART_DELAY_MS = 250;

/** Minimum restart delay to prevent excessively frequent native recognition initialization. */
const MIN_RESTART_DELAY_MS = 100;

/** Maximum number of automatic restarts permitted within a logical recognition session. */
const MAX_RESTARTS = 100;

/** Validates and resolves the restart budget and delay for a logical session. */
export function speechRestartOptions(options: Partial<SpeechRecognitionOptions>) {
  const maxRestarts = options.maxRestarts ?? 0;
  const restartDelayMs = options.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS;

  // Bound automatic restart behavior and require continuous recognition when it is enabled.
  if (!Number.isInteger(maxRestarts) || maxRestarts < 0 || maxRestarts > MAX_RESTARTS)
    throw new MediaError("invalid-options", `maxRestarts must be an integer between 0 and ${MAX_RESTARTS}.`);

  if (restartDelayMs < MIN_RESTART_DELAY_MS)
    throw new MediaError("invalid-options", `restartDelayMs must be at least ${MIN_RESTART_DELAY_MS}.`);

  if (maxRestarts && options.continuous === false)
    throw new MediaError("invalid-options", "Automatic restarts require continuous recognition.");

  return { maxRestarts, restartDelayMs };
}

/**
 * Resources and lifecycle bookkeeping associated with an individual logical recognition session.
 *
 * A logical session may create multiple native recognition instances while retaining the same
 * completion promise, processing policy, duration budget and accumulated finalized results.
 */
export interface SpeechSession {
  /** Internal cancellation controller shared by the logical recognition session. */
  abort: AbortController;

  /** Removes the listener associated with the caller's cancellation signal. */
  detachAbort?: () => void;

  /** Native engine currently associated with the session. */
  engine: ReturnType<typeof createSpeechEngine> | undefined;

  /** Deferred promise settled when initial recognition startup succeeds or fails. */
  started: ReturnType<typeof deferred<void>>;

  /** Deferred completion promise shared across all native recognition restarts. */
  done: ReturnType<typeof deferred<SpeechResult>>;

  /** Timer used for startup deadlines, restart delays and finalization deadlines. */
  timer?: ReturnType<typeof setTimeout>;

  /** Timer enforcing the logical session's maximum duration. */
  durationTimer?: ReturnType<typeof setTimeout>;

  /** Monotonic timestamp at which the logical session's duration budget expires. */
  deadline?: number;

  /** Processing mode selected once for the logical recognition session. */
  processing?: "local" | "browser-default";

  /** Retained failure used to propagate termination errors to pending startup operations. */
  failure?: MediaError;

  /** Maximum waiting time for native recognition finalization, in milliseconds. */
  stopTimeoutMs: number;

  /** Whether the first native recognition instance has successfully started. */
  hasStarted: boolean;

  /** Number of automatic native recognition restarts scheduled so far. */
  restarts: number;

  /** Requested termination reason when graceful native recognition shutdown begins. */
  stopReason?: "stopped" | "duration-limit";

  /** Creates a fresh native engine and resets its result sequence. */
  createEngine(ctor: NativeSpeechConstructor): ReturnType<typeof createSpeechEngine>;

  /** Invalidates and releases the current native engine. */
  releaseEngine(abort: boolean): void;

  /** Checks the original logical session duration budget against a monotonic clock. */
  durationExpired(): boolean;

  /** Starts the duration budget and settles initial startup once, not on native restarts. */
  markStarted(maxDurationMs: number | undefined, onExpire: () => void): void;

  /** Processes a native result and returns a snapshot with newly committed segments. */
  acceptResult(event: NativeSpeechEvent): {
    result: SpeechResult;
    finalizedSegments: readonly SpeechSegment[];
    finalizedTranscript: string;
  };

  /** Discards provisional text while retaining committed results. */
  discardInterim(result: SpeechResult): SpeechResult;

  /** Releases cancellation listeners, deadlines and native resources. */
  release(error: MediaError | undefined, abortNative: boolean): void;
}

/**
 * Creates an independent logical recognition session without allocating a native recognizer.
 *
 * The session tracks committed segments across native engine replacements. Provisional text
 * belongs to the current engine only. The duration budget starts when the first native engine
 * successfully starts and is not reset by automatic restarts.
 *
 * @param stopTimeoutMs - Maximum time allowed for finalization, in milliseconds.
 * @returns Logical session containing resource ownership and result bookkeeping.
 */
export function createSpeechSession(stopTimeoutMs = DEFAULT_STOP_TIMEOUT_MS): SpeechSession {
  const finals: SpeechSegment[] = [];
  let nativeFinalCount = 0;

  const session: SpeechSession = {
    abort: new AbortController(),
    started: deferred<void>(),
    done: deferred<SpeechResult>(),
    engine: undefined,
    stopTimeoutMs,
    hasStarted: false,
    restarts: 0,

    createEngine(ctor) {
      if (session.engine || session.abort.signal.aborted) throw invalidState();
      const engine = createSpeechEngine(new ctor());
      session.engine = engine;
      nativeFinalCount = 0;
      return engine;
    },

    releaseEngine(abort) {
      const engine = session.engine;
      session.engine = undefined;
      engine?.release(abort);
    },

    durationExpired() {
      return session.deadline !== undefined && performance.now() >= session.deadline;
    },

    markStarted(maxDurationMs, onExpire) {
      if (session.hasStarted) return;
      session.hasStarted = true;
      if (maxDurationMs !== undefined) {
        session.deadline = performance.now() + maxDurationMs;
        session.durationTimer = setTimeout(onExpire, maxDurationMs);
      }
      session.started.resolve();
    },

    acceptResult(event) {
      const segments = snapshotSpeechSegments(event);
      const nativeFinals = segments.filter((segment) => segment.final);
      const delta = Object.freeze(nativeFinals.slice(nativeFinalCount));
      nativeFinalCount = Math.max(nativeFinalCount, nativeFinals.length);
      finals.push(...delta);

      return {
        result: speechResult([...finals, ...segments.filter((segment) => !segment.final)]),
        finalizedSegments: delta,
        finalizedTranscript: delta.map((segment) => segment.text).join("")
      };
    },

    discardInterim(result) {
      return result.segments.some((segment) => !segment.final) ? speechResult(finals) : result;
    },

    release(error, abortNative) {
      abortSessionOperations(session, error);
      clearTimeout(session.timer);
      clearTimeout(session.durationTimer);
      delete session.timer;
      delete session.durationTimer;
      session.releaseEngine(abortNative);
    }
  };
  return session;
}
