/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides headless microphone level monitoring based on the Web Audio API.
 *
 * The monitor periodically measures peak amplitude, root mean square (RMS) amplitude
 * and decibels relative to full scale (dBFS). Optional waveform measurements provide
 * additional information for visual representations of the incoming audio signal.
 *
 * A monitor can acquire its own microphone stream or use a stream supplied by the
 * caller. It always owns its AudioContext but releases media tracks only when it
 * acquired them itself.
 *
 * Session cancellation, bounded startup and shutdown operations, context state changes
 * and device disconnections are handled independently of any user interface.
 *
 * Audio is analyzed through a zero-gain output connection to keep the graph processing
 * without producing microphone feedback through the speakers.
 */

import { createAudioActivation } from "./audio-activation.js";
import { DEFAULT_AUDIO_STALL_TIMEOUT_MS, observeAudioClock, waitForAudioClock } from "./audio-clock.js";
import { closeAudioContext, createSilentAudioContext } from "./audio-context.js";
import { createAudioMonitorGraph } from "./audio-graph.js";
import { measureAudioLevel, type AudioLevel } from "./audio-level.js";
import { measureAudioWaveform, validateSampleCount } from "./audio-waveform.js";
import { deviceConstraints } from "../devices/media-devices.js";
import { releaseMediaStream, requestMediaStream, requireSingleTrack, watchTracks } from "../devices/media-stream.js";
import { MediaError, normalizeError } from "../shared/media-error.js";
import {
  checkAbort,
  observeAbort,
  cancelled,
  abortable,
  abortError,
  DEFAULT_STARTUP_TIMEOUT_MS,
  invalidState
} from "../internal/async.js";
import { events } from "../internal/events.js";
import { healthObserver } from "../internal/health.js";
import { createLifecycle } from "../internal/lifecycle.js";
import { attemptCleanup } from "../internal/resources.js";
import { abortSessionOperations, createSessionSlot } from "../internal/session.js";
import type { MediaHealthObservable } from "../shared/media-health.js";
import { timeoutMs } from "../internal/validation.js";
import { requireBrowser } from "../internal/environment.js";
import { mergeOptions, snapshotDefaults } from "../internal/options.js";
import type {
  MediaSessionOptions,
  MediaSessionEvent,
  MediaSessionState,
  MediaSubscription
} from "../shared/media-session.js";

/** Default number of time-domain samples collected for each measurement. */
const DEFAULT_AUDIO_FFT_SIZE = 1_024;

/** Smallest FFT size supported by the Web Audio AnalyserNode. */
const MIN_AUDIO_FFT_SIZE = 32;

/** Largest FFT size supported by the Web Audio AnalyserNode. */
const MAX_AUDIO_FFT_SIZE = 32_768;

/** Default interval between consecutive audio level measurements, in milliseconds. */
const DEFAULT_LEVEL_INTERVAL_MS = 100;

/** Minimum measurement interval to limit sampling overhead. */
const MIN_LEVEL_INTERVAL_MS = 50;

/**
 * Configures an individual microphone monitoring session.
 *
 * The monitor can acquire a microphone using device preferences and media constraints,
 * or analyze an existing stream without taking ownership of its tracks.
 */
export interface AudioLevelOptions extends MediaSessionOptions {
  /**
   * Existing media stream supplied by the caller.
   *
   * The stream must contain exactly one live audio track. Video tracks are ignored.
   * The monitor does not stop borrowed tracks when the session ends.
   */
  stream?: MediaStream;

  /** Preferred microphone device identifier when acquiring a new media stream. */
  deviceId?: string;

  /** Additional audio track constraints applied during microphone acquisition. */
  constraints?: MediaTrackConstraints;

  /**
   * Interval between consecutive measurements, in milliseconds.
   *
   * Defaults to 100 milliseconds. Values below 50 milliseconds are clamped to
   * the minimum supported interval.
   */
  intervalMs?: number;

  /** Maximum foreground processing-clock stall in milliseconds. Defaults to 3000.
   * Runtime sampling allows at least three measurement intervals before declaring a stall.
   */
  stallTimeoutMs?: number;

  /**
   * Number of time-domain samples collected for each measurement.
   *
   * Must be a power of two between 32 and 32768. Defaults to 1024 samples.
   * Larger values provide a longer observation window at the same sample rate.
   */
  fftSize?: number;

