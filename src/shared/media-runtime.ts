/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Defines shared diagnostic contracts for media runtime verification.
 *
 * Runtime observations are independent of passive API exposure and controller lifecycle
 * states. They describe a particular operation at a particular time, not a permanent
 * property of the browser, device or operating system.
 */

import type { MediaError } from "./media-error.js";

/**
 * Identifies an operation that produced a media error or runtime diagnostic result.
 *
 * These identifiers are stable, machine-readable labels rather than browser exception
 * names or inferred operating system causes. A session-wide startup deadline identifies
 * the controller startup operation when several native operations are pending concurrently.
 */
export type MediaOperation =
  | "microphone-probe"
  | "camera-probe"
  | "video-frame-verification"
  | "media-probe-release"
  | "media-acquisition"
  | "device-enumeration"
  | "constraint-inspection"
  | "track-inspection"
  | "camera-start"
  | "camera-track"
  | "camera-release"
  | "frame-capture"
  | "still-capture"
  | "image-decode"
  | "image-encode"
  | "audio-context-create"
  | "audio-context-resume"
  | "audio-context-close"
  | "audio-context-runtime"
  | "audio-monitor-start"
  | "audio-monitor-sample"
  | "audio-monitor-track"
  | "audio-monitor-release"
  | "audio-recording-start"
  | "audio-recording-pause"
  | "audio-recording-resume"
  | "audio-recording-runtime"
  | "audio-recording-finalize"
  | "audio-recording-release"
  | "audio-decode"
  | "speech-start"
  | "speech-runtime"
  | "speech-finalize"
  | "speech-language-query"
  | "speech-language-install"
  | "file-selection";

/**
 * Outcome of an explicit runtime observation, independent of passive capability detection.
 *
 * - `available`: The requested operation was verified successfully.
 * - `unavailable`: The operation could not be established in the current environment.
 * - `blocked`: Access or execution was denied by a permission or browser policy.
 * - `interrupted`: Processing was temporarily suspended or interrupted.
 * - `timeout`: Verification did not complete before its deadline.
 * - `unknown`: The available evidence does not establish operational availability.
 *
 * A negative observation is not permanent and does not identify a specific OS-level cause.
 * Explicit cancellation is reported separately as a cancellation error, not unavailability.
 */
export type MediaRuntimeStatus = "available" | "unavailable" | "blocked" | "interrupted" | "timeout" | "unknown";

/**
 * Result of an explicit runtime observation with optional technology-specific details.
 *
 * Details describe only the observed operation. For example, an available audio context
 * does not establish that microphone acquisition or speech recognition will succeed.
 * An optional error provides diagnostic context for an unsuccessful observation.
 *
 * @typeParam T - Technology-specific observation details.
 */
export interface MediaRuntimeResult<T = undefined> {
  readonly operation: MediaOperation;
  readonly status: MediaRuntimeStatus;
  readonly details?: T;
  readonly error?: MediaError;
}
