/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides explicit runtime verification of microphone and camera availability through
 * temporary media stream acquisition.
 *
 * Successful device acquisition confirms that the browser can access the requested
 * hardware, but does not necessarily establish audio processing, recording encoder
 * functionality or continued video frame delivery.
 *
 * Camera verification can optionally inspect first-frame availability using a temporary
 * muted video element. Microphone verification does not record audio or inspect signal
 * amplitude.
 *
 * All acquired resources are owned by the probe. Acquisition and observation are bounded
 * and cancellable, and resource release is attempted on every execution path.
 *
 * These operations may request device permissions and activate physical hardware.
 * Applications should invoke them only in response to an explicit user interaction.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { abortable, checkAbort, DEFAULT_STARTUP_TIMEOUT_MS, observeAbort } from "../internal/async.js";
import { timeoutMs } from "../internal/validation.js";
import { deviceConstraints, mediaDevices } from "./media-devices.js";
import { requestMediaStream, requireSingleTrack, watchTracks } from "./media-stream.js";
import { probeVideoFrames } from "../camera/video-runtime.js";
import type { VideoFrameDetails } from "../camera/video-runtime.js";
import type { MediaRuntimeResult, MediaOperation } from "../shared/media-runtime.js";

/**
 * Configures explicit microphone and camera runtime verification.
 */
export interface DeviceRuntimeProbeOptions {
  /**
   * Identifier of the required media device.
   *
   * When provided, the identifier is applied as an exact device constraint. Otherwise,
   * the browser selects a device according to the supplied constraints and its defaults.
   */
  deviceId?: string;

  /**
   * Additional native media track constraints, such as echo cancellation, resolution
   * or frame rate.
   *
   * An explicit device identifier takes precedence over a deviceId constraint already
   * present in this configuration.
   */
  constraints?: MediaTrackConstraints;

  /**
   * Maximum duration of acquisition and optional frame verification, in milliseconds.
   * Includes time spent waiting for native permission decisions. Defaults to 60000.
   */
  timeoutMs?: number;

  /**
   * Cancels pending acquisition or observation.
   *
   * Cancellation stops the probe from waiting but does not necessarily dismiss a native
   * permission prompt. Streams acquired after cancellation are released by the acquisition
   * utility.
   */
  signal?: AbortSignal;
}

/**
 * Extends device runtime verification with optional camera frame inspection.
 *
 * Frame verification uses a temporary muted video element owned by the probe.
 */
export interface CameraRuntimeProbeOptions extends DeviceRuntimeProbeOptions {
  /**
   * Whether to verify first-frame availability in addition to camera acquisition.
   * Defaults to false.
   *
   * When disabled, verification requires only a valid live video track. When enabled,
   * the probe additionally attempts playback and checks whether a video frame with
   * valid intrinsic dimensions becomes available.
   */
  verifyFrames?: boolean;
}

/**
 * Snapshot of native media track information collected during device verification.
 *
 * The snapshot reflects the acquired track before its resources are released.
 * Device identifiers, labels and other identifying metadata are deliberately excluded.
 *
 * A live track confirms successful acquisition but does not guarantee continuous
 * media delivery or successful processing by other native media APIs.
 */
export interface MicrophoneRuntimeDetails {
  /** Native track lifecycle state at the time of observation. */
  readonly trackReadyState: MediaStreamTrackState;

  /**
   * Whether the native track is temporarily unable to provide media data.
   *
   * Native track muting is independent of application-controlled track disabling
   * and does not indicate whether microphone input contains audible sound.
   */
  readonly muted: boolean;
}

/**
 * Snapshot of camera acquisition and optional video frame verification.
 *
 * Inherits the native track information shared by microphone and camera probes.
 * Additional frame details are included when frame verification produces an observation.
 */
export interface CameraRuntimeDetails extends MicrophoneRuntimeDetails {
  /** Available first-frame observation details, when frame verification was performed. */
  readonly frames?: VideoFrameDetails;
}

/**
 * Verifies whether the browser can acquire a usable microphone track.
 *
 * The probe requests a temporary audio stream and validates that it contains a single
 * live audio track. A temporarily muted track is reported as interrupted rather than
 * being considered fully operational.
 *
 * This operation does not record sound, inspect signal amplitude or create an audio
 * context. Successful verification therefore does not establish Web Audio processing,
 * recording encoder functionality or speech recognition availability.
 *
 * Device acquisition may request microphone permission and activate physical hardware.
 * Invoke this function only in response to an explicit user request.
 *
 * Operational failures are returned as structured diagnostic results. Invalid options
 * and explicit cancellation reject the promise instead.
 *
 * Acquired resources are released before the observation completes whenever native
 * resource release succeeds. Late-acquired streams are also subject to cleanup.
 *
 * @param options - Device selection, native constraints, deadline and cancellation signal.
 * @returns A promise resolving to the observed microphone runtime status and track details.
 * @throws {MediaError} If the options are invalid or the probe is cancelled.
 */
