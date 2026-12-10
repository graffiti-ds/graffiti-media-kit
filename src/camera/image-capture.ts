/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides image capture and encoding utilities for native camera tracks and decoded
 * video frames.
 *
 * Native still photography uses the browser's ImageCapture API when available.
 * Video frame capture uses a temporary canvas and can serve as an alternative
 * when native still photography is unavailable or unsupported.
 *
 * Both capture methods support configurable image formats, encoding quality,
 * maximum output dimensions and filenames. Images are never enlarged, and their
 * original aspect ratio is preserved apart from pixel rounding.
 *
 * These utilities do not acquire camera hardware or take ownership of media streams,
 * tracks or video elements. Temporary image processing resources are released after
 * successful completion, failure or cancellation.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { bounded, checkAbort, DEFAULT_STARTUP_TIMEOUT_MS } from "../internal/async.js";
import { timeoutMs } from "../internal/validation.js";

/**
 * Configures image encoding, output dimensions and filenames.
 *
 * The actual output format depends on the browser's encoding capabilities.
 * Unsupported canvas encoding formats may fall back to PNG.
 */
export interface StillImageOptions {
  /**
   * Requested output image MIME type.
   *
   * Canvas-based encoding defaults to JPEG. Native still images retain their original
   * format when no image transformation is requested.
   */
  mimeType?: "image/png" | "image/jpeg" | "image/webp";

  /**
   * Requested image encoding quality, ranging from zero to one.
   *
   * Applies to image formats that support configurable compression quality, such as
   * JPEG and WebP. If omitted, the browser selects its default encoding quality.
   */
  quality?: number;

  /**
   * Filename assigned to the captured image.
   *
   * If omitted, a filename is generated from the actual output MIME type,
   * for example "photo.jpg" or "photo.png".
   */
  fileName?: string;

  /**
   * Maximum output image width in pixels.
   *
   * Must be a positive integer. The original aspect ratio is preserved, and images
   * smaller than the requested limit are not enlarged.
   */
  maxWidth?: number;

  /**
   * Maximum output image height in pixels.
   *
   * Must be a positive integer. When both maximum dimensions are supplied, the image
   * is scaled to fit within both limits.
   */
  maxHeight?: number;

  /**
   * Timeout for an individual asynchronous image processing operation, in milliseconds.
   *
   * Defaults to the library's standard startup timeout. Native photography, image
   * decoding and canvas encoding each apply this timeout independently.
   */
  timeoutMs?: number;
}

/**
 * Determines how a still image is acquired from a camera session.
 *
 * - `auto`: Prefer native still photography and fall back to a decoded video frame
 *   when native capture or the required native image decoding is unavailable.
 * - `native`: Require native still photography without falling back to a video frame.
 * - `frame`: Capture the current decoded frame of a live video preview.
 */
export type StillPhotoMethod = "auto" | "native" | "frame";

/**
 * Configures native still photography and optional video frame fallback.
 *
 * A live video preview is required when frame capture is explicitly requested or
 * when automatic capture falls back to a decoded video frame.
 */
export interface StillPhotoOptions extends StillImageOptions {
  /** Preferred image acquisition method. Defaults to "auto". */
  method?: StillPhotoMethod;

  /**
   * Caller-owned video element displaying the active camera stream.
   *
   * Required for frame capture and automatic frame fallback. The video element must
   * remain associated with the same media stream throughout the capture operation.
   */
  preview?: HTMLVideoElement;
}

/**
 * Minimal interface describing the native ImageCapture functionality required by
 * this module.
 *
 * A local structural interface avoids depending on browser-specific TypeScript
 * declarations for the complete ImageCapture API.
 */
interface NativeImageCapture {
  /** Requests a still image exposure and returns the encoded image data. */
  takePhoto(): Promise<Blob>;
}

/**
 * Resolves the optional native ImageCapture constructor from the current environment.
 *
 * Accessing the constructor through globalThis allows the module to be imported
 * safely in environments where the ImageCapture API is unavailable.
 *
 * @returns Native ImageCapture constructor, or undefined when unavailable.
 */
