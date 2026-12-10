/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests shared lifecycle, session and cleanup infrastructure independently of native media. Covers
 * notification ordering, reentrant transitions, stale session invalidation, cancellation reasons
 * and ordered cleanup failures.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createLifecycle } from "../../../dist/internal/lifecycle.js";
import { createSessionSlot, abortSessionOperations } from "../../../dist/internal/session.js";
import { attemptCleanup } from "../../../dist/internal/resources.js";
import { events } from "../../../dist/internal/events.js";
import { healthObserver } from "../../../dist/internal/health.js";
import { MediaError } from "../../../dist/index.js";

test("Shared lifecycle stages health before state notifications and refreshes independently", () => {
  const health = healthObserver();
  const log = [];
  let muted = false;
  const lifecycle = createLifecycle(
    (state) => log.push(["state", state, lifecycle.state, health.snapshot.status]),
    (state) => health.stage(state === "active" ? (muted ? "interrupted" : "healthy") : "unknown")
  );
  health.subscribe((snapshot) => log.push(["health", snapshot.status]));
  assert.equal(lifecycle.state, "idle");
  lifecycle.setState("starting");
  lifecycle.setState("active");
  lifecycle.refreshHealth();
  muted = true;
  lifecycle.refreshHealth();
  lifecycle.setState("idle");
  assert.deepEqual(log, [
    ["state", "starting", "starting", "unknown"],
    ["state", "active", "active", "healthy"],
    ["health", "healthy"],
    ["health", "interrupted"],
    ["state", "idle", "idle", "unknown"],
    ["health", "unknown"]
  ]);
});

test("Shared lifecycle suppresses obsolete staged health during reentrant transitions", () => {
  const health = healthObserver();
  const bus = events();
  const log = [];
  const lifecycle = createLifecycle(bus.emit, (state) => health.stage(state === "active" ? "healthy" : "unknown"));
  bus.subscribe((state) => {
    log.push(["state", state]);
    if (state === "active") {
      assert.equal(health.snapshot.status, "healthy");
      lifecycle.setState("idle");
    }
  });
  health.subscribe((snapshot) => log.push(["health", snapshot.status]));
  lifecycle.setState("active");
  assert.equal(lifecycle.state, "idle");
  assert.deepEqual(log, [
    ["state", "active"],
    ["health", "unknown"],
    ["state", "idle"]
  ]);
});

test("Shared lifecycle forwards the original transition error to the domain health policy", () => {
  const failure = new MediaError("timeout", "test deadline");
  const log = [];
  const lifecycle = createLifecycle(
    (state) => log.push(state),
    (state, error) => {
      assert.equal(state, "idle");
      assert.equal(error, failure);
      return () => log.push(error);
    }
  );
  lifecycle.setState("idle", failure);
  assert.deepEqual(log, ["idle", failure]);
});

test("Shared session slots invalidate terminal work after a replacement has already ended", () => {
  const slot = createSessionSlot();
  const other = createSessionSlot();
  const original = {};
  const replacement = {};
  assert.equal(slot.current, undefined);
  assert.equal(slot.generation, 0);
  assert.ok(slot.isVacant(0));
  slot.attach(original);
  const oldGeneration = slot.generation;
  assert.equal(slot.current, original);
  assert.equal(slot.isVacant(oldGeneration), false);
  slot.detach();
  assert.ok(slot.isVacant(oldGeneration));
  slot.attach(replacement);
  assert.notEqual(slot.generation, oldGeneration);
  assert.equal(slot.current, replacement);
  slot.detach();
  slot.detach();
  assert.equal(slot.isVacant(oldGeneration), false);
  assert.ok(slot.isVacant(slot.generation));
  assert.ok(other.isVacant(0));
});

test("Shared session cancellation detaches external forwarding before abort and preserves the reason", () => {
  const log = [];
  const external = new AbortController();
  const abort = new AbortController();
  const forward = () => log.push("unexpected forward");
  external.signal.addEventListener("abort", forward);
  const session = {
    abort,
    detachAbort() {
      log.push("detach");
      external.signal.removeEventListener("abort", forward);
      assert.equal(abort.signal.aborted, false);
    }
  };
  const error = new MediaError("timeout", "test deadline");
  abort.signal.addEventListener("abort", () => {
    log.push("abort");
    external.abort();
  });
  abortSessionOperations(session, error);
  abortSessionOperations(session);
  abortSessionOperations(undefined);
  assert.equal(abort.signal.reason, error);
  assert.equal(session.detachAbort, undefined);
  assert.deepEqual(log, ["detach", "abort"]);
});

test("Shared cleanup attempts retain original failure order and support best-effort release", () => {
  const failures = [];
  const first = new Error("first failure");
  const second = new Error("second failure");
  const log = [];
  const collect = (error) => failures.push(error);
  attemptCleanup(() => {
    throw first;
  }, collect);
  attemptCleanup(() => log.push("released"), collect);
  attemptCleanup(() => {
    throw second;
  }, collect);
  attemptCleanup(() => {
    throw new Error("intentionally ignored");
  });
  attemptCleanup(() => log.push("last release"));
  assert.deepEqual(failures, [first, second]);
  assert.deepEqual(log, ["released", "last release"]);
});
