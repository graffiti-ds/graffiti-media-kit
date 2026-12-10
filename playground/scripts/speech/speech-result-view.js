/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Presents recognition snapshots and activity without initiating recognition or
 * publishing diagnostics. Transcript values stay in the presentation layer.
 *
 * @param {import("../../types.js").ElementLookup} $ - Resolves a playground DOM element by identifier.
 */
export function createSpeechResultView($) {
  // Map recognition activity events to user-facing status messages.
  const speechActivity = {
    "audio-start": "Microphone audio started.",
    "audio-end": "Microphone audio ended.",
    "sound-start": "Sound detected.",
    "sound-end": "Sound ended.",
    "speech-start": "Speech detected.",
    "speech-end": "Speech ended.",
    "no-match": "No matching result."
  };

  /**
   * Updates the transcript and session presentation from a recognition event.
   *
   * The final and interim fields use complete snapshots, whereas the delta field retains
   * the latest newly finalized text. Restart events do not begin a new logical session.
   *
   * @param {import("../../../dist/index.js").SpeechRecognitionEvent} event - Controller event.
   * @param {import("../../../dist/index.js").SpeechRecognizer} speech - Current recognizer,
   *   used to read its result and effective processing mode on state transitions.
   */
  function render(event, speech) {
    // Display complete transcript snapshots. Final text accumulates during the session,
    // while interim text may be replaced as recognition produces new hypotheses.
    if (event.type === "result" || event.type === "end") {
      $("final").value = event.result.finalTranscript;
      $("partial").value = event.result.interimTranscript;
    }

    // Present newly finalized text separately to demonstrate incremental transcript
    // integration without repeatedly inserting previously recognized content.
    if (event.type === "result" && event.finalizedSegments.length) $("speech-delta").value = event.finalizedTranscript;

    // Synchronize transcript and activity information when a session starts or ends.
    if (event.type === "state" && ["idle", "starting"].includes(event.state)) {
      $("final").value = speech.result.finalTranscript;
      $("partial").value = speech.result.interimTranscript;
      $("speech-activity").textContent = event.state === "idle" ? "No activity." : "Waiting for recognition.";
    }

    // Display the effective processing mode rather than only the requested policy.
    if (event.type === "state" && event.state === "active") {
      $("speech-state").textContent = `active · ${speech.processing}`;
    }

    if (Object.hasOwn(speechActivity, event.type))
      $("speech-activity").textContent = speechActivity[/** @type {keyof typeof speechActivity} */ (event.type)];

    // An automatic restart creates another native recognition instance within the
    // same logical recognition session.
    if (event.type === "restart") {
      $("speech-state").textContent =
        `starting · restart ${event.attempt} in ${event.delayMs} ms · ${speech.processing}`;
    }

    // Present the terminal outcome, completed restart count and optional typed error.
    if (event.type === "terminated") {
      const { reason, restarts, error } = event.termination;

      $("speech-termination").textContent = `${reason} · ${restarts} restart(s)${error ? ` · ${error.code}` : ""}`;

      if (reason === "cancelled") $("speech-delta").value = "";
    }
  }

  /** Clears transcript fields without changing session status. */
  function clearTranscripts() {
    $("final").value = "";
    $("partial").value = "";
    $("speech-delta").value = "";
  }

  /** Clears transcript fields and the previous terminal outcome before startup. */
  function prepare() {
    clearTranscripts();
    $("speech-termination").textContent = "No completed session.";
  }

  /** Resets all transcript and activity information during application cleanup. */
  function reset() {
    prepare();
    $("speech-activity").textContent = "No activity.";
  }

  return { render, clearTranscripts, prepare, reset };
}
