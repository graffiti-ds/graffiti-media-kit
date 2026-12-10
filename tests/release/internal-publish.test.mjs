/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests the internal npm publication infrastructure for Azure Artifacts.
 *
 * Coverage includes internal version ordering, registry endpoint validation, Azure build
 * context validation, archive integrity, publication recovery and distribution tag management.
 *
 * Registry communication is simulated through injected dependencies, allowing publication
 * behavior to be tested without network access, authentication or registry modifications.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { compareInternalVersions } from "../../scripts/release/versions.mjs";
import {
  internalRegistry,
  validateInternalContext,
  createInternalRegistryClient,
  publishInternal
} from "../../scripts/release/publish-internal.mjs";

/** Representative verified internal release candidate. */
const candidate = {
  name: "@stuebersystems/graffiti-media-kit",
  version: "0.1.0-dev.42.1.2",
  integrity: "sha512-test"
};

/** Registry metadata corresponding to the verified release candidate. */
const metadata = { name: candidate.name, version: candidate.version, dist: { integrity: candidate.integrity } };

/** Internal versions preceding and following the candidate version. */
const older = "0.1.0-dev.41.9.9";
const newer = "0.1.0-dev.43.1.1";

// Suppress actual retry delays and diagnostic warnings to keep tests fast and deterministic.
const wait = async () => {};
const options = { wait, warn: wait };

/**
 * Creates a simulated internal registry client with mutable registry state.
 *
 * Publication and tag operations can simulate successful writes, ambiguous failures and writes
 * that never reach the registry. All attempted modifications are recorded for assertions.
 *
 * The failWrite and commitWrite options are independent because a failed npm response does not
 * necessarily mean that the registry rejected the modification.
 *
 * @param {object} [options] - Initial registry state and write behavior.
 * @param {object | null} [options.exact=null] - Existing candidate version metadata.
 * @param {string | null} [options.dev=null] - Version referenced by the dev tag.
 * @param {boolean} [options.failWrite=false] - Whether write operations report an error.
 * @param {boolean} [options.commitWrite=true] - Whether writes modify the registry state.
 * @returns {object} Simulated registry client and recorded write operations.
 */
function client({ exact = null, dev = null, failWrite = false, commitWrite = true } = {}) {
  const writes = [];

  return {
    writes,
    exact: async () => exact,
    dev: async () => dev,

    publish: async () => {
      writes.push("publish");

      // Simulate registry acceptance before returning a potentially failed response.
      if (commitWrite) {
        exact = metadata;
        dev = candidate.version;
      }

      if (failWrite) throw new Error("ambiguous write");
    },

    tag: async () => {
      writes.push("tag");

      if (commitWrite) dev = candidate.version;
      if (failWrite) throw new Error("ambiguous tag update");
    }
  };
}

// Verify numeric rather than lexicographical ordering, including version components and
// preparation attempts with different numbers of digits.
test("internal versions order numeric base, build and attempt components", () => {
  assert.equal(compareInternalVersions(candidate.version, older), 1);
  assert.equal(compareInternalVersions(candidate.version, newer), -1);
  assert.equal(compareInternalVersions(candidate.version, candidate.version), 0);
  assert.equal(compareInternalVersions("0.10.0-dev.1.1.1", "0.9.0-dev.999.9.9"), 1);
  assert.equal(compareInternalVersions("0.1.0-dev.42.10.1", "0.1.0-dev.42.2.9"), 1);
  assert.equal(compareInternalVersions("0.1.0-dev.42.1.10", candidate.version), 1);

  // Reject stable versions and malformed internal development version identifiers.
  for (const invalid of ["0.1.0", "0.1.0-dev.01.1.1", "0.1.0-dev.1.1", "0.1.0-dev.1.0.1", null]) {
    assert.throws(() => compareInternalVersions(candidate.version, invalid), /canonical/);
  }
});

