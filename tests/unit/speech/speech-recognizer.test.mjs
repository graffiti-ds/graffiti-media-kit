/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests speech recognition policies, language management, incremental results,
 * cancellation, health reporting and native error handling.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpeechRecognizer, getSpeechLanguageAvailability, installSpeechLanguages } from "../../../dist/index.js";
import { browser, Recognition, delay } from "../../helpers/browser.mjs";
import { errorsOf, until } from "../../helpers/controllers.mjs";

test("Local Default, canonical language, interim replacement and finals do not duplicate", async (t) => {
  browser(t);

  const recognition = createSpeechRecognizer();

  await recognition.start({ language: "en-us" });

  const native = Recognition.current;

  assert.equal(native.lang, "en-US");
  assert.equal(native.processLocally, true);
  assert.equal(recognition.processing, "local");

  // Native result events repeat finalized segments and replace provisional text.
  native.results(["Hello ", true], ["wor", false]);
  native.results(["Hello ", true], ["world", true], [" again", false]);

  assert.equal(recognition.result.finalTranscript, "Hello world");

  native.results(["Hello ", true], ["world", true]);

  assert.equal(recognition.result.interimTranscript, "");
  assert.equal((await recognition.stop()).finalTranscript, "Hello world");

  recognition.dispose();
});

test("Local-preferred never falls back without authorization", async (t) => {
  browser(t);

  Recognition.status = "downloadable";
  t.after(() => (Recognition.status = "available"));

  const recognition = createSpeechRecognizer();

  // Missing local language resources must not trigger installation or remote recognition.
  await assert.rejects(recognition.start({ language: "de-DE" }), { code: "language-unavailable" });
  assert.equal(Recognition.current.started, undefined);

  await assert.rejects(recognition.start({ language: "de-DE", policy: "local-preferred" }), {
    code: "language-unavailable"
  });

  await recognition.start({ language: "de-DE", policy: "local-preferred", allowRemote: true });

  assert.equal(Recognition.current.processLocally, false);

  recognition.dispose();
});

test("Legacy prefixed recognition requires explicit browser-default or authorization", async (t) => {
  // Simulate a legacy recognition API without native local processing support.
  class Legacy extends EventTarget {
    start() {
      queueMicrotask(() => this.dispatchEvent(new Event("start")));
    }

    abort() {}
  }

  browser(t, { SpeechRecognition: undefined, webkitSpeechRecognition: Legacy });

  const recognition = createSpeechRecognizer();

  await assert.rejects(recognition.start({ language: "en" }), { code: "unsupported" });

  await recognition.start({ language: "en", policy: "browser-default" });

  assert.equal(recognition.processing, "browser-default");

  recognition.dispose();
});

test("Availability and installation are distinct, invalid tags rejected", async (t) => {
  let installed = 0;

  class Native extends Recognition {
    static async available(options) {
      assert.equal(options.processLocally, true);
      assert.equal(options.quality, "dictation");
      return "downloadable";
    }

    static async install() {
      installed++;
      return true;
    }
  }

  browser(t, { SpeechRecognition: Native });

  // Availability inspection must never initiate a language pack installation.
  assert.equal(await getSpeechLanguageAvailability({ languages: ["de-DE"] }), "downloadable");
  assert.equal(installed, 0);

  assert.equal(await installSpeechLanguages({ languages: ["de-DE"] }), true);
  assert.equal(installed, 1);

  await assert.rejects(getSpeechLanguageAvailability({ languages: ["not_valid"] }), { code: "invalid-options" });
});

test("Late result ignored after cancelling and repeated session", async (t) => {
  browser(t);

  const recognition = createSpeechRecognizer();

  await recognition.start({ language: "en" });

  const old = Recognition.current;

  recognition.cancel();

  assert.equal(old.aborted, true);

  await recognition.start({ language: "en" });

  // Results from a cancelled native instance must not enter the replacement session.
  old.results(["old", true]);

  assert.equal(recognition.result.finalTranscript, "");

  Recognition.current.results(["new", true]);

  assert.equal((await recognition.stop()).finalTranscript, "new");

  recognition.dispose();
});

test("Cancellation during language lookup prevents native startup", async (t) => {
  let resolve;

  class Native extends Recognition {
    static available() {
      return new Promise((r) => (resolve = r));
    }
  }

  browser(t, { SpeechRecognition: Native });

  const recognition = createSpeechRecognizer();
  const pending = recognition.start({ language: "en" });

  recognition.cancel();

  await assert.rejects(pending, { code: "cancelled" });

  // A late availability response must not activate recognition after cancellation.
  resolve("available");

  await delay(0);

  assert.equal(Recognition.current.started, undefined);

  recognition.dispose();
});

test("Native permission failure is machine-readable", async (t) => {
  browser(t);

  const recognition = createSpeechRecognizer();

  await recognition.start({ language: "en" });

  const errors = [];

  recognition.subscribe((e) => {
    if (e.type === "error") errors.push(e.error);
  });

  Recognition.current.dispatchEvent(Object.assign(new Event("error"), { error: "not-allowed" }));

  assert.equal(recognition.state, "idle");
  assert.equal(errors[0].code, "permission-denied");

  recognition.dispose();
});

