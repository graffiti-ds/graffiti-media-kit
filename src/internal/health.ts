/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared health observation infrastructure for media controllers.
 *
 * Health snapshots describe the operational condition of a media session independently
 * of its lifecycle state. A controller can remain active while its health changes
 * between healthy, degraded and interrupted.
 *
 * Snapshots are immutable, and notifications are emitted only when the health status
 * or its associated reason changes.
 *
 * State updates and subscriber notifications can be performed separately to ensure
 * that lifecycle subscribers observe consistent controller state and health information.
 */

import type { MediaHealth, MediaHealthReason, MediaHealthSnapshot } from "../shared/media-health.js";
import { events } from "./events.js";

/**
 * Creates a stateful health observer with deduplicated change notifications.
 *
 * The observer initially reports unknown health because no runtime evidence has
 * been collected. Subsequent updates replace the current immutable snapshot.
 *
 * Health updates can either notify subscribers immediately or defer notification
 * until related lifecycle changes have been published.
 *
 * Deferred notifications are suppressed if a newer health snapshot has already
 * replaced the staged snapshot. This prevents obsolete notifications when subscribers
 * synchronously trigger another controller state transition.
 *
 * @returns Health observer providing snapshot access, subscriptions, immediate and
 * deferred updates, and subscriber cleanup.
 */
export function healthObserver() {
  const bus = events<MediaHealthSnapshot>();
  let snapshot: MediaHealthSnapshot = Object.freeze({ status: "unknown" });

  /**
   * Updates the current health snapshot without immediately notifying subscribers.
   *
   * The updated snapshot becomes accessible immediately through the snapshot getter.
   * The returned notification function can be invoked after related lifecycle
   * notifications have been delivered.
   *
   * If neither the health status nor its reason changes, the existing snapshot
   * is retained and a no-op notification function is returned.
   *
   * @param status - New operational health status.
   * @param reason - Optional reason describing the observed health condition.
   * @returns Function that publishes the staged snapshot if it is still current.
   */
  function stage(status: MediaHealth, reason?: MediaHealthReason): () => void {
    if (snapshot.status === status && snapshot.reason === reason) return () => {};

    const next = Object.freeze({ status, ...(reason ? { reason } : {}) });
    snapshot = next;

    return () => {
      // A synchronous lifecycle subscriber may have already replaced this snapshot.
      // Suppress obsolete notifications to preserve the current health observation.
      if (snapshot === next) bus.emit(next);
    };
  }

  return {
    /** Current immutable health snapshot. */
    get snapshot() {
      return snapshot;
    },

    /**
     * Registers a listener for subsequent health change notifications.
     *
     * Returns an unsubscribe function that removes the registered listener.
     */
    subscribe: bus.subscribe,

    /** Updates the current health snapshot and defers subscriber notification. */
    stage,

    /**
     * Updates the current health snapshot and immediately notifies subscribers
     * when the health status or its associated reason has changed.
     *
     * @param status - New operational health status.
     * @param reason - Optional reason describing the observed health condition.
     */
    update(status: MediaHealth, reason?: MediaHealthReason) {
      stage(status, reason)();
    },

    /** Removes all registered health subscribers without resetting the current snapshot. */
    clear: bus.clear
  };
}
