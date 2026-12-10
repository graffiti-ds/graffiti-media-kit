/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Exercises release preparation, build cleanup and compiled and installed test runners
 * against isolated projects with simulated npm subprocesses.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { pkg, releaseFixture, runScript, assertMissing } from "./helpers.mjs";

// Verify the shared library runner's ordinary and coverage modes without real library dependencies.
test("Library runner executes both categories and writes coverage only when requested", async (t) => {
  const root = await releaseFixture(t);
  for (const category of ["unit", "integration"]) {
    const directory = join(root, "tests", category);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "sample.test.mjs"),
      `
      import { test } from 'node:test';
      test('${category} marker', () => {});
    `
    );
  }

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;

  const normal = runScript(root, "test/library.mjs", [], env);
  assert.equal(normal.status, 0, normal.stderr);
  assert.match(normal.stdout, /unit marker/);
  assert.match(normal.stdout, /integration marker/);
  const report = join(root, "artifacts/reports/coverage/report.txt");
  await assertMissing(report);

  const coverage = runScript(root, "test/library.mjs", ["--coverage"], env);
  assert.equal(coverage.status, 0, coverage.stderr);
  assert.match(await readFile(report, "utf8"), /unit marker/);
  assert.match(await readFile(report, "utf8"), /integration marker/);
  assert.notEqual(runScript(root, "test/library.mjs", ["--unknown"], env).status, 0);

  // An empty category must fail the complete run, even if the other category has tests.
  await rm(join(root, "tests/integration/sample.test.mjs"));
  const empty = runScript(root, "test/library.mjs", [], env);
  assert.notEqual(empty.status, 0);
  assert.match(empty.stderr, /No test files found/);
  assert.doesNotMatch(empty.stdout, /unit marker/);
});

// Build-specific cleanup must invalidate compilation and publication output while
// preserving diagnostic reports. Full cleanup must remove all generated artifacts.
test("Build cleanup invalidates release artifacts but retains reports", async (t) => {
  const root = await releaseFixture(t);

  const result = runScript(root, "build/clean.mjs", ["--build"]);

  assert.equal(result.status, 0, result.stderr);

  for (const path of ["dist", "artifacts/npm", "artifacts/playground"]) await assertMissing(join(root, path));

  assert.ok((await stat(join(root, "artifacts/reports/browser/report.txt"))).isFile());

  const clean = runScript(root, "build/clean.mjs");

  assert.equal(clean.status, 0, clean.stderr);
  await assertMissing(join(root, "artifacts"));
});

// A failed quality gate must invalidate both publishable outputs, even when
// compilation and earlier verification steps completed successfully.
test("Failed release preparation removes both publishable outputs", async (t) => {
  const root = await releaseFixture(t);
  const fakeNpm = join(root, "npm.mjs");

  // Simulate npm commands, record their execution order and fail the release tests.
  await writeFile(
    fakeNpm,
    `
    import { appendFile } from 'node:fs/promises';
    const command = process.argv[3];
    await appendFile('commands', command + '\\n');
    if (command === 'test:release') process.exit(1);
  `
  );

  const result = runScript(root, "release/prepare.mjs", [], { ...process.env, npm_execpath: fakeNpm });

  assert.notEqual(result.status, 0);

  // Package verification must not run after an earlier verification step fails.
  assert.equal(
    await readFile(join(root, "commands"), "utf8"),
    "build\ntypecheck:playground\nwhitespace:check\ntest:compiled\ntest:release\n"
  );

  await assertMissing(join(root, "artifacts/npm"));
  await assertMissing(join(root, "artifacts/playground"));

  // Diagnostic reports remain available for investigating the failed preparation.
  assert.ok((await stat(join(root, "artifacts/reports/browser/report.txt"))).isFile());
});

