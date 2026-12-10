/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides structural TypeScript definitions for the native Web Speech Recognition API.
 *
 * Speech recognition is not consistently represented in TypeScript's DOM declarations,
 * particularly for experimental features such as on-device recognition, language
 * availability inspection and language pack installation.
 *
 * These definitions describe only the native API members required by the library,
 * avoiding additional type dependencies and global declaration modifications.
 *
 * Both the standard SpeechRecognition constructor and its vendor-prefixed WebKit
 * alternative are supported. Native capabilities are resolved at runtime, allowing
 * this module to be imported safely outside browser environments.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import type { MediaOperation } from "../shared/media-runtime.js";
import type { SpeechRecognitionQuality, SpeechLanguageAvailability } from "./speech-languages.js";

/**
 * Language availability states returned by the native speech recognition API.
 *
 * The library-specific "unknown" state is excluded because it represents situations
 * where native availability information cannot be determined.
 */
type NativeAvailability = Exclude<SpeechLanguageAvailability, "unknown">;

/**
 * Native options for inspecting language availability and installing recognition resources.
 */
export interface NativeSpeechOptions {
  /** Language tags identifying the requested recognition languages. */
  langs: string[];

  /** Whether speech recognition must be performed locally on the device. */
  processLocally: boolean;

  /** Optional recognition quality preference supported by experimental implementations. */
  quality?: SpeechRecognitionQuality;
}

/**
 * Represents an individual native speech recognition result.
 *
 * A result contains one or more recognition alternatives, ordered by the browser's
 * estimated likelihood. Interim results may change as recognition progresses,
 * whereas final results represent completed recognition segments.
 */
export interface NativeSpeechResult {
  /** Whether the recognition result has been finalized. */
  isFinal: boolean;

  /** Number of recognition alternatives contained in this result. */
  length: number;

  /**
   * Recognition alternative accessible by its numerical index.
   *
   * Each alternative contains the recognized transcript and a confidence score
   * reported by the recognition engine.
   */
  [index: number]: { transcript: string; confidence: number };
}

/**
 * Native speech recognition event containing interim and finalized results.
 *
 * The result index identifies the first changed result, allowing consumers to
 * process incremental updates without repeatedly processing unchanged results.
 */
export interface NativeSpeechEvent extends Event {
  /** Lowest index in the result collection that has changed. */
  resultIndex: number;

  /** Indexed collection of recognition results associated with the event. */
  results: ArrayLike<NativeSpeechResult>;
}

/**
 * Structural representation of a native speech recognition instance.
 *
 * Extending EventTarget allows controllers to register native recognition lifecycle,
 * activity, result and error event listeners using standard browser event handling.
 *
 * Experimental configuration properties are optional because their availability
 * varies between browser implementations.
 */
export interface NativeSpeech extends EventTarget {
  /** Language tag identifying the language to recognize. */
  lang: string;

  /** Whether recognition should continue beyond an individual recognition result. */
  continuous: boolean;

  /** Whether provisional recognition results should be emitted before finalization. */
  interimResults: boolean;

  /** Maximum number of recognition alternatives requested for each result. */
  maxAlternatives: number;

  /**
   * Whether recognition must be performed locally on the device.
   *
   * An omitted property indicates that the instance may not expose native support
   * for configuring on-device recognition.
   */
  processLocally?: boolean;

  /** Optional experimental recognition quality preference. */
  quality?: SpeechRecognitionQuality;

  /**
   * Starts native speech recognition.
   *
   * Recognition results and lifecycle changes are delivered asynchronously through events.
   * The browser may request microphone permission when recognition starts.
   */
  start(): void;

  /**
   * Requests normal recognition termination.
   *
   * The recognition engine may produce additional results from audio already collected
   * before emitting its final lifecycle events.
   */
  stop(): void;

  /**
   * Requests immediate recognition termination without attempting to produce additional
   * recognition results from the remaining audio input.
   */
  abort(): void;
}

/**
 * Structural representation of the native speech recognition constructor.
 *
 * In addition to creating recognition instances, newer browser implementations may
 * expose static methods for inspecting language availability and installing the
 * resources required for on-device recognition.
 *
 * These experimental methods must be checked independently before use.
 */
export interface NativeSpeechConstructor {
  /** Creates an independent native speech recognition instance. */
  new (): NativeSpeech;

  /** Prototype exposing native recognition instance members. */
  prototype: NativeSpeech;

  /**
   * Inspects recognition availability for the requested languages and processing mode.
   *
   * @param options - Language and recognition processing preferences.
   * @returns A promise resolving to the native language availability state.
   */
  available?(options: NativeSpeechOptions): Promise<NativeAvailability>;

  /**
   * Requests installation of the recognition resources required by the supplied options.
   *
   * The browser may download language-specific resources for subsequent local recognition.
   *
   * @param options - Language and recognition processing preferences.
   * @returns A promise resolving to whether installation succeeded.
   */
  install?(options: NativeSpeechOptions): Promise<boolean>;
}

/**
 * Resolves the native speech recognition constructor from the current environment.
 *
 * The standard SpeechRecognition constructor takes precedence over the historical
 * webkitSpeechRecognition alternative. Access through globalThis avoids requiring
 * a browser document during module initialization.
 *
 * This is a passive capability lookup. It does not create a recognition instance,
 * request microphone permission, install language resources or start recognition.
 *
 * Constructor availability does not guarantee support for every recognition feature,
 * particularly experimental on-device processing and language management.
 *
 * @returns Native speech recognition constructor, or undefined when unavailable.
 */
export function speechConstructor(): NativeSpeechConstructor | undefined {
  const env = globalThis as typeof globalThis & {
    SpeechRecognition?: NativeSpeechConstructor;
    webkitSpeechRecognition?: NativeSpeechConstructor;
  };

  return env.SpeechRecognition ?? env.webkitSpeechRecognition;
}

/**
 * Normalizes native speech service failures without treating unsolicited native aborts
 * as explicit application cancellation. Existing typed errors retain their identity.
 *
 * @param error - Original failure from the native speech API.
 * @param operation - Operation in which the failure occurred.
 * @returns A normalized speech service error.
 */
export function normalizeSpeechError(error: unknown, operation: MediaOperation): MediaError {
  if (error instanceof MediaError) return error;

  const name = (error as { name?: string } | null)?.name;
  if (name === "AbortError" || name === "NetworkError")
    return new MediaError(
      name === "NetworkError" ? "network-error" : "service-unavailable",
      (error as { message?: string })?.message || String(error),
      error,
      operation
    );
  return normalizeError(error, "service-unavailable", operation);
}