test("Speech: entire language lookup is bounded and late availability cannot start recognition", async (t) => {
  let available;

  class SlowRecognition extends Recognition {
    static available() {
      return new Promise((resolve) => (available = resolve));
    }
  }

  browser(t, { SpeechRecognition: SlowRecognition });

  const recognizer = createSpeechRecognizer();

  t.after(() => recognizer.dispose());

  const errors = errorsOf(recognizer);

  await assert.rejects(recognizer.start({ language: "en", startupTimeoutMs: 20 }), { code: "timeout" });

  const old = Recognition.current;

  assert.equal(old.started, undefined);
  assert.equal(recognizer.state, "idle");

  globalThis.SpeechRecognition = Recognition;

  await recognizer.start({ language: "en" });

  // A late availability response must not start the expired native recognizer.
  available("available");

  await delay(0);

  assert.equal(old.started, undefined);
  assert.equal(recognizer.processing, "local");
  assert.deepEqual(errors, ["timeout"]);
});

test("Speech: native startup and finalization have independent bounded deadlines", async (t) => {
  class StuckStart extends Recognition {
    start() {
      this.started = true;
    }
  }

  browser(t, { SpeechRecognition: StuckStart });

  const recognizer = createSpeechRecognizer();

  t.after(() => recognizer.dispose());

  await assert.rejects(recognizer.start({ language: "en", startupTimeoutMs: 20 }), { code: "timeout" });

  assert.equal(Recognition.current.aborted, true);

  class StuckStop extends Recognition {
    stop() {}
  }

  globalThis.SpeechRecognition = StuckStop;

  await recognizer.start({ language: "en", stopTimeoutMs: 20 });

  const native = Recognition.current;

  native.results(["confirmed ", true], ["pending", false]);

  await assert.rejects(recognizer.stop(), { code: "timeout" });

  // Finalization failure preserves confirmed text but discards provisional results.
  assert.equal(native.aborted, true);
  assert.equal(recognizer.result.finalTranscript, "confirmed ");
  assert.equal(recognizer.result.interimTranscript, "");
  assert.equal(recognizer.state, "idle");
});

// Both normal termination paths must preserve only finalized recognition segments.
for (const natural of [false, true]) {
  test(`Speech: ${natural ? "natural end" : "explicit stop"} discards unconfirmed interim text`, async (t) => {
    browser(t);

    const recognizer = createSpeechRecognizer();

    t.after(() => recognizer.dispose());

    const ended = [];

    recognizer.subscribe((event) => {
      if (event.type === "end") ended.push(event.result);
    });

    await recognizer.start({ language: "en" });

    const native = Recognition.current;

    native.results(["confirmed", true], [" maybe", false]);

    assert.equal(recognizer.result.interimTranscript, " maybe");

    if (natural) native.dispatchEvent(new Event("end"));

    const result = await recognizer.stop();

    assert.equal(result.finalTranscript, "confirmed");
    assert.equal(result.interimTranscript, "");
    assert.equal(result.segments.length, 1);
    assert.equal(ended[0], result);

    // Events received after termination must not modify the retained result.
    native.results(["late", true]);

    assert.equal(recognizer.result, result);
  });
}

test("Speech: no-speech and network errors are distinguishable; interim text is removed", async (t) => {
  browser(t);

  const recognizer = createSpeechRecognizer();

  t.after(() => recognizer.dispose());

  const errors = errorsOf(recognizer);

  for (const nativeError of ["no-speech", "network"]) {
    await recognizer.start({ language: "en" });

    Recognition.current.results(["unconfirmed", false]);
    Recognition.current.dispatchEvent(Object.assign(new Event("error"), { error: nativeError }));

    assert.equal(recognizer.result.interimTranscript, "");
    assert.equal(recognizer.state, "idle");
  }

  assert.deepEqual(errors, ["no-speech", "network-error"]);
});

test("Speech health follows native startup and restart, not silence or no-match", async (t) => {
  browser(t);
  const speech = createSpeechRecognizer({ language: "en", continuous: true, maxRestarts: 1, restartDelayMs: 100 });
  t.after(() => speech.dispose());
  await speech.start();
  assert.equal(speech.health.status, "healthy");
  Recognition.current.dispatchEvent(new Event("nomatch"));
  assert.equal(speech.health.status, "healthy");
  Recognition.current.dispatchEvent(new Event("end"));
  assert.deepEqual(speech.health, { status: "unknown", reason: "native-restart" });
  await until(() => speech.health.status === "healthy");
  Recognition.current.dispatchEvent(Object.assign(new Event("error"), { error: "network" }));
  assert.equal(speech.health.status, "failed");
  speech.cancel();
  assert.equal(speech.health.status, "unknown");
});

test("Speech no-speech error terminates recognition without implying an unhealthy engine", async (t) => {
  browser(t);
  const speech = createSpeechRecognizer({ language: "en" });
  t.after(() => speech.dispose());
  await speech.start();
  Recognition.current.dispatchEvent(Object.assign(new Event("error"), { error: "no-speech" }));
  assert.equal(speech.state, "idle");
  assert.equal(speech.health.status, "unknown");
});
