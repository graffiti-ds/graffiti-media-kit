/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Checks and normalizes project files according to the unambiguous whitespace requirements
 * of .editorconfig without rewriting code or changing its structure.
 *
 * The script normalizes line endings to LF, removes trailing whitespace and ensures exactly
 * one final newline. Markdown trailing whitespace is intentionally preserved because it can
 * represent a hard line break.
 *
 * By default, the script reports files that require normalization and exits with an error.
 * With --write, the affected files are updated automatically.
 *
 * Usage:
 *   npm run whitespace:check  Check files without modifying them
 *   npm run whitespace:fix        Normalize affected files
 */

import { readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { extname, join, relative } from "node:path";

/** Absolute path to the project root, independent of the current working directory. */
const root = fileURLToPath(new URL("../../", import.meta.url));

/** Determines whether affected files are modified or only reported. */
const write = process.argv.includes("--write");

/** Directories and entries excluded from whitespace verification. */
const excluded = new Set([
  ".git",
  "artifacts",
  "coverage",
  "dist",
  "node_modules",
  "playground-dist",
  "playwright-report",
  "test-results"
]);

/** Supported text file extensions eligible for whitespace normalization. */
const extensions = new Set([".ts", ".js", ".mjs", ".json", ".html", ".css", ".md", ".yml", ".yaml"]);

/** Additional text files identified by their names rather than their extensions. */
const special = new Set([".editorconfig", ".gitattributes", ".gitignore", "LICENSE"]);

/** Number of files requiring whitespace normalization. */
let changed = 0;

/**
 * Recursively checks eligible files within a directory and optionally normalizes their
 * whitespace. Generated output, installed dependencies and symbolic links are ignored.
 *
 * Files are processed sequentially to keep filesystem operations predictable and avoid
 * excessive concurrent reads and writes in large projects.
 *
 * @param {string} directory - Absolute path to the directory being checked.
 * @returns {Promise<void>} Resolves when all eligible files have been processed.
 * @throws {Error} If a directory cannot be read or an eligible file cannot be accessed.
 */
async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (excluded.has(entry.name)) continue;

    const path = join(directory, entry.name);

    if (entry.isDirectory()) await check(path);
    else if (entry.isFile() && (extensions.has(extname(path)) || special.has(entry.name))) {
      const original = await readFile(path, "utf8");

      // Normalize Windows and legacy Macintosh line endings to LF for consistent
      // source files across development platforms.
      let normalized = original.replace(/\r\n?/g, "\n");

      // Preserve Markdown trailing whitespace because it can carry formatting semantics.
      if (extname(path) !== ".md") normalized = normalized.replace(/[\t ]+$/gm, "");

      // Ensure exactly one final newline, including for previously empty files.
      normalized = normalized.replace(/\n*$/, "\n");

      // Avoid unnecessary writes and preserve timestamps of already compliant files.
      if (original === normalized) continue;

      changed++;
      console.log(relative(root, path));

      if (write) await writeFile(path, normalized);
    }
  }
}

await check(root);

// A failed check produces a nonzero exit code so local quality gates and CI workflows
// can reject noncompliant files without automatically modifying the source tree.
if (changed && !write) {
  console.error("Whitespace check failed. Run npm run whitespace:fix.");
  process.exitCode = 1;
} else console.log(write ? `Normalized ${changed} files.` : "Whitespace check passed.");
