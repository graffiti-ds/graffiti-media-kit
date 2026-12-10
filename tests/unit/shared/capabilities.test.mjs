/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests environment compatibility, passive capability detection, error normalization
 * and media device acquisition and observation.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../../../dist/index.js";
import { browser, stream, delay } from "../../helpers/browser.mjs";

test("SSR imports and factories do not activate browser APIs", async () => {
  assert.equal(api.getMediaCapabilities().browser, false);
  assert.equal(api.getMediaCapabilities().nativeCameraPicker, "unknown");
  assert.equal(await api.getMediaPermission("camera"), "unknown");

  // Controllers must support creation and disposal without a browser environment.
  for (const factory of [
    api.createCameraController,
    api.createAudioRecorder,
    api.createAudioLevelMonitor,
    api.createSpeechRecognizer
  ]) {
    const controller = factory();

    assert.equal(controller.state, "idle");

    await controller.dispose();

    assert.equal(controller.state, "disposed");
  }

  // Operations requiring native browser APIs must fail with a typed error.
  await assert.rejects(api.requestMediaStream({ audio: true }), { code: "unsupported" });
  await assert.rejects(api.selectFiles(), { code: "unsupported" });
  await assert.rejects(api.selectAttachments(), { code: "unsupported" });
  assert.deepEqual(api.getFileSelectionActions(), ["attachments"]);
});

test("Passive capability checks do not request devices or speech language packs", (t) => {
  const { devices } = browser(t);
  const caps = api.getMediaCapabilities();

  assert.equal(caps.captureHint, true);
  assert.equal(caps.nativePhotoLibrary, "unknown");
  assert.equal(caps.localSpeech, true);
  assert.equal(caps.mediaRecorder, true);
  assert.ok(caps.audioMimeTypes.length);
  assert.equal(devices.getUserMedia.mock.callCount(), 0);
});

test("Secure contexts and native errors remain distinct", async (t) => {
  const { devices } = browser(t, { isSecureContext: false });

  await assert.rejects(api.enumerateMediaDevices(), { code: "insecure-context" });

  globalThis.isSecureContext = true;

  const native = new DOMException("Denied", "NotAllowedError");

  devices.getUserMedia = async () => {
    throw native;
  };

  // Normalize the native error without losing its original identity.
  await assert.rejects(
    api.requestMediaStream({ audio: true }),
    (error) => error.code === "permission-denied" && error.cause === native
  );
});

test("Device selection, enumeration and observation", async (t) => {
  const { devices } = browser(t);

  assert.deepEqual(api.deviceConstraints("mic", { echoCancellation: true }), {
    deviceId: { exact: "mic" },
    echoCancellation: true
  });

  assert.equal((await api.enumerateMediaDevices("videoinput")).length, 1);

  let count = 0;
  const off = api.observeMediaDevices(() => count++);

  // Device-change notifications must stop after unsubscribing.
  devices.dispatchEvent(new Event("devicechange"));
  off();
  devices.dispatchEvent(new Event("devicechange"));

  assert.equal(count, 1);
});

test("Aborted acquisition releases a late native stream", async (t) => {
  const { devices } = browser(t);

  // Simulate a native acquisition request that remains pending after cancellation.
  let resolve;
  devices.getUserMedia = () => new Promise((r) => (resolve = r));

  const abort = new AbortController();
  const pending = api.requestMediaStream({ audio: true }, abort.signal);

  abort.abort();

  await assert.rejects(pending, { code: "cancelled" });

  // Resources acquired after cancellation must still be released.
  const late = stream();
  resolve(late);

  await delay(0);

  assert.equal(late.track.stopped, 1);
});
