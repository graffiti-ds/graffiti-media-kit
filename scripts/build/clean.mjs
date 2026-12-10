/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Removes generated library output and release artifacts.
 *
 * Build-only cleanup invalidates previously verified npm packages and playground files
 * while preserving test and coverage reports. Full cleanup removes all generated output,
 * including diagnostic reports.
 *
 * Usage:
 *   node scripts/build/clean.mjs          Full cleanup
 *   node scripts/build/clean.mjs --build  Build-only cleanup
 */

import { root, npmDirectory, playgroundDirectory } from "../shared/project.mjs";
import { rm } from "node:fs/promises";

// Determine the cleanup mode and reject unsupported command-line arguments.
const buildOnly = process.argv[2] === "--build";
if (process.argv.length > (buildOnly ? 3 : 2)) throw new Error("Usage: clean.mjs [--build]");

// The compiled library output is removed in both cleanup modes.
const dist = new URL("dist/", root);

// Preserve diagnostic reports during build-only cleanup, but invalidate both publication
// artifacts to prevent outdated packages or playground files from being deployed.
const paths = buildOnly ? [dist, npmDirectory, playgroundDirectory] : [dist, new URL("artifacts/", root)];

// Remove independent output directories concurrently. Missing directories are ignored,
// allowing the cleanup script to run repeatedly and before the first build.
await Promise.all(paths.map((path) => rm(path, { recursive: true, force: true })));
