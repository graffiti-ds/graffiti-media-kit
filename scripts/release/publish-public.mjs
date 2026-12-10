/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Publishes verified stable npm packages from the official main-branch GitHub Actions
 * workflow using OIDC-based trusted publishing.
 *
 * The publication process validates the workflow context, verifies the prepared archive,
 * checks release eligibility and confirms that the source revision is still current.
 *
 * Existing versions, older release candidates and outdated workflow runs are skipped
 * without modifying the registry.
 *
 * Publication is attempted only once. A successful npm exit status is accepted without
 * additional registry polling. Ambiguous publication failures are reconciled against
 * registry metadata without repeating the write operation.
 */

import { root, isMain } from "../shared/project.mjs";
import { execFileSync } from "node:child_process";
import { npm, publishArchiveArgs } from "../shared/npm.mjs";
import { registry, releaseEligibility, verifyPublished } from "./public-registry.mjs";
import { verifyArtifact } from "../package/artifact.mjs";

/**
 * Determines whether a verified release candidate should be published and performs
 * at most one publication attempt.
 *
 * The source revision is checked before retrieving registry metadata and again
 * immediately before publication. This prevents outdated workflow runs from
 * deliberately publishing superseded release candidates.
 *
 * Existing package versions are never overwritten. If the registry already contains
 * the requested version with different archive integrity, a warning advises the
 * caller to increment the package version.
 *
 * A successful publication command is accepted without further verification. If the
 * command fails, registry metadata is inspected to determine whether the write
 * nevertheless completed successfully. If publication cannot be confirmed, both
 * the original publication failure and the verification error are preserved.
 *
 * Publication dependencies are injected to allow deterministic testing without
 * contacting GitHub or the public npm registry.
 *
 * Possible outcomes:
 *
 * - stale: The source revision is no longer the current main branch revision.
 * - existing: The requested immutable package version already exists.
 * - older: The candidate is not newer than the current latest version.
 * - published: Publication succeeded or was confirmed through registry reconciliation.
 *
 * @param {object} manifest - The verified release manifest containing package identity
 *   and archive integrity.
 * @param {object} options - The publication dependencies.
 * @param {function} options.eligible - Determines whether the candidate is eligible
 *   for publication.
 * @param {function} options.isCurrent - Checks whether the source revision is still current.
 * @param {function} options.publish - Publishes the verified npm archive.
 * @param {function} options.verify - Confirms archive integrity and the latest tag
 *   after an ambiguous publication failure.
 * @param {typeof console.warn} [options.warn=console.warn] - The diagnostic warning handler.
 * @returns {Promise<"stale" | "existing" | "older" | "published">} The publication outcome.
 * @throws {Error} If revision validation or release eligibility checks fail.
 * @throws {AggregateError} If publication fails and cannot be confirmed through
 *   registry reconciliation.
 */
export async function publishPublic(manifest, { eligible, isCurrent, publish, verify, warn = console.warn }) {
  // Avoid unnecessary registry operations for workflow runs that have already been
  // superseded by a newer main branch revision.
  if (!(await isCurrent())) return "stale";

  const decision = await eligible(manifest);

  // Published npm versions are immutable. Warn about different archive contents,
  // but do not attempt to overwrite the existing version.
  if (decision.status === "existing") {
    if (decision.metadata.dist?.integrity !== manifest.integrity) {
      warn(
        "::warning::This version already exists with different archive bytes. If library code changed, bump the version. npm publication skipped."
      );
    }
    return "existing";
  }

  // Skip candidates that would move the latest distribution tag backwards.
  // Reject unexpected eligibility decisions rather than proceeding with publication.
  if (decision.status === "older") return "older";
  if (decision.status !== "publish") throw new Error("Unknown release eligibility decision");

  // The main branch may have advanced while registry metadata was being retrieved.
  // Recheck the source revision immediately before attempting publication.
  if (!(await isCurrent())) return "stale";

  // Accept a successful npm exit status without waiting for registry metadata to
  // become visible. Registry processing and metadata propagation may continue
  // asynchronously after the publication command completes.
  try {
    await publish();
  } catch (failure) {
    // A failed npm response does not necessarily mean that the registry rejected
    // the write. Reconcile the outcome through read-only verification rather than
    // attempting to publish the same immutable version again.
    try {
      await verify(manifest);
    } catch (error) {
      // Preserve both failures so that publication and reconciliation diagnostics
      // remain available for subsequent investigation.
      throw new AggregateError([failure, error], "npm publish failed and publication could not be confirmed");
    }

    warn("npm publish returned an error, but registry metadata confirms the exact archive and latest tag.");
  }

  return "published";
}

