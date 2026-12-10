/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides language management utilities for on-device speech recognition.
 *
 * Browser implementations supporting local speech recognition may require language-specific
 * resources to be installed before recognition can start. These utilities allow applications
 * to inspect language availability and explicitly request installation of the required resources.
 *
 * Language availability inspection and installation are independent of recognition sessions.
 * Neither operation activates the microphone, and language packs are never installed
 * automatically when starting recognition.
 *
 * The underlying Web Speech API extensions are experimental, and their availability depends
 * on the browser, operating system and requested recognition configuration.
 */

import { MediaError } from "../shared/media-error.js";
import { abortable, bounded, checkAbort } from "../internal/async.js";
import { timeoutMs } from "../internal/validation.js";
import { requireBrowser } from "../internal/environment.js";
import { normalizeSpeechError, speechConstructor, type NativeSpeechConstructor } from "./speech-api.js";

/**
 * Availability of the requested speech recognition languages and processing configuration.
 *
 * - `available`: The required recognition resources are available locally.
 * - `downloadable`: The required resources can be downloaded and installed.
 * - `downloading`: The required resources are currently being downloaded.
 * - `unavailable`: The requested recognition configuration is not available.
 * - `unknown`: The browser does not expose a compatible availability query or returns an
 *   unrecognized availability state.
 */
export type SpeechLanguageAvailability = "available" | "downloadable" | "downloading" | "unavailable" | "unknown";

/**
 * Recognition quality preference for experimental native speech recognition implementations.
 *
 * - `command`: Recognition optimized for short commands and instructions.
 * - `dictation`: Recognition optimized for dictated text.
 * - `conversation`: Recognition optimized for conversational speech.
 *
 * The actual interpretation and availability of these preferences depend on the browser's
 * recognition engine.
 */
export type SpeechRecognitionQuality = "command" | "dictation" | "conversation";

/**
 * Configures local speech recognition language availability checks and resource installation.
 *
 * The same configuration can be used to inspect whether the required language resources
 * are available and subsequently request their installation.
 */
export interface SpeechLanguageOptions {
  /**
   * Language tags identifying the requested recognition languages.
   *
   * At least one valid BCP 47 language tag must be supplied, such as "en-US", "de-DE"
   * or "fr-FR". Language tags are canonicalized and duplicate entries are removed before
   * invoking the native browser API.
   */
  languages: readonly string[];

  /**
   * Preferred recognition quality.
   *
   * Defaults to "dictation". Language resource requirements may depend on the requested
   * quality and the capabilities of the native recognition engine.
   */
  quality?: SpeechRecognitionQuality;

  /**
   * Maximum waiting time in milliseconds. Availability checks default to 10 seconds.
   * Installation has no implicit deadline because downloads may take considerable time.
   * A deadline bounds the caller's wait, not the underlying native operation.
   */
  timeoutMs?: number;

  /** Cancels waiting for the result, without cancelling the native download or query. */
  signal?: AbortSignal;
}

// Keep a native installation exclusive until it actually settles, even if its caller
// stops waiting. A WeakSet avoids retaining obsolete native constructors.
const pendingInstallations = new WeakSet<NativeSpeechConstructor>();

/** @internal Validates the recognition quality before invoking native APIs. */
export function validateSpeechQuality(quality: SpeechRecognitionQuality | undefined): void {
  if (quality !== undefined && !["command", "dictation", "conversation"].includes(quality))
    throw new MediaError("invalid-options", "Unknown speech recognition quality.");
}

/**
 * Validates and canonicalizes a collection of BCP 47 language tags.
 *
 * Uses the native Intl API to normalize language identifiers and remove duplicate entries
 * while preserving their first occurrence order.
 *
 * Canonicalization validates the structural correctness of language tags. It does not
 * determine whether a language is supported by the browser's speech recognition engine.
 *
 * The original collection is not modified.
 *
 * @param values - Language tags to validate and canonicalize.
 * @returns Canonicalized language tags without duplicate entries.
 * @throws {MediaError} If the collection is empty or contains invalid language tags.
 */
export function canonicalLanguages(values: readonly string[]): string[] {
  try {
    if (!values.length) throw new RangeError("At least one language is required.");

    return Intl.getCanonicalLocales([...values]);
  } catch (error) {
    throw new MediaError("invalid-options", "Provide valid BCP 47 language tags.", error);
  }
}

