/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Exercises activation coordination through the public monitoring controller. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioLevelMonitor } from "../../../dist/index.js";
import { browser, Context, stream, delay } from "../../helpers/browser.mjs";
import { until } from "../../helpers/audio.mjs";

/**
 * Separates native resume promise settlement from state notifications so tests can deliver either
 * in any order.
 */
class PendingContext extends Context {
  attempts = [];

  resume() {
    return new Promise((resolve, reject) => this.attempts.push({ resolve, reject }));
  }

  change(state) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

/**
 * Starts the controlled context in a suspended state to exercise activation before monitoring
 * begins.
 */
class InitiallySuspended extends PendingContext {
  state = "suspended";
}

/**
 * Dispatches a simulated trusted interaction through the document double. This exercises recovery
 * filtering, not browser user-activation enforcement.
 *
 * @param {string} type - Interaction event type.
 * @param {boolean} repeat - Whether the event represents a repeated key press.
 */
function interact(type = "click", repeat = false) {
  const event = new Event(type);
  Object.defineProperties(event, { isTrusted: { value: true }, repeat: { value: repeat } });
  document.dispatchEvent(event);
}

test("Repeated automatic activation attempts do not register additional abort waiters", async (t) => {
  const { devices } = browser(t, { AudioContext: InitiallySuspended });
  const monitor = createAudioLevelMonitor({ startupTimeoutMs: 3000, intervalMs: 50 });
  t.after(() => monitor.dispose());
  const added = t.mock.method(AbortSignal.prototype, "addEventListener");
  const pending = monitor.start();
  const context = Context.current;
  await until(() => !!context.gainNode);
  const baseline = added.mock.calls.filter(({ arguments: args }) => args[0] === "abort").length;

  for (let i = 0; i < 3; i++) {
    await delay(120);
    interact("keydown", true);
    assert.equal(context.attempts.length, i + 1);
    interact();
    // Rapid duplicate events do not initiate another native request.
    interact();
    interact("keydown");
    assert.equal(context.attempts.length, i + 2);
    assert.equal(added.mock.calls.filter(({ arguments: args }) => args[0] === "abort").length, baseline);
  }

  // An opportunistic failure does not terminate startup or cause a new acquisition.
  context.attempts[1].reject(new DOMException("Blocked", "NotAllowedError"));
  await delay(0);
  assert.equal(monitor.state, "starting");
  assert.equal(devices.getUserMedia.mock.callCount(), 1);
  context.change("running");
  await pending;
  await until(() => monitor.level !== undefined);

  // An initial native failure arriving in a subsequent interruption is obsolete.
  context.change("interrupted");
  context.attempts[0].reject(new Error("Obsolete initial resume"));
  await delay(0);
  assert.equal(monitor.state, "active");
  assert.equal(monitor.health.status, "interrupted");
  interact();
  assert.equal(context.attempts.length, 5);
  context.change("running");
  await until(() => monitor.health.status === "healthy");
  await monitor.stop();
  interact();
  assert.equal(context.attempts.length, 5);
});

test("Concurrent explicit activation requests share one native attempt and can retry after timeout", async (t) => {
  browser(t, { AudioContext: PendingContext });
  const monitor = createAudioLevelMonitor({ startupTimeoutMs: 150 });
  t.after(() => monitor.dispose());
  await monitor.start({ stream: stream() });
  const context = Context.current;
  context.change("suspended");

  const requests = Array.from({ length: 10 }, () => monitor.resume());
  assert.equal(context.attempts.length, 1);
  const outcomes = await Promise.allSettled(requests);
  assert.ok(
    outcomes.every(
      (outcome) =>
        outcome.status === "rejected" &&
        outcome.reason.code === "timeout" &&
        outcome.reason.operation === "audio-context-resume"
    )
  );
  assert.equal(monitor.state, "active");
  assert.equal(monitor.health.status, "interrupted");

  const retry = monitor.resume();
  assert.equal(context.attempts.length, 2);
  context.attempts[0].reject(new Error("Obsolete explicit resume"));
  await delay(0);
  context.change("running");
  await retry;
  assert.equal(monitor.health.status, "healthy");
});

test("Explicit activation waits for running state even after native resume resolves", async (t) => {
  browser(t, { AudioContext: PendingContext });
  const monitor = createAudioLevelMonitor({ startupTimeoutMs: 1000 });
  t.after(() => monitor.dispose());
  await monitor.start();
  const context = Context.current;
  context.change("suspended");
  let settled = false;
  const first = monitor.resume().then(() => {
    settled = true;
  });
  const second = monitor.resume();
  context.attempts[0].resolve();
  await delay(0);
  assert.equal(settled, false);
  assert.equal(context.attempts.length, 1);
  await delay(120);
  // A later explicit interaction may retry even though the shared operation is pending.
  const third = monitor.resume();
  assert.equal(context.attempts.length, 2);
  context.change("running");
  await Promise.all([first, second, third]);
  assert.equal(monitor.health.status, "healthy");
});

test("Explicit activation rejection is normalized and allows a fresh retry", async (t) => {
  browser(t, { AudioContext: PendingContext });
  const monitor = createAudioLevelMonitor({ startupTimeoutMs: 1000 });
  t.after(() => monitor.dispose());
  await monitor.start();
  const context = Context.current;
  context.change("interrupted");
  const first = monitor.resume();
  context.attempts[0].reject(new DOMException("Blocked", "NotAllowedError"));
  await assert.rejects(first, { code: "permission-denied", operation: "audio-context-resume" });
  assert.equal(monitor.state, "active");
  const second = monitor.resume();
  context.change("running");
  await second;
});

test("Stopping a session settles shared explicit waiters and isolates late native outcomes", async (t) => {
  browser(t, { AudioContext: PendingContext });
  const monitor = createAudioLevelMonitor();
  t.after(() => monitor.dispose());
  const borrowed = stream();
  await monitor.start({ stream: borrowed });
  const old = Context.current;
  old.change("suspended");
  const requests = [monitor.resume(), monitor.resume()];
  const outcomes = Promise.allSettled(requests);
  await monitor.stop();
  assert.ok((await outcomes).every((outcome) => outcome.status === "rejected" && outcome.reason.code === "cancelled"));
  assert.equal(old.state, "closed");
  await monitor.start({ stream: borrowed });
  old.attempts[0].reject(new Error("Late failure"));
  old.dispatchEvent(new Event("statechange"));
  await delay(0);
  assert.equal(monitor.state, "active");
  assert.equal(monitor.health.status, "healthy");
  assert.equal(borrowed.track.stopped, 0);
});

test("Synchronous native activation failures preserve the error and release startup resources", async (t) => {
  const cause = new DOMException("Blocked", "NotAllowedError");
  class Blocked extends Context {
    state = "suspended";
    resume() {
      throw cause;
    }
  }
  browser(t, { AudioContext: Blocked });
  const monitor = createAudioLevelMonitor();
  t.after(() => monitor.dispose());
  const borrowed = stream();
  await assert.rejects(
    monitor.start({ stream: borrowed }),
    (error) => error.code === "permission-denied" && error.operation === "audio-context-resume" && error.cause === cause
  );
  assert.equal(Context.current.state, "closed");
  assert.equal(monitor.state, "idle");
  assert.equal(borrowed.track.stopped, 0);
});
