/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests monitoring startup, processing-clock health, interruption recovery and resource ownership
 * through the public controller. Simulated native states distinguish activation from actual sample
 * delivery without requiring an audio backend.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioLevelMonitor } from "../../../dist/index.js";
import { browser, Context, stream, delay } from "../../helpers/browser.mjs";
import { FrozenContext, SuspendedContext, until } from "../../helpers/audio.mjs";

/** Dispatches a fixture interaction with a configurable native trust flag. */
function interact(type = "click", trusted = true) {
  const event = new Event(type);
  Object.defineProperty(event, "isTrusted", { value: trusted });
  document.dispatchEvent(event);
}

test("Monitor refuses startup on a frozen clock and releases its owned stream", async (t) => {
  const { devices } = browser(t, { AudioContext: FrozenContext });
  const microphone = stream();
  devices.getUserMedia = async () => microphone;
  const monitor = createAudioLevelMonitor({ stallTimeoutMs: 40 });
  t.after(() => monitor.dispose());
  await assert.rejects(monitor.start(), { code: "processing-stalled", operation: "audio-context-runtime" });
  assert.equal(monitor.state, "idle");
  assert.equal(microphone.track.stopped, 1);
  assert.equal(Context.current.state, "closed");
});

test("Monitor suppresses stale samples, recovers transient stalls and rejects persistent stalls", async (t) => {
  class Freezable extends Context {
    frozen;
    get currentTime() {
      return this.frozen ?? super.currentTime;
    }
  }
  browser(t, { AudioContext: Freezable });
  const microphone = stream();
  const monitor = createAudioLevelMonitor({ intervalMs: 50, stallTimeoutMs: 250 });
  t.after(() => monitor.dispose());
  const errors = [];
  monitor.subscribe((event) => {
    if (event.type === "error") errors.push(event.error.code);
  });
  await monitor.start({ stream: microphone });
  await until(() => monitor.level !== undefined);
  const context = Context.current;
  context.frozen = context.currentTime;
  await until(() => monitor.level === undefined);
  assert.equal(monitor.state, "active");
  context.frozen = undefined;
  await until(() => monitor.level !== undefined);
  context.frozen = context.currentTime;
  await until(() => monitor.state === "idle");
  assert.deepEqual(errors, ["processing-stalled"]);
  assert.equal(microphone.track.stopped, 0);
  assert.equal(context.state, "closed");
});

test("Monitor accepts silence and does not declare a stall in a hidden page", async (t) => {
  class Freezable extends Context {
    frozen;
    get currentTime() {
      return this.frozen ?? super.currentTime;
    }
    createAnalyser() {
      const analyser = super.createAnalyser();
      analyser.getFloatTimeDomainData = (samples) => samples.fill(0);
      return analyser;
    }
  }
  browser(t, { AudioContext: Freezable });
  const monitor = createAudioLevelMonitor({ intervalMs: 50, stallTimeoutMs: 150 });
  t.after(() => monitor.dispose());
  await monitor.start();
  await until(() => monitor.level !== undefined);
  assert.equal(monitor.level.rms, 0);
  assert.equal(monitor.level.decibels, -Infinity);
  const context = Context.current;
  document.visibilityState = "hidden";
  context.frozen = context.currentTime;
  await delay(300);
  assert.equal(monitor.state, "active");
  assert.equal(monitor.level, undefined);
  context.frozen = undefined;
  document.visibilityState = "visible";
  await until(() => monitor.level !== undefined);
});

test("Monitor cancellation during clock verification releases the owned microphone", async (t) => {
  const { devices } = browser(t, { AudioContext: FrozenContext });
  const microphone = stream();
  devices.getUserMedia = async () => microphone;
  const monitor = createAudioLevelMonitor();
  const pending = monitor.start();
  await until(() => !!Context.current?.analyser);
  await monitor.stop();
  await assert.rejects(pending, { code: "cancelled" });
  assert.equal(microphone.track.stopped, 1);
  assert.equal(Context.current.state, "closed");
});

