/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Compile-time contracts shared by the playground's JavaScript modules.
 *
 * JSDoc imports reference these declarations for type checking without adding runtime imports.
 * The static playground build excludes this file. Keep the element ID map synchronized with
 * index.html when changing controls; the integration tests verify this contract.
 */
import type * as Media from "../dist/index.js";

/** Native element types associated with the IDs in index.html. */
export interface PlaygroundElements {
  accept: HTMLInputElement;
  attachments: HTMLButtonElement;
  "audio-download": HTMLAnchorElement;
  "audio-heading": HTMLElement;
  "audio-result": HTMLElement;
  "camera-device": HTMLSelectElement;
  "camera-heading": HTMLElement;
  "camera-health": HTMLElement;
  "camera-photo": HTMLButtonElement;
  "camera-settings": HTMLElement;
  "camera-start": HTMLButtonElement;
  "camera-state": HTMLElement;
  "camera-stop": HTMLButtonElement;
  "cancel-picker": HTMLButtonElement;
  "cap-heading": HTMLElement;
  capabilities: HTMLElement;
  "capture-preference": HTMLElement;
  cleanup: HTMLButtonElement;
  "cleanup-heading": HTMLElement;
  "clear-files": HTMLButtonElement;
  continuous: HTMLInputElement;
  "decode-waveform": HTMLButtonElement;
  "diagnostic-clear": HTMLButtonElement;
  "diagnostic-count": HTMLElement;
  "diagnostic-events": HTMLElement;
  "diagnostic-export": HTMLButtonElement;
  "diagnostic-filter": HTMLSelectElement;
  "diagnostic-status": HTMLElement;
  "diagnostics-heading": HTMLElement;
  duration: HTMLInputElement;
  facing: HTMLSelectElement;
  "file-output": HTMLElement;
  "file-strategy": HTMLSelectElement;
  files: HTMLButtonElement;
  "files-heading": HTMLElement;
  final: HTMLTextAreaElement;
  "format-policy": HTMLSelectElement;
  formats: HTMLElement;
  interim: HTMLInputElement;
  lang: HTMLInputElement;
  "language-check": HTMLButtonElement;
  "language-install": HTMLButtonElement;
  "language-overview": HTMLElement;
  "language-status": HTMLElement;
  level: HTMLMeterElement;
  "level-output": HTMLElement;
  "level-resume": HTMLButtonElement;
  "level-start": HTMLButtonElement;
  "level-stop": HTMLButtonElement;
  "live-facing": HTMLSelectElement;
  "live-waveform": HTMLCanvasElement;
  media: HTMLButtonElement;
  "mic-device": HTMLSelectElement;
  "mic-settings": HTMLElement;
  mime: HTMLSelectElement;
  "monitor-health": HTMLElement;
  multiple: HTMLInputElement;
  "native-photo": HTMLButtonElement;
  partial: HTMLTextAreaElement;
  permissions: HTMLElement;
  photo: HTMLImageElement;
  "photo-details": HTMLElement;
  "photo-download": HTMLAnchorElement;
  "photo-height": HTMLInputElement;
  "photo-method": HTMLSelectElement;
  "photo-mime": HTMLSelectElement;
  "photo-quality": HTMLInputElement;
  "photo-result": HTMLElement;
  "photo-width": HTMLInputElement;
  playback: HTMLAudioElement;
  policy: HTMLSelectElement;
  preview: HTMLVideoElement;
  "probe-audio": HTMLButtonElement;
  "probe-audio-result": HTMLElement;
  "probe-camera": HTMLButtonElement;
  "probe-camera-frames": HTMLInputElement;
  "probe-camera-result": HTMLElement;
  "probe-cancel": HTMLButtonElement;
  "probe-microphone": HTMLButtonElement;
  "probe-microphone-result": HTMLElement;
  "probe-video": HTMLButtonElement;
  "probe-video-result": HTMLElement;
  "record-cancel": HTMLButtonElement;
  "record-health": HTMLElement;
  "record-pause": HTMLButtonElement;
  "record-progress": HTMLElement;
  "record-resume": HTMLButtonElement;
  "record-start": HTMLButtonElement;
  "record-state": HTMLElement;
  "record-stop": HTMLButtonElement;
  "recorded-waveform": HTMLCanvasElement;
  refresh: HTMLButtonElement;
  remote: HTMLInputElement;
  "runtime-heading": HTMLElement;
  size: HTMLInputElement;
  "speech-activity": HTMLElement;
  "speech-cancel": HTMLButtonElement;
  "speech-delta": HTMLTextAreaElement;
  "speech-duration": HTMLInputElement;
  "speech-heading": HTMLElement;
  "speech-health": HTMLElement;
  "speech-quality": HTMLSelectElement;
  "speech-restart-delay": HTMLInputElement;
  "speech-restarts": HTMLInputElement;
  "speech-start": HTMLButtonElement;
  "speech-state": HTMLElement;
  "speech-stop": HTMLButtonElement;
  "speech-termination": HTMLElement;
  status: HTMLElement;
  "transfer-hint": HTMLElement;
  "transfer-target": HTMLTextAreaElement;
  "waveform-status": HTMLElement;
}

