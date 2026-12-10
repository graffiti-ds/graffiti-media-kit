/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Executes the unit and integration tests against the compiled library using the native
 * Node.js test runner.
 *
 * Optional coverage collection measures the generated library code and writes a persistent
 * coverage report for local analysis and CI environments.
 */

import { root, isMain } from "../shared/project.mjs";
import { mkdir, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { discoverTests } from "./discover.mjs";

// Do not execute the test suite when this module is imported.
if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);

  // Accept only the optional coverage flag and reject unsupported or duplicate arguments.
  if (args.length > 1 || args.some((arg) => arg !== "--coverage")) {
    throw new Error("Usage: npm test -- [--coverage] or npm run test:compiled -- [--coverage]");
  }

  const options = [];

  if (args.includes("--coverage")) {
    const directory = new URL("artifacts/reports/coverage/", root);

    // Remove previous coverage reports to prevent stale results from being mistaken for
    // the output of the current test execution.
    await rm(directory, { recursive: true, force: true });
    await mkdir(directory, { recursive: true });

    // Restrict coverage measurement to the compiled library files. Write the test results
    // and coverage summary to both the terminal and a persistent text report using a
    // single test execution.
    options.push(
      "--experimental-test-coverage",
      "--test-coverage-include=dist/**/*.js",
      "--test-reporter=spec",
      "--test-reporter-destination=stdout",
      "--test-reporter=spec",
      "--test-reporter-destination=artifacts/reports/coverage/report.txt"
    );
  }

  // Execute both test suites in a separate process using the current Node.js runtime.
  // Discover nested suites explicitly, using the same rules as installed-package verification.
  const unitTests = await discoverTests(fileURLToPath(new URL("tests/unit/", root)));
  const integrationTests = await discoverTests(fileURLToPath(new URL("tests/integration/", root)));
  const result = spawnSync(process.execPath, ["--test", ...options, ...unitTests, ...integrationTests], {
    cwd: root,
    stdio: "inherit"
  });

  // Propagate subprocess startup errors and preserve the test runner's exit status.
  // A process terminated without an exit status is treated as a failed test execution.
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
