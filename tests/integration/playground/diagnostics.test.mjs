/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests diagnostic history management, privacy protection and snapshot isolation.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createDiagnostics } from "../../../playground/scripts/diagnostics/diagnostic-log.js";
import { fileActions } from "../../../playground/scripts/files/file-actions.js";

// Marker used to detect accidental retention of sensitive data.
const secret = "PRIVATE-DO-NOT-EXPORT";

test("Diagnostic history is bounded, ordered and reports omitted events", () => {
  let now = 100;
  const log = createDiagnostics({ capacity: 3, clock: () => now });

  // Exceed the configured capacity using a deterministic clock.
  for (let i = 0; i < 5; i++) {
    now += 10;
    log.add("devices", "enumerated", { count: i });
  }

  const report = log.snapshot();

  assert.equal(report.omitted, 2);
  assert.deepEqual(
    report.events.map((e) => e.sequence),
    [3, 4, 5]
  );
  assert.deepEqual(
    report.events.map((e) => e.elapsedMs),
    [30, 40, 50]
  );
  assert.deepEqual(
    report.events.map((e) => e.details.count),
    [2, 3, 4]
  );
});

test("Clear removes events and resets time while retaining capability and permission snapshots", () => {
  let now = 5;
  const log = createDiagnostics({ clock: () => now });

  log.capabilities({ browser: true, secureContext: true, nativeCameraPicker: "unknown" });
  log.permissions("granted", "prompt");

  now = 50;
  log.clear();

  assert.equal(log.snapshot().events.length, 0);
  assert.equal(log.snapshot().omitted, 0);
  assert.equal(log.snapshot().capabilities.browser, true);
  assert.deepEqual(log.snapshot().permissions, { camera: "granted", microphone: "prompt" });

  // Verify that subsequent events use a fresh time origin and sequence counter.
  now = 52;
  log.add("playground", "ready");

  assert.equal(log.snapshot().events[0].elapsedMs, 2);
  assert.equal(log.snapshot().events[0].sequence, 1);
});

test("Diagnostics project only known capability flags and format candidates", () => {
  const log = createDiagnostics();

  // Mix recognized capability values with invalid and potentially sensitive data.
  log.capabilities({
    browser: true,
    localSpeech: secret,
    nativeCameraPicker: "unknown",
    audioMimeTypes: [secret, "audio/mp4"],
    deviceId: secret,
    userAgent: secret
  });

  log.permissions(secret, "denied");

  const report = log.snapshot();

  assert.equal(report.capabilities.browser, true);
  assert.equal(report.capabilities.localSpeech, "unknown");
  assert.equal(report.capabilities.nativeCameraPicker, "unknown");
  assert.deepEqual(report.capabilities.audioMimeTypes, ["audio/mp4"]);
  assert.deepEqual(report.permissions, { camera: "unknown", microphone: "denied" });
  assert.ok(!JSON.stringify(report).includes(secret));
});

test("Native errors, media payloads, names, transcripts and arbitrary strings are never retained", () => {
  const log = createDiagnostics();

  // Inject sensitive values into representative native and application event payloads.
  const poison = { transcript: secret, fileName: secret, deviceId: secret, message: secret, stack: secret };

  log.controller("speech", { type: "result", result: poison, finalizedTranscript: secret });
  log.controller("speech", {
    type: "terminated",
    termination: {
      reason: "error",
      restarts: 2,
      result: poison,
      error: { code: "network-error", cause: poison, message: secret }
    }
  });

  log.controller("record", {
    type: "recording",
    recording: { size: 15, durationMs: 120.7, reason: "stopped", mimeType: secret, blob: poison, file: poison }
  });

  log.error("camera", { code: secret, message: secret, cause: poison });
  log.add("files", "received", { source: secret, count: 1, files: [poison] });
  log.add("playground", "action", { action: secret });
  log.add(secret, "ready");
  log.add("speech", secret, poison);

  const report = log.snapshot();

  // Retain only permitted diagnostic metadata, never the original payloads.
  assert.equal(report.events.length, 5);
  assert.deepEqual(report.events[0].details, { reason: "error", restarts: 2, code: "network-error" });
  assert.deepEqual(report.events[1].details, { bytes: 15, durationMs: 121, format: "unknown", reason: "stopped" });
  assert.deepEqual(report.events[2].details, { code: "unexpected" });
  assert.ok(!JSON.stringify(report).includes(secret));
});

test("High-frequency measurements and transcript updates do not fill diagnostic history", () => {
  const log = createDiagnostics();

  log.controller("record", { type: "state", state: "active" });

  // Simulate frequent measurements and recognition updates between lifecycle events.
  for (let i = 0; i < 2000; i++) {
    log.controller("monitor", { type: "level", level: { rms: 0.1 } });
    log.controller("record", { type: "progress", bytes: i });
    log.controller("speech", { type: "result", result: { finalTranscript: secret } });
  }

  log.controller("speech", { type: "restart", attempt: 1, delayMs: 250 });
  log.controller("speech", { type: "speech-start" });
  log.controller("monitor", { type: "context-state", state: "interrupted" });

  assert.deepEqual(
    log.snapshot().events.map((e) => e.type),
    ["state", "restart", "speech-start", "context-state"]
  );
  assert.equal(log.snapshot().omitted, 0);
});

