/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared asynchronous lifecycle utilities for browser media operations.
 *
 * Native browser APIs frequently combine promises, event-driven completion and operations
 * that cannot be cancelled directly. These utilities establish consistent cancellation,
 * timeout and error handling across media session controllers.
 *
 * Cancellation and timeout handling affect the enclosing promise rather than necessarily
 * interrupting the underlying native operation. Callers remain responsible for ignoring
 * obsolete results and releasing resources acquired after session termination.
 */

import { MediaError } from "../shared/media-error.js";
import type { MediaOperation } from "../shared/media-runtime.js";

/**
 * Creates a promise that can be resolved or rejected externally.
 *
 * Useful for event-driven operations whose completion depends on native browser events
 * rather than an immediately available asynchronous result.
 *
 * Each deferred promise exposes its settlement functions alongside the promise itself,
 * allowing session controllers to complete or reject an operation from event handlers.
 *
 * @typeParam T - Type of the successful completion value.
 * @returns An object containing the promise and its resolve and reject functions.
 */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;

  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  // Event-driven sessions may fail before a caller observes their completion promise.
  // Suppress unhandled rejection warnings without changing the original promise's outcome.
  void promise.catch(() => {});

  return { promise, resolve, reject };
}

/**
 * Creates a standardized cancellation error.
 *
 * @returns A new error identifying an explicitly cancelled operation.
 */
export const cancelled = () => new MediaError("cancelled", "The operation was cancelled.");

/**
 * Creates a standardized error for an operation that is incompatible with the current
 * controller or session lifecycle state.
 *
 * @returns A new error identifying an invalid lifecycle operation.
 */
export const invalidState = () => new MediaError("invalid-state", "Operation not allowed in the current state.");

/**
 * Determines the appropriate error for an aborted operation.
 *
 * Internal session controllers may abort operations with a specific MediaError,
 * such as a timeout or device disconnection. Preserving that error allows callers to
 * distinguish the actual termination reason from ordinary cancellation.
 *
 * Other abort reasons are converted into the library's standardized cancellation error.
 *
 * @param signal - Cancellation signal containing the termination reason.
 * @returns Existing typed termination error or a new cancellation error.
 */
export function abortError(signal: AbortSignal): MediaError {
  return signal.reason instanceof MediaError ? signal.reason : cancelled();
}

/**
 * Default timeout for initializing a media session, in milliseconds.
 *
 * Allows sufficient time for user permission prompts, hardware acquisition and native
 * media initialization. Defaults to 60 seconds.
 */
export const DEFAULT_STARTUP_TIMEOUT_MS = 60_000;

/**
 * Default timeout for stopping or finalizing a media session, in milliseconds.
 *
 * Prevents missing native completion events or unresolved shutdown promises from leaving
 * a session pending indefinitely. Defaults to 10 seconds.
 */
export const DEFAULT_STOP_TIMEOUT_MS = 10_000;

/**
 * Wraps an existing promise with AbortSignal cancellation support.
 *
 * The returned promise settles when the original promise resolves or rejects, or when
 * the supplied signal is aborted, whichever occurs first.
 *
 * Cancellation does not interrupt the underlying operation. Callers remain responsible
 * for releasing resources or ignoring native results that arrive after cancellation.
 *
 * The cancellation listener is removed whenever the operation settles. Rejections from
 * the underlying promise remain observed even after cancellation.
 *
 * @typeParam T - Type of the successful operation result.
 * @param promise - Existing asynchronous operation to observe.
 * @param signal - Cancellation signal associated with the operation.
 * @returns A promise resolving to the original result or rejecting on failure or cancellation.
 * @throws {MediaError} If the supplied signal is aborted.
 */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(abortError(signal));
    };

    // Handle signals that were already aborted before the wrapper was created.
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });

    // Observe both outcomes of the original promise even when cancellation has already
    // settled the enclosing promise, preventing unhandled asynchronous rejections.
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      }
    );
  });
}

/**
 * Bounds an asynchronous operation with a timeout and optional cancellation signal.
 *
 * The returned promise settles when the original operation completes, the timeout expires
 * or the cancellation signal is aborted, whichever occurs first.
 *
 * Neither timeout nor cancellation guarantees that the underlying native operation stops.
 * Callers must account for potentially delayed native results and resource acquisition.
 *
 * The timeout timer is always cleared after the enclosing operation settles, avoiding
 * unnecessary callbacks and retained timer resources.
 *
 * @typeParam T - Type of the successful operation result.
 * @param promise - Existing asynchronous operation to bound.
 * @param ms - Maximum waiting time in milliseconds.
 * @param message - Error message used when the timeout expires.
 * @param signal - Optional cancellation signal associated with the operation.
 * @param operation - Optional diagnostic identifier for a timeout in this operation.
 * @returns A promise resolving to the original operation result.
 * @throws {MediaError} If the operation times out or is cancelled.
 */
export async function bounded<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
  signal?: AbortSignal,
  operation?: MediaOperation
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    // Race the original operation against a promise that rejects when the deadline expires.
    const pending = Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new MediaError("timeout", message, undefined, operation)), ms);
      })
    ]);

    // Apply optional cancellation to the combined operation and timeout promise.
    return await (signal ? abortable(pending, signal) : pending);
  } finally {
    // Release the deadline timer regardless of success, failure, cancellation or timeout.
    clearTimeout(timer);
  }
}

/**
 * Connects an external cancellation signal to a session-specific termination callback.
 *
 * If the signal has already been aborted, the callback is invoked immediately. Otherwise,
 * a one-time event listener forwards subsequent cancellation to the session.
 *
 * The returned cleanup function must be called when the session ends to prevent the
 * external signal from retaining obsolete session resources or triggering stale callbacks.
 *
 * When no signal is supplied, the function returns a harmless no-op cleanup function.
 *
 * @param signal - Optional external cancellation signal.
 * @param cancel - Callback responsible for terminating the associated session.
 * @returns Cleanup function that removes the cancellation listener.
 */
export function observeAbort(signal: AbortSignal | undefined, cancel: () => void): () => void {
  if (!signal) return () => {};

  // Invoke cancellation immediately rather than registering a listener for a past event.
  if (signal.aborted) {
    cancel();
    return () => {};
  }

  signal.addEventListener("abort", cancel, { once: true });

  return () => signal.removeEventListener("abort", cancel);
}

/**
 * Rejects an operation that has already been cancelled.
 *
 * Intended for validation before accepting a new session or allocating native browser
 * resources. Unlike abortError(), this function always produces the standardized
 * cancellation error, regardless of the signal's original abort reason.
 *
 * An omitted or non-aborted signal has no effect.
 *
 * @param signal - Optional cancellation signal to inspect.
 * @throws {MediaError} If the supplied signal has already been aborted.
 */
export function checkAbort(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw cancelled();
}
