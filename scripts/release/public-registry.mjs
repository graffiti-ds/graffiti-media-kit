/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides registry communication and release validation for public npm packages.
 *
 * Public releases must use canonical stable semantic versions. Existing package versions
 * are treated as immutable, and new release candidates must be newer than the version
 * currently associated with the latest distribution tag.
 *
 * Registry lookups support bounded retries for transient failures. Publication verification
 * uses SHA-512 integrity metadata to confirm that the registry contains the expected archive.
 */

import { retryRead, pollRegistry, validatePackageMetadata } from "./registry.mjs";
import { stableParts, compareStableVersions } from "./versions.mjs";

/**
 * The canonical public npm registry URL, independent of the caller's npm configuration.
 */
export const registry = "https://registry.npmjs.org/";

/**
 * Retrieves metadata for an exact package version or the latest distribution tag.
 *
 * Each HTTP request has a 15-second timeout. Network failures, request timeouts, rate
 * limiting and server errors are considered transient and are retried using bounded
 * exponential backoff.
 *
 * Only an HTTP 404 response is interpreted as missing metadata. Other unsuccessful
 * responses and malformed registry metadata are treated as failures to prevent release
 * decisions based on incomplete or unreliable information.
 *
 * Request and waiting functions can be supplied independently for deterministic testing
 * without contacting the public registry or introducing actual retry delays.
 *
 * @param {string} name - The full npm package name, including its scope if applicable.
 * @param {string} version - The exact package version or the "latest" distribution tag.
 * @param {object} [options={}] - Optional dependencies for registry communication.
 * @param {typeof fetch} [options.request=fetch] - The function used to perform HTTP requests.
 * @param {(delay: number) => Promise<void>} [options.wait] - The function used to delay retry attempts.
 * @returns {Promise<object | null>} The registry metadata, or null if the requested
 *   version or distribution tag does not exist.
 * @throws {Error} If the request fails permanently, retry attempts are exhausted or
 *   the registry returns unexpected metadata.
 */
export async function readVersion(name, version, { request = fetch, wait } = {}) {
  // Encode both URL segments independently so that scoped package names remain a single
  // registry path segment.
  const url = `${registry}${encodeURIComponent(name)}/${encodeURIComponent(version)}`;

  const response = await retryRead(
    async () => {
      let result;

      try {
        // Request fresh JSON metadata rather than relying on potentially cached registry
        // information when determining release eligibility or publication status.
        result = await request(url, {
          headers: { accept: "application/json", "cache-control": "no-cache" },
          signal: AbortSignal.timeout(15_000)
        });
      } catch (error) {
        // Preserve the original transport error while marking the failure as retryable.
        throw Object.assign(new Error("npm registry request failed", { cause: error }), { transient: true });
      }

      // Treat missing metadata separately from transient and permanent HTTP failures.
      // Retry request timeouts, rate limiting and server-side errors only.
      if (result.status !== 404 && !result.ok) {
        throw Object.assign(new Error(`npm registry lookup failed: HTTP ${result.status}`), {
          transient: result.status === 408 || result.status === 429 || result.status >= 500
        });
      }

      return result;
    },
    { wait, retryable: (error) => error.transient === true }
  );

  if (response.status === 404) return null;

  return validatePackageMetadata(
    await response.json(), name, version === "latest" ? undefined : version, "Unexpected npm registry response"
  );
}

/**
 * Determines whether a package version is eligible for publication to the public npm registry.
 *
 * The candidate must first satisfy the stable version format. An exact-version lookup
 * then determines whether the version already exists, since published npm versions
 * cannot be overwritten.
 *
 * If the exact version does not exist, the candidate is compared numerically with the
 * version currently associated with latest. Only candidates newer than latest, or
 * candidates for which latest does not exist, are eligible for publication.
 *
 * The returned status allows callers to distinguish an existing immutable version,
 * an outdated release candidate and a candidate eligible for publication.
 *
 * This function performs read-only registry operations. It does not publish packages,
 * modify distribution tags or reserve a version for subsequent publication.
 *
 * @param {{ name: string, version: string }} pkg - The candidate package identity.
 * @param {object} [options] - Optional registry request and retry dependencies.
 * @returns {Promise<
 *   { status: "existing" | "older", metadata: object } |
 *   { status: "publish" }
 * >} The release eligibility result, including relevant registry metadata when applicable.
 * @throws {Error} If version validation or a registry lookup fails.
 */
