/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests the audio processing probe without acquiring a microphone. Controlled context states and
 * clocks distinguish activation, processing progress and closure, including sink selection and
 * constructor fallback.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { probeAudioRuntime, createAudioLevelMonitor } from "../../../dist/index.js";
import { browser, Context, stream, delay } from "../../helpers/browser.mjs";
import { FrozenContext, SuspendedContext } from "../../helpers/audio.mjs";

test("Audio runtime probe is safe outside a browser", async () => {
  const result = await probeAudioRuntime();
  assert.equal(result.status, "unavailable");
  assert.equal(result.error.code, "unsupported");
});

test("Audio runtime probe confirms clock progress without microphone access or audible gain", async (t) => {
  class ObservedContext extends Context {
    createGain() {
      return (this.gainNode = super.createGain());
    }
    createOscillator() {
      return (this.oscillator = {
        connect() {},
        disconnect() {
          this.detached = true;
        },
        start() {
          this.started = true;
        },
        stop() {
          this.stopped = true;
        }
      });
    }
  }
  const { devices } = browser(t, { AudioContext: ObservedContext });
  const result = await probeAudioRuntime();
  const context = Context.current;
  assert.equal(result.status, "available");
  assert.equal(result.details.contextState, "running");
  assert.equal(result.details.clockAdvancing, true);
  assert.equal(result.details.sampleRate, 48000);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.details));
  assert.equal(context.gainNode.gain.value, 0);
  assert.equal(context.oscillator.started, true);
  assert.equal(context.oscillator.stopped, true);
  assert.equal(context.oscillator.detached, true);
  assert.equal(context.state, "closed");
  assert.equal(devices.getUserMedia.mock.callCount(), 0);
});

test("Audio runtime probe distinguishes suspended and stalled contexts", async (t) => {
  browser(t, { AudioContext: SuspendedContext });
  const suspended = await probeAudioRuntime({ timeoutMs: 40 });
  assert.equal(suspended.status, "interrupted");
  assert.equal(suspended.error.operation, "audio-context-resume");
  assert.equal(suspended.details.clockAdvancing, false);
  assert.equal(Context.current.state, "closed");
  globalThis.AudioContext = FrozenContext;
  const stalled = await probeAudioRuntime({ timeoutMs: 40 });
  assert.equal(stalled.status, "unavailable");
  assert.equal(stalled.error.code, "processing-stalled");
  assert.equal(stalled.error.operation, "audio-context-runtime");
  assert.equal(Context.current.state, "closed");
});

test("Audio runtime probe reports native activation denial and cleanup failure", async (t) => {
  class Blocked extends Context {
    state = "suspended";
    resume() {
      return Promise.reject(new DOMException("Denied", "NotAllowedError"));
    }
  }
  browser(t, { AudioContext: Blocked });
  assert.equal((await probeAudioRuntime()).status, "blocked");
  class CloseFailure extends Context {
    close() {
      return Promise.reject(new Error("close failed"));
    }
  }
  globalThis.AudioContext = CloseFailure;
  const result = await probeAudioRuntime();
  assert.equal(result.status, "unavailable");
  assert.equal(result.operation, "audio-context-close");
  assert.equal(result.details.clockAdvancing, true);
});

