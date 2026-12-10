/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides asynchronous file and media acquisition through native browser file pickers.
 *
 * Each acquisition creates a temporary file input, configures its selection preferences
 * and opens the native picker directly from a user gesture. The browser and operating
 * system determine which acquisition sources are available, such as a file browser,
 * photo library or camera application.
 *
 * Temporary input elements and event listeners are removed when the selection completes,
 * is cancelled or fails. Applications do not need to manage their own file input elements.
 *
 * File type filters and camera-facing preferences are platform-dependent hints rather
 * than guarantees. Validation of selected files remains the responsibility of the caller.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { requireBrowser } from "../internal/environment.js";
import { configureFileInput, type FileSelectionOptions, type MediaSelectionOptions } from "./file-input.js";

/**
 * Determines whether an application presents one native attachment action or separate
 * acquisition actions. This is a presentation policy, not browser capability detection.
 */
export type FileSelectionStrategy = "native" | "separate";

/** Identifies an acquisition action an application can present to the user. */
export type FileSelectionAction = "attachments" | "files" | "media" | "camera";

const NATIVE_ACTIONS: readonly FileSelectionAction[] = Object.freeze(["attachments"]);
const SEPARATE_ACTIONS: readonly FileSelectionAction[] = Object.freeze(["files", "media", "camera"]);

/**
 * Returns the recommended application actions for the requested selection strategy.
 *
 * The default native strategy delegates source selection to the operating system. The
 * separate strategy exposes file, media and camera requests individually, but any of them
 * may still present a native source-selection menu. No dedicated photo-library access
 * is implied. The returned list is immutable and safe to obtain outside a browser.
 *
 * Use getMediaCapabilities().fileInput separately to determine whether native file
 * inputs are supported. Individual native source availability cannot be predicted.
 *
 * @param strategy - Application selection policy, defaulting to "native".
 * @returns The ordered acquisition actions to present.
 * @throws {MediaError} If the selection strategy is invalid.
 */
export function getFileSelectionActions(strategy: FileSelectionStrategy = "native"): readonly FileSelectionAction[] {
  if (strategy === "native") return NATIVE_ACTIONS;
  if (strategy === "separate") return SEPARATE_ACTIONS;
  throw new MediaError("invalid-options", "Invalid file selection strategy.", undefined, "file-selection");
}

/**
 * Opens one native attachment picker directly from a user gesture.
 *
 * Without an accept filter, all file types are eligible. No media category or camera
 * capture hint is applied, so the browser can present its normal acquisition sources.
 * A filter may restrict the available sources; neither the number of native menus nor
 * direct access to an individual source can be guaranteed. Selected files must still
 * be validated by the application.
 *
 * Cancellation resolves with an empty array, as with selectFiles().
 *
 * @param options - Optional file type filters, multiple selection and cancellation settings.
 * @returns The selected files, or an empty array on cancellation.
 * @throws {MediaError} If native picker activation fails or the browser is unavailable.
 */
export function selectAttachments(options: FileSelectionOptions = {}): Promise<File[]> {
  // Forward only generic file preferences, even when a caller reuses media options.
  const { accept, multiple, signal } = options;
  return openInput({
    ...(accept !== undefined ? { accept } : {}),
    ...(multiple !== undefined ? { multiple } : {}),
    ...(signal !== undefined ? { signal } : {})
  });
}

/**
 * Opens a native file picker using the supplied selection preferences.
 *
 * The picker must be opened directly from a user gesture, such as a button click,
 * to satisfy browser user activation requirements. A temporary file input is created
 * and removed automatically when the selection operation finishes.
 *
 * Cancelling the picker or aborting the operation resolves the promise with an empty
 * array rather than rejecting it.
 *
 * @param options - Optional file type filters, multiple selection and cancellation settings.
 * @returns A promise resolving to the selected files, or an empty array on cancellation.
 * @throws {MediaError} If the browser environment is unavailable or opening the
 *   native picker fails.
 */
export function selectFiles(options: FileSelectionOptions = {}): Promise<File[]> {
  return openInput(options);
}

/**
 * Opens a native media picker for selecting images, videos or both.
 *
 * By default, both image and video files are accepted. Callers can restrict the media
 * category, provide an explicit accept filter or specify a camera-facing preference.
 *
 * Available acquisition sources depend on the browser and operating system. Mobile
 * devices may offer access to the camera or photo library, while desktop browsers
 * may present a conventional file picker.
 *
 * This function must be called directly from a user gesture.
 *
 * @param options - Optional media category, file filters, capture preferences and cancellation.
 * @returns A promise resolving to the selected media files, or an empty array on cancellation.
 * @throws {MediaError} If the browser environment is unavailable or opening the
 *   native picker fails.
 */
