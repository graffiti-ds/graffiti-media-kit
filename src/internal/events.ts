/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides a lightweight, strongly typed event dispatcher for media session controllers.
 *
 * Events are delivered synchronously in emission order. Nested emissions are queued rather
 * than dispatched recursively, ensuring that the current event is delivered to its remaining
 * subscribers before the next event is processed.
 *
 * Subscribers can register or remove listeners during event delivery. Listener exceptions
 * are caught and reported independently so application callbacks do not normally interfere
 * with session lifecycle transitions or resource cleanup.
 */

/**
 * Creates an independent event dispatcher with typed subscriptions and queued event delivery.
 *
 * Each dispatcher maintains its own set of listeners and pending events. The same listener
 * function cannot be registered more than once.
 *
 * @typeParam T - Type of events delivered by the dispatcher.
 * @returns An event dispatcher providing subscribe, emit and clear operations.
 */
export function events<T>() {
  const listeners = new Set<(event: T) => void>();

  // Queue nested emissions to preserve event ordering and prevent recursive dispatch.
  const queue: T[] = [];
  let emitting = false;

  return {
    /**
     * Registers a listener for subsequent events.
     *
     * Registering the same function more than once does not create duplicate subscriptions.
     * The returned unsubscribe function can be called repeatedly without side effects.
     *
     * @param listener - Callback invoked for each delivered event.
     * @returns Unsubscribe function that removes the registered listener.
     */
    subscribe(listener: (event: T) => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * Queues an event and synchronously delivers pending events to registered listeners.
     *
     * If another event is currently being dispatched, the new event remains queued until
     * delivery of the current event completes. Pending events are processed in FIFO order.
     *
     * Listener exceptions are reported through the environment's reportError() function
     * when available, or through console.error() as a fallback.
     *
     * @param event - Event to deliver to registered listeners.
     */
    emit(event: T): void {
      queue.push(event);

      // Let the existing dispatch loop process events emitted from within a listener.
      if (emitting) return;

      emitting = true;

      try {
        while (queue.length) {
          const next = queue.shift()!;

          // Iterate over a snapshot so newly registered listeners do not unexpectedly
          // participate in delivery of the current event.
          for (const listener of [...listeners]) {
            // Skip listeners that were removed after the snapshot was created.
            if (!listeners.has(listener)) continue;

            try {
              listener(next);
            } catch (error) {
              // Report application callback failures without normally interrupting delivery
              // to other subscribers or propagating the exception to the event producer.
              if (typeof globalThis.reportError === "function") globalThis.reportError(error);
              else console.error(error);
            }
          }
        }
      } finally {
        // Restore the dispatch state even if an unexpected error escapes event processing.
        emitting = false;
      }
    },

    /**
     * Removes all registered event listeners.
     *
     * Can be used during controller disposal to release references to application callbacks.
     * Pending events are not explicitly removed from the queue, and the dispatcher remains
     * available for subsequent subscriptions.
     */
    clear(): void {
      listeners.clear();
    }
  };
}
