/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Defines the common error model for browser media operations.
 *
 * Native browser APIs report failures through different exception types, error names
 * and event structures. A consistent error model allows applications to handle media
 * failures independently of browser-specific implementations.
 *
 * Stable error codes support programmatic error handling and localization, while
 * diagnostic messages and original error causes provide additional information for
 * troubleshooting.
 *
 * Explicit cancellation is distinguished from unexpected native failures so applications
 * can handle intentional termination without displaying unnecessary error notifications.
 */

import type { MediaOperation } from "./media-runtime.js";

/**
 * Stable error categories used throughout the library.
 *
 * Applications should use these codes rather than parsing error messages when deciding
 * how to respond to failures or selecting localized user-facing messages.
 *
 * - `unsupported`: A required browser API or capability is unavailable.
 * - `insecure-context`: The operation requires a secure browser context.
 * - `permission-denied`: Access to a required resource or service was denied.
 * - `device-unavailable`: A required media device or live track is unavailable.
 * - `format-unsupported`: A requested media format cannot be processed.
 * - `language-unavailable`: A requested speech recognition language is unavailable.
 * - `invalid-state`: The operation is incompatible with the current lifecycle state.
 * - `invalid-options`: One or more supplied configuration options are invalid.
 * - `cancelled`: The operation or session was explicitly cancelled.
 * - `no-speech`: The recognition engine did not detect speech.
 * - `network-error`: A network-dependent media operation failed.
 * - `empty-recording`: Recording completed without producing audio data.
 * - `limit-exceeded`: A configured resource or processing limit was exceeded.
 * - `timeout`: An operation did not complete within its configured deadline.
 * - `audio-context-unavailable`: Native audio context creation or activation failed.
 * - `processing-stalled`: Media processing failed to make observable progress.
 * - `service-unavailable`: A required native media service could not operate.
 * - `unexpected`: A failure could not be assigned to a more specific category.
 */
export type MediaErrorCode =
  | "unsupported"
  | "insecure-context"
  | "permission-denied"
  | "device-unavailable"
  | "format-unsupported"
  | "language-unavailable"
  | "invalid-state"
  | "invalid-options"
  | "cancelled"
  | "no-speech"
  | "network-error"
  | "empty-recording"
  | "limit-exceeded"
  | "timeout"
  | "audio-context-unavailable"
  | "processing-stalled"
  | "service-unavailable"
  | "unexpected";

/**
 * Represents a normalized failure originating from a browser media operation.
 * Import this class explicitly to distinguish it from the native DOM MediaError.
 *
 * Extends the standard Error class with a stable error code that applications can
 * use for programmatic handling and localization.
 *
 * The original native exception, event or other failure value can be preserved
 * through the standard Error cause property without exposing browser-specific
 * error structures as part of the library's error-handling contract. Optional operation
 * metadata identifies the failing operation independently of the error category.
 */
export class MediaError extends Error {
  /**
   * Creates a browser media error with a stable category and diagnostic message.
   *
   * @param code - Machine-readable error category.
   * @param message - Human-readable diagnostic description of the failure.
   * @param cause - Optional original error or value responsible for the failure.
   * @param operation - Optional machine-readable identifier of the failing operation.
   */
  constructor(
    public readonly code: MediaErrorCode,
    message: string,
    cause?: unknown,
    public readonly operation?: MediaOperation
  ) {
    super(message, { cause });
    this.name = "MediaError";
  }
}

/**
 * Determines whether an error represents explicit media operation cancellation.
 *
 * Applications can use this function to distinguish intentional cancellation from
 * technical failures, for example when deciding whether to display an error notification.
 *
 * Only normalized MediaError instances carrying the cancellation code are
 * recognized. Native AbortError exceptions are not automatically treated as explicit
 * application cancellation because they may represent unrelated browser failures.
 *
 * @param error - Arbitrary error or rejection value to inspect.
 * @returns Whether the value represents a normalized media cancellation error.
 */
export function isMediaCancellation(error: unknown): boolean {
  return error instanceof MediaError && error.code === "cancelled";
}

/**
 * Converts an arbitrary failure value into the library's common error model.
 *
 * Existing MediaError instances are returned unchanged, preserving their
 * original identity, classification, diagnostic message and cause.
 *
 * Recognized native error names are mapped to stable media error categories.
 * Unrecognized errors use the supplied fallback category, allowing callers to
 * provide additional context about the operation that failed.
 *
 * Native diagnostic messages are preserved when available. Otherwise, the original
 * failure value is converted into a string. The original value is retained as the
 * error cause for troubleshooting.
 *
 * @param error - Native exception, existing media error or arbitrary rejection value.
 * @param fallback - Category used for unrecognized failures. Defaults to "unexpected".
 * @param operation - Optional identifier used when normalizing a native failure. Existing
 *   normalized errors retain their identity and original operation, if any.
 * @returns A normalized browser media error.
 * @internal
 */
export function normalizeError(
  error: unknown,
  fallback: MediaErrorCode = "unexpected",
  operation?: MediaOperation
): MediaError {
  // Preserve errors that have already been classified by another library operation.
  if (error instanceof MediaError) return error;

  const name = (error as { name?: string } | null)?.name;

  // Map common native exception names to stable, browser-independent error categories.
  const codes: Record<string, MediaErrorCode> = {
    NotAllowedError: "permission-denied",
    SecurityError: "permission-denied",
    NotFoundError: "device-unavailable",
    NotReadableError: "device-unavailable",
    OverconstrainedError: "device-unavailable",
    NotSupportedError: "unsupported",
    InvalidStateError: "invalid-state",
    TypeError: "invalid-options",
    SyntaxError: "invalid-options",

    // A native AbortError does not necessarily originate from application cancellation.
    AbortError: "unexpected"
  };

  return new MediaError(
    name && Object.hasOwn(codes, name) ? codes[name]! : fallback,
    (error as { message?: string } | null)?.message || String(error),
    error,
    operation
  );
}
