/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides native MediaRecorder initialization and resource management for audio recording.
 *
 * Recording candidates are attempted in preference order. Fallback is restricted to synchronous
 * format-support failures before recording begins; permission failures and runtime failures do
 * not trigger another recording attempt.
 *
 * The encoder forwards events only from the currently selected native recorder and invalidates
 * its listeners during release. Media stream ownership, recording duration, encoded data and
 * session deadlines remain the responsibility of the recording controller.
 */

import { MediaError } from "../shared/media-error.js";
import { cancelled, deferred, invalidState } from "../internal/async.js";
import { attemptCleanup } from "../internal/resources.js";

/** Default and maximum requested native chunk intervals, in milliseconds. */
const DEFAULT_RECORDING_TIMESLICE_MS = 250;
const MAX_RECORDING_TIMESLICE_MS = 1_000;

/** Native encoding preferences, independent of recording session policy. */
interface EncoderOptions {
  audioBitsPerSecond?: number;
  timesliceMs?: number;
}

/** Callbacks forwarded only from the currently selected native recorder. */
interface EncoderEvents {
  data(chunk: Blob): void;
  stop(): void;
  error(event: Event): void;
}

/**
 * Owns the native recorder and its listeners for one logical recording session.
 *
 * Candidate probing and stream ownership remain outside this module. The controller
 * also owns startup/finalization deadlines and decides how to handle native events.
 *
 * @returns Single-session encoder with native startup and release operations.
 */
export function createAudioEncoder() {
  let recorder: MediaRecorder | undefined;
  let detach: (() => unknown[]) | undefined;
  let released = false;

  /** Detaches a candidate before abandoning it, even if a listener removal fails. */
  function detachCandidate(): unknown[] {
    const remove = detach;
    detach = undefined;
    recorder = undefined;
    return remove?.() ?? [];
  }

  return {
    /**
     * Returns the currently selected native recorder, if one has been initialized.
     *
     * The controller can use it to inspect native state and request pause, resume or stop.
     */
    get recorder() {
      return recorder;
    },

    /**
     * Tries eligible candidates in preference order and returns native start confirmation.
     *
     * Only synchronous NotSupportedError failures while inactive permit fallback.
     * The selected recorder is tracked before start, so early events can trigger cleanup.
     *
     * @param stream - Media stream whose audio tracks are recorded.
     * @param candidates - Ordered MIME preferences; undefined requests the browser default.
     * @param options - Native bitrate and chunk interval preferences.
     * @param events - Callbacks for data, stop and error events from the selected recorder.
     * @returns Promise resolving when the selected native recorder emits its start event.
     */
    start(
      stream: MediaStream,
      candidates: readonly (string | undefined)[],
      options: EncoderOptions,
      events: EncoderEvents
    ): Promise<void> {
      if (released || recorder) throw invalidState();
      let lastFailure: unknown;

      for (const mimeType of candidates) {
        let candidate: MediaRecorder | undefined;
        try {
          candidate = new MediaRecorder(stream, {
            ...(mimeType ? { mimeType } : {}),
            ...(options.audioBitsPerSecond !== undefined ? { audioBitsPerSecond: options.audioBitsPerSecond } : {})
          });
          const native = (recorder = candidate);
          const confirmation = deferred<void>();
          const current = () => recorder === native && !released;
          const start = () => {
            if (current()) confirmation.resolve();
          };
          const data = (event: BlobEvent) => {
            if (current()) events.data(event.data);
          };
          const stop = () => {
            if (current()) events.stop();
          };
          const error = (event: Event) => {
            if (current()) events.error(event);
          };

          // Register removal before listener setup, so partial initialization is releasable.
          detach = () => {
            const failures: unknown[] = [];
            const remove = (operation: () => void) => attemptCleanup(operation, (failure) => failures.push(failure));
            remove(() => native.removeEventListener("start", start));
            remove(() => native.removeEventListener("dataavailable", data));
            remove(() => native.removeEventListener("stop", stop));
            remove(() => native.removeEventListener("error", error));
            confirmation.reject(cancelled());
            return failures;
          };

          native.addEventListener("start", start);
          native.addEventListener("dataavailable", data);
          native.addEventListener("stop", stop);
          native.addEventListener("error", error);
          native.start(
            Math.max(1, Math.min(options.timesliceMs ?? DEFAULT_RECORDING_TIMESLICE_MS, MAX_RECORDING_TIMESLICE_MS))
          );
          return confirmation.promise;
        } catch (failure) {
          // Permission failures and errors after recording starts must not cause retries.
          if (
            released ||
            (failure as { name?: string })?.name !== "NotSupportedError" ||
            (candidate && candidate.state !== "inactive")
          )
            throw failure;

          lastFailure = failure;
          const failures = detachCandidate();
          if (failures.length)
            throw new MediaError(
              "service-unavailable",
              "Recorder listeners could not be released.",
              new AggregateError(failures),
              "audio-recording-release"
            );
        }
      }

      throw new MediaError(
        "format-unsupported",
        "No recording format could be started.",
        lastFailure,
        "audio-recording-start"
      );
    },

    /**
     * Permanently detaches listeners and stops an active recorder, collecting all failures.
     * Does not release media tracks, which belong to the controller or its caller.
     *
     * @returns Original failures encountered while detaching listeners or stopping recording.
     */
    release(): unknown[] {
      if (released) return [];
      released = true;
      const native = recorder;
      const failures = detachCandidate();
      if (native && native.state !== "inactive") {
        attemptCleanup(
          () => native.stop(),
          (failure) => failures.push(failure)
        );
      }
      return failures;
    }
  };
}