  /**
   * Number of peak buckets included in each waveform measurement.
   *
   * Waveform generation is disabled when this option is omitted, avoiding additional
   * processing and allocations when only numerical audio levels are required.
   */
  waveformSampleCount?: number;
}

/**
 * Default configuration shared by monitoring sessions created by the same controller.
 *
 * Borrowed media streams and cancellation signals are excluded because they belong
 * to individual sessions and must not be reused implicitly.
 */
export type AudioLevelDefaults = Omit<AudioLevelOptions, "signal" | "stream"> & {
  signal?: never;
  stream?: never;
};

/**
 * Events emitted by an audio level monitor.
 *
 * Common media session events report lifecycle transitions and errors. Additional
 * events report new audio measurements and native AudioContext state changes.
 */
export type AudioLevelEvent =
  | MediaSessionEvent
  | { type: "level"; level: AudioLevel }
  | { type: "context-state"; state: AudioContextState | "interrupted" };

/**
 * Reusable, framework-independent controller for microphone level monitoring.
 *
 * The controller exposes the current session state, the latest available measurement
 * and the native audio context state. Consumers can subscribe to events to update
 * their own visualizations or application state.
 *
 * Monitoring does not play or record audio. A zero-gain node keeps the native output
 * graph active without delivering audible microphone input to the speakers.
 */
export interface AudioLevelMonitor extends MediaHealthObservable {
  /** Current lifecycle state of the monitoring session. */
  readonly state: MediaSessionState;

  /**
   * Most recent audio level measurement.
   *
   * Undefined before the first measurement, when the audio context is not running,
   * when processing progress is unconfirmed or when no monitoring session is active.
   */
  readonly level: AudioLevel | undefined;

  /**
   * Current native AudioContext state.
   *
   * Undefined when no audio context is associated with the controller.
   * Measurements are produced only while the context is running.
   */
  readonly contextState: AudioContextState | "interrupted" | undefined;

  /** Subscribes to lifecycle, measurement and audio context events. */
  subscribe: MediaSubscription<AudioLevelEvent>;

  /**
   * Starts a new monitoring session using the controller defaults and optional overrides.
   *
   * Call from a user gesture when required by browser audio activation policies.
   * The returned promise resolves after initialization and observed audio clock progress.
   *
   * @param options - Session-specific configuration overriding controller defaults.
   * @throws {MediaError} If initialization fails or the controller is not idle.
   */
  start(options?: AudioLevelOptions): Promise<void>;

  /**
   * Attempts to resume a suspended or interrupted audio context.
   *
   * The monitor also attempts recovery on subsequent trusted user interactions. This method
   * provides an explicit retry and does not acquire another microphone stream. Concurrent
   * requests share the pending activation and its deadline, but later interactions may
   * still initiate another native attempt.
   *
   * @throws {MediaError} If no suitable session exists or resuming fails.
   */
  resume(): Promise<void>;

  /**
   * Stops the current monitoring session and releases its owned resources.
   *
   * The controller returns to the idle state and can be started again.
   * Borrowed media tracks remain available to their owner.
   * Rejects if native resource release fails or context closure cannot be confirmed.
   */
  stop(): Promise<void>;

  /**
   * Permanently disposes of the controller, releases owned resources and removes
   * event subscriptions.
   *
   * A disposed controller cannot start another monitoring session. The returned promise
   * rejects if native resource release cannot be confirmed.
   */
  dispose(): Promise<void>;
}

/**
 * Resources and lifecycle bookkeeping associated with an individual monitoring session.
 *
 * Keeping these resources together allows asynchronous callbacks to identify their
 * originating session and prevents an obsolete session from affecting a newer one.
 */
interface Session {
  /** Internal cancellation controller coordinating startup and ongoing monitoring. */
  abort: AbortController;

  /** Removes the listener associated with the caller's cancellation signal. */
  detachAbort?: () => void;

  /** Whether the microphone stream was acquired by this session. */
  owned: boolean;

  /** Snapshot of media tracks that must be stopped during cleanup. */
  ownedTracks?: MediaStreamTrack[];

  /** Required audio track, observed for temporary source interruptions. */
  track?: MediaStreamTrack;

  /** Whether the latest clock observation established processing progress. */
  clockProgress?: boolean;

