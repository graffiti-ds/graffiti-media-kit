/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides utilities for discovering media devices, selecting specific hardware and
 * inspecting native media track properties.
 *
 * Device enumeration and capability inspection do not explicitly request camera or
 * microphone permissions. The information available to the application depends on
 * browser privacy policies, existing permissions and the current document context.
 *
 * These utilities do not acquire media streams or modify existing tracks. Applications
 * retain responsibility for device selection, stream acquisition and resource ownership.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { requireBrowser } from "../internal/environment.js";

/**
 * Resolves the native MediaDevices interface in a secure browser environment.
 *
 * Centralizes environment and capability checks so media device operations report
 * consistent errors when the required browser API is unavailable.
 *
 * @returns Native MediaDevices interface of the current browser environment.
 * @throws {MediaError} If the required browser environment or API is unavailable.
 */
export function mediaDevices(): MediaDevices {
  requireBrowser(true);

  if (!navigator.mediaDevices) throw new MediaError("unsupported", "MediaDevices is unavailable.");

  return navigator.mediaDevices;
}

/**
 * Enumerates media devices visible to the current document.
 *
 * Devices can optionally be filtered by their native kind, such as audioinput,
 * audiooutput or videoinput.
 *
 * This operation does not explicitly request device permissions. Depending on browser
 * privacy policies and previously granted permissions, device labels may be empty
 * and some devices may not be included in the returned list.
 *
 * @param kind - Optional native media device kind used to filter the results.
 * @returns A promise resolving to the visible media devices.
 * @throws {MediaError} If device enumeration is unavailable or fails.
 */
export async function enumerateMediaDevices(kind?: MediaDeviceKind): Promise<MediaDeviceInfo[]> {
  try {
    const devices = await mediaDevices().enumerateDevices();

    return kind ? devices.filter((device) => device.kind === kind) : devices;
  } catch (error) {
    throw normalizeError(error, "unexpected", "device-enumeration");
  }
}

/**
 * Subscribes to native media device change notifications.
 *
 * Applications can use these notifications to refresh available camera, microphone
 * and audio output selections when devices are connected, disconnected or otherwise
 * become available or unavailable.
 *
 * Notification behavior depends on browser support and permission policies. Some
 * browsers may not emit devicechange events.
 *
 * @param listener - Callback invoked when the browser reports a device change.
 * @returns Unsubscribe function that removes the registered event listener.
 * @throws {MediaError} If the required browser environment or API is unavailable.
 */
export function observeMediaDevices(listener: () => void): () => void {
  const devices = mediaDevices();

  devices.addEventListener("devicechange", listener);

  return () => devices.removeEventListener("devicechange", listener);
}

/**
 * Builds native media track constraints for acquiring a selected device.
 *
 * An explicit device identifier is represented as an exact constraint, requiring
 * the browser to select that particular device rather than treating it as a preference.
 *
 * The explicit identifier takes precedence over any deviceId constraint already
 * present in the supplied configuration. Other constraints remain unchanged.
 *
 * The supplied constraints object is not modified. A new, shallowly copied
 * configuration object is returned.
 *
 * @param deviceId - Optional identifier of the required media device.
 * @param constraints - Additional native media track constraints.
 * @returns Media track constraints suitable for native stream acquisition.
 */
export function deviceConstraints(deviceId?: string, constraints: MediaTrackConstraints = {}): MediaTrackConstraints {
  return deviceId ? { ...constraints, deviceId: { exact: deviceId } } : { ...constraints };
}

/**
 * Retrieves the media track constraint names recognized by the current browser.
 *
 * Supported constraints indicate which configuration properties the browser understands,
 * such as width, height, frameRate, echoCancellation or noiseSuppression.
 *
 * Recognition of a constraint does not guarantee that a particular device supports
 * the requested property or can satisfy a specific value. Device-specific capabilities
 * can be inspected separately using getMediaTrackInfo().
 *
 * This operation does not acquire media hardware or request device permissions.
 *
 * @returns Native supported constraints describing browser-recognized properties.
 * @throws {MediaError} If supported constraint inspection is unavailable or fails.
 */
export function getSupportedMediaConstraints(): MediaTrackSupportedConstraints {
  try {
    const devices = mediaDevices();

    if (typeof devices.getSupportedConstraints !== "function")
      throw new MediaError(
        "unsupported",
        "Supported constraint inspection is unavailable.",
        undefined,
        "constraint-inspection"
      );

    return devices.getSupportedConstraints();
  } catch (error) {
    throw normalizeError(error, "unexpected", "constraint-inspection");
  }
}

/**
 * Snapshot of native media track configuration and capabilities.
 *
 * Settings, capabilities and constraints describe different aspects of a track:
 *
 * - Settings describe the actual values currently selected by the browser.
 * - Capabilities describe the values and ranges supported by the track.
 * - Constraints describe the configuration requirements and preferences applied to it.
 *
 * A property is omitted when its corresponding native inspection method is unavailable.
 * The snapshot object is immutable, but its nested native objects are not deeply frozen.
 */
export interface MediaTrackInfo {
  /** Actual track settings currently selected by the browser. */
  readonly settings?: MediaTrackSettings;

  /** Supported properties, values and ranges exposed by the track. */
  readonly capabilities?: MediaTrackCapabilities;

  /** Current configuration requirements and preferences associated with the track. */
  readonly constraints?: MediaTrackConstraints;
}

/**
 * Inspects the settings, capabilities and constraints of an existing media track.
 *
 * Each native inspection method is checked independently to accommodate differences
 * in browser support. Missing methods result in omitted snapshot properties rather
 * than an unsupported-operation error.
 *
 * The returned snapshot reflects the track at the time of inspection. Applications
 * should request a new snapshot after applying constraints or changing track settings.
 *
 * This operation does not acquire hardware, apply constraints, stop the track or
 * transfer ownership of any media resources.
 *
 * @param track - Existing audio or video track to inspect.
 * @returns A shallowly frozen snapshot of the available native track information.
 * @throws {MediaError} If an available native inspection method fails.
 */
export function getMediaTrackInfo(track: MediaStreamTrack): MediaTrackInfo {
  try {
    // Inspect each native capability independently because browser implementations
    // may expose only a subset of the available track inspection methods.
    return Object.freeze({
      ...(typeof track.getSettings === "function" ? { settings: track.getSettings() } : {}),
      ...(typeof track.getCapabilities === "function" ? { capabilities: track.getCapabilities() } : {}),
      ...(typeof track.getConstraints === "function" ? { constraints: track.getConstraints() } : {})
    });
  } catch (error) {
    throw normalizeError(error, "unexpected", "track-inspection");
  }
}
