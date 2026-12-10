/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests package verification against isolated temporary projects and synthetic npm pack metadata.
 * Covers metadata consistency, archive integrity, allowed contents, local links, source revision
 * checks and artifact invalidation without publishing a package.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, rm, cp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { root, readJson, sha512 } from "../../scripts/shared/project.mjs";
import { verifyMetadata, verifyContents } from "../../scripts/package/verify-package.mjs";
import { getPackedPackage, publishArchiveArgs } from "../../scripts/shared/npm.mjs";
import { verifyArtifact } from "../../scripts/package/artifact.mjs";
import { pkg, temporaryProject, scriptProject, runScript, assertMissing } from "./helpers.mjs";

test("Package metadata checks reject mismatched lockfiles and runtime dependencies", async (t) => {
  const { project } = await temporaryProject(t);
  for (const name of ["package.json", "package-lock.json", "LICENSE", "README.md"]) {
    await cp(new URL(name, root), new URL(name, project));
  }
  for (const name of ["src/", "dist/"]) await mkdir(new URL(name, project));
  for (const name of ["src/index.ts", "dist/index.js", "dist/index.d.ts"]) {
    await writeFile(new URL(name, project), "export {};\n");
  }

  const metadata = await verifyMetadata(project);
  assert.deepEqual(metadata.sourceFiles, ["src/index.ts"]);
  const lock = await readJson(new URL("package-lock.json", project));
  await writeFile(new URL("package-lock.json", project), JSON.stringify({ ...lock, version: "99.0.0" }));
  await assert.rejects(verifyMetadata(project), /Package and lockfile versions differ/);
  await writeFile(new URL("package-lock.json", project), JSON.stringify(lock));
  await writeFile(
    new URL("package.json", project),
    JSON.stringify({ ...metadata.pkg, dependencies: { example: "1.0.0" } })
  );
  await assert.rejects(verifyMetadata(project), /must have no dependencies/);
});

test("npm pack metadata supports array, named object and package-keyed object responses", () => {
  const name = "@example/package";
  const entry = { name, version: "1.0.0", filename: "package.tgz" };
  for (const value of [
    [entry],
    entry,
    { [name]: entry },
    { [name]: { version: entry.version, filename: entry.filename } }
  ]) {
    assert.deepEqual(getPackedPackage(value, name), entry);
  }
  for (const value of [
    [],
    [entry, entry],
    [{ name: "other" }],
    null,
    [null],
    [[entry]],
    { [name]: { ...entry, name: "other" } },
    { [name]: entry, other: entry },
    { [name]: [] }
  ]) {
    assert.throws(() => getPackedPackage(value, name), /Unexpected npm pack output/);
  }
});

/**
 * Builds synthetic pack metadata and matching archive bytes. The payload is not a real tarball:
 * this fixture isolates content and integrity validation from npm packing.
 *
 * @param {import("node:test").TestContext} t - Test owning the temporary project.
 * @returns {Promise<object>} Project location, expected metadata and synthetic archive contents.
 */
async function packedFixture(t) {
  const { directory, project } = await temporaryProject(t);
  const metadata = {
    pkg: { name: "@example/package", version: "1.0.0" },
    sourceFiles: ["src/index.ts"],
    buildFiles: ["tsconfig.json"]
  };
  const bytes = Buffer.from("archive bytes");
  const packed = {
    ...metadata.pkg,
    filename: "package.tgz",
    integrity: sha512(bytes),
    files: [
      "dist/index.js",
      "dist/index.d.ts",
      "LICENSE",
      "README.md",
      "CHANGELOG.md",
      "package.json",
      ...metadata.sourceFiles,
      ...metadata.buildFiles
    ].map((path) => ({ path }))
  };
  await writeFile(new URL("README.md", project), "[License](LICENSE)\n");
  await writeFile(new URL("CHANGELOG.md", project), "# Changes\n");
  await writeFile(join(directory, packed.filename), bytes);
  return { directory, project, metadata, packed, bytes };
}

test("Package contents verification preserves archive integrity and checks source inclusion", async (t) => {
  const { directory, project, metadata, packed, bytes } = await packedFixture(t);
  const verify = (value) => verifyContents(value, directory, metadata, project);
  const result = await verify(packed);
  assert.equal(result.integrity, sha512(bytes));
  assert.equal(result.packedSize, bytes.length);
  assert.equal(result.tarball, join(directory, packed.filename));
  await assert.rejects(
    verify({ ...packed, files: packed.files.filter((f) => f.path !== "src/index.ts") }),
    /Missing packed file/
  );
  await assert.rejects(
    verify({ ...packed, files: [...packed.files, { path: "tests/example.test.mjs" }] }),
    /Unexpected packed file/
  );
  await assert.rejects(verify({ ...packed, version: "2.0.0" }), /Packed package version differs/);
  await assert.rejects(verify({ ...packed, name: "other" }), /Packed package name differs/);
  await assert.rejects(verify({ ...packed, integrity: "wrong" }), /Archive integrity differs/);
});

