/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Composes the playground around one set of long-lived MediaKit controllers.
 *
 * The application owns the shared services and delegates feature-specific presentation to
 * independent modules. Initialization registers their actions before starting passive observation.
 */

import {
  createCameraController,
  createAudioRecorder,
  createAudioLevelMonitor,
  createSpeechRecognizer,
  getMediaCapabilities,
  isMediaCancellation
} from "../../../dist/index.js";
import { $, set } from "../shared/dom.js";
import { errorText } from "../shared/error-text.js";
import { setupDiagnostics } from "../diagnostics/diagnostic-view.js";
import { setupCapabilities } from "../devices/capabilities.js";
import { setupFileSelection } from "../files/file-selection.js";
import { setupCamera } from "../camera/camera.js";
import { setupAudio } from "../audio/audio.js";
import { setupSpeechRecognition } from "../speech/speech.js";
import { setupRuntime } from "../diagnostics/runtime.js";

import { createControls } from "./controls.js";
import { createActions } from "./actions.js";
import { createLifecycle } from "./lifecycle.js";

/**
 * Starts a playground instance for the current document.
 *
 * Each feature receives the same controller instances and action coordinator. Device and runtime
 * services are installed before lifecycle startup, so callbacks can resolve them on demand.
 * This function is called once by the browser entry point; it is not a restart operation.
 */
export function startApplication() {
  const log = setupDiagnostics($);
  /** @type {import("../../types.js").PlaygroundModule[]} */
  const modules = [];
  /** @param {string} message */
  const status = (message) => {
    $("status").textContent = message;
  };
  /** @type {import("../../types.js").ReportError} */
  const report = (error) => {
    if (!isMediaCancellation(error)) status(errorText(error));
  };

  const lifecycle = createLifecycle({
    modules,
    log,
    report,
    status,
    updateControls: () => controls.update(),
    getDevices: () => app.devices
  });
  const controls = createControls({
    $,
    set,
    modules,
    isCleaning: () => lifecycle.cleaning,
    isProbing: () => !!app.runtime?.pending
  });
  const action = createActions({ $, controls, lifecycle, log, report });
  const updateControls = controls.update;

  /**
   * Processes media controller events through shared playground mechanisms.
   *
   * Records supported events in the sanitized diagnostic history, updates the controller's
   * state indicator and reports errors through the global status message.
   *
   * Only state transitions require global control synchronization. Presentation-only
   * events such as progress, transcripts and activity do not affect availability.
   *
   * @param {string} name - The controller's playground identifier.
   * @param {import("../../types.js").ControllerEvent} event - The media controller event.
   */
  function stateEvent(name, event) {
    log.controller(name, event);

    if (event.type === "state") {
      $(`${name}-state`).textContent = event.state;
      updateControls();
    }
    if (event.type === "error") report(event.error);
  }

  // Controllers are created once. Construction does not request media permissions.
  /** @type {import("../../types.js").PlaygroundApplication} */
  const app = {
    get cleaning() {
      return lifecycle.cleaning;
    },
    get generation() {
      return lifecycle.generation;
    },
    $,
    set: controls.set,
    action,
    report,
    updateControls,
    stateEvent,
    log,
    caps: getMediaCapabilities(),
    camera: createCameraController(),
    recorder: createAudioRecorder(),
    monitor: createAudioLevelMonitor({ waveformSampleCount: 64 }),
    speech: createSpeechRecognizer(),
    // Device services are installed synchronously below before lifecycle startup.
    get devices() {
      return devices;
    }
  };

  // Device services must be available before initializing the media demonstrations.
  const devices = setupCapabilities(app);
  modules.push(setupFileSelection(app), setupCamera(app), setupAudio(app), setupSpeechRecognition(app));
  app.runtime = setupRuntime(app);
  modules.push(app.runtime);
  action("cleanup", lifecycle.cleanup);

  lifecycle.start(window);
}