test("Snapshots are detached from internal history and input objects", () => {
  const log = createDiagnostics();
  const detail = { count: 2 };

  log.add("files", "received", { ...detail, source: "Clipboard" });

  detail.count = 5;

  // Mutating an exported snapshot must not affect the retained diagnostic history.
  const snapshot = log.snapshot();
  snapshot.events[0].details.count = 999;
  snapshot.events.length = 0;

  assert.equal(log.snapshot().events[0].details.count, 2);

  // Reject invalid diagnostic history capacities.
  for (const capacity of [0, -1, 1.5, 1001, Infinity]) assert.throws(() => createDiagnostics({ capacity }), RangeError);
});

test("Runtime error diagnostics retain only allowlisted operation identifiers and error codes", () => {
  const log = createDiagnostics();
  log.error("monitor", { code: "audio-context-unavailable", operation: "audio-context-resume", cause: secret });
  log.error("monitor", { code: "processing-stalled", operation: secret, message: secret });
  log.controller("speech", {
    type: "terminated",
    termination: { reason: "error", restarts: 0, error: { code: "service-unavailable", operation: "speech-runtime" } }
  });
  const snapshot = log.snapshot();
  assert.deepEqual(
    snapshot.events.map((event) => event.details),
    [
      { code: "audio-context-unavailable", operation: "audio-context-resume" },
      { code: "processing-stalled" },
      { reason: "error", restarts: 0, code: "service-unavailable", operation: "speech-runtime" }
    ]
  );
  assert.ok(!JSON.stringify(snapshot).includes(secret));
});

test("Runtime and health events retain only recognized diagnostic fields", () => {
  const log = createDiagnostics();
  log.add("runtime", "probe", {
    kind: "audio",
    result: {
      status: "interrupted",
      operation: "audio-context-resume",
      details: { deviceId: secret },
      error: { code: "timeout", message: secret, cause: secret }
    }
  });
  log.add("camera", "health", { status: "interrupted", reason: "track-muted", deviceId: secret });
  log.add("speech", "health", { status: secret, reason: secret });
  log.add("runtime", "probe", { kind: secret, result: { status: secret, operation: secret, error: { code: secret } } });
  const snapshot = log.snapshot();
  assert.deepEqual(
    snapshot.events.map((event) => event.details),
    [
      { kind: "audio", status: "interrupted", operation: "audio-context-resume", code: "timeout" },
      { status: "interrupted", reason: "track-muted" },
      { status: "unknown" },
      { kind: "unknown", status: "unknown", operation: "unknown", code: "unexpected" }
    ]
  );
  assert.ok(!JSON.stringify(snapshot).includes(secret));
});

test("All picker actions and acquisition sources survive diagnostic sanitization", () => {
  const log = createDiagnostics();
  for (const { id, source } of Object.values(fileActions)) {
    log.add("playground", "action", { action: id, secret });
    log.add("files", "received", { source, count: 1, fileName: secret });
  }
  const events = log.snapshot().events;
  assert.deepEqual(
    events.map((event) => event.details),
    [
      { action: "attachments" },
      { source: "Native attachments", count: 1 },
      { action: "files" },
      { source: "File picker", count: 1 },
      { action: "media" },
      { source: "Media picker", count: 1 },
      { action: "native-photo" },
      { source: "Native camera", count: 1 }
    ]
  );
  assert.ok(!JSON.stringify(events).includes(secret));
});

test("Malformed diagnostic payloads cannot bypass primitive field projection", () => {
  const log = createDiagnostics();
  log.capabilities({ fileInput: "private flag", audioMimeTypes: "audio/webm" });
  log.add("files", "received", null);
  log.add("runtime", "probe", { kind: "audio", result: false });
  log.error("camera", null);
  log.controller("speech", null);
  log.add("files", "received", { source: ["Native attachments"], count: "5" });
  const report = log.snapshot();
  assert.equal(report.capabilities.fileInput, "unknown");
  assert.deepEqual(report.capabilities.audioMimeTypes, []);
  assert.deepEqual(
    report.events.filter((event) => event.type === "received").map((event) => event.details),
    [
      { source: "unknown", count: 0 },
      { source: "unknown", count: 0 }
    ]
  );
  assert.deepEqual(report.events.find((event) => event.type === "probe").details, {
    kind: "audio",
    status: "unknown",
    operation: "unknown"
  });
  assert.deepEqual(report.events.find((event) => event.type === "error").details, { code: "unexpected" });
  assert.ok(!JSON.stringify(report).includes("private flag"));
});