test("Package contents verification rejects unsafe archive names and invalid local links", async (t) => {
  const { directory, project, metadata, packed } = await packedFixture(t);
  const verify = (value) => verifyContents(value, directory, metadata, project);
  for (const filename of ["../package.tgz", "..\\package.tgz", "/package.tgz", "C:package.tgz", "package.json"]) {
    await assert.rejects(verify({ ...packed, filename }), /Unsafe tarball filename|Expected a .tgz/);
  }
  await writeFile(new URL("README.md", project), "[Missing](missing.md)\n");
  await assert.rejects(verify(packed), /Missing packed link/);
  await writeFile(new URL("README.md", project), "[Outside](../outside.md)\n");
  await assert.rejects(verify(packed), /Link escapes package/);
});

test("Importing package verification modules or passing invalid CLI options preserves existing artifacts", async (t) => {
  const { directory, project } = await scriptProject(t);
  await mkdir(new URL("artifacts/npm/", project), { recursive: true });
  const archive = new URL("artifacts/npm/package.tgz", project);
  await writeFile(archive, "existing verified artifact");

  const imported = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", 'await import("./scripts/package/pack.mjs")'],
    {
      cwd: directory,
      encoding: "utf8"
    }
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(await readFile(archive, "utf8"), "existing verified artifact");

  const invalid = runScript(directory, "package/pack.mjs", ["--unknown"]);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Usage: npm run test:package/);
  assert.equal(await readFile(archive, "utf8"), "existing verified artifact");
});

// Each metadata failure must invalidate the entire previously verified publication directory.
for (const { name, metadata, error } of [
  { name: "missing package.json", metadata: undefined, error: /ENOENT/ },
  { name: "invalid package identity", metadata: { name: "wrong-package" }, error: /wrong-package/ }
]) {
  test(`Package verification invalidates stale artifacts (${name})`, async (t) => {
    const { directory, project } = await scriptProject(t);
    const output = new URL("artifacts/npm/", project);
    await mkdir(output, { recursive: true });
    await writeFile(new URL("package.tgz", output), "stale artifact");
    await writeFile(new URL("manifest.json", output), "stale manifest");
    if (metadata) await writeFile(new URL("package.json", project), JSON.stringify(metadata));

    const result = runScript(directory, "package/pack.mjs");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, error);
    await assertMissing(join(directory, "artifacts/npm"));
  });
}

// Verify release artifact identity, source revision, compressed size and SHA-512
// integrity using a minimal isolated project and representative archive bytes.
test("Artifact validation rejects tampering, missing files, wrong identity and stale revisions", async (t) => {
  const { directory: root, project } = await temporaryProject(t);
  const bytes = Buffer.from("archive bytes");

  const manifest = {
    ...pkg,
    commit: "abc",
    size: bytes.length,
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`
  };

  await mkdir(join(root, "artifacts/npm"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify(pkg));

  const archive = join(root, "artifacts/npm/package.tgz");
  const manifestPath = join(root, "artifacts/npm/manifest.json");
  const writeManifest = (value) => writeFile(manifestPath, JSON.stringify(value));

  await writeFile(archive, bytes);
  await writeManifest(manifest);

  // Both supported CI environments must recognize a matching source revision.
  assert.deepEqual(await verifyArtifact(project, { GITHUB_SHA: "abc" }), manifest);
  assert.deepEqual(await verifyArtifact(project, { BUILD_SOURCEVERSION: "abc" }), manifest);

  // Reject artifacts from another revision and CI environments without revision metadata.
  await assert.rejects(verifyArtifact(project, { GITHUB_SHA: "other" }), /revision mismatch/);
  await assert.rejects(verifyArtifact(project, { GITHUB_ACTIONS: "true" }), /Missing expected CI/);

  // An artifact version must match package.json unless an explicit expected version
  // is provided, as required for internally generated prerelease versions.
  await writeManifest({ ...manifest, version: "0.3.0" });

  await assert.rejects(verifyArtifact(project, {}), /identity/);

  assert.deepEqual(await verifyArtifact(project, { BUILD_SOURCEVERSION: "abc" }, "0.3.0"), {
    ...manifest,
    version: "0.3.0"
  });

  await assert.rejects(verifyArtifact(project, {}, "0.4.0"), /identity/);

  // Reject inconsistent archive sizes independently of the integrity identifier.
  await writeManifest({ ...manifest, size: 1 });
  await assert.rejects(verifyArtifact(project, {}), /integrity mismatch/);

  // Modify the archive without changing its length to exercise SHA-512 verification.
  await writeManifest(manifest);
  await writeFile(archive, Buffer.from("Archive bytes"));

  await assert.rejects(verifyArtifact(project, {}), /integrity mismatch/);

  // A manifest without its corresponding archive is not a valid release artifact.
  await rm(archive);
  await assert.rejects(verifyArtifact(project, {}), { code: "ENOENT" });
});

// Both publication entry points must pass the canonical archive, never the source directory.
test("Publication commands share the exact archive and disable lifecycle scripts", () => {
  for (const tag of ["latest", "dev"]) {
    const args = publishArchiveArgs(tag);
    assert.equal(args[0], "publish");
    assert.equal(args[1], fileURLToPath(new URL("artifacts/npm/package.tgz", root)));
    assert.deepEqual(args.slice(2), ["--tag", tag, "--ignore-scripts"]);
  }
});
