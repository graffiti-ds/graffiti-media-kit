/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests incremental control synchronization and asynchronous device and camera updates. Deferred
 * native operations allow obsolete results and failures to arrive after cleanup or replacement.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { deferred } from "./helpers/async.mjs";
import { browser } from "../../helpers/browser.mjs";
import { getMediaCapabilities } from "../../../dist/index.js";
import { set } from "../../../playground/scripts/shared/dom.js";
import { setupCapabilities } from "../../../playground/scripts/devices/capabilities.js";
import { setupCamera } from "../../../playground/scripts/camera/camera.js";

test("Control synchronization writes disabled only when the value changes", (t) => {
  let writes = 0;
  let disabled = false;
  const element = {
    get disabled() {
      return disabled;
    },
    set disabled(value) {
      writes++;
      disabled = value;
    }
  };
  browser(t, { document: { getElementById: () => element } });
  set("control", true);
  set("control", false);
  set("control", false);
  set("control", true);
  set("control", true);
  assert.equal(writes, 2);
  assert.equal(disabled, false);
});

test("Device refresh ignores obsolete results and errors after cleanup or supersession", async (t) => {
  const { devices } = browser(t, {
    Option: class {
      constructor(text, value) {
        this.text = text;
        this.value = value;
      }
    }
  });
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        value: "",
        textContent: "",
        options: [],
        replaceChildren(...options) {
          this.options = options;
        },
        append(option) {
          this.options.push(option);
        }
      });
    return elements.get(id);
  };
  const app = {
    $,
    caps: getMediaCapabilities(),
    generation: 0,
    action() {},
    report() {},
    log: { permissions() {}, add() {} }
  };
  const module = setupCapabilities(app);
  const operations = [];
  devices.enumerateDevices = () => {
    const operation = deferred();
    operations.push(operation);
    return operation.promise;
  };
  const refresh = async () => {
    const result = module.refreshDevices();
    // Permission inspection settles in microtasks before enumeration begins.
    await Promise.resolve();
    await Promise.resolve();
    return { result, operation: operations.at(-1) };
  };
  const old = await refresh();
  app.generation++;
  old.operation.resolve([{ kind: "audioinput", deviceId: "obsolete" }]);
  await old.result;
  assert.deepEqual($("mic-device").options, []);

  const failing = await refresh();
  const current = await refresh();
  failing.operation.reject(new Error("obsolete failure"));
  await failing.result;
  current.operation.resolve([{ kind: "audioinput", deviceId: "current" }]);
  await current.result;
  assert.deepEqual(
    $("mic-device").options.map((option) => option.value),
    ["", "current"]
  );

  const failure = await refresh();
  failure.operation.reject(new Error("current failure"));
  await assert.rejects(failure.result, (error) => error.operation === "device-enumeration");
});

test("Camera ignores playback and capture failures from a replaced stream", async () => {
  const elements = new Map();
  const actions = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, Object.assign(new EventTarget(), { value: "", readyState: 2 }));
    return elements.get(id);
  };
  const first = {};
  const second = {};
  const playback = deferred();
  const capture = deferred();
  let refreshes = 0;
  const camera = {
    stream: first,
    state: "active",
    subscribe() {},
    async start() {
      return first;
    },
    captureStill() {
      return capture.promise;
    }
  };
  $("preview").play = () => playback.promise;
  const app = {
    $,
    camera,
    generation: 0,
    action: (id, fn) => actions.set(id, fn),
    updateControls() {},
    set() {},
    stateEvent() {},
    devices: {
      refreshDevices() {
        refreshes++;
      }
    }
  };
  setupCamera(app);
  const start = actions.get("camera-start")();
  await Promise.resolve();
  const photo = actions.get("camera-photo")();
  camera.stream = second;
  playback.reject(new Error("obsolete playback"));
  capture.reject(new Error("obsolete capture"));
  await Promise.all([start, photo]);
  assert.equal(refreshes, 0);
});
