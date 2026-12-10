/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared session identity and cancellation cleanup utilities for media controllers.
 *
 * Each attached logical session advances a generation counter. Identity and generation checks
 * allow controllers to distinguish obsolete asynchronous work from work belonging to the current
 * session, including when a replacement session has already ended.
 *
 * Controllers decide when sessions may start and finish. These utilities do not acquire or release
 * native media resources.
 */

import type { MediaError } from "../shared/media-error.js";

/**
 * Tracks a controller's current logical session and a generation that advances on attachment.
 * The generation distinguishes obsolete terminal work even when a replacement has already
 * ended and the controller is idle again. Controllers still decide when sessions may start.
 *
 * @typeParam T - Controller-specific logical session type.
 * @returns Session slot with attachment, detachment and generation checks.
 */
export function createSessionSlot<T extends object>() {
  let current: T | undefined;
  let generation = 0;

  return {
    /** Current logical session, if any. */
    get current() { return current; },

    /** Generation of the most recently attached session. */
    get generation() { return generation; },

    /** Accepts a new logical session and invalidates previous generations. */
    attach(session: T): void {
      generation++;
      current = session;
    },

    /** Invalidates callbacks before the controller begins session-specific cleanup. */
    detach(): void {
      current = undefined;
    },

    /** Checks whether terminal work still belongs to the most recent, detached session. */
    isVacant(expectedGeneration: number): boolean {
      return current === undefined && generation === expectedGeneration;
    }
  };
}

/**
 * Removes external cancellation forwarding before aborting pending internal operations.
 * The caller remains responsible for detaching the session and releasing timers and resources.
 *
 * @param session - Logical session containing its internal cancellation controller, if any.
 * @param error - Optional normalized reason for aborting pending operations.
 */
export function abortSessionOperations(
  session: { abort: AbortController; detachAbort?: () => void } | undefined,
  error?: MediaError
): void {
  if (!session) return;
  const detach = session.detachAbort;
  delete session.detachAbort;
  detach?.();
  session.abort.abort(error);
}
