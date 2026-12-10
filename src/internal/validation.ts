/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared numeric option validation for media operations.
 *
 * Centralized validation ensures consistent error reporting across media controllers
 * and acquisition utilities. Optional numeric values are validated only when supplied,
 * allowing callers to omit options and rely on their configured defaults.
 */

import { MediaError } from "../shared/media-error.js";

/**
 * Maximum supported native timer delay, in milliseconds.
 *
 * Browser timers use a signed 32-bit integer for their delay. Larger values may overflow
 * or cause timers to expire earlier than intended.
 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * Validates an optional positive finite number.
 *
 * Rejects zero, negative values, NaN and positive or negative infinity. Fractional
 * values are permitted because some configuration options may require noninteger values.
 *
 * An undefined value is accepted, allowing optional configuration properties to remain unset.
 *
 * @param value - Optional numeric value to validate.
 * @param name - Configuration property name included in the validation error.
 * @throws {MediaError} If the supplied value is not a positive finite number.
 */
export function positive(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isFinite(value) || value <= 0)) {
    throw new MediaError("invalid-options", `${name} must be a positive finite number.`);
  }
}

/**
 * Validates an optional timeout or timer interval expressed in milliseconds.
 *
 * The supplied value must be positive, finite and within the supported native timer
 * range. This prevents excessively large delays from overflowing the underlying
 * timer implementation and causing premature execution.
 *
 * An undefined value is accepted so callers can apply their configured default timeout.
 * Fractional values are permitted; their effective resolution depends on the native timer.
 *
 * @param value - Optional timer delay in milliseconds.
 * @param name - Configuration property name included in the validation error.
 * @throws {MediaError} If the supplied value is not positive and finite or
 *   exceeds the maximum supported native timer delay.
 */
export function timeoutMs(value: number | undefined, name: string): void {
  positive(value, name);

  if (value !== undefined && value > MAX_TIMER_DELAY_MS)
    throw new MediaError("invalid-options", `${name} exceeds the native timer range.`);
}
