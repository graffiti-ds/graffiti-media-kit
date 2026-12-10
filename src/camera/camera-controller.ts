/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides a reusable, headless camera controller based on native browser media APIs.
 *
 * The controller manages camera acquisition, device selection, session cancellation,
 * image capture and resource cleanup independently of any user interface.
 *
 * Applications can display the acquired media stream in their own video element and
 * capture individual preview frames or request native still images when supported
 * by the browser and camera hardware.
 *
 * The controller owns the acquired media stream. Attaching the stream to a preview
 * element does not transfer ownership or responsibility for releasing its tracks.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { deviceConstraints } from "../devices/media-devices.js";
import {
  releaseMediaStream,
  releaseMediaTracks,
  requestMediaStream,
  requireSingleTrack,
  watchTracks
} from "../devices/media-stream.js";
import {
  checkAbort,
  observeAbort,
  cancelled,
  abortError,
  DEFAULT_STARTUP_TIMEOUT_MS,
  invalidState
} from "../internal/async.js";
import { events } from "../internal/events.js";
import { healthObserver } from "../internal/health.js";
import { createLifecycle } from "../internal/lifecycle.js";
import { abortSessionOperations, createSessionSlot } from "../internal/session.js";
import type { MediaHealthObservable } from "../shared/media-health.js";
import { timeoutMs } from "../internal/validation.js";
import { captureFrame, captureTrackPhoto, type StillImageOptions, type StillPhotoOptions } from "./image-capture.js";
import { mergeOptions, snapshotDefaults } from "../internal/options.js";
import type {
  MediaSessionOptions,
  MediaSessionEvent,
  MediaSessionState,
  MediaSubscription
} from "../shared/media-session.js";

/**
 * Configures an individual camera session.
 *
 * Applications can select a specific camera by its device identifier, express a
 * preferred camera orientation or provide additional native video track constraints.
 */
export interface CameraOptions extends MediaSessionOptions {
  /**
   * Identifier of the camera device to acquire.
   *
   * Takes precedence over a device identifier supplied through the constraints option.
   */
  deviceId?: string;

  /**
   * Preferred camera orientation.
   *
   * The user-facing camera is typically used for selfies and video calls, while the
   * environment-facing camera is typically used for photographing the surroundings.
   * The preference is expressed as an ideal constraint rather than a strict requirement.
   */
  facingMode?: "user" | "environment";

  /**
   * Additional native video track constraints.
   *
   * Can specify resolution, aspect ratio, frame rate and other browser-supported
   * camera properties. Explicit device and facing mode options take precedence
   * over their corresponding properties in this object.
   */
  constraints?: MediaTrackConstraints;
}

/**
 * Default configuration shared by camera sessions created by the same controller.
 *
 * Cancellation signals are excluded because they belong to individual sessions
 * and must not be reused implicitly.
 */
export type CameraDefaults = Omit<CameraOptions, "signal"> & { signal?: never };

/**
 * Reusable, framework-independent controller for camera acquisition and image capture.
 *
 * The controller manages one camera session at a time and exposes its lifecycle state
 * and acquired media stream. Applications are responsible for displaying the stream
 * and presenting captured images.
 *
 * Camera resources remain owned by the controller and are released when the session
 * stops, fails, is cancelled or is permanently disposed of.
 */
export interface CameraController extends MediaHealthObservable {
  /** Current lifecycle state of the camera controller. */
  readonly state: MediaSessionState;

  /**
   * Media stream associated with the current camera session.
   *
   * Undefined before successful stream acquisition or after the session has ended.
   * Applications can assign this stream to a video element for a live preview.
   */
  readonly stream: MediaStream | undefined;

  /** Subscribes to camera lifecycle transitions and session errors. */
  subscribe: MediaSubscription<MediaSessionEvent>;

  /**
   * Starts a camera session using the controller defaults and optional overrides.
   *
   * Camera permission may be requested during initialization. The returned promise
   * resolves when a valid video stream has been acquired and the session is active.
   *
   * @param options - Session-specific configuration overriding controller defaults.
   * @returns A promise resolving to the acquired camera stream.
   * @throws {MediaError} If acquisition fails or the controller is not idle.
   */
  start(options?: CameraOptions): Promise<MediaStream>;

  /**
   * Stops the current camera session and releases its owned media tracks.
   *
   * Pending acquisition and image capture operations are cancelled. The controller
   * returns to the idle state and can be started again.
   */
  stop(): void;

  /**
   * Captures the current decoded frame of a caller-owned video element.
   *
   * The video element must display the media stream belonging to the active camera
   * session. Only one image capture operation may run at a time.
   *
   * @param video - Video element displaying the current camera stream.
   * @param options - Optional image encoding and filename configuration.
   * @returns A promise resolving to the captured image file.
   * @throws {MediaError} If the session is inactive, the preview is unrelated
   *   to the current stream, another capture is pending or frame capture fails.
   */
  capture(video: HTMLVideoElement, options?: StillImageOptions): Promise<File>;