function imageCaptureConstructor(): (new (track: MediaStreamTrack) => NativeImageCapture) | undefined {
  return (globalThis as typeof globalThis & { ImageCapture?: new (track: MediaStreamTrack) => NativeImageCapture })
    .ImageCapture;
}

/**
 * Determines whether the current environment exposes native still photography.
 *
 * This is a passive capability check. It does not request camera permission,
 * acquire hardware or attempt to capture an image.
 *
 * API availability does not guarantee that a particular camera track supports
 * native still photography successfully.
 *
 * @returns Whether the ImageCapture constructor and its takePhoto method are available.
 */
export function nativePhotoAvailable(): boolean {
  return (
    typeof imageCaptureConstructor() === "function" &&
    typeof imageCaptureConstructor()?.prototype.takePhoto === "function"
  );
}

/**
 * Validates image encoding and processing options before allocating native resources.
 *
 * Runtime validation also protects JavaScript consumers that are not subject to
 * TypeScript's compile-time restrictions.
 *
 * @param options - Image encoding and processing configuration.
 * @throws {MediaError} If an encoding option, dimension or timeout is invalid.
 */
function validate(options: StillImageOptions): void {
  if (
    options.quality !== undefined &&
    (!Number.isFinite(options.quality) || options.quality < 0 || options.quality > 1)
  )
    throw new MediaError("invalid-options", "Image quality must be between 0 and 1.");

  // Require positive integer dimensions to avoid invalid canvas sizes.
  for (const dimension of [options.maxWidth, options.maxHeight]) {
    if (dimension !== undefined && (!Number.isSafeInteger(dimension) || dimension < 1))
      throw new MediaError("invalid-options", "Image dimensions must be positive integers.");
  }

  if (options.mimeType !== undefined && !["image/png", "image/jpeg", "image/webp"].includes(options.mimeType))
    throw new MediaError("invalid-options", "Unknown image MIME type.");

  timeoutMs(options.timeoutMs, "timeoutMs");
}

/**
 * Converts encoded image data into a named File suitable for upload or download.
 *
 * The filename extension is derived from the actual output MIME type rather than
 * the requested encoding format. This accounts for browser encoder fallback and
 * native cameras returning formats such as HEIC, HEIF or AVIF.
 *
 * @param blob - Encoded image data returned by the browser.
 * @param options - Configuration containing an optional explicit filename.
 * @returns Named image file preserving the actual output MIME type.
 * @throws {MediaError} If the captured image contains no data.
 */
function imageFile(blob: Blob, options: StillImageOptions): File {
  if (!blob.size) throw new MediaError("format-unsupported", "Image capture produced no data.");

  const extensions: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/heic": "heic",
    "image/heif": "heif",
    "image/avif": "avif"
  };

  // Unknown native image formats remain usable without assigning a misleading extension.
  const extension = Object.hasOwn(extensions, blob.type) ? extensions[blob.type] : "bin";

  return new File([blob], options.fileName ?? `photo.${extension}`, { type: blob.type });
}

/**
 * Encodes an image source using a temporary HTML canvas.
 *
 * The image is proportionally scaled to fit within the requested maximum dimensions
 * without enlarging the original. The canvas is created in the supplied document
 * so image processing can operate in the appropriate document context.
 *
 * Canvas encoding is asynchronous and is bounded by the configured timeout and
 * optional cancellation signal. The temporary canvas backing store is released
 * when processing ends.
 *
 * @param source - Decoded image source, such as a video element or ImageBitmap.
 * @param width - Original image width in pixels.
 * @param height - Original image height in pixels.
 * @param doc - Document used to create the temporary canvas.
 * @param options - Image encoding and output configuration.
 * @param signal - Optional cancellation signal associated with the capture operation.
 * @returns A promise resolving to the encoded image file.
 * @throws {MediaError} If canvas processing is unavailable, encoding fails,
 *   or the operation is cancelled or times out.
 */
