/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

import { getMediaTrackInfo } from "../../../dist/index.js";
import { $ } from "./dom.js";
import { errorText } from "./error-text.js";

/**
 * Displays selected settings and capabilities of an active media track.
 *
 * Settings describe the track's currently applied configuration, while capabilities
 * describe the values or ranges supported by the underlying media source.
 *
 * Only explicitly permitted properties are included in the presentation. This avoids
 * exposing device identifiers, group identifiers, labels and unrelated track metadata.
 *
 * If no track is available or inspection fails, the corresponding status or error
 * message is displayed instead.
 *
 * @param {string} id - The output element identifier.
 * @param {MediaStreamTrack | undefined} track - The media track to inspect.
 * @param {string[]} keys - The permitted settings and capability property names.
 */
export function showTrackInfo(id, track, keys) {
  if (!track) {
    $(id).textContent = "No active track settings.";
    return;
  }

  try {
    const info = getMediaTrackInfo(track);

    // Select only explicitly permitted properties that are exposed by the browser.
    // Preserve valid values such as false and zero while omitting undefined properties.
    /**
     * Projects the supplied settings or capabilities onto the permitted property names.
     *
     * @param {object | undefined} value - The browser's optional track information.
     */
    const pick = (value) =>
      Object.fromEntries(
        keys
          .filter((key) => /** @type {Record<string, unknown> | undefined} */ (value)?.[key] !== undefined)
          .map((key) => [key, /** @type {Record<string, unknown>} */ (value)[key]])
      );

    // Apply the same property filter to both current settings and supported capabilities.
    $(id).textContent =
      `Settings: ${JSON.stringify(pick(info.settings))}\nCapabilities: ${JSON.stringify(pick(info.capabilities))}`;
  } catch (error) {
    $(id).textContent = errorText(error);
  }
}

/**
 * Permitted video track properties for camera diagnostics.
 *
 * Includes image dimensions, frame rate, aspect ratio and camera orientation without
 * exposing device-specific identifiers.
 */
export const cameraKeys = ["width", "height", "frameRate", "aspectRatio", "facingMode"];

/**
 * Permitted audio track properties for microphone diagnostics.
 *
 * Includes audio sampling parameters, channel configuration and browser-provided
 * signal processing features without exposing device-specific identifiers.
 */
export const audioKeys = [
  "sampleRate",
  "sampleSize",
  "channelCount",
  "echoCancellation",
  "noiseSuppression",
  "autoGainControl"
];
