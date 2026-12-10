/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Shared observations and native track events for controller lifecycle and health tests. */

import assert from "node:assert/strict";
import { delay } from "./browser.mjs";

/** Collects normalized error codes emitted by a controller. */
export const errorsOf = (controller) => {
  const errors = [];
  controller.subscribe((event) => {
    if (event.type === "error") errors.push(event.error.code);
  });
  return errors;
};

/** Waits for the controller to return to idle, with a bounded test deadline. */
export function waitForIdle(controller) {
  if (controller.state === "idle") return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error("Session did not return to idle."));
    }, 2000);

    const unsubscribe = controller.subscribe((event) => {
      if (event.type === "state" && event.state === "idle") {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      }
    });
  });
}

/**
 * Waits for an observable health condition using a monotonic deadline.
 *
 * @param {() => unknown} predicate - Expected observation.
 * @param {number} timeout - Maximum waiting time in milliseconds.
 */
export async function until(predicate, timeout = 1500) {
  const deadline = performance.now() + timeout;
  while (!predicate() && performance.now() < deadline) await delay(10);
  assert.ok(predicate(), "Expected observation before deadline");
}

/**
 * Changes the simulated native track state before notifying its observers.
 *
 * @param {import("./browser.mjs").Track} track - Track under observation.
 * @param {boolean} muted - New mute state.
 */
export function mute(track, muted) {
  track.muted = muted;
  track.dispatchEvent(new Event(muted ? "mute" : "unmute"));
}