  /**
   * Captures a still image directly from the active camera track.
   *
   * Native still photography is preferred when available. Depending on the supplied
   * options, a decoded video preview frame may be used as a fallback.
   *
   * @param options - Optional still image configuration and preview fallback.
   * @returns A promise resolving to the captured image file.
   * @throws {MediaError} If the session is inactive, another capture is pending,
   *   the supplied preview belongs to another stream or image capture fails.
   */
  captureStill(options?: StillPhotoOptions): Promise<File>;

  /**
   * Permanently disposes of the camera controller.
   *
   * Releases owned media resources, cancels pending operations and removes event
   * subscriptions. A disposed controller cannot start another camera session.
   */
  dispose(): void;
}

/**
 * Creates a reusable camera controller with explicit session ownership.
 *
 * Camera hardware is acquired lazily when start() is called. Creating the controller
 * does not request permissions or allocate native media resources.
 *
 * Session identity and generation counters protect against delayed acquisition results,
 * cancellation callbacks and events belonging to previous camera sessions.
 *
 * @param defaults - Default options applied to each camera session.
 * @returns A headless camera controller.
 */
export function createCameraController(defaults: CameraDefaults = {}): CameraController {
  const configured: CameraOptions = snapshotDefaults(defaults, ["signal"]);

  // Keep resources and lifecycle bookkeeping together so asynchronous operations can
  // identify their originating session and avoid interfering with subsequent sessions.
  interface CameraSession {
    /** Internal cancellation controller shared by acquisition and image capture. */
    abort: AbortController;

    /** Removes the listener associated with the caller's cancellation signal. */
    detachAbort?: () => void;

    /** Media stream acquired for this camera session. */
    stream?: MediaStream;

    /** Track whose source interruption is observed. */
    track?: MediaStreamTrack;

    /** Whether a frame or native still image capture is currently pending. */
    capturing?: boolean;

    /** Snapshot of media tracks owned by the controller. */
    ownedTracks?: MediaStreamTrack[];

    /** Removes media track lifecycle listeners. */
    unwatch?: () => void;

    /** Deadline timer limiting the duration of camera acquisition. */
    timer?: ReturnType<typeof setTimeout>;
  }
  const sessions = createSessionSlot<CameraSession>();

  const bus = events<MediaSessionEvent>();
  const health = healthObserver();

  /** Derives health from the current session without interpreting media content. */
  function stageHealth(next: MediaSessionState, error?: MediaError) {
    if (error?.operation === "camera-release") return health.stage("failed", "resource-release-failed");
    if (next === "idle" && error && error.code !== "cancelled") return health.stage("failed", "session-failed");
    if (next !== "active") return health.stage("unknown");
    return sessions.current?.track?.muted ? health.stage("interrupted", "track-muted") : health.stage("healthy");
  }

  const lifecycle = createLifecycle((state) => bus.emit({ type: "state", state }), stageHealth);
  const { setState, refreshHealth } = lifecycle;

  /**
   * Terminates the current camera session and releases its resources.
   *
   * The session is detached before cleanup begins so pending asynchronous operations
   * and native events can no longer treat it as the active session.
   *
   * @param next - Lifecycle state to enter after releasing the session.
   * @param error - Optional error responsible for terminating the session.
   */
  function finish(next: "idle" | "disposed", error?: MediaError) {
    const old = sessions.current;
    const finishedGeneration = sessions.generation;

    sessions.detach();

    // Detach external cancellation before aborting pending internal operations.
    abortSessionOperations(old, error);

    clearTimeout(old?.timer);

    // Remove native track listeners before stopping tracks to avoid obsolete callbacks.
    old?.unwatch?.();

    let releaseFailure: MediaError | undefined;
    try {
      releaseMediaTracks(old?.ownedTracks ?? [], "camera-release");
    } catch (failure) {
      releaseFailure = normalizeError(failure, "service-unavailable", "camera-release");
    }

    setState(next, releaseFailure ?? error);

    // Cancellation is an expected lifecycle operation rather than an application error.
    // Recheck the generation because a subscriber may synchronously start another session.
    if (error && error.code !== "cancelled" && sessions.isVacant(finishedGeneration) && lifecycle.state === next)
      bus.emit({ type: "error", error });
    if (releaseFailure && sessions.isVacant(finishedGeneration) && lifecycle.state === next)
      bus.emit({ type: "error", error: releaseFailure });
    return releaseFailure;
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

    subscribe: bus.subscribe,

    async start(overrides = {}) {
      if (lifecycle.state !== "idle") throw invalidState();

      const options = mergeOptions(configured, overrides);

      // Validate cancellation and startup configuration before accepting a new session.
      checkAbort(options.signal);
      timeoutMs(options.startupTimeoutMs, "startupTimeoutMs");

      const current: NonNullable<typeof sessions.current> = { abort: new AbortController() };

      sessions.attach(current);

      setState("starting");

      try {
        // Lifecycle subscribers may synchronously stop or dispose of the controller.
        if (sessions.current !== current) throw abortError(current.abort.signal);

        // Forward external cancellation to the internal camera session lifecycle.
        current.detachAbort = observeAbort(options.signal, () => {
          if (sessions.current === current) finish("idle", cancelled());
        });

        if (sessions.current !== current) throw abortError(current.abort.signal);

        // Bound camera startup, including permission requests and device acquisition.
        current.timer = setTimeout(() => {
          if (sessions.current === current)
            finish("idle", new MediaError("timeout", "Camera did not start.", undefined, "camera-start"));
        }, options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS);

        // Combine native video constraints with the explicit device and orientation
        // preferences. Camera orientation is expressed as an ideal constraint.
        const constraints = deviceConstraints(options.deviceId, {
          ...options.constraints,
          ...(options.facingMode ? { facingMode: { ideal: options.facingMode } } : {})
        });

        // Request a video-only stream without acquiring microphone access.
        const stream = await requestMediaStream({ video: constraints, audio: false }, current.abort.signal);

        // Camera acquisition may complete after cancellation or disposal. Immediately
        // release an obsolete stream rather than leaving its hardware resources active.
        if (sessions.current !== current) {
          releaseMediaStream(stream, "camera-release");
          throw abortError(current.abort.signal);
        }

        current.stream = stream;

        // Record ownership before validation so invalid acquired streams are also released.
        current.ownedTracks = [...stream.getTracks()];

        current.track = requireSingleTrack(stream, "video");

        // Terminate the session if its required video track becomes unavailable.
        current.unwatch = watchTracks(
          stream,
          "video",
          () => {
            if (sessions.current === current)
              finish("idle", new MediaError("device-unavailable", "Camera disconnected.", undefined, "camera-track"));
          },
          () => {
            if (sessions.current === current && lifecycle.state === "active") refreshHealth();
          }
        );

        clearTimeout(current.timer);

        setState("active");

        // A subscriber may have stopped the camera during the active-state notification.
        if (sessions.current !== current) throw abortError(current.abort.signal);

        return stream;
      } catch (error) {
        const failure = normalizeError(error, "unexpected", "camera-start");

        // Clean up only the session that failed, leaving any replacement session untouched.
        if (sessions.current === current) finish("idle", failure);

        throw failure;
      }
    },

    stop() {
      // Repeated stop requests are harmless and cannot reactivate a disposed controller.
      if (lifecycle.state !== "disposed" && sessions.current) {
        const failure = finish("idle");
        if (failure) throw failure;
      }
    },

    async capture(video, options) {
      const current = sessions.current;

      // Restrict frame capture to a preview displaying the active camera stream.
      if (lifecycle.state !== "active" || !current?.stream || video.srcObject !== current.stream) throw invalidState();

      // Serialize frame and native still captures within the same camera session.
      if (current.capturing) throw invalidState();

      current.capturing = true;

      try {
        // Snapshot capture options and forward the session's cancellation signal.
        const file = await captureFrame(video, { ...options }, current.abort.signal);

        // Do not return an image from a camera session that has already ended.
        if (sessions.current !== current) throw abortError(current.abort.signal);

        return file;
      } finally {
        // Release the capture guard on success, failure or cancellation.
        current.capturing = false;
      }
    },

    async captureStill(options = {}) {
      const current = sessions.current;

      if (lifecycle.state !== "active" || !current?.stream || current.capturing) throw invalidState();

      const configured = { ...options };

      // A fallback preview must display the same stream as the native camera track.
      if (configured.preview && configured.preview.srcObject !== current.stream) throw invalidState();

      const track = requireSingleTrack(current.stream, "video");

      current.capturing = true;

      try {
        // Delegate native still capture and optional preview fallback to the shared
        // image capture utilities.
        const file = await captureTrackPhoto(track, current.stream, configured, current.abort.signal);

        // Reject results belonging to a stopped, cancelled or replaced camera session.
        if (sessions.current !== current) throw abortError(current.abort.signal);

        return file;
      } finally {
        // Always release the capture guard so subsequent capture attempts remain possible.
        current.capturing = false;
      }
    },

    dispose() {
      // Disposal is permanent and idempotent.
      if (lifecycle.state !== "disposed") {
        const failure = finish("disposed");
        bus.clear();
        health.clear();
        if (failure) throw failure;
      }
    }
  };
}
