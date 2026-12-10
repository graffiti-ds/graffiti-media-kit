/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Configures the live camera preview and still image capture demonstrations.
 *
 * Coordinates the camera controller with the video preview, manages captured image
 * object URLs and synchronizes control availability with camera states, browser
 * capabilities and preview readiness.
 */

import { showTrackInfo, cameraKeys } from "../shared/track-info.js";
import { optionalNumber } from "../shared/form-values.js";
import { createObjectUrl } from "../shared/object-url.js";

/**
 * Initializes the camera demonstration and registers its event handlers and actions.
 *
 * The camera controller manages the acquired media stream, while this module manages
 * its presentation, captured image resources and user interaction.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - Shared application services.
 * @returns {{ update: () => void, cleanup: () => void }} Functions for updating
 *   control availability and releasing camera-related resources.
 */
export function setupCamera(app) {
  const { $, action, updateControls, set, camera, stateEvent } = app;
  const preview = $("preview");

  // Object URL shared by the captured image preview and its download link.
  const photoUrl = createObjectUrl();

  // Prevent overlapping still image capture operations. Keep this guard until the native
  // operation settles, even if cleanup has already detached its stream.
  let photoPending = false;

  /**
   * Clears the captured image presentation and releases its associated object URL.
   *
   * The live camera preview and camera session remain unaffected.
   */
  function clearPhoto() {
    $("photo").removeAttribute("src");
    $("photo-download").removeAttribute("href");
    $("photo-result").hidden = true;
    photoUrl.clear();
  }

  // Synchronize the camera preview and video track settings with controller events.
  camera.subscribe((event) => {
    stateEvent("camera", event);

    // Detach the preview when the camera session has ended.
    if (camera.state === "idle") preview.srcObject = null;

    if (event.type === "state") showTrackInfo("camera-settings", camera.stream?.getVideoTracks()[0], cameraKeys);
  });

  // Start the camera using the selected device and preferred facing direction.
  action(
    "camera-start",
    async () => {
      const current = app.generation;

      const deviceId = $("camera-device").value;
      const s = await camera.start({
        ...(deviceId ? { deviceId } : {}),
        facingMode: /** @type {"user" | "environment"} */ ($("live-facing").value)
      });

      // Attach the acquired stream only if it still belongs to the current camera session.
      // The session may have been stopped or replaced during asynchronous startup.
      if (current !== app.generation || camera.stream !== s) return;
      preview.srcObject = s;
      try {
        await preview.play();
      } catch (error) {
        // A stopped or replaced preview must not report a late playback failure.
        if (current === app.generation && camera.stream === s) throw error;
        return;
      }

      // Refresh device information after camera access may have exposed device labels.
      // Skip the refresh if application cleanup has invalidated this operation.
      if (current === app.generation && camera.stream === s) await app.devices.refreshDevices();
    },
    { blockedDuringProbe: true }
  );

  // Frame-based image capture becomes available once the preview contains video data.
  preview.addEventListener("loadeddata", updateControls);

  action("camera-stop", () => camera.stop());

  // Different capture methods have different browser and preview requirements.
  $("photo-method").addEventListener("change", updateControls);

  // Capture a still image using the selected method and optional encoding parameters.
  action(
    "camera-photo",
    async () => {
      const trackStream = camera.stream;
      const current = app.generation;

      photoPending = true;
      updateControls();

      try {
        const mimeType = /** @type {"image/png" | "image/jpeg" | "image/webp" | ""} */ ($("photo-mime").value);
        const quality = optionalNumber($("photo-quality").value);
        const maxWidth = optionalNumber($("photo-width").value);
        const maxHeight = optionalNumber($("photo-height").value);
        const file = await camera.captureStill({
          preview,
          method: /** @type {import("../../../dist/index.js").StillPhotoMethod} */ ($("photo-method").value),
          ...(mimeType ? { mimeType } : {}),
          ...(quality === undefined ? {} : { quality }),
          ...(maxWidth === undefined ? {} : { maxWidth }),
          ...(maxHeight === undefined ? {} : { maxHeight })
        });

        // Ignore captured images belonging to an obsolete camera session or application
        // generation. Asynchronous capture may complete after the camera has been stopped.
        if (camera.stream !== trackStream || current !== app.generation) return;

        // Release the previous image before creating a replacement object URL.
        clearPhoto();

        const url = photoUrl.replace(file);

        // Reuse the same object URL for image presentation and downloading the captured file.
        $("photo").src = url;
        $("photo-download").href = url;
        $("photo-download").download = file.name;

        // Display the actual encoded MIME type and file size rather than the requested format.
        $("photo-details").textContent = `${file.type || "Unknown format"} · ${file.size.toLocaleString()} bytes`;
        $("photo-result").hidden = false;

        // Record only the captured file size, not the image content or filename.
        app.log.add("camera", "captured", { bytes: file.size });
      } catch (error) {
        if (current === app.generation && camera.stream === trackStream) throw error;
      } finally {
        // Restore control availability regardless of whether capture succeeded or failed.
        photoPending = false;
        updateControls();
      }
    },
    { blockedDuringProbe: true }
  );

  /**
   * Updates camera action availability based on browser capabilities, controller state
   * and the selected still image capture method.
   *
   * Native capture requires browser support for still image capture. Frame-based capture
   * requires a video preview containing current frame data. Automatic capture can use
   * either mechanism, depending on their availability.
   */
  function update() {
    set("camera-start", app.caps.getUserMedia && camera.state === "idle");
    set("camera-stop", camera.state !== "idle");

    const photoMethod = $("photo-method").value;

    // Require an active camera session and prevent concurrent capture operations.
    // A preview readyState of at least 2 corresponds to HAVE_CURRENT_DATA.
    set(
      "camera-photo",
      camera.state === "active" &&
        !photoPending &&
        (photoMethod === "native"
          ? app.caps.nativeStillCapture
          : preview.readyState >= 2 || (photoMethod === "auto" && app.caps.nativeStillCapture))
    );
  }

  /**
   * Stops the camera session and releases its presentation resources.
   *
   * Detaches the live video stream and revokes the captured image object URL.
   * The camera controller remains available for subsequent playground sessions.
   */
  function cleanup() {
    try {
      camera.stop();
    } finally {
      preview.srcObject = null;
      clearPhoto();
    }
  }

  return { update, cleanup };
}
