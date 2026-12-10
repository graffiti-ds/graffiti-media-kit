/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Configures the file and media selection demonstrations.
 *
 * Supports native attachment selection, separate file and media selection, camera capture, clipboard paste
 * and drag-and-drop file acquisition through the shared MediaKit APIs.
 *
 * Coordinates pending picker operations, presents received file metadata and
 * synchronizes control availability with browser capabilities and picker state.
 */

import {
  getFileSelectionActions,
  selectAttachments,
  selectFiles,
  selectMedia,
  capturePhoto,
  getClipboardFiles,
  getDroppedFiles,
  hasTransferFiles
} from "../../../dist/index.js";
import { fileActions } from "./file-actions.js";

/**
 * Initializes the file selection demonstration and registers its event handlers and actions.
 *
 * All acquisition methods share the same result presentation. Pending picker operations
 * can be cancelled or superseded by another source, such as clipboard paste or drag and drop.
 *
 * @param {import("../../types.js").PlaygroundApplication} app - The shared playground application context.
 * @returns {{ update: () => void, cleanup: () => void }} Functions for updating
 *   control availability and resetting the file selection demonstration.
 */
export function setupFileSelection(app) {
  const { $, action, updateControls, set } = app;

  // Identifies the current picker operation and provides its cancellation signal.
  /** @type {AbortController | undefined} */
  let picker;

  /**
   * Displays the metadata of files received through a supported acquisition method.
   *
   * File names, MIME types and sizes are presented without reading file contents.
   * Diagnostic events retain only the acquisition source and number of received files.
   *
   * @param {File[]} files - The received files.
   * @param {string} source - The human-readable acquisition method.
   */
  function showFiles(files, source) {
    app.log.add("files", "received", { source, count: files.length });

    $("file-output").textContent = files.length
      ? `${source} · ${files.length} file(s)\n${files
          .map((file) => `${file.name} · ${file.type || "unknown type"} · ${file.size.toLocaleString()} bytes`)
          .join("\n")}`
      : `${source}: no files received.`;
  }

  /**
   * Cancels and invalidates the current picker operation.
   *
   * Aborting the operation does not necessarily close an open native system picker.
   * Clearing the operation reference prevents obsolete results from updating the
   * playground when the native picker eventually completes.
   */
  function cancelPendingPicker() {
    picker?.abort();
    picker = undefined;

    updateControls();
  }

  /**
   * Clears the file selection presentation and invalidates pending picker operations.
   *
   * Resets both the transfer target's text content and the displayed file metadata.
   */
  function clearFiles() {
    cancelPendingPicker();

    $("transfer-target").value = "";
    $("file-output").textContent = "No files selected.";
  }

  const transferTarget = $("transfer-target");

  // Handle files pasted from the clipboard while preserving ordinary text paste behavior.
  transferTarget.addEventListener("paste", (event) => {
    if (app.cleaning) return;

    const files = getClipboardFiles(event);

    // Leave the browser's default paste behavior intact when no files are present.
    if (!files.length) return;

    event.preventDefault();

    // Clipboard files supersede any pending native picker operation.
    cancelPendingPicker();
    showFiles(files, "Clipboard");
  });

  // Accept file transfers without interfering with unrelated drag-and-drop operations.
  transferTarget.addEventListener("dragover", (event) => {
    if (!event.dataTransfer || !hasTransferFiles(event.dataTransfer)) return;

    // Preventing the default dragover behavior enables subsequent drop events.
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });

  // Extract dropped files and present them through the shared file result display.
  transferTarget.addEventListener("drop", (event) => {
    const files = getDroppedFiles(event);

    // Preserve native behavior for non-file transfers. A recognized file transfer
    // must still be intercepted even when no accessible files can be extracted.
    if (!files.length && !hasTransferFiles(event.dataTransfer)) return;

    event.preventDefault();

    // Suppress file processing while the application is being cleaned up.
    if (app.cleaning) return;

    cancelPendingPicker();
    showFiles(files, "Drag and drop");
  });

  /**
   * Opens the requested native file, media or camera picker.
   *
   * File and media selection use the configured multiple-selection option and
   * accepted file types. Camera capture uses the selected facing direction.
   *
   * Each operation receives its own AbortController, which also serves as an identity
   * guard. Results are presented only while the operation remains current.
   *
   * Native picker invocation occurs directly through the user-triggered action,
   * preserving the browser's transient user activation where required.
   *
   * @param {"attachments" | "files" | "media" | "camera"} kind - The requested acquisition method.
   * @returns {Promise<void>} Resolves when selection and result presentation have completed.
   * @throws {Error} If the acquisition operation fails.
   */
  async function pick(kind) {
    const current = new AbortController();
    picker = current;

    updateControls();

    try {
      // Snapshot the shared selection options before opening the native picker.
      // An empty accept value leaves file type selection unrestricted by this option.
      const accept = $("accept").value;
      const options = {
        signal: current.signal,
        multiple: $("multiple").checked,
        ...(accept ? { accept } : {})
      };

      // Normalize all acquisition methods to an array of files. Camera capture
      // produces at most one file, which is omitted when no image was received.
      const files =
        kind === "attachments"
          ? await selectAttachments(options)
          : kind === "files"
            ? await selectFiles(options)
            : kind === "media"
              ? await selectMedia(options)
              : [
                  await capturePhoto({
                    signal: current.signal,
                    facing: /** @type {"user" | "environment"} */ ($("facing").value)
                  })
                ].filter((file) => file !== null);

      // Ignore results from operations superseded by cleanup, clipboard paste,
      // drag and drop or another picker operation.
      if (picker === current) {
        if (files.length) showFiles(files, fileActions[kind].source);
        else {
          // A completed picker operation without selected files represents cancellation.
          app.log.add("files", "cancelled");
          $("file-output").textContent = "Selection cancelled.";
        }
      }
    } catch (error) {
      // Superseded pickers must not report late native errors.
      if (picker === current) throw error;
    } finally {
      // An older operation must not invalidate a newer pending selection.
      if (picker === current) {
        picker = undefined;
        updateControls();
      }
    }
  }

  // Register native acquisition actions through the shared application action handler.
  for (const [kind, { id }] of Object.entries(fileActions))
    action(id, () => pick(/** @type {keyof typeof fileActions} */ (kind)), { blockedDuringProbe: kind === "camera" });

  // Request cancellation without immediately discarding the operation reference,
  // allowing the current picker to settle through its normal completion path.
  action("cancel-picker", () => picker?.abort());

  action("clear-files", clearFiles);
  $("file-strategy").addEventListener("change", updateControls);

  /**
   * Updates acquisition and cancellation control availability.
   *
   * Native acquisition actions require file input support and no pending picker.
   * Dedicated native camera and photo library availability may remain unknown until
   * the browser presents its platform-specific selection interface.
   *
   * Cancellation is available only while a picker operation is pending.
   */
  function update() {
    const actions = getFileSelectionActions(
      /** @type {import("../../../dist/index.js").FileSelectionStrategy} */ ($("file-strategy").value || "native")
    );
    for (const [kind, { id }] of Object.entries(fileActions)) {
      const visible = actions.includes(/** @type {keyof typeof fileActions} */ (kind));
      const element = $(id);
      if (element.hidden === visible) element.hidden = !visible;
      set(id, visible && app.caps.fileInput && !picker);
    }
    const preference = $("capture-preference");
    const hidePreference = !actions.includes("camera");
    if (preference.hidden !== hidePreference) preference.hidden = hidePreference;
    set("file-strategy", !picker && !app.cleaning);
    set("cancel-picker", !!picker);
  }

  return { update, cleanup: clearFiles };
}