// Restrict internal publication to recognized Azure Artifacts HTTPS endpoints.
test("Internal registry is restricted to Azure Artifacts HTTPS endpoints", () => {
  assert.equal(
    internalRegistry("https://pkgs.dev.azure.com/org/project/_packaging/feed/npm/registry"),
    "https://pkgs.dev.azure.com/org/project/_packaging/feed/npm/registry/"
  );

  assert.equal(
    internalRegistry("https://org.pkgs.visualstudio.com/_packaging/feed/npm/registry/"),
    "https://org.pkgs.visualstudio.com/_packaging/feed/npm/registry/"
  );

  // Reject public registries, insecure protocols, deceptive hostnames, embedded credentials,
  // query parameters and URLs that do not identify an npm feed.
  for (const invalid of [
    "https://registry.npmjs.org/",
    "http://pkgs.dev.azure.com/org/_packaging/feed/npm/registry/",
    "https://pkgs.dev.azure.com.example.com/org/_packaging/feed/npm/registry/",
    "https://user:pass@pkgs.dev.azure.com/org/_packaging/feed/npm/registry/",
    "https://pkgs.dev.azure.com/org/_packaging/feed/npm/registry/?secret=1",
    "https://pkgs.dev.azure.com/org/"
  ]) {
    assert.throws(() => internalRegistry(invalid), /Azure Artifacts/);
  }
});

// Deployment retries must reuse the version assigned during artifact preparation rather than
// generating a different version from the publishing stage's own attempt identifiers.
test("Deployment uses the original preparation version, not its own retry attempt", () => {
  const pkg = { name: candidate.name, version: "0.1.0" };
  const env = {
    TF_BUILD: "True",
    BUILD_SOURCEBRANCH: "refs/heads/features/test",
    BUILD_SOURCEVERSION: "a".repeat(40),
    BUILD_BUILDID: "42",
    INTERNAL_PACKAGE_VERSION: candidate.version,
    SYSTEM_STAGEATTEMPT: "9",
    SYSTEM_JOBATTEMPT: "8"
  };

  assert.equal(validateInternalContext(pkg, env), candidate.version);
  assert.throws(() => validateInternalContext(pkg, { ...env, BUILD_BUILDID: "43" }), /build ID/);
  assert.throws(() => validateInternalContext({ ...pkg, version: "0.3.0" }, env), /source version/);

  // Reject publication outside a valid Azure feature-branch build.
  for (const invalid of [
    { TF_BUILD: "false" },
    { BUILD_SOURCEBRANCH: "refs/heads/main" },
    { BUILD_SOURCEVERSION: "bad" }
  ]) {
    assert.throws(() => validateInternalContext(pkg, { ...env, ...invalid }), /Azure feature-branch/);
  }
});

// Verify publication and recovery from an ambiguous response. Repeating publication with an
// identical candidate must be idempotent and perform no additional registry writes.
test("Internal publishing creates a missing version and confirms the dev tag", async () => {
  for (const failWrite of [false, true]) {
    const c = client({ dev: older, failWrite });

    assert.equal(await publishInternal(candidate, c, options), "published");
    assert.deepEqual(c.writes, ["publish"]);

    assert.equal(await publishInternal(candidate, c, options), "existing");
    assert.deepEqual(c.writes, ["publish"]);
  }
});

// An existing immutable package can be reused when its dev tag is missing or outdated.
// Only the distribution tag should be modified, even if npm reports an ambiguous write failure.
test("An identical already-published candidate can repair a missing or older dev tag", async () => {
  for (const dev of [null, older]) {
    const c = client({ exact: metadata, dev, failWrite: true });

    assert.equal(await publishInternal(candidate, c, options), "retagged");
    assert.deepEqual(c.writes, ["tag"]);
  }
});

// Prevent distribution tag rollback and reject inconsistent registry state without performing
// additional publication or tag modifications.
test("Older candidates cannot move dev backward and conflicting bytes fail closed", async () => {
  for (const exact of [null, metadata]) {
    const c = client({ exact, dev: newer });

    assert.equal(await publishInternal(candidate, c, options), "superseded");
    assert.deepEqual(c.writes, []);
  }

  // Integrity verification takes precedence over supersession: an existing version with
  // different archive bytes must be rejected even when a newer development version exists.
  const conflict = client({ exact: { ...metadata, dist: { integrity: "different" } }, dev: newer });

  await assert.rejects(publishInternal(candidate, conflict, options), /integrity mismatch/);
  assert.deepEqual(conflict.writes, []);

  // A distribution tag referencing a missing package version indicates inconsistent metadata.
  const inconsistent = client({ dev: candidate.version });

  await assert.rejects(publishInternal(candidate, inconsistent, options), /missing internal version/);
  assert.deepEqual(inconsistent.writes, []);
});