export function probeMicrophone(
  options: DeviceRuntimeProbeOptions = {}
): Promise<MediaRuntimeResult<MicrophoneRuntimeDetails>> {
  return probeDevice("audio", options);
}

/**
 * Verifies whether the browser can acquire a usable camera track.
 *
 * By default, the probe requests a temporary video stream and validates that it contains
 * a single live video track. This acquisition-only mode does not require a video element
 * or successful video playback.
 *
 * When frame verification is enabled, the probe attaches the acquired stream to a
 * temporary muted video element and checks whether an initial video frame is available.
 * This verifies first-frame readiness rather than continuous frame progression.
 *
 * Some browsers may restrict playback or frame delivery in detached video elements.
 * An unsuccessful frame observation therefore does not necessarily indicate that
 * camera acquisition or the physical camera has failed.
 *
 * Applications can use probeVideoFrames() separately on an existing visible video
 * preview to verify continued frame delivery.
 *
 * This operation may request camera permission and activate physical hardware.
 * Invoke it only in response to an explicit user request.
 *
 * The probe owns its temporary resources and does not modify or stop application-owned
 * streams or video elements.
 *
 * @param options - Device selection, constraints, deadline, cancellation and frame verification.
 * @returns A promise resolving to the observed camera runtime status and available details.
 * @throws {MediaError} If the options are invalid or the probe is cancelled.
 */
export function probeCamera(
  options: CameraRuntimeProbeOptions = {}
): Promise<MediaRuntimeResult<CameraRuntimeDetails>> {
  return probeDevice("video", options);
}

/**
 * Implements shared acquisition, observation and resource management for device probes.
 *
 * Both microphone and camera verification use the same acquisition deadline, cancellation
 * handling, track validation and diagnostic classification mechanisms.
 *
 * Camera probes can additionally verify first-frame availability without introducing
 * video playback requirements into acquisition-only verification.
 *
 * An internal cancellation controller coordinates explicit application cancellation,
 * deadline expiration and unexpected camera track termination. These conditions retain
 * distinct diagnostic meanings even though they interrupt the same asynchronous operations.
 *
 * Temporary resources are released independently so an exceptional failure in one
 * cleanup operation does not prevent subsequent cleanup attempts.
 *
 * @param kind - Native media track kind to acquire and verify.
 * @param options - Shared device verification and optional camera frame configuration.
 * @returns A promise resolving to the observed runtime status and available diagnostic details.
 * @throws {MediaError} If the options are invalid or the external signal is aborted.
 */
