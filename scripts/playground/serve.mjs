/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides a lightweight HTTP server for the assembled static playground without
 * additional runtime dependencies.
 *
 * The server supports deployment under a configurable URL prefix, allowing local
 * development and browser tests to reproduce the GitHub Pages deployment structure.
 *
 * Requests are restricted to files within the playground directory. Path traversal,
 * symbolic links pointing outside the directory and unsupported HTTP methods are rejected.
 *
 * The server is intended exclusively for local development and automated browser testing,
 * not for production hosting.
 *
 * Environment variables:
 *   PORT                  Listening port, defaults to 4173.
 *   PLAYGROUND_BASE_PATH  URL prefix, defaults to "/".
 */

import { createServer } from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve, relative, isAbsolute, sep } from "node:path";
import { isMain, playgroundDirectory } from "../shared/project.mjs";

/** Maps supported file extensions to their HTTP content types. */
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json; charset=utf-8"
};

/**
 * Determines whether a filesystem path is located strictly inside a parent directory.
 *
 * Relative path comparison avoids incorrect prefix matches between neighboring directories
 * with similar names and supports platform-specific path separators.
 *
 * @param {string} parent - Absolute path to the parent directory.
 * @param {string} child - Absolute path to the candidate file or directory.
 * @returns {boolean} Whether the candidate is strictly contained within the parent.
 */
function contains(parent, child) {
  const path = relative(parent, child);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/**
 * Creates an HTTP server for the assembled static playground.
 *
 * The server supports GET and HEAD requests, validates requested paths and resolves
 * symbolic links before serving files. Responses disable caching so development changes
 * and newly assembled playground artifacts are immediately visible.
 *
 * The returned server is not started automatically, allowing callers and automated tests
 * to control the listening address, port and server lifecycle.
 *
 * @param {string | URL} [directory=playgroundDirectory] - Assembled playground directory.
 * @param {string} [base="/"] - Absolute URL prefix ending with a forward slash.
 * @returns {Promise<import("node:http").Server>} Configured HTTP server.
 * @throws {Error} If the base path is invalid or the assembled playground is unavailable.
 */
export async function createPlaygroundServer(directory = playgroundDirectory, base = "/") {
  // Restrict the base path to ordinary URL segments and reject traversal components.
  if (!/^\/(?:[A-Za-z0-9._-]+\/)*$/.test(base) || base.split("/").some((part) => part === "." || part === "..")) {
    throw new Error("Invalid playground base path");
  }

  // Resolve the canonical directory and verify that the playground has been assembled.
  const root = await realpath(directory);
  if (!(await stat(resolve(root, "index.html"))).isFile()) throw new Error("Missing assembled playground index.html");

  return createServer(async (req, res) => {
    try {
      // Static resources support retrieval and metadata requests only.
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { allow: "GET, HEAD" }).end();
        return;
      }

      // Inspect the decoded request path before URL normalization can hide traversal
      // components. Reject encoded separators, Windows paths and control characters
      // where they would produce an unsafe or ambiguous filesystem path.
      const raw = (req.url ?? "/").split("?", 1)[0];
      const pathname = decodeURIComponent(raw);

      if (
        !pathname.startsWith("/") ||
        pathname.startsWith("//") ||
        /[\\\x00-\x1f\x7f]/.test(pathname) ||
        pathname.split("/").some((part) => part === "." || part === "..")
      ) {
        res.writeHead(403).end("Forbidden");
        return;
      }

      // Requests outside the configured deployment prefix do not belong to this site.
      if (!pathname.startsWith(base)) {
        res.writeHead(404).end("Not found");
        return;
      }

      // Remove the deployment prefix and serve index.html for the playground root.
      const file = resolve(root, pathname.slice(base.length) || "index.html");

      // Prevent the requested path from escaping the playground directory.
      if (!contains(root, file)) {
        res.writeHead(403).end("Forbidden");
        return;
      }

      // Resolve symbolic links and verify containment again against the actual filesystem
      // location. Only regular files may be served; directory listings are not supported.
      const actual = await realpath(file);
      if (!contains(root, actual) || !(await stat(actual)).isFile()) {
        res.writeHead(403).end("Forbidden");
        return;
      }

      const content = await readFile(actual);

      // Set an explicit content type, prevent MIME type sniffing and disable caching.
      // HEAD responses provide the same metadata as GET responses without a response body.
      res
        .writeHead(200, {
          "content-type": types[extname(file)] ?? "application/octet-stream",
          "content-length": content.length,
          "x-content-type-options": "nosniff",
          "cache-control": "no-store"
        })
        .end(req.method === "HEAD" ? undefined : content);
    } catch {
      // Return a generic response for malformed paths, missing files and filesystem
      // errors without exposing internal paths or implementation details.
      res.writeHead(404).end("Not found");
    }
  });
}

// Start the server only when this module is executed directly. Importing the module
// remains free of server startup side effects, allowing isolated automated tests.
if (isMain(import.meta.url)) {
  if (process.argv.length !== 2) throw new Error("Usage: node scripts/playground/serve.mjs");

  const base = process.env.PLAYGROUND_BASE_PATH ?? "/";
  const port = Number(process.env.PORT ?? 4173);

  // Port zero allows the operating system to assign an available port dynamically,
  // which is useful when automated tests execute multiple independent servers.
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new RangeError("PORT must be an integer from 0 to 65535");

  const server = await createPlaygroundServer(playgroundDirectory, base);

  // Bind exclusively to the local loopback interface to prevent unintended network access.
  // Report the actual assigned port, including when a dynamic port was requested.
  server.listen(port, "127.0.0.1", () => {
    console.log(`Playground: http://127.0.0.1:${server.address().port}${base}`);
  });
}
