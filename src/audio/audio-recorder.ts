/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides a reusable, headless audio recorder based on the native MediaRecorder API.
 *
 * The recorder supports microphone acquisition, ordered recording format negotiation,
 * pause and resume operations, progress notifications and optional duration and size limits.
 * Completed recordings are exposed as both Blob and File objects.
 *
 * Each recording session either acquires and owns its microphone stream or borrows an
 * existing stream from the caller. Borrowed media tracks are never stopped by the recorder.
 *
 * Session cancellation, bounded startup and finalization, native recorder events and
 * resource cleanup are coordinated independently of any user interface.
 */

import { recordingCandidates, type AudioFormatPolicy } from "./audio-format.js";
import { createAudioEncoder } from "./audio-encoder.js";
import { createAudioRecordingBuffer } from "./audio-recording.js";
import { deviceConstraints } from "../devices/media-devices.js";
import {
  releaseMediaStream,
  releaseMediaTracks,
  requestMediaStream,
  requireSingleTrack,
  watchTracks
} from "../devices/media-stream.js";
import { MediaError, normalizeError } from "../shared/media-error.js";
import {
  checkAbort,
  observeAbort,
  abortError,
  abortable,
  cancelled,
  DEFAULT_STARTUP_TIMEOUT_MS,
  DEFAULT_STOP_TIMEOUT_MS,
  deferred,
  invalidState
} from "../internal/async.js";
import { events } from "../internal/events.js";
import { healthObserver } from "../internal/health.js";
import { createLifecycle } from "../internal/lifecycle.js";
import { abortSessionOperations, createSessionSlot } from "../internal/session.js";
import type { MediaHealthObservable } from "../shared/media-health.js";
import { positive, timeoutMs } from "../internal/validation.js";
import { requireBrowser } from "../internal/environment.js";
import { mergeOptions, snapshotDefaults } from "../internal/options.js";
import type {
  MediaFinalizationOptions,
  MediaSessionEvent,
  MediaSessionState,
  MediaSubscription
} from "../shared/media-session.js";

/** Default interval between recording progress notifications. */
const DEFAULT_PROGRESS_INTERVAL_MS = 100;

/** Advisory foreground deadline for receiving encoded audio, not an encoder failure limit. */
const RECORDING_DATA_WAIT_MS = 5_000;

/** Maximum interval for observing native recorder state independently of progress events. */
const RECORDING_HEALTH_INTERVAL_MS = 1_000;

/**
 * Configures an individual audio recording session.
 *
 * The recorder can acquire a microphone using device preferences and media constraints,
 * or record an existing audio-only stream without taking ownership of its tracks.
 */
export interface AudioRecorderOptions extends MediaFinalizationOptions {
  /**
   * Existing media stream supplied by the caller.
   *
   * The stream must contain exactly one live audio track and no video tracks.
   * The recorder never stops borrowed media tracks.
   */
  stream?: MediaStream;

  /** Preferred microphone device identifier when acquiring a new media stream. */
  deviceId?: string;

  /** Additional audio track constraints applied during microphone acquisition. */
  constraints?: MediaTrackConstraints;

  /**
   * Ordered recording MIME type preferences.
   *
   * If omitted, the library's default audio format preferences are used.
   * An empty array explicitly requests the browser's default recording format,
   * provided the format policy does not require an explicit MIME type.
   */
  mimeTypes?: readonly string[];

  /**
   * Determines whether the requested recording formats are mandatory.
   *
   * Explicit, nonempty MIME type lists are required by default. The preferred policy
   * allows the browser's default recording format as a final fallback.
   */
  formatPolicy?: AudioFormatPolicy;

  /**
   * Requested audio encoding bitrate, in bits per second.
   *
   * The browser may select a different bitrate depending on the recording format
   * and available encoder capabilities.
   */
  audioBitsPerSecond?: number;

