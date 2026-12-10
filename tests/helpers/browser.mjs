/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides lightweight browser API doubles for deterministic media library tests in Node.js.
 *
 * The doubles simulate native API behavior, lifecycle events and resource ownership without
 * requiring physical media devices, browser permissions or external recognition services.
 */

import { mock } from "node:test";

/**
 * Simulates a MediaStreamTrack and records how often it is stopped.
 */
export class Track extends EventTarget {
  readyState = "live";
  muted = false;
  stopped = 0;

  /** Stops the track without emitting an ended event, matching native behavior. */
  stop() {
    this.stopped++;
    this.readyState = "ended";
  }

  /** Simulates an external track termination, such as device disconnection. */
  end() {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
}

/**
 * Creates a media stream double containing a single track of the requested kind.
 *
 * @param {string} kind - Media track kind, either audio or video.
 * @returns A stream double exposing its track for direct test inspection.
 */
export function stream(kind = "audio") {
  const track = new Track();

  return {
    track,
    getTracks: () => [track],
    getAudioTracks: () => (kind === "audio" ? [track] : []),
    getVideoTracks: () => (kind === "video" ? [track] : [])
  };
}

/**
 * Simulates a native file input, including picker activation, file selection and removal.
 */
export class Input extends EventTarget {
  type = "";
  accept = "";
  capture = "";
  multiple = false;
  hidden = false;
  disabled = false;
  files = [];
  value = "";

  setAttribute(name, value) {
    this[name] = value;
  }

  removeAttribute(name) {
    this[name] = "";
  }

  /** Records picker activation without opening a native dialog. */
  showPicker() {
    this.opened = true;
  }

  remove() {
    this.removed = true;
  }

  /** Simulates user selection and dispatches the corresponding change event. */
  select(files) {
    this.files = files;
    this.dispatchEvent(new Event("change"));
  }
}

/**
 * Installs a simulated browser environment for the lifetime of a test.
 *
 * Individual native APIs can be overridden to reproduce unsupported features, failures
 * or delayed operations. Original global property descriptors are restored during cleanup.
 *
 * @param {object} t - Node.js test context used to register cleanup.
 * @param {object} overrides - Optional replacements for simulated browser globals.
 * @returns The created file inputs and media device double for test inspection.
 */
export function browser(t, overrides = {}) {
  const old = new Map();
  const inputs = [];

  const devices = Object.assign(new EventTarget(), {
    getUserMedia: mock.fn(async (constraints) => stream(constraints.video ? "video" : "audio")),
    enumerateDevices: async () => [
      { kind: "audioinput", deviceId: "mic" },
      { kind: "videoinput", deviceId: "cam" }
    ],
    ondevicechange: null
  });

  // Preserve property descriptors so existing globals can be restored exactly.
  for (const [key, value] of Object.entries({
    window: {},
    document: Object.assign(new EventTarget(), {
      visibilityState: "visible",
      createElement: () => {
        const i = new Input();
        inputs.push(i);
        return i;
      },
      body: { append() {} }
    }),
    navigator: { mediaDevices: devices, userActivation: { isActive: true } },
    isSecureContext: true,
    MediaRecorder: Recorder,
    AudioContext: Context,
    SpeechRecognition: Recognition,
    ...overrides
  })) {
    old.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  // Restore existing properties and remove globals introduced by the fixture.
  t.after(() => {
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  return { inputs, devices };
}

/**
 * Simulates MediaRecorder format negotiation, recording state transitions and data delivery.
 */
export class Recorder extends EventTarget {
  /** Most recently constructed recorder, exposed for direct test interaction. */
  static current;

  static isTypeSupported(type) {
    return type.startsWith("audio/webm");
  }

  state = "inactive";

  constructor(stream, options) {
    super();
    this.stream = stream;
    this.mimeType = options.mimeType ?? "audio/webm";
    Recorder.current = this;
  }

  start() {
    this.state = "recording";
    queueMicrotask(() => this.dispatchEvent(new Event("start")));
  }

  pause() {
    this.state = "paused";
  }

  resume() {
    this.state = "recording";
  }

  /** Emits a deterministic recording chunk using the selected MIME type. */
  data(text = "data") {
    this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob([text], { type: this.mimeType }) }));
  }

  /** Simulates asynchronous finalization, delivering the last chunk before the stop event. */
  stop() {
    this.state = "inactive";

    queueMicrotask(() => {
      this.data();
      this.dispatchEvent(new Event("stop"));
    });
  }
}

/**
 * Simulates an AudioContext with deterministic waveform samples and observable resource cleanup.
 */
export class Context extends EventTarget {
  /** Most recently constructed audio context. */
  static current;

  state = "running";
  sampleRate = 48000;
  destination = {};
  get currentTime() {
    return performance.now() / 1000;
  }
  createOscillator() {
    return { connect() {}, disconnect() {}, start() {}, stop() {} };
  }
  createGain() {
    return (this.gainNode = {
      gain: { value: 1 },
      connect(destination) {
        this.destination = destination;
      },
      disconnect() {
        this.disconnected = true;
      }
    });
  }

  constructor() {
    super();
    Context.current = this;
  }

  /** Creates a source node that records whether it has been disconnected. */
  createMediaStreamSource() {
    return (this.source = {
      connect(destination) {
        this.destination = destination;
      },
      disconnect() {
        this.disconnected = true;
      }
    });
  }

  /** Creates an analyser that returns constant samples for reproducible level measurements. */
  createAnalyser() {
    return (this.analyser = {
      fftSize: 1024,
      connect(destination) {
        this.destination = destination;
      },
      getFloatTimeDomainData(samples) {
        samples.fill(0.5);
      },
      disconnect() {
        this.disconnected = true;
      }
    });
  }

  async close() {
    this.state = "closed";
  }
}

/**
 * Simulates the Web Speech Recognition API, including local language availability,
 * processing configuration and asynchronous recognition events.
 */
export class Recognition extends EventTarget {
  /** Most recently constructed native recognition instance. */
  static current;

  /** Configurable local language availability response. */
  static status = "available";

  static async available() {
    return this.status;
  }

  static async install() {
    return true;
  }

  // Expose local processing on the prototype for native capability detection.
  get processLocally() {
    return this.local ?? false;
  }

  set processLocally(value) {
    this.local = value;
  }

  constructor() {
    super();
    Recognition.current = this;
  }

  /** Simulates asynchronous recognition startup. */
  start() {
    this.started = true;
    queueMicrotask(() => this.dispatchEvent(new Event("start")));
  }

  /** Simulates normal asynchronous recognition termination. */
  stop() {
    queueMicrotask(() => this.dispatchEvent(new Event("end")));
  }

  /** Records native cancellation without emitting additional lifecycle events. */
  abort() {
    this.aborted = true;
  }

  /**
   * Emits a recognition result event containing finalized and interim segments.
   *
   * Each segment is represented by a transcript and a finalization flag. All alternatives
   * use a fixed confidence value to keep result assertions deterministic.
   *
   * @param {...[string, boolean]} segments - Transcript and finalization pairs.
   */
  results(...segments) {
    this.dispatchEvent(
      Object.assign(new Event("result"), {
        resultIndex: 0,
        results: segments.map(([transcript, isFinal]) => Object.assign([{ transcript, confidence: 0.9 }], { isFinal }))
      })
    );
  }
}

/**
 * Waits for the specified duration to allow asynchronous events and timers to complete.
 *
 * @param {number} ms - Delay in milliseconds.
 * @returns {Promise<void>} A promise resolved after the delay.
 */
export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
