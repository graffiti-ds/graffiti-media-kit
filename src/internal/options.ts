/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared configuration utilities for reusable media session controllers.
 *
 * Controller defaults and session-specific overrides are combined without modifying the
 * original configuration objects. Mutable constraint dictionaries and MIME type preferences
 * are copied to prevent subsequent caller modifications from affecting accepted configurations.
 *
 * Native resources, such as media streams and cancellation signals, retain their original
 * identity. Session-specific resources are excluded from persistent controller defaults.
 */

import { MediaError } from "../shared/media-error.js";

/**
 * Combines controller defaults with session-specific configuration overrides.
 *
 * Only defined override values replace existing defaults. An explicitly undefined value
 * therefore preserves the corresponding default rather than removing it.
 *
 * The resulting configuration is a shallow copy, with additional copying of known mutable
 * media options. Native constraint dictionaries are deeply cloned, while MIME type
 * preferences are copied into an independent array.
 *
 * Native resources and other option values retain their original references, avoiding
 * unsupported cloning operations and preserving resource identity and ownership.
 *
 * @typeParam T - Type of the configuration object.
 * @param defaults - Base configuration containing the controller defaults.
 * @param overrides - Optional session-specific values overriding the defaults.
 * @returns Independent configuration containing the merged option values.
 * @throws {MediaError} If media constraints or MIME preferences cannot be copied.
 */
export function mergeOptions<T extends object>(defaults: T, overrides: Partial<T> = {}): T {
  // Ignore undefined overrides so omitted session options preserve their configured defaults.
  const defined = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined));

  const options = { ...defaults, ...defined };

  // Access known mutable media options without restricting the generic configuration type.
  const media = options as T & { constraints?: MediaTrackConstraints; mimeTypes?: readonly string[] };

  try {
    // Deeply clone constraint dictionaries because they may contain nested objects and arrays.
    if (media.constraints !== undefined) media.constraints = structuredClone(media.constraints);

    // MIME preferences contain strings, so a shallow array copy is sufficient.
    if (media.mimeTypes !== undefined) media.mimeTypes = [...media.mimeTypes];
  } catch (error) {
    // Normalize copying failures while preserving the original error for diagnostics.
    throw new MediaError(
      "invalid-options",
      "Media options must contain valid constraint dictionaries and MIME preferences.",
      error
    );
  }

  return options;
}

/**
 * Validates and snapshots the persistent defaults of a reusable media controller.
 *
 * Certain options belong exclusively to individual sessions. For example, cancellation
 * signals and borrowed media streams should be supplied when starting a session rather
 * than retained and implicitly reused across multiple sessions.
 *
 * The caller specifies which configuration properties are session-specific. Defined values
 * for these properties are rejected instead of being silently discarded.
 *
 * After validation, the defaults are copied using mergeOptions(), protecting mutable
 * constraint dictionaries and MIME preferences against subsequent external modifications.
 *
 * @typeParam T - Type of the controller configuration object.
 * @param defaults - Configuration supplied when creating the controller.
 * @param sessionKeys - Configuration properties reserved for individual sessions.
 * @returns Snapshot of the validated controller defaults.
 * @throws {MediaError} If a session-specific option is defined or mutable media
 *   options cannot be copied.
 */
export function snapshotDefaults<T extends object>(defaults: T, sessionKeys: readonly (keyof T)[]): T {
  // Reject session-specific values at runtime, including values supplied by JavaScript callers
  // who are not protected by TypeScript's compile-time restrictions.
  for (const key of sessionKeys) {
    if (defaults[key] !== undefined) {
      throw new MediaError("invalid-options", `${String(key)} must be supplied to start(), not the factory.`);
    }
  }

  return mergeOptions(defaults);
}
