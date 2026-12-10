/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Provides isolated filesystem and subprocess fixtures shared by the release tests. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";

/** Package identity shared by release and registry fixtures. */
export const pkg = { name: "@stuebersystems/graffiti-media-kit", version: "0.2.0" };

/**
 * Creates an isolated project directory and registers its removal before any test writes occur.
 *
 * @param {import("node:test").TestContext} t - Test owning the temporary directory.
 * @returns {Promise<{directory: string, project: URL}>} Temporary project location.
 */
export async function temporaryProject(t) {
  const directory = await mkdtemp(join(tmpdir(), "media-kit-release-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, project: pathToFileURL(directory + sep) };
}

/**
 * Copies the actual tooling into a temporary project without creating any build artifacts.
 *
 * @param {import("node:test").TestContext} t - Test owning the temporary project.
 * @returns {Promise<{directory: string, project: URL}>} Temporary project location.
 */
export async function scriptProject(t) {
  const fixture = await temporaryProject(t);
  await cp(new URL("../../scripts/", import.meta.url), new URL("scripts/", fixture.project), {
    recursive: true
  });
  return fixture;
}

/**
 * Creates an isolated project for testing release script execution and cleanup.
 *
 * The fixture copies the actual development scripts and creates representative
 * compilation output, npm archives, playground files and diagnostic reports.
 *
 * Existing output allows tests to verify that failed preparation invalidates
 * stale publication artifacts without removing unrelated diagnostic reports.
 *
 * @param {import("node:test").TestContext} t - Test context for registering cleanup.
 * @returns {Promise<string>} Temporary project root directory.
 */
export async function releaseFixture(t) {
  const { directory: root } = await scriptProject(t);

  for (const [directory, file] of [
    ["dist", "index.js"],
    ["artifacts/npm", "package.tgz"],
    ["artifacts/playground", "index.html"],
    ["artifacts/reports/browser", "report.txt"]
  ]) {
    await mkdir(join(root, directory), { recursive: true });
    await writeFile(join(root, directory, file), "old output");
  }

  return root;
}

/**
 * Executes a development script inside an isolated test project.
 *
 * Uses the current Node.js executable and captures process output so tests can
 * inspect exit status and diagnostics without affecting the working project.
 *
 * A custom environment can redirect npm execution to a simulated npm CLI.
 *
 * @param {string} root - Temporary project root directory.
 * @param {string} script - Script path relative to the project's scripts directory.
 * @param {string[]} [args=[]] - Command-line arguments passed to the script.
 * @param {NodeJS.ProcessEnv} [env=process.env] - Environment supplied to the subprocess.
 * @returns {import("node:child_process").SpawnSyncReturns<string>} Subprocess result.
 * @throws {Error} If the subprocess cannot be started.
 */
export function runScript(root, script, args = [], env = process.env) {
  const result = spawnSync(process.execPath, [join(root, "scripts", script), ...args], {
    cwd: root,
    env,
    encoding: "utf8"
  });

  if (result.error) throw result.error;

  return result;
}

/**
 * Asserts that a filesystem path no longer exists.
 *
 * Requiring ENOENT distinguishes successful cleanup from unrelated filesystem errors.
 *
 * @param {string} path - File or directory expected to be absent.
 * @returns {Promise<void>} Resolves when the absence of the path is confirmed.
 */
export async function assertMissing(path) {
  await assert.rejects(stat(path), { code: "ENOENT" });
}
