/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests monitoring activation, interruption, session isolation and resource release. Health checks
 * cover track muting, processing degradation and recovery independently of lifecycle transitions.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioLevelMonitor } from "../../../dist/index.js";
import { browser, stream, Track, Context, delay } from "../../helpers/browser.mjs";
import { errorsOf, waitForIdle, until, mute } from "../../helpers/controllers.mjs";

test("Monitor: stalled AudioContext.resume times out and releases owned resources", async (t) => {
  class Suspended extends Context {
    state = "suspended";

    resume() {
      return new Promise(() => {});
    }
  }

  const { devices } = browser(t, { AudioContext: Suspended });
  const microphone = stream();

  devices.getUserMedia = async () => microphone;

  const monitor = createAudioLevelMonitor();

  t.after(() => monitor.dispose());

  const errors = errorsOf(monitor);

  await assert.rejects(monitor.start({ startupTimeoutMs: 20 }), { code: "timeout" });

  // Startup failure must release both the audio graph and the acquired microphone.
  const context = Context.current;

  assert.equal(monitor.state, "idle");
  assert.equal(context.state, "closed");
  assert.equal(context.source.disconnected, true);
  assert.equal(context.analyser.disconnected, true);
  assert.equal(microphone.track.stopped, 1);
  assert.deepEqual(errors, ["timeout"]);
});

test("Monitor: failed resume cancels an outstanding permission request immediately", async (t) => {
  class Blocked extends Context {
    state = "suspended";

    resume() {
      return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
    }
  }

  const { devices } = browser(t, { AudioContext: Blocked });

  let grant;
  devices.getUserMedia = () => new Promise((resolve) => (grant = resolve));

  const monitor = createAudioLevelMonitor();

  t.after(() => monitor.dispose());

  await assert.rejects(monitor.start(), { code: "permission-denied" });

  assert.equal(Context.current.state, "closed");

  // A subsequent permission grant must not retain resources for the failed startup.
  const late = stream();
  grant(late);

  await delay(0);

  assert.equal(late.track.stopped, 1);
});

test("Monitor: a user gesture can resume a stalled startup", async (t) => {
  let resolveFirst;

  class Suspended extends Context {
    state = "suspended";

    resume() {
      // The first resume remains pending until another resume request succeeds.
      if (!resolveFirst) return new Promise((resolve) => (resolveFirst = resolve));

      this.state = "running";
      this.dispatchEvent(new Event("statechange"));
      resolveFirst();

      return Promise.resolve();
    }
  }

  browser(t, { AudioContext: Suspended });

  const monitor = createAudioLevelMonitor();

  t.after(() => monitor.dispose());

  const pending = monitor.start({ stream: stream() });

  assert.equal(monitor.contextState, "suspended");

  await monitor.resume();
  await pending;

  assert.equal(monitor.state, "active");
  assert.equal(monitor.contextState, "running");
});

test("Monitor: interruptions clear level data, resume recovers, and unexpected closure ends session", async (t) => {
  class Interruptible extends Context {
    async resume() {
      this.state = "running";
      this.dispatchEvent(new Event("statechange"));
    }
  }

  browser(t, { AudioContext: Interruptible });

  const microphone = stream();
  const monitor = createAudioLevelMonitor();

  t.after(() => monitor.dispose());

  const errors = errorsOf(monitor);
  const states = [];

  let sampleCount = 0;

  monitor.subscribe((event) => {
    if (event.type === "context-state") states.push(event.state);
    if (event.type === "level") sampleCount++;
  });

  await monitor.start({ stream: microphone, intervalMs: 50 });

  const context = Context.current;

  await delay(80);

  assert.equal(monitor.level.rms, 0.5);

  // An interrupted context must suspend sampling and clear stale measurements.
  context.state = "interrupted";
  context.dispatchEvent(new Event("statechange"));

  const count = sampleCount;

  assert.equal(monitor.level, undefined);

  await delay(80);

  assert.equal(sampleCount, count);
  assert.equal(monitor.state, "active");

  await monitor.resume();
  await delay(80);

  assert.ok(sampleCount > count);
  assert.equal(monitor.level.rms, 0.5);

  // Unexpected context closure terminates the session without stopping borrowed tracks.
  context.state = "closed";
  context.dispatchEvent(new Event("statechange"));

  assert.equal(monitor.state, "idle");
  assert.deepEqual(states, ["running", "interrupted", "running"]);
  assert.deepEqual(errors, ["invalid-state"]);
  assert.equal(microphone.track.stopped, 0);
});

test("Monitor: late context resume cannot affect a restarted session", async (t) => {
  let resumeOld;

  class Suspended extends Context {
    state = "suspended";

    resume() {
      return new Promise((resolve) => (resumeOld = resolve));
    }
  }

  browser(t, { AudioContext: Suspended });

  const monitor = createAudioLevelMonitor();

  t.after(() => monitor.dispose());

  const borrowed = stream();
  const pending = monitor.start({ stream: borrowed });
  const old = Context.current;

  await monitor.stop();
  await assert.rejects(pending, { code: "cancelled" });

  globalThis.AudioContext = Context;

  await monitor.start({ stream: borrowed });

  // Deliver an obsolete resume completion and state notification.
  resumeOld();
  old.dispatchEvent(new Event("statechange"));

  await delay(0);

  assert.equal(monitor.state, "active");
  assert.equal(old.state, "closed");
  assert.equal(borrowed.track.stopped, 0);
});

