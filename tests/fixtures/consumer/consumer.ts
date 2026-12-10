/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Verifies the installed MediaKit package's public API and TypeScript declarations
 * from a consumer's perspective.
 *
 * Includes positive type checks and expected compilation errors to detect accidental
 * changes to public contracts, configuration restrictions and readonly snapshots.
 */

import {
  getMediaCapabilities,
  createAudioRecorder,
  createSpeechRecognizer,
  audioFileExtension,
  getTransferFiles,
  hasTransferFiles,
  getFileSelectionActions,
  selectAttachments,
  type FileSelectionAction,
  type FileSelectionStrategy
} from "@stuebersystems/graffiti-media-kit";

// Verify environment-independent imports and operations.
if (getMediaCapabilities().browser !== false) throw new Error("SSR capability mismatch");
if (getTransferFiles(null).length || hasTransferFiles(undefined)) throw new Error("Unexpected SSR transfer data");

const recorder = createAudioRecorder();

if (recorder.state !== "idle") throw new Error("Unexpected state");

recorder.dispose();
createSpeechRecognizer().dispose();

if (audioFileExtension("audio/mp4") !== "m4a") throw new Error("Unexpected extension");

import {
  MediaError,
  createAudioLevelMonitor,
  probeAudioRuntime,
  probeMicrophone,
  probeCamera,
  probeVideoFrames,
  createCameraController,
  measureAudioLevel,
  getClipboardFiles,
  getDroppedFiles,
  createAudioWaveform,
  measureAudioWaveform,
  getMediaTrackInfo,
  getSupportedMediaConstraints
} from "@stuebersystems/graffiti-media-kit";

import type {
  AudioRecorderOptions,
  SpeechRecognitionOptions,
  AudioLevelOptions,
  AudioRuntimeProbeOptions,
  AudioRuntimeDetails,
  CameraRuntimeDetails,
  CameraRuntimeProbeOptions,
  DeviceRuntimeProbeOptions,
  MicrophoneRuntimeDetails,
  VideoFrameDetails,
  VideoFrameProbeOptions,
  MediaErrorCode,
  MediaOperation,
  MediaRuntimeStatus,
  MediaRuntimeResult,
  MediaHealth,
  MediaHealthReason,
  MediaHealthSnapshot,
  MediaHealthObservable,
  AudioRecorderDefaults,
  CameraDefaults,
  AudioLevelDefaults,
  SpeechRecognitionDefaults,
  MediaCapabilities,
  MediaSessionOptions,
  MediaFinalizationOptions,
  AudioRecording,
  SpeechResult,
  AudioWaveform,
  AudioWaveformOptions,
  AudioFormatPolicy,
  StillPhotoOptions,
  MediaTrackInfo,
  SpeechRecognitionEvent,
  SpeechActivityEventType,
  SpeechTerminationReason,
  SpeechTermination
} from "@stuebersystems/graffiti-media-kit";

// Verify compatibility with native DOM events and file types.
function onPaste(event: ClipboardEvent): File[] {
  return getClipboardFiles(event);
}

function onDrop(event: DragEvent): File[] {
  return getDroppedFiles(event);
}

const files: File[] = getTransferFiles(null);
const hasFiles: boolean = hasTransferFiles(undefined);

// @ts-expect-error Transfer helpers require native data transfer objects.
getTransferFiles("image/png");

// Verify session options, deadline configuration and audio context state types.
const options: AudioRecorderOptions = { maxBytes: 1000, startupTimeoutMs: 2000, stopTimeoutMs: 1000 };
const speech: SpeechRecognitionOptions = {
  language: "de-DE",
  policy: "local-only",
  startupTimeoutMs: 2000,
  stopTimeoutMs: 1000
};
const monitorOptions: AudioLevelOptions = { startupTimeoutMs: 2000 };

const monitor = createAudioLevelMonitor();
const contextState: AudioContextState | "interrupted" | undefined = monitor.contextState;
const resume: () => Promise<void> = monitor.resume;
const emptyRecording: MediaErrorCode = "empty-recording";

