/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Formats an error as a concise, user-facing message.
 *
 * Uses the library's error code when available and falls back to "unexpected"
 * for errors without a specific classification.
 *
 * @param {unknown} error - The error to format.
 * @returns {string} The formatted error code and message.
 */
export const errorText = (error) => {
  const details = /** @type {{code?: unknown, message?: unknown} | null | undefined} */ (error);
  return `${details?.code ?? "unexpected"}: ${details?.message ?? error}`;
};