test("Monitor automatically recovers startup on a trusted interaction without a second acquisition", async (t) => {
  class GestureContext extends Context {
    state = "suspended";
    attempts = 0;
    resume() {
      if (++this.attempts > 1) {
        this.state = "running";
        this.dispatchEvent(new Event("statechange"));
      }
      // Even if native resume promises never settle, the actual running state is observable.
      return new Promise(() => {});
    }
  }
  const { devices } = browser(t, { AudioContext: GestureContext });
  const monitor = createAudioLevelMonitor({ startupTimeoutMs: 2000, intervalMs: 50 });
  t.after(() => monitor.dispose());
  const remove = t.mock.method(document, "removeEventListener");
  const pending = monitor.start();
  const context = Context.current;
  assert.equal(monitor.state, "starting");
  assert.deepEqual(monitor.health, { status: "interrupted", reason: "context-suspended" });
  await until(() => !!context.gainNode);
  await delay(120);
  interact("click", false);
  assert.equal(context.attempts, 1);
  navigator.userActivation.isActive = false;
  interact();
  assert.equal(context.attempts, 1);
  navigator.userActivation.isActive = true;
  interact();
  await pending;
  await until(() => monitor.level !== undefined);
  assert.equal(context.attempts, 2);
  assert.equal(devices.getUserMedia.mock.callCount(), 1);
  assert.equal(context.source.destination, context.analyser);
  assert.equal(context.analyser.destination, context.gainNode);
  assert.equal(context.gainNode.gain.value, 0);
  assert.equal(context.gainNode.destination, context.destination);
  assert.equal(monitor.health.status, "healthy");
  await monitor.stop();
  assert.equal(context.gainNode.disconnected, true);
  assert.equal(context.state, "closed");
  assert.deepEqual(remove.mock.calls.map((call) => call.arguments[0]).sort(), ["click", "keydown"]);
  interact();
  assert.equal(context.attempts, 2);
});

test("Monitor recovers an active interruption on a later interaction without replacing the graph", async (t) => {
  class Interruptible extends Context {
    attempts = 0;
    async resume() {
      this.attempts++;
      this.state = "running";
      this.dispatchEvent(new Event("statechange"));
    }
  }
  const { devices } = browser(t, { AudioContext: Interruptible });
  const monitor = createAudioLevelMonitor({ intervalMs: 50 });
  t.after(() => monitor.dispose());
  await monitor.start();
  const context = Context.current;
  await until(() => monitor.level !== undefined);
  context.state = "interrupted";
  context.dispatchEvent(new Event("statechange"));
  assert.equal(monitor.level, undefined);
  assert.equal(monitor.health.status, "interrupted");
  interact("keydown");
  await until(() => monitor.health.status === "healthy" && monitor.level !== undefined);
  assert.equal(context.attempts, 1);
  assert.equal(Context.current, context);
  assert.equal(devices.getUserMedia.mock.callCount(), 1);
});

test("Monitor reports an activation deadline when microphone acquisition has succeeded", async (t) => {
  browser(t, { AudioContext: SuspendedContext });
  const monitor = createAudioLevelMonitor({ startupTimeoutMs: 40 });
  t.after(() => monitor.dispose());
  await assert.rejects(monitor.start(), { code: "timeout", operation: "audio-context-resume" });
  assert.equal(monitor.state, "idle");
  assert.equal(Context.current.state, "closed");
  assert.equal(Context.current.gainNode.disconnected, true);
});

test("Monitor can recover if the context suspends while microphone permission is pending", async (t) => {
  class Interruptible extends Context {
    async resume() {
      this.state = "running";
      this.dispatchEvent(new Event("statechange"));
    }
  }
  const { devices } = browser(t, { AudioContext: Interruptible });
  let grant;
  devices.getUserMedia = () => new Promise((resolve) => (grant = resolve));
  const microphone = stream();
  const monitor = createAudioLevelMonitor({ startupTimeoutMs: 2000 });
  t.after(() => monitor.dispose());
  const pending = monitor.start();
  const context = Context.current;
  context.state = "suspended";
  context.dispatchEvent(new Event("statechange"));
  grant(microphone);
  await until(() => !!context.gainNode);
  assert.equal(monitor.state, "starting");
  interact();
  await pending;
  assert.equal(monitor.state, "active");
  assert.equal(Context.current, context);
  await monitor.stop();
  assert.equal(microphone.track.stopped, 1);
});

test("Monitor validates actual analyser access before reporting startup success", async (t) => {
  const cause = new Error("Native analyser failed");
  class UnusableAnalyser extends Context {
    createAnalyser() {
      const analyser = super.createAnalyser();
      analyser.getFloatTimeDomainData = () => {
        throw cause;
      };
      return analyser;
    }
  }
  const { devices } = browser(t, { AudioContext: UnusableAnalyser });
  const microphone = stream();
  devices.getUserMedia = async () => microphone;
  const monitor = createAudioLevelMonitor();
  t.after(() => monitor.dispose());
  const states = [];
  monitor.subscribe((event) => {
    if (event.type === "state") states.push(event.state);
  });
  await assert.rejects(monitor.start(), (error) => error.operation === "audio-monitor-sample" && error.cause === cause);
  assert.deepEqual(states, ["starting", "idle"]);
  assert.equal(Context.current.state, "closed");
  assert.equal(Context.current.gainNode.disconnected, true);
  assert.equal(microphone.track.stopped, 1);
});

