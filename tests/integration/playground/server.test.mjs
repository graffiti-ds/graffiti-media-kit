/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests the playground HTTP server, including resource delivery, mount paths,
 * HTTP semantics and protection against access outside the deployed site.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlaygroundServer } from "../../../scripts/playground/serve.mjs";

/** Creates an isolated static site and starts a server on an available loopback port. */
async function fixture(t, base = "/") {
  const directory = await mkdtemp(join(tmpdir(), "temporal-playground-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const site = join(directory, "site");

  await mkdir(join(site, "dist"), { recursive: true });
  await writeFile(join(site, "index.html"), "<h1>Playground</h1>");
  await writeFile(join(site, "dist", "index.js"), "export const value = 42;");

  // Place a private file outside the public site to detect directory traversal.
  await writeFile(join(directory, "secret.txt"), "private");

  const server = await createPlaygroundServer(site, base);

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  t.after(() => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));

  // Use raw HTTP paths so the client does not normalize encoded traversal before the server sees it.
  const get = (path, method = "GET") =>
    new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port: server.address().port, path, method }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end();
    });

  return { get, site, directory };
}

// Exercise both root deployment and the repository subpath used by GitHub Pages.
for (const base of ["/", "/graffiti-media-kit/"]) {
  test(`Assembled playground serves correct resources under ${base}`, async (t) => {
    const { get } = await fixture(t, base);

    const html = await get(base);
    assert.equal(html.status, 200);
    assert.equal(html.body, "<h1>Playground</h1>");
    assert.match(html.headers["content-type"], /^text\/html/);

    // Query parameters must not interfere with static resource resolution.
    const js = await get(`${base}dist/index.js?cache=off`);
    assert.equal(js.status, 200);
    assert.equal(js.body, "export const value = 42;");
    assert.match(js.headers["content-type"], /^text\/javascript/);
    assert.equal(js.headers["cache-control"], "no-store");
    assert.equal(js.headers["x-content-type-options"], "nosniff");

    // HEAD responses retain resource metadata without transmitting the body.
    const head = await get(`${base}dist/index.js`, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
    assert.equal(Number(head.headers["content-length"]), js.body.length);

    assert.equal((await get(base, "POST")).status, 405);
    assert.equal((await get(`${base}missing`)).status, 404);
    assert.equal((await get(`${base}dist/`)).status, 403);

    // Resources must not be accessible outside the configured mount path.
    if (base !== "/") assert.equal((await get("/dist/index.js")).status, 404);
  });
}

test("Playground rejects traversal, malformed paths and symlinks outside the site", async (t) => {
  const { get, site, directory } = await fixture(t, "/project/");

  // Exercise raw and encoded traversal attempts, including Windows path separators.
  for (const path of [
    "../secret.txt",
    "%2e%2e/secret.txt",
    "..%2fsecret.txt",
    "%2e%2e%5csecret.txt",
    "%00",
    "%5csecret.txt",
    "%2f../secret.txt"
  ]) {
    const response = await get(`/project/${path}`);
    assert.equal(response.status, 403, path);
    assert.ok(!response.body.includes("private"));
  }

  assert.equal((await get("/project/%ZZ")).status, 404);

  // A path inside the site must also be rejected if its symlink target lies outside it.
  try {
    await symlink(join(directory, "secret.txt"), join(site, "escape.txt"), "file");
  } catch (error) {
    // Windows runners may not grant symlink creation privileges.
    if (!["EPERM", "EACCES", "ENOSYS"].includes(error.code)) throw error;
    t.diagnostic("Symlink assertion unavailable on this host");
    return;
  }

  assert.equal((await get("/project/escape.txt")).status, 403);
});

test("Playground rejects invalid mount paths and missing site directories", async () => {
  // Mount path validation must occur before resolving the site directory.
  for (const base of ["relative", "/../", "/./", "/project", "//"]) {
    await assert.rejects(createPlaygroundServer("missing-site", base), /Invalid playground base path/);
  }

  await assert.rejects(createPlaygroundServer("missing-site"), { code: "ENOENT" });
});
