/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides encoded audio chunk collection and recording result assembly.
 *
 * Native recording data arrives incrementally as Blob objects. The buffer tracks accepted bytes,
 * enforces the configured size limit without truncating encoded data and assembles the completed
 * recording using the MIME type reported by the actual chunks when available.
 *
 * The buffer does not control native recording or media stream acquisition. The recording
 * controller determines when data is accepted, finalized or discarded.
 */

import { audioFileExtension } from "./audio-format.js";
import { MediaError } from "../shared/media-error.js";
import type { AudioRecording } from "./audio-recorder.js";

/** Metadata supplied by the controller when native recording has finished. */
interface RecordingMetadata {
  durationMs: number;
  reason: AudioRecording["reason"];
  mimeType: string;
  audioBitsPerSecond?: number;
}

/**
 * Collects encoded chunks for one session and assembles its immutable recording result.
 *
 * The controller determines when to accept chunks, how to measure active duration and
 * when to finalize or discard data. No native recorder or media stream is owned here.
 *
 * @param maxBytes - Optional maximum number of encoded bytes accepted by the buffer.
 * @param fileName - Optional file name used when assembling the completed recording.
 * @returns Independent buffer for a single recording session.
 */
export function createAudioRecordingBuffer(maxBytes?: number, fileName?: string) {
  const chunks: Blob[] = [];
  let bytes = 0;

  return {
    /** Number of accepted encoded bytes, excluding data still buffered by the browser. */
    get bytes() {
      return bytes;
    },

    /**
     * Accepts an encoded chunk while enforcing the configured byte limit.
     *
     * Empty chunks are ignored. A chunk that would exceed the limit is rejected in its
     * entirety so the encoded data is never truncated.
     *
     * @param chunk - Encoded data delivered by the native recorder.
     * @returns Whether a nonempty chunk was accepted.
     * @throws {MediaError} If accepting the chunk would exceed the byte limit.
     */
    append(chunk: Blob): boolean {
      if (!chunk.size) return false;
      if (maxBytes !== undefined && bytes + chunk.size > maxBytes) throw new MediaError(
        "limit-exceeded", "Recording exceeded its byte limit.", undefined, "audio-recording-runtime"
      );
      bytes += chunk.size;
      chunks.push(chunk);
      return true;
    },

    /**
     * Assembles the completed recording as a Blob and File with immutable result metadata.
     *
     * The MIME type of the first typed chunk takes precedence over the configured native type.
     * Empty recordings and recordings exceeding the configured byte limit are rejected.
     *
     * @param metadata - Duration, termination reason and native encoding metadata.
     * @returns Completed audio recording result.
     * @throws {MediaError} If the assembled recording is empty or exceeds the byte limit.
     */
    finalize(metadata: RecordingMetadata): AudioRecording {
      // Prefer the actual chunk type over the native recorder's configured format.
      const mimeType = chunks.find((chunk) => chunk.type)?.type || metadata.mimeType || "";
      const blob = new Blob(chunks, { type: mimeType });
      if (!blob.size) throw new MediaError(
        "empty-recording", "Recording produced no audio data.", undefined, "audio-recording-finalize"
      );
      if (maxBytes !== undefined && blob.size > maxBytes) throw new MediaError(
        "limit-exceeded", "Recording exceeded its byte limit.", undefined, "audio-recording-finalize"
      );
      const file = new File([blob], fileName ?? `recording.${audioFileExtension(blob.type)}`, { type: blob.type });
      return Object.freeze({
        blob,
        file,
        durationMs: metadata.durationMs,
        mimeType: blob.type,
        size: blob.size,
        ...(metadata.audioBitsPerSecond ? { audioBitsPerSecond: metadata.audioBitsPerSecond } : {}),
        reason: metadata.reason
      });
    },

    /** Releases accumulated chunks without affecting previously finalized Blob/File results. */
    clear(): void {
      chunks.length = 0;
      bytes = 0;
    }
  };
}
