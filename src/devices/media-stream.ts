/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared media stream acquisition, validation and lifecycle utilities.
 *
 * Native media stream acquisition is extended with AbortSignal cancellation. Because
 * getUserMedia() cannot be cancelled directly, streams acquired after cancellation
 * are immediately released to prevent camera or microphone resources from remaining active.
 *
 * Track monitoring combines native lifecycle events with periodic validation to detect
 * device disconnections, explicit track termination and changes to stream composition.
 *
 * Resource ownership remains the responsibility of the caller. Only owned media streams
 * may be released using the cleanup utilities provided by this module.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { abortError } from "../internal/async.js";
import { attemptCleanup } from "../internal/resources.js";
import { mediaDevices } from "./media-devices.js";
import type { MediaOperation } from "../shared/media-runtime.js";

/**
 * Releases an owned media stream by stopping all its tracks.
 *
 * Stopping a track indicates that the application no longer requires its associated
 * media source. The browser may keep the underlying hardware active if other tracks
 * or applications still use the same source.
 *
 * This function must not be called on borrowed streams because their lifecycle belongs
 * to another owner.
 *
 * @param stream - Owned media stream whose tracks must be stopped.
 */
export function releaseMediaStream(stream: MediaStream, operation: MediaOperation = "media-acquisition"): void {
  releaseMediaTracks(stream.getTracks(), operation);
}

/** Attempts every owned track release before reporting a failure. */
export function releaseMediaTracks(tracks: Iterable<MediaStreamTrack>, operation: MediaOperation): void {
  const failures: unknown[] = [];
  for (const track of tracks) {
    attemptCleanup(
      () => track.stop(),
      (error) => failures.push(error)
    );
  }
  if (failures.length)
    throw new MediaError(
      "service-unavailable",
      "One or more media tracks could not be released.",
      new AggregateError(failures),
      operation
    );
}

/**
 * Acquires a native media stream with optional cancellation support.
 *
 * The supplied constraints determine which camera or microphone resources are requested.
 * The browser may prompt the user for permission before resolving the acquisition.
 *
 * Native getUserMedia() does not accept an AbortSignal. Cancellation therefore rejects
 * the enclosing promise without interrupting the underlying browser request. If the
 * browser subsequently returns a stream, its tracks are immediately stopped.
 *
 * Ownership of a successfully acquired stream is transferred to the caller, which must
 * release its tracks when they are no longer required.
 *
 * @param constraints - Native audio and video acquisition constraints.
 * @param signal - Optional cancellation signal associated with the acquisition.
 * @returns A promise resolving to a caller-owned media stream.
 * @throws {MediaError} If acquisition fails, permissions are denied, the required
 *   browser capabilities are unavailable or the operation is cancelled.
 */
export async function requestMediaStream(
  constraints: MediaStreamConstraints,
  signal?: AbortSignal
): Promise<MediaStream> {
  try {
    // Reject an already cancelled operation before requesting permissions or hardware.
    if (signal?.aborted) throw abortError(signal);

    const pending = mediaDevices().getUserMedia(constraints);

    // Without cancellation, the native acquisition promise needs no additional wrapping.
    if (!signal) return await pending;

    return await new Promise<MediaStream>((resolve, reject) => {
      // Reject immediately on cancellation while allowing the native request to settle.
      const abort = () => {
        signal.removeEventListener("abort", abort);
        reject(abortError(signal));
      };

      signal.addEventListener("abort", abort, { once: true });

      // Recheck cancellation after listener registration to avoid missing an abort.
      if (signal.aborted) abort();

      pending.then(
        (stream) => {
          signal.removeEventListener("abort", abort);

          // A permission request may resolve after the enclosing operation was cancelled.
          // Release the late-acquired stream instead of leaving its media resources active.
          if (signal.aborted) {
            // The caller has already been cancelled. Attempt every release without
            // creating an unhandled rejection from the detached native promise.
            try {
              releaseMediaStream(stream);
            } catch {
              /* No live caller remains to receive the cleanup error. */
            }
            reject(abortError(signal));
          } else resolve(stream);
        },
        (error) => {
          // Remove the cancellation listener on native failure as well as on success.
          signal.removeEventListener("abort", abort);
          reject(error);
        }
      );
    });
  } catch (error) {
    throw normalizeError(error, "unexpected", "media-acquisition");
  }
}

