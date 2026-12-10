/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides audio format negotiation and MIME type utilities for browser-based recording.
 *
 * Recording formats depend on the browser, operating system and available codecs.
 * The utilities support ordered format preferences, mandatory format requirements
 * and fallback to the browser's default recording format.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { requireBrowser } from "../internal/environment.js";

/**
 * Default audio MIME types in preference order.
 *
 * The list prioritizes Opus-based formats, followed by AAC-based MP4 and other common
 * audio containers. Actual recording support is determined by the browser at runtime.
 */
export const AUDIO_MIME_TYPES: readonly string[] = Object.freeze([
  "audio/webm;codecs=opus",
  "audio/ogg;codecs=opus",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/webm",
  "audio/ogg",
  "audio/wav"
]);

/**
 * Selects the first audio MIME type reported as supported by the browser.
 *
 * Candidates are evaluated in their supplied order, allowing callers to prioritize
 * specific containers or codecs. An empty candidate list requests the browser's
 * default recording format.
 *
 * @param candidates - Ordered MIME type preferences.
 * @returns The first supported MIME type, or undefined if no supported candidate is
 *   found, support cannot be probed or the browser default was requested.
 * @throws {MediaError} If the browser environment or MediaRecorder API is
 *   unavailable, or format probing fails.
 */
export function selectAudioMimeType(candidates: readonly string[] = AUDIO_MIME_TYPES): string | undefined {
  requireBrowser();

  if (typeof MediaRecorder === "undefined") throw new MediaError("unsupported", "MediaRecorder is unavailable.");

  if (!candidates.length || typeof MediaRecorder.isTypeSupported !== "function") return undefined;

  try {
    return candidates.find((type) => MediaRecorder.isTypeSupported(type));
  } catch (error) {
    throw normalizeError(error, "format-unsupported");
  }
}

/**
 * Determines whether explicitly requested recording formats are mandatory.
 *
 * - `required`: Only the supplied MIME types may be used. Recording fails if none
 *   of the requested formats can be selected.
 * - `preferred`: The supplied MIME types are tried first, with the browser's
 *   default recording format available as a final fallback.
 */
export type AudioFormatPolicy = "required" | "preferred";

/**
 * Builds an ordered list of recording format candidates according to the requested policy.
 *
 * Duplicate MIME types are removed while preserving their original preference order.
 * Formats explicitly reported as unsupported are excluded. Candidates whose support
 * cannot be determined remain eligible for an actual recording attempt.
 *
 * An undefined candidate represents the browser's default recording format, which
 * can be selected by constructing a MediaRecorder without an explicit MIME type.
 *
 * @param types - Ordered MIME type preferences. If omitted, the default audio MIME
 *   types are used. An empty array explicitly requests the browser default.
 * @param policy - Format negotiation policy. If omitted, explicit preferences do not
 *   permit a browser-default fallback, whereas omitted preferences do.
 * @returns Ordered recording candidates, optionally followed by undefined to
 *   represent the browser-default fallback.
 * @throws {MediaError} If MediaRecorder is unavailable, the supplied options
 *   are invalid or no eligible recording format remains.
 */
export function recordingCandidates(
  types: readonly string[] | undefined,
  policy: AudioFormatPolicy | undefined
): (string | undefined)[] {
  requireBrowser();

  if (typeof MediaRecorder === "undefined") throw new MediaError("unsupported", "MediaRecorder is unavailable.");

  // Validate runtime options because JavaScript callers are not protected by TypeScript.
  if (policy !== undefined && policy !== "required" && policy !== "preferred")
    throw new MediaError("invalid-options", "Unknown recording format policy.");

  if (types?.some((type) => typeof type !== "string" || !type.trim()))
    throw new MediaError("invalid-options", "MIME preferences must contain nonempty strings.");

  // A mandatory format policy cannot be fulfilled without explicit MIME preferences.
  if (policy === "required" && !types?.length)
    throw new MediaError("invalid-options", "Required format policy needs at least one MIME type.");

  if (types?.length === 0) return [undefined];

  // Remove duplicate preferences and exclude formats explicitly reported as unsupported.
  const candidates: (string | undefined)[] = [...new Set(types ?? AUDIO_MIME_TYPES)].filter((type) => {
    try {
      return typeof MediaRecorder.isTypeSupported !== "function" || MediaRecorder.isTypeSupported(type);
    } catch {
      // A failed capability probe does not establish that the format is unsupported.
      // Retain the candidate so actual recorder construction can determine compatibility.
      return true;
    }
  });

  // Allow the browser default as a final fallback when requested by the policy or
  // when the caller has not supplied explicit format preferences.
  if (policy === "preferred" || !types) candidates.push(undefined);

  if (!candidates.length) throw new MediaError("format-unsupported", "None of the requested formats are supported.");

  return candidates;
}

/**
 * Maps common media MIME types to conventional filename extensions.
 *
 * Alternative MIME type spellings and video container types are included because
 * browser recording implementations may report different MIME types for related
 * media formats.
 *
 * Extensions are derived from the reported media type rather than the encoded
 * audio codec, which may vary within the same container.
 */
const AUDIO_FILE_EXTENSIONS: Readonly<Record<string, string>> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
  "audio/flac": "flac",
  "audio/x-m4a": "m4a",
  "audio/3gpp": "3gp",
  "video/mp4": "mp4",
  "video/webm": "webm"
};

/**
 * Determines a conventional filename extension from a recording's MIME type.
 *
 * MIME parameters such as codec identifiers are ignored because the filename
 * extension primarily identifies the media container. The lookup is case-insensitive
 * and ignores surrounding whitespace.
 *
 * For example, `audio/webm;codecs=opus` produces `webm`.
 *
 * @param mimeType - MIME type reported by the recorder or recorded Blob.
 * @returns Filename extension without a leading dot, or "bin" for an unknown MIME type.
 */
export function audioFileExtension(mimeType: string): string {
  const base = mimeType.split(";")[0]?.trim().toLowerCase();

  // Restrict the lookup to explicitly defined MIME types rather than inherited properties.
  return Object.hasOwn(AUDIO_FILE_EXTENSIONS, base ?? "") ? AUDIO_FILE_EXTENSIONS[base ?? ""]! : "bin";
}
