/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides a shared helper for best-effort synchronous resource cleanup.
 *
 * Native listener removal, track termination and node disconnection can fail independently.
 * Individual cleanup operations can be attempted without preventing later releases. The caller
 * retains responsibility for the cleanup order, failure aggregation and asynchronous shutdown.
 */

/**
 * Attempts an individual synchronous cleanup operation without interrupting subsequent releases.
 * The caller decides whether to collect, normalize or ignore the original failure. Resource
 * ownership, disposal order, aggregation policy and asynchronous shutdown remain explicit.
 *
 * @param operation - Cleanup operation to attempt.
 * @param onFailure - Failure handler; omitted for intentional best-effort cleanup.
 */
export function attemptCleanup(operation: () => void, onFailure?: (error: unknown) => void): void {
  try {
    operation();
  } catch (error) {
    onFailure?.(error);
  }
}
