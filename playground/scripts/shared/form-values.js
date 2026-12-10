/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Reads an optional numeric form value without converting an empty field into zero.
 * Invalid nonempty values remain NaN so the library can apply its normal validation.
 *
 * @param {string} value - The input's current value.
 * @returns {number | undefined} The numeric value, or undefined for an empty field.
 */
export function optionalNumber(value) {
  return value === "" ? undefined : Number(value);
}
