/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared environment validation for browser-dependent media operations.
 *
 * Browser capabilities are checked when an operation is invoked rather than when the module
 * is imported. This allows the library to be imported safely in server-side rendering (SSR)
 * environments and other runtimes without a browser document.
 *
 * Operations requiring a secure context can enable an additional security check.
 */

import { MediaError } from "../shared/media-error.js";

/**
 * Ensures that the current execution environment provides a browser document and,
 * optionally, a secure context.
 *
 * Native media APIs such as camera and microphone acquisition typically require a secure
 * context. HTTPS and potentially trustworthy local origins, such as localhost, generally
 * satisfy this requirement.
 *
 * The secure context check rejects environments explicitly reported as insecure. An
 * unavailable isSecureContext property does not cause rejection.
 *
 * This function validates general environment requirements only. Callers must separately
 * verify the availability of the specific browser APIs required by their operations.
 *
 * @param secure - Whether to additionally require a secure context. Defaults to false.
 * @throws {MediaError} If no browser document is available or the environment
 *   is explicitly insecure when a secure context is required.
 */
export function requireBrowser(secure = false): void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new MediaError("unsupported", "This operation requires a browser document.");
  }

  if (secure && globalThis.isSecureContext === false) {
    throw new MediaError("insecure-context", "This operation requires HTTPS or a trusted local origin.");
  }
}
