/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Verifies the canonical release archive against the metadata produced by package verification.
 * Publication and installed-package tests share this check so they consume the same verified
 * artifact rather than regenerating it from the current source tree.
 */

import { root, isMain, readJson, sha512 } from "../shared/project.mjs";
import { readFile } from "node:fs/promises";

/**
 * Checks package identity, expected CI revision, archive size and SHA-512 integrity.
 * The optional version override supports internal preparation versions. CI requires a revision.
 *
 * @param {URL} [project=root] - Root directory of the project to verify.
 * @param {NodeJS.ProcessEnv} [env=process.env] - Environment containing CI build metadata.
 * @param {string} [expectedVersion] - Expected package version overriding package.json.
 * @returns {Promise<object>} Verified release manifest.
 * @throws {Error} If package identity, source revision or archive integrity does not match.
 */
export async function verifyArtifact(project = root, env = process.env, expectedVersion) {
  const pkg = await readJson(new URL("package.json", project));
  const manifest = await readJson(new URL("artifacts/npm/manifest.json", project));

  if (manifest.name !== pkg.name || manifest.version !== (expectedVersion ?? pkg.version)) {
    throw new Error("Release artifact package identity differs from package.json");
  }

  const commit = env.GITHUB_SHA ?? env.BUILD_SOURCEVERSION;

  if (commit && manifest.commit !== commit) throw new Error("Release artifact source revision mismatch");

  // Never silently bypass revision checks in CI.
  if ((env.GITHUB_ACTIONS === "true" || env.TF_BUILD === "True" || env.TF_BUILD === "true") && !commit) {
    throw new Error("Missing expected CI source revision");
  }

  const bytes = await readFile(new URL("artifacts/npm/package.tgz", project));
  const integrity = sha512(bytes);

  // Compare both archive size and independently calculated SHA-512 integrity.
  if (!bytes.length || manifest.size !== bytes.length || manifest.integrity !== integrity) {
    throw new Error("Release artifact size or SHA-512 integrity mismatch");
  }

  return manifest;
}

// Keep imports side-effect-free for publishing scripts and tests.
if (isMain(import.meta.url)) {
  const manifest = await verifyArtifact();

  console.log(`Verified ${manifest.name}@${manifest.version}: ${manifest.integrity}`);
}