/**
 * Validates that a media stream contains exactly one live track of the requested kind.
 *
 * Controllers use this function to enforce single-track processing and avoid ambiguity
 * when selecting the audio or video track associated with a media session.
 *
 * Multiple tracks of the requested kind are rejected, even if some of them have already
 * ended. Tracks of other kinds are ignored and may be validated separately by the caller.
 *
 * This operation does not modify the stream, stop tracks or change resource ownership.
 *
 * @param stream - Media stream whose tracks must be inspected.
 * @param kind - Required track kind, either audio or video.
 * @returns The single live track of the requested kind.
 * @throws {MediaError} If multiple matching tracks exist or no live matching
 *   track is available.
 */
export function requireSingleTrack(stream: MediaStream, kind: "audio" | "video"): MediaStreamTrack {
  const tracks = kind === "audio" ? stream.getAudioTracks() : stream.getVideoTracks();

  if (tracks.length > 1) throw new MediaError("invalid-options", `Exactly one ${kind} track is supported.`);

  const track = tracks[0];

  if (!track || track.readyState !== "live") throw new MediaError("device-unavailable", `No live ${kind} track.`);

  return track;
}

/**
 * Interval between periodic media track lifecycle checks, in milliseconds.
 *
 * Polling complements native ended events because explicitly stopping a track does
 * not emit that event. A short interval provides reasonably responsive termination
 * detection without requiring continuous inspection.
 */
const TRACK_CHECK_INTERVAL_MS = 100;

/**
 * Monitors the lifecycle and identity of a single media track within a stream.
 *
 * Monitoring combines the native ended event with periodic checks of the track's
 * ready state and the stream's current track composition.
 *
 * The termination callback is invoked when any of the following conditions occurs:
 *
 * - The browser emits an ended event for the monitored track.
 * - The track is explicitly stopped or otherwise ceases to be live.
 * - The monitored track is removed from the stream.
 * - The monitored track is replaced by another track of the same kind.
 * - Additional tracks of the same kind are added to the stream.
 *
 * Monitoring automatically stops before invoking the termination callback, ensuring
 * that the callback is invoked at most once.
 *
 * The returned unsubscribe function removes the native event listener and periodic
 * timer without stopping media tracks or modifying the stream.
 *
 * @param stream - Media stream containing the track to monitor.
 * @param kind - Track kind to monitor, either audio or video.
 * @param onEnded - Callback invoked when the original track is no longer usable or
 *   the stream no longer satisfies the single-track requirement.
 * @param onMuted - Optional callback when the live track becomes muted or unmuted.
 *   The initial muted state is available on the track itself.
 * @returns Unsubscribe function that terminates monitoring.
 * @throws {MediaError} If the stream does not initially contain exactly one
 *   live track of the requested kind.
 */
export function watchTracks(
  stream: MediaStream,
  kind: "audio" | "video",
  onEnded: () => void,
  onMuted?: (muted: boolean) => void
): () => void {
  // Retain the original track identity so replacement tracks can also be detected.
  const track = requireSingleTrack(stream, kind);

  let watching = true;
  let muted = track.muted === true;

  /**
   * Checks whether the original track remains live and is still the only track
   * of its kind within the stream.
   *
   * Periodic inspection detects changes that do not necessarily produce a native
   * ended event, including explicit track termination and stream composition changes.
   */
  const check = () => {
    if (!watching) return;

    const tracks = kind === "audio" ? stream.getAudioTracks() : stream.getVideoTracks();

    if (track.readyState !== "live" || tracks.length !== 1 || tracks[0] !== track) {
      ended();
      return;
    }

    // Muting is temporary source interruption, not track termination or user silence.
    const next = track.muted === true;
    if (next !== muted) {
      muted = next;
      onMuted?.(muted);
    }
  };

  /**
   * Terminates monitoring and notifies the caller exactly once.
   *
   * Cleanup occurs before callback invocation so native events, periodic checks
   * and synchronous operations performed by the caller cannot trigger duplicate
   * termination notifications.
   */
  const ended = () => {
    if (!watching) return;

    unwatch();
    onEnded();
  };

  // Supplement native lifecycle notifications with periodic track validation.
  const timer = setInterval(check, TRACK_CHECK_INTERVAL_MS);

  /**
   * Releases monitoring resources without affecting the media stream or its tracks.
   *
   * Repeated calls are harmless, allowing callers to perform unconditional cleanup
   * when their media session terminates.
   */
  const unwatch = () => {
    watching = false;
    clearInterval(timer);
    track.removeEventListener("ended", ended);
    track.removeEventListener("mute", check);
    track.removeEventListener("unmute", check);
  };

  track.addEventListener("ended", ended);
  if (onMuted) {
    track.addEventListener("mute", check);
    track.addEventListener("unmute", check);
  }

  return unwatch;
}