  /** Audio context created and owned by this monitoring session. */
  context?: AudioContext;

  /** Native monitoring graph, including any partially initialized nodes. */
  graph?: ReturnType<typeof createAudioMonitorGraph>;

  /** Coordinates native context activation and trusted-interaction recovery. */
  activation?: ReturnType<typeof createAudioActivation>;

  /** Removes media track lifecycle listeners. */
  unwatch?: () => void;

  /** Periodic audio measurement timer. */
  timer?: ReturnType<typeof setInterval>;

  /** Deadline timer limiting the duration of session startup. */
  deadline?: ReturnType<typeof setTimeout>;

  /** Maximum duration allowed for startup and explicit context resumption. */
  startupTimeoutMs: number;

  /** Deadline for foreground clock verification. */
  stallTimeoutMs: number;
}

/**
 * Creates a reusable microphone level monitoring controller.
 *
 * Browser resources are acquired lazily when a session starts, rather than during
 * controller creation. This allows the controller to be configured without immediately
 * requesting microphone permission or creating an AudioContext.
 *
 * Each session owns its audio processing graph and uses a bounded, reusable sample
 * buffer. Media stream ownership determines which tracks are stopped during cleanup.
 *
 * Session identity and generation counters protect against delayed asynchronous
 * operations, cancellation callbacks and events belonging to previous sessions.
 *
 * @param defaults - Default options applied to each monitoring session.
 * @returns A headless microphone level monitoring controller.
 */
