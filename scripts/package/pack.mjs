/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Coordinates package verification and stages the verified npm archive for publication.
 *
 * The archive is created once and all consumer checks use that exact archive. Only after
 * verification succeeds are the archive and its revision and integrity metadata exposed in
 * the canonical release directory. Temporary directories are owned by this script.
 */

import { mkdtemp, rm, mkdir, copyFile, writeFile, rename } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { root, isMain, npmDirectory } from "../shared/project.mjs";
import { npm, getPackedPackage } from "../shared/npm.mjs";
import { verifyMetadata, verifyExports, verifyContents } from "./verify-package.mjs";
import { verifyConsumer, verifyDeclarations, verifyTreeShaking } from "./verify-consumer.mjs";

/**
 * Builds and verifies the exact npm archive before exposing it as a release artifact.
 *
 * A valid invocation invalidates any previously verified archive. Metadata, exports, archive
 * contents, consumer compatibility, declarations and tree shaking are checked in order.
 *
 * @param {string[]} args - Command-line arguments; no options are supported.
 * @returns {Promise<void>} Resolves after the verified archive and manifest are staged.
 * @throws {Error} If arguments, packing, verification or artifact staging fail.
 */
async function main(args) {
  // Invalid invocations must not destroy an existing verified artifact.
  if (args.length) throw new Error("Usage: npm run test:package (no options)");

  const outputDirectory = fileURLToPath(npmDirectory);
  const artifacts = fileURLToPath(new URL("artifacts/", root));
  await rm(outputDirectory, { recursive: true, force: true });

  const metadata = await verifyMetadata();
  const { pkg } = metadata;
  const exports = await verifyExports();
  const temp = await mkdtemp(join(tmpdir(), "graffiti-package-"));
  let staging;

  try {
    // Disable lifecycle scripts so packing uses the already compiled distribution.
    const packed = getPackedPackage(
      JSON.parse(npm(["pack", "--json", "--ignore-scripts", "--pack-destination", temp])),
      pkg.name
    );
    const contents = await verifyContents(packed, temp, metadata);
    const { tarball, names, packedSize, integrity } = contents;

    await verifyConsumer(temp, contents, metadata, exports);
    verifyDeclarations(temp);
    await verifyTreeShaking(temp, pkg);

    // Stage the exact verified tarball and manifest together, then expose them atomically.
    // Prefer the revision supplied by CI; local runs fall back to the Git checkout.
    let commit = process.env.GITHUB_SHA ?? process.env.BUILD_SOURCEVERSION;
    if (!commit) {
      const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
      commit = git.status === 0 ? git.stdout.trim() : null;
    }
    await mkdir(artifacts, { recursive: true });
    staging = await mkdtemp(join(artifacts, ".npm-"));
    await copyFile(tarball, join(staging, "package.tgz"));
    await writeFile(
      join(staging, "manifest.json"),
      JSON.stringify({ name: pkg.name, version: pkg.version, commit, integrity, size: packedSize }, null, 2) + "\n"
    );
    await rename(staging, outputDirectory);
    staging = undefined;
    console.log(
      `Package verified: ${exports.length} named runtime exports, ${names.length} packed files, ${packedSize} compressed bytes.`
    );
  } finally {
    // Remove the consumer and any staging directory that was not promoted.
    await rm(temp, { recursive: true, force: true });
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) await main(process.argv.slice(2));