// Verify operation-specific errors and extensible runtime observations.
const operation: MediaOperation = "audio-context-resume";
const runtimeStatus: MediaRuntimeStatus = "timeout";
const runtimeError = new MediaError("timeout", "Resume timed out", undefined, operation);
const runtimeResult: MediaRuntimeResult<{ clockAdvancing: boolean }> = {
  operation,
  status: runtimeStatus,
  details: { clockAdvancing: false },
  error: runtimeError
};
// @ts-expect-error Diagnostic operation identifiers are restricted to known values.
new MediaError("timeout", "Unknown operation", undefined, "unknown-operation");
// @ts-expect-error Runtime observations are readonly snapshots.
runtimeResult.status = "available";
// @ts-expect-error Error operation identifiers are readonly.
runtimeError.operation = "audio-context-close";

// Verify reusable factory defaults independently of session-specific options.
const recDefaults: AudioRecorderDefaults = { progressIntervalMs: 200, maxBytes: 1000 };
const cameraDefaults: CameraDefaults = { facingMode: "environment" };
const levelDefaults: AudioLevelDefaults = { fftSize: 512 };
const speechDefaults: SpeechRecognitionDefaults = {
  language: "de-DE",
  policy: "local-preferred",
  maxRestarts: 2,
  restartDelayMs: 300,
  maxDurationMs: 60_000
};

const signal = new AbortController().signal;
const sessionOptions: MediaSessionOptions = { signal };
const finalization: MediaFinalizationOptions = { signal, stopTimeoutMs: 500 };

const configuredRecorder = createAudioRecorder(recDefaults);
const camera = createCameraController(cameraDefaults);
const configuredMonitor = createAudioLevelMonitor(levelDefaults);
const recognizer = createSpeechRecognizer(speechDefaults);

// Health observation is shared by all controllers and independent of lifecycle events.
for (const controller of [
  configuredRecorder,
  camera,
  configuredMonitor,
  recognizer
] satisfies MediaHealthObservable[]) {
  const snapshot: MediaHealthSnapshot = controller.health;
  const status: MediaHealth = snapshot.status;
  const reason: MediaHealthReason | undefined = snapshot.reason;
  const unsubscribe = controller.subscribeHealth((health) => {
    const next: MediaHealth = health.status;
    void next;
  });
  unsubscribe();
  void status;
  void reason;
  // @ts-expect-error Health snapshots are readonly.
  snapshot.status = "failed";
}

// Verify that controllers accept shared session options and explicit remote authorization.
void camera.start(sessionOptions);
void configuredMonitor.start(sessionOptions);
void configuredRecorder.start(finalization);
void recognizer.start({ allowRemote: true, signal });

// Verify completion promises, termination snapshots and recognition event types.
const completed: Promise<AudioRecording> | undefined = configuredRecorder.completion;
const text: Promise<SpeechResult> | undefined = recognizer.completion;
const termination: SpeechTermination | undefined = recognizer.termination;
const reason: SpeechTerminationReason = "duration-limit";
const activity: SpeechActivityEventType = "speech-start";

recognizer.subscribe((event: SpeechRecognitionEvent) => {
  // Discriminated event types expose the corresponding payload after narrowing.
  if (event.type === "result") {
    const delta: string = event.finalizedTranscript;

    // @ts-expect-error Finalized deltas are readonly.
    event.finalizedSegments.push(event.finalizedSegments[0]!);
  }

  if (event.type === "terminated") {
    const why: SpeechTerminationReason = event.termination.reason;

    // @ts-expect-error Terminal snapshots are readonly.
    event.termination.restarts = 0;
  }
});

// @ts-expect-error Restart count must be numeric.
createSpeechRecognizer({ maxRestarts: "2" });

// Verify capability inspection, still image capture and audio waveform contracts.
const caps: MediaCapabilities = getMediaCapabilities();
const photoOptions: StillPhotoOptions = { method: "auto", maxWidth: 800, quality: 0.9 };
const photo: Promise<File> = camera.captureStill(photoOptions);
const policy: AudioFormatPolicy = "preferred";
const waveformOptions: AudioWaveformOptions = { sampleCount: 100, signal };
const waveform: Promise<AudioWaveform> = createAudioWaveform(new Blob(), waveformOptions);
const peaks: AudioWaveform = measureAudioWaveform(new Float32Array());

// Verify interoperability with native media track and constraint types.
const trackInfo: MediaTrackInfo = getMediaTrackInfo(new MediaStream().getTracks()[0]!);
const supported: MediaTrackSupportedConstraints = getSupportedMediaConstraints();

// @ts-expect-error Waveform snapshots are readonly.
peaks[0] = 1;

