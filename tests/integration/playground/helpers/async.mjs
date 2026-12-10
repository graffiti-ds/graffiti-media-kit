/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Shared asynchronous test operations for playground integration suites. */

import assert from "node:assert/strict";
import { delay } from "../../../helpers/browser.mjs";

/** Creates a manually settled operation for deterministic ordering and invalidation tests. */
export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/**
 * Waits for an observable state within a bounded polling budget, avoiding fixed sleeps for
 * successful asynchronous transitions.
 *
 * @param {() => unknown} predicate - Condition evaluated before each polling delay.
 * @param {string} [message] - Failure message when the polling budget is exhausted.
 * @returns {Promise<void>} Resolves when the condition becomes truthy.
 */
export async function until(predicate, message = "Timed out waiting for playground state") {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await delay(5);
  }
  assert.fail(message);
}
