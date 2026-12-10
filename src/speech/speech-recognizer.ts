/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides a reusable, headless speech recognition controller based on the native Web Speech API.
 *
 * The controller manages speech-to-text sessions, incremental recognition results, native activity
 * notifications, cancellation, duration limits and optional automatic recognition restarts.
 *
 * On-device processing is required by default. Applications can explicitly permit remote fallback
 * or delegate processing decisions to the browser. The controller never installs language resources
 * automatically or switches processing modes in response to a runtime recognition failure.
 *
 * A logical recognition session may span multiple native recognition instances. Finalized text is
 * retained across automatic restarts, while provisional results are discarded when a native
 * recognition instance ends.
 *
 * The controller is independent of audio recording, text editors and user interface frameworks.
 */

import { MediaError } from "../shared/media-error.js";
import {
  checkAbort,
  observeAbort,
  abortError,
  cancelled,
  DEFAULT_STARTUP_TIMEOUT_MS,
  invalidState
} from "../internal/async.js";
import { events } from "../internal/events.js";
import { healthObserver } from "../internal/health.js";
import { createLifecycle } from "../internal/lifecycle.js";
import { createSessionSlot } from "../internal/session.js";
import type { MediaHealthObservable } from "../shared/media-health.js";
import { requireBrowser } from "../internal/environment.js";
import { timeoutMs } from "../internal/validation.js";
import {
  normalizeSpeechError,
  speechConstructor,
  type NativeSpeechEvent
} from "./speech-api.js";
import {
  canonicalLanguages,
  validateSpeechQuality,
  type SpeechRecognitionQuality
} from "./speech-languages.js";
import {
  emptySpeechResult,
  type SpeechResult,
  type SpeechSegment
} from "./speech-results.js";
import { recognitionError, type createSpeechEngine } from "./speech-engine.js";
import { selectSpeechProcessing, speechProcessingPolicy } from "./speech-policy.js";
import { createSpeechSession, speechRestartOptions, type SpeechSession } from "./speech-session.js";
import { mergeOptions, snapshotDefaults } from "../internal/options.js";
import type { MediaFinalizationOptions, MediaSessionEvent, MediaSessionState, MediaSubscription } from "../shared/media-session.js";

/**
 * Determines where speech recognition may be performed.
 *
 * - `local-only`: Require native on-device processing. Fail if local processing cannot be enabled
 *   or the requested local language is explicitly reported as unavailable.
 * - `local-preferred`: Prefer on-device processing. Permit browser-default processing only when
 *   the current session explicitly authorizes remote fallback.
 * - `browser-default`: Delegate processing decisions to the browser, which may use a remote speech
 *   recognition service.
 *
 * The default policy is "local-only". The selected processing mode remains fixed throughout a
 * logical recognition session, including automatic restarts.
 */
export type SpeechProcessingPolicy = "local-only" | "local-preferred" | "browser-default";

/**
 * Configures an individual speech recognition session.
 *
 * Recognition settings can be supplied as persistent controller defaults or overridden when
 * starting a session. Cancellation signals and remote fallback authorization are session-specific
 * and must not be retained as controller defaults.
 */
export interface SpeechRecognitionOptions extends MediaFinalizationOptions {
  /**
   * Language to recognize, expressed as a BCP 47 language tag.
   *
   * For example, "en-US", "de-DE" or "fr-FR". The language identifier is validated and
   * canonicalized before being passed to the native recognition engine.
   */
  language: string;

  /**
   * Processing policy controlling the use of local and potentially remote recognition services.
   *
   * Defaults to "local-only".
   */
  policy?: SpeechProcessingPolicy;

  /**
   * Explicitly authorizes remote fallback when using the "local-preferred" processing policy.
   *
   * Must be supplied for each session that permits fallback. This option does not override the
   * "local-only" policy. Selecting "browser-default" directly delegates processing decisions
   * to the browser without requiring this additional authorization flag.
   */
  allowRemote?: boolean;