export function createAudioLevelMonitor(defaults: AudioLevelDefaults = {}): AudioLevelMonitor {
  const configured: AudioLevelOptions = snapshotDefaults(defaults, ["signal", "stream"]);

  const sessions = createSessionSlot<Session>();
  let level: AudioLevel | undefined;

  // Track asynchronous AudioContext shutdown operations across consecutive sessions.
  let closing: Promise<void> = Promise.resolve();

  const bus = events<AudioLevelEvent>();
  const health = healthObserver();

  /** Derives health from the current session without interpreting media content. */
  function stageHealth(next: MediaSessionState, error?: MediaError) {
    if (next === "idle" && error && error.code !== "cancelled") return health.stage("failed", "session-failed");
    if (next === "disposed" && health.snapshot.reason === "resource-release-failed")
      return health.stage("failed", "resource-release-failed");
    if ((next !== "active" && next !== "starting") || !sessions.current) return health.stage("unknown");
    if (sessions.current.context?.state === "suspended") return health.stage("interrupted", "context-suspended");
    if ((sessions.current.context?.state as AudioContextState | "interrupted" | undefined) === "interrupted")
      return health.stage("interrupted", "context-interrupted");
    if (next !== "active") return health.stage("unknown");
    if (sessions.current.track?.muted) return health.stage("interrupted", "track-muted");
    return sessions.current.clockProgress ? health.stage("healthy") : health.stage("degraded", "processing-waiting");
  }

  const lifecycle = createLifecycle((state) => bus.emit({ type: "state", state }), stageHealth);
  const { setState, refreshHealth } = lifecycle;

  /**
   * Terminates the current session and releases its resources.
   *
   * The session is detached before cleanup begins so pending asynchronous operations
   * and native events can no longer treat it as the active session.
   *
   * Media tracks are stopped only when owned by the session. Audio nodes, timers,
   * listeners and the owned AudioContext are always released.
   *
   * @param next - Lifecycle state to enter after detaching the session.
   * @param error - Optional error responsible for terminating the session.
   * @returns A promise that settles after pending shutdowns and rejects on current release failure.
   */
  function finish(next: "idle" | "disposed", error?: MediaError): Promise<void> {
    const s = sessions.current;
    const finishedGeneration = sessions.generation;

    // Invalidate the session and its last measurement before notifying any callbacks.
    sessions.detach();
    level = undefined;

    if (s) {
      // Detach external cancellation before aborting internal asynchronous operations.
      abortSessionOperations(s, error);

      clearTimeout(s.deadline);
      clearInterval(s.timer);

      // Remove native event listeners before disconnecting nodes and stopping tracks.
      s.unwatch?.();
      s.activation?.dispose();

      // Attempt every native release even if an earlier operation throws.
      const failures = s.graph?.disconnect() ?? [];
      // Borrowed media tracks remain untouched because their lifecycle belongs to the caller.
      for (const track of s.ownedTracks ?? []) {
        attemptCleanup(
          () => track.stop(),
          (error) => {
            failures.push(normalizeError(error, "unexpected", "audio-monitor-release"));
          }
        );
      }

      // AudioContext shutdown is asynchronous and must not block cleanup indefinitely.
      const closed = (async () => {
        try {
          if (s.context) await closeAudioContext(s.context);
        } catch (error) {
          failures.push(normalizeError(error, "unexpected", "audio-context-close"));
        }
        if (failures.length)
          throw failures.length === 1
            ? failures[0]
            : new MediaError(
                "unexpected",
                "Multiple audio monitoring resources could not be released.",
                new AggregateError(failures),
                "audio-monitor-release"
              );
      })();

      // Report current cleanup failures and reject the corresponding stop/dispose promise.
      // Old shutdown failures must not poison a replacement session or emit its events.
      const shutdown = closed.catch((error) => {
        const failure = normalizeError(error, "unexpected", "audio-context-close");
        if (sessions.isVacant(finishedGeneration)) {
          health.update("failed", "resource-release-failed");
          if (sessions.isVacant(finishedGeneration) && lifecycle.state !== "disposed")
            bus.emit({ type: "error", error: failure });
        }
        throw failure;
      });
      closing = Promise.allSettled([closing, shutdown]).then(([, outcome]) => {
        if (outcome.status === "rejected") throw outcome.reason;
      });
      // Internal termination paths need not await cleanup; suppress unhandled rejections
      // without changing the promise returned to explicit stop/dispose callers.
      void closing.catch(() => {});
    }

    const done = closing;
    setState(next, error);

    // Cancellation is an expected lifecycle operation rather than an application error.
    // Recheck the session identity because a subscriber may synchronously start a new session.
    if (error && error.code !== "cancelled" && sessions.isVacant(finishedGeneration) && lifecycle.state === next)
      bus.emit({ type: "error", error });

    return done;
  }

  return {
    get state() {
      return lifecycle.state;
    },

    get health() {
      return health.snapshot;
    },

    subscribeHealth: health.subscribe,

    get level() {
      return sessions.current?.context?.state === "running" && !sessions.current.track?.muted ? level : undefined;
    },

    get contextState() {
      return sessions.current?.context?.state;
    },

    subscribe: bus.subscribe,

    async start(overrides = {}) {
      if (lifecycle.state !== "idle") throw invalidState();

      const options = mergeOptions(configured, overrides);

      // Validate cancellation, browser capabilities and options before allocating resources.
      checkAbort(options.signal);
      requireBrowser(true);

      if (typeof AudioContext === "undefined") throw new MediaError("unsupported", "Web Audio is unavailable.");

      timeoutMs(options.startupTimeoutMs, "startupTimeoutMs");
      timeoutMs(options.intervalMs, "intervalMs");
      timeoutMs(options.stallTimeoutMs, "stallTimeoutMs");

      if (options.waveformSampleCount !== undefined) validateSampleCount(options.waveformSampleCount);

      const fftSize = options.fftSize ?? DEFAULT_AUDIO_FFT_SIZE;

      // Web Audio requires FFT sizes to be powers of two within the supported range.
      // The bitwise expression detects values containing more than one set bit.
      if (
        !Number.isInteger(fftSize) ||
        fftSize < MIN_AUDIO_FFT_SIZE ||
        fftSize > MAX_AUDIO_FFT_SIZE ||
        fftSize & (fftSize - 1)
      )
        throw new MediaError("invalid-options", "fftSize must be a power of two between 32 and 32768.");

      const s: Session = {
        abort: new AbortController(),
        owned: !options.stream,
        startupTimeoutMs: options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
        stallTimeoutMs: options.stallTimeoutMs ?? DEFAULT_AUDIO_STALL_TIMEOUT_MS
      };

      // Keep waiting for previous cleanup, but do not inherit an obsolete failure.
      closing = closing.catch(() => {});
      sessions.attach(s);
      setState("starting");

      try {
        // State subscribers may synchronously stop or dispose of the controller.
        if (sessions.current !== s) throw abortError(s.abort.signal);

        // Forward external cancellation to the internal session lifecycle.
        s.detachAbort = observeAbort(options.signal, () => {
          if (sessions.current === s) void finish("idle", cancelled());
        });

        if (sessions.current !== s) throw abortError(s.abort.signal);

        // Bound the entire startup operation, including microphone permission,
        // stream acquisition and audio context activation.
        s.deadline = setTimeout(() => {
          if (sessions.current === s)
            void finish(
              "idle",
              s.track && s.context && s.context.state !== "running"
                ? new MediaError("timeout", "Audio context did not resume.", undefined, "audio-context-resume")
                : new MediaError("timeout", "Audio monitoring did not start.", undefined, "audio-monitor-start")
            );
        }, s.startupTimeoutMs);

        const context = createSilentAudioContext();
        s.context = context;
        const graph = createAudioMonitorGraph(context, fftSize);
        s.graph = graph;

        const interval = Math.max(MIN_LEVEL_INTERVAL_MS, options.intervalMs ?? DEFAULT_LEVEL_INTERVAL_MS);
        const stallMs = s.stallTimeoutMs;
        const clock = observeAudioClock(context, Math.max(stallMs, interval * 3));
        let lastContextState: AudioContextState | "interrupted" | undefined;

        /**
         * Synchronizes native audio context changes with the monitoring controller.
         *
         * Measurements are invalidated whenever the context is not running.
         * Unexpected context closure terminates the current monitoring session.
         */
        const contextChanged = (current: AudioContextState | "interrupted") => {
          if (sessions.current !== s) return;

          if (current !== "running") {
            level = undefined;
            s.clockProgress = false;
          }

          if (current === "closed") {
            void finish(
              "idle",
              new MediaError("invalid-state", "Audio context closed unexpectedly.", undefined, "audio-context-runtime")
            );
            return;
          }

          // Suppress duplicate notifications when the native state has not changed.
          if (current !== lastContextState) {
            lastContextState = current;
            clock.reset();
            s.clockProgress = false;
            bus.emit({ type: "context-state", state: current });
            if (sessions.current === s) refreshHealth();
          }
        };

        const activation = createAudioActivation(context, s.abort.signal, contextChanged);
        s.activation = activation;

        // Request activation synchronously in the original interaction. The running-state
        // notification can also confirm activation if the initial promise never settles.
        const initialActivation = activation.start();
        if (sessions.current !== s) throw abortError(s.abort.signal);

        // Acquire the microphone and construct the audio graph independently of context
        // resumption so both startup operations can proceed concurrently.
        const acquired = (async () => {
          if (sessions.current !== s) throw abortError(s.abort.signal);

          const stream =
            options.stream ??
            (await requestMediaStream(
              { audio: deviceConstraints(options.deviceId, options.constraints), video: false },
              s.abort.signal
            ));

          // A microphone permission request may complete after the session has ended.
          // Release a late-acquired stream only when the monitor owns it.
          if (sessions.current !== s) {
            if (s.owned) releaseMediaStream(stream, "audio-monitor-release");
            throw abortError(s.abort.signal);
          }

          // Record ownership before validation so cleanup also covers invalid streams.
          if (s.owned) s.ownedTracks = [...stream.getTracks()];

          s.track = requireSingleTrack(stream, "audio");

          // Stop monitoring if the required audio track becomes unavailable.
          s.unwatch = watchTracks(
            stream,
            "audio",
            () => {
              if (sessions.current === s)
                void finish(
                  "idle",
                  new MediaError("device-unavailable", "Microphone disconnected.", undefined, "audio-monitor-track")
                );
            },
            (muted) => {
              if (sessions.current !== s) return;
              if (muted) level = undefined;
              refreshHealth();
            }
          );

          graph.connect(stream);
        })();

        // Both startup operations must succeed. A failed resume must also cancel a pending
        // microphone request, and a failed acquisition must terminate context initialization.
        await abortable(Promise.all([acquired, initialActivation]), s.abort.signal);

        if (sessions.current !== s) throw abortError(s.abort.signal);

        // The context may have been suspended again while microphone permission was pending.
        // Keep the original startup deadline and allow the same context to recover.
        activation.reconcile();
        while (context.state !== "running") {
          await abortable(activation.waitUntilRunning(), s.abort.signal);
          if (sessions.current !== s) throw abortError(s.abort.signal);
          activation.reconcile();
        }

        // A running state alone does not establish that the audio graph is processing.
        await waitForAudioClock(context, stallMs, s.abort.signal);
        if (sessions.current !== s) throw abortError(s.abort.signal);
        clock.reset();
        s.clockProgress = true;

        // Verify that the actual analyser accepts a sample read before confirming startup.
        // A muted track is a recoverable interruption, not evidence of failed processing.
        const samples = new Float32Array(fftSize);
        if (!s.track?.muted) {
          try {
            graph.read(samples);
          } catch (error) {
            throw normalizeError(error, "unexpected", "audio-monitor-sample");
          }
        }

        clearTimeout(s.deadline);

        s.timer = setInterval(() => {
          if (sessions.current !== s) return;

          try {
            // Reconcile native context state before sampling, including state changes
            // that have not yet produced a native statechange event.
            activation.reconcile();

            if (sessions.current !== s || context.state !== "running") return;

            const progress = clock.sample();
            s.clockProgress = progress === "progressing";
            if (!s.clockProgress) {
              level = undefined;
              if (progress === "stalled") {
                void finish(
                  "idle",
                  new MediaError(
                    "processing-stalled",
                    "Audio processing clock stopped advancing.",
                    undefined,
                    "audio-context-runtime"
                  )
                );
              } else refreshHealth();
              return;
            }

            // A muted track is temporarily unavailable; do not emit misleading silence.
            if (s.track?.muted) {
              level = undefined;
              refreshHealth();
              return;
            }
            refreshHealth();
            if (sessions.current !== s || context.state !== "running" || s.track?.muted) return;

            graph.read(samples);

            const measurement = measureAudioLevel(samples);

            // Generate waveform buckets only when explicitly requested, keeping ordinary
            // numerical level monitoring inexpensive.
            level =
              options.waveformSampleCount === undefined
                ? measurement
                : Object.freeze({
                    ...measurement,
                    waveform: measureAudioWaveform(samples, options.waveformSampleCount)
                  });

            bus.emit({ type: "level", level });
          } catch (error) {
            // Sampling failures terminate the session rather than repeatedly emitting
            // errors from an interval that can no longer produce valid measurements.
            void finish("idle", normalizeError(error, "unexpected", "audio-monitor-sample"));
          }
        }, interval);

        setState("active");

        // A subscriber may have stopped the session during the active-state notification.
        if (sessions.current !== s) throw abortError(s.abort.signal);
      } catch (error) {
        const failure = normalizeError(error, "unexpected", "audio-monitor-start");

        // Clean up only the session that failed, leaving any replacement session untouched.
        if (sessions.current === s) await finish("idle", failure).catch(() => {});

        throw failure;
      }
    },

    async resume() {
      const s = sessions.current;
      const context = s?.context;

      // Resumption is valid only for an existing session that is starting or active.
      if (!s || !context || (lifecycle.state !== "starting" && lifecycle.state !== "active")) throw invalidState();

      try {
        // Share the resumption deadline with subsequent clock verification.
        const deadline = performance.now() + s.startupTimeoutMs;
        if (context.state !== "running") {
          await s.activation!.resume(s.startupTimeoutMs);
        }

        if (sessions.current !== s) throw abortError(s.abort.signal);

        // A resolved resume promise does not necessarily mean audio processing is running.
        // Confirm the actual native context state before reporting success.
        if ((context.state as AudioContextState) !== "running")
          throw new MediaError("invalid-state", "Audio context is not running.", undefined, "audio-context-resume");
        await waitForAudioClock(
          context,
          Math.min(s.stallTimeoutMs, Math.max(1, deadline - performance.now())),
          s.abort.signal
        );
        if (sessions.current !== s) throw abortError(s.abort.signal);
        s.clockProgress = true;
        refreshHealth();
        if (sessions.current !== s) throw abortError(s.abort.signal);
      } catch (error) {
        throw normalizeError(error, "audio-context-unavailable", "audio-context-resume");
      }
    },

    stop() {
      // Repeated stop calls share pending cleanup rather than releasing resources twice.
      return sessions.current ? finish("idle") : closing;
    },

    dispose() {
      // Disposal is permanent and also removes application event subscriptions.
      // Repeated disposal calls return the existing shutdown promise.
      if (lifecycle.state !== "disposed") {
        const done = finish("disposed");
        bus.clear();
        health.clear();
        return done;
      }

      return closing;
    }
  };
}
