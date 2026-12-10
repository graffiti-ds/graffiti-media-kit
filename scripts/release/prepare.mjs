/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Executes the canonical quality gate for library verification and release preparation.
 *
 * Both modes compile the library, check playground types, validate source whitespace,
 * execute library and release tooling tests, and verify the generated npm package.
 * Release preparation additionally assembles the static playground website.
 *
 * Optional coverage collection is supported in both modes. If any verification or
 * preparation step fails, the generated publication artifacts are removed while
 * diagnostic reports are preserved.
 */

import { root, npmDirectory, playgroundDirectory } from "../shared/project.mjs";
import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { npm } from "../shared/npm.mjs";

const args = process.argv.slice(2);

// Reject unsupported or duplicate command-line arguments before starting verification.
if (new Set(args).size !== args.length || args.some((arg) => !["--coverage", "--check-only"].includes(arg))) {
  throw new Error("Usage: npm run check -- [--coverage] or npm run release:prepare -- [--coverage]");
}

// Verification-only mode skips playground assembly but performs the same quality checks.
const checkOnly = args.includes("--check-only");

// Forward the optional coverage flag to the compiled library test script.
const libraryArgs = args.includes("--coverage") ? ["--", "--coverage"] : [];

try {
  // Execute each verification category exactly once in dependency order. All subsequent
  // checks use the same compiled library output produced by the initial build.
  // Synchronous execution prevents later steps from running after an earlier failure.
  for (const command of [
    ["build"],
    ["typecheck:playground"],
    ["whitespace:check"],
    ["test:compiled", ...libraryArgs],
    ["test:release"],
    ["test:package"]
  ]) {
    npm(["run", ...command], root, { stdio: "inherit" });
  }

  // Assemble the static playground only during release preparation. Invoke the assembly
  // script directly to reuse the verified compiled output without rebuilding the library.
  if (!checkOnly) {
    execFileSync(process.execPath, ["scripts/playground/build.mjs"], { cwd: root, stdio: "inherit" });
  }
} catch (error) {
  // Invalidate both publication directories to prevent incomplete or unverified artifacts
  // from being published. Preserve diagnostic reports for subsequent failure analysis.
  await Promise.all([npmDirectory, playgroundDirectory].map((path) => rm(path, { recursive: true, force: true })));

  // Propagate the original verification failure after successful artifact cleanup.
  throw error;
}
