/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides utilities for configuring native file inputs and observing file selections.
 *
 * Applications can use existing HTML file inputs to access native file pickers, photo
 * libraries and camera capture functionality without implementing platform-specific
 * acquisition dialogs.
 *
 * File type filters and camera-facing preferences are hints interpreted by the browser
 * and operating system. They do not guarantee the availability of particular acquisition
 * sources or validate the contents of selected files.
 *
 * Ownership of the input element and responsibility for file validation remain with the
 * caller.
 */

/**
 * Common configuration options for native file selection.
 */
export interface FileSelectionOptions {
  /**
   * Comma-separated list of accepted MIME types, file extensions or media type patterns.
   *
   * For example, "image/*", "application/pdf" or ".jpg,.png".
   * This value guides the native picker but does not validate selected file contents.
   */
  accept?: string;

  /**
   * Whether the user may select multiple files.
   *
   * Defaults to false, allowing only a single file to be selected.
   */
  multiple?: boolean;

  /**
   * Optional cancellation signal for asynchronous file selection operations.
   *
   * This signal is intended for acquisition utilities that manage the selection lifecycle.
   * It is not consumed by configureFileInput() or bindFileInput().
   */
  signal?: AbortSignal;
}

/**
 * Extends native file selection options with media-specific acquisition preferences.
 *
 * The browser and operating system determine which acquisition sources are presented,
 * such as a file picker, photo library or camera application.
 */
export interface MediaSelectionOptions extends FileSelectionOptions {
  /**
   * Preferred category of media files.
   *
   * Used to derive the accept attribute when no explicit accept value is supplied.
   *
   * - `image`: Image files only.
   * - `video`: Video files only.
   * - `image-and-video`: Both image and video files.
   */
  kind?: "image" | "video" | "image-and-video";

  /**
   * Preferred camera orientation for native media capture.
   *
   * The user-facing camera is typically used for selfies, while the environment-facing
   * camera is typically used for capturing the surroundings.
   *
   * This option is a platform-dependent hint rather than a guarantee that a camera
   * application will be opened or that the requested camera will be selected.
   */
  capture?: "user" | "environment";
}

/**
 * Configures an existing HTML input element for native file or media acquisition.
 *
 * An explicit accept value takes precedence over the media category. When neither is
 * supplied, no file type filter is applied.
 *
 * Multiple selection is disabled whenever a camera capture preference is specified,
 * reflecting the single-capture acquisition workflow.
 *
 * The function modifies the supplied input element but does not open the native picker,
 * register event listeners or take ownership of the element.
 *
 * @param input - Caller-owned HTML input element to configure.
 * @param options - File selection and media acquisition preferences.
 */
export function configureFileInput(input: HTMLInputElement, options: MediaSelectionOptions = {}): void {
  input.type = "file";

  // Prefer an explicit file type filter over the filter derived from the media category.
  input.accept =
    options.accept ??
    (options.kind === "image"
      ? "image/*"
      : options.kind === "video"
        ? "video/*"
        : options.kind
          ? "image/*,video/*"
          : "");

  // Camera capture is treated as a single-file acquisition operation.
  input.multiple = !options.capture && (options.multiple ?? false);

  // Remove obsolete capture preferences when reconfiguring an existing input element.
  if (options.capture) input.setAttribute("capture", options.capture);
  else input.removeAttribute("capture");
}

/**
 * Subscribes to successful file selections from an existing HTML file input.
 *
 * Selected files are copied into an independent array before the input value is reset.
 * Resetting the input allows the user to select the same file again and receive another
 * change event.
 *
 * Empty selections and change events received while the input is disabled do not invoke
 * the callback. Cancelling the native picker therefore leaves application state unchanged.
 *
 * The caller remains responsible for validating selected files, including their actual
 * content types, sizes and other application-specific restrictions.
 *
 * The returned unsubscribe function removes the event listener without removing the input
 * element or changing its configuration.
 *
 * @param input - Caller-owned HTML file input element to observe.
 * @param onFiles - Callback receiving a snapshot of successfully selected files.
 * @returns Unsubscribe function that removes the registered change listener.
 */
export function bindFileInput(input: HTMLInputElement, onFiles: (files: File[]) => void): () => void {
  const change = () => {
    // Snapshot the selected files before clearing the native input's file selection.
    const files = Array.from(input.files ?? []);

    // Allow subsequent selection of the same file to produce another change event.
    input.value = "";

    // Notify the application only when an enabled input contains a nonempty selection.
    if (!input.disabled && files.length) onFiles(files);
  };

  input.addEventListener("change", change);

  return () => input.removeEventListener("change", change);
}
