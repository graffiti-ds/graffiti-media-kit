/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests speech recognition results, processing policies, automatic restarts,
 * session termination and asynchronous lifecycle edge cases.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpeechRecognizer } from "../../../dist/index.js";
import { browser, Recognition, delay } from "../../helpers/browser.mjs";

/** Creates a recognizer with native API doubles and automatic test cleanup. */
function setup(t, defaults = {}, overrides = {}) {
  browser(t, overrides);

  const recognizer = createSpeechRecognizer({ language: "en", ...defaults });

  t.after(() => recognizer.dispose());

  const events = [];
  recognizer.subscribe((event) => events.push(event));

  return { recognizer, events };
}

/** Waits for the next transition to the active recognition state. */
function nextActive(recognizer) {
  return new Promise((resolve) => {
    const off = recognizer.subscribe((event) => {
      if (event.type === "state" && event.state === "active") {
        off();
        resolve();
      }
    });
  });
}

// Simulate native recognition termination and failure events.
const end = (native) => native.dispatchEvent(new Event("end"));
const error = (native, code) => native.dispatchEvent(Object.assign(new Event("error"), { error: code }));

test("Incremental finalized segments are immutable and emitted only once", async (t) => {
  const { recognizer, events } = setup(t);

  await recognizer.start();

  const native = Recognition.current;

  // Native events repeat finalized results while replacing the interim suffix.
  native.results(["Hello ", true], ["wo", false]);
  native.results(["Hello ", true], ["world", true], ["!", false]);
  native.results(["Hello ", true], ["world", true]);

  const updates = events.filter((event) => event.type === "result");

  assert.deepEqual(
    updates.map((event) => event.finalizedTranscript),
    ["Hello ", "world", ""]
  );

  assert.equal(updates[0].result.interimTranscript, "wo");
  assert.equal(updates[2].result.interimTranscript, "");
  assert.ok(Object.isFrozen(updates[0].finalizedSegments));
  assert.ok(Object.isFrozen(updates[0].finalizedSegments[0]));
  assert.equal((await recognizer.stop()).finalTranscript, "Hello world");
});

test("Native activity and no-match events are forwarded without changing results", async (t) => {
  const { recognizer, events } = setup(t);

  await recognizer.start();

  const native = Recognition.current;

  for (const name of ["audiostart", "soundstart", "speechstart", "speechend", "soundend", "audioend", "nomatch"]) {
    native.dispatchEvent(new Event(name));
  }

  assert.deepEqual(
    events.slice(2).map((event) => event.type),
    ["audio-start", "sound-start", "speech-start", "speech-end", "sound-end", "audio-end", "no-match"]
  );

  assert.equal(recognizer.state, "active");

  await recognizer.stop();

  // Activity events from a terminated native recognizer must be ignored.
  const length = events.length;
  native.dispatchEvent(new Event("audiostart"));

  assert.equal(events.length, length);
});

test("Normal end is terminal by default; termination is frozen and reset on next accepted start", async (t) => {
  const { recognizer, events } = setup(t);

  await recognizer.start();

  const first = Recognition.current;
  end(first);

  const completed = await recognizer.completion;

  assert.equal(recognizer.termination.reason, "native-ended");
  assert.equal(recognizer.termination.result, completed);
  assert.ok(Object.isFrozen(recognizer.termination));
  assert.equal(events.find((event) => event.type === "end").reason, "native-ended");
  assert.equal(events.find((event) => event.type === "terminated").termination, recognizer.termination);

  await recognizer.start();

  assert.equal(recognizer.termination, undefined);

  await recognizer.stop();

  assert.equal(recognizer.termination.reason, "stopped");
});

