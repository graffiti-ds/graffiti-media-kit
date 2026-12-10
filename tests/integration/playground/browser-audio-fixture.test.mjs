/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Verifies that deterministic audio setup never depends on native MediaDevices support. */
import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { simulateAudio } from "../../browser/deterministic/audio-fixture.mjs";

for (const availability of ["absent", "partial", "native"]) {
  test(`Audio fixture installs independently of ${availability} MediaDevices`, async () => {
    const native = availability === "absent" ? undefined : new EventTarget();
    if (availability === "native") {
      native.getUserMedia = () => assert.fail("Native acquisition must not be invoked");
      native.enumerateDevices = () => assert.fail("Native enumeration must not be invoked");
    }

    // Model a read-only browser getter inherited by the Navigator instance.
    const navigator = Object.create(
      Object.defineProperty({}, "mediaDevices", {
        get: () => native
      })
    );
    const window = {};
    const page = {
      async addInitScript(script, mode) {
        // Playwright serializes this function into the browser's own execution context.
        runInNewContext(`(${script.toString()})(mode)`, {
          window,
          navigator,
          mode,
          EventTarget,
          Event,
          DOMException,
          performance
        });
      }
    };

    await simulateAudio(page);
    const devices = navigator.mediaDevices;
    assert.notEqual(devices, native);
    assert.equal(window.testAudio.tracks.length, 0);
    assert.equal(window.testAudio.contexts.length, 0);
    assert.equal(typeof window.AudioContext, "function");
    assert.equal(typeof window.MediaRecorder, "function");
    assert.equal((await devices.enumerateDevices()).length, 0);

    let changes = 0;
    const listener = () => changes++;
    devices.addEventListener("devicechange", listener);
    devices.dispatchEvent(new Event("devicechange"));
    devices.removeEventListener("devicechange", listener);
    devices.dispatchEvent(new Event("devicechange"));
    assert.equal(changes, 1);

    const stream = await devices.getUserMedia({ audio: true });
    const [track] = stream.getTracks();
    assert.equal(track, window.testAudio.tracks[0]);
    assert.equal(stream.getAudioTracks()[0], track);
    assert.equal(stream.getVideoTracks().length, 0);
    assert.equal(track.readyState, "live");
    track.stop();
    assert.equal(track.readyState, "ended");

    // Unexpected non-audio requests must not fall through to a real device or permission prompt.
    await assert.rejects(devices.getUserMedia({ video: true }), { name: "NotSupportedError" });
    await assert.rejects(devices.getUserMedia({ audio: true, video: true }), {
      name: "NotSupportedError"
    });
    assert.equal(window.testAudio.tracks.length, 1);
  });
}
