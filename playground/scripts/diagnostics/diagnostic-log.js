/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Maintains a bounded, privacy-conscious diagnostic history independently of the DOM.
 */

import {
  normalizeMeasurement,
  sanitizeCapabilities,
  sanitizeControllerEvent,
  sanitizeEvent
} from "./diagnostic-policy.js";

/**
 * Creates an independent, bounded in-memory diagnostic event history.
 *
 * The history retains a configurable number of recent events. When its capacity is reached,
 * the oldest entry is removed and the omitted event counter is incremented.
 *
 * Events use sequential identifiers and elapsed time relative to the creation or most recent
 * clearing of the history rather than absolute timestamps.
 *
 * Browser capabilities and permission states are retained separately from the event history,
 * providing the latest known environment information even after older events are discarded.
 *
 * The injected clock and change callback support deterministic testing and integration with
 * presentation layers without introducing a dependency on the DOM.
 *
 * @param {object} [options={}] - Diagnostic history configuration.
 * @param {number} [options.capacity=200] - Maximum retained events, from 1 to 1000.
 * @param {() => number} [options.clock] - Clock returning time in milliseconds.
 *   Defaults to performance.now().
 * @param {() => void} [options.onChange] - Callback invoked after the history changes.
 * @throws {RangeError} If the capacity is outside the permitted integer range.
 */
export function createDiagnostics({ capacity = 200, clock = () => performance.now(), onChange = () => {} } = {}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1000)
    throw new RangeError("Invalid diagnostic capacity");

  // Retained events and the number of older events removed due to the capacity limit.
  /** @type {import("../../types.js").DiagnosticEntry[]} */
  let entries = [];
  let omitted = 0;

  // Sequence numbers continue increasing when older entries are discarded.
  let sequence = 0;

  // The reference time used to calculate relative event timestamps.
  let started = clock();

  // Latest environment snapshots, maintained independently of the bounded event history.
  /** @type {Record<string, boolean | string | string[]>} */
  let caps = {};
  /** @type {import("../../types.js").DiagnosticDetails} */
  let permissions = { camera: "unknown", microphone: "unknown" };

  /**
   * Adds a supported, sanitized event to the diagnostic history.
   *
   * Unrecognized sources and event types are ignored. When the history is full, the oldest
   * event is removed before the new event is appended.
   *
   * @param {string} source - The playground module producing the event.
   * @param {string} type - The diagnostic event type.
   * @param {unknown} [value={}] - The original event details to sanitize.
   */
  function add(source, type, value = {}) {
    append(sanitizeEvent(source, type, value));
  }

  /**
   * Retains only events already projected by the diagnostic privacy policy.
   *
   * @param {import("../../types.js").DiagnosticEvent | undefined} event - Sanitized event;
   *   undefined indicates that the policy excluded the original payload.
   */
  function append(event) {
    if (!event) return;

    // Enforce the capacity limit while accounting for discarded historical entries.
    if (entries.length === capacity) {
      entries.shift();
      omitted++;
    }

    entries.push({ sequence: ++sequence, elapsedMs: normalizeMeasurement(clock() - started), ...event });

    onChange();
  }

  /**
   * Updates the latest browser capability snapshot and records a capability discovery event.
   *
   * Only recognized boolean capability properties and allowlisted audio formats are retained.
   * Missing or unexpected capability values are represented as "unknown".
   *
   * @param {unknown} value - The browser capability snapshot.
   */
  function capabilities(value) {
    caps = sanitizeCapabilities(value);

    add("devices", "capabilities");
  }

  /**
   * Updates the latest camera and microphone permission states.
   *
   * Permission values are normalized before being retained in the snapshot and event history.
   *
   * @param {string} camera - The reported camera permission state.
   * @param {string} microphone - The reported microphone permission state.
   */
  function setPermissions(camera, microphone) {
    const event = sanitizeEvent("devices", "permissions", { camera, microphone });

    if (!event) return;
    permissions = event.details;
    append(event);
  }

  /**
   * Records an error using only its recognized MediaKit error code.
   *
   * Error messages, stack traces and native error causes are deliberately excluded.
   *
   * @param {string} source - The playground module reporting the error.
   * @param {unknown} value - The original error.
   */
  function error(source, value) {
    add(source, "error", value);
  }

  /**
   * Converts supported media controller events into sanitized diagnostic entries.
   *
   * Lifecycle transitions, errors, completed recordings, recognition restarts and termination
   * information are retained. High-frequency progress and audio level events are ignored to
   * avoid overwhelming the bounded history.
   *
   * Speech activity notifications are recorded without transcript or recognition result data.
   *
   * @param {string} source - The playground module associated with the controller.
   * @param {unknown} event - The original media controller event.
   */
  function controller(source, event) {
    append(sanitizeControllerEvent(source, event));
  }

  /**
   * Creates an independent, JSON-compatible snapshot of the current diagnostic state.
   *
   * Includes the schema version, latest browser capabilities, permission states, capacity,
   * omitted event count and retained event history.
   *
   * The returned snapshot can be inspected, modified or exported without affecting the
   * diagnostic data retained internally.
   *
   * @returns {import("../../types.js").DiagnosticSnapshot} An independent copy of the complete diagnostic state.
   */
  function snapshot() {
    // All stored data is already sanitized and JSON-compatible. Serialization creates
    // an independent copy without exposing references to the retained history.
    return JSON.parse(
      JSON.stringify({ schemaVersion: 1, capabilities: caps, permissions, capacity, omitted, events: entries })
    );
  }

  /**
   * Clears the diagnostic event history and resets its counters and reference time.
   *
   * The latest browser capability and permission snapshots are preserved because they
   * describe the current environment rather than historical activity.
   */
  function clear() {
    entries = [];
    omitted = 0;
    sequence = 0;
    started = clock();

    onChange();
  }

  return { add, capabilities, permissions: setPermissions, error, controller, snapshot, clear };
}