test("Bounded restarts accumulate final text, discard interim text and ignore old native events", async (t) => {
  const { recognizer, events } = setup(t, { maxRestarts: 1, restartDelayMs: 100 });

  await recognizer.start();

  const completion = recognizer.completion;
  const first = Recognition.current;

  first.results(["Hello ", true], ["maybe", false]);

  const active = nextActive(recognizer);

  end(first);

  // Native restarts retain the logical completion promise but discard provisional text.
  assert.equal(recognizer.state, "starting");
  assert.equal(recognizer.result.interimTranscript, "");
  assert.equal(recognizer.completion, completion);

  await active;

  const second = Recognition.current;

  assert.notEqual(first, second);
  assert.equal(second.processLocally, true);

  // Obsolete native instances must not affect the current logical session.
  first.results(["stale", true]);
  error(first, "network");
  end(first);
  first.dispatchEvent(new Event("speechstart"));

  second.results(["world", true], ["?", false]);
  end(second);

  assert.equal((await completion).finalTranscript, "Hello world");
  assert.equal(recognizer.result.interimTranscript, "");
  assert.equal(recognizer.termination.reason, "restart-limit");
  assert.equal(recognizer.termination.restarts, 1);

  assert.deepEqual(
    events.filter((event) => event.type === "result").map((event) => event.finalizedTranscript),
    ["Hello ", "", "world"]
  );

  assert.equal(events.filter((event) => event.type === "restart").length, 1);
  assert.equal(events.filter((event) => event.type === "end").length, 1);
  assert.equal(events.filter((event) => event.type === "speech-start").length, 0);
});

test("Authorized local-preferred stays local across restart even when availability changes", async (t) => {
  const { recognizer } = setup(t, { policy: "local-preferred", maxRestarts: 1, restartDelayMs: 100 });

  await recognizer.start({ allowRemote: true });

  Recognition.status = "unavailable";

  t.after(() => {
    Recognition.status = "available";
  });

  const active = nextActive(recognizer);

  end(Recognition.current);

  await active;

  // The selected processing mode remains fixed throughout the logical session.
  assert.equal(Recognition.current.processLocally, true);
  assert.equal(recognizer.processing, "local");

  await recognizer.stop();
});

test("Authorized remote mode remains pinned; consent does not carry into next logical session", async (t) => {
  const { recognizer } = setup(t, { policy: "local-preferred", maxRestarts: 1, restartDelayMs: 100 });

  Recognition.status = "unavailable";

  t.after(() => {
    Recognition.status = "available";
  });

  await recognizer.start({ allowRemote: true });

  const active = nextActive(recognizer);

  end(Recognition.current);

  Recognition.status = "available";

  await active;

  assert.equal(Recognition.current.processLocally, false);

  await recognizer.stop();

  // Remote fallback authorization must be supplied again for a new logical session.
  Recognition.status = "unavailable";

  await assert.rejects(recognizer.start(), { code: "language-unavailable" });
});

test("Native errors never restart and retain confirmed text only", async (t) => {
  const { recognizer } = setup(t, { maxRestarts: 3, restartDelayMs: 100 });

  for (const nativeError of ["network", "no-speech", "not-allowed"]) {
    await recognizer.start();

    const native = Recognition.current;

    native.results(["confirmed", true], [" provisional", false]);

    error(native, nativeError);
    end(native);

    await assert.rejects(recognizer.completion);

    assert.equal(recognizer.termination.reason, "error");
    assert.equal(recognizer.termination.restarts, 0);
    assert.equal(recognizer.result.finalTranscript, "confirmed");
    assert.equal(recognizer.result.interimTranscript, "");

    // Wait beyond the restart delay to detect unintended retries.
    await delay(110);

    assert.equal(Recognition.current, native);
  }
});