test("Monitor retains failed shutdown health after disposal", async (t) => {
  class Unclosed extends Context {
    async close() {}
  }
  browser(t, { AudioContext: Unclosed });
  const monitor = createAudioLevelMonitor();
  await monitor.start({ stream: stream() });
  await assert.rejects(monitor.dispose(), { operation: "audio-context-close" });
  assert.equal(monitor.state, "disposed");
  assert.deepEqual(monitor.health, { status: "failed", reason: "resource-release-failed" });
});

test("Monitor emits finite levels and waveform peaks when the analyser returns invalid samples", async (t) => {
  class InvalidSamples extends Context {
    createAnalyser() {
      const analyser = super.createAnalyser();
      analyser.getFloatTimeDomainData = (samples) => {
        samples.fill(NaN);
        samples[0] = 0.5;
        samples[1] = -0.5;
        samples[2] = Infinity;
        samples[3] = -Infinity;
      };
      return analyser;
    }
  }
  browser(t, { AudioContext: InvalidSamples });
  const monitor = createAudioLevelMonitor({ intervalMs: 50, fftSize: 32, waveformSampleCount: 2 });
  t.after(() => monitor.dispose());
  await monitor.start();
  await until(() => monitor.level !== undefined);
  assert.deepEqual(monitor.level, { peak: 0.5, rms: 0.5, decibels: 20 * Math.log10(0.5), waveform: [0.5, 0] });
  assert.equal(monitor.health.status, "healthy");
});

test("Monitor releases partial graph and owned tracks on native graph construction failure", async (t) => {
  const cause = new Error("Cannot create gain");
  class BrokenGraph extends Context {
    createGain() {
      throw cause;
    }
  }
  const { devices } = browser(t, { AudioContext: BrokenGraph });
  const microphone = stream();
  devices.getUserMedia = async () => microphone;
  const monitor = createAudioLevelMonitor();
  t.after(() => monitor.dispose());
  await assert.rejects(monitor.start(), (error) => error.cause === cause && error.operation === "audio-monitor-start");
  assert.equal(Context.current.source.disconnected, true);
  assert.equal(Context.current.analyser.disconnected, true);
  assert.equal(Context.current.state, "closed");
  assert.equal(microphone.track.stopped, 1);
  assert.equal(monitor.state, "idle");
});

test("Monitor reuses the same sample buffer for startup verification and periodic reads", async (t) => {
  const buffers = [];
  class SamplingContext extends Context {
    createAnalyser() {
      const analyser = super.createAnalyser();
      analyser.getFloatTimeDomainData = (samples) => {
        buffers.push(samples);
        samples.fill(0.25);
      };
      return analyser;
    }
  }
  browser(t, { AudioContext: SamplingContext });
  const monitor = createAudioLevelMonitor({ fftSize: 64, intervalMs: 50 });
  t.after(() => monitor.dispose());
  await monitor.start({ stream: stream() });
  await until(() => buffers.length >= 3);
  assert.equal(buffers[0].length, 64);
  assert.ok(buffers.every((samples) => samples === buffers[0]));
  assert.equal(monitor.level.rms, 0.25);
  assert.equal(monitor.level.waveform, undefined);
  await monitor.stop();
  const count = buffers.length;
  await delay(120);
  assert.equal(buffers.length, count);
});

test("Monitor aggregates graph, owned-track and context cleanup failures in original order", async (t) => {
  const { devices } = browser(t);
  const microphone = stream();
  devices.getUserMedia = async () => microphone;
  const monitor = createAudioLevelMonitor();
  await monitor.start();
  const context = Context.current;
  const causes = [new Error("source"), new Error("gain"), new Error("track"), new Error("context")];
  const calls = [];
  context.source.disconnect = () => {
    calls.push("source");
    throw causes[0];
  };
  context.analyser.disconnect = () => {
    calls.push("analyser");
  };
  context.gainNode.disconnect = () => {
    calls.push("gain");
    throw causes[1];
  };
  microphone.track.stop = () => {
    calls.push("track");
    throw causes[2];
  };
  context.close = async () => {
    calls.push("context");
    throw causes[3];
  };
  await assert.rejects(monitor.stop(), (error) => {
    assert.equal(error.operation, "audio-monitor-release");
    assert.ok(error.cause instanceof AggregateError);
    assert.deepEqual(
      error.cause.errors.map((failure) => failure.cause),
      causes
    );
    assert.deepEqual(
      error.cause.errors.map((failure) => failure.operation),
      ["audio-monitor-release", "audio-monitor-release", "audio-monitor-release", "audio-context-close"]
    );
    return true;
  });
  assert.deepEqual(calls, ["source", "analyser", "gain", "track", "context"]);
  assert.equal(monitor.state, "idle");
  assert.equal(monitor.health.reason, "resource-release-failed");
  await assert.rejects(monitor.dispose());
  assert.deepEqual(calls, ["source", "analyser", "gain", "track", "context"]);
});