async function encode(
  source: CanvasImageSource,
  width: number,
  height: number,
  doc: Document,
  options: StillImageOptions,
  signal?: AbortSignal
): Promise<File> {
  checkAbort(signal);

  // Use the most restrictive dimension limit and prevent enlargement by capping the scale at one.
  const scale = Math.min(1, (options.maxWidth ?? width) / width, (options.maxHeight ?? height) / height);

  const canvas = doc.createElement("canvas");

  // Round down to remain within the configured limits while preventing zero-sized output.
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));

  try {
    const context = canvas.getContext("2d");

    if (!context) throw new MediaError("unsupported", "Canvas 2D is unavailable.");

    // Draw and resize the source image in a single canvas operation.
    context.drawImage(source, 0, 0, canvas.width, canvas.height);

    // Convert the callback-based canvas encoder into a bounded promise. A null result
    // indicates that the browser could not produce encoded image data.
    const blob = await bounded(
      new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (value) =>
            value
              ? resolve(value)
              : reject(new MediaError("format-unsupported", "Image encoding failed.", undefined, "image-encode")),
          options.mimeType ?? "image/jpeg",
          options.quality
        )
      ),
      options.timeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
      "Image encoding did not finish.",
      signal,
      "image-encode"
    );

    return imageFile(blob, options);
  } catch (error) {
    throw normalizeError(error, "unexpected", "image-encode");
  } finally {
    // Reset the canvas dimensions to release its pixel backing store, including when
    // encoding fails or the enclosing operation is cancelled.
    canvas.width = canvas.height = 0;
  }
}

/**
 * Captures and encodes the current decoded frame of a video element.
 *
 * The video element must already contain a decoded frame. This function does not
 * acquire a media stream, start video playback or modify the video's source.
 *
 * It can be used with live camera previews, prerecorded videos and other video
 * sources that the browser permits drawing onto a canvas.
 *
 * Ownership of the video element and its associated media resources remains with
 * the caller.
 *
 * @param video - Video element containing the decoded frame to capture.
 * @param options - Optional image encoding, dimensions and filename configuration.
 * @returns A promise resolving to the captured image file.
 * @throws {MediaError} If no decoded frame is available, the options are invalid
 *   or image encoding fails.
 */
export async function captureVideoFrame(video: HTMLVideoElement, options: StillImageOptions = {}): Promise<File> {
  return captureFrame(video, options);
}

/**
 * Captures a decoded video frame with optional session cancellation.
 *
 * This shared implementation supports both independent video frame capture and
 * capture operations managed by a camera controller.
 *
 * The intrinsic video dimensions are used rather than the element's displayed
 * dimensions, preserving the available frame resolution before applying output limits.
 *
 * @param video - Video element containing a decoded frame.
 * @param options - Image encoding and output configuration.
 * @param signal - Optional cancellation signal associated with the capture operation.
 * @returns A promise resolving to the encoded image file.
 * @throws {MediaError} If validation or frame encoding fails, or the operation
 *   is cancelled or times out.
 */
export async function captureFrame(
  video: HTMLVideoElement,
  options: StillImageOptions = {},
  signal?: AbortSignal
): Promise<File> {
  try {
    validate(options);

    // HAVE_CURRENT_DATA (2) is the minimum ready state required for a decoded frame.
    // Intrinsic dimensions must also be available before drawing the video onto a canvas.
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2)
      throw new MediaError("invalid-state", "No decoded video frame is available.", undefined, "frame-capture");

    return await encode(video, video.videoWidth, video.videoHeight, video.ownerDocument, options, signal);
  } catch (error) {
    throw normalizeError(error, "unexpected", "frame-capture");
  }
}

/**
 * Captures a still image from an existing camera track.
 *
 * Native still photography is preferred by default because it may provide a higher
 * image resolution or different capture characteristics than a decoded preview frame.
 *
 * Automatic mode permits frame fallback when the native API is unavailable, native
 * image decoding is unavailable for a requested transformation, or native photography
 * explicitly reports that the operation is unsupported.
 *
 * Permission failures, cancellation, timeouts and other native capture errors are
 * propagated instead of being concealed by an alternative capture method.
 *
 * Native image data is returned unchanged when no transformation is requested.
 * Otherwise, the image is decoded into an ImageBitmap and encoded using a canvas.
 *
 * The caller retains ownership of the camera track, media stream and preview element.
 *
 * @param track - Existing camera video track used for native still photography.
 * @param stream - Camera media stream associated with the capture operation.
 * @param options - Capture method, encoding options and optional preview fallback.
 * @param signal - Cancellation signal associated with the active camera session.
 * @returns A promise resolving to the captured image file.
 * @throws {MediaError} If configuration is invalid, the requested capture
 *   method is unavailable, the preview is unrelated to the stream or capture fails.
 */