// Every termination operation must prevent a pending restart from activating recognition.
for (const operation of ["stop", "cancel", "abort", "dispose"]) {
  test(`${operation} during restart delay prevents later microphone activation`, async (t) => {
    const { recognizer } = setup(t, { maxRestarts: 2, restartDelayMs: 100 });
    const abort = new AbortController();

    await recognizer.start({ signal: abort.signal });

    const native = Recognition.current;
    const completion = recognizer.completion;

    native.results(["confirmed", true]);
    end(native);

    // Normal stopping preserves finalized text; cancellation discards it.
    if (operation === "stop") {
      assert.equal((await recognizer.stop()).finalTranscript, "confirmed");
      assert.equal(recognizer.termination.reason, "stopped");
    } else {
      if (operation === "abort") abort.abort();
      else recognizer[operation]();

      await assert.rejects(completion, { code: "cancelled" });

      assert.equal(recognizer.result.finalTranscript, "");

      if (operation !== "dispose") assert.equal(recognizer.termination.reason, "cancelled");
    }

    await delay(120);

    assert.equal(Recognition.current, native);
  });
}

test("Duration limit requests graceful stop and preserves final results delivered while stopping", async (t) => {
  class Native extends Recognition {
    stop() {
      // Simulate a final recognition result arriving during native shutdown.
      this.results(["final at stop", true]);
      end(this);
    }
  }

  const { recognizer } = setup(t, { maxDurationMs: 25 }, { SpeechRecognition: Native });

  await recognizer.start();

  assert.equal((await recognizer.completion).finalTranscript, "final at stop");
  assert.equal(recognizer.termination.reason, "duration-limit");
});

test("Duration budget includes restart delay and does not start another recognizer", async (t) => {
  const { recognizer } = setup(t, { maxDurationMs: 30, maxRestarts: 1, restartDelayMs: 100 });

  await recognizer.start();

  const native = Recognition.current;

  native.results(["confirmed", true]);
  end(native);

  assert.equal((await recognizer.completion).finalTranscript, "confirmed");
  assert.equal(recognizer.termination.reason, "duration-limit");

  await delay(110);

  assert.equal(Recognition.current, native);
});

test("Restart startup has its own deadline and preserves confirmed results on failure", async (t) => {
  let count = 0;

  class Native extends Recognition {
    start() {
      // Only the initial native recognizer completes startup.
      if (++count === 1) super.start();
    }
  }

  const { recognizer } = setup(
    t,
    { maxRestarts: 1, restartDelayMs: 100, startupTimeoutMs: 30 },
    { SpeechRecognition: Native }
  );

  await recognizer.start();

  Recognition.current.results(["confirmed", true]);
  end(Recognition.current);

  await assert.rejects(recognizer.completion, { code: "timeout" });

  assert.equal(recognizer.termination.reason, "error");
  assert.equal(recognizer.result.finalTranscript, "confirmed");
  assert.equal(Recognition.current.aborted, true);
});

test("Stop during restart native startup aborts only that native and resolves logical completion", async (t) => {
  let count = 0;
  let restarting;

  const ready = new Promise((resolve) => {
    restarting = resolve;
  });

  class Native extends Recognition {
    start() {
      // Signal that the replacement has been started without completing native initialization.
      if (++count === 1) super.start();
      else restarting();
    }
  }

  const { recognizer } = setup(t, { maxRestarts: 1, restartDelayMs: 100 }, { SpeechRecognition: Native });

  await recognizer.start();

  Recognition.current.results(["confirmed", true]);
  end(Recognition.current);

  await ready;

  assert.equal((await recognizer.stop()).finalTranscript, "confirmed");
  assert.equal(Recognition.current.aborted, true);
  assert.equal(recognizer.termination.reason, "stopped");
});

test("Local processing cannot become remote if a replacement recognizer lacks the flag", async (t) => {
  let instances = 0;

  class Native extends Recognition {
    constructor() {
      super();

      // Simulate a replacement recognizer that cannot enable local processing.
      if (++instances > 1) Object.defineProperty(this, "processLocally", { get: () => false, set: () => {} });
    }
  }

  const { recognizer } = setup(
    t,
    { maxRestarts: 1, restartDelayMs: 100, policy: "local-preferred" },
    { SpeechRecognition: Native }
  );

  await recognizer.start({ allowRemote: true });

  end(Recognition.current);

  // Fail closed rather than silently switching the established processing mode.
  await assert.rejects(recognizer.completion, { code: "unsupported" });

  assert.equal(Recognition.current.started, undefined);
});

