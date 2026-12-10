/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests recursive suite discovery and deterministic ordering, including rejection of missing or
 * empty suites so a misconfigured test invocation cannot pass silently.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { discoverTests } from "../../scripts/test/discover.mjs";
import { temporaryProject } from "./helpers.mjs";

test("Test discovery includes nested tests, ignores helpers and returns sorted paths", async (t) => {
  const { directory: root } = await temporaryProject(t);

  const nested = join(root, "audio", "runtime");
  await mkdir(nested, { recursive: true });
  await mkdir(join(root, "directory.test.mjs"));

  const tests = [join(root, "z.test.mjs"), join(nested, "clock.test.mjs"), join(root, "a.test.mjs")];
  for (const path of [...tests, join(nested, "helper.mjs"), join(root, "audio.spec.mjs")]) {
    await writeFile(path, "");
  }

  assert.deepEqual(await discoverTests(root), tests.sort());
});

test("Test discovery rejects missing and empty suites rather than silently passing", async (t) => {
  const { directory: root } = await temporaryProject(t);

  await writeFile(join(root, "helper.mjs"), "");
  await assert.rejects(discoverTests(root), /No test files found/);
  await assert.rejects(discoverTests(join(root, "missing")), { code: "ENOENT" });
});

// A linked directory must not introduce tests from outside the suite. A Windows junction avoids
// the elevated privileges that creating a directory symbolic link can require on Windows.
test("Test discovery ignores linked directories and test files", async (t) => {
  const { directory: root } = await temporaryProject(t);
  const { directory: outside } = await temporaryProject(t);
  const local = join(root, "local.test.mjs");
  const external = join(outside, "external.test.mjs");
  await writeFile(local, "");
  await writeFile(external, "");
  await symlink(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  // File symlinks on Windows may require Developer Mode or administrator privileges.
  if (process.platform !== "win32") await symlink(external, join(root, "linked.test.mjs"), "file");

  assert.deepEqual(await discoverTests(root), [local]);
});
