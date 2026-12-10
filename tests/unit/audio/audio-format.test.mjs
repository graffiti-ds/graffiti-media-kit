/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Tests recorder format negotiation and encoder fallback. */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../../../dist/index.js";
import { browser, Recorder, stream } from "../../helpers/browser.mjs";

const notSupported = () => new DOMException("Unsupported encoder", "NotSupportedError");

test("Recorder retries constructor format failures and reports actual metadata", async (t) => {
  const attempts = [];

  class Candidate extends Recorder {
    static isTypeSupported() {
      return true;
    }

    constructor(s, options) {
      // Simulate an encoder that fails despite a positive format support probe.
      attempts.push(options.mimeType);
      if (options.mimeType === "audio/ogg") throw notSupported();

      super(s, options);
      this.audioBitsPerSecond = 96000;
    }
  }

  const { devices } = browser(t, { MediaRecorder: Candidate });
  const recorder = api.createAudioRecorder({ mimeTypes: ["audio/ogg", "audio/webm"] });

  await recorder.start();
  const recording = await recorder.stop();

  assert.deepEqual(attempts, ["audio/ogg", "audio/webm"]);
  assert.equal(recording.mimeType, recording.blob.type);
  assert.equal(recording.size, recording.blob.size);
  assert.equal(recording.audioBitsPerSecond, 96000);

  // Format negotiation must reuse the originally acquired media stream.
  assert.equal(devices.getUserMedia.mock.callCount(), 1);

  recorder.dispose();
});

test("Preferred formats retry synchronous start failure with browser default", async (t) => {
  const attempts = [];
  const failed = [];

  class Candidate extends Recorder {
    static isTypeSupported() {
      return true;
    }

    constructor(s, options) {
      super(s, options);
      this.explicit = options.mimeType;
      attempts.push(this.explicit);
    }

    start() {
      if (this.explicit) {
        failed.push(this);
        throw notSupported();
      }

      super.start();
    }
  }

  browser(t, { MediaRecorder: Candidate });

  const recorder = api.createAudioRecorder({ mimeTypes: ["audio/ogg"], formatPolicy: "preferred" });

  await recorder.start();

  // Events from a rejected recorder candidate must not affect its replacement.
  failed[0].data("stale");
  failed[0].dispatchEvent(new Event("stop"));

  const result = await recorder.stop();

  assert.deepEqual(attempts, ["audio/ogg", undefined]);
  assert.equal(await result.blob.text(), "data");
});

test("Required formats do not fall back; cleanup respects borrowed stream", async (t) => {
  class Candidate extends Recorder {
    static isTypeSupported() {
      return true;
    }

    start() {
      throw notSupported();
    }
  }

  browser(t, { MediaRecorder: Candidate });

  const s = stream();
  const recorder = api.createAudioRecorder();

  await assert.rejects(recorder.start({ stream: s, mimeTypes: ["audio/webm"] }), { code: "format-unsupported" });

  assert.equal(recorder.state, "idle");
  assert.equal(s.track.stopped, 0);

  await assert.rejects(recorder.start({ formatPolicy: "required" }), { code: "invalid-options" });
});

test("Format negotiation does not retry permission errors", async (t) => {
  let attempts = 0;

  class Candidate extends Recorder {
    static isTypeSupported() {
      return true;
    }

    constructor() {
      attempts++;
      throw new DOMException("denied", "SecurityError");
    }
  }

  browser(t, { MediaRecorder: Candidate });

  const recorder = api.createAudioRecorder();

  await assert.rejects(recorder.start(), { code: "permission-denied" });
  assert.equal(attempts, 1);
});

test("Missing support probe allows real constructor negotiation", async (t) => {
  class Candidate extends Recorder {
    static isTypeSupported = undefined;
  }

  browser(t, { MediaRecorder: Candidate });

  const recorder = api.createAudioRecorder();

  await recorder.start({ mimeTypes: ["audio/ogg"] });

  assert.equal((await recorder.stop()).mimeType, "audio/ogg");
});

test("Unsupported preferred candidate uses browser default without trying it", async (t) => {
  browser(t);

  const recorder = api.createAudioRecorder({ mimeTypes: ["audio/ogg"], formatPolicy: "preferred" });

  await recorder.start();

  assert.equal((await recorder.stop()).mimeType, "audio/webm");
});

test("Recorder reports asynchronous errors without negotiating another encoder", async (t) => {
  let attempts = 0;

  class Candidate extends Recorder {
    static isTypeSupported() {
      return true;
    }

    constructor(s, options) {
      super(s, options);
      attempts++;
    }
  }

  browser(t, { MediaRecorder: Candidate });

  const recorder = api.createAudioRecorder();

  await recorder.start();

  const completion = recorder.completion;

  // Format fallback is restricted to initialization, not failures after recording starts.
  Recorder.current.dispatchEvent(Object.assign(new Event("error"), { error: notSupported() }));

  await assert.rejects(completion, { code: "unsupported" });

  assert.equal(attempts, 1);
  assert.equal(recorder.state, "idle");
});
