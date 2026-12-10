/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Connects the recording form to the MediaKit audio recorder and completed-recording preview.
 *
 * Recording options are captured at startup; waveform presentation and shared-stream monitoring
 * are delegated to separate modules.
 */

import { showTrackInfo, audioKeys } from "../shared/track-info.js";

/**
 * Registers recording actions and forwards recording events to the preview and coordinator.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - Shared application services.
 * @param {ReturnType<typeof import("./recording-preview.js").setupRecordingPreview>} preview
 *   - Presents completed recordings and releases previous playback resources.
 * @param {{startSharedMonitoring: (generation: number) => Promise<void> | undefined, stopSharedMonitoring: () => void}} sharing
 *   - Coordinates the optional monitor that consumes the recorder's stream.
 */
export function setupRecording(app, preview, { startSharedMonitoring, stopSharedMonitoring }) {
  const { $, action, set, recorder, monitor, speech, stateEvent } = app;

  // Synchronize recording progress, microphone settings and completed recordings
  // with the recorder's event stream.
  recorder.subscribe((event) => {
    stateEvent("record", event);

    if (event.type === "progress")
      $("record-progress").textContent =
        `${(event.elapsedMs / 1000).toFixed(1)} s · ${event.bytes.toLocaleString()} bytes`;

    // Stop the associated monitor when the recorder returns to its idle state.
    if (event.type === "state" && event.state === "idle") {
      stopSharedMonitoring();
    }

    if (event.type === "state") showTrackInfo("mic-settings", recorder.stream?.getAudioTracks()[0], audioKeys);

    if (event.type === "recording") preview.show(event.recording);
  });

  // Start recording using the selected microphone, format preferences and recording limits.
  action(
    "record-start",
    async () => {
      preview.clear();

      // Capture the application generation to detect cleanup during asynchronous startup.
      const current = app.generation;

      const duration = Number($("duration").value);
      const size = Number($("size").value);

      // Convert user-facing seconds and mebibytes into the controller's milliseconds and bytes.
      // An empty MIME type selection leaves format negotiation to the recorder.
      const deviceId = $("mic-device").value;
      const mimeType = $("mime").value;
      const formatPolicy = /** @type {import("../../../dist/index.js").AudioFormatPolicy} */ ($("format-policy").value);
      await recorder.start({
        ...(deviceId ? { deviceId } : {}),
        ...(mimeType ? { mimeTypes: [mimeType], formatPolicy } : {}),
        maxDurationMs: duration * 1000,
        maxBytes: size * 1024 * 1024
      });

      const monitoring = startSharedMonitoring(current);
      if (monitoring) await monitoring;

      // Refresh device information after microphone access may have exposed device labels.
      if (current === app.generation) await app.devices.refreshDevices();
    },
    { blockedDuringProbe: true }
  );

  // Register recording controls. Stopping finalizes the recording, whereas cancellation
  // discards the current session and clears the recording presentation.
  action("record-pause", () => recorder.pause());
  action("record-resume", () => recorder.resume());
  action("record-stop", () => recorder.stop());

  action("record-cancel", () => {
    try {
      recorder.cancel();
    } finally {
      preview.clear();
    }
  });

  /** Derives recording controls from capability flags and current media session states. */
  function update() {
    // Recording requires native recording support, microphone access and idle controllers.
    const recordable =
      app.caps.mediaRecorder &&
      app.caps.getUserMedia &&
      recorder.state === "idle" &&
      monitor.state === "idle" &&
      speech.state === "idle";

    set("record-start", recordable);

    // Enable recording actions only for the session states in which they are applicable.
    set("record-pause", recorder.state === "active");
    set("record-resume", recorder.state === "paused");
    set("record-stop", ["active", "paused"].includes(recorder.state));
    set("record-cancel", recorder.state !== "idle");
  }

  return { update, cleanup: () => recorder.cancel() };
}
