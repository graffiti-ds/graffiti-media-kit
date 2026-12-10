/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Shared audio runtime doubles and bounded polling for controller tests. */

import assert from "node:assert/strict";
import { Context, delay } from "./browser.mjs";

// A frozen processing clock can coexist with a native running state.
export class FrozenContext extends Context {
  get currentTime() {
    return 0;
  }
}

/**
 * Models an activation request that never settles while the native context remains suspended.
 */
export class SuspendedContext extends Context {
  state = "suspended";
  resume() {
    return new Promise(() => {});
  }
}

/**
 * Waits for an observable controller state with a bounded polling budget, avoiding fixed sleeps for
 * successful transitions.
 *
 * @param {() => unknown} predicate - Condition evaluated before each polling delay.
 * @returns {Promise<void>} Resolves when the condition is truthy.
 * @throws {import("node:assert").AssertionError} If the polling budget is exhausted.
 */
export async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail("Timed out waiting for expected state");
}
