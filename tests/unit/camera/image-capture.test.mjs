/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Tests native still capture, canvas transformations and fallback. */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../../../dist/index.js";
import { browser, stream, delay } from "../../helpers/browser.mjs";

const notSupported = () => new DOMException("Unsupported encoder", "NotSupportedError");

/** Creates a video preview and canvas double that records rendered image dimensions. */
function previewFor(s, width = 1920, height = 1080) {
  const dimensions = [];

  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: (...args) => dimensions.push(args.slice(3)) }),
    toBlob: (callback) => callback(new Blob(["frame"], { type: "image/jpeg" }))
  };

  const preview = {
    srcObject: s,
    videoWidth: width,
    videoHeight: height,
    readyState: 2,
    ownerDocument: { createElement: () => canvas }
  };

  return { preview, canvas, dimensions };
}

test("Frame capture preserves aspect ratio, never enlarges and clears canvas", async () => {
  const { preview, canvas, dimensions } = previewFor(null);

  await api.captureVideoFrame(preview, { maxWidth: 1000, maxHeight: 400 });
  assert.deepEqual(dimensions[0], [711, 400]);

  await api.captureVideoFrame(preview, { maxWidth: 3000 });
  assert.deepEqual(dimensions[1], [1920, 1080]);

  assert.equal(canvas.width, 0);

  await assert.rejects(api.captureVideoFrame(preview, { maxWidth: 0 }), { code: "invalid-options" });
});

test("Native still exposure preserves bytes without requiring a preview", async (t) => {
  let used;

  class Native {
    constructor(track) {
      used = track;
    }

    async takePhoto() {
      return new Blob(["native"], { type: "image/png" });
    }
  }

  browser(t, { ImageCapture: Native });

  const camera = api.createCameraController();
  const s = await camera.start();

  try {
    assert.equal(api.getMediaCapabilities().nativeStillCapture, true);

    const photo = await camera.captureStill();

    assert.equal(used, s.track);
    assert.equal(await photo.text(), "native");
    assert.equal(photo.name, "photo.png");
  } finally {
    camera.dispose();
  }
});

test("Auto capture falls back only for unsupported native capture", async (t) => {
  class Native {
    async takePhoto() {
      throw notSupported();
    }
  }

  browser(t, { ImageCapture: Native });

  const camera = api.createCameraController();
  const s = await camera.start();
  const { preview } = previewFor(s);

  try {
    assert.equal(await (await camera.captureStill({ preview })).text(), "frame");
    await assert.rejects(camera.captureStill({ method: "native", preview }), { code: "unsupported" });

    // Permission failures must not be concealed by falling back to frame capture.
    globalThis.ImageCapture = class {
      async takePhoto() {
        throw new DOMException("denied", "NotAllowedError");
      }
    };

    await assert.rejects(camera.captureStill({ preview }), { code: "permission-denied" });
  } finally {
    camera.dispose();
  }
});

test("Native transformation closes decoded image and uses requested size", async (t) => {
  const bitmap = {
    width: 4000,
    height: 3000,
    closed: false,
    close() {
      this.closed = true;
    }
  };

  class Native {
    async takePhoto() {
      return new Blob(["native"], { type: "image/jpeg" });
    }
  }

  browser(t, { ImageCapture: Native, createImageBitmap: async () => bitmap });

  const camera = api.createCameraController();
  const s = await camera.start();
  const { preview, dimensions } = previewFor(s);

  try {
    const file = await camera.captureStill({ preview, maxWidth: 800, maxHeight: 800, quality: 0.7 });

    assert.equal(file.name, "photo.jpg");
    assert.deepEqual(dimensions[0], [800, 600]);
    assert.ok(bitmap.closed);
  } finally {
    camera.dispose();
  }
});

test("Capture cancellation closes late bitmaps and rejects parallel capture", async (t) => {
  let resolve;

  class Native {
    async takePhoto() {
      return new Blob(["native"], { type: "image/jpeg" });
    }
  }

  // Keep image decoding pending until the camera session has been stopped.
  browser(t, {
    ImageCapture: Native,
    createImageBitmap: () =>
      new Promise((r) => {
        resolve = r;
      })
  });

  const camera = api.createCameraController();
  const s = await camera.start();
  const { preview } = previewFor(s);

  const pending = camera.captureStill({ preview, maxWidth: 800 });

  await delay(0);

  await assert.rejects(camera.capture(preview), { code: "invalid-state" });

  camera.stop();

  await assert.rejects(pending, { code: "cancelled" });

  const bitmap = {
    closed: false,
    close() {
      this.closed = true;
    }
  };

  // A bitmap returned after cancellation must still be released.
  resolve(bitmap);

  await delay(0);

  assert.ok(bitmap.closed);
});

test("Canvas encoding deadline clears the canvas even if callback never fires", async () => {
  const { preview, canvas } = previewFor(null);

  canvas.toBlob = () => {};

  await assert.rejects(api.captureVideoFrame(preview, { timeoutMs: 10 }), { code: "timeout" });

  assert.equal(canvas.width, 0);
});

test("Auto capture without native API requires a preview and does not change ownership", async (t) => {
  browser(t, { ImageCapture: undefined });

  const camera = api.createCameraController();
  const s = await camera.start();

  try {
    assert.equal(api.getMediaCapabilities().nativeStillCapture, false);

    await assert.rejects(camera.captureStill(), { code: "unsupported" });

    const { preview } = previewFor(s);

    assert.equal(await (await camera.captureStill({ preview })).text(), "frame");
    assert.equal(s.track.stopped, 0);
  } finally {
    camera.dispose();
  }
});

test("Late native fallback cannot capture a replacement preview stream", async (t) => {
  let reject;

  class Native {
    takePhoto() {
      return new Promise((_, no) => {
        reject = no;
      });
    }
  }

  browser(t, { ImageCapture: Native });

  const camera = api.createCameraController();
  const s = await camera.start();

  try {
    const { preview, dimensions } = previewFor(s);
    const pending = camera.captureStill({ preview });

    // Replace the preview stream while native still capture is pending.
    preview.srcObject = stream("video");
    reject(notSupported());

    await assert.rejects(pending, { code: "invalid-state" });

    // The fallback must not render frames from the replacement stream.
    assert.deepEqual(dimensions, []);
  } finally {
    camera.dispose();
  }
});

test("Still image uses actual encoding and releases canvas memory", async () => {
  // Simulate a browser encoder returning PNG instead of the requested WebP format.
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage() {} }),
    toBlob: (callback) => callback(new Blob(["image"], { type: "image/png" }))
  };

  const video = { videoWidth: 100, videoHeight: 50, readyState: 2, ownerDocument: { createElement: () => canvas } };

  const file = await api.captureVideoFrame(video, { mimeType: "image/webp" });

  assert.equal(file.name, "photo.png");
  assert.equal(file.type, "image/png");
  assert.equal(canvas.width, 0);

  await assert.rejects(api.captureVideoFrame({ ...video, readyState: 0 }), { code: "invalid-state" });
});
