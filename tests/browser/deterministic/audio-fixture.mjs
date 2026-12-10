/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Installs deterministic audio acquisition, Web Audio and recording boundaries before the
 * playground loads. This fixture intentionally does not verify native audio processing or
 * encoding; the separate native suite exercises those APIs without this fixture.
 *
 * @param {import("@playwright/test").Page} page - Page receiving the initialization script.
 * @param {"running" | "suspended" | "stalled"} mode - Initial simulated processing condition.
 */
export async function simulateAudio(page, mode = "running") {
  await page.addInitScript((initialMode) => {
    const fixture = (window.testAudio = { mode: initialMode, contexts: [], tracks: [], recorders: [] });
    class Track extends EventTarget {
      kind = "audio";
      readyState = "live";
      muted = false;
      stop() {
        this.readyState = "ended";
      }
    }
    // Some WebKit hosts expose no MediaDevices object at all. Install a complete audio
    // test boundary rather than patching native methods or depending on host capture support.
    const devices = new EventTarget();
    devices.ondevicechange = null;
    devices.getUserMedia = async (constraints) => {
      if (!constraints?.audio || constraints.video)
        throw new DOMException("The audio fixture supports audio-only capture.", "NotSupportedError");
      const track = new Track();
      fixture.tracks.push(track);
      return {
        getTracks: () => [track],
        getAudioTracks: () => [track],
        getVideoTracks: () => []
      };
    };
    // Avoid host device enumeration during audio tests; the default fixture input is sufficient.
    devices.enumerateDevices = async () => [];
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: devices });

    function node(extra = {}) {
      return {
        ...extra,
        connect(destination) {
          this.destination = destination;
          return destination;
        },
        disconnect() {
          this.disconnected = true;
        }
      };
    }

    class TestContext extends EventTarget {
      state = fixture.mode === "suspended" ? "suspended" : "running";
      sampleRate = 48000;
      destination = {};
      attempts = 0;
      constructor(options) {
        super();
        this.options = options;
        fixture.contexts.push(this);
      }
      get sinkId() {
        return this.options?.sinkId ?? "";
      }
      async setSinkId() {
        throw new Error("Unexpected sink switch");
      }
      get currentTime() {
        return this.state === "running" && fixture.mode !== "stalled" ? performance.now() / 1000 : 0;
      }
      resume() {
        this.attempts++;
        if (fixture.mode !== "suspended") {
          this.state = "running";
          this.dispatchEvent(new Event("statechange"));
        }
        // State confirmation must work even when this promise never settles.
        return new Promise(() => {});
      }
      createMediaStreamSource(stream) {
        return (this.source = node({ stream }));
      }
      createAnalyser() {
        return (this.analyser = node({ getFloatTimeDomainData: (samples) => samples.fill(0.25) }));
      }
      createGain() {
        return (this.gainNode = node({ gain: { value: 1 } }));
      }
      createOscillator() {
        return node({ start() {}, stop() {} });
      }
      async close() {
        this.state = "closed";
        this.dispatchEvent(new Event("statechange"));
      }
    }
    Object.defineProperty(window, "AudioContext", { value: TestContext, configurable: true });

    // Return a small, valid PCM WAVE payload instead of relying on host encoders.
    function wave() {
      const buffer = new ArrayBuffer(44 + 1600);
      const bytes = new Uint8Array(buffer);
      const view = new DataView(buffer);
      const text = (offset, value) => bytes.set(new TextEncoder().encode(value), offset);
      text(0, "RIFF");
      view.setUint32(4, buffer.byteLength - 8, true);
      text(8, "WAVE");
      text(12, "fmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, 8000, true);
      view.setUint32(28, 16000, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      text(36, "data");
      view.setUint32(40, 1600, true);
      return new Blob([buffer], { type: "audio/wav" });
    }
    class TestRecorder extends EventTarget {
      state = "inactive";
      mimeType = "audio/wav";
      static isTypeSupported(type) {
        return type === "audio/wav";
      }
      constructor(stream) {
        super();
        this.stream = stream;
        fixture.recorders.push(this);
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
      stop() {
        this.state = "inactive";
        queueMicrotask(() => {
          this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: wave() }));
          this.dispatchEvent(new Event("stop"));
        });
      }
    }
    Object.defineProperty(window, "MediaRecorder", { value: TestRecorder, configurable: true });
  }, mode);
}
