/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Defines the diagnostic privacy policy and projects native data onto an explicit allowlist.
 * No raw media, transcripts, device identifiers or arbitrary error messages are retained.
 */

import { fileActions } from "../files/file-actions.js";

/**
 * Browser capability properties permitted in diagnostic snapshots.
 */
const CAPABILITY_KEYS = [
  "browser",
  "secureContext",
  "fileInput",
  "captureHint",
  "nativeCameraPicker",
  "nativePhotoLibrary",
  "enumerateDevices",
  "getUserMedia",
  "deviceChange",
  "mediaRecorder",
  "audioLevel",
  "nativeStillCapture",
  "audioWaveform",
  "speechRecognition",
  "localSpeech",
  "speechLanguageAvailability",
  "speechLanguageInstall"
];

/**
 * Recognized audio recording formats permitted in diagnostic reports.
 */
const FORMATS = [
  "audio/webm;codecs=opus",
  "audio/ogg;codecs=opus",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/webm",
  "audio/ogg",
  "audio/wav"
];

/**
 * Recognized media controller lifecycle states.
 */
const STATES = ["idle", "starting", "active", "paused", "stopping", "disposed"];

/**
 * Recognized MediaKit error codes. Native error messages and stack traces are not retained.
 */
const ERRORS = [
  "unsupported",
  "insecure-context",
  "permission-denied",
  "device-unavailable",
  "format-unsupported",
  "language-unavailable",
  "invalid-state",
  "invalid-options",
  "cancelled",
  "no-speech",
  "network-error",
  "empty-recording",
  "limit-exceeded",
  "timeout",
  "audio-context-unavailable",
  "processing-stalled",
  "service-unavailable",
  "unexpected"
];

/**
 * Operation identifiers permitted in diagnostic reports, independently of native error payloads.
 */
const OPERATIONS = [
  "media-acquisition",
  "microphone-probe",
  "camera-probe",
  "video-frame-verification",
  "media-probe-release",
  "device-enumeration",
  "constraint-inspection",
  "track-inspection",
  "camera-start",
  "camera-track",
  "camera-release",
  "frame-capture",
  "still-capture",
  "image-decode",
  "image-encode",
  "audio-context-create",
  "audio-context-resume",
  "audio-context-close",
  "audio-context-runtime",
  "audio-monitor-start",
  "audio-monitor-sample",
  "audio-monitor-track",
  "audio-monitor-release",
  "audio-recording-start",
  "audio-recording-pause",
  "audio-recording-resume",
  "audio-recording-runtime",
  "audio-recording-finalize",
  "audio-recording-release",
  "audio-decode",
  "speech-start",
  "speech-runtime",
  "speech-finalize",
  "speech-language-query",
  "speech-language-install",
  "file-selection"
];
/**
 * Recognized browser permission states, including the fallback for unavailable information.
 */
const PERMISSIONS = ["granted", "denied", "prompt", "unknown"];

/**
 * Recognized recording and speech recognition termination reasons.
 */
const REASONS = ["stopped", "native-ended", "duration-limit", "restart-limit", "cancelled", "error", "stream-ended"];

/**
 * Playground modules permitted to produce diagnostic events.
 */
const SOURCES = ["playground", "devices", "files", "camera", "record", "monitor", "speech", "runtime"];

/**
 * Recognized playground actions permitted in diagnostic event details.
 */
const ACTIONS = [
  "refresh",
  ...Object.values(fileActions).map(({ id }) => id),
  "cancel-picker",
  "clear-files",
  "camera-start",
  "camera-stop",
  "camera-photo",
  "decode-waveform",
  "record-start",
  "record-pause",
  "record-resume",
  "record-stop",
  "record-cancel",
  "level-start",
  "level-resume",
  "level-stop",
  "language-check",
  "language-install",
  "speech-start",
  "speech-stop",
  "speech-cancel",
  "cleanup",
  "probe-audio",
  "probe-microphone",
  "probe-camera",
  "probe-video",
  "probe-cancel"
];

/**
 * Speech recognition activity events that can be recorded without retaining speech content.
 */
