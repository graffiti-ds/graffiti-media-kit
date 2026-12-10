/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Adapts authenticated npm commands to the internal Azure Artifacts publication workflow.
 *
 * Registry reads normalize responses across npm versions and retry recognized transient
 * failures. Writes remain single attempts so the publication orchestrator can reconcile
 * ambiguous outcomes without blindly repeating a mutation. Credentials and subprocess
 * configuration belong to the injected command runner.
 */

import { getPackedPackage, readPackedArchive, publishArchiveArgs } from "../shared/npm.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retryRead, validatePackageMetadata } from "./registry.mjs";
import { versionParts } from "./versions.mjs";

/**
 * Validates and normalizes an Azure Artifacts npm registry URL.
 *
 * Supports current Azure DevOps registry endpoints hosted on pkgs.dev.azure.com and
 * legacy endpoints hosted under pkgs.visualstudio.com.
 *
 * Only HTTPS endpoints with the expected npm registry path are accepted. Embedded
 * credentials, query parameters, fragments and non-default ports are rejected.
 *
 * The returned URL always ends with a trailing slash, providing a consistent registry
 * address for npm configuration and subsequent registry operations.
 *
 * @param {string} value - The configured registry URL.
 * @returns {string} The validated registry URL with a trailing slash.
 * @throws {Error} If the URL is not a supported Azure Artifacts npm endpoint.
 */
export function internalRegistry(value) {
  let url;

  try {
    url = new URL(value);
  } catch {
    throw new Error("Expected an Azure Artifacts HTTPS npm registry URL");
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.port ||
    !(url.hostname === "pkgs.dev.azure.com" || url.hostname.endsWith(".pkgs.visualstudio.com")) ||
    !/\/_packaging\/[^/]+\/npm\/registry\/?$/.test(url.pathname)
  ) {
    throw new Error("Expected an Azure Artifacts HTTPS npm registry URL");
  }

  return url.href.replace(/\/?$/, "/");
}

/**
 * Extracts an npm error code from structured subprocess diagnostics.
 *
 * Both standard output and standard error are inspected because npm may report JSON
 * errors through either output stream. Only the error code is returned, avoiding
 * exposure of raw private registry diagnostics that may contain sensitive information.
 *
 * If structured npm diagnostics are unavailable, the subprocess error code is used.
 * A terminated subprocess is classified as a timeout.
 *
 * @param {object} error - The error returned by the npm subprocess.
 * @returns {string} The npm registry, transport or subprocess error code.
 */
export function npmErrorCode(error) {
  for (const output of [error?.stdout, error?.stderr]) {
    try {
      const code = JSON.parse(output)?.error?.code;
      if (typeof code === "string") return code;
    } catch {
      // npm may return human-readable diagnostics instead of structured JSON.
    }
  }

  return error?.killed ? "ETIMEDOUT" : String(error?.code ?? "UNKNOWN");
}

/** Recognized transient npm errors; missing versions and authentication errors are excluded. */
const TRANSIENT_NPM_ERROR =
  /^(?:E408|E429|E5\d\d|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)$/;

/**
 * Creates a client for authenticated Azure Artifacts npm registry operations.
 *
 * The injected command runner is responsible for executing npm with the appropriate
 * registry configuration and authentication credentials. Keeping command execution
 * separate from registry logic allows the client to be tested without accessing a
 * real Azure Artifacts feed.
 *
 * Read operations support bounded retries for recognized transient failures. Publication
 * and distribution tag updates are executed without automatic retries by this client.
 *
 * The client supports the different JSON response structures returned by older npm
 * versions and npm 12.
 *
 * @param {object} options - The registry client dependencies.
 * @param {(args: string[]) => Promise<string>} options.run - The authenticated npm command
 *   runner returning standard output.
 * @param {(delay: number) => Promise<void>} [options.wait] - The retry delay function, replaceable in tests.
 * @returns {object} The internal registry client exposing lookup, publication and tag operations.
 */
