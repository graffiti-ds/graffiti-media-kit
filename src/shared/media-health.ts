/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Defines shared operational health contracts for media session controllers.
 *
 * Health describes observed operation rather than the controller's lifecycle state or the presence
 * of a browser API. A session can remain active while processing is temporarily degraded or
 * interrupted, and a failed session can retain diagnostic health information after cleanup.
 *
 * Health reasons describe available evidence without claiming to identify operating system causes.
 * Consumers can read the latest snapshot and subscribe to subsequent changes.
 */

/** Observed session health, distinct from lifecycle state and passive API exposure. */
export type MediaHealth = "unknown" | "healthy" | "degraded" | "interrupted" | "failed";

/** Observable reasons for a non-healthy session; not inferred operating system causes. */
export type MediaHealthReason =
  | "track-muted"
  | "context-suspended"
  | "context-interrupted"
  | "processing-waiting"
  | "native-restart"
  | "session-failed"
  | "resource-release-failed";

/** Immutable snapshot of the latest health observation. */
export interface MediaHealthSnapshot {
  readonly status: MediaHealth;
  readonly reason?: MediaHealthReason;
}

/**
 * Common health observation contract for media controllers. Health is scoped to the
 * evidence available to each controller, not a guarantee of media content or quality.
 * Subscribe for subsequent changes; read health for the current snapshot.
 */
export interface MediaHealthObservable {
  readonly health: MediaHealthSnapshot;
  subscribeHealth(listener: (health: MediaHealthSnapshot) => void): () => void;
}
