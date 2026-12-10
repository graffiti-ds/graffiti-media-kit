/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Exercises controller health presentation, frequent media updates and independent resource cleanup
 * through the assembled playground fixture.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { startFixture } from "./helpers/application.mjs";
import { until } from "./helpers/async.mjs";
import { Recognition, Recorder, Context, stream, delay } from "../../helpers/browser.mjs";

test("Media health, high-frequency updates and independent cleanup remain correct", async (t) => {
  const fixture = await startFixture(t);
  const { $, devices } = fixture;

  try {
    $("camera-start").click();
    await until(() => $("camera-state").textContent === "active");
    const track = $("preview").srcObject.track;
    await until(() => $("camera-health").textContent === "Healthy");
    track.muted = true;
    track.dispatchEvent(new Event("mute"));
    assert.match($("camera-health").textContent, /Interrupted/);
    assert.equal($("camera-state").textContent, "active");
    track.muted = false;
    track.dispatchEvent(new Event("unmute"));
    assert.equal($("camera-health").textContent, "Healthy");
    $("camera-stop").click();
    await until(() => $("camera-state").textContent === "idle");

    $("record-start").click();
    await until(() => $("record-state").textContent === "active");

    // Wait for startup and the first measurement before observing steady-state updates.
    await until(() => $("level-output").textContent.startsWith("Peak"));
    await delay(0);
    const readsBeforeSamples = fixture.controlReads;
    const progressBeforeSamples = $("record-progress").textContent;
    const samples = t.mock.method(Context.current.analyser, "getFloatTimeDomainData");
    await until(() => samples.mock.callCount() >= 2 && $("record-progress").textContent !== progressBeforeSamples);
    assert.equal(
      fixture.controlReads,
      readsBeforeSamples,
      "measurements and recording progress do not update global controls"
    );

    // Supply deterministic recording data before requesting finalization.
    Recorder.current.data("audio");
    $("record-stop").click();
    await until(() => !$("audio-result").hidden && $("record-progress").textContent.includes("stopped"));

    await until(() => !$("speech-start").disabled);
    $("speech-start").click();
    await until(() => $("speech-state").textContent === "active · local");

    const readsBeforeSpeech = fixture.controlReads;
    Recognition.current.results(["private transcript", true]);
    Recognition.current.dispatchEvent(new Event("speechstart"));
    assert.equal($("final").value, "private transcript");
    assert.equal(fixture.controlReads, readsBeforeSpeech, "speech results and activity do not update global controls");

    $("speech-stop").click();
    await until(() => $("speech-termination").textContent.includes("stopped"));

    $("cleanup").click();
    await until(() => $("status").textContent === "Resources released.");
    assert.equal($("audio-result").hidden, true);
    assert.equal($("final").value, "");

    await until(() =>
      $("diagnostic-events").children.some((row) => row.children[1].children[0].textContent.includes("cleanup-end"))
    );

    const original = devices.getUserMedia;
    // A recorder release failure must not prevent the monitor or playback cleanup.
    const failingMicrophone = stream();
    const extraTrack = stream("video").track;
    failingMicrophone.getTracks = () => [failingMicrophone.track, extraTrack];
    failingMicrophone.track.stop = () => {
      throw new Error("private native stop error");
    };
    devices.getUserMedia = async () => failingMicrophone;
    await until(() => !$("record-start").disabled);
    $("record-start").click();
    await until(() => $("record-state").textContent === "active" && $("monitor-health").textContent === "Healthy");
    const activeContext = Context.current;
    $("cleanup").click();
    await until(() => !$("cleanup").disabled);
    assert.equal(activeContext.state, "closed");
    assert.equal(extraTrack.stopped, 1);
    assert.equal($("record-state").textContent, "idle");
    assert.equal($("audio-result").hidden, true);
    assert.notEqual($("status").textContent, "Resources released.");
    assert.match($("record-health").textContent, /Resource release failed/);
    devices.getUserMedia = original;

    await until(() =>
      $("diagnostic-events").children.some((row) => JSON.stringify(row).includes("audio-recording-release"))
    );
    assert.ok(!JSON.stringify($("diagnostic-events").children).includes("private native stop error"));
  } finally {
    await fixture.cleanup();
  }
});