  /**
   * Maximum active recording duration, in milliseconds.
   *
   * Paused time is excluded. Reaching the limit initiates normal recording finalization.
   * The actual recorded duration may slightly exceed the limit due to timer scheduling
   * and native recorder behavior.
   */
  maxDurationMs?: number;

  /**
   * Maximum accepted recording size, in bytes.
   *
   * Exceeding this limit fails the session and discards the accumulated recording.
   * The limit is checked whenever audio chunks arrive and again during finalization.
   */
  maxBytes?: number;

  /**
   * Requested interval between native audio data chunks, in milliseconds.
   *
   * Defaults to 250 milliseconds and is clamped to the range from 1 to 1000 milliseconds.
   * The actual delivery interval is controlled by the browser and is not guaranteed.
   */
  timesliceMs?: number;

  /**
   * Interval between progress notifications, in milliseconds.
   *
   * Defaults to 100 milliseconds. Duration-limit checks may run more frequently
   * than progress notifications.
   */
  progressIntervalMs?: number;

  /**
   * Filename assigned to the completed recording.
   *
   * If omitted, a filename is generated from the actual recording MIME type,
   * for example "recording.webm".
   */
  fileName?: string;
}

/**
 * Default configuration shared by recording sessions created by the same controller.
 *
 * Borrowed media streams and cancellation signals are excluded because they belong
 * to individual sessions and must not be reused implicitly.
 */
export type AudioRecorderDefaults = Omit<AudioRecorderOptions, "signal" | "stream"> & {
  signal?: never;
  stream?: never;
};

/**
 * Immutable result of a successfully completed audio recording.
 *
 * The result contains the recorded data, a downloadable file and metadata describing
 * the actual recording format, active duration, size and completion reason.
 */
export interface AudioRecording {
  /** Complete encoded recording data. */
  readonly blob: Blob;

  /** Recorded audio represented as a named File suitable for upload or download. */
  readonly file: File;

  /** Active recording duration in milliseconds, excluding paused time. */
  readonly durationMs: number;

  /** Actual MIME type reported by the recorded data or native recorder. */
  readonly mimeType: string;

  /** Total size of the completed recording, in bytes. */
  readonly size: number;

  /** Actual audio encoder bitrate, in bits per second, when reported by the browser. */
  readonly audioBitsPerSecond?: number;

  /**
   * Reason why the recording completed successfully.
   *
   * - `stopped`: The caller explicitly stopped the recording.
   * - `duration-limit`: The configured maximum duration was reached.
   * - `stream-ended`: The media stream or native recording ended.
   */
  readonly reason: "stopped" | "duration-limit" | "stream-ended";
}

/**
 * Events emitted by an audio recording controller.
 *
 * Common media session events report lifecycle transitions and errors. Additional
 * events report recording progress and successfully finalized recordings.
 *
 * Progress events contain the active recording duration and the number of bytes
 * received so far. The byte count does not include data still buffered by the browser.
 */
export type AudioRecorderEvent =
  | MediaSessionEvent
  | { type: "progress"; elapsedMs: number; bytes: number }
  | { type: "recording"; recording: AudioRecording };

/**
 * Reusable, framework-independent audio recording controller.
 *
 * The controller manages one recording session at a time and exposes its lifecycle,
 * media stream, elapsed recording duration and completed result.
 *
 * Recording finalization is asynchronous because MediaRecorder delivers its final
 * audio data before emitting the native stop event. Consumers should await stop()
 * or the session's completion promise before accessing the completed recording.
 */
export interface AudioRecorder extends MediaHealthObservable {
  /** Current lifecycle state of the recording controller. */
  readonly state: MediaSessionState;

  /**
   * Media stream associated with the current recording session.
   *
   * Undefined before stream acquisition or after the session has ended.
   * The exposed stream can be used for additional processing, such as level monitoring.
   */
  readonly stream: MediaStream | undefined;

  /**
   * Active recording duration in milliseconds, excluding paused time.
   *
   * After successful completion, the duration of the retained recording is returned.
   * Returns zero when neither a session nor a completed recording exists.
   */
  readonly elapsedMs: number;

