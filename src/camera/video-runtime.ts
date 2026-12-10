/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides utilities for verifying video frame readiness and progression on existing
 * video elements.
 *
 * Video frame verification distinguishes between the availability of a currently
 * displayed frame and the continued delivery of new frames. Frame metadata and native
 * playback quality counters are used instead of pixel content so visually unchanged
 * scenes remain valid video content.
 *
 * Observations are bounded and cancellable. Missing frame progression does not
 * necessarily indicate a hardware or playback failure because browser scheduling,
 * document visibility and playback state can influence frame delivery.
 *
 * These utilities do not acquire media hardware, control playback or take ownership
 * of existing video elements and their associated media resources.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { checkAbort, abortError } from "../internal/async.js";
import { requireBrowser } from "../internal/environment.js";
import { timeoutMs } from "../internal/validation.js";
import type { MediaRuntimeResult } from "../shared/media-runtime.js";

/**
 * Configures an explicit video frame observation on an application-owned video element.
 */
export interface VideoFrameProbeOptions {
  /**
   * Maximum observation duration, in milliseconds. Defaults to 5000.
   */
  timeoutMs?: number;

  /**
   * Cancels the pending observation without modifying playback, changing the video
   * source or releasing application-owned media resources.
   */
  signal?: AbortSignal;

  /**
   * Whether verification requires evidence of new video frames rather than merely
   * confirming that a currently available frame can be displayed. Defaults to true.
   */
  requireProgress?: boolean;
}

/**
 * Snapshot of video frame availability and processing progression.
 *
 * The snapshot describes observable frame delivery rather than the visual content
 * of individual frames. Identical successive images can therefore represent normal
 * video processing.
 *
 * Progression information may be unavailable when the browser does not expose
 * suitable frame observation APIs or when only frame readiness was requested.
 */
export interface VideoFrameDetails {
  /** Whether a video frame with valid intrinsic dimensions is currently available. */
  readonly frameReceived: boolean;

  /**
   * Whether delivery of new video frames was confirmed. Omitted when progression
   * verification was not requested or a suitable observation mechanism is unavailable.
   */
  readonly framesAdvancing?: boolean;

  /** Intrinsic video width, in pixels, at the time of observation. */
  readonly width: number;

  /** Intrinsic video height, in pixels, at the time of observation. */
  readonly height: number;

  /**
   * Native observation mechanism used during verification.
   *
   * - frame-callback uses successive native video frame presentation notifications.
   * - playback-quality uses native processed and dropped frame counters.
   * - readiness uses the video element's readiness state and intrinsic dimensions.
   */
  readonly method: "frame-callback" | "playback-quality" | "readiness";
}

/**
 * Determines whether the video element currently exposes a usable video frame.
 *
 * A frame is considered available when the native readiness state indicates that
 * data for the current playback position exists and both intrinsic dimensions
 * are greater than zero.
 *
 * Frame readiness does not establish that new frames are continuing to arrive.
 *
 * @param video - Existing video element to inspect.
 * @returns Whether a frame with valid intrinsic dimensions is available.
 */
function hasFrame(video: HTMLVideoElement): boolean {
  return video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
}

/**
 * Retrieves the number of video frames not reported as dropped by the browser.
 *
 * Subtracting dropped frames from the total frame count provides an alternative
 * indication of frame progression when native video frame callbacks are unavailable.
 *
 * An unavailable inspection method or an invalid counter value results in undefined
 * rather than an assumed frame count.
 *
 * @param video - Existing video element whose playback quality is inspected.
 * @returns Non-negative frame count, or undefined if the count cannot be established.
 */
function frameCount(video: HTMLVideoElement): number | undefined {
  const quality = video.getVideoPlaybackQuality?.();
  if (!quality) return undefined;
  const count = quality.totalVideoFrames - quality.droppedVideoFrames;
  return Number.isFinite(count) && count >= 0 ? count : undefined;
}

