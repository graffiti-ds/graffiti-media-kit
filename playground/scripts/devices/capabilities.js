/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Configures browser capability detection, media permission reporting and device discovery
 * for the playground.
 *
 * Presents the available media APIs, populates recording format and device selectors,
 * and observes changes to the available media devices without requesting camera or
 * microphone access.
 */

import {
  getMediaCapabilities,
  getMediaPermission,
  enumerateMediaDevices,
  observeMediaDevices
} from "../../../dist/index.js";

/**
 * Initializes capability reporting and media device discovery.
 *
 * Provides functions for refreshing browser capabilities, permission states and device
 * selectors, as well as managing the device change subscription.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - The shared playground application context.
 * @returns {{
 *   showCapabilities: () => void,
 *   refreshDevices: () => Promise<void>,
 *   startObserving: () => void,
 *   stopObserving: () => void
 * }} Functions for managing capability presentation and device discovery.
 */
export function setupCapabilities(app) {
  const { $, action, report } = app;

  // Identifies the most recent refresh operation and prevents outdated asynchronous
  // responses from overwriting newer permission or device information.
  let refreshId = 0;

  // Holds the unsubscribe function for the active device change subscription.
  /** @type {(() => void) | undefined} */
  let unobserve;

  /**
   * Displays the current browser capability snapshot and updates the recording format selector.
   *
   * Capability reporting distinguishes exposed, unavailable and unknown features.
   * An exposed API does not necessarily imply that the corresponding permission has
   * been granted or that the required hardware is available.
   */
  function showCapabilities() {
    app.log.capabilities(app.caps);

    const entries = {
      "Secure context": app.caps.secureContext,
      "File input": app.caps.fileInput,
      "Camera capture hint": app.caps.captureHint,
      "Native camera picker": app.caps.nativeCameraPicker,
      "Native photo library": app.caps.nativePhotoLibrary,
      "Media devices": app.caps.enumerateDevices,
      "Camera / microphone access": app.caps.getUserMedia,
      "Device change events": app.caps.deviceChange,
      "Audio recording": app.caps.mediaRecorder,
      "Audio level monitoring": app.caps.audioLevel,
      "Native still exposure": app.caps.nativeStillCapture,
      "Offline audio decoding": app.caps.audioWaveform,
      "Speech recognition": app.caps.speechRecognition,
      "On-device speech flag": app.caps.localSpeech,
      "Language availability query": app.caps.speechLanguageAvailability,
      "Language pack installation": app.caps.speechLanguageInstall
    };

    // Render capability names and values as a semantic description list.
    $("capabilities").replaceChildren(
      ...Object.entries(entries).flatMap(([key, value]) => {
        const dt = document.createElement("dt");
        dt.textContent = key;

        const dd = document.createElement("dd");
        dd.textContent = value === true ? "Exposed" : value === false ? "Not exposed" : "Unknown";

        return [dt, dd];
      })
    );

    $("formats").textContent =
      `Supported recording candidates: ${app.caps.audioMimeTypes.join(", ") || "none reported"}`;

    // Rebuild the format selector from the reported recording candidates. Preserve the
    // previous selection when it remains available; otherwise use automatic negotiation.
    const selected = $("mime").value;

    $("mime").replaceChildren(new Option("Automatic", ""));

    for (const type of app.caps.audioMimeTypes) $("mime").append(new Option(type, type));

    if ([...$("mime").options].some((option) => option.value === selected)) $("mime").value = selected;
  }

  /**
   * Refreshes camera and microphone permission states and available input devices.
   *
   * Permission queries and device enumeration are passive operations. Device labels
   * and identifiers may be restricted until the application has obtained media access.
   *
   * Each refresh invalidates previous pending refresh operations. Results are applied
   * only while the operation remains current.
   *
   * @returns {Promise<void>} Resolves when the current refresh has completed or has
   *   been superseded by another operation.
   * @throws {Error} If permission inspection or device enumeration fails.
   */
  async function refreshDevices() {
    const id = ++refreshId;
    const generation = app.generation;
    const current = () => id === refreshId && generation === app.generation;

    try {
      // Query both permission states concurrently without requesting media access.
      const [cameraPermission, micPermission] = await Promise.all([
        getMediaPermission("camera"),
        getMediaPermission("microphone")
      ]);

      // Ignore permission results invalidated by a newer refresh or cleanup.
      if (!current()) return;

      app.log.permissions(cameraPermission, micPermission);

      $("permissions").textContent = `Camera permission: ${cameraPermission} · Microphone permission: ${micPermission}`;

      // Permission information can still be displayed when device enumeration is unavailable.
      if (!app.caps.enumerateDevices) return;

      const devices = await enumerateMediaDevices();

      if (!current()) return;

      // Record only the number of enumerated devices, not their labels or identifiers.
      app.log.add("devices", "enumerated", { count: devices.length });

      // Populate camera and microphone selectors using the same filtering and selection logic.
      for (const [select, kind, label] of /** @type {const} */ ([
        ["camera-device", "videoinput", "camera"],
        ["mic-device", "audioinput", "microphone"]
      ])) {
        const element = /** @type {HTMLSelectElement} */ ($(select));
        const previous = element.value;

        // An empty selection allows the browser to choose its default input device.
        element.replaceChildren(new Option(`Default ${label}`, ""));

        // Include only devices of the requested kind with an available device identifier.
        // Use numbered fallback labels when the browser has not exposed device names.
        devices
          .filter((device) => device.kind === kind && device.deviceId)
          .forEach((device, index) =>
            element.append(new Option(device.label || `${label} ${index + 1}`, device.deviceId))
          );

        // Preserve the selected device when it is still available. If it has disappeared,
        // the selector remains on the default device option.
        if ([...element.options].some((option) => option.value === previous)) element.value = previous;
      }
    } catch (error) {
      if (current()) throw error;
    }
  }

  /**
   * Starts observing changes to the available media devices.
   *
   * Device change notifications trigger a refresh of permission states and device
   * selectors. Repeated calls do not create additional subscriptions while an existing
   * subscription remains active.
   *
   * Subscription and refresh failures are reported through the application's diagnostic
   * and error reporting mechanisms.
   */
  function startObserving() {
    if (unobserve || !app.caps.enumerateDevices) return;

    try {
      unobserve = observeMediaDevices(() => {
        app.log.add("devices", "changed");

        // Handle asynchronous refresh failures explicitly because device change callbacks
        // are not executed through the shared application action handler.
        refreshDevices().catch((error) => {
          app.log.error("devices", error);
          report(error);
        });
      });
    } catch (error) {
      app.log.error("devices", error);
      report(error);
    }
  }

  /**
   * Stops observing media device changes and invalidates pending refresh operations.
   *
   * Existing asynchronous permission and enumeration requests may still complete,
   * but their results will no longer update the playground.
   *
   * The subscription reference is cleared so that observation can be started again.
   */
  function stopObserving() {
    refreshId++;

    unobserve?.();
    unobserve = undefined;
  }

  // Register the manual refresh action. Reevaluate browser capabilities before updating
  // their presentation, establishing device observation and refreshing device information.
  action("refresh", async () => {
    app.caps = getMediaCapabilities();

    showCapabilities();
    startObserving();

    await refreshDevices();
  });

  return { showCapabilities, refreshDevices, startObserving, stopObserving };
}