test("Audio runtime probe validates options and cancels pending activation", async (t) => {
  browser(t, { AudioContext: SuspendedContext });
  await assert.rejects(probeAudioRuntime({ timeoutMs: 0 }), { code: "invalid-options" });
  const abort = new AbortController();
  const pending = probeAudioRuntime({ signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, { code: "cancelled" });
  assert.equal(Context.current.state, "closed");
  await assert.rejects(probeAudioRuntime({ signal: abort.signal }), { code: "cancelled" });
});

test("Probe cancellation during clock verification closes the context", async (t) => {
  browser(t, { AudioContext: FrozenContext });
  const abort = new AbortController();
  const pending = probeAudioRuntime({ signal: abort.signal });
  await delay(30);
  abort.abort();
  await assert.rejects(pending, { code: "cancelled" });
  assert.equal(Context.current.state, "closed");
});

test("Audio runtime probe reports an unconfirmed context closure as unavailable", async (t) => {
  class Unclosed extends Context {
    async close() {}
  }
  browser(t, { AudioContext: Unclosed });
  const result = await probeAudioRuntime();
  assert.equal(result.status, "unavailable");
  assert.equal(result.details.clockAdvancing, true);
  assert.equal(result.error.code, "audio-context-unavailable");
  assert.equal(result.error.operation, "audio-context-close");
});

test("Probe and monitor request sinkless processing when native sink selection is exposed", async (t) => {
  const contexts = [];
  class SinklessContext extends Context {
    constructor(options) {
      super();
      this.options = options;
      contexts.push(this);
    }
    get sinkId() { return this.options?.sinkId ?? ""; }
    async setSinkId() { assert.fail("Must not change the sink of an existing context"); }
  }
  const { devices } = browser(t, { AudioContext: SinklessContext });
  assert.equal((await probeAudioRuntime()).status, "available");
  assert.equal(devices.getUserMedia.mock.callCount(), 0);
  const monitor = createAudioLevelMonitor();
  t.after(() => monitor.dispose());
  await monitor.start();
  await monitor.stop();
  assert.equal(devices.getUserMedia.mock.callCount(), 1);
  assert.equal(contexts.length, 2);
  for (const context of contexts) {
    assert.deepEqual(context.options, { sinkId: { type: "none" } });
    assert.equal(context.gainNode.gain.value, 0);
    assert.equal(context.state, "closed");
  }
});

test("Sinkless constructor rejection falls back synchronously without reacquiring a stream", async (t) => {
  const attempts = [];
  class PartialSinkSupport extends Context {
    constructor(options) {
      attempts.push(options);
      if (options) throw new DOMException("Unsupported sink", "NotSupportedError");
      super();
    }
    get sinkId() { return ""; }
    async setSinkId() { assert.fail("Unexpected sink switch"); }
  }
  const { devices } = browser(t, { AudioContext: PartialSinkSupport });
  const monitor = createAudioLevelMonitor();
  t.after(() => monitor.dispose());
  const pending = monitor.start();
  assert.deepEqual(attempts, [{ sinkId: { type: "none" } }, undefined]);
  await pending;
  await monitor.stop();
  assert.equal(devices.getUserMedia.mock.callCount(), 1);
  assert.equal(Context.current.state, "closed");
  assert.equal((await probeAudioRuntime()).status, "available");
  assert.equal(attempts.length, 4);
});

test("Contexts without sink selection use the conventional constructor without probing hardware", async (t) => {
  const attempts = [];
  class ConventionalContext extends Context {
    constructor(...args) { super(); attempts.push(args); }
  }
  const { devices } = browser(t, { AudioContext: ConventionalContext });
  assert.equal((await probeAudioRuntime()).status, "available");
  assert.deepEqual(attempts, [[]]);
  assert.equal(devices.getUserMedia.mock.callCount(), 0);
});

test("Probe verifies running state even when native resume never settles", async (t) => {
  class StateConfirmed extends Context {
    state = "suspended";
    resume() {
      queueMicrotask(() => {
        this.state = "running";
        this.dispatchEvent(new Event("statechange"));
      });
      return new Promise(() => {});
    }
  }
  browser(t, { AudioContext: StateConfirmed });
  const result = await probeAudioRuntime({ timeoutMs: 200 });
  assert.equal(result.status, "available");
  assert.equal(result.details.clockAdvancing, true);
  assert.equal(Context.current.state, "closed");
});

test("Probe does not equate resume promise settlement with actual activation", async (t) => {
  class Unactivated extends Context {
    state = "suspended";
    async resume() {}
  }
  browser(t, { AudioContext: Unactivated });
  const result = await probeAudioRuntime({ timeoutMs: 40 });
  assert.equal(result.status, "interrupted");
  assert.equal(result.error.operation, "audio-context-resume");
  assert.equal(result.details.clockAdvancing, false);
  assert.equal(Context.current.state, "closed");
});
