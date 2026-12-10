/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests construction and release of the silent monitoring graph using native node doubles. Verifies
 * allocation order, zero gain and best-effort cleanup of partially constructed graphs.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioMonitorGraph } from "../../../dist/audio/audio-graph.js";
import { Context, stream } from "../../helpers/browser.mjs";

test("Monitoring graph allocates lazily and connects with zero gain before output", () => {
  const context = new Context();
  const microphone = stream();
  const graph = createAudioMonitorGraph(context, 32);
  assert.equal(context.source, undefined);
  assert.equal(context.analyser, undefined);
  assert.equal(context.gainNode, undefined);
  assert.throws(() => graph.read(new Float32Array(32)), {
    code: "invalid-state",
    operation: "audio-monitor-sample"
  });
  const createGain = context.createGain.bind(context);
  context.createGain = () => {
    const gain = createGain();
    const connect = gain.connect.bind(gain);
    gain.connect = (destination) => {
      assert.equal(gain.gain.value, 0);
      connect(destination);
    };
    return gain;
  };
  graph.connect(microphone);
  assert.equal(context.analyser.fftSize, 32);
  assert.equal(context.source.destination, context.analyser);
  assert.equal(context.analyser.destination, context.gainNode);
  assert.equal(context.gainNode.destination, context.destination);
  const samples = new Float32Array(32);
  graph.read(samples);
  assert.deepEqual(samples, new Float32Array(32).fill(0.5));
  assert.deepEqual(graph.disconnect(), []);
  assert.equal(context.source.disconnected, true);
  assert.equal(context.analyser.disconnected, true);
  assert.equal(context.gainNode.disconnected, true);
  assert.equal(context.state, "running");
  assert.equal(microphone.track.stopped, 0);
  assert.throws(() => graph.read(samples), { code: "invalid-state" });
});

test("Monitoring graph releases partially allocated nodes after native construction fails", () => {
  for (const stage of ["createMediaStreamSource", "createAnalyser", "createGain", "connect"]) {
    const context = new Context();
    const graph = createAudioMonitorGraph(context, 32);
    const cause = new Error(stage);
    if (stage === "connect") {
      const createGain = context.createGain.bind(context);
      context.createGain = () => {
        const gain = createGain();
        gain.connect = () => {
          throw cause;
        };
        return gain;
      };
    } else {
      context[stage] = () => {
        throw cause;
      };
    }
    assert.throws(
      () => graph.connect(stream()),
      (error) => error === cause
    );
    assert.deepEqual(graph.disconnect(), []);
    for (const node of [context.source, context.analyser, context.gainNode]) {
      if (node) assert.equal(node.disconnected, true);
    }
    assert.deepEqual(graph.disconnect(), []);
  }
});

test("Monitoring graph collects every disconnect failure in order without retrying released nodes", () => {
  const context = new Context();
  const graph = createAudioMonitorGraph(context, 32);
  graph.connect(stream());
  const causes = [new Error("source"), new Error("gain")];
  const calls = [];
  context.source.disconnect = () => {
    calls.push("source");
    throw causes[0];
  };
  context.analyser.disconnect = () => {
    calls.push("analyser");
  };
  context.gainNode.disconnect = () => {
    calls.push("gain");
    throw causes[1];
  };
  const failures = graph.disconnect();
  assert.deepEqual(calls, ["source", "analyser", "gain"]);
  assert.deepEqual(
    failures.map((error) => error.cause),
    causes
  );
  assert.ok(failures.every((error) => error.operation === "audio-monitor-release"));
  assert.deepEqual(graph.disconnect(), []);
  assert.deepEqual(calls, ["source", "analyser", "gain"]);
});
