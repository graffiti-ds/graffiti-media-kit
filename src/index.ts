/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Defines the public entry point of Graffiti MediaKit.
 *
 * The library exposes framework-independent browser media acquisition, recording, camera capture,
 * file selection, speech recognition and runtime diagnostics through a single package entry point.
 * Shared session, error and health contracts provide consistent application-facing semantics.
 *
 * Internal resource management and native API adapters are not exported here. Importing the package
 * does not acquire media hardware or start a media session.
 */

export { MediaError, isMediaCancellation } from "./shared/media-error.js";
export type { MediaErrorCode } from "./shared/media-error.js";
export type { MediaOperation, MediaRuntimeStatus, MediaRuntimeResult } from "./shared/media-runtime.js";
export type {
  MediaHealth,
  MediaHealthReason,
  MediaHealthSnapshot,
  MediaHealthObservable
} from "./shared/media-health.js";
export type {
  MediaSessionEvent,
  MediaSessionState,
  MediaSubscription,
  MediaSessionOptions,
  MediaFinalizationOptions
} from "./shared/media-session.js";
export { getMediaCapabilities, getMediaPermission } from "./shared/capabilities.js";
export type { MediaCapabilities } from "./shared/capabilities.js";
export { AUDIO_MIME_TYPES, selectAudioMimeType, audioFileExtension } from "./audio/audio-format.js";
export type { AudioFormatPolicy } from "./audio/audio-format.js";
export { configureFileInput, bindFileInput } from "./files/file-input.js";
export { hasTransferFiles, getTransferFiles, getClipboardFiles, getDroppedFiles } from "./files/file-transfer.js";
export {
  getFileSelectionActions,
  selectAttachments,
  selectFiles,
  selectMedia,
  capturePhoto
} from "./files/file-selection.js";
export type { FileSelectionStrategy, FileSelectionAction } from "./files/file-selection.js";
export type { FileSelectionOptions, MediaSelectionOptions } from "./files/file-input.js";
export {
  enumerateMediaDevices,
  observeMediaDevices,
  deviceConstraints,
  getSupportedMediaConstraints,
  getMediaTrackInfo
} from "./devices/media-devices.js";
export type { MediaTrackInfo } from "./devices/media-devices.js";
export { requestMediaStream, releaseMediaStream } from "./devices/media-stream.js";
export { probeMicrophone, probeCamera } from "./devices/device-runtime.js";
export type {
  DeviceRuntimeProbeOptions,
  CameraRuntimeProbeOptions,
  MicrophoneRuntimeDetails,
  CameraRuntimeDetails
} from "./devices/device-runtime.js";
export { probeVideoFrames } from "./camera/video-runtime.js";
export type { VideoFrameProbeOptions, VideoFrameDetails } from "./camera/video-runtime.js";
export { createCameraController } from "./camera/camera-controller.js";
export type { CameraController, CameraOptions, CameraDefaults } from "./camera/camera-controller.js";
export { captureVideoFrame } from "./camera/image-capture.js";
export type { StillImageOptions, StillPhotoOptions, StillPhotoMethod } from "./camera/image-capture.js";
export { createAudioRecorder } from "./audio/audio-recorder.js";
export type {
  AudioRecorder,
  AudioRecorderOptions,
  AudioRecorderDefaults,
  AudioRecorderEvent,
  AudioRecording
} from "./audio/audio-recorder.js";
export { probeAudioRuntime } from "./audio/audio-runtime.js";
export type { AudioRuntimeProbeOptions, AudioRuntimeDetails } from "./audio/audio-runtime.js";
export { measureAudioLevel } from "./audio/audio-level.js";
export type { AudioLevel } from "./audio/audio-level.js";
export { createAudioLevelMonitor } from "./audio/audio-level-monitor.js";
export type {
  AudioLevelMonitor,
  AudioLevelOptions,
  AudioLevelDefaults,
  AudioLevelEvent
} from "./audio/audio-level-monitor.js";
export { measureAudioWaveform, createAudioWaveform } from "./audio/audio-waveform.js";
export type { AudioWaveform, AudioWaveformOptions } from "./audio/audio-waveform.js";
export { createSpeechRecognizer } from "./speech/speech-recognizer.js";
export type {
  SpeechRecognizer,
  SpeechRecognitionOptions,
  SpeechRecognitionDefaults,
  SpeechRecognitionEvent,
  SpeechProcessingPolicy,
  SpeechActivityEventType,
  SpeechTerminationReason,
  SpeechTermination
} from "./speech/speech-recognizer.js";
export type { SpeechResult, SpeechSegment } from "./speech/speech-results.js";
export { getSpeechLanguageAvailability, installSpeechLanguages } from "./speech/speech-languages.js";
export type {
  SpeechLanguageOptions,
  SpeechLanguageAvailability,
  SpeechRecognitionQuality
} from "./speech/speech-languages.js";
