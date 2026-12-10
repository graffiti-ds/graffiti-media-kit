/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Tests bounded native language operations and recognition service failure recovery. */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createSpeechRecognizer,
  getSpeechLanguageAvailability,
  installSpeechLanguages,
  isMediaCancellation
} from "../../../dist/index.js";
import { browser, Recognition, delay } from "../../helpers/browser.mjs";

const languages = ["de-DE"];
const nativeError = (native, error) => native.dispatchEvent(Object.assign(new Event("error"), { error }));

test("Language availability has a typed deadline and ignores late native failures", async (t) => {
  let reject;
  class Native extends Recognition {
    static available() {
      return new Promise((_, no) => {
        reject = no;
      });
    }
  }
  browser(t, { SpeechRecognition: Native });
  await assert.rejects(getSpeechLanguageAvailability({ languages, timeoutMs: 10 }), {
    code: "timeout",
    operation: "speech-language-query"
  });
  reject(new Error("Late failure"));
  await delay(0);
});

test("Aborting availability stops waiting without changing the native request", async (t) => {
  let resolve;
  class Native extends Recognition {
    static available(options) {
      assert.deepEqual(options, { langs: ["de-DE"], processLocally: true, quality: "command" });
      return new Promise((yes) => {
        resolve = yes;
      });
    }
  }
  browser(t, { SpeechRecognition: Native });
  const abort = new AbortController();
  const pending = getSpeechLanguageAvailability({ languages, quality: "command", signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, { code: "cancelled" });
  resolve("available");
  await delay(0);
});

test("Pre-cancelled and invalid language operations never call native APIs", async (t) => {
  let calls = 0;
  class Native extends Recognition {
    static async available() {
      calls++;
      return "available";
    }
    static async install() {
      calls++;
      return true;
    }
  }
  browser(t, { SpeechRecognition: Native });
  const signal = AbortSignal.abort();
  for (const operation of [getSpeechLanguageAvailability, installSpeechLanguages]) {
    await assert.rejects(operation({ languages, signal }), { code: "cancelled" });
    for (const timeoutMs of [0, -1, Infinity, NaN, 2 ** 31]) {
      await assert.rejects(operation({ languages, timeoutMs }), { code: "invalid-options" });
    }
    await assert.rejects(operation({ languages, quality: "invalid" }), { code: "invalid-options" });
  }
  const recognition = createSpeechRecognizer();
  t.after(() => recognition.dispose());
  await assert.rejects(recognition.start({ language: "de", quality: "invalid", policy: "browser-default" }), {
    code: "invalid-options"
  });
  assert.equal(calls, 0);
  assert.equal(recognition.state, "idle");
});

test("Missing availability remains unknown; malformed native status is not unavailable", async (t) => {
  class Native extends Recognition {
    static available = undefined;
  }
  browser(t, { SpeechRecognition: Native });
  assert.equal(await getSpeechLanguageAvailability({ languages }), "unknown");
  Native.available = async () => "future-status";
  assert.equal(await getSpeechLanguageAvailability({ languages }), "unknown");
});

test("Installation timeout does not release the native download lock", async (t) => {
  let resolve;
  let calls = 0;
  class Native extends Recognition {
    static install() {
      calls++;
      return new Promise((yes) => {
        resolve = yes;
      });
    }
  }
  browser(t, { SpeechRecognition: Native });
  await assert.rejects(installSpeechLanguages({ languages, timeoutMs: 10 }), {
    code: "timeout",
    operation: "speech-language-install"
  });
  await assert.rejects(installSpeechLanguages({ languages: ["en-US"] }), {
    code: "invalid-state",
    operation: "speech-language-install"
  });
  assert.equal(calls, 1);
  resolve(true);
  await delay(0);
  const pending = installSpeechLanguages({ languages });
  resolve(false);
  assert.equal(await pending, false);
  assert.equal(calls, 2);
});

test("Cancelling an installation wait keeps the lock until even a late rejection settles", async (t) => {
  let reject;
  class Native extends Recognition {
    static install() {
      return new Promise((_, no) => {
        reject = no;
      });
    }
  }
  browser(t, { SpeechRecognition: Native });
  const abort = new AbortController();
  const pending = installSpeechLanguages({ languages, signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, { code: "cancelled" });
  await assert.rejects(installSpeechLanguages({ languages }), { code: "invalid-state" });
  reject(new Error("Late download failure"));
  await delay(0);
  Native.install = async () => true;
  assert.equal(await installSpeechLanguages({ languages }), true);
});

test("Synchronous native installation failure releases lock; malformed result is rejected", async (t) => {
  class Native extends Recognition {
    static install() {
      throw new DOMException("Unavailable", "AbortError");
    }
  }
  browser(t, { SpeechRecognition: Native });
  await assert.rejects(installSpeechLanguages({ languages }), {
    code: "service-unavailable",
    operation: "speech-language-install"
  });
  Native.install = async () => "true";
  await assert.rejects(installSpeechLanguages({ languages }), { code: "service-unavailable" });
  Native.install = async () => true;
  assert.equal(await installSpeechLanguages({ languages }), true);
});

test("Native language query errors preserve permission, network and service distinctions", async (t) => {
  class Native extends Recognition {}
  browser(t, { SpeechRecognition: Native });
  for (const [name, code] of [
    ["NotAllowedError", "permission-denied"],
    ["NetworkError", "network-error"],
    ["AbortError", "service-unavailable"]
  ]) {
    const cause = new DOMException("Native failure", name);
    Native.available = async () => {
      throw cause;
    };
    await assert.rejects(getSpeechLanguageAvailability({ languages }), {
      code,
      operation: "speech-language-query",
      cause
    });
  }
});

test("Unexpected native recognition abort preserves finalized text and never restarts or falls back", async (t) => {
  browser(t);
  const recognition = createSpeechRecognizer({ language: "de", maxRestarts: 2, restartDelayMs: 100 });
  t.after(() => recognition.dispose());
  const events = [];
  recognition.subscribe((event) => events.push(event));
  await recognition.start({ policy: "local-preferred", allowRemote: true });
  const native = Recognition.current;
  native.results(["Final ", true], ["interim", false]);
  nativeError(native, "aborted");
  await assert.rejects(recognition.completion, { code: "service-unavailable", operation: "speech-runtime" });
  assert.equal(recognition.termination.reason, "error");
  assert.equal(recognition.result.finalTranscript, "Final ");
  assert.equal(recognition.result.interimTranscript, "");
  assert.equal(recognition.state, "idle");
  assert.equal(events.filter((event) => event.type === "error").length, 1);
  assert.equal(events.filter((event) => event.type === "restart").length, 0);
  await delay(110);
  assert.equal(Recognition.current, native);
  assert.equal(native.processLocally, true);
});

test("Native abort during startup or finalization identifies the failing operation", async (t) => {
  class Native extends Recognition {
    start() {
      nativeError(this, "aborted");
    }
  }
  browser(t, { SpeechRecognition: Native });
  const recognition = createSpeechRecognizer({ language: "de" });
  t.after(() => recognition.dispose());
  await assert.rejects(recognition.start(), { code: "service-unavailable", operation: "speech-start" });
  Native.prototype.start = Recognition.prototype.start;
  Native.prototype.stop = function () {
    nativeError(this, "aborted");
  };
  await recognition.start();
  await assert.rejects(recognition.stop(), { code: "service-unavailable", operation: "speech-finalize" });
  assert.equal(recognition.termination.reason, "error");
});

test("Explicit cancellation still clears text and ignores native abort notifications", async (t) => {
  class Native extends Recognition {
    abort() {
      nativeError(this, "aborted");
    }
  }
  browser(t, { SpeechRecognition: Native });
  const recognition = createSpeechRecognizer({ language: "de" });
  t.after(() => recognition.dispose());
  const events = [];
  recognition.subscribe((event) => events.push(event));
  await recognition.start();
  Recognition.current.results(["Final", true]);
  recognition.cancel();
  await assert.rejects(recognition.completion, isMediaCancellation);
  assert.equal(recognition.termination.reason, "cancelled");
  assert.equal(recognition.result.finalTranscript, "");
  assert.equal(events.filter((event) => event.type === "error").length, 0);
});

test("Recognition startup deadline still includes language lookup, with no fallback on failure", async (t) => {
  let resolve;
  class Native extends Recognition {
    static available() {
      return new Promise((yes) => {
        resolve = yes;
      });
    }
  }
  browser(t, { SpeechRecognition: Native });
  const recognition = createSpeechRecognizer({ language: "de" });
  t.after(() => recognition.dispose());
  await assert.rejects(recognition.start({ startupTimeoutMs: 10, policy: "local-preferred", allowRemote: true }), {
    code: "timeout",
    operation: "speech-start"
  });
  resolve("available");
  await delay(0);
  assert.equal(Recognition.current.started, undefined);
  assert.equal(recognition.state, "idle");
});

test("Native end before start is a service failure, not successful recognition", async (t) => {
  class Native extends Recognition {
    start() {
      this.dispatchEvent(new Event("end"));
    }
  }
  browser(t, { SpeechRecognition: Native });
  const recognition = createSpeechRecognizer({ language: "de" });
  t.after(() => recognition.dispose());
  await assert.rejects(recognition.start(), { code: "service-unavailable", operation: "speech-start" });
  assert.equal(recognition.termination.reason, "error");
});