// Registry modifications must not be blindly repeated after an ambiguous failure. Confirmation
// polling must terminate after a bounded number of attempts with exponential backoff.
test("Unconfirmed writes fail without another publication attempt", async () => {
  for (const exact of [null, metadata]) {
    const c = client({ exact, dev: older, failWrite: true, commitWrite: false });

    const delays = [];

    await assert.rejects(
      publishInternal(candidate, c, { ...options, wait: async (delay) => delays.push(delay) }),
      /could not be confirmed/
    );

    // Exactly one modification is permitted, whether publishing a new version or repairing a tag.
    assert.deepEqual(c.writes, [exact ? "tag" : "publish"]);

    // Verify five retry delays, expressed in milliseconds, without actually waiting.
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000]);
  }
});

/**
 * Creates a simulated npm subprocess error containing structured registry diagnostics.
 *
 * The error message represents potentially sensitive registry details, while stdout provides
 * the structured npm error code used to classify registry failures.
 *
 * @param {string} code - npm or transport error code.
 * @returns {Error} Simulated npm subprocess error.
 */
const npmError = (code) =>
  Object.assign(new Error("private registry details"), { stdout: JSON.stringify({ error: { code } }) });

/**
 * Creates an internal registry client backed by a predefined sequence of responses.
 *
 * Each npm command consumes one response. Error instances simulate failed subprocesses,
 * strings represent raw output, and objects are serialized as JSON.
 *
 * Recorded commands and retry delays allow verification of request ordering, retry limits
 * and exponential backoff without invoking npm or accessing the network.
 *
 * @param {...(object | string | Error)} responses - Ordered simulated npm responses.
 * @returns {object} Registry client with recorded commands and retry delays.
 */
function registryClient(...responses) {
  const calls = [];
  const delays = [];

  const c = createInternalRegistryClient({
    wait: async (delay) => delays.push(delay),

    run: async (args) => {
      calls.push(args);

      // Detect unexpected additional requests, including uncontrolled retries.
      assert.ok(responses.length, "Unexpected registry request");

      const result = responses.shift();

      if (result instanceof Error) throw result;

      return typeof result === "string" ? result : JSON.stringify(result);
    }
  });

  return { ...c, calls, delays };
}

// Verify bounded retries for transient errors, recognition of absent versions, immediate
// rejection of permanent failures and correct npm command construction.
test("Authenticated npm registry reads retry only transient errors and recognize absent versions", async () => {
  const c = registryClient(npmError("E503"), npmError("E429"), npmError("ECONNRESET"), metadata, npmError("E404"), {
    name: candidate.name,
    version: newer
  });

  // Temporary service, rate-limit and transport failures must recover through bounded retries.
  assert.deepEqual(await c.exact(candidate), metadata);
  assert.deepEqual(c.delays, [1000, 2000, 4000]);

  // A missing distribution tag is represented by null rather than a registry failure.
  assert.equal(await c.dev(candidate), null);
  assert.equal(await c.dev(candidate), newer);

  assert.deepEqual(c.calls[0], ["view", `${candidate.name}@${candidate.version}`, "--json"]);
  assert.deepEqual(c.calls[4], ["view", `${candidate.name}@dev`, "name", "version", "--json"]);

  assert.equal(await registryClient(npmError("ETARGET")).exact(candidate), null);

  // Authorization failures are permanent and must not trigger additional attempts.
  const denied = registryClient(npmError("E403"));

  await assert.rejects(denied.exact(candidate), /E403/);
  assert.equal(denied.calls.length, 1);

  // Persistent transient failures must terminate after the configured retry limit.
  await assert.rejects(registryClient(...Array.from({ length: 4 }, () => npmError("E503"))).exact(candidate), /E503/);
});

// npm 12 returns singleton arrays for both exact-version and distribution-tag lookups.
test("npm 12 registry responses confirm publication without a second write", async () => {
  const dev = { name: candidate.name, version: candidate.version };
  const c = registryClient(npmError("E404"), npmError("E404"), {}, [metadata], [dev]);

  assert.equal(await publishInternal(candidate, c, options), "published");
  assert.equal(c.calls.filter(([command]) => command === "publish").length, 1);

  const existing = registryClient([metadata], [dev]);
  assert.equal(await publishInternal(candidate, existing, options), "existing");
  assert.equal(existing.calls.length, 2);
});

test("Ambiguous or empty npm view results never authorize publication", async () => {
  for (const response of [[], [metadata, metadata], [null], [[metadata]], null]) {
    await assert.rejects(registryClient(response).exact(candidate), /Unexpected/);
    await assert.rejects(registryClient(response).dev(candidate), /Unexpected/);
  }
  await assert.rejects(registryClient([{ ...metadata, version: newer }]).exact(candidate), /Unexpected/);
});