/** Known IDs retain their DOM types; computed IDs use the generic element contract. */
export interface ElementLookup {
  <K extends keyof PlaygroundElements>(id: K): PlaygroundElements[K];
  (id: string): HTMLElement;
}

/** Native controls that expose a writable disabled property. */
export type DisableableControl = HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
/** Sets local control availability; the coordinator applies any global action restrictions. */
export type ControlLookup = (id: string, enabled: boolean) => void;
/** Optional restrictions applied in addition to the feature's local availability. */
export type ActionPolicy = { blockedDuringProbe?: boolean };
/** Registers a user action for execution through the shared action coordinator. */
export type ActionRegistrar = (id: string, handler: () => unknown, policy?: ActionPolicy) => void;
/** MediaKit controller events accepted by the shared state and diagnostic services. */
export type ControllerEvent =
  | Media.MediaSessionEvent
  | Media.AudioRecorderEvent
  | Media.AudioLevelEvent
  | Media.SpeechRecognitionEvent;
/** Routes an error to the shared status presentation. */
export type ReportError = (error: unknown) => void;
/** Lifecycle hooks implemented by a demonstration module and invoked by the application. */
export interface PlaygroundModule {
  /** Recomputes control availability from existing state without starting native operations. */
  update(): void;
  /** Initiates resource release; returns completion if asynchronous work remains. */
  cleanup(): void | Promise<void>;
}
/** Passive capability, permission and device discovery services shared by media demonstrations. */
export interface DeviceServices {
  showCapabilities(): void;
  refreshDevices(): Promise<void>;
  startObserving(): void;
  stopObserving(): void;
}
/** Explicit runtime checks additionally expose a global probe concurrency guard. */
export interface RuntimeModule extends PlaygroundModule {
  /** Remains true until the current probe settles, including after cancellation is requested. */
  readonly pending: boolean;
}
/** Inferred contract of the sanitized, DOM-independent diagnostic recorder. */
export type DiagnosticLog = ReturnType<typeof import("./scripts/diagnostics/diagnostic-log.js").createDiagnostics>;

/** Shared application services available to independent demonstration modules. */
export interface PlaygroundApplication {
  /** True while application-wide resource release is in progress. */
  readonly cleaning: boolean;
  /** Monotonically increasing cleanup generation used to reject obsolete async results. */
  readonly generation: number;
  $: ElementLookup;
  set: ControlLookup;
  action: ActionRegistrar;
  report: ReportError;
  updateControls(): void;
  stateEvent(name: string, event: ControllerEvent): void;
  log: DiagnosticLog;
  caps: Media.MediaCapabilities;
  camera: Media.CameraController;
  recorder: Media.AudioRecorder;
  monitor: Media.AudioLevelMonitor;
  speech: Media.SpeechRecognizer;
  devices: DeviceServices;
  runtime?: RuntimeModule;
}

/** Combines feature-specific availability and global interaction restrictions. */
export interface ControlCoordinator {
  register(id: string, policy?: ActionPolicy): void;
  set: ControlLookup;
  canRun(id: string): boolean;
  update(): void;
}

/** Dependencies required by the shared action registrar. */
export interface ActionContext {
  $: ElementLookup;
  controls: ControlCoordinator;
  lifecycle: { readonly generation: number };
  log: DiagnosticLog;
  report: ReportError;
}

/** Dependencies required to reconcile control availability across modules. */
export interface ControlContext {
  $: ElementLookup;
  set: ControlLookup;
  modules: PlaygroundModule[];
  isCleaning(): boolean;
  isProbing(): boolean;
}

/** Dependencies for cleanup, generation tracking and page lifecycle observation. */
export interface LifecycleContext {
  modules: PlaygroundModule[];
  log: DiagnosticLog;
  report: ReportError;
  status(message: string): void;
  updateControls(): void;
  getDevices(): DeviceServices;
}

/** Allowlisted scalar diagnostic properties; native objects and content are not retained. */
export type DiagnosticDetails = Record<string, string | number | boolean>;
/** Sanitized event before the history assigns its sequence and elapsed time. */
export interface DiagnosticEvent {
  source: string;
  type: string;
  details: DiagnosticDetails;
}
/** Retained diagnostic event with history-relative ordering and timing. */
export interface DiagnosticEntry extends DiagnosticEvent {
  /** Sequence within the current history, including entries removed by the capacity limit. */
  sequence: number;
  /** Milliseconds since history creation or the last clear, not a wall-clock timestamp. */
  elapsedMs: number;
}
/** Independent JSON-compatible report of retained events and the latest environment state. */
export interface DiagnosticSnapshot {
  schemaVersion: number;
  capabilities: Record<string, boolean | string | string[]>;
  permissions: DiagnosticDetails;
  capacity: number;
  /** Number of older events discarded since the last clear. */
  omitted: number;
  events: DiagnosticEntry[];
}
