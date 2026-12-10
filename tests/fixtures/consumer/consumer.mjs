/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Verifies that the installed MediaKit package can be imported and used in Node.js
 * without activating browser-specific APIs.
 */

import {
  MediaError,
  isMediaCancellation,
  getMediaCapabilities,
  probeAudioRuntime,
  probeMicrophone,
  probeCamera,
  createAudioRecorder,
  createSpeechRecognizer,
  audioFileExtension,
  getTransferFiles,
  hasTransferFiles,
  getFileSelectionActions,
  selectAttachments
} from "@stuebersystems/graffiti-media-kit";

// Verify the public error contract and cancellation semantics.
const cancelled = new MediaError("cancelled", "Cancelled");
if (!(cancelled instanceof Error) || !(cancelled instanceof MediaError) || !isMediaCancellation(cancelled))
  throw new Error("Unexpected media error contract");
if (cancelled.name !== "MediaError") throw new Error("Unexpected diagnostic error name");

// Capability detection and transfer helpers must remain safe outside a browser.
if (getMediaCapabilities().browser !== false) throw new Error("SSR capability mismatch");
if (getTransferFiles(null).length || hasTransferFiles(undefined)) throw new Error("Unexpected SSR transfer data");

if (getFileSelectionActions().join() !== "attachments" || !Object.isFrozen(getFileSelectionActions()))
  throw new Error("Unexpected native attachment policy");
const aborted = new AbortController();
aborted.abort();
if ((await selectAttachments({ signal: aborted.signal })).length) throw new Error("Unexpected cancelled attachments");

// Controllers must support creation and disposal without accessing native browser APIs.
const recorder = createAudioRecorder();
if (recorder.state !== "idle") throw new Error("Unexpected state");
if (recorder.health.status !== "unknown" || !Object.isFrozen(recorder.health))
  throw new Error("Unexpected initial health snapshot");
recorder.subscribeHealth(() => {})();

recorder.dispose();
createSpeechRecognizer().dispose();

// Verify that environment-independent format utilities remain available.
if (audioFileExtension("audio/mp4") !== "m4a") throw new Error("Unexpected extension");

const probe = await probeAudioRuntime();
if (probe.status !== "unavailable" || probe.error?.code !== "unsupported" || !(probe.error instanceof MediaError))
  throw new Error("Unexpected SSR audio probe");

for (const observation of [await probeMicrophone(), await probeCamera()]) {
  if (observation.status !== "unavailable" || observation.error?.code !== "unsupported")
    throw new Error("Unexpected SSR device probe");
}