// Exercise both normal and coverage-enabled verification. Each quality gate must
// compile once and execute every required test category exactly once.
for (const coverage of [false, true]) {
  test(`Verification runs each category once (${coverage ? "with coverage" : "without coverage"})`, async (t) => {
    const root = await releaseFixture(t);
    const fakeNpm = join(root, "npm.mjs");

    const expected = [
      "build",
      "typecheck:playground",
      "whitespace:check",
      coverage ? "test:compiled -- --coverage" : "test:compiled",
      "test:release",
      "test:package"
    ];

    // Simulate successful npm commands and produce representative compilation
    // and package output without invoking the real compiler or package manager.
    await writeFile(
      fakeNpm,
      `
      import assert from 'node:assert/strict';
      import { appendFile, mkdir, rm, writeFile } from 'node:fs/promises';
      const [action, command, ...args] = process.argv.slice(2);
      assert.equal(action, 'run');
      const invocation = [command, ...args].join(' ');
      assert.ok(${JSON.stringify(expected)}.includes(invocation));
      await appendFile('commands', invocation + '\\n');
      if (command === 'build') {
        await rm('artifacts/playground', { recursive: true, force: true });
        await rm('artifacts/npm', { recursive: true, force: true });
        await writeFile('dist/index.js', 'verified build');
      }
      if (command === 'test:package') {
        await mkdir('artifacts/npm', { recursive: true });
        await writeFile('artifacts/npm/package.tgz', 'verified archive');
      }
    `
    );

    // Create the static resources required by the actual playground assembly script.
    await mkdir(join(root, "playground", "scripts"), { recursive: true });

    for (const name of ["index.html", "style.css"]) {
      await writeFile(join(root, "playground", name), name);
    }

    await writeFile(join(root, "playground/scripts/main.js"), "main");

    const env = { ...process.env, npm_execpath: fakeNpm };
    const args = coverage ? ["--coverage"] : [];
    const expectedLog = expected.join("\n") + "\n";

    // The local quality gate prepares the archive but does not assemble a website.
    const check = runScript(root, "release/prepare.mjs", ["--check-only", ...args], env);

    assert.equal(check.status, 0, check.stderr);
    assert.equal(await readFile(join(root, "commands"), "utf8"), expectedLog);
    assert.ok((await stat(join(root, "artifacts/npm/package.tgz"))).isFile());

    await assertMissing(join(root, "artifacts/playground"));
    await rm(join(root, "commands"));

    // Full release preparation must reuse the verified compilation output and
    // assemble a GitHub Pages-compatible playground without another build.
    const result = runScript(root, "release/prepare.mjs", args, env);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(join(root, "commands"), "utf8"), expectedLog);
    assert.equal(await readFile(join(root, "artifacts/playground/dist/index.js"), "utf8"), "verified build");
    assert.ok((await stat(join(root, "artifacts/playground/.nojekyll"))).isFile());

    // A later assembly error must invalidate the archive as well, even after verification succeeds.
    await rm(join(root, "commands"));
    await rm(join(root, "playground/style.css"));

    const failed = runScript(root, "release/prepare.mjs", args, env);

    assert.notEqual(failed.status, 0);
    assert.equal(await readFile(join(root, "commands"), "utf8"), expectedLog);

    await assertMissing(join(root, "artifacts/npm"));
    await assertMissing(join(root, "artifacts/playground"));
  });
}

