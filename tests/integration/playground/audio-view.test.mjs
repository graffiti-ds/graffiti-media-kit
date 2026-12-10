/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests waveform rendering, recording previews and object URL ownership with deterministic DOM and
 * audio doubles. Checks that redraws retain samples and that asynchronous decoding cannot update a
 * replaced recording.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { until } from "./helpers/async.mjs";
import { browser } from "../../helpers/browser.mjs";
import { createWaveformView } from "../../../playground/scripts/audio/waveform-view.js";
import { createObjectUrl } from "../../../playground/scripts/shared/object-url.js";
import { setupRecordingPreview } from "../../../playground/scripts/audio/recording-preview.js";

/** A canvas double with observable drawing operations and CSS dimensions. */
function canvasFixture() {
  const context = {
    fillStyle: "",
    bars: [],
    clearRect(...args) {
      this.clear = args;
      this.bars = [];
    },
    fillRect(...args) {
      this.bars.push(args);
    }
  };
  const canvas = { width: 640, height: 80, clientWidth: 320, clientHeight: 40, getContext: () => context };
  return { canvas, context };
}

test("Waveform redraws retained peaks at device resolution, resize and theme changes", (t) => {
  const { canvas, context } = canvasFixture();
  const page = Object.assign(new EventTarget(), { devicePixelRatio: 2 });
  const queries = new Map();
  page.matchMedia = (query) => {
    const media = new EventTarget();
    queries.set(query, media);
    return media;
  };
  let resize;
  let color = "black";
  browser(t, {
    window: page,
    getComputedStyle: () => ({ color }),
    ResizeObserver: class {
      constructor(callback) {
        resize = callback;
      }
      observe(target) {
        assert.equal(target, canvas);
      }
    }
  });

  const view = createWaveformView(canvas);
  view.setPeaks([0, 1]);
  assert.deepEqual(context.clear, [0, 0, 640, 80]);
  assert.deepEqual(context.bars, [
    [32, 39, 256, 2],
    [352, 4, 256, 72]
  ]);

  resize([{ contentRect: { width: 200, height: 25 } }]);
  assert.equal(canvas.width, 400);
  assert.equal(canvas.height, 50);
  assert.equal(context.bars.length, 2);

  color = "white";
  queries.get("(prefers-color-scheme: dark)").dispatchEvent(new Event("change"));
  assert.equal(context.fillStyle, "white");
  assert.equal(context.bars.length, 2);

  page.devicePixelRatio = 3;
  queries.get("(resolution: 2dppx)").dispatchEvent(new Event("change"));
  assert.equal(canvas.width, 600);
  assert.equal(canvas.height, 75);
  assert.ok(queries.has("(resolution: 3dppx)"));

  // Cleanup while hidden must not retain old pixels or redraw old peaks when shown.
  resize([{ contentRect: { width: 0, height: 0 } }]);
  view.setPeaks();
  assert.deepEqual(context.bars, []);
  resize([{ contentRect: { width: 320, height: 40 } }]);
  assert.deepEqual(context.bars, []);
  assert.equal(canvas.width, 960);
});

test("Waveform supports window resize without ResizeObserver and unavailable canvas contexts", (t) => {
  const { canvas, context } = canvasFixture();
  const page = Object.assign(new EventTarget(), { devicePixelRatio: 1 });
  browser(t, { window: page, ResizeObserver: undefined, getComputedStyle: () => ({ color: "black" }) });
  const view = createWaveformView(canvas);
  view.setPeaks([0.5]);
  assert.equal(canvas.width, 320);
  canvas.clientWidth = 160;
  canvas.clientHeight = 20;
  page.dispatchEvent(new Event("resize"));
  assert.deepEqual(context.clear, [0, 0, 160, 20]);
  assert.equal(context.bars.length, 1);
  canvas.clientWidth = 0;
  canvas.clientHeight = 0;
  view.setPeaks();
  canvas.clientWidth = 240;
  canvas.clientHeight = 30;
  view.setPeaks([0.5]);
  assert.deepEqual(context.clear, [0, 0, 240, 30]);
  assert.equal(context.bars.length, 1);
  const unavailable = createWaveformView({ ...canvas, getContext: () => null });
  assert.doesNotThrow(() => unavailable.setPeaks([1]));
});

test("Object URL ownership replaces and clears exactly once, including failed allocation", (t) => {
  let next = 0;
  const create = t.mock.method(URL, "createObjectURL", () => `blob:${++next}`);
  const revoke = t.mock.method(URL, "revokeObjectURL", () => {});
  const resource = createObjectUrl();
  assert.equal(resource.url, undefined);
  const blob = new Blob(["audio"]);
  assert.equal(resource.replace(blob), "blob:1");
  assert.equal(resource.replace(blob), "blob:2");
  assert.equal(resource.url, "blob:2");
  assert.deepEqual(
    revoke.mock.calls.map((call) => call.arguments[0]),
    ["blob:1"]
  );
  create.mock.mockImplementation(() => {
    throw new Error("allocation failed");
  });
  assert.throws(() => resource.replace(blob), /allocation failed/);
  assert.equal(resource.url, undefined);
  resource.clear();
  assert.deepEqual(
    revoke.mock.calls.map((call) => call.arguments[0]),
    ["blob:1", "blob:2"]
  );
});