const ACTIVITY = ["audio-start", "audio-end", "sound-start", "sound-end", "speech-start", "speech-end", "no-match"];

/**
 * Provides field access to untrusted payloads for immediate allowlist projection.
 * The original object is never stored in diagnostic history.
 *
 * @param {unknown} value - The original payload.
 * @returns {Record<string, unknown>} The readable fields, or an empty object.
 */
function fields(value) {
  return value !== null && typeof value === "object" ? /** @type {Record<string, unknown>} */ (value) : {};
}

/**
 * Accepts a value only if it belongs to the supplied allowlist.
 *
 * @param {string[]} values - The permitted values.
 * @param {unknown} value - The value to validate.
 * @returns {string} The recognized value, or "unknown" if it is not permitted.
 */
const enumValue = (values, value) => (typeof value === "string" && values.includes(value) ? value : "unknown");

/**
 * Normalizes a diagnostic count to a non-negative safe integer.
 *
 * @param {unknown} value - The count to validate.
 * @returns {number} The validated count, or zero if invalid.
 */
const count = (value) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);

/**
 * Normalizes a finite, non-negative measurement to a rounded integer.
 *
 * Used for elapsed time, durations and delays to keep diagnostic values compact and
 * consistent.
 *
 * @param {unknown} value - The measurement to normalize.
 * @returns {number} The rounded measurement, or zero if invalid.
 */
export const normalizeMeasurement = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;

/**
 * Extracts a recognized MediaKit error code without retaining the original error.
 *
 * @param {unknown} error - The error to classify.
 * @returns {string} The recognized error code, or "unexpected" for unrecognized errors.
 */
const errorCode = (error) => {
  const code = enumValue(ERRORS, fields(error).code);
  return code === "unknown" ? "unexpected" : code;
};

/**
 * Retain only known error codes and operation identifiers, never native error payloads.
 *
 * @param {unknown} error - The original error to project.
 * @returns {{code: string, operation?: string}} The recognized error classification.
 */
function errorDetails(error) {
  const operation = enumValue(OPERATIONS, fields(error).operation);
  return { code: errorCode(error), ...(operation === "unknown" ? {} : { operation }) };
}

/**
 * Extracts and sanitizes the diagnostic details permitted for a particular event type.
 *
 * Each supported event type has an explicit set of permitted properties. Arbitrary strings,
 * native objects, media data and user-generated content are excluded rather than serialized
 * and subsequently filtered.
 *
 * Events without permitted details return an empty object. Unrecognized event types return
 * undefined and are excluded from the diagnostic history.
 *
 * @param {string} type - The diagnostic event type.
 * @param {unknown} input - The original event details.
 * @returns {import("../../types.js").DiagnosticDetails | undefined} The sanitized details, or undefined for unsupported events.
 */