// Installed-package verification must operate exclusively on the verified archive.
// It must execute the consumer and unit tests without source output or development dependencies.
test("Installed package verification stages only archive files and cleans the consumer", async (t) => {
  const root = await releaseFixture(t);
  const bytes = Buffer.from("archive bytes");

  // Prepare an archive and matching release manifest for integrity verification.
  await writeFile(join(root, "package.json"), JSON.stringify(pkg));
  await writeFile(join(root, "artifacts/npm/package.tgz"), bytes);

  await writeFile(
    join(root, "artifacts/npm/manifest.json"),
    JSON.stringify({
      ...pkg,
      commit: null,
      size: bytes.length,
      integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`
    })
  );

  for (const directory of ["tests/fixtures/consumer", "tests/unit/audio", "tests/helpers", "tests/integration"]) {
    await mkdir(join(root, directory), { recursive: true });
  }

  // Verify that the independent consumer can resolve the installed npm package
  // through its public package name.
  await writeFile(
    join(root, "tests/fixtures/consumer/consumer.mjs"),
    `
    import assert from 'node:assert/strict';
    import value from '${pkg.name}';
    assert.equal(value, 'installed');
  `
  );

  // Verify that existing unit tests execute against the staged package output
  // rather than the original project's dist directory.
  await writeFile(
    join(root, "tests/unit/installed.test.mjs"),
    `
    import assert from 'node:assert/strict';
    import { test } from 'node:test';
    import value from '../../dist/index.js';
    test('installed output', () => assert.equal(value, 'installed'));
  `
  );

  await writeFile(
    join(root, "tests/unit/audio/nested.test.mjs"),
    `
    import assert from 'node:assert/strict';
    import { test } from 'node:test';
    import value from '../../../dist/index.js';
    test('nested installed output', () => assert.equal(value, 'installed'));
  `
  );
  await writeFile(join(root, "tests/unit/audio/helper.mjs"), "throw new Error('Unexpected helper execution');");

  // Integration tests belong to the source quality gate, not the installed consumer.
  await writeFile(
    join(root, "tests/integration/unused.test.mjs"),
    `
    import { test } from 'node:test';
    import assert from 'node:assert/strict';
    test('source integration test', () => assert.fail('Unexpected integration test'));
  `
  );

  const marker = join(root, "consumer-path");
  const fakeNpm = join(root, "npm.mjs");

  // Simulate installation of the exact verified tarball. Validate all required
  // npm arguments, record the temporary consumer directory and create a minimal
  // installed package with a recognizable export.
  await writeFile(
    fakeNpm,
    `
    import assert from 'node:assert/strict';
    import { mkdir, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    assert.deepEqual(process.argv.slice(2), ['install', '--offline', '--engine-strict', '--ignore-scripts',
      '--no-audit', '--no-fund', '--no-package-lock', ${JSON.stringify(join(root, "artifacts/npm/package.tgz"))}]);
    await writeFile(${JSON.stringify(marker)}, process.cwd());
    const target = join('node_modules', '${pkg.name}');
    await mkdir(join(target, 'dist'), { recursive: true });
    await writeFile(join(target, 'package.json'), JSON.stringify({ type: 'module', exports: './dist/index.js' }));
    await writeFile(join(target, 'dist/index.js'), "export default 'installed';");
  `
  );

  const env = { ...process.env, npm_execpath: fakeNpm };

  // Remove inherited CI revision metadata and Node.js test-runner context so the
  // subprocess behaves like an independent local verification environment.
  for (const key of ["GITHUB_SHA", "GITHUB_ACTIONS", "BUILD_SOURCEVERSION", "TF_BUILD", "NODE_TEST_CONTEXT"])
    delete env[key];

  const result = runScript(root, "test/installed.mjs", [], env);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Installed .* verified/);
  assert.match(result.stdout, /ok \d+ - installed output/);
  assert.match(result.stdout, /ok \d+ - nested installed output/);

  // Confirm preservation of the original build output
  // and removal of the temporary consumer after successful verification.
  assert.equal(await readFile(join(root, "dist/index.js"), "utf8"), "old output");

  await assertMissing(await readFile(marker, "utf8"));

  // Compatibility mode runs only the selected runtime suites against the installed output.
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
  for (const name of compatibilitySuites) {
    const path = join(root, "tests/unit", name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(
      path,
      `
      import assert from 'node:assert/strict';
      import { test } from 'node:test';
      import value from '../../../dist/index.js';
      test(${JSON.stringify(name)}, () => assert.equal(value, 'installed'));
    `
    );
  }

  const compatibility = runScript(root, "test/installed.mjs", ["--compatibility"], env);
  assert.equal(compatibility.status, 0, compatibility.stderr);
  assert.match(compatibility.stdout, /Running compatibility installed suite/);
  for (const name of compatibilitySuites) assert.ok(compatibility.stdout.includes(` - ${name}`));
  assert.doesNotMatch(compatibility.stdout, /nested installed output| - installed output|source integration test/);
  await assertMissing(await readFile(marker, "utf8"));

  // The full mode must remain available, including both selected and unselected tests.
  const full = runScript(root, "test/installed.mjs", [], env);
  assert.equal(full.status, 0, full.stderr);
  assert.match(full.stdout, /Running full installed suite/);
  assert.match(full.stdout, /nested installed output/);
  for (const name of compatibilitySuites) assert.ok(full.stdout.includes(` - ${name}`));
  await assertMissing(await readFile(marker, "utf8"));

  // Missing selected suites and invalid options must fail, not silently skip coverage.
  await rm(join(root, "tests/unit", compatibilitySuites[0]));
  const missing = runScript(root, "test/installed.mjs", ["--compatibility"], env);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Missing installed compatibility suites/);
  await assertMissing(await readFile(marker, "utf8"));
  await rm(marker);
  const invalid = runScript(root, "test/installed.mjs", ["--unknown"], env);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Usage:/);
  await assertMissing(marker);

  // Simulate a failed installation to ensure temporary consumer cleanup also
  // occurs when verification terminates before executing any library tests.
  await writeFile(
    fakeNpm,
    `import { writeFile } from 'node:fs/promises';
    await writeFile(${JSON.stringify(marker)}, process.cwd()); process.exit(1);`
  );

  assert.notEqual(runScript(root, "test/installed.mjs", [], env).status, 0);

  await assertMissing(await readFile(marker, "utf8"));
});
