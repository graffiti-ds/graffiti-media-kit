/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests coordination between playground actions, controls and application lifecycle. Controlled
 * operations expose synchronous user-interaction requirements, stale-result suppression and cleanup
 * across page lifecycle transitions.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { deferred } from "./helpers/async.mjs";
import { createControls } from "../../../playground/scripts/app/controls.js";
import { createActions } from "../../../playground/scripts/app/actions.js";
import { createLifecycle } from "../../../playground/scripts/app/lifecycle.js";

/**
 * Constructs the control coordinator with independently mutable probe and cleanup state. Element
 * doubles expose disabled state without requiring a DOM or launching a media controller.
 */
function controlFixture() {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, Object.assign(new EventTarget(), { disabled: false }));
    return elements.get(id);
  };
  const state = { cleaning: false, probing: false, generation: 0 };
  const modules = [];
  const controls = createControls({
    $,
    set: (id, enabled) => {
      $(id).disabled = !enabled;
    },
    modules,
    isCleaning: () => state.cleaning,
    isProbing: () => state.probing
  });
  return { $, state, modules, controls };
}

// Drain action promise handlers and their final control synchronization.
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("Action restrictions preserve independent local control availability", () => {
  const { $, state, modules, controls } = controlFixture();
  controls.register("refresh");
  controls.register("start", { blockedDuringProbe: true });
  controls.register("cleanup");
  controls.register("cancel");
  let canStart = true;
  modules.push({
    update() {
      controls.set("start", canStart);
      controls.set("cancel", false);
      controls.set("configuration", true);
    }
  });
  controls.update();
  assert.equal($("start").disabled, false);
  state.probing = true;
  controls.update();
  assert.equal($("start").disabled, true);
  assert.equal($("refresh").disabled, false);
  assert.equal($("cleanup").disabled, false);
  // Direct local changes must respect the same global restrictions.
  controls.set("start", true);
  assert.equal(controls.canRun("start"), false);
  assert.equal($("start").disabled, true);
  canStart = false;
  state.probing = false;
  controls.update();
  assert.equal($("start").disabled, true);
  state.cleaning = true;
  canStart = true;
  controls.update();
  for (const id of ["refresh", "start", "cleanup", "cancel"]) assert.equal($(id).disabled, true);
  assert.equal($("configuration").disabled, false);
  state.cleaning = false;
  controls.update();
  for (const id of ["refresh", "start", "cleanup"]) assert.equal($(id).disabled, false);
  assert.equal($("cancel").disabled, true);
  assert.throws(() => controls.register("start"), /Duplicate playground action/);
});

test("Actions run within the originating click and reject blocked synthetic events", async () => {
  const { $, state, modules, controls } = controlFixture();
  const events = [];
  const errors = [];
  const pending = deferred();
  let calls = 0;
  let updates = 0;
  modules.push({
    update() {
      updates++;
    }
  });
  const action = createActions({
    $,
    controls,
    lifecycle: state,
    log: { add: (...args) => events.push(args), error: (...args) => errors.push(args) },
    report: (error) => errors.push(error)
  });
  action(
    "start",
    () => {
      calls++;
      return pending.promise;
    },
    { blockedDuringProbe: true }
  );
  action("plain", () => {
    calls++;
  });
  state.probing = true;
  controls.update();
  $("start").dispatchEvent(new Event("click"));
  assert.equal(calls, 0);
  $("plain").dispatchEvent(new Event("click"));
  assert.equal(calls, 1, "handler runs before dispatchEvent returns");
  state.cleaning = true;
  controls.update();
  $("plain").dispatchEvent(new Event("click"));
  assert.equal(calls, 1);
  state.cleaning = false;
  state.probing = false;
  controls.update();
  $("start").dispatchEvent(new Event("click"));
  assert.equal(calls, 2);
  assert.deepEqual(
    events.map((event) => event[2].action),
    ["plain", "start"]
  );
  const before = updates;
  pending.resolve();
  await settle();
  assert.ok(updates > before);
  assert.deepEqual(errors, []);
});

