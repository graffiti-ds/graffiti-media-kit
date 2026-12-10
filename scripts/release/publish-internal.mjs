/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Publishes verified internal development packages to Azure Artifacts.
 *
 * The publication process validates the Azure DevOps build context, verifies the release
 * archive and checks existing registry metadata before performing any write operations.
 *
 * Read operations support bounded retries for transient failures. Write operations are
 * attempted only once and subsequently reconciled against registry metadata, allowing
 * interrupted publication attempts to be recovered without overwriting immutable versions.
 *
 * All publication processes targeting the same package must share an exclusive lock to
 * prevent concurrent writers from moving the dev distribution tag backwards. This
 * synchronization must be provided by the surrounding Azure DevOps pipeline.
 */

import { root, isMain, readJson } from "../shared/project.mjs";
import { npmAsync } from "../shared/npm.mjs";
import { verifyArtifact } from "../package/artifact.mjs";
import { pollRegistry } from "./registry.mjs";
import { baseVersionParts, versionParts, compareInternalVersions, validateAzureContext } from "./versions.mjs";
import { internalRegistry, createInternalRegistryClient, npmErrorCode } from "./internal-registry.mjs";

export { internalRegistry, createInternalRegistryClient } from "./internal-registry.mjs";

/**
 * Validates the Azure DevOps execution context and the internal candidate version.
 *
 * The candidate must originate from the current feature-branch build and match both
 * the base version declared in the source package and the Azure DevOps build identifier.
 *
 * Stage and job attempt identifiers belong to the original preparation process.
 * Publication retries must reuse that candidate version rather than generating a new
 * version from the publication job's attempt identifiers.
 *
 * This allows a failed publication stage to resume using the exact previously verified
 * archive without rebuilding or modifying its package metadata.
 *
 * @param {{ version: string }} pkg - The original source package metadata.
 * @param {NodeJS.ProcessEnv} env - The Azure DevOps environment variables.
 * @returns {string} The validated internal package version.
 * @throws {Error} If the build context or candidate version is invalid.
 */
export function validateInternalContext(pkg, env) {
  validateAzureContext(env);

  const candidate = env.INTERNAL_PACKAGE_VERSION;
  const parts = versionParts(candidate);
  const base = baseVersionParts(pkg.version);

  if (!base || base.join(".") !== parts.slice(0, 3).join(".") || parts[3] !== BigInt(env.BUILD_BUILDID)) {
    throw new Error("Internal artifact version does not match the source version or build ID");
  }

  return candidate;
}

/**
 * Reads an internal candidate and its dev tag. Check archive integrity first, even if a
 * newer dev version already exists, so supersession cannot hide a version conflict.
 *
 * @param {object} candidate - Verified release candidate.
 * @param {object} client - Authenticated registry client.
 * @returns {Promise<{exact: object | null, dev: string | null, superseded: boolean}>} Registry state.
 */
async function readState(candidate, client) {
  const exact = await client.exact(candidate);
  if (exact && exact.dist?.integrity !== candidate.integrity) {
    throw new Error("Internal package archive integrity mismatch");
  }
  const dev = await client.dev(candidate);
  return { exact, dev, superseded: Boolean(dev && compareInternalVersions(dev, candidate.version) > 0) };
}

/**
 * Publishes a verified internal development candidate or repairs its distribution tag.
 *
 * Before performing a write, the function checks whether the exact version already exists
 * and whether its archive integrity matches the prepared candidate. It then examines
 * the current dev distribution tag to avoid deliberately replacing a newer version.
 *
 * A missing package version is published once. An existing version with matching integrity
 * may have its distribution tag repaired without uploading the immutable archive again.
 *
 * Write failures are treated as potentially ambiguous because a registry may successfully
 * process a request even when npm reports an error. Read-only polling reconciles the
 * operation against registry metadata before determining the final publication outcome.
 *
 * Possible outcomes:
 *
 * - superseded: A newer development version is already associated with dev.
 * - existing: The exact archive and its distribution tag are already correct.
 * - retagged: An existing archive has been confirmed with the expected dev tag.
 * - published: A newly published archive and its dev tag have been confirmed.
 *
 * All writers targeting the same package must share an exclusive publication lock.
 * Registry lookups and subsequent writes are not atomic, and this function cannot
 * independently prevent competing publication processes from modifying the dev tag.
 *
 * @param {object} candidate - The verified internal release candidate.
 * @param {object} client - The authenticated internal registry client.
 * @param {object} [options={}] - Optional publication dependencies.
 * @param {(delay: number) => Promise<void>} [options.wait] - The delay function used during registry reconciliation.
 * @param {typeof console.warn} [options.warn=console.warn] - The diagnostic warning handler.
 * @returns {Promise<"superseded" | "existing" | "retagged" | "published">} The publication outcome.
 * @throws {Error} If version validation, archive integrity or registry reconciliation fails.
 */
