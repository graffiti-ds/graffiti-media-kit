/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared lifecycle state and notification coordination for media session controllers.
 *
 * A state transition stages the corresponding health snapshot before notifying state subscribers.
 * This allows subscribers to read consistent state and health information while preserving the
 * established state-before-health notification order.
 *
 * Individual controllers remain responsible for valid transition rules, session ownership and the
 * interpretation of native media health evidence.
 */

import type { MediaError } from "../shared/media-error.js";
import type { MediaSessionState } from "../shared/media-session.js";

/**
 * Stores a controller's lifecycle state and coordinates state and health notifications.
 * Transition rules and the interpretation of health remain domain-specific.
 *
 * Health is staged before the state event so state subscribers see the current snapshot.
 * The health observer suppresses obsolete staged notifications after reentrant transitions.
 *
 * @param emitState - Callback publishing the new lifecycle state.
 * @param stageHealth - Callback staging health and returning its notification operation.
 * @returns Lifecycle state holder with transition and health refresh operations.
 */
export function createLifecycle(
  emitState: (state: MediaSessionState) => void,
  stageHealth: (state: MediaSessionState, error?: MediaError) => () => void
) {
  let state: MediaSessionState = "idle";

  return {
    /** Current lifecycle state. */
    get state() { return state; },

    /** Publishes a transition, retaining the existing state-before-health event order. */
    setState(next: MediaSessionState, error?: MediaError): void {
      state = next;
      const notify = stageHealth(next, error);
      emitState(next);
      notify();
    },

    /** Recomputes health without emitting a lifecycle event. */
    refreshHealth(): void {
      stageHealth(state)();
    }
  };
}
