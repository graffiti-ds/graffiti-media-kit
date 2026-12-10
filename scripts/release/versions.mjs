/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides version parsing, comparison and generation utilities for public npm releases
 * and internal Azure DevOps development candidates.
 *
 * Public releases use canonical stable semantic versions. Internal releases extend the
 * base version with Azure DevOps build and preparation attempt identifiers to distinguish
 * individual builds and retries.
 *
 * Numeric version components are compared using BigInt to avoid precision loss and
 * incorrect lexicographical ordering.
 */

/**
 * Extracts the major, minor and patch components of a package version, ignoring an
 * existing prerelease or build metadata suffix.
 *
 * Only the base version components are validated. The optional suffix is discarded
 * without further validation.
 *
 * @param {string} version - The package version to parse.
 * @returns {string[] | null} The three base version components, or null if the base version is invalid.
 */
export function baseVersionParts(version) {
  const match = typeof version === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:[-+].*)?$/.exec(version);
  return match ? match.slice(1) : null;
}

/**
 * Compares two equally sized arrays of validated numeric version components.
 *
 * Components are evaluated from left to right. The first differing component determines
 * the ordering, avoiding the incorrect results produced by lexicographical comparison
 * of version strings.
 *
 * @param {bigint[]} left - The first array of numeric version components.
 * @param {bigint[]} right - The second array of numeric version components.
 * @returns {-1 | 0 | 1} Negative if left is smaller, zero if equal, or positive if larger.
 */
function compareParts(left, right) {
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Parses the numeric components of a canonical stable semantic version.
 *
 * Each component must be a non-negative integer without leading zeros. Prerelease
 * identifiers and build metadata are not permitted for public releases.
 *
 * BigInt preserves the exact numeric value of each component, even when it exceeds
 * the safe integer range of JavaScript numbers.
 *
 * @param {string} version - The stable semantic version in major.minor.patch format.
 * @returns {bigint[]} The numeric major, minor and patch components.
 * @throws {Error} If the version is not a canonical stable semantic version.
 */
export function stableParts(version) {
  if (typeof version !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`Public releases require a stable version: ${version}`);
  }
  return version.split(".").map(BigInt);
}

/**
 * Compares two canonical stable versions by their numeric major, minor and patch components.
 *
 * For example, version 1.10.0 is considered newer than 1.9.0, regardless of the
 * lexicographical ordering of their string representations.
 *
 * @param {string} left - The first stable version.
 * @param {string} right - The second stable version.
 * @returns {-1 | 0 | 1} Negative if left is older, zero if equal, or positive if newer.
 * @throws {Error} If either version is not a canonical stable semantic version.
 */
export function compareStableVersions(left, right) {
  return compareParts(stableParts(left), stableParts(right));
}

/**
 * Defines the canonical internal development version format:
 *
 * major.minor.patch-dev.build.stageAttempt.jobAttempt
 *
 * Base version components must be non-negative integers. Build identifiers and attempt
 * numbers must be positive integers. Leading zeros are not permitted.
 */
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-dev\.([1-9]\d*)\.([1-9]\d*)\.([1-9]\d*)$/;

/**
 * Parses a canonical internal development version into its six numeric components.
 *
 * The returned components represent the major, minor and patch versions, followed by
 * the Azure DevOps build identifier, stage attempt and job attempt. All components
 * are converted to BigInt to preserve numeric precision.
 *
 * @param {string} version - The internal development version to parse.
 * @returns {bigint[]} The six numeric version and build components.
 * @throws {Error} If the version does not match the canonical internal format.
 */
export function versionParts(version) {
  const match = typeof version === "string" && versionPattern.exec(version);
  if (!match) throw new Error("Expected a canonical internal development version");
  return match.slice(1).map(BigInt);
}

/**
 * Compares two internal development versions in ascending numeric order.
 *
 * The base version takes precedence over the build identifier, followed by the stage
 * attempt and job attempt. This ordering distinguishes newer builds and subsequent
 * preparation attempts of the same build.
 *
 * @param {string} left - The first internal development version.
 * @param {string} right - The second internal development version.
 * @returns {-1 | 0 | 1} Negative if left is older, zero if equal, or positive if newer.
 * @throws {Error} If either version does not match the canonical internal format.
 */
export function compareInternalVersions(left, right) {
  return compareParts(versionParts(left), versionParts(right));
}

/**
 * Generates an internal development version from a package version and Azure DevOps
 * build identifiers.
 *
 * Existing prerelease identifiers and build metadata are discarded before constructing
 * a new prerelease suffix. Including both stage and job attempt numbers allows repeated
 * preparation attempts within the same pipeline build to produce distinct versions.
 *
 * @example
 * internalVersion("0.1.0", {
 *   BUILD_BUILDID: "42",
 *   SYSTEM_STAGEATTEMPT: "1",
 *   SYSTEM_JOBATTEMPT: "2"
 * });
 * // "0.1.0-dev.42.1.2"
 *
 * @param {string} version - The original package version.
 * @param {NodeJS.ProcessEnv} env - The environment containing Azure DevOps build identifiers.
 * @returns {string} The generated internal prerelease version.
 * @throws {Error} If the base version or any required build identifier is invalid.
 */
export function internalVersion(version, env) {
  const base = baseVersionParts(version);
  if (!base) throw new Error(`Invalid package version: ${version}`);

  // Require canonical positive integer identifiers to distinguish builds and preparation
  // retries without introducing ambiguous version representations.
  const ids = ["BUILD_BUILDID", "SYSTEM_STAGEATTEMPT", "SYSTEM_JOBATTEMPT"].map((name) => {
    const value = env[name];
    if (!/^[1-9]\d*$/.test(value ?? "")) throw new Error(`Missing or invalid ${name}`);
    return value;
  });

  return `${base.join(".")}-dev.${ids.join(".")}`;
}

/**
 * Validates the expected Azure DevOps execution context for internal releases.
 *
 * Internal version assignment and publication are restricted to pipeline builds originating
 * from the features/* branch hierarchy. The environment must identify an Azure DevOps
 * build, a feature branch, a valid 40-character Git commit hash and a positive build
 * identifier.
 *
 * This validation guards against accidental local execution or publication from an
 * unintended branch. It does not authenticate the pipeline or verify registry permissions.
 *
 * @param {NodeJS.ProcessEnv} env - The environment containing Azure DevOps build metadata.
 * @returns {void}
 * @throws {Error} If the required Azure DevOps feature-branch build context is invalid.
 */
export function validateAzureContext(env) {
  if (
    !/^true$/i.test(env.TF_BUILD ?? "") ||
    !/^refs\/heads\/features\/.+/.test(env.BUILD_SOURCEBRANCH ?? "") ||
    !/^[a-f0-9]{40}$/i.test(env.BUILD_SOURCEVERSION ?? "") ||
    !/^[1-9]\d*$/.test(env.BUILD_BUILDID ?? "")
  ) {
    throw new Error("Internal release requires an Azure feature-branch build");
  }
}
