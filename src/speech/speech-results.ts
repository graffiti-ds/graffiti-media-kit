/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides the result model and snapshot utilities for speech recognition sessions.
 *
 * Recognition results distinguish finalized text from provisional text that may change as
 * recognition progresses. Finalized segments can be accumulated across multiple native
 * recognition instances, allowing a logical session to survive automatic restarts.
 *
 * Native transcript whitespace and punctuation are preserved without normalization or
 * additional separators. Applications remain responsible for presenting and inserting
 * recognized text into their own user interfaces.
 */

import type { NativeSpeechEvent } from "./speech-api.js";

/**
 * Snapshot of the current logical speech recognition result.
 *
 * Contains finalized and provisional transcripts alongside the individual recognition
 * segments. Finalized results may include text accumulated across native recognition
 * restarts, while interim results represent the current provisional recognition output.
 */
export interface SpeechResult {
  /** Combined text of all finalized recognition segments. */
  readonly finalTranscript: string;

  /** Combined provisional text that may change as recognition progresses. */
  readonly interimTranscript: string;

  /** Ordered collection of finalized and provisional recognition segments. */
  readonly segments: readonly SpeechSegment[];
}

/**
 * Represents the primary recognition alternative of an individual native result.
 *
 * Finalized segments represent completed recognition results and can be committed to
 * application content. Provisional segments should be treated as temporary because the
 * recognition engine may replace or remove them in subsequent result events.
 */
export interface SpeechSegment {
  /** Recognized text, preserving the whitespace and punctuation supplied by the browser. */
  readonly text: string;

  /** Whether the recognition engine has finalized this segment. */
  readonly final: boolean;

  /**
   * Confidence score reported by the native recognition engine.
   *
   * Typically ranges from zero to one. The value is preserved without normalization
   * because its reliability and interpretation depend on the recognition engine.
   */
  readonly confidence: number;
}

/**
 * Assembles a recognition result snapshot from the supplied segments.
 *
 * Finalized and provisional transcripts are constructed independently while preserving
 * the original order of their corresponding segments. No whitespace, punctuation or
 * separators are inserted between segment texts.
 *
 * The result object and its segment array are frozen. Individual segment objects are
 * retained by reference rather than copied or frozen again.
 *
 * @param segments - Ordered collection of finalized and provisional recognition segments.
 * @returns A shallowly immutable recognition result snapshot.
 */
export function speechResult(segments: readonly SpeechSegment[]): SpeechResult {
  return Object.freeze({
    segments: Object.freeze([...segments]),
    finalTranscript: segments
      .filter((segment) => segment.final)
      .map((segment) => segment.text)
      .join(""),
    interimTranscript: segments
      .filter((segment) => !segment.final)
      .map((segment) => segment.text)
      .join("")
  });
}

/**
 * Creates an empty recognition result without finalized or provisional text.
 *
 * Used to initialize recognition controllers and clear retained results when a new
 * session starts, recognition is cancelled or the controller is disposed.
 *
 * @returns An immutable recognition result containing empty transcripts and no segments.
 */
export function emptySpeechResult(): SpeechResult {
  return speechResult([]);
}

/**
 * Extracts recognition segments from the complete native recognition result collection.
 *
 * Native result events expose the current result collection, including previously finalized
 * results and a replaceable suffix of provisional results. Reading the complete collection
 * allows callers to reconstruct the current provisional transcript and identify newly
 * finalized segments.
 *
 * Only the primary recognition alternative of each native result is retained. Results
 * without an accessible primary alternative are skipped.
 *
 * Each extracted segment is frozen and preserves the native transcript, finalization flag
 * and confidence score without modification.
 *
 * @param event - Native speech recognition result event.
 * @returns An ordered array of immutable recognition segments.
 */
export function snapshotSpeechSegments(event: NativeSpeechEvent): SpeechSegment[] {
  const segments: SpeechSegment[] = [];

  // Read the complete native result collection rather than only the changed suffix.
  // This allows callers to reconcile finalized results and replace provisional text.
  for (let index = 0; index < event.results.length; index++) {
    const item = event.results[index];
    const alternative = item?.[0];

    // Retain only the primary alternative and preserve its original recognition metadata.
    if (item && alternative)
      segments.push(
        Object.freeze({ text: alternative.transcript, final: item.isFinal, confidence: alternative.confidence })
      );
  }

  return segments;
}