test("Action error reporting distinguishes current failures from obsolete operations", async () => {
  const { $, state, controls } = controlFixture();
  const reported = [];
  const logged = [];
  const stale = deferred();
  const current = deferred();
  const cleanup = deferred();
  const syncError = new Error("synchronous failure");
  const currentError = new Error("current failure");
  const cleanupError = new Error("cleanup failure");
  const action = createActions({
    $,
    controls,
    lifecycle: state,
    log: { add() {}, error: (source, error) => logged.push([source, error]) },
    report: (error) => reported.push(error)
  });
  action("stale", () => stale.promise);
  action("current", () => current.promise);
  action("cleanup", () => {
    state.generation++;
    return cleanup.promise;
  });
  action("sync", () => {
    throw syncError;
  });
  $("stale").dispatchEvent(new Event("click"));
  $("cleanup").dispatchEvent(new Event("click"));
  stale.reject(new Error("obsolete failure"));
  cleanup.reject(cleanupError);
  await settle();
  $("current").dispatchEvent(new Event("click"));
  current.reject(currentError);
  await settle();
  $("sync").dispatchEvent(new Event("click"));
  assert.deepEqual(reported, [cleanupError, currentError, syncError]);
  assert.deepEqual(
    logged,
    reported.map((error) => ["playground", error])
  );
});

test("Lifecycle invalidates operations and starts every cleanup synchronously despite failures", async () => {
  const order = [];
  const reported = [];
  const logged = [];
  const pending = deferred();
  const synchronous = new Error("synchronous cleanup failure");
  const asynchronous = new Error("asynchronous cleanup failure");
  const lifecycle = createLifecycle({
    modules: [
      {
        cleanup() {
          order.push("first");
          throw synchronous;
        }
      },
      {
        cleanup() {
          order.push("second");
          return pending.promise;
        }
      },
      {
        cleanup() {
          order.push("third");
        }
      }
    ],
    log: { add: (...args) => logged.push(args), error: (source, error) => logged.push([source, error]) },
    report: (error) => reported.push(error),
    status: (message) => order.push(message),
    updateControls: () => order.push(`controls:${lifecycle.cleaning}`)
  });
  const done = lifecycle.cleanup();
  assert.equal(lifecycle.generation, 1);
  assert.equal(lifecycle.cleaning, true);
  assert.deepEqual(order, ["controls:true", "first", "second", "third"]);
  await lifecycle.cleanup();
  assert.equal(lifecycle.generation, 1);
  pending.reject(asynchronous);
  await done;
  assert.equal(lifecycle.cleaning, false);
  assert.deepEqual(reported, [synchronous, asynchronous]);
  assert.equal(order.at(-1), "controls:false");
  assert.ok(!order.includes("Resources released."));
  assert.ok(!logged.some((event) => event[1] === "cleanup-end"));
});

test("Page lifecycle preserves passive startup, synchronous release and back-forward cache restoration", async () => {
  const page = new EventTarget();
  const order = [];
  const events = [];
  const errors = [];
  const pending = deferred();
  const devices = {
    showCapabilities: () => order.push("show"),
    startObserving: () => order.push("observe"),
    stopObserving: () => order.push("unobserve"),
    async refreshDevices() {
      order.push("refresh");
    }
  };
  const lifecycle = createLifecycle({
    modules: [
      {
        cleanup() {
          order.push("release");
          return pending.promise;
        }
      }
    ],
    log: { add: (...args) => events.push(args), error: (...args) => errors.push(args) },
    report: (error) => errors.push(error),
    status: (message) => order.push(message),
    updateControls: () => order.push("controls"),
    getDevices: () => devices
  });
  lifecycle.start(page);
  assert.deepEqual(order, ["show", "observe", "controls", "refresh"]);
  page.dispatchEvent(new Event("pageshow"));
  assert.equal(order.length, 4);
  page.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(order.slice(4), ["unobserve", "controls", "release"]);
  assert.equal(lifecycle.generation, 1);
  pending.resolve();
  await settle();
  assert.equal(lifecycle.cleaning, false);
  assert.deepEqual(order.slice(-2), ["Resources released.", "controls"]);
  page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  assert.deepEqual(order.slice(-2), ["observe", "refresh"]);
  assert.deepEqual(
    events.map((event) => event[1]),
    ["ready", "cleanup-start", "cleanup-end", "page-restored"]
  );
  assert.deepEqual(errors, []);
});