/**
 * Verifies video frame readiness or continued frame delivery on an existing video element.
 *
 * When progression verification is enabled, native video frame callbacks are preferred.
 * Playback quality counters provide an alternative when frame callbacks are unavailable.
 * If neither mechanism is supported, the observation falls back to frame readiness
 * without claiming that continued frame delivery has been verified.
 *
 * Frame progression is established independently of pixel differences and playback
 * clock advancement. A visually unchanged scene does not indicate a frozen video source,
 * and an advancing playback clock alone does not establish that new frames are delivered.
 *
 * The observation is associated with the video source present at startup. Replacing
 * that source during verification invalidates the observation.
 *
 * A finite observation cannot reliably determine the underlying cause of missing frames,
 * particularly when playback is paused, has ended or is affected by browser scheduling
 * restrictions.
 *
 * The operation removes its timers, cancellation listener and pending frame callback
 * before completing. It does not acquire hardware, start or pause playback, modify the
 * video element or stop associated media tracks.
 *
 * Operational failures are returned as structured diagnostic results. Invalid options
 * and explicit cancellation reject the promise instead.
 *
 * @param video - Existing application-owned video element with its source already assigned.
 * @param options - Observation deadline, optional cancellation signal and verification mode.
 * @returns A promise resolving to the observed runtime status and available frame details.
 * @throws {MediaError} If the options are invalid or the observation is cancelled.
 */