test("Monitor: delayed close rejection cannot report errors in a newer session", async (t) => {
  let rejectOld;

  class SlowClose extends Context {
    close() {
      return new Promise((_, reject) => (rejectOld = reject));
    }
  }

  browser(t, { AudioContext: SlowClose });

  const monitor = createAudioLevelMonitor();

  t.after(() => monitor.dispose());

  const errors = errorsOf(monitor);

  await monitor.start();

  const closing = monitor.stop();

  globalThis.AudioContext = Context;

  await monitor.start();

  // A cleanup failure from the previous context must remain isolated.
  rejectOld(new Error("Old context close failed"));

  await assert.rejects(closing, (error) => error.operation === "audio-context-close");

  assert.deepEqual(errors, []);
  assert.equal(monitor.state, "active");
});

test("Monitor: replacing the borrowed track invalidates the session but not the replacement", async (t) => {
  browser(t);

  const tracks = [new Track()];
  const original = tracks[0];
  const monitor = createAudioLevelMonitor();

  t.after(() => monitor.dispose());

  const borrowed = { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [] };

  await monitor.start({ stream: borrowed });

  const idle = waitForIdle(monitor);

  tracks[0] = new Track();

  await idle;

  assert.equal(original.stopped, 0);
  assert.equal(tracks[0].stopped, 0);
});

test("Monitor invalidates muted samples and recovers without reacquisition", async (t) => {
  browser(t);
  const microphone = stream();
  const monitor = createAudioLevelMonitor({ intervalMs: 50 });
  t.after(() => monitor.dispose());
  await monitor.start({ stream: microphone });
  await until(() => monitor.level !== undefined);
  mute(microphone.track, true);
  assert.equal(monitor.level, undefined);
  assert.deepEqual(monitor.health, { status: "interrupted", reason: "track-muted" });
  let samples = 0;
  monitor.subscribe((event) => {
    if (event.type === "level") samples++;
  });
  await delay(130);
  assert.equal(samples, 0);
  mute(microphone.track, false);
  await until(() => monitor.level !== undefined);
  assert.equal(monitor.health.status, "healthy");
  assert.equal(monitor.state, "active");
  await monitor.stop();
  assert.equal(microphone.track.stopped, 0);
});

test("Monitor distinguishes context interruption, clock degradation, recovery and failure", async (t) => {
  class Freezable extends Context {
    frozen;
    get currentTime() {
      return this.frozen ?? super.currentTime;
    }
  }
  browser(t, { AudioContext: Freezable });
  const monitor = createAudioLevelMonitor({ intervalMs: 50, stallTimeoutMs: 250 });
  t.after(() => monitor.dispose());
  await monitor.start();
  const context = Context.current;
  context.state = "interrupted";
  context.dispatchEvent(new Event("statechange"));
  assert.deepEqual(monitor.health, { status: "interrupted", reason: "context-interrupted" });
  context.state = "running";
  context.dispatchEvent(new Event("statechange"));
  assert.deepEqual(monitor.health, { status: "degraded", reason: "processing-waiting" });
  await until(() => monitor.health.status === "healthy");
  context.frozen = context.currentTime;
  await until(() => monitor.health.status === "degraded");
  context.frozen = undefined;
  await until(() => monitor.health.status === "healthy");
  context.frozen = context.currentTime;
  await until(() => monitor.state === "idle");
  assert.deepEqual(monitor.health, { status: "failed", reason: "session-failed" });
});

test("Monitor rejects unconfirmed native closure and permits a fresh session", async (t) => {
  class Unclosed extends Context {
    async close() {}
  }
  const { devices } = browser(t, { AudioContext: Unclosed });
  const microphone = stream();
  devices.getUserMedia = async () => microphone;
  const monitor = createAudioLevelMonitor();
  await monitor.start();
  const errors = [];
  monitor.subscribe((event) => {
    if (event.type === "error") errors.push(event.error.operation);
  });
  await assert.rejects(monitor.stop(), { code: "audio-context-unavailable", operation: "audio-context-close" });
  assert.deepEqual(monitor.health, { status: "failed", reason: "resource-release-failed" });
  assert.equal(microphone.track.stopped, 1);
  assert.deepEqual(errors, ["audio-context-close"]);
  globalThis.AudioContext = Context;
  devices.getUserMedia = async () => stream();
  await monitor.start();
  assert.equal(monitor.health.status, "healthy");
  await monitor.dispose();
});

test("Monitor attempts remaining native cleanup after a disconnect exception", async (t) => {
  browser(t);
  const monitor = createAudioLevelMonitor();
  await monitor.start();
  const context = Context.current;
  context.source.disconnect = () => {
    throw new Error("disconnect failed");
  };
  await assert.rejects(monitor.stop(), { operation: "audio-monitor-release" });
  assert.equal(context.analyser.disconnected, true);
  assert.equal(context.state, "closed");
  assert.equal(monitor.state, "idle");
  assert.equal(monitor.health.reason, "resource-release-failed");
});
