/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Assembles a standalone, relocatable playground from the compiled library and its static
 * resources. The generated site can be served locally or deployed to GitHub Pages without
 * requiring a separate build process or additional runtime dependencies.
 *
 * The playground uses the same compiled distribution as the npm package, ensuring that
 * browser tests exercise the actual library output intended for publication.
 *
 * Existing playground artifacts are removed before assembly. If any operation fails,
 * incomplete output is removed to prevent accidental deployment of a partially built site.
 */

import { root, playgroundDirectory as site } from "../shared/project.mjs";
import { copyFile, cp, mkdir, rm, stat, writeFile } from "node:fs/promises";

/** Destination directory for playground-specific stylesheets and JavaScript modules. */
const assets = new URL("playground/", site);

// Invalidate the previous playground to prevent obsolete files from surviving a new build.
await rm(site, { recursive: true, force: true });

try {
  // Ensure that the library has been compiled before assembling the playground.
  await stat(new URL("dist/index.js", root));

  // Create the destination directory structure, including missing parent directories.
  await mkdir(assets, { recursive: true });

  // Copy the HTML entry point and playground-specific resources while preserving
  // their relative paths for deployment under arbitrary URL prefixes.
  await copyFile(new URL("playground/index.html", root), new URL("index.html", site));
  await copyFile(new URL("playground/style.css", root), new URL("style.css", assets));
  await cp(new URL("playground/scripts/", root), new URL("scripts/", assets), { recursive: true });

  // Reuse the compiled library distribution, excluding TypeScript declaration files
  // because they are not required for execution in the browser.
  await cp(new URL("dist/", root), new URL("dist/", site), {
    recursive: true,
    filter: (source) => !source.endsWith(".d.ts")
  });

  // Disable Jekyll processing on GitHub Pages so the static site is deployed as generated.
  await writeFile(new URL(".nojekyll", site), "");
} catch (error) {
  // Remove incomplete deployment artifacts and propagate the original build failure.
  await rm(site, { recursive: true, force: true });
  throw error;
}

console.log("Playground built in artifacts/playground/");
