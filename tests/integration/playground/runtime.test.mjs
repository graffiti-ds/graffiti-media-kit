/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests runtime probe coordination in the assembled playground, including synchronous startup,
 * serialized hardware access and release of resources acquired after an operation becomes obsolete.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { startFixture } from "./helpers/application.mjs";
import { until } from "./helpers/async.mjs";
import { Context, stream } from "../../helpers/browser.mjs";

test("Runtime probes start synchronously, serialize hardware access and release obsolete acquisitions", async (t) => {
  const fixture = await startFixture(t);
  const { $, devices } = fixture;

  try {
    assert.equal(Context.current, undefined, "initialization must not create an audio context");
    assert.equal($("probe-audio-result").textContent, "Not checked.");
    assert.equal($("camera-health").textContent, "Not established");
    $("probe-audio").click();
    assert.ok(Context.current, "probe starts within the click");
    assert.equal($("record-start").disabled, true);
    await until(() => $("probe-audio-result").textContent.includes("Available"));
    assert.equal(Context.current.state, "closed");
    assert.equal(devices.getUserMedia.mock.callCount(), 0);

    // Cancel a pending hardware acquisition and verify its eventual stream is released.
    const original = devices.getUserMedia;
    let resolve;
    devices.getUserMedia = () =>
      new Promise((yes) => {
        resolve = yes;
      });
    $("probe-microphone").click();
    assert.equal($("probe-camera").disabled, true);
    assert.equal($("speech-start").disabled, true);
    $("probe-cancel").click();
    await until(() => $("probe-microphone-result").textContent === "Check cancelled.");
    const late = stream();
    resolve(late);
    await until(() => late.track.readyState === "ended");
    devices.getUserMedia = original;
    $("probe-microphone").click();
    await until(() => $("probe-microphone-result").textContent.includes("Available"));

    // Global cleanup invalidates pending checks and waits for their wrapper to settle.
    devices.getUserMedia = () =>
      new Promise((yes) => {
        resolve = yes;
      });
    $("probe-camera").click();
    $("cleanup").click();
    assert.equal($("refresh").disabled, true);
    assert.equal($("clear-files").disabled, true);
    await until(() => $("status").textContent === "Resources released." && !$("cleanup").disabled);
    assert.equal($("refresh").disabled, false);
    assert.equal($("clear-files").disabled, false);
    const lateCamera = stream("video");
    resolve(lateCamera);
    await until(() => lateCamera.track.readyState === "ended");
    assert.equal($("probe-camera-result").textContent, "Not checked.");
    devices.getUserMedia = original;
  } finally {
    await fixture.cleanup();
  }
});
