/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Verifies passive initialization and end-to-end diagnostic wiring for real playground actions
 * using deterministic browser doubles. Focused suites cover individual media lifecycle contracts.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { startFixture } from "./helpers/application.mjs";
import { until } from "./helpers/async.mjs";
import { Recognition, Recorder, Context } from "../../helpers/browser.mjs";

test("Assembled playground initializes passively and exports private-safe cross-module diagnostics", async (t) => {
  const fixture = await startFixture(t);
  const { $, devices, inputs } = fixture;

  try {
    // Initialization must not acquire camera or microphone resources.
    await until(() => $("diagnostic-events").children.length > 0);
    assert.equal(devices.getUserMedia.mock.callCount(), 0);
    assert.equal($("attachments").disabled, false);
    assert.equal($("attachments").hidden, false);
    for (const id of ["files", "media", "native-photo", "capture-preference"]) assert.equal($(id).hidden, true);
    assert.equal($("record-start").disabled, false);

    assert.equal(Context.current, undefined, "initialization must not create an audio context");
    // Exercise actual actions to populate the report; focused runtime and file tests verify
    // synchronous invocation, control restrictions and cancellation.
    $("probe-audio").click();
    await until(() => $("probe-audio-result").textContent.includes("Available"));
    $("attachments").click();
    inputs.at(-1).select([new File(["secret"], "private-file.txt")]);
    await until(() => $("file-output").textContent.includes("private-file.txt"));

    $("camera-start").click();
    await until(() => $("camera-state").textContent === "active");
    const track = $("preview").srcObject.track;
    await until(() => $("camera-health").textContent === "Healthy");
    track.muted = true;
    track.dispatchEvent(new Event("mute"));
    track.muted = false;
    track.dispatchEvent(new Event("unmute"));
    $("camera-stop").click();
    await until(() => $("camera-state").textContent === "idle");

    $("record-start").click();
    await until(() => $("record-state").textContent === "active");

    // Supply deterministic recording data before requesting finalization.
    Recorder.current.data("audio");
    $("record-stop").click();
    await until(() => !$("audio-result").hidden && $("record-progress").textContent.includes("stopped"));

    await until(() => !$("speech-start").disabled);
    $("speech-start").click();
    await until(() => $("speech-state").textContent === "active · local");

    Recognition.current.results(["private transcript", true]);
    assert.equal($("final").value, "private transcript");

    $("speech-stop").click();
    await until(() => $("speech-termination").textContent.includes("stopped"));

    $("cleanup").click();
    await until(() => $("status").textContent === "Resources released.");

    await until(() =>
      $("diagnostic-events").children.some((row) => row.children[1].children[0].textContent.includes("cleanup-end"))
    );

    // Sensitive file names and recognition text must not appear in rendered diagnostics.
    const rows = JSON.stringify($("diagnostic-events").children);
    assert.ok(!rows.includes("private-file.txt"));
    assert.ok(!rows.includes("private transcript"));

    $("diagnostic-filter").value = "speech";
    $("diagnostic-filter").dispatchEvent(new Event("change"));

    await until(() =>
      $("diagnostic-events").children.every((row) => row.children[1].children[0].textContent.startsWith("speech ·"))
    );

    // Capture the exported report and verify that filtering affects only the displayed history.
    const create = URL.createObjectURL.bind(URL);
    let exported;

    const created = t.mock.method(URL, "createObjectURL", (blob) => {
      exported = blob;
      return create(blob);
    });

    const revoked = t.mock.method(URL, "revokeObjectURL");

    $("diagnostic-export").click();

    // Export must release its temporary object URL.
    assert.equal(created.mock.callCount(), 1);
    assert.equal(revoked.mock.callCount(), 1);
    assert.equal(exported.type, "application/json");

    const report = JSON.parse(await exported.text());

    assert.ok(
      report.events.some(
        (event) =>
          event.source === "files" &&
          event.type === "received" &&
          event.details.source === "Native attachments" &&
          event.details.count === 1
      )
    );
    assert.ok(
      report.events.some(
        (event) => event.source === "playground" && event.type === "action" && event.details.action === "attachments"
      )
    );
    assert.ok(report.events.some((event) => event.source === "speech"));
    assert.ok(
      report.events.some(
        (event) => event.source === "runtime" && event.type === "probe" && event.details.kind === "audio"
      )
    );
    assert.ok(
      report.events.some(
        (event) => event.source === "camera" && event.type === "health" && event.details.reason === "track-muted"
      )
    );
    assert.ok(!JSON.stringify(report).includes("private-file.txt"));
    assert.ok(!JSON.stringify(report).includes("private transcript"));

    $("diagnostic-clear").click();
    await until(() => $("diagnostic-events").children.length === 0);
  } finally {
    await fixture.cleanup();
  }
});