export async function publishInternal(candidate, client, { wait, warn = console.warn } = {}) {
  // Reject invalid internal version representations before contacting the registry.
  versionParts(candidate.version);

  const { exact: existing, dev: current, superseded } = await readState(candidate, client);
  if (superseded) return "superseded";
  if (existing && current === candidate.version) return "existing";

  // A distribution tag referencing a missing package version indicates inconsistent
  // registry state. Do not attempt to repair it through an uncontrolled write.
  if (!existing && current === candidate.version) {
    throw new Error("dev tag references missing internal version");
  }

  // Publish a missing archive or repair the tag of an existing identical archive.
  // Capture ambiguous write failures for reconciliation rather than retrying the write.
  let writeFailure;

  try {
    if (existing) await client.tag(candidate);
    else await client.publish(candidate);
  } catch (error) {
    writeFailure = npmErrorCode(error);
  }

  // Confirm the write through bounded read-only polling. Registry metadata, rather than
  // the npm subprocess exit status alone, determines the final publication outcome.
  const status = await pollRegistry(
    async () => {
      const { exact, dev, superseded } = await readState(candidate, client);

      // Preserve a newer dev tag. If the candidate archive cannot be confirmed after
      // the tag has advanced, report the ambiguous publication instead of claiming success.
      if (superseded) {
        if (!exact) throw new Error("dev advanced concurrently; candidate publication not confirmed");

        return "superseded";
      }

      // Publication is confirmed only when the exact archive exists with matching
      // integrity and dev references the expected candidate version.
      if (exact && dev === candidate.version) {
        // An npm write failure does not necessarily mean that the registry rejected
        // the operation. Report the discrepancy without repeating the successful write.
        if (writeFailure) {
          warn("Azure npm write returned an error, but registry metadata confirms the archive and dev tag.");
        }

        return existing ? "retagged" : "published";
      }

      // Returning undefined indicates that registry propagation may still be pending
      // and allows another polling attempt.
    },
    { wait }
  );

  if (status) return status;

  // Preserve the verified release artifact for a publication retry. Reusing the same
  // candidate avoids generating another version or repeating an uncontrolled write.
  throw new Error(
    `Internal package or dev tag could not be confirmed${writeFailure ? ` (npm write: ${writeFailure})` : ""}; retry deployment with the same artifact`
  );
}

// Execute publication only when invoked directly. Importing this module exposes its
// utilities for automated tests without contacting or modifying the registry.
if (isMain(import.meta.url)) {
  const env = process.env;

  // Validate the source package, Azure DevOps build context and target registry before
  // accessing the prepared release archive.
  const pkg = await readJson(new URL("package.json", root));
  const version = validateInternalContext(pkg, env);
  const registry = internalRegistry(env.AZA_REGISTRY_URL);

  // Authentication is managed by the surrounding Azure DevOps pipeline. Require an npm
  // execution context and an externally supplied authenticated npm configuration.
  // This script does not create, refresh or persist registry credentials.
  if (!env.npm_execpath || !env.NPM_CONFIG_USERCONFIG) {
    throw new Error("Authenticated npm configuration required");
  }

  // Verify the exact prepared archive against its manifest, expected version and
  // Azure DevOps build metadata before allowing publication.
  const candidate = await verifyArtifact(root, env, version);

  const client = createInternalRegistryClient({
    run: async (args) => {
      // Recheck the archive immediately before publication to detect modifications
      // occurring after the initial artifact verification.
      if (args[0] === "publish") await verifyArtifact(root, env, version);

      // Explicitly target the validated Azure Artifacts registry and prefer fresh metadata
      // over cached registry responses. Disable npm's built-in fetch retries because
      // retry and reconciliation policies are controlled by the registry client.
      //
      // Bound subprocess execution time and captured output to prevent stalled commands
      // or unexpectedly large registry responses from consuming excessive resources.
      const { stdout } = await npmAsync(
        [...args, "--registry", registry, "--prefer-online", "--fetch-retries=0"],
        root,
        { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }
      );

      return stdout;
    }
  });

  // Publish or reconcile the verified candidate and report the resulting registry state.
  const status = await publishInternal(candidate, client);

  console.log(`${candidate.name}@${candidate.version}: ${status}`);
}
