/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides a native speech recognition adapter for one browser recognition instance.
 *
 * The adapter configures processing mode and recognition preferences, translates native error and
 * activity events, and manages the event listeners associated with the instance. Releasing the
 * adapter invalidates callbacks before removing listeners or optionally aborting recognition.
 *
 * Logical session state, language availability checks, automatic restart decisions and accumulated
 * recognition results are managed by the caller.
 */

import { MediaError } from "../shared/media-error.js";
import type { MediaOperation } from "../shared/media-runtime.js";
import { invalidState } from "../internal/async.js";
import { attemptCleanup } from "../internal/resources.js";
import type { NativeSpeech, NativeSpeechEvent } from "./speech-api.js";
import type { SpeechActivityEventType, SpeechRecognitionOptions } from "./speech-recognizer.js";
import { configureSpeechProcessing } from "./speech-policy.js";

/**
 * Converts a native speech recognition error event into the library's common error model.
 *
 * Native error identifiers are mapped to application-facing error categories so consumers can
 * distinguish permission failures, device problems, unavailable languages, missing speech,
 * network failures and unexpected native aborts. Explicit cancellation is handled separately.
 *
 * The original native event is preserved as the error cause for diagnostic purposes.
 *
 * @param event - Native speech recognition error event.
 * @param operation - Recognition operation active when the error occurred.
 * @returns Normalized speech recognition error.
 */
export function recognitionError(event: Event, operation: MediaOperation): MediaError {
  const native = event as Event & { error?: string; message?: string };
  const code = native.error;

  return new MediaError(
    code === "not-allowed" || code === "service-not-allowed"
      ? "permission-denied"
      : code === "audio-capture"
        ? "device-unavailable"
        : code === "language-not-supported"
          ? "language-unavailable"
          : code === "no-speech"
            ? "no-speech"
            : code === "network"
              ? "network-error"
              : code === "aborted"
                ? "service-unavailable"
                : "unexpected",
    native.message || code || "Speech recognition failed.",
    event,
    operation
  );
}

/**
 * Maps native Web Speech API activity event names to the library's event naming convention.
 *
 * Activity notifications are forwarded without changing the recognition controller's lifecycle.
 */
const ACTIVITY_EVENTS = {
  audiostart: "audio-start",
  audioend: "audio-end",
  soundstart: "sound-start",
  soundend: "sound-end",
  speechstart: "speech-start",
  speechend: "speech-end",
  nomatch: "no-match"
} as const;

/** Event handlers for the lifetime of a single native recognition instance. */
interface SpeechEngineEvents {
  started(): void;
  received(event: NativeSpeechEvent): void;
  ended(): void;
  failed(event: Event): void;
  activity(type: SpeechActivityEventType): void;
}

/**
 * Wraps an allocated native recognizer without starting recognition or installing languages.
 * The wrapper is single-use; releasing it invalidates all callbacks, including callbacks already
 * captured by the browser before listener removal.
 *
 * @param native - Native recognition instance owned by this engine.
 * @returns Single-use engine for configuration, startup, stopping and release.
 */
export function createSpeechEngine(native: NativeSpeech) {
  const listeners: [string, EventListener][] = [];
  let released = false;
  let started = false;

  return {
    /** Native instance used for passive processing capability inspection before startup. */
    native,

    /**
     * Applies the selected processing mode before configuring other recognition preferences.
     * Required local processing must be accepted by every replacement native instance.
     *
     * @param local - Whether recognition must be performed on the device.
     */
    configureProcessing(local: boolean) {
      if (released || started) throw invalidState();
      configureSpeechProcessing(native, local);
    },

    /**
     * Configures recognition settings and registers callbacks before native startup.
     *
     * Registering listeners first allows the controller to observe early native events.
     * This operation can be invoked only once for a given engine.
     *
     * @param lang - Canonical recognition language tag.
     * @param options - Continuous recognition, provisional results and quality preferences.
     * @param callbacks - Controller handlers for the lifetime of the native instance.
     */
    start(
      lang: string,
      options: Pick<SpeechRecognitionOptions, "continuous" | "interimResults" | "quality">,
      callbacks: SpeechEngineEvents
    ) {
      if (released || started) throw invalidState();
      started = true;

      native.lang = lang;
      native.continuous = options.continuous ?? true;
      native.interimResults = options.interimResults ?? true;
      native.maxAlternatives = 1;
      if ("quality" in native) native.quality = options.quality ?? "dictation";

      // Guard even captured callbacks after release, not just registered listeners.
      const listen = (name: string, callback: EventListener) => {
        const listener: EventListener = (event) => {
          if (!released) callback(event);
        };
        // Track the listener before registration in case native initialization fails partway.
        listeners.push([name, listener]);
        native.addEventListener(name, listener);
      };

      listen("start", callbacks.started);
      listen("result", (event) => callbacks.received(event as NativeSpeechEvent));
      listen("end", callbacks.ended);
      listen("error", callbacks.failed);
      for (const [name, type] of Object.entries(ACTIVITY_EVENTS)) listen(name, () => callbacks.activity(type));

      native.start();
    },

    /** Requests graceful native termination, allowing final recognition results. */
    stop() {
      if (!released) native.stop();
    },

    /**
     * Invalidates callbacks before detaching listeners and optionally aborting recognition.
     * Cleanup is idempotent and best-effort so a native cleanup failure cannot strand logical
     * session promises or prevent the remaining listeners from being removed.
     *
     * @param abort - Whether to explicitly abort the native recognition instance.
     */
    release(abort: boolean) {
      if (released) return;
      released = true;

      for (const [name, listener] of listeners.splice(0)) {
        attemptCleanup(() => native.removeEventListener(name, listener));
      }

      // Recognition may already have ended; abort remains best-effort.
      if (abort) attemptCleanup(() => native.abort());
    }
  };
}
