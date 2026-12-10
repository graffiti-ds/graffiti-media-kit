/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Assigns a unique internal development version during Azure DevOps release preparation.
 *
 * The version combines the original package's major, minor and patch components with
 * the Azure DevOps build identifier, stage attempt and job attempt. This distinguishes
 * individual pipeline builds and repeated preparation attempts within the same build.
 *
 * Both package.json and package-lock.json are updated to maintain consistent package
 * metadata before building, testing and packaging the internal release candidate.
 */

import { root, isMain, readJson } from "../shared/project.mjs";
import { writeFile } from "node:fs/promises";
import { internalVersion, validateAzureContext } from "./versions.mjs";

// Execute version assignment only when invoked directly, keeping module imports
// free of file system modifications.
if (isMain(import.meta.url)) {
  // Restrict internal version assignment to a valid Azure DevOps feature-branch build.
  validateAzureContext(process.env);

  const manifest = new URL("package.json", root);
  const lockfile = new URL("package-lock.json", root);

  const pkg = await readJson(manifest);
  const lock = await readJson(lockfile);

  // The committed package manifest and lockfile must already agree on the source
  // version. Reject inconsistent metadata rather than silently repairing a stale
  // lockfile during release preparation.
  if (lock.version !== pkg.version || lock.packages[""].version !== pkg.version) {
    throw new Error("Package and lockfile versions differ");
  }

  // Generate the internal prerelease version from the original base version and
  // the current Azure DevOps build and preparation attempt identifiers.
  pkg.version = internalVersion(pkg.version, process.env);

  // Update both the top-level lockfile version and its root package entry.
  // Dependency versions and resolved dependency metadata remain unchanged.
  lock.version = lock.packages[""].version = pkg.version;

  // Persist both files using consistent JSON indentation and a final newline.
  await writeFile(manifest, JSON.stringify(pkg, null, 2) + "\n");
  await writeFile(lockfile, JSON.stringify(lock, null, 2) + "\n");

  // Report the generated version for subsequent verification and release diagnostics.
  console.log(`Internal version: ${pkg.version}`);
}
