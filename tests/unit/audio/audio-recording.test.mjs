/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests recording buffer accumulation independently of native encoding, including empty chunks,
 * MIME metadata, ordering and atomic rejection of chunks exceeding the configured size limit.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioRecordingBuffer } from "../../../dist/audio/audio-recording.js";

const metadata = { durationMs: 42, reason: "stopped", mimeType: "audio/webm", audioBitsPerSecond: 96000 };

test("Recording buffer ignores empty chunks and preserves actual encoded format and ordering", async () => {
  const buffer = createAudioRecordingBuffer(5);
  assert.equal(buffer.append(new Blob([], { type: "audio/wav" })), false);
  assert.equal(buffer.bytes, 0);
  assert.equal(buffer.append(new Blob(["ab"])), true);
  assert.equal(buffer.append(new Blob(["cde"], { type: "audio/ogg;codecs=opus" })), true);
  const recording = buffer.finalize(metadata);
  assert.equal(buffer.bytes, 5);
  assert.equal(recording.size, 5);
  assert.equal(recording.mimeType, "audio/ogg;codecs=opus");
  assert.equal(recording.file.name, "recording.ogg");
  assert.equal(recording.file.type, recording.blob.type);
  assert.equal(recording.audioBitsPerSecond, 96000);
  assert.equal(recording.durationMs, 42);
  assert.equal(recording.reason, "stopped");
  assert.ok(Object.isFrozen(recording));
  buffer.clear();
  buffer.clear();
  assert.equal(buffer.bytes, 0);
  assert.equal(await recording.blob.text(), "abcde");
  assert.equal(await recording.file.text(), "abcde");
  assert.throws(() => buffer.finalize(metadata), { code: "empty-recording", operation: "audio-recording-finalize" });
});

test("Recording buffer rejects an overflowing chunk without retaining partial data", async () => {
  const buffer = createAudioRecordingBuffer(4, "voice-note");
  buffer.append(new Blob(["123"]));
  assert.throws(() => buffer.append(new Blob(["45"])), { code: "limit-exceeded", operation: "audio-recording-runtime" });
  assert.equal(buffer.bytes, 3);
  buffer.append(new Blob(["4"]));
  const result = buffer.finalize({ durationMs: 7, reason: "duration-limit", mimeType: "audio/mp4" });
  assert.equal(result.file.name, "voice-note");
  assert.equal(result.mimeType, "audio/mp4");
  assert.equal(result.reason, "duration-limit");
  assert.equal(Object.hasOwn(result, "audioBitsPerSecond"), false);
  assert.equal(await result.blob.text(), "1234");
});

test("Recording buffer supports absent MIME metadata and an unlimited size", () => {
  const buffer = createAudioRecordingBuffer();
  buffer.append(new Blob(["bytes"]));
  const result = buffer.finalize({ durationMs: 0, reason: "stream-ended", mimeType: "", audioBitsPerSecond: 0 });
  assert.equal(result.mimeType, "");
  assert.equal(result.file.name, "recording.bin");
  assert.equal(Object.hasOwn(result, "audioBitsPerSecond"), false);
});