  /**
   * Most recently completed recording.
   *
   * Cleared when a new session is accepted, when the retained recording is cancelled
   * or when the controller is disposed.
   */
  readonly result: AudioRecording | undefined;

  /**
   * Completion promise associated with the latest accepted recording session.
   *
   * Resolves with the finalized recording or rejects if the session fails or is
   * cancelled. Previously captured promises remain valid across subsequent sessions.
   */
  readonly completion: Promise<AudioRecording> | undefined;

  /** Subscribes to lifecycle, progress, error and recording completion events. */
  subscribe: MediaSubscription<AudioRecorderEvent>;

  /**
   * Starts a new recording session using the controller defaults and optional overrides.
   *
   * Microphone permission may be requested during initialization. The returned promise
   * resolves after the native recorder emits its start event and reports recording state.
   *
   * @param options - Session-specific configuration overriding controller defaults.
   * @throws {MediaError} If initialization fails or the controller is not idle.
   */
  start(options?: AudioRecorderOptions): Promise<void>;

  /**
   * Pauses an active recording without releasing the media stream.
   *
   * Time spent in the paused state does not contribute to the active recording duration.
   *
   * @throws {MediaError} If the recorder is not active or pausing fails.
   */
  pause(): void;

  /**
   * Resumes a paused recording using the existing native recorder and media stream.
   *
   * @throws {MediaError} If the recorder is not paused or resuming fails.
   */
  resume(): void;

  /**
   * Stops the current recording and waits for native finalization.
   *
   * Repeated calls during finalization return the same completion promise.
   * If a completed recording is retained in the idle state, that recording is returned.
   * Stopping a session that is still starting cancels its initialization.
   *
   * @returns A promise resolving to the completed recording.
   * @throws {MediaError} If no recording can be stopped or finalization fails.
   */
  stop(): Promise<AudioRecording>;

  /**
   * Cancels the current session without producing a recording.
   *
   * Owned media resources are released and the session's completion promise is rejected.
   * Calling this method while idle also clears any retained recording and completion promise.
   */
  cancel(): void;

  /**
   * Permanently disposes of the recording controller.
   *
   * Cancels any current session, releases owned resources, clears retained results and
   * removes event subscriptions. A disposed controller cannot start another session.
   */
  dispose(): void;
}

/**
 * Resources and lifecycle bookkeeping associated with an individual recording session.
 *
 * Session-specific state prevents delayed native events, asynchronous operations and
 * cancellation callbacks from affecting subsequent recording sessions.
 */
interface Session {
  /** Internal cancellation controller coordinating startup and recording operations. */
  abort: AbortController;

  /** Removes the listener associated with the caller's cancellation signal. */
  detachAbort?: () => void;

  /** Deferred completion promise settled when the recording succeeds or fails. */
  done: ReturnType<typeof deferred<AudioRecording>>;

  /** Effective configuration captured when the recording session is accepted. */
  options: AudioRecorderOptions;

  /** Whether the media stream was acquired by this session. */
  owned: boolean;

  /** Snapshot of media tracks that must be stopped during cleanup. */
  ownedTracks?: MediaStreamTrack[];

  /** Media stream used by the native recorder. */
  stream?: MediaStream;

  /** Track whose source interruption is observed. */
  track?: MediaStreamTrack;

  /** Native encoder and candidate-specific event listeners. */
  encoder: ReturnType<typeof createAudioEncoder>;

  /** Removes media track lifecycle listeners. */
  unwatch?: () => void;

  /** Encoded chunks and byte-limit enforcement for this session. */
  recording: ReturnType<typeof createAudioRecordingBuffer>;

  /** Accumulated active recording duration from completed recording intervals. */
  elapsed: number;

  /** Monotonic timestamp of the most recent progress notification. */
  lastProgressAt: number;

  /** Last nonempty chunk or new uninterrupted recording interval. */
  lastDataAt?: number;

