/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Verifies an installed npm package from the perspective of an independent consumer.
 *
 * Byte comparisons establish that the packaged distribution matches the build output.
 * Separate Node.js processes exercise the public API, check import side effects and compile
 * consumer fixtures using the installed declarations rather than source-tree aliases. A browser
 * bundle also verifies that unused media modules can be eliminated by tree shaking.
 */

import assert from "node:assert/strict";
import { readFile, copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { root } from "../shared/project.mjs";
import { installConsumer, runConsumerSmoke } from "../shared/consumer.mjs";

/** Resolves the project compiler independently of the temporary consumer directory. */
const require = createRequire(import.meta.url);

/**
 * Installs the exact archive and checks its contents, runtime API and import side effects.
 *
 * The caller provides and owns the temporary directory. The staged TypeScript fixtures
 * remain available for the subsequent declaration check in the same consumer.
 *
 * @param {string} temp - Existing isolated consumer directory.
 * @param {{tarball: string, names: string[]}} contents - Archive path and verified file list.
 * @param {{pkg: object, sourceFiles: string[], buildFiles: string[]}} metadata -
 *   Expected package metadata and file inventory.
 * @param {string[]} exports - Sorted names of the expected runtime exports.
 * @returns {Promise<void>} Resolves when installation and runtime checks succeed.
 * @throws {Error} If the installed files differ or a consumer check fails.
 */
export async function verifyConsumer(temp, { tarball, names }, { pkg, sourceFiles, buildFiles }, exports) {
  await installConsumer(temp, tarball);

  // Compare the installed distribution to the exact compiled source used by the static playground.
  const installed = join(temp, "node_modules", ...pkg.name.split("/"));
  const installedManifest = JSON.parse(await readFile(join(installed, "package.json"), "utf8"));
  assert.equal(installedManifest.name, pkg.name);
  assert.equal(installedManifest.version, pkg.version);
  assert.deepEqual(installedManifest.exports, pkg.exports);
  for (const name of names.filter(
    (name) => name.startsWith("dist/") || sourceFiles.includes(name) || buildFiles.includes(name)
  )) {
    assert.deepEqual(
      await readFile(join(installed, name)),
      await readFile(new URL(name, root)),
      `Installed file differs: ${name}`
    );
  }

  /*
   * Verify JavaScript compatibility
   *
   * Create and execute a minimal JavaScript application that imports the installed package and
   * checks SSR safety.
   *
   * This confirms that the installed package can be resolved and used successfully in an
   * independent Node.js application.
   */

  const fixtures = new URL("tests/fixtures/consumer/", root);
  for (const name of ["consumer.ts", "tsconfig.node.json", "tsconfig.browser.json"]) {
    await copyFile(new URL(name, fixtures), join(temp, name));
  }

  await runConsumerSmoke(temp);

  // Check import side effects in a fresh process, without invoking any exported operation.
  await writeFile(
    join(temp, "side-effects.mjs"),
    `
    import assert from 'node:assert/strict';
    // Initialize Node's lazy HTTP globals without making a network request.
    await (await fetch('data:,')).text();
    await import('data:text/javascript,export {}');
    Object.getOwnPropertyDescriptors(globalThis);
    const before = Object.getOwnPropertyDescriptors(globalThis);

    const api = await import('${pkg.name}');
    const after = Object.getOwnPropertyDescriptors(globalThis);
    assert.deepEqual(Object.keys(api).sort(), ${JSON.stringify(exports)});

    // Compare descriptor fields by identity, not the contents of native runtime objects.
    // Include symbol keys and report only the changed property instead of dumping globalThis.
    for (const key of new Set([...Reflect.ownKeys(before), ...Reflect.ownKeys(after)])) {
      assert.ok(Object.hasOwn(before, key), 'Import added global: ' + String(key));
      assert.ok(Object.hasOwn(after, key), 'Import removed global: ' + String(key));
      for (const field of ['value', 'get', 'set', 'writable', 'enumerable', 'configurable']) {
        assert.ok(Object.is(before[key][field], after[key][field]),
          'Import changed global: ' + String(key) + ' (' + field + ')');
      }
    }
  `
  );
  execFileSync(process.execPath, [join(temp, "side-effects.mjs")], { cwd: temp });
}

/**
 * Checks the installed declarations with NodeNext and Bundler module resolution.
 *
 * Uses the fixtures previously staged by verifyConsumer. An explicit compiler override can
 * be supplied through MEDIA_KIT_TEST_TSC; otherwise the project compiler is resolved locally.
 *
 * @param {string} temp - Consumer directory containing the installed archive and fixtures.
 * @returns {void}
 * @throws {Error} If compiler resolution or either consumer type check fails.
 */
export function verifyDeclarations(temp) {
  const compiler = process.env.MEDIA_KIT_TEST_TSC || require.resolve("typescript/bin/tsc");

  /*
   * Type-check the consumer application using strict TypeScript settings and Node.js-compatible
   * module resolution.
   *
   * No JavaScript files are generated. The consumer project does not install any
   * additional dependencies, ensuring that the library's public declarations can be used
   * independently.
   */

  for (const config of ["tsconfig.node.json", "tsconfig.browser.json"]) {
    execFileSync(process.execPath, [compiler, "-p", config], { cwd: temp, stdio: "inherit" });
  }
}

/**
 * Bundles an independent consumer and verifies that unused media modules are eliminated.
 *
 * Only audioFileExtension is imported. The browser-targeted bundle must contain the selected
 * format utility without retaining unrelated media modules. Executing the resulting bundle
 * also confirms that the retained utility still behaves correctly.
 *
 * @param {string} temp - Existing consumer directory containing the installed package.
 * @param {{name: string}} pkg - Package identity used by the consumer import.
 * @returns {Promise<void>} Resolves after bundle inspection and execution succeed.
 * @throws {Error} If bundling, module elimination or bundle execution fails.
 */
export async function verifyTreeShaking(temp, pkg) {
  // Bundle a real consumer of the installed archive, not a source-tree alias.
  const { build } = await import("esbuild");
  const bundled = await build({
    stdin: {
      contents: `import { audioFileExtension } from '${pkg.name}'; if (audioFileExtension('audio/mp4') !== 'm4a') throw Error('bundle failed');`,
      resolveDir: temp
    },
    platform: "browser",
    format: "esm",
    bundle: true,
    minify: true,
    treeShaking: true,
    metafile: true,
    write: false,
    absWorkingDir: temp
  });
  // A referenced input may contribute zero bytes after optimization; count only retained code.
  const inputs = Object.values(bundled.metafile.outputs)
    .flatMap((output) => Object.entries(output.inputs))
    .filter(([, info]) => info.bytesInOutput > 0)
    .map(([name]) => name.replaceAll("\\", "/"));
  assert.ok(
    inputs.some((name) => name.endsWith("/dist/audio/audio-format.js")),
    "Expected selected function in bundle"
  );
  assert.ok(
    !inputs.some(
      (name) =>
        /\/dist\/(?:camera|speech|files|devices)\//.test(name) ||
        name.endsWith("/dist/shared/capabilities.js") ||
        /\/audio-(?:recorder|encoder|recording|level(?:-monitor)?|waveform|context|clock|runtime|activation|graph)\.js$/.test(
          name
        )
    ),
    "Unused capabilities retained by bundler"
  );
  await writeFile(join(temp, "bundle.mjs"), bundled.outputFiles[0].text);
  execFileSync(process.execPath, [join(temp, "bundle.mjs")], { cwd: temp });
  console.log(`Tree shaking verified: ${bundled.outputFiles[0].contents.length} bundled bytes.`);
}