export function createInternalRegistryClient({ run, wait }) {
  /**
   * Executes a read-only npm command and parses its JSON response.
   *
   * Recognized missing-resource errors return null. Temporary HTTP failures, timeouts
   * and selected network errors are retried using bounded exponential backoff.
   *
   * Authentication failures, unexpected errors and malformed JSON responses are treated
   * as permanent failures. Raw subprocess diagnostics are replaced with concise error
   * messages containing only the extracted error code.
   *
   * @param {string[]} args - The npm command and its arguments.
   * @param {string[]} [missingCodes=[]] - Error codes representing a missing resource.
   * @returns {Promise<any>} The parsed JSON response, or null if the resource is missing.
   * @throws {Error} If the read operation fails or returns invalid JSON.
   */
  async function read(args, missingCodes = []) {
    let output;

    try {
      output = await retryRead(() => run([...args, "--json"]), {
        wait,
        retryable: (error) => TRANSIENT_NPM_ERROR.test(npmErrorCode(error))
      });
    } catch (error) {
      const code = npmErrorCode(error);

      if (missingCodes.includes(code)) return null;

      throw new Error(`Azure npm registry lookup failed (${code})`);
    }

    let value;

    try {
      value = JSON.parse(output);
    } catch {
      throw new Error("Invalid JSON from Azure npm registry");
    }

    // Distinguish an explicit missing-resource error from an unexpected JSON null response.
    if (value === null) throw new Error("Unexpected Azure npm registry response");

    return value;
  }

  /**
   * Reads exact-version or dev-tag metadata. npm may return an object or a singleton
   * array, and missing versions or tags may be reported as E404 or ETARGET.
   *
   * @param {{name: string, version?: string}} candidate - Expected package identity.
   * @param {boolean} [dev=false] - Read the dev tag instead of the exact version.
   * @returns {Promise<object | null>} Validated metadata, or null if absent.
   */
  async function readView(candidate, dev = false) {
    const version = dev ? "dev" : candidate.version;
    if (!dev && typeof version !== "string") throw new Error("Unexpected Azure npm version metadata");
    const args = ["view", `${candidate.name}@${version}`];
    if (dev) args.push("name", "version");
    const value = await read(args, ["E404", "ETARGET"]);
    if (value === null) return null;

    return validatePackageMetadata(
      Array.isArray(value) && value.length === 1 ? value[0] : value,
      candidate.name,
      dev ? undefined : version,
      `Unexpected Azure npm ${dev ? "dev" : "version"} metadata`
    );
  }

  return {
    /**
     * Retrieves metadata and SHA-512 integrity information for an exact package version.
     *
     * The returned metadata must identify the requested package and version and contain
     * distribution information.
     *
     * When SHA-512 integrity metadata is available, it is returned directly. Otherwise,
     * the actual registry archive is downloaded into an isolated temporary directory
     * and hashed locally.
     *
     * The fallback supports Azure Artifacts feeds that do not expose SHA-512 integrity
     * information through npm view. Downloading the original archive avoids relying on
     * weaker digests or attempting to recreate the published package.
     *
     * @param {{ name: string, version: string }} candidate - The requested package identity.
     * @returns {Promise<object | null>} Exact-version metadata containing SHA-512 integrity,
     *   or null if the requested version does not exist.
     * @throws {Error} If registry metadata or the downloaded archive is invalid.
     */
    async exact(candidate) {
      const value = await readView(candidate);
      if (value === null) return null;
      if (!value.dist || typeof value.dist !== "object" || Array.isArray(value.dist)) {
        throw new Error("Unexpected Azure npm version metadata");
      }

      // Prefer registry-provided SHA-512 integrity to avoid unnecessary archive downloads.
      if (typeof value.dist.integrity === "string" && value.dist.integrity.startsWith("sha512-")) {
        return value;
      }

      // Use a dedicated temporary directory and npm cache to obtain the registry archive
      // without reusing previously cached package bytes.
      const directory = await mkdtemp(join(tmpdir(), "media-kit-registry-"));

      try {
        // Download the published archive without executing package lifecycle scripts.
        // Missing-resource errors are not accepted here because the preceding lookup
        // has already confirmed that the exact version exists.
        const packed = await read([
          "pack",
          `${candidate.name}@${candidate.version}`,
          "--ignore-scripts",
          "--pack-destination", directory,
          "--cache", join(directory, "cache")
        ]);
        const entry = getPackedPackage(packed, candidate.name);
        if (entry.version !== candidate.version) {
          throw new Error("Unexpected downloaded Azure npm archive metadata");
        }
        const { integrity } = await readPackedArchive(directory, entry.filename);
        return { ...value, dist: { ...value.dist, integrity } };
      } finally {
        // Remove the downloaded archive and its dedicated npm cache on success or failure.
        await rm(directory, { recursive: true, force: true });
      }
    },

    /**
     * Retrieves the internal development version currently referenced by the dev tag.
     *
     * The returned metadata must identify the expected package and contain a canonical
     * internal development version. Validating the version format ensures that later
     * comparisons use the expected numeric version and build components.
     *
     * @param {{ name: string }} candidate - The package whose dev tag is queried.
     * @returns {Promise<string | null>} The current development version, or null if the
     *   distribution tag does not exist.
     * @throws {Error} If the returned package identity or version is invalid.
     */
    async dev(candidate) {
      const value = await readView(candidate, true);
      if (value === null) return null;

      versionParts(value.version);

      return value.version;
    },

    /**
     * Publishes the prepared npm archive using the dev distribution tag.
     *
     * Lifecycle scripts are disabled to ensure that npm publishes the exact verified
     * archive rather than rebuilding or modifying its contents.
     *
     * This write operation is not wrapped in the client's read retry mechanism.
     *
     * @returns {Promise<string>} The structured npm publication response.
     */
    publish: () => run([...publishArchiveArgs("dev"), "--json"]),

    /**
     * Associates the dev distribution tag with an existing package version.
     *
     * This operation can repair an interrupted publication in which the package archive
     * was successfully uploaded but the distribution tag was not updated or confirmed.
     *
     * The immutable package archive is not uploaded again.
     *
     * @param {{ name: string, version: string }} candidate - The existing package identity.
     * @returns {Promise<string>} The structured npm distribution tag response.
     */
    tag: (candidate) => run(["dist-tag", "add", `${candidate.name}@${candidate.version}`, "dev", "--json"])
  };
}