export async function probeVideoFrames(
  video: HTMLVideoElement,
  options: VideoFrameProbeOptions = {}
): Promise<MediaRuntimeResult<VideoFrameDetails>> {
  timeoutMs(options.timeoutMs, "timeoutMs");
  if (options.requireProgress !== undefined && typeof options.requireProgress !== "boolean")
    throw new MediaError("invalid-options", "requireProgress must be a boolean.");
  const signal = options.signal;
  checkAbort(signal);
  const operation = "video-frame-verification";

  try {
    requireBrowser();
    const progress = options.requireProgress ?? true;

    // Capture the original source references so a replacement source cannot contribute
    // frame observations to the verification of the previous source.
    const initialStream = video.srcObject;
    const initialSrc = video.src;
    const initialCurrentSrc = video.currentSrc;

    // Frame callbacks are usable only when both registration and cancellation are supported.
    const nativeCallback =
      typeof video.requestVideoFrameCallback === "function" && typeof video.cancelVideoFrameCallback === "function";

    // Capture the initial playback quality counter only when progression verification
    // is required and the preferred frame callback mechanism is unavailable.
    const initialCount = progress && !nativeCallback ? frameCount(video) : undefined;
    const method = !progress
      ? "readiness"
      : nativeCallback
        ? "frame-callback"
        : initialCount !== undefined
          ? "playback-quality"
          : "readiness";
    let advancing = false;

    /**
     * Captures an immutable snapshot of the current video frame observation.
     *
     * Progression information is included only when progression was requested and
     * the selected observation mechanism supports its verification.
     *
     * @returns Current frame availability, dimensions and observation mechanism.
     */
    const details = (): VideoFrameDetails =>
      Object.freeze({
        frameReceived: hasFrame(video),
        ...(progress && method !== "readiness" ? { framesAdvancing: advancing } : {}),
        width: video.videoWidth,
        height: video.videoHeight,
        method
      });

    return await new Promise<MediaRuntimeResult<VideoFrameDetails>>((resolve, reject) => {
      let interval: ReturnType<typeof setInterval> | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let callback: number | undefined;
      let settled = false;
      let previousFrame: number | undefined;

      /**
       * Completes the observation and releases its temporary observation resources.
       *
       * The settlement guard prevents competing frame callbacks, timers and cancellation
       * notifications from completing the same observation more than once.
       *
       * Diagnostic details can be omitted when the original observation has become
       * invalid, such as when the application replaces the video source.
       *
       * Explicit cancellation takes precedence over a runtime observation result.
       *
       * @param status - Final runtime observation status.
       * @param error - Optional normalized error describing the observed failure.
       * @param includeDetails - Whether to include the current video frame snapshot.
       */
      const finish = (status: MediaRuntimeResult["status"], error?: MediaError, includeDetails = true) => {
        if (settled) return;
        settled = true;
        clearInterval(interval);
        clearTimeout(deadline);
        signal?.removeEventListener("abort", abort);
        try {
          if (callback !== undefined) video.cancelVideoFrameCallback(callback);
          if (signal?.aborted) reject(abortError(signal));
          else
            resolve(
              Object.freeze({
                operation,
                status,
                ...(includeDetails ? { details: details() } : {}),
                ...(error ? { error } : {})
              })
            );
        } catch (failure) {
          reject(failure);
        }
      };

      const abort = () => finish("unknown");

      /**
       * Evaluates the current source, playback state and available frame evidence.
       *
       * A changed source invalidates the original observation. Native playback errors
       * are reported independently of frame readiness.
       *
       * When progression is required, successful verification additionally requires
       * confirmed frame advancement and playback that is neither paused nor ended.
       */
      const inspect = () => {
        if (settled) return;
        try {
          if (
            video.srcObject !== initialStream ||
            video.src !== initialSrc ||
            (initialCurrentSrc && video.currentSrc !== initialCurrentSrc)
          ) {
            finish(
              "unknown",
              new MediaError("invalid-state", "Video source changed during verification.", undefined, operation),
              false
            );
          } else if (video.error) {
            finish(
              "unavailable",
              new MediaError("service-unavailable", "Video playback failed.", video.error, operation)
            );
          } else if (hasFrame(video)) {
            if (!progress) finish("available");
            // Frame readiness alone cannot establish continued frame delivery.
            else if (method === "readiness") finish("unknown");
            else {
              if (method === "playback-quality") {
                const current = frameCount(video);
                advancing = current !== undefined && current > initialCount!;
              }
              if (advancing && !video.paused && !video.ended) finish("available");
            }
          }
        } catch (failure) {
          finish("unavailable", normalizeError(failure, "service-unavailable", operation));
        }
      };

      /**
       * Processes a native video frame presentation notification.
       *
       * The first notification establishes the presentation counter baseline.
       * A subsequent notification with an increased counter confirms that new
       * frames are being presented, independently of their visual content.
       *
       * Another frame callback is registered only while verification remains pending.
       *
       * @param _now - Native high-resolution callback timestamp, not used for verification.
       * @param metadata - Native metadata describing the presented video frame.
       */
      const observe = (_now: number, metadata: VideoFrameCallbackMetadata) => {
        callback = undefined;
        if (settled) return;

        if (previousFrame !== undefined && metadata.presentedFrames > previousFrame) advancing = true;
        previousFrame = metadata.presentedFrames;
        inspect();
        if (!settled) schedule();
      };

      /**
       * Registers the next native video frame callback.
       *
       * Registration failures are converted into structured runtime observations
       * and follow the same resource cleanup path as other verification failures.
       */
      const schedule = () => {
        try {
          callback = video.requestVideoFrameCallback(observe);
        } catch (failure) {
          finish("unavailable", normalizeError(failure, "service-unavailable", operation));
        }
      };

      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) return abort();

      // Inspect immediately because an existing frame may already satisfy readiness
      // verification without requiring timers or native frame callbacks.
      inspect();
      if (settled) return;

      if (progress && nativeCallback) schedule();
      if (settled) return;

      // Periodic inspection also detects source replacement, playback errors and changes
      // in frame counters when native frame presentation notifications are not delivered.
      interval = setInterval(inspect, 50);

      deadline = setTimeout(() => {
        // Perform a final inspection because timer throttling may have delayed an earlier
        // observation. Paused or ended playback is classified as interrupted rather than
        // treating the absence of new frames as evidence of a processing failure.
        inspect();
        if (!settled)
          finish(
            video.paused || video.ended ? "interrupted" : "timeout",
            new MediaError("timeout", "Video frame verification did not complete.", undefined, operation)
          );
      }, options.timeoutMs ?? 5000);
    });
  } catch (failure) {
    // Preserve explicit cancellation semantics while normalizing other failures into
    // a runtime result that does not assume a particular hardware or operating system cause.
    checkAbort(signal);
    const error = normalizeError(failure, "service-unavailable", operation);
    return Object.freeze({ operation, status: "unavailable", error });
  }
}
