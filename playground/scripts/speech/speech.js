/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Wires speech recognition options and session actions to the MediaKit recognizer.
 *
 * Language pack management and transcript rendering remain separate from session control.
 * Remote fallback consent is captured for a single session rather than stored as a preference.
 */

import { optionalNumber } from "../shared/form-values.js";
import { setupLanguageResources } from "./language-resources.js";
import { createSpeechResultView } from "./speech-result-view.js";

/**
 * Coordinates recognition sessions and delegates local language resources and
 * transcript presentation to their respective modules.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - The shared playground application context.
 * @returns {{ update: () => void, cleanup: () => void }} Control and cleanup hooks.
 */
export function setupSpeechRecognition(app) {
  const { $, action, updateControls, set, speech, recorder, monitor, stateEvent } = app;

  // Prefer the browser's configured language and use English as a fallback.
  $("lang").value = globalThis.navigator?.language || "en-US";

  // Dictation is the default quality because the primary demonstration converts
  // spoken language into written text.
  $("speech-quality").value = "dictation";

  const languages = setupLanguageResources(app);
  const view = createSpeechResultView($);

  speech.subscribe((event) => {
    stateEvent("speech", event);
    view.render(event, speech);

    // Record the effective processing mode without including recognized text.
    if (event.type === "state" && event.state === "active")
      app.log.add("speech", "processing", { mode: speech.processing });
  });

  // Changing the processing policy invalidates previous remote processing consent.
  $("policy").addEventListener("change", () => {
    $("remote").checked = false;
    updateControls();
  });

  // Restart configuration is applicable only to continuous recognition sessions.
  $("continuous").addEventListener("change", updateControls);
  $("speech-restarts").addEventListener("input", updateControls);

  // Start a new recognition session using the current language, quality, processing
  // policy and session-specific recognition settings.
  action(
    "speech-start",
    () => {
      // Clear the previous session's transcript and termination information.
      view.prepare();

      // Remote fallback authorization applies only to the session being started.
      // Reset the checkbox immediately so that authorization cannot carry over.
      const allowRemote = $("remote").checked;
      $("remote").checked = false;

      // Convert the optional duration from seconds to milliseconds. Disable automatic
      // restarts for non-continuous recognition and omit the restart delay when unused.
      const duration = optionalNumber($("speech-duration").value);
      const continuous = $("continuous").checked;
      const maxRestarts = continuous ? Number($("speech-restarts").value) : 0;
      return speech.start({
        language: $("lang").value.trim(),
        quality: /** @type {import("../../../dist/index.js").SpeechRecognitionQuality} */ ($("speech-quality").value),
        policy: /** @type {import("../../../dist/index.js").SpeechProcessingPolicy} */ ($("policy").value),
        allowRemote,
        continuous,
        interimResults: $("interim").checked,
        ...(duration === undefined ? {} : { maxDurationMs: duration * 1000 }),
        maxRestarts,
        ...(continuous && maxRestarts > 0 ? { restartDelayMs: Number($("speech-restart-delay").value) } : {})
      });
    },
    { blockedDuringProbe: true }
  );

  // Stopping allows recognition to finalize accumulated text.
  action("speech-stop", () => speech.stop());

  // Cancellation discards the session and clears its transcript presentation.
  action("speech-cancel", () => {
    speech.cancel();

    view.clearTranscripts();
  });

  /** Updates recognition and language resource control availability. */
  function update() {
    // Prevent independent recognition, recording and monitoring sessions from competing
    // for microphone access within the playground.
    set(
      "speech-start",
      app.caps.speechRecognition &&
        !languages.installing &&
        speech.state === "idle" &&
        recorder.state === "idle" &&
        monitor.state === "idle"
    );

    // Enable session controls according to the current recognition state.
    set("speech-stop", ["starting", "active"].includes(speech.state));
    set("speech-restarts", $("continuous").checked && speech.state === "idle");
    set(
      "speech-restart-delay",
      $("continuous").checked && Number($("speech-restarts").value) > 0 && speech.state === "idle"
    );
    set("speech-duration", speech.state === "idle");
    set("speech-cancel", speech.state !== "idle");

    languages.update();

    // Explicit remote fallback authorization is applicable to the local-preferred policy.
    set("remote", $("policy").value === "local-preferred");
  }

  /** Cancels recognition, invalidates language queries and resets presentation. */
  function cleanup() {
    languages.reset();
    speech.cancel();
    $("remote").checked = false;
    view.reset();
    languages.render();
  }

  return { update, cleanup };
}