/** Provides a preview with a controllable local audio decoder and native URL operations. */
function previewFixture(t) {
  const { canvas, context } = canvasFixture();
  const elements = new Map([["recorded-waveform", canvas]]);
  const $ = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        hidden: true,
        textContent: "",
        pause() {},
        load() {},
        removeAttribute(name) {
          delete this[name];
        }
      });
    return elements.get(id);
  };
  const decodes = [];
  browser(t, {
    window: new EventTarget(),
    ResizeObserver: undefined,
    getComputedStyle: () => ({ color: "black" }),
    OfflineAudioContext: class {
      decodeAudioData() {
        return new Promise((resolve, reject) => decodes.push({ resolve, reject }));
      }
    }
  });
  let next = 0;
  t.mock.method(URL, "createObjectURL", () => `blob:${++next}`);
  const revoked = [];
  t.mock.method(URL, "revokeObjectURL", (url) => {
    assert.notEqual($("playback").src, url, "detach audio before revoking");
    assert.notEqual($("audio-download").href, url, "detach download before revoking");
    revoked.push(url);
  });
  const actions = new Map(),
    enabled = new Map(),
    logged = [];
  const recorder = {};
  const app = {
    $,
    recorder,
    caps: { audioWaveform: true },
    action: (id, handler) => actions.set(id, handler),
    set: (id, value) => enabled.set(id, value),
    updateControls() {},
    log: { add: (...args) => logged.push(args), error: (...args) => logged.push(args) }
  };
  const preview = setupRecordingPreview(app);
  const show = (name) => {
    const file = new File(["audio"], name, { type: "audio/webm" });
    recorder.result = { blob: file, file, size: file.size, durationMs: 1000, mimeType: file.type, reason: "stopped" };
    preview.show(recorder.result);
    preview.update();
  };
  const decode = () => actions.get("decode-waveform")();
  return { $, context, preview, show, decode, decodes, revoked, enabled, logged };
}

const audio = { duration: 0.1, numberOfChannels: 1, length: 2, getChannelData: () => new Float32Array([0.3, 0.8]) };

test("Recording preview shares its URL, suppresses overlapping decoding and presents the local waveform", async (t) => {
  const f = previewFixture(t);
  f.show("first.webm");
  assert.equal(f.$("playback").src, "blob:1");
  assert.equal(f.$("audio-download").href, "blob:1");
  assert.equal(f.enabled.get("decode-waveform"), true);
  const first = f.decode();
  f.preview.update();
  assert.equal(f.enabled.get("decode-waveform"), false);
  await f.decode();
  await until(() => f.decodes.length === 1, "Timed out waiting for waveform decoding");
  f.decodes[0].resolve(audio);
  await first;
  assert.equal(f.context.bars.length, 2);
  assert.equal(f.$("waveform-status").textContent, "2 peak samples generated.");
  assert.deepEqual(f.logged, [["record", "waveform", { count: 2 }]]);
  f.show("second.webm");
  assert.deepEqual(f.revoked, ["blob:1"]);
  assert.deepEqual(f.context.bars, []);
  f.preview.clear();
  f.preview.clear();
  assert.deepEqual(f.revoked, ["blob:1", "blob:2"]);
});

test("Replacing a recording invalidates obsolete native decoding without clearing the new operation", async (t) => {
  const f = previewFixture(t);
  f.show("old.webm");
  const old = f.decode();
  await until(() => f.decodes.length === 1, "Timed out waiting for waveform decoding");
  f.show("new.webm");
  const current = f.decode();
  await old;
  await until(() => f.decodes.length === 2, "Timed out waiting for waveform decoding");
  f.decodes[0].reject(new Error("obsolete decode"));
  f.preview.update();
  assert.equal(f.enabled.get("decode-waveform"), false);
  assert.equal(f.$("waveform-status").textContent, "Decoding locally…");
  f.decodes[1].resolve(audio);
  await current;
  f.preview.update();
  assert.equal(f.enabled.get("decode-waveform"), true);
  assert.deepEqual(f.logged, [["record", "waveform", { count: 2 }]]);
  f.preview.clear();
});

test("Recording preview detaches and revokes its object URL even when native playback cleanup fails", (t) => {
  const f = previewFixture(t);
  f.show("recording.webm");
  f.$("playback").pause = () => {
    throw new Error("pause failed");
  };
  assert.throws(() => f.preview.clear(), /pause failed/);
  assert.equal(f.$("playback").src, undefined);
  assert.equal(f.$("audio-result").hidden, true);
  assert.deepEqual(f.revoked, ["blob:1"]);
  f.preview.update();
  assert.equal(f.enabled.get("decode-waveform"), false);
});