// @ts-expect-error Unsupported format policy.
const invalidPolicy: AudioFormatPolicy = "automatic";

// Recording metadata must expose the actual MIME type and size.
if (configuredRecorder.result) {
  const type: string = configuredRecorder.result.mimeType;
  const size: number = configuredRecorder.result.size;
}

// Verify that public snapshots cannot be modified by consumers.

// @ts-expect-error Capability snapshots are readonly.
caps.browser = true;

// @ts-expect-error Audio samples are readonly.
measureAudioLevel(new Float32Array()).peak = 1;

// Verify that session-specific settings cannot become reusable factory defaults.

// @ts-expect-error Remote authorization is session-specific.
createSpeechRecognizer({ language: "de", allowRemote: true });

// @ts-expect-error Signals must be passed to start().
createCameraController({ signal });

// @ts-expect-error Borrowed streams must be passed to start().
createAudioRecorder({ stream: new MediaStream() });

// Verify rejection of unsupported configuration values.

// @ts-expect-error Invalid policy.
const invalid: SpeechRecognitionOptions = { language: "de-DE", policy: "remote-only" };

// @ts-expect-error Duration must be numeric.
const bad: AudioRecorderOptions = { maxDurationMs: "1000" };

// Verify the explicit audio runtime probe contract and readonly observation details.
const probeOptions: AudioRuntimeProbeOptions = { timeoutMs: 2000, signal: new AbortController().signal };
const audioProbe: Promise<MediaRuntimeResult<AudioRuntimeDetails>> = probeAudioRuntime(probeOptions);
void audioProbe.then((result) => {
  if (result.details) {
    // @ts-expect-error Runtime observation details are readonly.
    result.details.clockAdvancing = false;
  }
});
const stallOptions: AudioLevelOptions = { stallTimeoutMs: 1500 };
void stallOptions;

// Verify acquisition probes and non-owning video observation contracts.
const micProbeOptions: DeviceRuntimeProbeOptions = { deviceId: "mic", timeoutMs: 2000, signal };
const cameraProbeOptions: CameraRuntimeProbeOptions = {
  verifyFrames: true,
  constraints: { facingMode: "environment" }
};
const framesProbeOptions: VideoFrameProbeOptions = { requireProgress: true, signal };
const micProbe: Promise<MediaRuntimeResult<MicrophoneRuntimeDetails>> = probeMicrophone(micProbeOptions);
const cameraProbe: Promise<MediaRuntimeResult<CameraRuntimeDetails>> = probeCamera(cameraProbeOptions);
const framesProbe: Promise<MediaRuntimeResult<VideoFrameDetails>> = probeVideoFrames(
  document.createElement("video"),
  framesProbeOptions
);
void micProbe;
void cameraProbe;
void framesProbe.then((result) => {
  if (result.details) {
    // @ts-expect-error Frame observation details are readonly.
    result.details.width = 100;
  }
});
// @ts-expect-error Frame verification must be boolean.
void probeCamera({ verifyFrames: "yes" });

// Verify the language operation deadline and cancellation contract.
import {
  getSpeechLanguageAvailability,
  installSpeechLanguages,
  type SpeechLanguageOptions,
  type SpeechLanguageAvailability
} from "@stuebersystems/graffiti-media-kit";
const languageOptions: SpeechLanguageOptions = { languages: ["de-DE"], quality: "dictation", timeoutMs: 5000, signal };
const availability: Promise<SpeechLanguageAvailability> = getSpeechLanguageAvailability(languageOptions);
const installed: Promise<boolean> = installSpeechLanguages(languageOptions);
void availability;
void installed;
// @ts-expect-error Language operation deadlines must be numeric.
void getSpeechLanguageAvailability({ languages: ["de-DE"], timeoutMs: "5000" });

// Verify the native attachment presentation policy and selection contract.
const selectionStrategy: FileSelectionStrategy = "native";
const selectionActions: readonly FileSelectionAction[] = getFileSelectionActions(selectionStrategy);
const attachments: Promise<File[]> = selectAttachments({ multiple: true, accept: "image/*,.pdf", signal });
void attachments;
// @ts-expect-error Selection action lists are readonly.
selectionActions.push("files");
// @ts-expect-error Native attachment selection does not accept a camera hint.
void selectAttachments({ capture: "environment" });
// @ts-expect-error A dedicated photo-library selection strategy does not exist.
getFileSelectionActions("photo-library");
