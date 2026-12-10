/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides synchronous and asynchronous helpers for executing npm commands using the same
 * Node.js executable and npm CLI that launched the current script.
 *
 * Invoking the npm CLI directly through Node.js avoids platform-specific shell wrappers
 * such as npm.cmd on Windows and ensures consistent behavior across development and CI
 * environments.
 */

import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { root, archive, sha512 } from "./project.mjs";

/**
 * Promise-based variant of execFile that preserves subprocess output and error information.
 */
const exec = promisify(execFile);

/**
 * Constructs the arguments required to invoke the calling npm CLI through Node.js.
 *
 * The npm_execpath environment variable is provided by npm when executing package scripts.
 * Requiring this variable ensures that subprocesses use the same npm installation as the
 * calling process.
 *
 * @param {string[]} args - The npm command and its arguments.
 * @returns {string[]} The npm CLI path followed by the command arguments.
 * @throws {Error} If the current script was not launched through npm.
 */
function npmArgs(args) {
  const cli = process.env.npm_execpath;
  if (!cli) throw new Error("Run this command through npm");
  return [cli, ...args];
}

/**
 * Executes an npm command synchronously and waits for it to complete.
 *
 * The project root is used as the default working directory. Output is decoded as UTF-8
 * unless overridden by the caller. Additional options allow control over subprocess
 * behavior, including output handling, environment variables and timeouts.
 *
 * @param {string[]} args - The npm command and its arguments.
 * @param {string | URL} [cwd=root] - The working directory of the subprocess.
 * @param {import("node:child_process").ExecFileSyncOptions} [options={}] - Additional subprocess options that may override the defaults.
 * @returns {string | Buffer} The standard output of the command, depending on the encoding.
 * @throws {Error} If the command cannot be started, times out or exits unsuccessfully.
 */
export function npm(args, cwd = root, options = {}) {
  return execFileSync(process.execPath, npmArgs(args), { cwd, encoding: "utf8", ...options });
}

/**
 * Executes an npm command asynchronously without blocking the calling process.
 *
 * Subprocess failures reject the returned promise with structured error information,
 * including captured standard output and standard error. This allows registry clients
 * to distinguish publication failures, authentication errors and other command failures.
 *
 * @param {string[]} args - The npm command and its arguments.
 * @param {string | URL} [cwd=root] - The working directory of the subprocess.
 * @param {import("node:child_process").ExecFileOptions} [options={}] - Additional subprocess options that may override the defaults.
 * @returns {Promise<{stdout: string | Buffer, stderr: string | Buffer}>} The captured subprocess output.
 * @throws {Error} If the npm CLI path is unavailable.
 */
export function npmAsync(args, cwd = root, options = {}) {
  return exec(process.execPath, npmArgs(args), { cwd, encoding: "utf8", ...options });
}

/**
 * Normalizes npm pack output for a command targeting exactly one package.
 * Supports legacy arrays, named objects and npm 12 package-keyed objects. A keyed
 * response may omit its name, but an explicit conflicting name is never accepted.
 * Ambiguous output is rejected without logging potentially private registry metadata.
 *
 * @param {unknown} output - Parsed npm pack JSON.
 * @param {string} name - Expected package name.
 * @returns {object} The single matching package entry.
 * @throws {Error} If the response does not identify exactly one matching package.
 */
export function getPackedPackage(output, name) {
  let entry = output;
  if (Array.isArray(output)) {
    entry = output.length === 1 ? output[0] : undefined;
  } else if (output && typeof output === "object" && !Object.hasOwn(output, "name")) {
    const keyed = Object.keys(output).length === 1 && Object.hasOwn(output, name) && output[name];
    entry = keyed && typeof keyed === "object" && !Array.isArray(keyed)
      ? { name, ...keyed }
      : undefined;
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry) || entry.name !== name) {
    throw new Error(`Unexpected npm pack output for ${name}`);
  }
  return entry;
}

/**
 * Reads and hashes the actual npm archive, not registry-provided digests. Both local
 * packing and remote downloads must use a filename within their own temporary directory.
 * Reject drive-relative paths as well as directory separators on every platform.
 *
 * @param {string} directory - Directory owned by the packing operation.
 * @param {string} filename - Filename reported by npm pack.
 * @returns {Promise<{tarball: string, packedSize: number, integrity: string}>} Archive identity.
 * @throws {Error} If the filename is unsafe, the archive cannot be read or it is empty.
 */
export async function readPackedArchive(directory, filename) {
  if (typeof filename !== "string" || !filename || /[\\/:\0]/.test(filename)) {
    throw new Error("Unsafe tarball filename");
  }
  if (!filename.endsWith(".tgz")) throw new Error("Expected a .tgz archive filename");

  const tarball = join(directory, filename);
  const bytes = await readFile(tarball);
  if (!bytes.length) throw new Error("The package tarball must not be empty.");
  return { tarball, packedSize: bytes.length, integrity: sha512(bytes) };
}

/**
 * Builds a publication command for the canonical verified archive without lifecycle scripts.
 * Authentication, registry selection and fetch retry settings belong to the caller.
 *
 * @param {"latest" | "dev"} tag - Target distribution tag.
 * @returns {string[]} Arguments for a single npm publish invocation.
 */
export function publishArchiveArgs(tag) {
  return ["publish", fileURLToPath(archive), "--tag", tag, "--ignore-scripts"];
}
