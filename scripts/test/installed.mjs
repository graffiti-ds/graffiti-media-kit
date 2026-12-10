/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Verifies the generated npm package archive in an isolated consumer environment.
 *
 * Unlike tests executed against the local build output, this script tests the actual
 * distribution files installed from the verified release archive. This ensures that
 * the published package works without the project's development dependencies.
 *
 * By default, executes all unit tests. The --compatibility option selects existing suites
 * that exercise Node.js runtime primitives and representative public controller operations.
 * The canonical quality gate still executes every unit and integration test.
 */

import { root, archive } from "../shared/project.mjs";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyArtifact } from "../package/artifact.mjs";
import { installConsumer, runConsumerSmoke } from "../shared/consumer.mjs";
import { discoverTests } from "./discover.mjs";

// Keep the full local verification available; CI explicitly opts into the smaller suite.
const args = process.argv.slice(2);
if (args.length > 1 || args.some((arg) => arg !== "--compatibility")) {
  throw new Error("Usage: npm run test:installed -- [--compatibility]");
}
const compatibility = args.includes("--compatibility");

// Reuse existing tests rather than maintaining a second implementation of runtime contracts.
// These cover typed arrays, Blob, file inputs and transfers, EventTarget, AbortSignal, timers,
// internationalized speech policy, SSR and controller lifecycle across the four media domains.
const compatibilitySuites = [
  "audio/audio-level.test.mjs",
  "audio/audio-recording.test.mjs",
  "files/file-selection.test.mjs",
  "files/file-transfer.test.mjs",
  "shared/capabilities.test.mjs",
  "shared/configuration.test.mjs",
  "shared/controller-infrastructure.test.mjs",
  "shared/runtime-diagnostics.test.mjs",
  "speech/speech-policy.test.mjs"
];

// Verify the release archive and its integrity metadata before installing the package.
const manifest = await verifyArtifact(root);

// Create an isolated consumer directory outside the project tree.
const temp = await mkdtemp(join(tmpdir(), "media-kit-installed-"));

try {
  // Enforce the package's declared Node.js engine requirements during installation.
  await installConsumer(temp, archive, { engineStrict: true });

  // Verify that the installed package can be imported and used through its public API.
  await runConsumerSmoke(temp);

  // Unit tests resolve dist relative to their location under tests/unit. Copy the installed
  // distribution files into the expected directory structure so the suite can run against
  // the actual package contents without accessing the original build output.
  await cp(join(temp, "node_modules", ...manifest.name.split("/"), "dist"), join(temp, "dist"), { recursive: true });

  // Stage only the unit tests and their shared helpers, leaving the source tree and release
  // archive untouched.
  await cp(new URL("tests/unit/", root), join(temp, "tests", "unit"), { recursive: true });
  await cp(new URL("tests/helpers/", root), join(temp, "tests", "helpers"), { recursive: true });

  // Discover the full suite or execute the explicit compatibility selection. A missing selected
  // file fails the run rather than silently reducing coverage after a test reorganization.
  const unitDirectory = join(temp, "tests", "unit");
  const discovered = await discoverTests(unitDirectory);
  const tests = compatibility ? compatibilitySuites.map((name) => join(unitDirectory, name)) : discovered;
  const missing = tests.filter((name) => !discovered.includes(name));
  if (missing.length) throw new Error(`Missing installed compatibility suites: ${missing.join(", ")}`);
  console.log(`Running ${compatibility ? "compatibility" : "full"} installed suite (${tests.length} files)`);

  // Execute the tests in a separate process using the current Node.js runtime and the
  // isolated consumer as the working directory. Select TAP explicitly so the release
  // tests can verify individual results independently of Node.js reporter defaults.
  execFileSync(process.execPath, ["--test", "--test-reporter=tap", ...tests], {
    cwd: temp,
    stdio: "inherit"
  });

  console.log(`Installed ${manifest.name}@${manifest.version} verified on Node.js ${process.version}`);
} finally {
  // Remove the temporary consumer directory regardless of the verification result.
  await rm(temp, { recursive: true, force: true });
}