  /**
   * Whether the native recognizer should continue beyond an individual recognition result.
   *
   * Defaults to true. Continuous recognition does not guarantee that the browser will keep
   * recognition active indefinitely. Automatic restarts can compensate for normal native ends.
   */
  continuous?: boolean;

  /**
   * Whether provisional recognition results should be emitted before finalization.
   *
   * Defaults to true. Interim results may change as recognition progresses and should not be
   * permanently inserted into application content.
   */
  interimResults?: boolean;

  /**
   * Preferred recognition quality for browser implementations supporting this option.
   *
   * Defaults to "dictation". The same quality preference is used when inspecting local language
   * availability and configuring the native recognizer.
   */
  quality?: SpeechRecognitionQuality;

  /**
   * Maximum logical recognition duration, in milliseconds.
   *
   * The duration budget begins with the first native start event and includes subsequent native
   * recognition periods and automatic restart delays.
   *
   * Reaching the limit initiates normal session termination, preserving finalized recognition
   * results. Native finalization may continue beyond the configured duration budget.
   */
  maxDurationMs?: number;

  /**
   * Maximum number of automatic restarts following normal native recognition ends.
   *
   * Defaults to zero, disabling automatic restarts. Must be an integer between zero and 100.
   * Automatic restarts require continuous recognition and are not attempted after native errors.
   */
  maxRestarts?: number;

  /**
   * Delay before starting another native recognition instance, in milliseconds.
   *
   * Defaults to 250 milliseconds and must be at least 100 milliseconds. The delay contributes
   * to the logical session's duration budget.
   */
  restartDelayMs?: number;
}

/**
 * Default configuration shared by recognition sessions created by the same controller.
 *
 * All ordinary recognition options are optional because they can be supplied when starting
 * an individual session. A recognition language must be available in the effective configuration.
 *
 * Cancellation signals and remote fallback authorization are excluded to prevent implicit reuse
 * of session-specific resources or privacy decisions.
 */
export type SpeechRecognitionDefaults = Partial<Omit<SpeechRecognitionOptions, "signal" | "allowRemote">> & {
  signal?: never;
  allowRemote?: never;
};

/**
 * Native recognition activity notifications exposed through the controller's event model.
 *
 * Audio, sound and speech events represent different stages of native recognition activity.
 * A no-match event indicates that the recognition engine did not produce a sufficiently
 * recognizable result.
 *
 * Availability, timing and ordering depend on the browser and recognition engine. Applications
 * should treat these events as informational rather than as authoritative lifecycle transitions.
 */
export type SpeechActivityEventType =
  | "audio-start"
  | "audio-end"
  | "sound-start"
  | "sound-end"
  | "speech-start"
  | "speech-end"
  | "no-match";

/**
 * Describes why a logical speech recognition session terminated.
 *
 * - `stopped`: The caller requested normal recognition termination.
 * - `native-ended`: Native recognition ended normally without automatic restarts being enabled.
 * - `duration-limit`: The configured logical session duration budget expired.
 * - `restart-limit`: The configured number of automatic restarts was exhausted.
 * - `cancelled`: The session was explicitly cancelled.
 * - `error`: Recognition failed because of a browser, device, permission or processing error.
 */
export type SpeechTerminationReason =
  | "stopped"
  | "native-ended"
  | "duration-limit"
  | "restart-limit"
  | "cancelled"
  | "error";

/**
 * Immutable terminal snapshot of a completed, cancelled or failed recognition session.
 *
 * The snapshot is retained until another session is accepted, the idle controller is cancelled
 * or the controller is disposed.
 *
 * Successful and failed sessions retain finalized recognition results. Explicit cancellation
 * discards both finalized and provisional text.
 */
export interface SpeechTermination {
  /** Reason why the logical recognition session terminated. */
  readonly reason: SpeechTerminationReason;

  /** Recognition result retained when the session terminated. */
  readonly result: SpeechResult;

  /**
   * Number of automatic restarts scheduled during the logical session.
   *
   * Includes scheduled restarts whose delay was interrupted before another native recognition
   * instance could start.
   */
  readonly restarts: number;

  /** Normalized error associated with a failed or cancelled session. */
  readonly error?: MediaError;
}

