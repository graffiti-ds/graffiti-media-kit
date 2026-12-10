/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests speech processing policy selection and native configuration, including synchronous startup,
 * unknown language availability and fail-closed enforcement of required local processing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpeechRecognizer } from "../../../dist/index.js";
import {
  configureSpeechProcessing,
  selectSpeechProcessing,
  speechProcessingPolicy
} from "../../../dist/speech/speech-policy.js";
import { browser, Recognition } from "../../helpers/browser.mjs";

test("Speech policy selection is synchronous when language inspection is unnecessary", () => {
  const signal = new AbortController().signal;
  const legacy = {};
  assert.equal(speechProcessingPolicy(undefined), "local-only");
  assert.throws(() => speechProcessingPolicy("remote"), { code: "invalid-options" });
  assert.equal(selectSpeechProcessing(legacy, "browser-default", "en", {}, signal), false);
  assert.equal(selectSpeechProcessing(legacy, "local-preferred", "en", { allowRemote: true }, signal), false);
  assert.throws(() => selectSpeechProcessing(legacy, "local-preferred", "en", {}, signal), { code: "unsupported" });
  assert.throws(() => selectSpeechProcessing(legacy, "local-only", "en", { allowRemote: true }, signal), {
    code: "unsupported"
  });
  assert.throws(() => configureSpeechProcessing(legacy, true), { code: "unsupported" });
  configureSpeechProcessing(legacy, false);
  assert.equal("processLocally" in legacy, false);
});

test("Speech policy distinguishes unavailable local languages from unknown availability", async (t) => {
  let status = "available";
  let queries = 0;
  class Native extends Recognition {
    static async available(options) {
      queries++;
      assert.deepEqual(options, { langs: ["de-DE"], processLocally: true, quality: "dictation" });
      return status;
    }
    static install() {
      assert.fail("Policy must not install language resources");
    }
  }
  browser(t, { SpeechRecognition: Native });
  const native = new Native();
  const signal = new AbortController().signal;
  for (const value of ["available", "future-state", "downloadable", "downloading", "unavailable"]) {
    status = value;
    const local = value === "available" || value === "future-state";
    assert.equal(
      await selectSpeechProcessing(native, "local-preferred", "de-DE", { allowRemote: true }, signal),
      local
    );
    const selection = selectSpeechProcessing(native, "local-only", "de-DE", { allowRemote: true }, signal);
    if (local) assert.equal(await selection, true);
    else await assert.rejects(selection, { code: "language-unavailable", operation: "speech-language-query" });
  }
  assert.equal(queries, 10);
  assert.equal(selectSpeechProcessing(native, "browser-default", "de-DE", {}, signal), false);
  assert.equal(queries, 10);
});

test("Browser-default recognition starts natively before returning the startup promise", async (t) => {
  class Native extends Recognition {
    static available() {
      assert.fail("Browser-default must not inspect language resources");
    }
  }
  browser(t, { SpeechRecognition: Native });
  const recognizer = createSpeechRecognizer({ language: "en", policy: "browser-default" });
  t.after(() => recognizer.dispose());
  const startup = recognizer.start();
  assert.equal(Recognition.current.started, true);
  assert.equal(Recognition.current.processLocally, false);
  await startup;
  assert.equal(recognizer.processing, "browser-default");
  await recognizer.stop();
});

test("Required local processing fails closed if a native property silently rejects the setting", () => {
  const native = {
    get processLocally() {
      return false;
    },
    set processLocally(_value) {}
  };
  assert.throws(() => configureSpeechProcessing(native, true), { code: "unsupported" });
  configureSpeechProcessing(native, false);
});