/**
 * Checks the availability of the requested on-device speech recognition resources.
 *
 * The query explicitly requests local processing and uses the supplied language and quality
 * preferences. It does not download language packs, activate the microphone or start a
 * recognition session.
 *
 * If the browser does not expose the experimental availability API, or returns an
 * unrecognized availability state, the result is "unknown". This distinguishes an
 * unavailable inspection capability from a confirmed lack of recognition support.
 *
 * The default ten-second deadline can be overridden. Cancellation and timeout reject the
 * waiting promise; late native results are ignored. Neither outcome proves that the
 * requested language is unavailable.
 *
 * Applications can use the returned state to determine whether recognition resources
 * are already installed or whether the user should be offered an installation option.
 *
 * @param options - Requested recognition languages and optional quality preference.
 * @returns A promise resolving to the native language availability state or "unknown".
 * @throws {MediaError} If the environment is unsuitable, language configuration
 *   is invalid or the native availability query fails.
 */
export async function getSpeechLanguageAvailability(
  options: SpeechLanguageOptions
): Promise<SpeechLanguageAvailability> {
  checkAbort(options.signal);
  requireBrowser(true);
  timeoutMs(options.timeoutMs, "timeoutMs");
  validateSpeechQuality(options.quality);

  const langs = canonicalLanguages(options.languages);
  const ctor = speechConstructor();

  // A missing experimental API does not establish that speech recognition is unsupported.
  if (!ctor?.available) return "unknown";

  try {
    const value = await bounded(
      ctor.available({ langs, processLocally: true, quality: options.quality ?? "dictation" }),
      options.timeoutMs ?? 10_000,
      "Language availability check timed out.",
      options.signal,
      "speech-language-query"
    );

    // Restrict native results to recognized availability states while remaining compatible
    // with browser implementations that may introduce additional states in the future.
    return ["available", "downloadable", "downloading", "unavailable"].includes(value) ? value : "unknown";
  } catch (error) {
    throw normalizeSpeechError(error, "speech-language-query");
  }
}

/**
 * Explicitly requests installation of on-device speech recognition language resources.
 *
 * The browser manages resource acquisition, installation and storage. Installation may
 * require network access to download language packs, even though subsequent speech
 * recognition is intended to run locally.
 *
 * This operation must be requested independently of recognition startup. Applications can
 * therefore inform users about resource requirements and obtain their approval before
 * initiating a potentially substantial download.
 *
 * Installation does not activate the microphone or start a recognition session.
 *
 * Downloads have no default deadline. An explicit timeout or abort signal stops waiting
 * but cannot cancel native installation. Another installation using the same native
 * constructor is rejected while the original native promise remains pending.
 *
 * Unlike availability inspection, an unavailable native installation API produces an
 * unsupported-operation error rather than an unknown result.
 *
 * @param options - Recognition languages and quality preference for the required resources.
 * @returns A promise resolving to the installation success status reported by the browser.
 * @throws {MediaError} If the environment is unsuitable, language configuration
 *   is invalid, native installation is unavailable or the installation operation fails.
 */
export async function installSpeechLanguages(options: SpeechLanguageOptions): Promise<boolean> {
  checkAbort(options.signal);
  requireBrowser(true);
  timeoutMs(options.timeoutMs, "timeoutMs");
  validateSpeechQuality(options.quality);

  const langs = canonicalLanguages(options.languages);
  const ctor = speechConstructor();

  if (!ctor?.install) throw new MediaError(
    "unsupported",
    "Local speech language installation is unavailable.",
    undefined,
    "speech-language-install"
  );

  if (pendingInstallations.has(ctor))
    throw new MediaError(
      "invalid-state",
      "A native speech language installation is already pending.",
      undefined,
      "speech-language-install"
    );

  const { signal, timeoutMs: deadline, quality = "dictation" } = options;
  pendingInstallations.add(ctor);
  let native: Promise<boolean>;

  try {
    // Invoke immediately to preserve user activation. Only native settlement releases the lock.
    native = Promise.resolve(ctor.install({ langs, processLocally: true, quality }));
  } catch (error) {
    pendingInstallations.delete(ctor);
    throw normalizeSpeechError(error, "speech-language-install");
  }

  const pending = native.finally(() => {
    pendingInstallations.delete(ctor);
  });

  try {
    const installed = await (deadline !== undefined
      ? bounded(pending, deadline, "Language installation wait timed out.", signal, "speech-language-install")
      : signal
        ? abortable(pending, signal)
        : pending);

    if (typeof installed !== "boolean")
      throw new MediaError(
        "service-unavailable",
        "Invalid native installation result.",
        undefined,
        "speech-language-install"
      );

    return installed;
  } catch (error) {
    throw normalizeSpeechError(error, "speech-language-install");
  }
}