/**
 * Events emitted by a speech recognition controller.
 *
 * In addition to common media lifecycle and error events, the controller exposes:
 *
 * - `result`: Current recognition snapshot and newly finalized text.
 * - Native activity events: Informational notifications about recognition activity.
 * - `restart`: A scheduled automatic restart of native recognition.
 * - `end`: Successful completion of the logical recognition session.
 * - `terminated`: Terminal snapshot describing successful completion, failure or cancellation.
 *
 * Newly finalized segments are reported separately from the complete recognition result so
 * applications can insert committed text incrementally without duplicating earlier results.
 */
export type SpeechRecognitionEvent =
  | MediaSessionEvent
  | { type: "result"; result: SpeechResult; finalizedSegments: readonly SpeechSegment[]; finalizedTranscript: string }
  | { type: SpeechActivityEventType }
  | { type: "restart"; attempt: number; delayMs: number }
  | { type: "end"; result: SpeechResult; reason: SpeechTerminationReason }
  | { type: "terminated"; termination: SpeechTermination };

/**
 * Reusable, framework-independent speech-to-text controller.
 *
 * The controller coordinates one logical recognition session at a time. Applications subscribe
 * to recognition results and lifecycle events to implement dictation, transcription previews
 * or other speech-driven interactions.
 *
 * The controller does not record audio files, insert text into editors or interpret recognized
 * text as application commands.
 */
export interface SpeechRecognizer extends MediaHealthObservable {
  /** Current lifecycle state of the recognition controller. */
  readonly state: MediaSessionState;

  /**
   * Processing mode selected for the current logical recognition session.
   *
   * "local" indicates that on-device processing has been requested and enabled through the
   * native API. "browser-default" indicates that processing decisions are delegated to the
   * browser and may involve a remote service.
   *
   * Undefined before processing mode selection or when no session exists.
   */
  readonly processing: "local" | "browser-default" | undefined;

  /**
   * Current recognition result.
   *
   * During recognition, the result may contain finalized and provisional text. After normal
   * completion or failure, only finalized text is retained. Explicit cancellation clears it.
   */
  readonly result: SpeechResult;

  /** Terminal snapshot of the most recently terminated session, if available. */
  readonly termination: SpeechTermination | undefined;

  /**
   * Completion promise associated with the latest accepted logical recognition session.
   *
   * Resolves with the finalized recognition result or rejects when the session fails or is
   * cancelled. Automatic native restarts do not replace this promise.
   *
   * Previously captured completion promises remain valid across subsequent logical sessions.
   */
  readonly completion: Promise<SpeechResult> | undefined;

  /** Subscribes to lifecycle, recognition, activity, restart and termination events. */
  subscribe: MediaSubscription<SpeechRecognitionEvent>;

  /**
   * Starts a logical speech recognition session.
   *
   * Combines controller defaults with session-specific overrides, validates the requested
   * processing policy and initializes the native recognition engine. The browser may request
   * microphone permission during initialization.
   *
   * The returned promise normally resolves when the first native start event is received.
   * Session completion is exposed separately through the completion property.
   *
   * @param options - Session-specific configuration overriding controller defaults.
   * @throws {MediaError} If configuration is invalid, initialization fails or the
   *   controller is not idle.
   */
  start(options?: Partial<SpeechRecognitionOptions>): Promise<void>;

  /**
   * Requests normal termination of the current recognition session.
   *
   * Active native recognition is stopped gracefully, allowing the engine to deliver additional
   * finalized results before ending. Pending automatic restarts are cancelled.
   *
   * Stopping before the first native start cancels initialization. Repeated stop requests
   * during finalization return the existing completion promise.
   *
   * If a successful result is retained in the idle state, that result is returned.
   *
   * @returns A promise resolving to the finalized recognition result.
   * @throws {MediaError} If no session or successful retained result is available,
   *   or if recognition finalization fails.
   */
  stop(): Promise<SpeechResult>;

  /**
   * Cancels recognition without committing additional recognition results.
   *
   * An active session is terminated, native resources are released and its completion promise
   * is rejected. All accumulated recognition text is discarded.
   *
   * Calling this method while idle also clears retained results and termination information.
   */
  cancel(): void;

