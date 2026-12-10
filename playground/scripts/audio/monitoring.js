/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Presents live microphone measurements and audio processing health.
 *
 * The monitor may run independently or consume the recorder's existing stream. This module
 * handles presentation and independent monitoring actions, not stream acquisition internals.
 */

import { createWaveformView } from "./waveform-view.js";

/**
 * Registers independent monitoring actions and presents live measurements and health.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - Shared application services.
 * @returns {import("../../types.js").PlaygroundModule} Monitoring update and stop hooks.
 */
export function setupMonitoring(app) {
  const { $, action, updateControls, set, recorder, monitor, speech, report } = app;
  const waveformView = createWaveformView($("live-waveform"));

  // Clear stale measurements when the source or processing clock is temporarily unavailable.
  monitor.subscribeHealth(({ status, reason }) => {
    if (status !== "interrupted" && status !== "degraded") return;
    $("level").value = 0;
    waveformView.setPeaks();
    if (reason === "track-muted") $("level-output").textContent = "Microphone temporarily interrupted.";
    if (reason === "processing-waiting") $("level-output").textContent = "Waiting for audio processing…";
  });

  // Synchronize live audio measurements and audio context states with the monitor UI.
  monitor.subscribe((event) => {
    app.log.controller("monitor", event);

    if (event.type === "level") {
      // Use RMS for the level meter and render the optional waveform samples separately.
      $("level").value = event.level.rms;
      waveformView.setPeaks(event.level.waveform);

      // Represent non-finite decibel values as negative infinity for silent input.
      $("level-output").textContent =
        `Peak ${event.level.peak.toFixed(3)} · RMS ${event.level.rms.toFixed(3)} · ${Number.isFinite(event.level.decibels) ? event.level.decibels.toFixed(1) : "−∞"} dBFS`;
    }

    // Clear stale measurements when the audio context is no longer processing samples.
    // The monitor attempts recovery on subsequent trusted user interactions.
    if (event.type === "context-state" && event.state !== "running") {
      $("level").value = 0;
      waveformView.setPeaks();
      $("level-output").textContent =
        `Audio context ${event.state}. Interact with the page or use Resume monitoring to retry.`;
    }

    if (event.type === "state" && event.state === "idle") {
      $("level").value = 0;
      waveformView.setPeaks();
      $("level-output").textContent = "Not monitoring.";
    }

    if (event.type === "error") report(event.error);

    // Measurements only affect the display; context and lifecycle changes affect controls.
    if (event.type === "state" || event.type === "context-state") updateControls();
  });

  // Register independent audio monitoring controls. The monitor can acquire its own
  // microphone stream when no recording or speech recognition session is active.
  action(
    "level-start",
    () => {
      const deviceId = $("mic-device").value;
      return monitor.start(deviceId ? { deviceId } : {});
    },
    { blockedDuringProbe: true }
  );
  action("level-resume", () => monitor.resume());
  action("level-stop", () => monitor.stop());

  /**
   * Derives action availability from controller and native context state.
   *
   * A suspended context can require explicit activation even though its monitoring session
   * is already starting or active. Stopping remains available independently of activation.
   */
  function update() {
    // Independent monitoring requires an available microphone and no competing session.
    set(
      "level-start",
      app.caps.audioLevel &&
        app.caps.getUserMedia &&
        monitor.state === "idle" &&
        recorder.state === "idle" &&
        speech.state === "idle"
    );

    // Resume is available when an existing or starting monitoring session has a
    // suspended or interrupted audio context.
    set(
      "level-resume",
      ["starting", "active"].includes(monitor.state) &&
        ["suspended", "interrupted"].includes(monitor.contextState ?? "")
    );

    set("level-stop", monitor.state !== "idle");
  }

  return { update, cleanup: () => monitor.stop() };
}
