/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Owns presentation resources for the completed recording, not the recording session itself.
 *
 * Playback and download share an object URL. Waveform decoding is optional, local and tied to
 * the current preview so late results cannot replace a newer recording.
 */

import { createAudioWaveform } from "../../../dist/index.js";
import { errorText } from "../shared/error-text.js";
import { createObjectUrl } from "../shared/object-url.js";
import { createWaveformView } from "./waveform-view.js";

/**
 * Manages completed recording playback, download and local waveform decoding.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - Shared application services.
 */
export function setupRecordingPreview(app) {
  const { $, action, recorder, updateControls, set } = app;

  // Object URL shared by the audio playback element and the recording download link.
  const audioUrl = createObjectUrl();
  const waveformView = createWaveformView($("recorded-waveform"));

  // Identifies the current waveform decoding operation and allows its cancellation.
  /** @type {AbortController | undefined} */
  let waveformAbort;

  /**
   * Clears the current recording presentation and releases its associated resources.
   *
   * Cancels pending waveform generation, resets the playback element and revokes
   * the object URL to avoid retaining the previously recorded audio data in memory.
   */
  function clearAudio() {
    waveformAbort?.abort();
    waveformAbort = undefined;

    waveformView.setPeaks();
    $("waveform-status").textContent = "No waveform generated.";

    // Detach the audio resource before revoking its object URL.
    try {
      try {
        $("playback").pause();
      } finally {
        $("playback").removeAttribute("src");
        $("playback").load();
      }
    } finally {
      $("audio-download").removeAttribute("href");
      $("audio-result").hidden = true;
      audioUrl.clear();
    }
  }

  /**
   * Presents a completed audio recording and makes it available for playback and download.
   *
   * Displays the actual recording duration, archive size, MIME type, termination reason
   * and reported audio bitrate, if available.
   *
   * @param {import("../../../dist/index.js").AudioRecording} recording - The completed recording.
   */
  function showRecording(recording) {
    clearAudio();

    const url = audioUrl.replace(recording.blob);

    // Reuse the same object URL for playback and downloading the recorded file.
    $("playback").src = url;
    $("audio-download").href = url;
    $("audio-download").download = recording.file.name;
    $("audio-result").hidden = false;

    $("record-progress").textContent =
      `${(recording.durationMs / 1000).toFixed(1)} s · ${recording.size.toLocaleString()} bytes · ${recording.mimeType || "Unknown format"} · ${recording.reason}${recording.audioBitsPerSecond ? ` · ${Math.round(recording.audioBitsPerSecond / 1000)} kbps` : ""}`;

    updateControls();
  }

  // Generate a compact peak envelope from the completed audio recording.
  // Decoding takes place locally and requires no external audio processing service.
  action("decode-waveform", async () => {
    const recording = recorder.result;

    // Require a completed recording and prevent overlapping decoding operations.
    if (!recording || waveformAbort) return;

    const abort = new AbortController();
    waveformAbort = abort;

    $("waveform-status").textContent = "Decoding locally…";
    updateControls();

    try {
      const waveform = await createAudioWaveform(recording.blob, { sampleCount: 128, signal: abort.signal });

      // Ignore results from operations invalidated by cleanup or a replacement recording.
      if (waveformAbort !== abort) return;

      waveformView.setPeaks(waveform);
      $("waveform-status").textContent = `${waveform.length} peak samples generated.`;

      // Record only the generated sample count, not the waveform or recorded audio data.
      app.log.add("record", "waveform", { count: waveform.length });
    } catch (error) {
      // An obsolete operation must not overwrite the status of a newer recording.
      if (waveformAbort === abort) {
        $("waveform-status").textContent = errorText(error);
        app.log.error("record", error);
      }
    } finally {
      // Release the decoding guard only if this operation still owns it.
      if (waveformAbort === abort) waveformAbort = undefined;
    }
  });

  /** Enables decoding only while a completed recording has a current, non-busy preview. */
  function update() {
    set("decode-waveform", app.caps.audioWaveform && !!recorder.result && !!audioUrl.url && !waveformAbort);
  }

  return { update, clear: clearAudio, show: showRecording };
}
