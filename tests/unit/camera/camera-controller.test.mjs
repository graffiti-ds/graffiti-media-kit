/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests camera acquisition, stream ownership, session cancellation, health reporting and disconnection
 * using native browser API doubles.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createCameraController } from "../../../dist/index.js";
import { browser, stream, Track, delay } from "../../helpers/browser.mjs";
import { until, mute } from "../../helpers/controllers.mjs";

test("Camera owns stream and observes disconnection", async (t) => {
  const { devices } = browser(t);
  const camera = createCameraController();
  const events = [];

  camera.subscribe((event) => events.push(event));

  const s = await camera.start({ deviceId: "cam", facingMode: "user" });

  assert.equal(camera.stream, s);

  // Device selection is mandatory, while the facing mode remains a preference.
  assert.deepEqual(devices.getUserMedia.mock.calls[0].arguments[0], {
    video: { deviceId: { exact: "cam" }, facingMode: { ideal: "user" } },
    audio: false
  });

  s.track.end();

  assert.equal(camera.state, "idle");
  assert.equal(s.track.stopped, 1);
  assert.equal(events.at(-1).error.code, "device-unavailable");

  const next = await camera.start();

  camera.dispose();

  assert.equal(next.track.stopped, 1);
  await assert.rejects(camera.start(), { code: "invalid-state" });
});

test("Stop while permission pending cannot affect new camera session", async (t) => {
  const { devices } = browser(t);

  let resolve;
  devices.getUserMedia = () => new Promise((r) => (resolve = r));

  const camera = createCameraController();
  const pending = camera.start();

  camera.stop();

  await assert.rejects(pending, { code: "cancelled" });

  const old = stream("video");
  const late = resolve;

  devices.getUserMedia = async () => stream("video");

  const current = await camera.start();

  // Complete the cancelled acquisition after its replacement session has started.
  late(old);

  await delay(0);

  assert.equal(old.track.stopped, 1);
  assert.equal(camera.stream, current);

  camera.dispose();
});

test("Camera: reject and release an invalid acquired multi-track stream", async (t) => {
  const { devices } = browser(t);
  const tracks = [new Track(), new Track()];

  devices.getUserMedia = async () => ({ getTracks: () => tracks, getVideoTracks: () => tracks });

  const camera = createCameraController();

  t.after(() => camera.dispose());

  await assert.rejects(camera.start(), { code: "invalid-options" });

  // Unlike borrowed streams, rejected acquired streams must be released.
  assert.deepEqual(
    tracks.map((track) => track.stopped),
    [1, 1]
  );
});

test("reentrant camera startup cancellation does not request hardware", async (t) => {
  const { devices } = browser(t);
  const camera = createCameraController();

  t.after(() => camera.dispose());

  // Cancel synchronously from a lifecycle subscriber before native acquisition begins.
  camera.subscribe((event) => {
    if (event.type === "state" && event.state === "starting") camera.stop();
  });

  await assert.rejects(camera.start(), { code: "cancelled" });

  assert.equal(devices.getUserMedia.mock.calls.length, 0);
});

test("Camera observes initial mute, recovers, deduplicates and removes listeners on stop", async (t) => {
  const { devices } = browser(t);
  const video = stream("video");
  video.track.muted = true;
  devices.getUserMedia = async () => video;
  const camera = createCameraController();
  t.after(() => camera.dispose());
  const health = [];
  const lifecycle = [];
  camera.subscribeHealth((snapshot) => health.push(snapshot));
  camera.subscribe((event) => lifecycle.push(event.type));
  assert.deepEqual(camera.health, { status: "unknown" });
  await camera.start();
  assert.deepEqual(camera.health, { status: "interrupted", reason: "track-muted" });
  assert.equal(camera.state, "active");
  mute(video.track, true);
  mute(video.track, false);
  assert.deepEqual(camera.health, { status: "healthy" });
  assert.ok(Object.isFrozen(camera.health));
  mute(video.track, true);
  camera.stop();
  mute(video.track, false);
  assert.deepEqual(
    health.map((entry) => entry.status),
    ["interrupted", "healthy", "interrupted", "unknown"]
  );
  assert.deepEqual(lifecycle, ["state", "state", "state"]);
  assert.equal(video.track.stopped, 1);
});

test("Track polling detects mute changes without a native event", async (t) => {
  const { devices } = browser(t);
  const video = stream("video");
  devices.getUserMedia = async () => video;
  const camera = createCameraController();
  t.after(() => camera.dispose());
  await camera.start();
  video.track.muted = true;
  await until(() => camera.health.status === "interrupted");
  video.track.muted = false;
  await until(() => camera.health.status === "healthy");
  video.track.end();
  assert.equal(camera.state, "idle");
  assert.deepEqual(camera.health, { status: "failed", reason: "session-failed" });
});

test("A stale staged health notification is suppressed after a lifecycle listener stops the camera", async (t) => {
  browser(t);
  const camera = createCameraController();
  t.after(() => camera.dispose());
  const health = [];
  camera.subscribeHealth((snapshot) => health.push(snapshot.status));
  camera.subscribe((event) => {
    if (event.type === "state" && event.state === "active") {
      assert.equal(camera.health.status, "healthy");
      camera.stop();
    }
  });
  await assert.rejects(camera.start(), { code: "cancelled" });
  assert.equal(camera.health.status, "unknown");
  assert.ok(!health.includes("healthy"));
});

test("Camera release failure does not strand lifecycle or skip remaining tracks", async (t) => {
  const { devices } = browser(t);
  const acquired = stream("video");
  const extra = stream().track;
  acquired.getTracks = () => [acquired.track, extra];
  acquired.track.stop = () => {
    throw new Error("stop failed");
  };
  devices.getUserMedia = async () => acquired;
  const camera = createCameraController();
  const errors = [];
  camera.subscribe((event) => {
    if (event.type === "error") errors.push(event.error.operation);
  });
  await camera.start();
  assert.throws(() => camera.stop(), { operation: "camera-release" });
  assert.equal(extra.stopped, 1);
  assert.equal(camera.state, "idle");
  assert.equal(camera.stream, undefined);
  assert.deepEqual(camera.health, { status: "failed", reason: "resource-release-failed" });
  assert.deepEqual(errors, ["camera-release"]);
  devices.getUserMedia = async () => stream("video");
  await camera.start();
  camera.dispose();
  assert.equal(camera.state, "disposed");
});
