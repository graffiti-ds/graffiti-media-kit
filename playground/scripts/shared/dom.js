/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Retrieves a playground element by its HTML identifier.
 *
 * @param {string} id - The element identifier.
 * @returns {HTMLElement} The matching element. Known IDs retain their specific element types
 *   through the ElementLookup contract.
 * @throws {Error} If the required playground element is missing.
 */
export const $ = /** @type {import("../../types.js").ElementLookup} */ (
  /** @param {string} id */ (id) => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Missing playground element: ${id}`);
    return element;
  }
);

/**
 * Updates the native disabled state of a playground control.
 *
 * This is the low-level DOM operation; application actions normally use the control
 * coordinator so global cleanup and runtime probe restrictions are respected.
 *
 * @param {string} id - The control's element identifier.
 * @param {boolean} enabled - Whether the control should be available for interaction.
 */
export const set = (id, enabled) => {
  const element = /** @type {import("../../types.js").DisableableControl} */ ($(id));
  const disabled = !enabled;
  if (element.disabled !== disabled) element.disabled = disabled;
};
