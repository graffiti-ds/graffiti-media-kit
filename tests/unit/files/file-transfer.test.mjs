/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests file extraction from clipboard and drag-and-drop events, including protected
 * transfer data, native file identity and non-mutating event handling.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { getClipboardFiles, getDroppedFiles, getTransferFiles, hasTransferFiles } from "../../../dist/index.js";

// Minimal native transfer data and item doubles.
const transfer = (files = [], items = [], types = []) => ({ files, items, types });
const fileItem = (file) => ({ kind: "file", getAsFile: () => file });
const textItem = { kind: "string", getAsFile: () => assert.fail("Text items must not be read") };
const png = () => new File(["image"], "screenshot.png", { type: "image/png", lastModified: 123 });

test("Missing transfer data is harmless, including in Node.js", () => {
  for (const data of [null, undefined]) {
    assert.deepEqual(getTransferFiles(data), []);
    assert.equal(hasTransferFiles(data), false);
  }

  assert.deepEqual(getClipboardFiles({ clipboardData: null }), []);
  assert.deepEqual(getDroppedFiles({ dataTransfer: null }), []);
});

test("Native FileList takes precedence over equivalent items", () => {
  const file = png();
  const second = new File(["pdf"], "document.pdf", { type: "application/pdf" });

  const data = transfer(
    [file, second],
    [{ kind: "file", getAsFile: () => assert.fail("Items must not be reread") }],
    ["Files"]
  );

  const result = getTransferFiles(data);

  // Preserve native file identity and metadata while returning an independent array.
  assert.deepEqual(result, [file, second]);
  assert.equal(result[0], file);
  assert.equal(result[0].lastModified, 123);
  assert.notEqual(result, data.files);
});

test("Fallback reads file items, skips strings and inaccessible files", () => {
  const file = png();
  const second = new File([], "empty.txt");
  const data = transfer([], [textItem, fileItem(file), fileItem(null), fileItem(second)], ["text/plain", "Files"]);

  const result = getTransferFiles(data);

  assert.deepEqual(result, [file, second]);

  // Empty files are valid and must not be discarded.
  assert.equal(result[1].size, 0);
});

test("Text, HTML and URLs are not converted into files or fetched", () => {
  const data = {
    ...transfer([], [textItem], ["text/plain", "text/html", "text/uri-list"]),
    getData: () => assert.fail("String data must not be read")
  };

  assert.deepEqual(getTransferFiles(data), []);
  assert.equal(hasTransferFiles(data), false);
});

test("File multiplicity and identical metadata are preserved", () => {
  const a = png();
  const b = png();

  assert.notEqual(a, b);

  // Neither identical metadata nor repeated object references trigger deduplication.
  const result = getTransferFiles(transfer([a, b, a]));

  assert.equal(result.length, 3);
  assert.equal(result[0], a);
  assert.equal(result[1], b);
  assert.equal(result[2], a);
});

test("A file snapshot survives transfer data becoming inaccessible", () => {
  const file = png();
  const data = transfer([file]);
  const result = getTransferFiles(data);

  // Simulate native transfer data becoming unavailable after event dispatch.
  data.files.length = 0;

  assert.deepEqual(result, [file]);
});

test("Dragover inspection reads types only when Files is advertised", () => {
  // Native file data may be protected until the actual drop event.
  const data = {
    types: ["Files"],
    get files() {
      assert.fail("Protected files must not be read");
    },
    get items() {
      assert.fail("Items need not be inspected");
    }
  };

  assert.equal(hasTransferFiles(data), true);
});

test("Dragover inspection falls back to item kind without reading file contents", () => {
  const data = {
    types: [],
    items: [{ kind: "file", getAsFile: () => assert.fail("File contents must not be read") }],
    get files() {
      assert.fail("Protected files must not be read");
    }
  };

  assert.equal(hasTransferFiles(data), true);
});

test("Protected or unavailable file data returns an empty snapshot", () => {
  const data = transfer([], [fileItem(null)], ["Files"]);

  // File presence can be detected even when the actual files are inaccessible.
  assert.equal(hasTransferFiles(data), true);
  assert.deepEqual(getTransferFiles(data), []);
});

test("Paste helper does not prevent default or alter the event", () => {
  const file = png();
  const event = new Event("paste", { cancelable: true });

  Object.defineProperty(event, "clipboardData", { value: transfer([file]) });

  assert.deepEqual(getClipboardFiles(event), [file]);
  assert.equal(event.defaultPrevented, false);
});

test("Drop helper does not prevent default or mutate transfer data", () => {
  const file = png();

  // Freeze transfer data to detect unintended mutations.
  const data = Object.freeze({ ...transfer(Object.freeze([file]), [], ["Files"]), dropEffect: "none" });
  const event = new Event("drop", { cancelable: true });

  Object.defineProperty(event, "dataTransfer", { value: data });

  assert.deepEqual(getDroppedFiles(event), [file]);
  assert.equal(event.defaultPrevented, false);
  assert.equal(data.dropEffect, "none");
});

test("Native array-like lists do not require iterable implementations", () => {
  const file = png();

  // Simulate indexed native collections without Symbol.iterator support.
  assert.deepEqual(getTransferFiles({ files: { 0: file, length: 1 }, items: { length: 0 }, types: [] }), [file]);

  const data = { files: { length: 0 }, items: { 0: fileItem(file), length: 1 }, types: [] };

  assert.equal(hasTransferFiles(data), true);
  assert.deepEqual(getTransferFiles(data), [file]);
});
