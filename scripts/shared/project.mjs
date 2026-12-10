/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared project paths and utility functions for build, package, test and release
 * scripts.
 */

import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

/**
 * The project root directory, resolved relative to this module rather than the caller's
 * working directory.
 */
export const root = new URL("../../", import.meta.url);

/**
 * The output directory for generated npm archives and associated release metadata.
 */
export const npmDirectory = new URL("artifacts/npm/", root);

/**
 * The output directory for the generated static playground website.
 */
export const playgroundDirectory = new URL("artifacts/playground/", root);

/**
 * The canonical path of the generated npm package archive.
 */
export const archive = new URL("package.tgz", npmDirectory);

/**
 * Determines whether the specified module is being executed directly as the program entry
 * point rather than imported by another module.
 *
 * @param {string} url - The module URL, typically provided by `import.meta.url`.
 * @returns {boolean} Whether the module is the program entry point.
 */
export function isMain(url) {
  return Boolean(process.argv[1] && url === pathToFileURL(process.argv[1]).href);
}

/**
 * Reads and parses a UTF-8 encoded JSON file. File system and JSON parsing errors are
 * propagated to the caller.
 *
 * @param {string | URL} path - The path or file URL of the JSON file.
 * @returns {Promise<any>} The parsed JSON value.
 */
export async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

/**
 * Computes a SHA-512 integrity string using Base64 encoding and the standard Subresource
 * Integrity (SRI) format used by npm package metadata.
 *
 * @param {import("node:crypto").BinaryLike} bytes - The content to hash.
 * @returns {string} The integrity string in `sha512-<base64>` format.
 */
export function sha512(bytes) {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}
