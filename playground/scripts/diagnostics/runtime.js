/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Demonstrates the difference between passive capability detection and active runtime checks.
 *
 * Controller health is observed independently of explicit probes. The playground coordinates
 * probe concurrency and presentation while MediaKit owns the native probe resources.
 */

import {
  probeAudioRuntime,
  probeMicrophone,
  probeCamera,
  probeVideoFrames,
  isMediaCancellation
} from "../../../dist/index.js";

/** Display labels for runtime observations, which describe the current environment. */
const labels = {
  available: "Available",
  unavailable: "Unavailable",
  blocked: "Blocked",
  interrupted: "Interrupted",
  timeout: "Timed out",
  unknown: "Unknown"
};
/** Display labels for health reported by the long-lived media controllers. */
const healthLabels = {
  unknown: "Not established",
  healthy: "Healthy",
  degraded: "Degraded",
  interrupted: "Interrupted",
  failed: "Failed"
};
/** Explanations of recognized health reasons without exposing native error details. */
const reasons = {
  "track-muted": "Media source temporarily muted",
  "context-suspended": "Audio context suspended",
  "context-interrupted": "Audio context interrupted",
  "processing-waiting": "Waiting for processing progress",
  "native-restart": "Waiting for native restart",
  "session-failed": "Session failed",
  "resource-release-failed": "Resource release failed"
};

/**
 * Presents explicit runtime checks and independent controller health observations.
 * Probes are serialized and never start during initialization. A probe of the existing
 * camera preview does not acquire another stream or take ownership of playback.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - Shared application services.
 * @returns {import("../../types.js").RuntimeModule} Runtime controls, cleanup and probe state.
 */