  /** Last health observation, used to exclude long scheduling gaps. */
  lastHealthAt?: number;

  /** Whether encoded data has not arrived within the advisory foreground interval. */
  waitingForData?: boolean;

  /** Monotonic timestamp of the current active recording interval, if any. */
  since?: number | undefined;

  /** Periodic timer for duration-limit checks and progress notifications. */
  timer?: ReturnType<typeof setInterval>;

  /** Deadline timer limiting startup or recording finalization. */
  deadline?: ReturnType<typeof setTimeout>;

  /** Completion reason assigned when recording finalization begins. */
  reason: AudioRecording["reason"];
}

/**
 * Creates a reusable audio-only recording controller.
 *
 * Browser resources are acquired lazily when recording starts. The controller supports
 * ordered format negotiation, optional recording limits and explicit stream ownership.
 *
 * Each accepted recording session receives its own completion promise and resource
 * bookkeeping. Session identity and generation counters prevent obsolete callbacks
 * from interfering with subsequent recording sessions.
 *
 * @param defaults - Default options applied to each recording session.
 * @returns A headless audio recording controller.
 */
export function createAudioRecorder(defaults: AudioRecorderDefaults = {}): AudioRecorder {
  const configured: AudioRecorderOptions = snapshotDefaults(defaults, ["signal", "stream"]);

  let completion: Promise<AudioRecording> | undefined;
  const sessions = createSessionSlot<Session>();
  let result: AudioRecording | undefined;

  const bus = events<AudioRecorderEvent>();
  const health = healthObserver();

  /**
   * Calculates active recording time using a monotonic clock.
   *
   * Previously accumulated duration is combined with the current active interval.
   * Paused intervals contribute no additional recording time.
   *
   * @param s - Recording session whose elapsed time is requested.
   * @returns Active recording duration in milliseconds.
   */
  const elapsed = (s: Session) => s.elapsed + (s.since === undefined ? 0 : Math.max(0, performance.now() - s.since));

  /**
   * Accumulates the current active recording interval and stops duration tracking.
   *
   * Used when pausing, stopping or completing a recording so that subsequent waiting
   * time does not contribute to the reported recording duration.
   *
   * @param s - Recording session whose active interval is being closed.
   */
  const freeze = (s: Session) => {
    s.elapsed = elapsed(s);
    s.since = undefined;
  };

  /** Derives health from the current session without interpreting media content. */
  function stageHealth(next: MediaSessionState, error?: MediaError) {
    if (error?.operation === "audio-recording-release") return health.stage("failed", "resource-release-failed");
    if (next === "idle" && error && error.code !== "cancelled") return health.stage("failed", "session-failed");
    if (next !== "active") return health.stage("unknown");
    if (sessions.current?.track?.muted) return health.stage("interrupted", "track-muted");
    return sessions.current?.waitingForData ? health.stage("degraded", "processing-waiting") : health.stage("healthy");
  }

  const lifecycle = createLifecycle((state) => bus.emit({ type: "state", state }), stageHealth);
  const { setState, refreshHealth } = lifecycle;

  /**
   * Releases resources associated with a recording session.
   *
   * Native listeners are detached before stopping the recorder so cleanup cannot
   * accidentally trigger normal recording finalization. Only owned media tracks
   * are stopped, and accumulated audio chunks are discarded.
   *
   * @param s - Recording session whose resources must be released.
   * @param error - Optional failure associated with internal cancellation.
   */
  function cleanup(s: Session, error?: MediaError) {
    // Detach external cancellation before aborting pending internal operations.
    abortSessionOperations(s, error);

    clearInterval(s.timer);
    clearTimeout(s.deadline);

    s.unwatch?.();
    const failures = s.encoder.release();

    // Borrowed media tracks remain available to their original owner.
    try {
      releaseMediaTracks(s.ownedTracks ?? [], "audio-recording-release");
    } catch (failure) {
      failures.push(failure);
    }

    s.recording.clear();
    if (failures.length)
      return new MediaError(
        "service-unavailable",
        "Recording resources could not be released.",
        new AggregateError(failures),
        "audio-recording-release"
      );
    return undefined;
  }

  /**
   * Terminates a recording session without producing a successful recording.
   *
   * The session is detached before releasing its resources and rejecting its completion
   * promise. Obsolete sessions cannot modify the current controller state.
   *
   * @param s - Recording session that failed or was cancelled.
   * @param error - Normalized error describing the termination reason.
   * @param next - Lifecycle state to enter after termination.
   */
  function fail(s: Session, error: MediaError, next: "idle" | "disposed" = "idle") {
    if (sessions.current !== s) return;

    const finishedGeneration = sessions.generation;

    sessions.detach();

    const releaseFailure = cleanup(s, error);
    s.done.reject(error);

    setState(next, releaseFailure ?? error);

    // Cancellation is an expected lifecycle operation rather than an application error.
    // Recheck the generation because a subscriber may synchronously start another session.
    if (error.code !== "cancelled" && sessions.isVacant(finishedGeneration) && lifecycle.state === next)
      bus.emit({ type: "error", error });
    if (releaseFailure && sessions.isVacant(finishedGeneration) && lifecycle.state === next)
      bus.emit({ type: "error", error: releaseFailure });
    return releaseFailure;
  }

  /**
   * Finalizes a recording after the native recorder emits its stop event.
   *
   * Encoded audio chunks are combined into a single Blob using the actual reported MIME
   * type. Empty recordings and recordings exceeding the configured byte limit are rejected.
   *
   * A successful recording is retained by the controller, resolves the session's completion
   * promise and is announced to subscribers.
   *
   * @param s - Recording session whose native recorder has finished.
   */
  function complete(s: Session) {
    if (sessions.current !== s) return;

    freeze(s);

    try {
      const native = s.encoder.recorder;
      const recording = s.recording.finalize({
        durationMs: s.elapsed,
        mimeType: native?.mimeType ?? "",
        ...(native?.audioBitsPerSecond ? { audioBitsPerSecond: native.audioBitsPerSecond } : {}),
        reason: s.reason
      });

      // The completed Blob and File retain the recording data independently of the
      // session's chunk array, which can now be cleared safely.
      sessions.detach();
      const releaseFailure = cleanup(s);
      const finishedGeneration = sessions.generation;

      result = recording;
      s.done.resolve(recording);

      setState("idle", releaseFailure);
      if (releaseFailure && sessions.isVacant(finishedGeneration) && lifecycle.state === "idle")
        bus.emit({ type: "error", error: releaseFailure });

      // A lifecycle subscriber may have already started another session or cleared
      // the retained result. Do not emit a completion event for obsolete state.
      if (lifecycle.state === "idle" && !sessions.current && result === recording)
        bus.emit({ type: "recording", recording });
    } catch (error) {
      fail(s, normalizeError(error, "unexpected", "audio-recording-finalize"));
    }
  }

  /**
   * Initiates normal recording finalization and returns the session completion promise.
   *
   * The native recorder must deliver any remaining audio data before the recording
   * can be assembled. A deadline prevents missing native stop events from leaving
   * the completion promise pending indefinitely.
   *
   * @param s - Recording session to stop.
   * @param reason - Reason for initiating recording finalization.
   * @returns A promise resolving to the finalized recording.
   */
  function stopSession(s: Session, reason: AudioRecording["reason"]): Promise<AudioRecording> {
    // Repeated stop requests share the existing completion promise.
    if (sessions.current !== s || lifecycle.state === "stopping") return s.done.promise;

    // A session that has not finished starting cannot produce a completed recording.
    if (lifecycle.state === "starting") {
      fail(s, cancelled());
      return s.done.promise;
    }

    if (lifecycle.state !== "active" && lifecycle.state !== "paused") return Promise.reject(invalidState());

    freeze(s);
    clearInterval(s.timer);

    s.reason = reason;

    setState("stopping");

    // State subscribers may synchronously cancel or dispose of the session.
    if (sessions.current !== s) return s.done.promise;

    s.deadline = setTimeout(
      () => fail(s, new MediaError("timeout", "Recorder did not finalize.", undefined, "audio-recording-finalize")),
      s.options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS
    );

    try {
      // If the native recorder has already stopped, its pending stop event can still
      // complete the session without requiring another native stop request.
      if (s.encoder.recorder?.state !== "inactive") s.encoder.recorder?.stop();
    } catch (error) {
      fail(s, normalizeError(error, "unexpected", "audio-recording-finalize"));
    }

    return s.done.promise;
  }

  /**
   * Performs periodic recording limit checks and progress notifications.
   *
   * Duration limits are evaluated against active recording time rather than wall-clock
   * time. Progress notifications are throttled independently of the timer frequency.
   *
   * @param s - Recording session associated with the periodic timer.
   */
  function tick(s: Session) {
    if (sessions.current !== s || (lifecycle.state !== "active" && lifecycle.state !== "paused")) return;

    // A native recorder can become inactive without promptly delivering its stop event.
    // Enter bounded finalization, allowing pending final chunks and the stop event to arrive.
    if (s.encoder.recorder?.state === "inactive") {
      void stopSession(s, "stream-ended").catch(() => {});
      return;
    }

    // Reaching the duration limit produces a normally finalized recording rather
    // than a failed session.
    if (s.options.maxDurationMs !== undefined && elapsed(s) >= s.options.maxDurationMs) {
      void stopSession(s, "duration-limit").catch(() => {});
      return;
    }

    const now = performance.now();
    const gap = now - (s.lastHealthAt ?? now);
    s.lastHealthAt = now;

    // Chunk timing is a hint, not a guarantee. Never discard an active recording merely
    // because a browser buffers encoded data or throttles callbacks in the background.
    if (
      lifecycle.state !== "active" ||
      s.track?.muted ||
      document.visibilityState === "hidden" ||
      gap > RECORDING_DATA_WAIT_MS
    ) {
      s.lastDataAt = now;
      s.waitingForData = false;
    } else {
      s.waitingForData = now - (s.lastDataAt ?? now) >= RECORDING_DATA_WAIT_MS;
    }
    refreshHealth();
    if (sessions.current !== s || (lifecycle.state !== "active" && lifecycle.state !== "paused")) return;

    if (now - s.lastProgressAt >= (s.options.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS)) {
      s.lastProgressAt = now;
      bus.emit({ type: "progress", elapsedMs: elapsed(s), bytes: s.recording.bytes });
    }
  }

  return {
    get state() {
      return lifecycle.state;
    },

    get health() {
      return health.snapshot;
    },

    subscribeHealth: health.subscribe,

    get stream() {
      return sessions.current?.stream;
    },

    get elapsedMs() {
      return sessions.current ? elapsed(sessions.current) : (result?.durationMs ?? 0);
    },

    get result() {
      return result;
    },

    get completion() {
      return completion;
    },

    subscribe: bus.subscribe,

    async start(overrides = {}) {
      if (lifecycle.state !== "idle") throw invalidState();

      const options = mergeOptions(configured, overrides);

      // Validate cancellation, browser capabilities and configuration before accepting
      // the session or allocating native media resources.
      checkAbort(options.signal);
      requireBrowser(true);

      timeoutMs(options.startupTimeoutMs, "startupTimeoutMs");
      timeoutMs(options.stopTimeoutMs, "stopTimeoutMs");
      positive(options.maxDurationMs, "maxDurationMs");
      positive(options.maxBytes, "maxBytes");
      positive(options.timesliceMs, "timesliceMs");
      timeoutMs(options.progressIntervalMs, "progressIntervalMs");
      positive(options.audioBitsPerSecond, "audioBitsPerSecond");

      // Resolve the ordered recording candidates before requesting microphone access.
      const candidates = recordingCandidates(options.mimeTypes, options.formatPolicy);

      const s: Session = {
        abort: new AbortController(),
        done: deferred<AudioRecording>(),
        options: { ...options },
        owned: !options.stream,
        encoder: createAudioEncoder(),
        recording: createAudioRecordingBuffer(options.maxBytes, options.fileName),
        elapsed: 0,
        lastProgressAt: performance.now(),
        reason: "stream-ended"
      };

      // Accept the new session and replace the retained result and completion promise.
      // Previously captured completion promises remain associated with their own sessions.
      sessions.attach(s);
      completion = s.done.promise;
      result = undefined;

      setState("starting");

      try {
        // Lifecycle subscribers may synchronously cancel or dispose of the controller.
        if (sessions.current !== s) throw abortError(s.abort.signal);

        s.detachAbort = observeAbort(options.signal, () => {
          if (sessions.current === s) fail(s, cancelled());
        });

        if (sessions.current !== s) throw abortError(s.abort.signal);

        // Bound startup, including microphone permission and native recorder initialization.
        s.deadline = setTimeout(
          () => fail(s, new MediaError("timeout", "Recorder did not start.", undefined, "audio-recording-start")),
          options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
        );

        // Borrow the caller's stream or acquire a dedicated audio-only microphone stream.
        const stream =
          options.stream ??
          (await requestMediaStream(
            { audio: deviceConstraints(options.deviceId, options.constraints), video: false },
            s.abort.signal
          ));

        // Microphone acquisition may complete after cancellation or disposal.
        // Release late-acquired streams only when they belong to the recorder.
        if (sessions.current !== s) {
          if (s.owned) releaseMediaStream(stream, "audio-recording-release");
          throw abortError(s.abort.signal);
        }

        s.stream = stream;

        // Record ownership before validation so invalid acquired streams are also released.
        if (s.owned) s.ownedTracks = [...stream.getTracks()];

        // Reject video tracks to ensure MediaRecorder produces an audio-only recording.
        if (stream.getVideoTracks().length)
          throw new MediaError("invalid-options", "Recording requires an audio-only stream.");

        s.track = requireSingleTrack(stream, "audio");

        /**
         * Collects encoded audio chunks and enforces the configured recording size limit.
         *
         * Empty chunks and events from obsolete sessions are ignored. Exceeding the byte
         * limit immediately fails the session instead of returning a truncated recording.
         */
        const data = (chunk: Blob) => {
          if (sessions.current !== s) return;
          try {
            if (!s.recording.append(chunk)) return;
          } catch (failure) {
            fail(s, normalizeError(failure, "unexpected", "audio-recording-runtime"));
            return;
          }
          s.lastDataAt = performance.now();
          s.waitingForData = false;
          if (lifecycle.state === "active") refreshHealth();
        };

        // MediaRecorder delivers its final audio data before emitting the stop event.
        const stop = () => {
          if (lifecycle.state === "starting") {
            fail(
              s,
              new MediaError(
                "service-unavailable",
                "Recorder stopped before startup was confirmed.",
                undefined,
                "audio-recording-start"
              )
            );
          } else complete(s);
        };

        // Normalize native recorder errors into the library's common error model.
        const error = (event: Event) =>
          fail(
            s,
            normalizeError(
              (event as Event & { error?: unknown }).error ?? new Error("Recording failed."),
              "unexpected",
              lifecycle.state === "starting"
                ? "audio-recording-start"
                : lifecycle.state === "stopping"
                  ? "audio-recording-finalize"
                  : "audio-recording-runtime"
            )
          );

        const started = s.encoder.start(stream, candidates, options, { data, stop, error });

        if (sessions.current !== s) throw abortError(s.abort.signal);

        // Finalize normally when the required audio track ends, preserving any
        // recording data that has already been collected.
        s.unwatch = watchTracks(
          stream,
          "audio",
          () => {
            if (sessions.current !== s || lifecycle.state === "stopping") return;
            if (lifecycle.state === "starting") {
              fail(
                s,
                new MediaError(
                  "device-unavailable",
                  "Microphone disconnected during recorder startup.",
                  undefined,
                  "audio-recording-start"
                )
              );
            } else {
              void stopSession(s, "stream-ended").catch(() => {});
            }
          },
          () => {
            if (sessions.current === s && lifecycle.state === "active") {
              s.lastDataAt = performance.now();
              s.waitingForData = false;
              refreshHealth();
            }
          }
        );

        // The native start event, rather than the synchronous state change, confirms
        // initialization. The existing session deadline also bounds this wait.
        await abortable(started, s.abort.signal);
        if (sessions.current !== s) throw abortError(s.abort.signal);
        if (s.encoder.recorder?.state !== "recording")
          throw new MediaError(
            "service-unavailable",
            "Recorder is not recording after startup.",
            undefined,
            "audio-recording-start"
          );

        // Start measuring active recording time using a monotonic clock.
        s.since = performance.now();

        const progressInterval = options.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS;

        s.lastProgressAt = performance.now();
        s.lastDataAt = s.lastHealthAt = s.lastProgressAt;

        // When a duration limit is configured, check it frequently even if the
        // caller requests relatively infrequent progress notifications.
        const checkInterval =
          options.maxDurationMs === undefined
            ? Math.min(progressInterval, RECORDING_HEALTH_INTERVAL_MS)
            : Math.min(progressInterval, options.maxDurationMs, DEFAULT_PROGRESS_INTERVAL_MS);

        s.timer = setInterval(() => tick(s), checkInterval);

        clearTimeout(s.deadline);

        setState("active");

        // A subscriber may have cancelled the session during the active-state notification.
        if (sessions.current !== s) throw abortError(s.abort.signal);
      } catch (error) {
        const failure = normalizeError(error, "unexpected", "audio-recording-start");

        // The failure handler ignores obsolete sessions, preserving any replacement session.
        fail(s, failure);

        throw failure;
      }
    },

    pause() {
      const s = sessions.current;

      if (lifecycle.state !== "active" || !s?.encoder.recorder) throw invalidState();

      try {
        s.encoder.recorder.pause();

        // Accumulate the current active interval so paused time is excluded.
        freeze(s);

        setState("paused");
      } catch (error) {
        throw normalizeError(error, "unexpected", "audio-recording-pause");
      }
    },

    resume() {
      const s = sessions.current;

      if (lifecycle.state !== "paused" || !s?.encoder.recorder) throw invalidState();

      try {
        s.encoder.recorder.resume();

        // Begin a new active recording interval without resetting accumulated duration.
        s.since = performance.now();
        s.lastDataAt = s.lastHealthAt = s.since;
        s.waitingForData = false;

        setState("active");
      } catch (error) {
        throw normalizeError(error, "unexpected", "audio-recording-resume");
      }
    },

    stop() {
      // Return the current session's completion promise, or the retained recording
      // when an earlier stop operation has already completed successfully.
      return sessions.current
        ? stopSession(sessions.current, "stopped")
        : result && lifecycle.state === "idle"
          ? Promise.resolve(result)
          : Promise.reject(invalidState());
    },

    cancel() {
      // Cancel an ongoing session without finalizing its audio data.
      // While idle, cancellation instead clears the retained recording.
      if (sessions.current) {
        const failure = fail(sessions.current, cancelled());
        if (failure) throw failure;
      } else if (lifecycle.state === "idle") {
        result = undefined;
        completion = undefined;
        health.update("unknown");
      }
    },

    dispose() {
      // Disposal is permanent and idempotent.
      if (lifecycle.state === "disposed") return;

      let failure: MediaError | undefined;
      if (sessions.current) failure = fail(sessions.current, cancelled(), "disposed");
      else setState("disposed");

      // Release references retained by the controller and remove event subscriptions.
      // Completion promises already captured by consumers remain valid.
      result = undefined;
      completion = undefined;
      bus.clear();
      health.clear();
      if (failure) throw failure;
    }
  };
}