// Execute publication only when invoked directly. Importing the module exposes its
// publication orchestration function for automated tests without accessing the registry.
if (isMain(import.meta.url)) {
  const env = process.env;

  // Restrict public publication to the official repository's main branch and supported
  // GitHub Actions event types. Require a canonical commit identifier to establish
  // the source revision associated with the prepared release artifact.
  //
  // These checks guard against accidental publication from an unintended execution
  // context. Actual registry authorization is enforced by npm's trusted publishing
  // configuration and the GitHub Actions OIDC identity.
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_REPOSITORY !== "graffiti-ds/graffiti-media-kit" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    !["push", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) ||
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? "")
  )
    throw new Error("Public publishing requires the official main-branch GitHub workflow");

  // Require an npm execution context so that publication uses the same npm CLI
  // installation as the calling package script.
  if (!env.npm_execpath) throw new Error("Run through npm run publish:public");

  // Verify the prepared release archive, its integrity metadata and its association
  // with the current workflow execution before making publication decisions.
  const manifest = await verifyArtifact(root, env);

  const status = await publishPublic(manifest, {
    eligible: releaseEligibility,

    /**
     * Determines whether the workflow's source revision is still the current main
     * branch revision in the remote repository.
     *
     * Querying the remote reference avoids relying on potentially outdated local
     * tracking branches, particularly during delayed or retried workflow executions.
     *
     * @returns {boolean} Whether the workflow revision matches the remote main branch.
     * @throws {Error} If the remote reference cannot be retrieved or validated.
     */
    isCurrent: () => {
      const output = execFileSync("git", ["ls-remote", "--exit-code", "origin", "refs/heads/main"], {
        cwd: root,
        encoding: "utf8",
        timeout: 30_000
      }).trim();

      // Require exactly the expected reference and a valid commit identifier.
      // An unexpected response must not be interpreted as a stale revision.
      const match = /^([a-f0-9]{40})\s+refs\/heads\/main$/.exec(output);
      if (!match) throw new Error("Cannot establish current main revision");

      return match[1] === env.GITHUB_SHA;
    },

    /**
     * Publishes the exact verified npm archive to the public registry.
     *
     * The archive is verified again immediately before publication to detect changes
     * that may have occurred since the initial artifact verification.
     *
     * Lifecycle scripts are disabled to prevent npm from rebuilding or modifying
     * the prepared package. Automatic fetch retries are disabled because ambiguous
     * write failures are handled explicitly by the publication orchestrator.
     *
     * Authentication is provided by the surrounding GitHub Actions trusted publishing
     * configuration rather than managed by this script.
     *
     * @returns {Promise<void>} Resolves when npm reports successful publication.
     * @throws {Error} If archive verification or the npm publication command fails.
     */
    publish: async () => {
      // Recheck the archive immediately before passing it to npm.
      await verifyArtifact(root, env);

      // Explicitly select public access, the latest distribution tag and the public
      // npm registry, independently of any local or environment-specific npm defaults.
      // Forward subprocess output directly to the workflow log and bound execution time.
      npm(
        [...publishArchiveArgs("latest"), "--access", "public", "--registry", registry, "--fetch-retries=0"],
        root,
        { stdio: "inherit", timeout: 180_000 }
      );
    },

    // Use read-only registry verification exclusively after a failed publication attempt.
    verify: verifyPublished
  });

  // Stale and older release candidates are expected skips rather than workflow failures.
  // Emit a GitHub Actions warning to make the reason visible in the workflow summary.
  if (status === "stale" || status === "older") {
    console.warn(
      `::warning::npm publication skipped: ${status === "stale" ? "commit is no longer main HEAD" : "version is not newer than latest"}.`
    );
  }

  // Report the package identity and final publication outcome for release diagnostics.
  console.log(`${manifest.name}@${manifest.version}: ${status}`);
}