  /**
   * Permanently disposes of the recognition controller.
   *
   * Cancels any current session, clears retained recognition results and completion references,
   * and removes event subscriptions. A disposed controller cannot start another session.
   */
  dispose(): void;
}

/**
 * Creates a reusable speech recognition controller with local-first processing policies.
 *
 * Native browser resources are acquired lazily when a recognition session starts. Controller
 * creation does not request microphone permission, install language resources or initialize
 * a native recognizer.
 *
 * The default processing policy fails closed when on-device processing cannot be enabled.
 * Automatic restarts preserve the originally selected processing mode and finalized text.
 *
 * Session identity checks prevent delayed native events, asynchronous language availability
 * queries and obsolete restart callbacks from modifying a subsequent session.
 *
 * @param defaults - Default options applied to each recognition session.
 * @returns A headless speech recognition controller.
 */
export function createSpeechRecognizer(defaults: SpeechRecognitionDefaults = {}): SpeechRecognizer {
  const configured: Partial<SpeechRecognitionOptions> = snapshotDefaults(defaults, ["signal", "allowRemote"]);

  let completion: Promise<SpeechResult> | undefined;
  const sessions = createSessionSlot<SpeechSession>();
  let result = emptySpeechResult();
  let termination: SpeechTermination | undefined;

  // Distinguish successful retained results from results preserved after a failed session.
  let lastCompleted = false;

  const bus = events<SpeechRecognitionEvent>();
  const health = healthObserver();

  /** Derives health for the logical recognition session. */
  function stageHealth(next: MediaSessionState, error?: MediaError) {
    return next === "idle" && error && error.code !== "cancelled" && error.code !== "no-speech"
      ? health.stage("failed", "session-failed")
      : next === "active"
        ? health.stage("healthy")
        : next === "starting" && sessions.current?.hasStarted
          ? health.stage("unknown", "native-restart")
          : health.stage("unknown");
  }

  const lifecycle = createLifecycle((state) => bus.emit({ type: "state", state }), stageHealth);
  const { setState } = lifecycle;

  /**
   * Terminates a logical recognition session and settles its lifecycle promises.
   *
   * The session is detached before releasing timers, cancellation listeners and native
   * recognition resources. Provisional text is never committed during termination.
   *
   * Explicit cancellation discards all recognition text. Other termination paths preserve
   * finalized segments, including those accumulated before a native recognition failure.
   *
   * A terminal snapshot is retained independently of the current controller state.
   *
   * @param s - Logical recognition session to terminate.
   * @param reason - Reason for terminating the session.
   * @param error - Optional normalized error associated with failure or cancellation.
   * @param next - Lifecycle state to enter after termination.
   * @param abortNative - Whether to explicitly abort the native recognition instance.
   */
  function finish(
    s: SpeechSession,
    reason: SpeechTerminationReason,
    error?: MediaError,
    next: "idle" | "disposed" = "idle",
    abortNative = error !== undefined
  ) {
    if (sessions.current !== s) return;

    sessions.detach();

    s.release(error, abortNative);

    // Never commit provisional text, including across native restarts.
    result = error?.code === "cancelled" ? emptySpeechResult() : s.discardInterim(result);

    const terminal: SpeechTermination = Object.freeze({
      reason,
      result,
      restarts: s.restarts,
      ...(error ? { error } : {})
    });

    termination = terminal;

    // Settle both lifecycle promises so neither startup nor completion remains pending after
    // session termination.
    if (error) {
      s.failure = error;
      s.started.reject(error);
      s.done.reject(error);
      lastCompleted = false;
    } else {
      s.started.resolve();
      s.done.resolve(result);
      lastCompleted = true;
    }

    setState(next, error);

    // Lifecycle subscribers may synchronously start another session, clear the retained result
    // or dispose of the controller. Suppress terminal notifications belonging to obsolete state.
    if (termination !== terminal || lifecycle.state !== next || sessions.current) return;

    if (error && error.code !== "cancelled") bus.emit({ type: "error", error });
    else if (!error) bus.emit({ type: "end", result: terminal.result, reason });

    // Recheck identity after the preceding event because its subscribers may also change state.
    if (termination === terminal && lifecycle.state === next && !sessions.current) bus.emit({ type: "terminated", termination: terminal });
  }

  /**
   * Terminates a recognition session because of a failure or explicit cancellation.
   *
   * Cancellation is distinguished from other errors so applications can handle expected
   * termination without treating it as a recognition failure.
   *
   * @param s - Logical recognition session that failed or was cancelled.
   * @param error - Normalized error describing the termination reason.
   * @param next - Lifecycle state to enter after termination.
   */
  function fail(s: SpeechSession, error: MediaError, next: "idle" | "disposed" = "idle") {
    finish(s, error.code === "cancelled" ? "cancelled" : "error", error, next);
  }

  /**
   * Requests graceful termination of a logical recognition session.
   *
   * Active native recognition is allowed to deliver its remaining finalized results before
   * ending. A finalization deadline prevents missing native end events from leaving the
   * session pending indefinitely.
   *
   * If recognition has not started yet, stopping cancels initialization. If the session is
   * waiting for an automatic restart, previously finalized text is returned without waiting
   * for another native recognition instance.
   *
   * @param s - Logical recognition session to stop.
   * @param reason - Reason for initiating normal recognition termination.
   * @returns A promise resolving to the finalized recognition result.
   */
  function requestStop(s: SpeechSession, reason: "stopped" | "duration-limit"): Promise<SpeechResult> {
    // Repeated stop requests share the existing logical session completion promise.
    if (sessions.current !== s || lifecycle.state === "stopping") return s.done.promise;

    if (lifecycle.state === "starting") {
      if (!s.hasStarted) fail(s, cancelled());
      else finish(s, reason, undefined, "idle", true);

      return s.done.promise;
    }

    if (lifecycle.state !== "active") return Promise.reject(invalidState());

    s.stopReason = reason;

    // The session has entered finalization, so its duration timer is no longer required.
    clearTimeout(s.durationTimer);

    setState("stopping");

    if (sessions.current !== s) return s.done.promise;

    s.timer = setTimeout(
      () => fail(s, new MediaError("timeout", "Recognition did not end.", undefined, "speech-finalize")),
      s.stopTimeoutMs
    );

    try {
      s.engine?.stop();
    } catch (error) {
      fail(s, normalizeSpeechError(error, "speech-finalize"));
    }

    return s.done.promise;
  }

  return {
    get state() {
      return lifecycle.state;
    },

    get health() {
      return health.snapshot;
    },

    subscribeHealth: health.subscribe,

    get processing() {
      return sessions.current?.processing;
    },

    get result() {
      return result;
    },

    get termination() {
      return termination;
    },

    get completion() {
      return completion;
    },

    subscribe: bus.subscribe,

    async start(overrides = {}) {
      if (lifecycle.state !== "idle") throw invalidState();

      const options = mergeOptions(configured, overrides);

      // Validate cancellation, browser requirements and timer configuration before accepting
      // the session or allocating native recognition resources.
      checkAbort(options.signal);
      requireBrowser(true);

      timeoutMs(options.startupTimeoutMs, "startupTimeoutMs");
      timeoutMs(options.stopTimeoutMs, "stopTimeoutMs");
      timeoutMs(options.maxDurationMs, "maxDurationMs");
      timeoutMs(options.restartDelayMs, "restartDelayMs");
      validateSpeechQuality(options.quality);

      const { maxRestarts, restartDelayMs } = speechRestartOptions(options);

      if (typeof options.language !== "string" || !options.language)
        throw new MediaError(
          "invalid-options",
          "Provide a recognition language in the defaults or start options."
        );

      // Validate and canonicalize the language before configuring the native recognizer.
      const lang = canonicalLanguages([options.language])[0]!;

      const ctor = speechConstructor();

      if (!ctor) throw new MediaError("unsupported", "Speech recognition is unavailable.");

      const policy = speechProcessingPolicy(options.policy);
      const s = createSpeechSession(options.stopTimeoutMs);

      // Accept the new logical session and clear all retained information from its predecessor.
      // Previously captured completion promises remain associated with their original sessions.
      sessions.attach(s);
      completion = s.done.promise;
      result = emptySpeechResult();
      termination = undefined;
      lastCompleted = false;

      // Apply an independent startup deadline to initial recognition and each native restart.
      const startupTimer = () =>
        setTimeout(
          () => fail(s, new MediaError("timeout", "Recognition did not start.", undefined, "speech-start")),
          options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
        );

      /**
       * Configures and starts an individual native recognition instance.
       *
       * Every native instance uses the language, recognition settings and processing mode selected
       * for the enclosing logical session. Automatic restarts do not renegotiate these settings.
       *
       * Native event handlers verify both logical session identity and native instance identity
       * before modifying recognition state. This prevents delayed events from an earlier native
       * instance from interfering with its replacement.
       *
       * @param engine - Native recognition engine to configure and start.
       * @param local - Whether on-device processing must be enabled.
       */
      const startNative = (engine: ReturnType<typeof createSpeechEngine>, local: boolean) => {
        engine.configureProcessing(local);
        s.processing = local ? "local" : "browser-default";

        const current = () => sessions.current === s && s.engine === engine;

        /**
         * Handles successful native recognition startup.
         *
         * The logical duration budget and startup promise are initialized only once. Subsequent
         * native restarts restore the active state without resetting the original session budget.
         */
        const started = () => {
          if (!current() || lifecycle.state !== "starting") return;

          clearTimeout(s.timer);

          // A delayed native start must not extend an expired logical session budget.
          if (s.durationExpired()) {
            finish(s, "duration-limit", undefined, "idle", true);
            return;
          }

          s.markStarted(options.maxDurationMs, () => {
            void requestStop(s, "duration-limit");
          });

          setState("active");
        };

        /**
         * Processes a native recognition result event.
         *
         * Native results contain previously finalized segments followed by a replaceable interim
         * suffix. Only newly finalized segments are appended to the logical session's committed
         * results. Interim text is reconstructed from the current native result collection.
         *
         * The emitted event exposes both the complete recognition snapshot and the incremental
         * finalized text, allowing applications to commit new text without duplication.
         *
         * @param event - Native recognition result event.
         */
        const received = (event: NativeSpeechEvent) => {
          if (!current() || (lifecycle.state !== "active" && lifecycle.state !== "stopping")) return;

          const update = s.acceptResult(event);
          result = update.result;
          bus.emit({ type: "result", ...update });
        };

        /**
         * Handles normal termination of the current native recognition instance.
         *
         * Depending on the logical session state, duration budget and remaining restart allowance,
         * a native end either completes the session or schedules another recognition instance.
         *
         * Automatic restarts discard provisional text, preserve finalized results and retain
         * the original processing mode and completion promise.
         */
        const ended = () => {
          if (!current()) return;

          if (lifecycle.state === "starting") {
            // A native recognizer ending before startup is considered an initialization failure.
            fail(
              s,
              new MediaError("service-unavailable", "Recognition ended before starting.", undefined, "speech-start")
            );
          } else if (lifecycle.state === "stopping") {
            finish(s, s.stopReason ?? "stopped");
          } else if (s.durationExpired()) {
            finish(s, "duration-limit");
          } else if (s.restarts < maxRestarts) {
            // The native recognizer has ended normally and does not require an additional abort.
            s.releaseEngine(false);

            // Provisional text belongs only to the native instance that produced it.
            const clearedInterim = result.segments.some((segment) => !segment.final);

            if (clearedInterim) result = s.discardInterim(result);

            // Count scheduled restart attempts, even if cancellation interrupts the delay.
            s.restarts++;

            s.timer = setTimeout(() => {
              if (sessions.current !== s || lifecycle.state !== "starting") return;

              // Restart delays contribute to the original logical session duration budget.
              if (s.durationExpired()) {
                finish(s, "duration-limit");
                return;
              }

              s.timer = startupTimer();

              try {
                // Create a fresh native instance without changing the selected processing mode.
                startNative(s.createEngine(ctor), local);
              } catch (error) {
                fail(s, normalizeSpeechError(error, "speech-start"));
              }
            }, restartDelayMs);

            setState("starting");

            if (sessions.current !== s) return;

            // Notify consumers that previously displayed provisional text has been removed.
            // No new finalized segments are produced by this result update.
            if (clearedInterim)
              bus.emit({ type: "result", result, finalizedSegments: Object.freeze([]), finalizedTranscript: "" });

            if (sessions.current === s) bus.emit({ type: "restart", attempt: s.restarts, delayMs: restartDelayMs });
          } else {
            // Distinguish ordinary native completion from exhaustion of an enabled restart policy.
            finish(s, maxRestarts ? "restart-limit" : "native-ended");
          }
        };

        /**
         * Handles native recognition failures.
         *
         * Errors terminate the logical session rather than triggering automatic restarts or
         * switching to another processing mode. This preserves the application's privacy policy
         * and avoids repeatedly retrying permission, device or service failures.
         *
         * @param event - Native recognition error event.
         */
        const failed = (event: Event) => {
          if (current())
            fail(
              s,
              recognitionError(
                event,
                lifecycle.state === "starting" ? "speech-start" : lifecycle.state === "stopping" ? "speech-finalize" : "speech-runtime"
              )
            );
        };

        engine.start(lang, options, {
          started,
          received,
          ended,
          failed,
          activity: (type) => {
            if (current()) bus.emit({ type });
          }
        });
      };

      setState("starting");

      try {
        // Lifecycle subscribers may synchronously cancel or dispose of the session.
        if (sessions.current !== s) throw abortError(s.abort.signal);

        // Forward external cancellation to the logical recognition session.
        s.detachAbort = observeAbort(options.signal, () => fail(s, cancelled()));

        if (sessions.current !== s) throw abortError(s.abort.signal);

        // Bound initial startup, including local language availability inspection and native
        // recognition initialization.
        s.timer = startupTimer();

        const engine = s.createEngine(ctor);
        const selection = selectSpeechProcessing(engine.native, policy, lang, options, s.abort.signal);
        const local = typeof selection === "boolean" ? selection : await selection;

        // Language availability inspection may complete after the session has been cancelled.
        if (sessions.current !== s) throw abortError(s.abort.signal);

        startNative(engine, local);

        // Native recognition startup is event-driven. Calling native.start() alone does not
        // establish that recognition has successfully started.
        await s.started.promise;

        if (s.failure) throw s.failure;
      } catch (error) {
        // Preserve the original session failure when cancellation interrupts a pending startup
        // operation. The failure handler ignores obsolete sessions.
        const failure = s.failure ?? normalizeSpeechError(error, "speech-start");

        fail(s, failure);

        throw failure;
      }
    },

    stop() {
      const s = sessions.current;

      // Repeated stop requests after successful completion return the retained result.
      // Results preserved after a failure are not treated as successful completion.
      if (!s) return lastCompleted && lifecycle.state === "idle" ? Promise.resolve(result) : Promise.reject(invalidState());

      return requestStop(s, "stopped");
    },

    cancel() {
      // Cancel an ongoing logical session, including any pending native restart.
      // While idle, cancellation instead clears all retained session information.
      if (sessions.current) fail(sessions.current, cancelled());
      else if (lifecycle.state === "idle") {
        completion = undefined;
        result = emptySpeechResult();
        termination = undefined;
        lastCompleted = false;
        health.update("unknown");
      }
    },

    dispose() {
      // Disposal is permanent and idempotent.
      if (lifecycle.state === "disposed") return;

      if (sessions.current) fail(sessions.current, cancelled(), "disposed");
      else setState("disposed");

      // Release retained session information and application event subscriptions.
      // Completion promises already captured by consumers remain valid.
      result = emptySpeechResult();
      termination = undefined;
      lastCompleted = false;
      completion = undefined;
      bus.clear();
      health.clear();
    }
  };
}
