/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Coordinates the audio demonstration across recording, monitoring and completed-recording views.
 *
 * Native streams remain under the control of MediaKit. The playground can borrow the recording
 * stream for measurement instead of opening a second independent microphone session.
 */

import { setupRecording } from "./recording.js";
import { setupMonitoring } from "./monitoring.js";
import { setupRecordingPreview } from "./recording-preview.js";

/**
 * Creates the composite audio module and exposes one lifecycle contract to the application.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - Shared application services.
 * @returns {import("../../types.js").PlaygroundModule} Audio control and resource release hooks.
 */
export function setupAudio(app) {
  const { $, recorder, monitor, report, updateControls } = app;
  const preview = setupRecordingPreview(app);

  const recording = setupRecording(app, preview, { startSharedMonitoring, stopSharedMonitoring });
  const monitoring = setupMonitoring(app);

  /**
   * Starts monitoring on the recorder's existing microphone stream when available.
   *
   * Monitoring is optional: an activation failure is reported without cancelling recording.
   * A session invalidated by application cleanup must not start another monitor.
   *
   * @param {number} generation - The generation captured before recording startup.
   * @returns {Promise<void> | undefined} The monitoring attempt, if one is needed.
   */
  function startSharedMonitoring(generation) {
    const stream = recorder.stream;
    if (generation !== app.generation || recorder.state !== "active" || !stream || !app.caps.audioLevel) return;

    return (async () => {
      try {
        await monitor.start({ stream });
      } catch (error) {
        if (generation === app.generation) report(error);
      }
    })();
  }

  /** Stops the associated monitor when the recorder returns to its idle state. */
  function stopSharedMonitoring() {
    const generation = app.generation;
    void monitor
      .stop()
      .then(updateControls)
      .catch((error) => {
        if (generation === app.generation) report(error);
      });
  }

  /** Refreshes all three audio views through the shared control policy. */
  function update() {
    preview.update();
    recording.update();
    monitoring.update();
  }

  /**
   * Initiates every audio cleanup synchronously, even when an earlier operation fails.
   *
   * Waits for all operations to settle before propagating the first rejection to the
   * application lifecycle. This keeps preview cleanup independent of controller failures.
   */
  async function cleanup() {
    const pending = [
      recording.cleanup,
      monitoring.cleanup,
      () => {
        preview.clear();
        $("record-progress").textContent = "0.0 s · 0 bytes";
      }
    ].map((release) => {
      try {
        return release();
      } catch (error) {
        return Promise.reject(error);
      }
    });
    const failures = (await Promise.allSettled(pending)).filter((result) => result.status === "rejected");
    const failure = failures[0];
    if (failure) throw failure.reason;
  }

  return { update, cleanup };
}