export function setupRuntime(app) {
  const { $, action, set, updateControls, log } = app;
  const controllers = { camera: app.camera, record: app.recorder, monitor: app.monitor, speech: app.speech };
  /** @type {{ abort: AbortController, generation: number, done?: Promise<void> } | undefined} */
  let pending;

  for (const kind of ["audio", "microphone", "camera", "video"]) $(`probe-${kind}-result`).textContent = "Not checked.";

  /**
   * Presents the latest health snapshot without changing the controller's lifecycle state.
   *
   * @param {string} name - The controller's playground identifier.
   * @param {import("../../../dist/index.js").MediaHealthSnapshot} health - Current health.
   */
  function renderHealth(name, health) {
    const reason = health.reason ? reasons[health.reason] : undefined;
    $(`${name}-health`).textContent = `${healthLabels[health.status] ?? "Unknown"}${reason ? ` · ${reason}` : ""}`;
  }

  for (const [name, controller] of Object.entries(controllers)) {
    renderHealth(name, controller.health);
    controller.subscribeHealth((health) => {
      renderHealth(name, health);
      log.add(name, "health", health);
    });
  }

  const idle = () => Object.values(controllers).every((controller) => controller.state === "idle");
  /**
   * Checks whether a runtime probe is safe to start alongside the current sessions.
   *
   * The video check inspects the active preview; all other probes require idle controllers.
   *
   * @param {string} kind - The runtime check identifier.
   */
  const canCheck = (kind) =>
    !pending &&
    !app.cleaning &&
    (kind === "video"
      ? app.camera.state === "active" && $("preview").srcObject === app.camera.stream
      : idle() && (kind === "audio" ? app.caps.audioLevel : app.caps.getUserMedia));

  /**
   * Formats recognized runtime observation fields without rendering arbitrary native metadata.
   *
   * @param {import("../../../dist/index.js").MediaRuntimeResult<unknown>} result - Probe outcome.
   * @returns {string} Human-readable status, operation and available observations.
   */
  function describe(result) {
    const details =
      /** @type {Partial<import("../../../dist/index.js").AudioRuntimeDetails & import("../../../dist/index.js").CameraRuntimeDetails & import("../../../dist/index.js").VideoFrameDetails>} */ (
        result.details ?? {}
      );
    const frames = details.frames ?? details;
    const parts = [labels[result.status] ?? "Unknown", result.operation];
    if (result.error) parts.push(result.error.code);
    if (details.contextState) parts.push(`Context: ${details.contextState}`);
    if (typeof details.clockAdvancing === "boolean")
      parts.push(`Clock advancing: ${details.clockAdvancing ? "yes" : "no"}`);
    if (details.trackReadyState) parts.push(`Track: ${details.trackReadyState}`);
    if (typeof details.muted === "boolean") parts.push(`Muted: ${details.muted ? "yes" : "no"}`);
    if (typeof frames.frameReceived === "boolean") parts.push(`Frame received: ${frames.frameReceived ? "yes" : "no"}`);
    if (typeof frames.framesAdvancing === "boolean")
      parts.push(`Frames advancing: ${frames.framesAdvancing ? "yes" : "no"}`);
    return parts.join(" · ");
  }

  /**
   * Starts one explicit runtime check and retains its guard until the operation settles.
   *
   * Cancellation requests abort the probe without immediately clearing its pending state.
   * The captured generation prevents results from a previous application lifetime from
   * being presented after cleanup. Native invocation stays inside the initiating click.
   *
   * @param {string} kind - The check identifier used to select its output and log source details.
   * @param {(signal: AbortSignal) => Promise<import("../../../dist/index.js").MediaRuntimeResult<unknown>>} probe
   *   - Starts the selected MediaKit probe using the supplied cancellation signal.
   * @returns {Promise<void> | undefined} The operation's completion, if a check could start.
   */
  function run(kind, probe) {
    if (!canCheck(kind)) return;
    /** @type {{ abort: AbortController, generation: number, done?: Promise<void> }} */
    const operation = { abort: new AbortController(), generation: app.generation };
    pending = operation;
    const output = $(`probe-${kind}-result`);
    output.textContent = "Checking…";
    updateControls();
    const current = () => pending === operation && operation.generation === app.generation;
    // Invoke immediately within the original click, not through a deferred microtask.
    operation.done = (async () => {
      try {
        const result = await probe(operation.abort.signal);
        if (!current()) return;
        output.textContent = describe(result);
        log.add("runtime", "probe", { kind, result });
      } catch (error) {
        if (!current()) return;
        if (isMediaCancellation(error)) {
          output.textContent = "Check cancelled.";
          log.add("runtime", "cancelled");
        } else {
          output.textContent = "Check failed.";
          log.error("runtime", error);
          app.report(error);
        }
      } finally {
        if (pending === operation) pending = undefined;
        updateControls();
      }
    })();
    return operation.done;
  }

  action("probe-audio", () => run("audio", (signal) => probeAudioRuntime({ signal })));
  action("probe-microphone", () =>
    run("microphone", (signal) => {
      const deviceId = $("mic-device").value;
      return probeMicrophone({ signal, ...(deviceId ? { deviceId } : {}) });
    })
  );
  action("probe-camera", () =>
    run("camera", (signal) => {
      const deviceId = $("camera-device").value;
      return probeCamera({
        signal,
        ...(deviceId ? { deviceId } : {}),
        constraints: { facingMode: $("live-facing").value },
        verifyFrames: $("probe-camera-frames").checked
      });
    })
  );
  action("probe-video", () => run("video", (signal) => probeVideoFrames($("preview"), { signal })));
  action("probe-cancel", () => pending?.abort.abort());

  /** Reapplies runtime check and cancellation availability without starting a probe. */
  function update() {
    for (const kind of ["audio", "microphone", "camera", "video"]) set(`probe-${kind}`, canCheck(kind));
    set("probe-camera-frames", !pending && !app.cleaning);
    set("probe-cancel", !!pending && !pending.abort.signal.aborted && !app.cleaning);
  }

  /**
   * Requests cancellation and clears the displayed results immediately.
   *
   * Returns the pending operation so application cleanup waits for native release to settle.
   * The probe itself clears the pending guard in its completion handler.
   */
  function cleanup() {
    const operation = pending;
    operation?.abort.abort();
    for (const kind of ["audio", "microphone", "camera", "video"])
      $(`probe-${kind}-result`).textContent = "Not checked.";
    return operation?.done;
  }

  return {
    update,
    cleanup,
    get pending() {
      return !!pending;
    }
  };
}
