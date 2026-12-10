/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests speech presentation independently of native recognition. Synthetic controller events verify
 * transcript snapshots, finalized deltas, activity, processing mode, restarts and distinct reset
 * paths.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createSpeechResultView } from "../../../playground/scripts/speech/speech-result-view.js";

/** Creates a presentation fixture without media controllers or a browser. */
function fixture() {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, { value: "", textContent: "" });
    return elements.get(id);
  };
  return { $, view: createSpeechResultView($) };
}

test("Speech view renders snapshots and retains the most recent finalized delta", () => {
  const { $, view } = fixture();
  view.render({
    type: "result",
    result: { finalTranscript: "Hello", interimTranscript: " wor" },
    finalizedSegments: [{}],
    finalizedTranscript: "Hello"
  });
  assert.equal($("final").value, "Hello");
  assert.equal($("partial").value, " wor");
  assert.equal($("speech-delta").value, "Hello");

  view.render({
    type: "result",
    result: { finalTranscript: "Hello", interimTranscript: " world" },
    finalizedSegments: [],
    finalizedTranscript: ""
  });
  assert.equal($("partial").value, " world");
  assert.equal($("speech-delta").value, "Hello");

  view.render({ type: "end", result: { finalTranscript: "Hello world", interimTranscript: "" } });
  assert.equal($("final").value, "Hello world");
  assert.equal($("partial").value, "");
});

test("Speech view renders activity, effective processing, restarts and terminal errors", () => {
  const { $, view } = fixture();
  const speech = { processing: "local", result: { finalTranscript: "Hello", interimTranscript: "" } };
  view.render({ type: "state", state: "starting" }, speech);
  assert.equal($("speech-activity").textContent, "Waiting for recognition.");
  assert.equal($("final").value, "Hello");
  view.render({ type: "state", state: "active" }, speech);
  assert.equal($("speech-state").textContent, "active · local");
  view.render({ type: "speech-start" }, speech);
  assert.equal($("speech-activity").textContent, "Speech detected.");
  view.render({ type: "restart", attempt: 2, delayMs: 150 }, speech);
  assert.equal($("speech-state").textContent, "starting · restart 2 in 150 ms · local");
  view.render({ type: "terminated", termination: { reason: "error", restarts: 2, error: { code: "network" } } });
  assert.equal($("speech-termination").textContent, "error · 2 restart(s) · network");
  view.render({ type: "state", state: "idle" }, speech);
  assert.equal($("speech-activity").textContent, "No activity.");
});

test("Speech view distinguishes cancellation, session preparation and full presentation reset", () => {
  const { $, view } = fixture();
  $("speech-delta").value = "Hello";
  view.render({ type: "terminated", termination: { reason: "cancelled", restarts: 1 } });
  assert.equal($("speech-delta").value, "");
  view.clearTranscripts();
  assert.equal($("speech-termination").textContent, "cancelled · 1 restart(s)");
  view.render({ type: "sound-start" });
  $("final").value = "old";
  $("partial").value = "old";
  view.prepare();
  assert.equal($("final").value, "");
  assert.equal($("partial").value, "");
  assert.equal($("speech-termination").textContent, "No completed session.");
  assert.equal($("speech-activity").textContent, "Sound detected.");
  view.reset();
  assert.equal($("speech-activity").textContent, "No activity.");
});