export async function releaseEligibility(pkg, options) {
  // Reject prerelease versions and non-canonical version representations before
  // contacting the public registry.
  stableParts(pkg.version);

  // Check the exact version first because existing versions are immutable regardless
  // of their relationship to the latest distribution tag.
  const existing = await readVersion(pkg.name, pkg.version, options);
  if (existing) return { status: "existing", metadata: existing };

  // Prevent an older release candidate from moving the latest tag backwards.
  const latest = await readVersion(pkg.name, "latest", options);

  if (latest && compareStableVersions(pkg.version, latest.version) <= 0) {
    return { status: "older", metadata: latest };
  }

  return { status: "publish" };
}

/**
 * Confirms that a published package version and its latest distribution tag refer to
 * the expected npm archive.
 *
 * Registry metadata may not become immediately visible after publication. Bounded
 * propagation polling allows the exact version and latest tag to become available
 * before determining whether publication has been confirmed.
 *
 * Both metadata entries must contain the expected SHA-512 integrity value in
 * Subresource Integrity (SRI) format. A matching version number alone is insufficient
 * because it does not establish that the published archive contains the expected bytes.
 *
 * If latest advances to a newer version during verification, the operation fails rather
 * than attempting to restore the previous tag. This prevents the verification process
 * from interfering with a concurrent publication.
 *
 * Polling performs up to six read attempts, with waiting intervals of two, four, eight,
 * sixteen and thirty-two seconds. Individual registry lookups may perform additional
 * retries when transient communication failures occur.
 *
 * This function performs read-only verification and never repeats a publication or
 * modifies registry state.
 *
 * @param {{ name: string, version: string, integrity: string }} pkg - The published
 *   package identity and expected archive integrity in SRI format.
 * @param {object} [options={}] - Optional registry request and retry dependencies.
 * @returns {Promise<void>} Resolves when the exact version and latest tag have been confirmed.
 * @throws {Error} If archive integrity verification fails, latest advances concurrently,
 *   a registry lookup fails or publication remains unconfirmed after all polling attempts.
 */
export async function verifyPublished(pkg, { wait, ...options } = {}) {
  const confirmed = await pollRegistry(
    async () => {
      const exact = await readVersion(pkg.name, pkg.version, { ...options, wait });

      // Missing exact-version metadata indicates that registry propagation may still
      // be pending. Returning undefined requests another polling attempt.
      if (!exact) return;

      // An existing version with different archive integrity represents a conflict,
      // not a temporary propagation delay.
      if (exact.dist?.integrity !== pkg.integrity) throw new Error("Published npm archive integrity mismatch");

      const latest = await readVersion(pkg.name, "latest", { ...options, wait });

      // Publication is confirmed only when latest identifies the expected version
      // and contains the same archive integrity value.
      if (latest?.version === pkg.version) {
        if (latest.dist?.integrity !== pkg.integrity) throw new Error("Published latest archive integrity mismatch");

        return true;
      }

      // Detect a concurrent release that has already advanced latest beyond the
      // expected version. Never attempt to move the distribution tag backwards.
      if (latest && compareStableVersions(latest.version, pkg.version) > 0) {
        throw new Error("npm latest advanced concurrently; refusing to change it");
      }

      // A missing or older latest tag leaves publication unconfirmed and allows
      // another polling attempt.
    },
    { wait, delay: 2000 }
  );

  if (!confirmed) throw new Error("Published package or latest tag was not confirmed by the registry");
}
