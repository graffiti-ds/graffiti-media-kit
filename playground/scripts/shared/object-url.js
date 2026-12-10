/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Owns at most one object URL for a media preview and its download link.
 *
 * Revoking a URL releases the browser's reference to its resource. Consumers must detach
 * media elements and download links before clearing or replacing the URL. This helper does
 * not manipulate DOM elements or own the Blob supplied by the caller.
 */
export function createObjectUrl() {
  /** @type {string | undefined} */
  let url;

  /** Revokes the current URL, if any, and resets the stored reference. */
  function clear() {
    const previous = url;
    url = undefined;
    if (previous !== undefined) URL.revokeObjectURL(previous);
  }

  return {
    get url() {
      return url;
    },
    /**
     * Releases the previous URL and creates one for the supplied resource.
     *
     * @param {Blob} blob - The image, recording or other binary resource.
     * @returns {string} The newly created URL, valid until replacement or cleanup.
     */
    replace(blob) {
      clear();
      url = URL.createObjectURL(blob);
      return url;
    },
    clear
  };
}
