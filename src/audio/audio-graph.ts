/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides the native Web Audio processing graph used for microphone level monitoring.
 *
 * A media stream source is connected to an analyser and a zero-gain node. The connection to the
 * context destination keeps the processing graph connected without playing microphone audio
 * through the speakers. Samples are read into a reusable buffer supplied by the caller.
 *
 * The graph owns only its native audio nodes. Context activation, clock verification, media track
 * ownership and the sampling schedule are managed by the monitoring controller.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { attemptCleanup } from "../internal/resources.js";

/**
 * Creates an initially disconnected, single-session microphone processing graph.
 *
 * The graph owns its audio nodes only. The caller retains responsibility for the
 * AudioContext, media tracks, activation, clock verification and sampling schedule.
 * Nodes are retained as soon as they are created so that partial construction can
 * be cleaned up if a native operation throws.
 *
 * @param context - Audio context owned by the monitoring session.
 * @param fftSize - Validated number of time-domain samples per measurement.
 * @returns Graph with connection, sample reading and disconnection operations.
 */
export function createAudioMonitorGraph(context: AudioContext, fftSize: number) {
  let source: MediaStreamAudioSourceNode | undefined;
  let analyser: AnalyserNode | undefined;
  let gain: GainNode | undefined;

  return {
    /** Connects the stream once, with zero output gain to prevent microphone feedback. */
    connect(stream: MediaStream): void {
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = fftSize;
      gain = context.createGain();
      gain.gain.value = 0;
      source.connect(analyser);
      analyser.connect(gain);
      gain.connect(context.destination);
    },

    /**
     * Reads the current time-domain audio samples into a reusable buffer.
     *
     * @param samples - Destination buffer allocated by the monitoring controller.
     * @throws {MediaError} If the graph has no initialized analyser.
     */
    read(samples: Float32Array<ArrayBuffer>): void {
      if (!analyser) throw new MediaError(
        "invalid-state", "Audio monitoring graph has no analyser.", undefined, "audio-monitor-sample"
      );
      analyser.getFloatTimeDomainData(samples);
    },

    /**
     * Disconnects every allocated node in construction order and returns normalized
     * failures for aggregation with other session cleanup errors. Repeated calls are
     * harmless, including after partial construction or failed disconnection.
     */
    disconnect(): MediaError[] {
      const failures: MediaError[] = [];
      const nodes = [source, analyser, gain];
      source = analyser = gain = undefined;
      for (const node of nodes) {
        attemptCleanup(() => node?.disconnect(), (error) => {
          failures.push(normalizeError(error, "unexpected", "audio-monitor-release"));
        });
      }
      return failures;
    }
  };
}