export function selectMedia(options: MediaSelectionOptions = {}): Promise<File[]> {
  return openInput({ kind: "image-and-video", ...options });
}

/**
 * Requests a single photo using native file input capture functionality.
 *
 * The environment-facing camera is preferred by default. Callers can request the
 * user-facing camera instead. These preferences are interpreted by the browser and
 * operating system and do not guarantee that a specific camera will be opened.
 *
 * On platforms without native file input camera capture support, the browser may
 * display a regular image file picker instead.
 *
 * Unlike a live camera controller, this function does not acquire a persistent media
 * stream or provide direct access to camera hardware.
 *
 * This function must be called directly from a user gesture.
 *
 * @param options - Optional file selection settings and preferred camera orientation.
 * @returns A promise resolving to the selected photo, or null on cancellation.
 * @throws {MediaError} If the browser environment is unavailable or opening the
 *   native picker fails.
 */
export async function capturePhoto(
  options: Omit<FileSelectionOptions, "multiple"> & { facing?: "user" | "environment" } = {}
): Promise<File | null> {
  return (await openInput({ ...options, kind: "image", capture: options.facing ?? "environment" }))[0] ?? null;
}

/**
 * Creates and opens a temporary native file input and manages its selection lifecycle.
 *
 * The input is created and opened synchronously within the promise executor to preserve
 * the user activation associated with the original interaction.
 *
 * Successful selection resolves with a snapshot of the selected files. Native picker
 * cancellation and AbortSignal cancellation resolve with an empty array.
 *
 * Aborting the operation releases the temporary input and its listeners but does not
 * guarantee that an already opened operating system picker will close immediately.
 *
 * @param options - Effective file and media selection configuration.
 * @returns A promise resolving to the selected files, or an empty array on cancellation.
 * @throws {MediaError} If initialization or native picker activation fails.
 */
function openInput(options: MediaSelectionOptions): Promise<File[]> {
  return new Promise((resolve, reject) => {
    let input: HTMLInputElement | undefined;
    let finished = false;

    /**
     * Completes the selection operation and releases all temporary resources.
     *
     * The completion guard prevents overlapping native events and cancellation callbacks
     * from settling the promise or removing resources more than once.
     *
     * @param files - Files selected during the operation.
     * @param error - Optional normalized error responsible for the failure.
     */
    const finish = (files: File[], error?: MediaError) => {
      if (finished) return;

      finished = true;

      // Detach all listeners before removing the temporary input from the document.
      options.signal?.removeEventListener("abort", cancel);
      input?.removeEventListener("change", change);
      input?.removeEventListener("cancel", cancel);
      input?.remove();

      if (error) reject(error);
      else resolve(files);
    };

    // Snapshot the selected files before cleanup removes the temporary input element.
    const change = () => finish(Array.from(input?.files ?? []));

    // Native picker cancellation and application cancellation share the same result.
    const cancel = () => finish([]);

    // An already cancelled operation must not create an input or open a native picker.
    if (options.signal?.aborted) {
      cancel();
      return;
    }

    try {
      requireBrowser();

      // Check transient user activation when the browser exposes this information.
      // Browsers without the UserActivation API rely on their native picker restrictions.
      if (navigator.userActivation?.isActive === false)
        throw new MediaError(
          "invalid-state",
          "Open the picker directly from a user gesture.",
          undefined,
          "file-selection"
        );

      // Create an independent input for each operation to avoid retaining previous
      // selections or interfering with application-owned file inputs.
      input = document.createElement("input");

      configureFileInput(input, options);

      input.hidden = true;

      // Register selection and cancellation listeners before opening the picker so
      // early native events cannot be missed.
      input.addEventListener("change", change);
      input.addEventListener("cancel", cancel);

      options.signal?.addEventListener("abort", cancel, { once: true });

      // Attach the input to the document for compatibility with native picker behavior.
      // Fall back to the document element when the body is not yet available.
      (document.body ?? document.documentElement).append(input);

      // Prefer the dedicated native picker API. Use programmatic activation as a
      // compatibility fallback when showPicker() is unavailable.
      if (typeof input.showPicker === "function") input.showPicker();
      else input.click();
    } catch (error) {
      // Normalize native failures and release any resources allocated during initialization.
      finish([], normalizeError(error, "unexpected", "file-selection"));
    }
  });
}