async function probeDevice(
  kind: "audio" | "video",
  options: CameraRuntimeProbeOptions
): Promise<MediaRuntimeResult<CameraRuntimeDetails>> {
  timeoutMs(options.timeoutMs, "timeoutMs");
  if (options.verifyFrames !== undefined && typeof options.verifyFrames !== "boolean")
    throw new MediaError("invalid-options", "verifyFrames must be a boolean.");

  const verifyFrames = kind === "video" && options.verifyFrames === true;
  const external = options.signal;
  checkAbort(external);

  // Use one internal cancellation signal for acquisition, playback and frame observation.
  // The external signal remains separate so explicit caller cancellation can be distinguished
  // from internal deadlines and unexpected track termination.
  const abort = new AbortController();
  const acquisition = kind === "audio" ? "microphone-probe" : "camera-probe";
  let operation: MediaOperation = acquisition;

  // Acquisition and optional frame verification share one overall deadline, including
  // time spent waiting for native permission decisions.
  const duration = options.timeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const deadline = performance.now() + duration;
  const detach = observeAbort(external, () => abort.abort());
  const timer = setTimeout(
    () => abort.abort(new MediaError("timeout", "Device verification timed out.", undefined, operation)),
    duration
  );

  let stream: MediaStream | undefined;
  let video: HTMLVideoElement | undefined;
  let unwatch: (() => void) | undefined;
  let track: MediaStreamTrack | undefined;
  let frames: VideoFrameDetails | undefined;
  let result: MediaRuntimeResult<CameraRuntimeDetails>;
  let releaseFailure: MediaError | undefined;

  /**
   * Captures an immutable snapshot of the acquired track and optional frame observation.
   *
   * Diagnostic details are unavailable if acquisition or track validation has not succeeded.
   * The snapshot is captured before resource cleanup changes the native track state.
   *
   * @returns Available track and frame information, or undefined if no track was acquired.
   */
  const details = (): CameraRuntimeDetails | undefined =>
    track
      ? Object.freeze({
          trackReadyState: track.readyState,
          muted: track.muted,
          ...(frames ? { frames } : {})
        })
      : undefined;

  try {
    if (typeof mediaDevices().getUserMedia !== "function")
      throw new MediaError("unsupported", "Media acquisition is unavailable.", undefined, operation);

    // Request only the media kind being verified. Microphone verification does not acquire
    // a camera, and camera verification does not acquire a microphone.
    const constraints = deviceConstraints(options.deviceId, options.constraints);
    stream = await requestMediaStream(
      kind === "audio" ? { audio: constraints, video: false } : { audio: false, video: constraints },
      abort.signal
    );
    track = requireSingleTrack(stream, kind);

    if (verifyFrames) {
      operation = "video-frame-verification";

      // Interrupt pending playback or frame observation if the acquired camera track
      // ends, disappears or otherwise becomes invalid.
      unwatch = watchTracks(stream, kind, () =>
        abort.abort(
          new MediaError("device-unavailable", "Camera track ended during verification.", undefined, operation)
        )
      );

      // Use a temporary muted preview to verify video readiness without producing sound
      // or introducing playback changes into an application-owned video element.
      video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await abortable(video.play(), abort.signal);

      // Only first-frame readiness is required here. Continuous frame progression can
      // be verified separately on an existing application-owned preview.
      const observation = await probeVideoFrames(video, {
        requireProgress: false,
        timeoutMs: Math.max(1, deadline - performance.now()),
        signal: abort.signal
      });

      frames = observation.details;
      result = { ...observation, details: details()! };
    } else result = { operation, status: "available", details: details()! };

    // Revalidate the original track after asynchronous observation because a track may
    // have ended or been replaced while playback and frame verification were pending.
    if (requireSingleTrack(stream, kind) !== track)
      throw new MediaError("device-unavailable", "Media track changed during verification.", undefined, operation);

    if (abort.signal.aborted) throw abort.signal.reason;

    // A live but temporarily muted track confirms acquisition without establishing
    // that the native source is currently delivering media data.
    if (result.status === "available" && track.muted)
      result = { ...result, status: "interrupted", details: details()! };
  } catch (failure) {
    // Explicit caller cancellation rejects the public operation instead of returning
    // an unsuccessful runtime observation.
    checkAbort(external);

    // Nested operations may normalize internal cancellation into a generic cancellation
    // error. Preserve the probe's original deadline or track termination reason so these
    // conditions retain their operation-specific diagnostic meaning.
    const error = normalizeError(
      abort.signal.aborted ? abort.signal.reason : failure,
      "service-unavailable",
      operation
    );
    const observation = details();

    result = {
      operation: error.operation ?? operation,
      status:
        error.code === "permission-denied" || error.code === "insecure-context"
          ? "blocked"
          : error.code === "timeout"
            ? "timeout"
            : "unavailable",
      ...(observation ? { details: observation } : {}),
      error
    };
  } finally {
    clearTimeout(timer);
    detach();

    // Native acquisition may complete after cancellation or deadline expiration.
    // The acquisition utility is responsible for stopping streams that arrive late.

    /**
     * Attempts an individual resource release operation.
     *
     * Retains the first normalized cleanup failure without interrupting subsequent
     * cleanup attempts. Resource release failures are reported after all available
     * cleanup operations have been attempted.
     *
     * @param fn - Resource release operation to execute.
     */
    const release = (fn: () => void) => {
      try {
        fn();
      } catch (failure) {
        releaseFailure ??= normalizeError(failure, "service-unavailable", "media-probe-release");
      }
    };

    // Remove track observers and detach the temporary video preview independently.
    // A failed pause operation must not prevent the stream from being detached.
    release(() => unwatch?.());
    release(() => video?.pause());
    release(() => {
      if (video) video.srcObject = null;
    });

    // Attempt to stop every owned track independently so a native stop failure does
    // not prevent the remaining tracks from being released.
    release(() => {
      if (stream) for (const owned of stream.getTracks()) release(() => owned.stop());
    });
  }

  checkAbort(external);

  // Successful acquisition or frame verification does not establish successful resource
  // release. Preserve the observed details while reporting any exceptional cleanup failure.
  if (releaseFailure)
    result = { ...result, operation: "media-probe-release", status: "unavailable", error: releaseFailure };

  return Object.freeze(result);
}
