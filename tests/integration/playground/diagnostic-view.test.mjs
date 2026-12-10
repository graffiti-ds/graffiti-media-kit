/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Tests batched rendering and local export of sanitized diagnostic reports. */

import test from "node:test";
import assert from "node:assert/strict";
import { setupDiagnostics } from "../../../playground/scripts/diagnostics/diagnostic-view.js";
import { browser } from "../../helpers/browser.mjs";

/** Minimal synchronous DOM double for isolated view tests. */
class Element {
  children = [];
  listeners = new Map();
  textContent = "";
  value = "";
  renders = 0;

  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
    this.renders++;
  }
  addEventListener(type, handler) {
    this.listeners.set(type, handler);
  }
  dispatch(type) {
    this.listeners.get(type)?.();
  }
  remove() {
    this.removed = true;
  }
}

function fixture(t) {
  const elements = new Map(
    [
      "diagnostic-filter",
      "diagnostic-count",
      "diagnostic-events",
      "diagnostic-clear",
      "diagnostic-status",
      "diagnostic-export"
    ].map((id) => [id, new Element()])
  );
  const $ = (id) => elements.get(id);
  $("diagnostic-filter").value = "all";

  const frames = [];
  const links = [];
  const body = new Element();
  let downloadError;
  const create = t.mock.method(URL, "createObjectURL", () => "blob:diagnostic-report");
  const revoke = t.mock.method(URL, "revokeObjectURL", () => {});

  browser(t, {
    document: {
      body,
      createElement(tag) {
        const element = new Element();
        if (tag === "a") {
          element.click = t.mock.fn(() => {
            if (downloadError) throw downloadError;
          });
          links.push(element);
        }
        return element;
      }
    },
    requestAnimationFrame(callback) {
      frames.push(callback);
      // Zero is a valid handle and must not be mistaken for an unscheduled frame.
      return 0;
    }
  });

  const log = setupDiagnostics($);
  return {
    $,
    frames,
    log,
    links,
    create,
    revoke,
    body,
    failDownload: (error) => {
      downloadError = error;
    }
  };
}

const labels = (list) => list.children.map((li) => li.children[1].children[0].textContent);

test("Diagnostic view batches changes and filters newest-first without altering history", (t) => {
  const { $, frames, log } = fixture(t);
  const list = $("diagnostic-events");
  assert.equal(list.renders, 1);
  log.add("files", "received", { count: 2, source: "Clipboard" });
  log.add("camera", "state", { state: "active" });
  log.add("files", "cancelled");
  assert.equal(frames.length, 1);
  assert.equal(list.renders, 1);
  frames.shift()();
  assert.equal(list.renders, 2);
  assert.deepEqual(labels(list), ["files · cancelled", "camera · state", "files · received"]);
  assert.equal(list.children[0].children[1].children.length, 1);
  assert.equal(list.children[2].children[1].children[1].textContent, "source: Clipboard · count: 2");

  const snapshot = log.snapshot();
  $("diagnostic-filter").value = "files";
  $("diagnostic-filter").dispatch("change");
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(labels(list), ["files · cancelled", "files · received"]);
  assert.equal($("diagnostic-count").textContent, "2 shown · 3 retained");
  assert.deepEqual(log.snapshot(), snapshot);
});

test("Diagnostic export includes unfiltered sanitized history and releases its temporary URL", async (t) => {
  const { $, log, links, create, revoke, body } = fixture(t);
  log.add("files", "received", { count: 1, source: "Clipboard", fileName: "PRIVATE" });
  log.add("camera", "state", { state: "active" });
  $("diagnostic-filter").value = "camera";
  $("diagnostic-export").dispatch("click");
  const blob = create.mock.calls[0].arguments[0];
  assert.equal(blob.type, "application/json");
  const text = await blob.text();
  assert.deepEqual(JSON.parse(text), log.snapshot());
  assert.ok(text.endsWith("\n"));
  assert.ok(!text.includes("PRIVATE"));
  assert.equal(links[0].download, "media-kit-diagnostics.json");
  assert.equal(body.children[0], links[0]);
  assert.equal(links[0].click.mock.callCount(), 1);
  assert.equal(links[0].removed, true);
  assert.deepEqual(revoke.mock.calls[0].arguments, ["blob:diagnostic-report"]);
  assert.equal($("diagnostic-status").textContent, "Diagnostic report prepared for download.");
});

test("Diagnostic view clears bounded history but preserves environment snapshots", (t) => {
  const { $, frames, log } = fixture(t);
  log.capabilities({ browser: true });
  log.permissions("granted", "prompt");
  for (let i = 0; i < 201; i++) log.add("camera", "state", { state: "active" });
  frames.shift()();
  assert.equal($("diagnostic-count").textContent, "200 shown · 200 retained · 3 older events omitted");
  $("diagnostic-clear").dispatch("click");
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal($("diagnostic-count").textContent, "0 shown · 0 retained");
  assert.equal($("diagnostic-status").textContent, "Event history cleared.");
  assert.equal(log.snapshot().capabilities.browser, true);
  assert.deepEqual(log.snapshot().permissions, { camera: "granted", microphone: "prompt" });
});

test("Diagnostic export cleans its temporary resources when native download fails", (t) => {
  const { $, links, revoke, failDownload } = fixture(t);
  const error = new Error("Download failed");
  failDownload(error);
  assert.throws(() => $("diagnostic-export").dispatch("click"), error);
  assert.equal(links[0].removed, true);
  assert.deepEqual(revoke.mock.calls[0].arguments, ["blob:diagnostic-report"]);
  assert.equal($("diagnostic-status").textContent, "");
});
