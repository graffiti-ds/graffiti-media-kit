/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared retry and polling utilities for npm registry operations.
 *
 * Read retries handle transient transport failures, while registry polling accounts for
 * delayed visibility of previously completed write operations. Both mechanisms use bounded
 * exponential backoff to avoid excessive registry requests.
 */

import { setTimeout as sleep } from "node:timers/promises";

/**
 * Executes a read operation with up to three additional attempts after the initial attempt.
 *
 * The caller determines which errors are retryable, allowing transport-specific error
 * classification without coupling this helper to a particular registry implementation.
 *
 * Failed attempts are separated by exponentially increasing delays of one, two and four
 * seconds. Non-retryable errors and failures on the final attempt are propagated immediately.
 *
 * This helper must only be used for read operations. Retrying publication or other write
 * operations could produce unintended duplicate requests.
 *
 * @template T
 * @param {() => Promise<T>} read - The asynchronous read operation.
 * @param {object} options - Retry configuration.
 * @param {(error: unknown) => boolean} options.retryable - Determines whether an error permits another attempt.
 * @param {(delay: number) => Promise<void>} [options.wait=sleep] - The delay function, replaceable in tests to avoid actual waiting.
 * @returns {Promise<T>} The result of the first successful read operation.
 * @throws {Error} If a non-retryable error occurs or all attempts are exhausted.
 */
export async function retryRead(read, { retryable, wait = sleep }) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt === 3 || !retryable(error)) throw error;

      await wait(1000 * 2 ** attempt);
    }
  }
}

/**
 * Polls registry state to confirm the outcome of a previously executed write operation.
 *
 * Registry changes may not become immediately visible after publication. This helper
 * performs up to six read attempts, separated by exponentially increasing delays.
 *
 * The read operation returns undefined while propagation is pending. Any other value,
 * including false or null, represents a terminal outcome and ends polling immediately.
 *
 * With the default initial delay of one second, the five waiting intervals are one,
 * two, four, eight and sixteen seconds, totaling 31 seconds excluding read execution time.
 *
 * Unlike retryRead(), this helper does not retry failed read operations. Errors are
 * propagated immediately to the caller.
 *
 * @template T
 * @param {() => Promise<T | undefined>} read - Reads and evaluates the current registry state.
 * @param {object} [options={}] - Polling configuration.
 * @param {(delay: number) => Promise<void>} [options.wait=sleep] - The delay function, replaceable in tests to avoid actual waiting.
 * @param {number} [options.delay=1000] - The initial waiting interval in milliseconds.
 * @returns {Promise<T | undefined>} The terminal result, or undefined if propagation remains unconfirmed after all polling attempts.
 * @throws {Error} If a read operation or waiting interval fails.
 */
export async function pollRegistry(read, { wait = sleep, delay = 1000 } = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const result = await read();

    if (result !== undefined) return result;

    // Avoid an unnecessary delay after the final polling attempt.
    if (attempt < 5) await wait(delay * 2 ** attempt);
  }
}

/**
 * Rejects malformed or mismatched registry metadata before it can authorize a write.
 * A tag lookup may return any version; an exact lookup must identify that exact version.
 * Missing-resource handling belongs to the transport, never to this validator.
 *
 * @param {unknown} metadata - Registry metadata after transport-specific normalization.
 * @param {string} name - Expected package name.
 * @param {string | undefined} version - Expected version, or undefined for a tag lookup.
 * @param {string} message - Diagnostic for invalid metadata.
 * @returns {object} The validated metadata.
 */
export function validatePackageMetadata(metadata, name, version, message) {
  if (
    !metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
    metadata.name !== name || typeof metadata.version !== "string" ||
    (version !== undefined && metadata.version !== version)
  ) {
    throw new Error(message);
  }
  return metadata;
}