function detailsFor(type, input) {
  const value = fields(input);
  switch (type) {
    case "health": {
      const reason = enumValue(
        [
          "track-muted",
          "context-suspended",
          "context-interrupted",
          "processing-waiting",
          "native-restart",
          "session-failed",
          "resource-release-failed"
        ],
        value.reason
      );
      return {
        status: enumValue(["unknown", "healthy", "degraded", "interrupted", "failed"], value.status),
        ...(reason === "unknown" ? {} : { reason })
      };
    }

    case "probe": {
      const result = fields(value.result);
      // Do not copy native details, error messages or device-specific measurements.
      return {
        kind: enumValue(["audio", "microphone", "camera", "video"], value.kind),
        status: enumValue(["available", "unavailable", "blocked", "interrupted", "timeout", "unknown"], result.status),
        operation: enumValue(OPERATIONS, result.operation),
        ...(result.error ? { code: errorCode(result.error) } : {})
      };
    }

    case "action":
      return { action: enumValue(ACTIONS, value.action) };

    case "state":
      return { state: enumValue(STATES, value.state) };

    case "context-state":
      return { state: enumValue(["running", "suspended", "interrupted", "closed"], value.state) };

    case "error":
      return errorDetails(value);

    case "received":
      // Retain the acquisition method and file count, not filenames or file contents.
      return {
        source: enumValue(
          ["Clipboard", "Drag and drop", ...Object.values(fileActions).map(({ source }) => source)],
          value.source
        ),
        count: count(value.count)
      };

    case "enumerated":
    case "waveform":
      return { count: count(value.count) };

    case "captured":
      return { bytes: count(value.bytes) };

    case "recording":
      // Retain recording statistics without storing the audio blob, file or object URL.
      return {
        bytes: count(value.size),
        durationMs: normalizeMeasurement(value.durationMs),
        format: enumValue(FORMATS, value.mimeType),
        reason: enumValue(REASONS, value.reason)
      };

    case "processing":
      return { mode: enumValue(["local", "browser-default"], value.mode) };

    case "restart":
      return { attempt: count(value.attempt), delayMs: normalizeMeasurement(value.delayMs) };

    case "terminated":
      return {
        reason: enumValue(REASONS, value.reason),
        restarts: count(value.restarts),
        ...(value.error ? errorDetails(value.error) : {})
      };

    case "language-check":
      // Record the availability outcome without retaining the requested language tag.
      return {
        availability: enumValue(["available", "downloadable", "downloading", "unavailable"], value.availability)
      };

    case "language-install":
      return { installed: value.installed === true };

    case "permissions":
      return { camera: enumValue(PERMISSIONS, value.camera), microphone: enumValue(PERMISSIONS, value.microphone) };

    // These events describe lifecycle transitions without requiring additional details.
    case "capabilities":
    case "changed":
    case "cancelled":
    case "ready":
    case "cleanup-start":
    case "cleanup-end":
    case "page-restored":
      return {};

    default:
      // Speech activity events require no payload. Ignore all other unsupported events.
      return ACTIVITY.includes(type) ? {} : undefined;
  }
}

/**
 * Projects browser capability information onto the permitted diagnostic schema.
 *
 * @param {unknown} input - The browser capability snapshot.
 * @returns {Record<string, boolean | string | string[]>} A new snapshot containing only known flags and recording formats.
 */
export function sanitizeCapabilities(input) {
  const value = fields(input);
  /** @type {Record<string, boolean | string | string[]>} */
  const caps = Object.fromEntries(
    CAPABILITY_KEYS.map((key) => {
      const flag = value[key];
      return [key, typeof flag === "boolean" ? flag : "unknown"];
    })
  );

  const formats = value.audioMimeTypes;
  caps.audioMimeTypes = FORMATS.filter((type) => Array.isArray(formats) && formats.includes(type));

  return caps;
}

/**
 * Projects an event onto the permitted diagnostic schema before it enters the history.
 *
 * @param {string} source - The playground module producing the event.
 * @param {string} type - The diagnostic event type.
 * @param {unknown} [value={}] - The original event details.
 * @returns {import("../../types.js").DiagnosticEvent | undefined} A sanitized event, or undefined for unsupported events.
 */
export function sanitizeEvent(source, type, value = {}) {
  if (!SOURCES.includes(source)) return;

  const details = detailsFor(type, value);

  return details ? { source, type, details } : undefined;
}

/**
 * Projects supported media controller events without retaining native event objects.
 *
 * High-frequency progress, measurements and recognition results are not retained.
 *
 * @param {string} source - The playground module associated with the controller.
 * @param {unknown} input - The original controller event.
 * @returns {import("../../types.js").DiagnosticEvent | undefined} A sanitized event, or undefined for unsupported events.
 */
export function sanitizeControllerEvent(source, input) {
  const event = fields(input);
  const type = event.type;
  switch (type) {
    case "error":
      return sanitizeEvent(source, "error", event.error);

    case "recording":
      return sanitizeEvent(source, "recording", event.recording);

    case "terminated":
      return sanitizeEvent(source, "terminated", event.termination);

    case "state":
    case "context-state":
    case "restart":
      return sanitizeEvent(source, type, event);

    default:
      return typeof type === "string" && ACTIVITY.includes(type) ? sanitizeEvent(source, type) : undefined;
  }
}
