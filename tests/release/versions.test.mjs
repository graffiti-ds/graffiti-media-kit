/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Verifies canonical version ordering, internal version generation and Azure CLI safeguards. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { internalVersion, compareStableVersions } from "../../scripts/release/versions.mjs";
import { pkg, scriptProject, runScript } from "./helpers.mjs";

/** Representative Azure DevOps build and preparation attempt identifiers. */
const env = { BUILD_BUILDID: "42", SYSTEM_STAGEATTEMPT: "1", SYSTEM_JOBATTEMPT: "2" };

// Verify that internal versions incorporate preparation attempts, replace existing prerelease
// identifiers and reject invalid source versions or missing Azure build metadata.
test("Internal releases have unique versions including retry attempts", () => {
  assert.equal(internalVersion("0.2.0", env), "0.2.0-dev.42.1.2");
  assert.equal(internalVersion("0.2.0-beta.1", env), "0.2.0-dev.42.1.2");
  assert.notEqual(internalVersion("0.2.0", env), internalVersion("0.2.0", { ...env, SYSTEM_JOBATTEMPT: "3" }));
  assert.throws(() => internalVersion("0.2.0", {}), /BUILD_BUILDID/);
  assert.throws(() => internalVersion("bad", env), /Invalid package version/);
});

// Build and attempt identifiers must be canonical positive integers in every Azure context.
test("Internal releases reject invalid numeric build and retry identifiers", () => {
  for (const key of Object.keys(env)) {
    for (const value of [undefined, "", "0", "01", "1;cmd", "-1", "a"]) {
      assert.throws(() => internalVersion("0.1.0", { ...env, [key]: value }), new RegExp(key));
    }
  }
  for (const version of ["01.0.0", "v1.0.0"]) {
    assert.throws(() => internalVersion(version, env), /Invalid package version/);
  }
});

// Verify numeric semantic version ordering, including values beyond the safe integer
// range of JavaScript numbers. Public publication accepts only canonical stable versions.
test("Stable version ordering is numeric and rejects noncanonical versions", () => {
  assert.equal(compareStableVersions("0.10.0", "0.9.9"), 1);
  assert.equal(compareStableVersions("1.0.0", "1.0.0"), 0);
  assert.equal(compareStableVersions("1.0.0", "2.0.0"), -1);
  assert.equal(compareStableVersions("9007199254740993.0.0", "9007199254740992.0.0"), 1);

  for (const version of ["01.2.3", "1.2.3-beta", "1.2.3+build", "1.2", null]) {
    assert.throws(() => compareStableVersions(version, "1.2.3"), /stable version/);
  }
});

// The pure version function is testable locally, but changing package metadata requires Azure CI.
test("Internal version CLI only modifies metadata in a valid Azure feature build", async (t) => {
  const { directory: root } = await scriptProject(t);
  const packagePath = join(root, "package.json");
  const lockPath = join(root, "package-lock.json");
  const lock = { name: pkg.name, version: pkg.version, packages: { "": { ...pkg } } };
  const originalPackage = JSON.stringify(pkg);
  const originalLock = JSON.stringify(lock);
  await writeFile(packagePath, originalPackage);
  await writeFile(lockPath, originalLock);

  const azure = {
    ...process.env,
    TF_BUILD: "True",
    BUILD_SOURCEBRANCH: "refs/heads/features/test",
    BUILD_SOURCEVERSION: "a".repeat(40),
    BUILD_BUILDID: "42",
    SYSTEM_STAGEATTEMPT: "1",
    SYSTEM_JOBATTEMPT: "2"
  };

  for (const invalid of [
    { TF_BUILD: "false" },
    { BUILD_SOURCEBRANCH: "refs/heads/main" },
    { BUILD_SOURCEVERSION: "bad" },
    { BUILD_BUILDID: "" },
    { SYSTEM_JOBATTEMPT: "0" }
  ]) {
    const result = runScript(root, "release/version-internal.mjs", [], { ...azure, ...invalid });
    assert.notEqual(result.status, 0);
    assert.equal(await readFile(packagePath, "utf8"), originalPackage);
    assert.equal(await readFile(lockPath, "utf8"), originalLock);
  }

  const result = runScript(root, "release/version-internal.mjs", [], azure);
  assert.equal(result.status, 0, result.stderr);
  const version = `${pkg.version}-dev.42.1.2`;
  assert.equal(JSON.parse(await readFile(packagePath, "utf8")).version, version);
  const updatedLock = JSON.parse(await readFile(lockPath, "utf8"));
  assert.equal(updatedLock.version, version);
  assert.equal(updatedLock.packages[""].version, version);
});
