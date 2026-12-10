/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Defines the shared lifecycle states, event contracts and configuration options used by
 * media session controllers.
 *
 * A common lifecycle vocabulary allows applications to handle camera sessions, audio recording,
 * microphone monitoring and speech recognition consistently, regardless of the underlying
 * native browser API.
 *
 * Individual controllers use only the lifecycle states and configuration options relevant to
 * their capabilities. Resource management and state transition rules remain the responsibility
 * of each controller.
 */

import type { MediaError } from "./media-error.js";

/**
 * Represents the current lifecycle state of a media session controller.
 *
 * - `idle`: No session is running. The controller is available to start a new session.
 * - `starting`: Native resources are being acquired or an operation is being initialized.
 * - `active`: The session is running and performing its intended media operation.
 * - `paused`: The session is temporarily suspended but retains its associated resources.
 * - `stopping`: The session is undergoing asynchronous termination or result finalization.
 * - `disposed`: The controller has been permanently disposed and cannot start another session.
 *
 * Not every controller supports every state. For example, audio recording supports pausing,
 * while camera acquisition does not. A controller may also return to the starting state when
 * restarting a native operation within an existing logical session.
 */
export type MediaSessionState = "idle" | "starting" | "active" | "paused" | "stopping" | "disposed";

/**
 * Common lifecycle events emitted by media session controllers.
 *
 * State events notify subscribers of lifecycle transitions. Error events report asynchronous
 * session failures using the library's normalized error model.
 *
 * Individual controllers may extend this event model with capability-specific notifications,
 * such as recording progress, audio level measurements or speech recognition results.
 *
 * Explicit cancellation is generally treated as an expected lifecycle operation rather than
 * an asynchronous failure reported through an error event.
 */
export type MediaSessionEvent =
  | { type: "state"; state: MediaSessionState }
  | { type: "error"; error: MediaError };

/**
 * Defines the subscription contract for typed media controller events.
 *
 * Applications register a listener to receive lifecycle notifications and capability-specific
 * events without depending on a particular user interface framework.
 *
 * The returned unsubscribe function removes the registered listener without affecting other
 * listeners or changing the lifecycle of the associated media session.
 *
 * Applications should unsubscribe when notifications are no longer required, for example when
 * destroying a component or disconnecting a controller from its user interface.
 *
 * @typeParam T - Type of events delivered to the registered listener.
 * @param listener - Callback invoked when an event is delivered.
 * @returns Unsubscribe function that removes the registered listener.
 */
export type MediaSubscription<T> = (listener: (event: T) => void) => () => void;

/**
 * Common configuration options for individual media sessions.
 *
 * These options control startup deadlines and cancellation independently of the specific
 * media capability being used.
 */
export interface MediaSessionOptions {
  /**
   * Maximum time allowed for session initialization, in milliseconds.
   *
   * Defaults to 60,000 milliseconds (60 seconds). Depending on the controller, initialization
   * may include permission requests, hardware acquisition, native capability inspection and
   * asynchronous browser API initialization.
   *
   * Exceeding the deadline terminates startup with a timeout error. Native operations that
   * cannot be cancelled directly may continue internally, requiring the controller to ignore
   * obsolete results or release resources acquired after termination.
   */
  startupTimeoutMs?: number;

  /**
   * Optional cancellation signal associated with the entire media session.
   *
   * Cancellation remains effective throughout startup, active operation and asynchronous
   * finalization. A signal that has already been aborted prevents the session from starting.
   *
   * Cancellation signals are session-specific and must not be retained as reusable controller
   * defaults. Applications should supply a new signal for each independently cancellable session.
   */
  signal?: AbortSignal;
}

/**
 * Extends common session options for media operations that produce results asynchronously.
 *
 * Audio recording and speech recognition may require additional processing after a stop
 * request. A finalization deadline prevents missing native completion events from leaving
 * the session's completion promise pending indefinitely.
 */
export interface MediaFinalizationOptions extends MediaSessionOptions {
  /**
   * Maximum time allowed for asynchronous session finalization, in milliseconds.
   *
   * Defaults to 10,000 milliseconds (10 seconds). The deadline applies after normal
   * termination has been requested, while waiting for remaining native data, recognition
   * results or completion events.
   *
   * Exceeding the deadline terminates the session with a timeout error rather than reporting
   * an incomplete result as a successful completion.
   */
  stopTimeoutMs?: number;
}
