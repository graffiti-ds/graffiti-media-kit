/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests passive speech playground initialization, explicit language checks, quality selection,
 * installation feedback and isolation of asynchronous operations.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { until } from "./helpers/async.mjs";
import { createSpeechRecognizer, getMediaCapabilities } from "../../../dist/index.js";
import { setupSpeechRecognition } from "../../../playground/scripts/speech/speech.js";
import { browser, Recognition, delay } from "../../helpers/browser.mjs";

/** Creates a playground fixture with native API and DOM doubles. */
function fixture(t, Native, language = "de-DE") {
  browser(t, { SpeechRecognition: Native });
  navigator.language = language;
  const elements = new Map();
  const actions = new Map();
  const $ = (id) => {
    if (!elements.has(id))
      elements.set(
        id,
        Object.assign(new EventTarget(), {
          value: "",
          textContent: "",
          checked: false,
          disabled: false
        })
      );
    return elements.get(id);
  };
  $("policy").value = "local-only";
  const speech = createSpeechRecognizer();
  let module;
  const app = {
    $,
    speech,
    caps: getMediaCapabilities(),
    recorder: { state: "idle" },
    monitor: { state: "idle" },
    cleaning: false,
    set: (id, enabled) => {
      $(id).disabled = !enabled;
    },
    action: (id, fn) => actions.set(id, fn),
    updateControls: () => module?.update(),
    stateEvent: () => module?.update(),
    log: { add() {}, error() {} }
  };
  module = setupSpeechRecognition(app);
  module.update();
  t.after(() => {
    module.cleanup();
    speech.dispose();
  });
  return { $, speech, module, run: (id) => actions.get(id)() };
}

test("Playground checks all qualities and installs and starts only the selected quality", async (t) => {
  const queries = [];
  const installations = [];
  let installed = false;
  let finishInstall;
  class Native extends Recognition {
    quality = "";
    static async available(options) {
      queries.push(options);
      return options.quality === "command" ? (installed ? "available" : "downloadable") : "unavailable";
    }
    static install(options) {
      installations.push(options);
      return new Promise((resolve) => {
        finishInstall = () => {
          installed = true;
          resolve(true);
        };
      });
    }
  }
  const { $, speech, run } = fixture(t, Native);
  assert.equal($("lang").value, "de-DE");
  assert.equal($("speech-quality").value, "dictation");
  // Initialization must not invoke native availability or installation APIs.
  await delay(0);
  assert.equal(queries.length, 0);
  assert.equal(installations.length, 0);
  assert.equal($("language-overview").textContent, "Not checked.");
  assert.equal($("language-check").disabled, false);
  assert.equal($("language-install").disabled, true);
  await run("language-check");
  assert.deepEqual(
    queries.map((q) => q.quality),
    ["command", "dictation", "conversation"]
  );
  assert.ok(queries.every((q) => q.processLocally && q.langs[0] === "de-DE"));
  assert.match($("language-status").textContent, /unavailable/);
  assert.equal($("language-install").disabled, true);
  assert.equal(installations.length, 0);

  $("speech-quality").value = "command";
  $("speech-quality").dispatchEvent(new Event("change"));
  assert.equal($("language-install").disabled, false);
  const pending = run("language-install");
  assert.match($("language-status").textContent, /Installing/);
  assert.equal($("language-install").disabled, true);
  assert.equal($("lang").disabled, true);
  await run("language-install");
  assert.deepEqual(installations, [{ langs: ["de-DE"], processLocally: true, quality: "command" }]);
  finishInstall();
  await pending;
  assert.match($("language-overview").textContent, /Command: available/);
  assert.match($("language-status").textContent, /Installation completed/);
  assert.equal($("language-install").disabled, true);
  await run("speech-start");
  assert.equal(Recognition.current.quality, "command");
  assert.equal(Recognition.current.lang, "de-DE");
  assert.equal(speech.processing, "local");
  await speech.stop();
});