export async function captureTrackPhoto(
  track: MediaStreamTrack,
  stream: MediaStream,
  options: StillPhotoOptions,
  signal: AbortSignal
): Promise<File> {
  validate(options);
  checkAbort(signal);

  const method = options.method ?? "auto";

  if (method !== "auto" && method !== "native" && method !== "frame")
    throw new MediaError("invalid-options", "Unknown still photo method.");

  /**
   * Captures a frame from the associated video preview.
   *
   * Preview validation is performed immediately before capture because the caller
   * may have changed the video's source during an asynchronous native operation.
   */
  const frame = () => {
    if (!options.preview)
      throw new MediaError("invalid-options", "A decoded live preview is required for frame capture.");

    if (options.preview.srcObject !== stream)
      throw new MediaError("invalid-state", "Preview no longer displays the camera stream.");

    return captureFrame(options.preview, options, signal);
  };

  // Explicit frame capture does not require the native ImageCapture API.
  if (method === "frame") return frame();

  const Native = imageCaptureConstructor();

  // Automatic mode permits frame fallback when native still photography is unavailable.
  // Explicit native mode must instead report the missing capability.
  if (!Native || !nativePhotoAvailable()) {
    if (method === "auto" && options.preview) return frame();

    throw new MediaError("unsupported", "Native still capture is unavailable.");
  }

  // A filename change alone does not require decoding or re-encoding the native image.
  const transform =
    options.mimeType !== undefined ||
    options.quality !== undefined ||
    options.maxWidth !== undefined ||
    options.maxHeight !== undefined;

  // Native image transformations require a decoder that produces a canvas-compatible
  // image source. Check this capability before requesting a native still exposure.
  if (transform && typeof createImageBitmap !== "function") {
    if (method === "auto" && options.preview) return frame();

    throw new MediaError("unsupported", "Native image decoding is unavailable.");
  }

  let blob: Blob;

  try {
    // Bound the native still exposure without taking ownership of the camera track.
    blob = await bounded(
      new Native(track).takePhoto(),
      options.timeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
      "Native still capture did not finish.",
      signal,
      "still-capture"
    );
  } catch (error) {
    // Fall back only when native photography explicitly reports an unsupported operation.
    // Do not conceal permission, disconnection, cancellation or timeout failures.
    if (method === "auto" && options.preview && (error as { name?: string })?.name === "NotSupportedError")
      return frame();

    throw normalizeError(error, "unexpected", "still-capture");
  }

  checkAbort(signal);

  // Preserve the original native image data and avoid unnecessary decoding,
  // allocations and potentially lossy re-encoding when no transformation is requested.
  if (!transform) return imageFile(blob, options);

  // Native bitmap decoding cannot be cancelled directly. Track completion so a bitmap
  // arriving after cancellation or timeout can still be released.
  let finished = false;
  let bitmap: ImageBitmap | undefined;

  try {
    const pending = createImageBitmap(blob).then((value) => {
      if (finished) value.close();
      else bitmap = value;

      return value;
    });

    const image = await bounded(
      pending,
      options.timeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
      "Native photo decoding did not finish.",
      signal,
      "image-decode"
    );

    // Apply the requested transformations using the shared canvas encoder.
    // Prefer the preview's document when available.
    return await encode(image, image.width, image.height, options.preview?.ownerDocument ?? document, options, signal);
  } catch (error) {
    throw normalizeError(error, "unexpected", "image-decode");
  } finally {
    // Release an acquired bitmap immediately. The pending decoding handler releases
    // any bitmap that arrives after this operation has already ended.
    finished = true;
    bitmap?.close();
  }
}
