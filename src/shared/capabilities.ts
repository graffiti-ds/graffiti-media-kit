/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides passive browser media capability and permission inspection.
 *
 * Applications can use these utilities to determine which media features should be offered
 * before attempting to acquire hardware, open native pickers or start recognition sessions.
 *
 * Capability inspection identifies exposed browser APIs rather than guaranteeing successful
 * execution. Actual availability depends on permissions, connected devices, browser policies
 * and platform-specific implementations.
 *
 * Neither capability nor permission inspection requests access to camera or microphone
 * hardware. Native picker availability is deliberately reported as unknown because browsers
 * do not provide reliable APIs for inspecting the acquisition sources offered by the platform.
 *
 * Both inspection functions can be called outside browser environments.
 */

import { speechConstructor } from "../speech/speech-api.js";
import { nativePhotoAvailable } from "../camera/image-capture.js";
import { AUDIO_MIME_TYPES } from "../audio/audio-format.js";

/**
 * Read-only snapshot of media-related capabilities exposed by the current environment.
 *
 * Boolean properties indicate whether the corresponding browser APIs or API members are
 * available. They do not establish that permissions have been granted, compatible hardware
 * is connected or a particular operation will succeed.
 *
 * Applications should use this information to adapt their user interfaces while continuing
 * to handle errors when invoking individual media operations.
 */
export interface MediaCapabilities {
  /** Whether the current environment provides a browser window and document. */
  readonly browser: boolean;

  /**
   * Whether the browser reports the current document as a secure context.
   *
   * Secure contexts are generally required for camera acquisition, microphone access
   * and other sensitive browser capabilities.
   */
  readonly secureContext: boolean;

  /** Whether the browser supports the native HTML file input type. */
  readonly fileInput: boolean;

  /**
   * Whether HTML file inputs expose the capture attribute through their DOM interface.
   *
   * This indicates support for a camera capture hint, not whether the operating system
   * will actually offer a camera as an acquisition source.
   */
  readonly captureHint: boolean;

  /** Whether the native media device enumeration method is available. */
  readonly enumerateDevices: boolean;

  /**
   * Whether the native API for acquiring camera and microphone streams is available.
   *
   * Does not indicate whether compatible devices are connected or access is permitted.
   */
  readonly getUserMedia: boolean;

  /**
   * Whether MediaDevices exposes the native devicechange event handler property.
   *
   * Actual event delivery depends on browser implementation and permission policies.
   */
  readonly deviceChange: boolean;

  /** Whether the native MediaRecorder API is available for recording media streams. */
  readonly mediaRecorder: boolean;

  /** Whether the native Web Audio context is available for live audio analysis. */
  readonly audioLevel: boolean;

  /**
   * Whether the browser exposes the native ImageCapture still photography API.
   *
   * Successful still image capture also depends on the selected camera track and
   * underlying hardware capabilities.
   */
  readonly nativeStillCapture: boolean;

  /**
   * Whether the native offline audio context is available for decoding audio files.
   *
   * Individual audio formats may still be unsupported by the browser's decoder.
   */
  readonly audioWaveform: boolean;

  /** Whether the standard or vendor-prefixed native speech recognition API is available. */
  readonly speechRecognition: boolean;

  /**
   * Whether the native speech recognition prototype exposes the local processing property.
   *
   * Does not guarantee that on-device recognition can be enabled or that the required
   * language resources are available.
   */
  readonly localSpeech: boolean;

  /** Whether the experimental native speech language availability query is exposed. */
  readonly speechLanguageAvailability: boolean;

  /** Whether the experimental native language resource installation method is exposed. */
  readonly speechLanguageInstall: boolean;

  /**
   * Availability of a native camera picker.
   *
   * Always unknown because browsers do not reliably expose the acquisition sources that
   * will be presented by the operating system when opening a native file picker.
   */
  readonly nativeCameraPicker: "unknown";

  /**
   * Availability of a native photo library picker.
   *
   * Always unknown because access to the operating system's photo library cannot be
   * reliably determined through browser capability inspection.
   */
  readonly nativePhotoLibrary: "unknown";

  /**
   * Audio recording MIME types reported as supported by the browser.
   *
   * Formats are selected from the library's default MIME type candidates, preserving
   * their preference order. An empty array indicates that none of these candidates were
   * reported as supported or that format probing is unavailable.
   *
   * A positive format support result does not guarantee successful recorder initialization.
   */
  readonly audioMimeTypes: readonly string[];
}

