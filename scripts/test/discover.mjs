/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides deterministic test discovery for the compiled-library and installed-package runners.
 *
 * Both runners use explicit paths rather than shell-expanded patterns, ensuring that nested
 * suites are included consistently across development platforms.
 */

import { readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * Discovers test files recursively without relying on shell glob expansion. Only regular
 * files with the .test.mjs suffix are included; helper modules and symbolic links are ignored.
 *
 * @param {string} directory - Absolute suite directory.
 * @returns {Promise<string[]>} Sorted absolute paths to discovered tests.
 * @throws {Error} If the directory is missing or contains no tests.
 */
export async function discoverTests(directory) {
  // Native recursive directory reading does not descend into symbolic links. Keep only regular
  // test files so helper modules and directories with a test-like name cannot be executed.
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"))
    .map((entry) => join(entry.parentPath, entry.name));

  if (!files.length) throw new Error(`No test files found in ${directory}`);
  return files.sort();
}
