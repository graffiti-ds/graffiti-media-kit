/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

import { getSpeechLanguageAvailability, installSpeechLanguages } from "../../../dist/index.js";
import { errorText } from "../shared/error-text.js";

/**
 * Manages explicit local language queries and installation, cached quality-specific
 * availability and the associated controls.
 *
 * Availability queries can be invalidated independently of the underlying native operation.
 * Native installations remain locked until settled even when cleanup invalidates their
 * feedback, preventing a second installation from overlapping an obsolete request.
 * Changing recognition quality reuses the current language's cached results.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - The shared playground application context.
 */
export function setupLanguageResources(app) {
  const { $, action, updateControls, set, speech } = app;

  // Recognition qualities are queried independently because the browser may provide
  // different local language resources for commands, dictation and conversation.
  /** @type {import("../../../dist/index.js").SpeechRecognitionQuality[]} */
  const qualities = ["command", "dictation", "conversation"];
  const labels = { command: "Command", dictation: "Dictation", conversation: "Conversation" };

  // Human-readable explanations of native language availability states and
  // playground-specific query failures.
  const messages = {
    available: "Installed and available for local recognition.",
    downloadable: "Available to download. Install the language pack before using local recognition.",
    downloading: "The browser reports a download in progress. Check availability again when it finishes.",
    unavailable:
      "Local recognition is unavailable for this quality. Try another quality or select Browser default (may be remote).",
    unknown: "The browser could not determine local language availability.",
    failed: "The availability check failed. Try checking again."
  };

  // Identifies the current language operation. Incrementing this identifier invalidates
  // pending results without requiring cancellation support from the native browser API.
  let languageId = 0;

  // Distinguish the language associated with completed availability results from
  // the language currently being queried.
  /** @type {string | undefined} */
  let checkedLanguage;
  /** @type {string | undefined} */
  let requestedLanguage;

  // Cache availability results for all supported recognition qualities.
  /** @type {Partial<Record<import("../../../dist/index.js").SpeechRecognitionQuality, import("../../../dist/index.js").SpeechLanguageAvailability | "failed">>} */
  let availability = {};

  // Track availability queries and installation separately. Native language pack
  // installation cannot necessarily be cancelled and must remain locked until settled.
  let checking = false;
  let installing = false;
  let installationMessage = "";

  // Cancels the caller wait for all quality queries associated with the current language.
  /** @type {AbortController | undefined} */
  let queryAbort;

  /**
   * Builds language resource options from the currently selected language and quality.
   *
   * @returns {import("../../../dist/index.js").SpeechLanguageOptions} The selected language resource options.
   */
  const languageOptions = () => ({
    languages: [$("lang").value.trim()],
    quality: /** @type {import("../../../dist/index.js").SpeechRecognitionQuality} */ ($("speech-quality").value)
  });

  /**
   * Retrieves the cached availability of the selected recognition quality.
   *
   * Cached results are valid only when they belong to the currently entered language.
   *
   * @returns {import("../../../dist/index.js").SpeechLanguageAvailability | "failed" | undefined} The cached availability state, or undefined if unchecked.
   */
  const selectedAvailability = () =>
    checkedLanguage === $("lang").value.trim()
      ? availability[
          /** @type {import("../../../dist/index.js").SpeechRecognitionQuality} */ ($("speech-quality").value)
        ]
      : undefined;

  /**
   * Updates language availability information, installation feedback and control availability.
   *
   * Displays an overview of all recognition qualities together with a more detailed
   * explanation of the selected quality. Unsupported APIs, pending queries and
   * installation operations are represented explicitly.
   *
   * This function only renders existing application state. It does not invoke native
   * language availability or installation APIs.
   */
  function renderLanguageStatus() {
    const quality = /** @type {import("../../../dist/index.js").SpeechRecognitionQuality} */ (
      $("speech-quality").value
    );
    const selected = selectedAvailability();
    const overview = $("language-overview");
    const status = $("language-status");

    if (!app.caps.speechLanguageAvailability) {
      // Explain the limitation instead of presenting an unexplained disabled control.
      overview.textContent = "Local language availability queries are not supported by this browser.";
      status.textContent =
        "The playground cannot determine which language packs can be installed. Try Browser default if recognition is supported (may be remote).";
    } else if (checking) {
      overview.textContent = "Checking local availability…";
      status.textContent = "Checking language resources…";
    } else if (checkedLanguage === $("lang").value.trim() && Object.keys(availability).length) {
      // Present the independently queried availability of each recognition quality.
      overview.textContent = qualities.map((q) => `${labels[q]}: ${availability[q] ?? "unknown"}`).join("\n");
      status.textContent = `${labels[quality]}: ${(selected ? messages[selected] : undefined) ?? "Not checked."}`;

      // A downloadable resource does not imply that the installation API is exposed.
      if (selected === "downloadable" && !app.caps.speechLanguageInstall)
        status.textContent += " This browser does not expose language pack installation.";
    } else {
      overview.textContent = "Not checked.";
      status.textContent = "Check availability for the selected language.";
    }

    $("language-install").textContent = installing ? "Installing…" : "Install selected language pack";

    // Preserve installation feedback alongside refreshed availability information.
    if (installationMessage) status.textContent = `${installationMessage}\n${status.textContent}`;

    // Native language downloads may not expose progress information to the application.
    if (installing)
      status.textContent =
        "Installing language resources… The browser controls the download; progress may not be visible.";

    updateControls();
  }

  /**
   * Checks local language availability for all supported recognition qualities.
   *
   * Validates the entered language before issuing independent availability queries
   * for command, dictation and conversation recognition.
   *
   * Individual query failures are represented separately so that one failed quality
   * does not prevent successful results for other qualities from being displayed.
   *
   * Results are applied only if the language operation remains current. Editing the
   * language or resetting the application invalidates pending responses.
   *
   * @returns {Promise<void>} Resolves when the availability check has completed,
   *   has been superseded or cannot be performed.
   */
  async function checkLanguages() {
    // Do not start availability queries during cleanup or an active installation.
    if (app.cleaning || installing) return;

    const language = $("lang").value.trim();

    // Avoid duplicate availability queries for the same requested language.
    if (checking && requestedLanguage === language) return;

    const id = ++languageId;
    queryAbort?.abort();
    queryAbort = undefined;
    requestedLanguage = language;
    checkedLanguage = undefined;
    availability = {};

    // Capability detection is passive and does not guarantee that the native
    // availability API can successfully perform a query.
    if (!app.caps.speechLanguageAvailability) {
      checking = false;
      renderLanguageStatus();
      return;
    }

    if (!language) {
      checking = false;
      renderLanguageStatus();
      $("language-status").textContent = "Enter a recognition language (for example de-DE or en-US).";
      return;
    }

    // Validate the language tag before calling experimental native speech APIs.
    try {
      Intl.getCanonicalLocales(language);
    } catch {
      checking = false;
      renderLanguageStatus();
      $("language-status").textContent = "Enter a valid BCP 47 language tag (for example de-DE or en-US).";
      return;
    }

    const abort = new AbortController();
    queryAbort = abort;
    checking = true;
    renderLanguageStatus();

    // Query all qualities concurrently because language resources may be available
    // for one recognition quality but unavailable for another.
    const results = await Promise.all(
      qualities.map(async (quality) => {
        try {
          return [
            quality,
            await getSpeechLanguageAvailability({ languages: [language], quality, signal: abort.signal })
          ];
        } catch (error) {
          // Report failures only while this operation remains current.
          if (id === languageId) app.log.error("speech", error);

          return [quality, "failed"];
        }
      })
    );

    // Ignore results invalidated by language changes, newer queries or cleanup.
    if (id !== languageId) return;

    queryAbort = undefined;
    checkedLanguage = language;
    availability = Object.fromEntries(results);
    checking = false;

    // Record the selected availability state without including the language tag.
    app.log.add("speech", "language-check", { availability: selectedAvailability() });

    renderLanguageStatus();
  }

  // Register the explicit availability check action. Clear previous installation
  // feedback so that the new query presents its own status.
  action("language-check", () => {
    installationMessage = "";
    return checkLanguages();
  });

  // Install the local language resource associated with the selected recognition quality.
  action(
    "language-install",
    async () => {
      // Require an idle recognizer, an exposed installation API and a resource reported
      // as downloadable. Prevent overlapping installations and availability queries.
      if (
        app.cleaning ||
        speech.state !== "idle" ||
        installing ||
        checking ||
        !app.caps.speechLanguageInstall ||
        selectedAvailability() !== "downloadable"
      )
        return;

      const id = ++languageId;

      // Snapshot the selected language and quality before starting the native installation.
      const options = languageOptions();

      installing = true;
      installationMessage = "";
      renderLanguageStatus();

      try {
        const installed = await installSpeechLanguages(options);

        // Ignore installation feedback if cleanup has invalidated the operation.
        if (id === languageId) {
          app.log.add("speech", "language-install", { installed });

          installationMessage = installed ? "Installation completed." : "Installation did not complete.";
        }
      } catch (error) {
        if (id === languageId) {
          app.log.error("speech", error);
          installationMessage = `Installation failed: ${errorText(error)}`;
        }
      } finally {
        // Cleanup cannot cancel a native language download. Keep the installation guard
        // active until the browser operation settles, even if its results are obsolete.
        installing = false;

        // Refresh all recognition qualities after the current installation completes.
        // An obsolete installation only updates the presentation of the current state.
        if (id === languageId) await checkLanguages();
        else renderLanguageStatus();
      }
    },
    { blockedDuringProbe: true }
  );

  /**
   * Invalidates cached language availability information after a language edit.
   *
   * Pending native queries may continue, but their results can no longer update
   * the playground. Editing a language does not automatically invoke experimental
   * speech recognition APIs.
   */
  function invalidateLanguage() {
    if (installing || app.cleaning || requestedLanguage === $("lang").value.trim()) return;

    reset();
    renderLanguageStatus();
  }

  // Invalidate availability results for both immediate edits and committed field changes.
  $("lang").addEventListener("input", invalidateLanguage);
  $("lang").addEventListener("change", invalidateLanguage);

  // Switching recognition quality reuses the cached availability overview for the
  // current language instead of issuing another native availability query.
  $("speech-quality").addEventListener("change", () => {
    installationMessage = "";
    renderLanguageStatus();
  });

  /** Synchronizes language and installation controls without issuing native requests. */
  function update() {
    // Keep the selected language and quality stable during recognition, installation
    // and application cleanup.
    const editable = speech.state === "idle" && !installing && !app.cleaning;

    set("lang", editable);
    set("speech-quality", editable);

    // Availability checks require a non-empty language and the corresponding native API.
    set("language-check", editable && !checking && app.caps.speechLanguageAvailability && !!$("lang").value.trim());

    // Enable installation only for a resource confirmed as downloadable.
    set(
      "language-install",
      editable && !checking && app.caps.speechLanguageInstall && selectedAvailability() === "downloadable"
    );
  }

  /** Invalidates pending queries and cached feedback, retaining any installation lock. */
  function reset() {
    languageId++;
    queryAbort?.abort();
    queryAbort = undefined;
    checking = false;
    checkedLanguage = undefined;
    requestedLanguage = undefined;
    availability = {};
    installationMessage = "";
  }

  // Defer initial presentation until the application coordinator has registered all
  // playground modules and can safely update their controls.
  //
  // Initialization remains passive: experimental native language availability APIs
  // are invoked only by an explicit check or after a completed installation.
  queueMicrotask(renderLanguageStatus);

  return {
    get installing() {
      return installing;
    },
    update,
    reset,
    render: renderLanguageStatus
  };
}
