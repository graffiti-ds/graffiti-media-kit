/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Integration tests for static playground assembly and local HTTP serving.
 *
 * Verifies module resolution, repository-relative deployment, HTTP content types
 * and isolation of deployed assets from project source files.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const source = new URL("../../../", import.meta.url);

let root;
let deployed;

// Prepare an isolated project copy without modifying the original build artifacts.
test.before(async () => {
  root = pathToFileURL((await mkdtemp(join(tmpdir(), "media-kit-playground-"))) + "/");
  deployed = new URL("artifacts/playground/", root);

  for (const directory of ["scripts", "playground", "dist"]) {
    await cp(new URL(`${directory}/`, source), new URL(`${directory}/`, root), { recursive: true });
  }

  execFileSync(process.execPath, [fileURLToPath(new URL("scripts/playground/build.mjs", root))], { cwd: root });
});

test.after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

/** Enumerates every playground script using portable, repository-relative URL paths. */
async function modulePaths(directory = "playground/scripts/") {
  const paths = [];
  for (const entry of await readdir(new URL(directory, root), { withFileTypes: true })) {
    const path = `${directory}${entry.name}`;
    if (entry.isDirectory()) paths.push(...(await modulePaths(`${path}/`)));
    else if (entry.isFile() && entry.name.endsWith(".js")) paths.push(path);
  }
  return paths.sort();
}

test("Static playground copies every module and resolves imports at a repository subpath", async () => {
  const html = await readFile(new URL("index.html", deployed), "utf8");
  const base = new URL("https://example.invalid/graffiti-media-kit/");
  const visited = new Set();

  // Recursively verify that referenced assets and module imports resolve within the deployment.
  async function visit(url) {
    assert.ok(url.href.startsWith(base.href), `External or root-relative asset: ${url}`);

    // Avoid revisiting shared dependencies or following circular imports indefinitely.
    if (visited.has(url.href)) return;
    visited.add(url.href);

    const path = new URL(url.href.slice(base.href.length), deployed);
    const content = await readFile(path, "utf8");

    if (url.pathname.endsWith(".js")) {
      for (const match of content.matchAll(/(?:\bfrom\s+|\bimport\s+)["']([^"']+)["']/g)) {
        assert.ok(match[1].startsWith("./") || match[1].startsWith("../"), `Non-relative import: ${match[1]}`);
        await visit(new URL(match[1], url));
      }
    }
  }

  // Use scripts and stylesheets referenced by the deployed HTML as entry points.
  for (const match of html.matchAll(/(?:<script[^>]+src|<link[^>]+href)="([^"]+)"/g))
    await visit(new URL(match[1], base));

  // Ensure every playground script and the library entry point are reachable.
  for (const path of await modulePaths()) {
    assert.ok(visited.has(new URL(path, base).href), `Unreachable module: ${path}`);
    assert.deepEqual(await readFile(new URL(path, deployed)), await readFile(new URL(path, root)));
  }

  assert.ok(visited.has(new URL("dist/index.js", base).href));

  // Compile-time contracts are not deployed to the browser.
  await assert.rejects(stat(new URL("playground/types.d.ts", deployed)), { code: "ENOENT" });
  await assert.rejects(stat(new URL("dist/index.d.ts", deployed)), { code: "ENOENT" });

  // GitHub Pages must serve the static output without Jekyll processing.
  assert.ok((await stat(new URL(".nojekyll", deployed))).isFile());
});

// Exercise the real CLI at both deployment paths, with the same asset and HTTP contracts.
for (const basePath of ["/", "/graffiti-media-kit/"]) {
  test(`Playground CLI serves the exact static site under ${basePath}`, { timeout: 10000 }, async (t) => {
    const env = { ...process.env, PORT: "0" };
    delete env.PLAYGROUND_BASE_PATH;
    if (basePath !== "/") env.PLAYGROUND_BASE_PATH = basePath;
    const child = spawn(process.execPath, ["scripts/playground/serve.mjs"], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });

    // Terminate the server even when an assertion fails.
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await once(child, "exit");
      }
    });

    // Wait for the operating system-assigned port and verify the announced mount path.
    const base = await new Promise((resolve, reject) => {
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/Playground: (http:\/\/127\.0\.0\.1:\d+\/[^\s]*)\r?\n/);
        if (match) resolve(new URL(match[1]));
      });
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`Server exited: ${code}`)));
    });
    assert.equal(base.pathname, basePath);

    for (const path of ["", ...(await modulePaths()), "playground/style.css", "dist/index.js"]) {
      const response = await fetch(new URL(path, base));
      assert.equal(response.status, 200);
      const mime = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
      assert.ok(response.headers.get("content-type").startsWith(mime));
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.ok(bytes.length > 0);
      assert.deepEqual(bytes, await readFile(new URL(path || "index.html", deployed)));
    }

    // Reject project files, missing assets and paths outside the deployment prefix.
    assert.equal((await fetch(new URL("package.json", base))).status, 404);
    assert.equal((await fetch(new URL("missing.js", base))).status, 404);
    if (basePath !== "/") assert.equal((await fetch(new URL("../package.json", base))).status, 404);
  });
}

test("Playground rebuild removes obsolete assets and preserves the single stylesheet", async () => {
  const scripts = new URL("playground/scripts/", deployed);
  await mkdir(scripts, { recursive: true });
  const obsolete = new URL("obsolete.js", scripts);
  await writeFile(obsolete, "export {};\n");

  execFileSync(process.execPath, [fileURLToPath(new URL("scripts/playground/build.mjs", root))], { cwd: root });

  await assert.rejects(stat(obsolete), { code: "ENOENT" });
  const entries = await readdir(scripts, { withFileTypes: true });
  assert.deepEqual(
    entries.filter((entry) => entry.isFile()).map((entry) => entry.name),
    ["main.js"]
  );
  const assets = await readdir(new URL("playground/", deployed), { withFileTypes: true });
  assert.deepEqual(
    assets.filter((entry) => entry.isFile()).map((entry) => entry.name),
    ["style.css"]
  );
  assert.deepEqual(
    await readFile(new URL("playground/style.css", deployed)),
    await readFile(new URL("playground/style.css", root))
  );
});
