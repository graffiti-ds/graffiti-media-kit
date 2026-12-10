/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides synchronous file extraction from native clipboard and drag-and-drop events.
 *
 * Browsers restrict access to transferred data depending on the current event and its
 * associated security context. Files must therefore be extracted synchronously within
 * the originating paste or drop event handler, before crossing an asynchronous boundary.
 *
 * These utilities preserve native File objects, including their identity, order and
 * metadata. They do not read file contents, request clipboard permissions, retrieve
 * remote resources or modify the originating event.
 *
 * Applications retain responsibility for accepting transfers, controlling default browser
 * behavior and validating extracted files.
 */

/**
 * Determines whether a data transfer advertises file items without reading their contents.
 *
 * This passive check is particularly useful during dragover events, when the browser may
 * expose transfer metadata while protecting access to the actual files.
 *
 * A positive result indicates a potential file transfer, not a guarantee that readable
 * files will be available when the transfer completes. Directory transfers, for example,
 * may advertise file items without exposing corresponding File objects.
 *
 * @param data - Native clipboard or drag-and-drop data transfer, if available.
 * @returns Whether the transfer advertises files or contains items of the file kind.
 */
export function hasTransferFiles(data: DataTransfer | null | undefined): boolean {
  return !!data && (data.types.includes("Files") || Array.from(data.items).some((item) => item.kind === "file"));
}

/**
 * Takes a synchronous snapshot of the native files exposed by a data transfer.
 *
 * The native FileList is preferred because it directly represents the files made available
 * by the browser. File-kind transfer items are inspected only when the FileList is empty,
 * avoiding duplicate extraction from two representations of the same transfer.
 *
 * The returned array preserves the native order, identity and metadata of extracted files.
 * Missing transfers, text-only transfers and inaccessible file data produce an empty array.
 *
 * This function must be called synchronously within the originating paste or drop event
 * handler because access to the underlying transfer data may be restricted afterward.
 *
 * Text and URL items are ignored. Directory traversal, remote resource retrieval, content
 * validation and modification of the native transfer are outside the scope of this utility.
 *
 * @param data - Native clipboard or drag-and-drop data transfer, if available.
 * @returns Independent array of the accessible native File objects.
 */
export function getTransferFiles(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];

  // Prefer the native FileList to avoid extracting the same files from multiple representations.
  const files = Array.from(data.files);

  if (files.length) return files;

  // Fall back to individual file items when the browser exposes no files through FileList.
  for (const item of Array.from(data.items)) {
    if (item.kind !== "file") continue;

    const file = item.getAsFile();

    // A file-kind item may not expose an accessible File object, for example for directories.
    if (file !== null) files.push(file);
  }

  return files;
}

/**
 * Extracts files exposed by a native clipboard paste event.
 *
 * Applications can use this function to receive pasted images, documents and other files
 * made available by the browser through the event's clipboard data.
 *
 * Unlike asynchronous Clipboard API operations, this function reads only the data already
 * exposed by the originating event and does not request additional clipboard permissions.
 *
 * The function does not prevent the event's default action or stop its propagation.
 * Applications can decide whether to consume the event based on the extracted files.
 *
 * Call synchronously within the paste event handler, before awaiting other operations.
 *
 * @param event - Native clipboard paste event.
 * @returns Independent array of accessible clipboard files, or an empty array if none exist.
 */
export function getClipboardFiles(event: ClipboardEvent): File[] {
  return getTransferFiles(event.clipboardData);
}

/**
 * Extracts files exposed by a native drag-and-drop event.
 *
 * Applications can use this function to implement file drop zones without depending on
 * a particular user interface framework or file upload mechanism.
 *
 * The function does not control drag acceptance, prevent default browser behavior or
 * stop event propagation. These responsibilities remain with the caller, together with
 * validation of the extracted files.
 *
 * Call synchronously within the drop event handler. During earlier drag events, use
 * hasTransferFiles() to inspect whether the transfer advertises file items.
 *
 * @param event - Native drop event containing the transferred data.
 * @returns Independent array of accessible dropped files, or an empty array if none exist.
 */
export function getDroppedFiles(event: DragEvent): File[] {
  return getTransferFiles(event.dataTransfer);
}