// Invalid or incomplete registry responses must not be interpreted as missing versions,
// because doing so could incorrectly authorize publication.
test("Malformed registry metadata fails closed", async () => {
  await assert.rejects(registryClient("not json").exact(candidate), /Invalid JSON/);
  await assert.rejects(registryClient({ ...metadata, dist: null }).exact(candidate), /Unexpected/);
  await assert.rejects(registryClient({ ...metadata, version: newer }).exact(candidate), /Unexpected/);
  await assert.rejects(registryClient({ name: candidate.name, version: "0.1.0" }).dev(candidate), /canonical/);
});

// Some Azure Artifacts feeds omit SHA-512 integrity metadata. In that case, the client must
// download the registry archive and calculate its integrity from the actual archive bytes.
for (const shape of ["legacy array", "npm 12 object", "keyed without name", "named object"]) {
  test(`Verify downloaded registry archive bytes (${shape})`, async () => {
    const bytes = Buffer.from("original tarball bytes");
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    let directory;

    const c = createInternalRegistryClient({
      wait,

      run: async (args) => {
        // Simulate registry metadata containing only a legacy SHA-1 digest.
        if (args[0] === "view") {
          const value = { ...metadata, dist: { shasum: "sha1-only" } };
          return JSON.stringify(shape === "legacy array" ? value : [value]);
        }

        // Simulate downloading the published archive through npm pack without lifecycle scripts.
        assert.equal(args[0], "pack");
        assert.ok(args.includes("--ignore-scripts"));

        directory = args[args.indexOf("--pack-destination") + 1];

        await writeFile(join(directory, "download.tgz"), bytes);

        const entry = { name: candidate.name, version: candidate.version, filename: "download.tgz" };
        switch (shape) {
          case "legacy array":
            return JSON.stringify([entry]);
          case "npm 12 object":
            return JSON.stringify({ [candidate.name]: entry });
          case "keyed without name":
            return JSON.stringify({ [candidate.name]: { version: entry.version, filename: entry.filename } });
          case "named object":
            return JSON.stringify(entry);
        }
      }
    });

    assert.equal((await c.exact(candidate)).dist.integrity, integrity);

    // Verify cleanup of the downloaded archive and its temporary directory.
    await assert.rejects(stat(directory), { code: "ENOENT" });
  });
}

// Simulate another publisher advancing the dev tag between initial eligibility checking and
// publication confirmation. The newer tag must be preserved without additional registry writes.
test("If dev advances after a write, never overwrite the newer tag", async () => {
  let reads = 0;
  const c = client();

  c.dev = async () => (++reads === 1 ? older : newer);

  assert.equal(await publishInternal(candidate, c, options), "superseded");
  assert.deepEqual(c.writes, ["publish"]);
});

test("Registry archive fallback rejects path separators on every platform and cleans up", async () => {
  for (const filename of ["../download.tgz", "..\\download.tgz", "C:download.tgz"]) {
    let directory;
    const c = createInternalRegistryClient({
      wait,
      run: async (args) => {
        if (args[0] === "view") return JSON.stringify({ ...metadata, dist: { shasum: "sha1-only" } });
        directory = args[args.indexOf("--pack-destination") + 1];
        return JSON.stringify([{ name: candidate.name, version: candidate.version, filename }]);
      }
    });
    await assert.rejects(c.exact(candidate), /Unsafe tarball filename/);
    await assert.rejects(stat(directory), { code: "ENOENT" });
  }
});

// Once view confirms an exact version, an absent download is a failure, not a missing version.
test("Archive fallback rejects ambiguous metadata and missing or empty archives", async () => {
  const entry = { name: candidate.name, version: candidate.version, filename: "download.tgz" };
  for (const { response, error } of [
    { response: [entry, entry], error: /Unexpected npm pack output/ },
    { response: [{ ...entry, version: newer }], error: /Unexpected downloaded Azure npm archive metadata/ },
    { response: npmError("E404"), error: /E404/ },
    { response: [entry], error: /must not be empty/ }
  ]) {
    let directory;
    const c = createInternalRegistryClient({
      wait,
      run: async (args) => {
        if (args[0] === "view") return JSON.stringify({ ...metadata, dist: { shasum: "sha1-only" } });
        directory = args[args.indexOf("--pack-destination") + 1];
        if (response instanceof Error) throw response;
        await writeFile(join(directory, entry.filename), "");
        return JSON.stringify(response);
      }
    });
    await assert.rejects(c.exact(candidate), error);
    await assert.rejects(stat(directory), { code: "ENOENT" });
  }
});