test("Playground ignores stale availability responses after changing languages or cleanup", async (t) => {
  const pending = [];
  class Native extends Recognition {
    static available(options) {
      return new Promise((resolve) => pending.push({ options, resolve }));
    }
  }
  const { $, module, run } = fixture(t, Native);
  await delay(0);
  assert.equal(pending.length, 0);
  const first = run("language-check");
  await until(() => pending.length === 3, "Timed out waiting for language state");
  $("lang").value = "en-GB";
  $("lang").dispatchEvent(new Event("input"));
  $("lang").dispatchEvent(new Event("change"));
  // Editing invalidates results but must not start another native request.
  await delay(350);
  assert.equal(pending.length, 3);
  assert.equal($("language-overview").textContent, "Not checked.");
  assert.equal($("language-check").disabled, false);
  const second = run("language-check");
  await until(() => pending.length === 6, "Timed out waiting for language state");
  for (const request of pending.slice(3)) request.resolve("available");
  await second;
  await first; // Editing cancels the caller wait, not the native request.
  for (const request of pending.slice(0, 3)) request.resolve("downloadable");
  await delay(0);
  assert.match($("language-overview").textContent, /Command: available/);
  assert.equal($("language-install").disabled, true);
  $("lang").value = "fr-FR";
  $("lang").dispatchEvent(new Event("change"));
  const third = run("language-check");
  await until(() => pending.length === 9, "Timed out waiting for language state");
  module.cleanup();
  await third;
  for (const request of pending.slice(6)) request.resolve("downloadable");
  await delay(0);
  assert.equal($("language-overview").textContent, "Not checked.");
  assert.equal($("language-install").disabled, true);
});

test("Missing availability API is explained and installation remains disabled", async (t) => {
  class Native extends Recognition {
    static available = undefined;
  }
  const { $ } = fixture(t, Native, "");
  assert.equal($("lang").value, "en-US");
  await until(
    () => $("language-overview").textContent.includes("not supported"),
    "Timed out waiting for language state"
  );
  assert.equal($("language-check").disabled, true);
  assert.equal($("language-install").disabled, true);
});

test("Cleanup invalidates installation feedback but prevents overlapping downloads", async (t) => {
  let finishInstall;
  class Native extends Recognition {
    static async available() {
      return "downloadable";
    }
    static install() {
      return new Promise((resolve) => {
        finishInstall = resolve;
      });
    }
  }
  const { $, module, run } = fixture(t, Native);
  await run("language-check");
  assert.equal($("language-install").disabled, false);
  const pending = run("language-install");
  module.cleanup();
  assert.equal($("language-install").disabled, true);
  assert.equal($("lang").disabled, true);
  finishInstall(true);
  await pending;
  assert.equal($("language-overview").textContent, "Not checked.");
  assert.equal($("lang").disabled, false);
  assert.equal($("language-install").disabled, true);
});

test("Language checks validate tags and isolate individual quality failures", async (t) => {
  const queries = [];
  class Native extends Recognition {
    static async available(options) {
      queries.push(options);
      if (options.quality === "dictation") throw new Error("Unavailable query");
      return options.quality === "command" ? "downloadable" : "available";
    }
  }
  const { $, run } = fixture(t, Native);
  await delay(0);
  $("lang").value = "invalid_tag";
  await run("language-check");
  assert.equal(queries.length, 0);
  assert.match($("language-status").textContent, /valid BCP 47/);
  $("lang").value = "de-DE";
  await run("language-check");
  assert.equal(queries.length, 3);
  assert.equal($("language-overview").textContent, "Command: downloadable\nDictation: failed\nConversation: available");
  assert.match($("language-status").textContent, /check failed/);
  $("speech-quality").value = "command";
  $("speech-quality").dispatchEvent(new Event("change"));
  assert.equal($("language-install").disabled, false);
  assert.equal(queries.length, 3);
});

test("Speech playground consumes remote fallback consent per session and clears it on policy changes", async (t) => {
  class Native extends Recognition {
    static async available() {
      return "unavailable";
    }
  }
  const { $, speech, run } = fixture(t, Native);
  $("policy").value = "local-preferred";
  $("policy").dispatchEvent(new Event("change"));
  $("remote").checked = true;
  const starting = run("speech-start");
  assert.equal($("remote").checked, false);
  await starting;
  assert.equal(Recognition.current.processLocally, false);
  await speech.stop();
  await assert.rejects(run("speech-start"), { code: "language-unavailable" });
  $("remote").checked = true;
  $("policy").value = "local-only";
  $("policy").dispatchEvent(new Event("change"));
  assert.equal($("remote").checked, false);
  assert.equal($("remote").disabled, true);
});