/**
 * Inspects the media-related APIs exposed by the current execution environment.
 *
 * Capability detection is performed at invocation time rather than during module
 * initialization. This allows the library to be imported safely in server-side rendering
 * environments and other runtimes without a browser document.
 *
 * The inspection uses API presence checks, a detached HTML input element and native
 * recording format support queries. It does not open pickers, acquire media streams,
 * initialize recognition sessions or request permissions.
 *
 * Outside browser environments, browser-dependent capabilities are reported as false,
 * recording format candidates are empty and native picker availability remains unknown.
 *
 * The returned snapshot and its recording MIME type array are frozen. Applications should
 * obtain a new snapshot when they need to inspect the current environment again.
 *
 * @returns Immutable snapshot of the media capabilities exposed by the current environment.
 */
export function getMediaCapabilities(): MediaCapabilities {
  const browser = typeof window !== "undefined" && typeof document !== "undefined";

  // Inspect native file input capabilities without attaching an input to the document
  // or activating the operating system's file picker.
  const input = browser ? document.createElement("input") : undefined;
  if (input) input.type = "file";

  // Resolve optional browser APIs only when a browser document is available.
  const devices = browser ? globalThis.navigator?.mediaDevices : undefined;
  const speech = browser ? speechConstructor() : undefined;
  const recorder = browser && typeof MediaRecorder !== "undefined";

  return Object.freeze({
    browser,
    secureContext: browser ? globalThis.isSecureContext === true : false,
    fileInput: input?.type === "file",
    captureHint: !!input && "capture" in input,

    // The presence of HTML capture hints does not reveal the acquisition sources that
    // the operating system will actually present to the user.
    nativeCameraPicker: "unknown" as const,
    nativePhotoLibrary: "unknown" as const,

    enumerateDevices: typeof devices?.enumerateDevices === "function",
    getUserMedia: typeof devices?.getUserMedia === "function",
    deviceChange: !!devices && "ondevicechange" in devices,
    mediaRecorder: recorder,

    // Probe the default recording candidates without constructing a native recorder.
    // Preserve their preference order and return an empty list when probing is unavailable.
    audioMimeTypes: Object.freeze(
      recorder && typeof MediaRecorder.isTypeSupported === "function"
        ? AUDIO_MIME_TYPES.filter((type) => MediaRecorder.isTypeSupported(type))
        : []
    ),

    audioLevel: browser && typeof AudioContext !== "undefined",
    nativeStillCapture: browser && nativePhotoAvailable(),
    audioWaveform: browser && typeof OfflineAudioContext !== "undefined",
    speechRecognition: !!speech,

    // Inspect experimental speech recognition capabilities without constructing or
    // starting a native recognizer.
    localSpeech: !!speech && "processLocally" in speech.prototype,
    speechLanguageAvailability: typeof speech?.available === "function",
    speechLanguageInstall: typeof speech?.install === "function"
  });
}

/**
 * Queries the current permission state for camera or microphone access.
 *
 * Uses the native Permissions API to inspect existing permissions without requesting
 * access to the corresponding hardware or displaying a permission prompt.
 *
 * Possible results are:
 *
 * - `granted`: The browser reports that permission has been granted.
 * - `denied`: The browser reports that permission has been denied.
 * - `prompt`: The browser may request permission when the associated API is invoked.
 * - `unknown`: Permission inspection is unavailable, unsupported or has failed.
 *
 * Support for camera and microphone permission queries varies between browsers.
 * An unknown result must not be interpreted as permission denial.
 *
 * Even a granted permission state does not guarantee successful hardware acquisition.
 * Devices may be unavailable, disconnected or restricted by other browser policies.
 *
 * @param kind - Media permission to inspect, either camera or microphone.
 * @returns A promise resolving to the native permission state or "unknown".
 */
export async function getMediaPermission(kind: "camera" | "microphone"): Promise<PermissionState | "unknown"> {
  // Permission inspection is optional and must remain safe outside browser environments.
  if (typeof window === "undefined" || !globalThis.navigator?.permissions) return "unknown";

  try {
    return (await navigator.permissions.query({ name: kind as PermissionName })).state;
  } catch {
    // Some browsers expose the Permissions API but reject individual media permission
    // descriptors. Treat failed inspection as unknown rather than permission denial.
    return "unknown";
  }
}
