/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides processing policy selection for browser speech recognition.
 *
 * Local recognition is required by default. A caller can explicitly authorize browser-managed
 * processing using the supported processing policies. Local language availability can be inspected
 * before native recognition begins; missing language resources are never installed automatically.
 *
 * The selected processing mode is retained across native restarts. Required local processing must
 * be accepted by each native recognition instance rather than silently falling back to another mode.
 */

import { MediaError } from "../shared/media-error.js";
import { DEFAULT_STARTUP_TIMEOUT_MS } from "../internal/async.js";
import type { NativeSpeech } from "./speech-api.js";
import { getSpeechLanguageAvailability } from "./speech-languages.js";
import type { SpeechProcessingPolicy, SpeechRecognitionOptions } from "./speech-recognizer.js";

/** Validates the requested policy, requiring local processing by default. */
export function speechProcessingPolicy(policy: SpeechProcessingPolicy | undefined): SpeechProcessingPolicy {
  const selected = policy ?? "local-only";
  if (!["local-only", "local-preferred", "browser-default"].includes(selected))
    throw new MediaError("invalid-options", "Unknown speech processing policy.");
  return selected;
}

/**
 * Selects whether to require local processing for a new logical session.
 * Synchronous decisions remain synchronous to preserve native startup during user activation.
 * Only local language availability inspection requires an asynchronous decision.
 *
 * @param native - Native instance inspected for on-device processing capability.
 * @param policy - Validated application processing policy.
 * @param lang - Canonical recognition language.
 * @param options - Session-specific processing authorization and language query settings.
 * @param signal - Logical session signal, including its startup deadline.
 * @returns Whether to require local processing, or a promise when availability must be queried.
 */
export function selectSpeechProcessing(
  native: NativeSpeech,
  policy: SpeechProcessingPolicy,
  lang: string,
  options: Pick<SpeechRecognitionOptions, "allowRemote" | "quality" | "startupTimeoutMs">,
  signal: AbortSignal
): boolean | Promise<boolean> {
  if (policy === "browser-default") return false;

  const requireLocal = policy === "local-only" || options.allowRemote !== true;
  if (!("processLocally" in native)) {
    if (requireLocal) throw new MediaError("unsupported", "On-device speech recognition is unavailable.");
    return false;
  }

  return getSpeechLanguageAvailability({
    languages: [lang],
    quality: options.quality ?? "dictation",
    timeoutMs: options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
    signal
  }).then((status) => {
    // Unknown availability is not evidence that local recognition is unsupported.
    const local = status === "available" || status === "unknown";
    if (!local && requireLocal)
      throw new MediaError(
        "language-unavailable", `Local recognition language is ${status}.`, undefined, "speech-language-query"
      );
    return local;
  });
}

/**
 * Applies the already selected mode to a native instance, failing closed if required local
 * processing cannot be configured. This check is repeated for every native restart.
 *
 * @param native - Native recognition instance to configure.
 * @param local - Whether to require on-device recognition.
 * @throws {MediaError} If required local processing cannot be configured.
 */
export function configureSpeechProcessing(native: NativeSpeech, local: boolean): void {
  if (local && !("processLocally" in native))
    throw new MediaError("unsupported", "On-device speech recognition is unavailable.");
  if ("processLocally" in native) {
    native.processLocally = local;
    if (local && native.processLocally !== true)
      throw new MediaError("unsupported", "Cannot require on-device recognition.");
  }
}
