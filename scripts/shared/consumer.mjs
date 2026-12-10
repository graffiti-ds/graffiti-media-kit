/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides shared utilities for installing and testing generated npm package archives in
 * isolated consumer projects.
 *
 * Testing the installed archive rather than the source tree ensures that package exports,
 * runtime files and distribution metadata work correctly from a consumer's perspective.
 */

import { root } from "./project.mjs";
import { npm } from "./npm.mjs";
import { execFileSync } from "node:child_process";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Creates a minimal independent ESM consumer project and installs the supplied npm archive.
 *
 * Installation runs offline with lifecycle scripts, auditing, funding notifications and
 * lock file generation disabled. This avoids unnecessary network access and prevents
 * installation scripts from influencing the verification process.
 *
 * Optional strict engine checking ensures that the package's declared runtime requirements
 * are enforced during dedicated compatibility tests.
 *
 * The caller must provide an existing directory and is responsible for its cleanup.
 *
 * @param {string} directory - The directory of the isolated consumer project.
 * @param {string | URL} tarball - The path or file URL of the npm package archive.
 * @param {object} [options={}] - Installation options.
 * @param {boolean} [options.engineStrict=false] - Whether to enforce package engine requirements.
 * @returns {Promise<void>} Resolves when the package has been successfully installed.
 * @throws {Error} If project initialization or package installation fails.
 */
export async function installConsumer(directory, tarball, { engineStrict = false } = {}) {
  await writeFile(join(directory, "package.json"), JSON.stringify({ private: true, type: "module" }));

  npm(
    [
      "install",
      "--offline",
      ...(engineStrict ? ["--engine-strict"] : []),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      tarball instanceof URL ? fileURLToPath(tarball) : tarball
    ],
    directory,
    { stdio: "inherit" }
  );
}

/**
 * Executes the public API smoke test against an independently installed npm package.
 *
 * The consumer fixture is copied into the isolated project so that Node.js resolves
 * package imports from the consumer's installed dependencies rather than the original
 * source tree.
 *
 * The fixture runs in a separate Node.js process using the current runtime executable.
 * Subprocess output is forwarded directly to the calling terminal or CI environment.
 *
 * @param {string} directory - The directory containing the installed consumer package.
 * @returns {Promise<void>} Resolves when the smoke test completes successfully.
 * @throws {Error} If the fixture cannot be copied or the smoke test fails.
 */
export async function runConsumerSmoke(directory) {
  await copyFile(new URL("tests/fixtures/consumer/consumer.mjs", root), join(directory, "consumer.mjs"));

  execFileSync(process.execPath, [join(directory, "consumer.mjs")], { cwd: directory, stdio: "inherit" });
}
