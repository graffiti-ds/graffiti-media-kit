/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Shared acquisition action IDs and diagnostic source labels.
 *
 * Keeping these values together ensures that the action registrar, result presentation and
 * diagnostic allowlist use the same identifiers when the acquisition strategy changes.
 */
export const fileActions = Object.freeze({
  attachments: Object.freeze({ id: "attachments", source: "Native attachments" }),
  files: Object.freeze({ id: "files", source: "File picker" }),
  media: Object.freeze({ id: "media", source: "Media picker" }),
  camera: Object.freeze({ id: "native-photo", source: "Native camera" })
});