test("Invalid duration and restart configuration fails before constructing native recognition", async (t) => {
  const { recognizer } = setup(t);
  const previous = Recognition.current;

  for (const options of [
    { maxDurationMs: 0 },
    { maxDurationMs: Infinity },
    { maxRestarts: -1 },
    { maxRestarts: 1.5 },
    { maxRestarts: 101 },
    { restartDelayMs: 99 },
    { restartDelayMs: Infinity },
    { maxRestarts: 1, continuous: false }
  ]) {
    await assert.rejects(recognizer.start(options), { code: "invalid-options" });

    assert.equal(recognizer.state, "idle");
    assert.equal(Recognition.current, previous);
  }
});

test("Reentrant stop on restart transition prevents scheduling any new native recognition", async (t) => {
  const { recognizer } = setup(t, { maxRestarts: 1, restartDelayMs: 100 });

  await recognizer.start();

  const native = Recognition.current;

  // Stop synchronously from the restart lifecycle notification.
  recognizer.subscribe((event) => {
    if (event.type === "state" && event.state === "starting") void recognizer.stop();
  });

  end(native);

  await recognizer.completion;
  await delay(120);

  assert.equal(Recognition.current, native);
  assert.equal(recognizer.termination.reason, "stopped");
});

test("Multiple native restarts keep a single completion promise and reset only native result accounting", async (t) => {
  const { recognizer, events } = setup(t, { maxRestarts: 2, restartDelayMs: 100 });
  await recognizer.start();
  const completion = recognizer.completion;
  const instances = [];
  for (const [index, word] of ["one ", "two ", "three"].entries()) {
    const native = Recognition.current;
    instances.push(native);
    native.results([word, true], ["interim", false]);
    native.results([word, true]);
    assert.equal(recognizer.completion, completion);
    if (index < 2) {
      const active = nextActive(recognizer);
      end(native);
      await active;
      assert.notEqual(Recognition.current, native);
      assert.equal(recognizer.processing, "local");
    } else end(native);
  }
  assert.equal(new Set(instances).size, 3);
  assert.equal((await completion).finalTranscript, "one two three");
  assert.equal(recognizer.termination.reason, "restart-limit");
  assert.equal(recognizer.termination.restarts, 2);
  assert.deepEqual(
    events.filter((event) => event.type === "result").map((event) => event.finalizedTranscript),
    ["one ", "", "two ", "", "three", ""]
  );
});

test("Native listener setup failure settles startup and completion even when cleanup fails", async (t) => {
  class Native extends Recognition {
    removed = [];
    addEventListener(name, listener) {
      super.addEventListener(name, listener);
      if (name === "end") throw Error("native listener failure");
    }
    removeEventListener(name, listener) {
      this.removed.push(name);
      super.removeEventListener(name, listener);
      if (name === "start") throw Error("native cleanup failure");
    }
    abort() {
      super.abort();
      throw Error("native abort failure");
    }
  }
  const { recognizer } = setup(t, {}, { SpeechRecognition: Native });
  const startup = recognizer.start();
  const completion = recognizer.completion;
  await assert.rejects(startup, { code: "service-unavailable", operation: "speech-start" });
  await assert.rejects(completion, { code: "service-unavailable", operation: "speech-start" });
  assert.equal(recognizer.state, "idle");
  assert.equal(recognizer.termination.reason, "error");
  assert.equal(Recognition.current.started, undefined);
  assert.equal(Recognition.current.aborted, true);
  assert.deepEqual(Recognition.current.removed, ["start", "result", "end"]);
});
