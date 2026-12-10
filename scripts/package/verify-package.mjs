/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Validates the package manifest, compiled public API and npm archive before consumer checks.
 *
 * Metadata and export checks run before packing. Archive verification then checks the required
 * distribution, AGPL source and build inputs, rejects unrelated development files, validates
 * local documentation links and independently calculates the archive's SHA-512 integrity.
 */

import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, resolve, dirname, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { root, readJson } from "../shared/project.mjs";
import { readPackedArchive } from "../shared/npm.mjs";

/**
 * Validates the package manifest, license, lockfile and required build inputs.
 *
 * The source inventory is discovered recursively and normalized to package-relative paths
 * with forward slashes so npm pack verification is independent of the operating system.
 *
 * @param {URL} [project=root] - Project directory containing the manifest and build output.
 * @returns {Promise<{pkg: object, sourceFiles: string[], buildFiles: string[]}>}
 *   Validated metadata and required archive inputs.
 * @throws {Error} If metadata is inconsistent or required files are unavailable.
 */
export async function verifyMetadata(project = root) {
  const pkg = await readJson(new URL("package.json", project));

  assert.equal(pkg.name, "@stuebersystems/graffiti-media-kit");
  assert.match(pkg.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
  assert.equal(pkg.license, "AGPL-3.0-only");
  assert.equal(pkg.type, "module");
  assert.match(
    await readFile(new URL("LICENSE", project), "utf8"),
    /^[ \t]*GNU AFFERO GENERAL PUBLIC LICENSE\r?\n[ \t]*Version 3, 19 November 2007\r?\n/
  );

  // Verify root lockfile identity and include every first-party source file required to rebuild.
  const lock = await readJson(new URL("package-lock.json", project));
  assert.equal(lock.name, pkg.name, "Package and lockfile names differ");
  assert.equal(lock.version, pkg.version, "Package and lockfile versions differ");
  assert.equal(lock.packages[""].name, pkg.name, "Root lockfile package name differs");
  assert.equal(lock.packages[""].version, pkg.version, "Root lockfile package version differs");
  assert.equal(lock.packages[""].license, pkg.license, "Root lockfile license differs");
  const sourceDirectory = new URL("src/", project);
  const sourceFiles = (await readdir(sourceDirectory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map(
      (entry) =>
        `src/${relative(fileURLToPath(sourceDirectory), join(entry.parentPath, entry.name)).replaceAll("\\", "/")}`
    );
  const buildFiles = ["tsconfig.json", "tsconfig.build.json"];
  assert.ok(sourceFiles.includes("src/index.ts"));

  /*
   * Dependency and tree-shaking requirements
   *
   * The library must not introduce runtime dependencies into consuming applications. The sideEffects
   * flag allows bundlers to remove unused modules when optimizing application bundles.
   */

  assert.equal(pkg.sideEffects, false);
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    assert.deepEqual(pkg[field] ?? {}, {}, `MediaKit must have no ${field}.`);
  }
  assert.ok(!pkg.bundleDependencies?.length && !pkg.bundledDependencies?.length);
  assert.equal(pkg.exports["."].import, "./dist/index.js");
  assert.equal(pkg.exports["."].types, "./dist/index.d.ts");
  assert.deepEqual(Object.keys(pkg.exports), ["."]);

  /*
   * Required package files
   *
   * Ensure that the compiled JavaScript entry point, TypeScript declarations, license and README
   * exist and are not empty.
   */

  for (const path of ["dist/index.js", "dist/index.d.ts", "LICENSE", "README.md"]) {
    assert.ok((await stat(new URL(path, project))).size > 0, `missing ${path}`);
  }

  return { pkg, sourceFiles, buildFiles };
}

/**
 * Checks the compiled public API against the expected runtime exports.
 *
 * The compatibility error constructor must remain an alias of MediaError, not an independent
 * class. The returned inventory is reused when checking the installed package.
 *
 * @param {URL} [project=root] - Project directory containing the compiled entry point.
 * @returns {Promise<string[]>} Sorted names of the verified runtime exports.
 * @throws {Error} If the entry point cannot be imported or its public contract differs.
 */
export async function verifyExports(project = root) {
  const api = await import(new URL("dist/index.js", project));

  const publicFunctions = [
    "getMediaCapabilities",
    "getMediaPermission",
    "selectAudioMimeType",
    "configureFileInput",
    "bindFileInput",
    "hasTransferFiles",
    "getTransferFiles",
    "getClipboardFiles",
    "getDroppedFiles",
    "getFileSelectionActions",
    "selectAttachments",
    "selectFiles",
    "selectMedia",
    "capturePhoto",
    "enumerateMediaDevices",
    "observeMediaDevices",
    "deviceConstraints",
    "getSupportedMediaConstraints",
    "getMediaTrackInfo",
    "requestMediaStream",
    "releaseMediaStream",
    "createCameraController",
    "captureVideoFrame",
    "createAudioRecorder",
    "audioFileExtension",
    "createAudioLevelMonitor",
    "probeAudioRuntime",
    "probeMicrophone",
    "probeCamera",
    "probeVideoFrames",
    "measureAudioLevel",
    "createAudioWaveform",
    "measureAudioWaveform",
    "createSpeechRecognizer",
    "getSpeechLanguageAvailability",
    "installSpeechLanguages",
    "MediaError",
    "isMediaCancellation"
  ];
  assert.deepEqual(Object.keys(api).sort(), [...publicFunctions, "AUDIO_MIME_TYPES"].sort(), "public runtime exports");
  for (const name of publicFunctions) {
    assert.equal(typeof api[name], "function", `public export ${name}`);
  }

  return Object.keys(api).sort();
}

/**
 * Validates the packed file list, local document links and tarball integrity.
 *
 * Required files must be present, unexpected development files are rejected and local links
 * in the shipped documentation must resolve to packed files. The archive filename must be
 * local to the packing directory, and its digest must agree with npm's reported integrity.
 *
 * @param {object} packed - Selected package metadata returned by npm pack.
 * @param {string} temp - Directory where npm created the archive.
 * @param {{pkg: object, sourceFiles: string[], buildFiles: string[]}} metadata -
 *   Expected package metadata and inventory.
 * @param {URL} [project=root] - Project directory containing the original documentation.
 * @returns {Promise<{tarball: string, names: string[], packedSize: number, integrity: string}>}
 *   Verified archive details.
 * @throws {Error} If the metadata, inventory, documentation links or archive integrity are invalid.
 */
export async function verifyContents(packed, temp, { pkg, sourceFiles, buildFiles }, project = root) {
  assert.equal(packed.name, pkg.name, "Packed package name differs");
  assert.equal(packed.version, pkg.version, "Packed package version differs");
  assert.ok(Array.isArray(packed.files), "npm pack must report package files");
  const names = packed.files.map((file) => file.path);
  for (const name of [
    "dist/index.js",
    "dist/index.d.ts",
    "LICENSE",
    "README.md",
    "CHANGELOG.md",
    "package.json",
    ...sourceFiles,
    ...buildFiles
  ]) {
    assert.ok(names.includes(name), `Missing packed file: ${name}`);
  }

  /*
   * Development-only files
   *
   * Include the AGPL source and build files, but exclude tests, playground resources and release tooling.
   */

  assert.ok(
    names.every(
      (name) =>
        name.startsWith("dist/") ||
        ["package.json", "README.md", "LICENSE", "CHANGELOG.md", ...sourceFiles, ...buildFiles].includes(name)
    ),
    "Unexpected packed file"
  );

  // Verify local Markdown links and their presence in the consumer package.
  const documents = ["README.md", "CHANGELOG.md"];
  for (const document of documents) {
    assert.ok(names.includes(document), `Missing packed document: ${document}`);
    const markdown = await readFile(new URL(document, project), "utf8");
    // Match the simple inline local links used by these guides; external links and anchors are excluded.
    for (const [, target] of markdown.matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) continue;
      const path = resolve(fileURLToPath(project), dirname(document), decodeURIComponent(target.split("#")[0]));
      const local = relative(fileURLToPath(project), path);
      assert.ok(
        !isAbsolute(local) && local !== ".." && !local.startsWith(`..${sep}`),
        `Link escapes package: ${document}: ${target}`
      );
      assert.ok(names.includes(local.split(sep).join("/")), `Missing packed link: ${document}: ${target}`);
    }
  }
  const archive = await readPackedArchive(temp, packed.filename);
  assert.equal(packed.integrity, archive.integrity, "Archive integrity differs from npm pack metadata");

  return { ...archive, names };
}
