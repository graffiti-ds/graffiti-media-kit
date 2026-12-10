/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests native file selection, media capture hints, cancellation and reusable file inputs.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { browser, Input } from "../../helpers/browser.mjs";
import {
  getFileSelectionActions,
  selectAttachments,
  selectFiles,
  selectMedia,
  capturePhoto,
  configureFileInput,
  bindFileInput
} from "../../../dist/index.js";

test("Picker opens synchronously, returns files, removes owned input", async (t) => {
  const { inputs } = browser(t);
  const result = selectFiles({ accept: ".pdf", multiple: true });
  const input = inputs[0];

  // Open the picker synchronously to preserve native user activation.
  assert.equal(input.opened, true);
  assert.equal(input.accept, ".pdf");
  assert.equal(input.multiple, true);

  const file = new File(["x"], "a.pdf");

  input.select([file]);

  assert.deepEqual(await result, [file]);
  assert.equal(input.removed, true);

  // A subsequent selection must create an independent temporary input.
  const repeat = selectFiles();
  inputs[1].select([file]);

  assert.deepEqual(await repeat, [file]);
});

test("Media filters, facing hint, cancellation and repeated selection", async (t) => {
  const { inputs } = browser(t);

  const media = selectMedia({ kind: "video", multiple: true });

  assert.equal(inputs[0].accept, "video/*");

  inputs[0].dispatchEvent(new Event("cancel"));

  assert.deepEqual(await media, []);

  // Photo capture requests a single image with the preferred camera facing direction.
  const photo = capturePhoto({ facing: "user" });

  assert.equal(inputs[1].capture, "user");
  assert.equal(inputs[1].accept, "image/*");
  assert.equal(inputs[1].multiple, false);

  inputs[1].dispatchEvent(new Event("cancel"));

  assert.equal(await photo, null);

  // Programmatic cancellation must also remove the temporary input.
  const abort = new AbortController();
  const pending = selectFiles({ signal: abort.signal });

  abort.abort();

  assert.deepEqual(await pending, []);
  assert.equal(inputs[2].removed, true);
});

test("Missing activation is an error, not cancellation", async (t) => {
  browser(t);

  navigator.userActivation.isActive = false;

  await assert.rejects(selectFiles(), { code: "invalid-state" });
});

test("Borrowed input is reset but not removed", () => {
  const input = new Input();

  configureFileInput(input, { kind: "image" });

  const selections = [];
  const off = bindFileInput(input, (files) => selections.push(files));
  const file = new File(["a"], "x.png");

  // Resetting the input allows the same file to be selected again.
  input.value = "file";
  input.select([file]);

  assert.equal(input.value, "");

  input.select([file]);

  // Unbinding removes the listener without removing the caller-owned input.
  off();
  input.select([file]);

  assert.equal(selections.length, 2);
  assert.equal(input.removed, undefined);
});

test("Native attachment action is the default presentation policy", () => {
  const actions = getFileSelectionActions();
  assert.deepEqual(actions, ["attachments"]);
  assert.equal(Object.isFrozen(actions), true);
  assert.deepEqual(getFileSelectionActions("native"), actions);
  assert.deepEqual(getFileSelectionActions("separate"), ["files", "media", "camera"]);
  assert.equal(Object.isFrozen(getFileSelectionActions("separate")), true);
  assert.throws(() => getFileSelectionActions("other"), { code: "invalid-options" });
});

test("Native attachment selection opens one unrestricted input synchronously", async (t) => {
  const { inputs, devices } = browser(t);
  const pending = selectAttachments();
  assert.equal(inputs.length, 1);
  const [input] = inputs;
  assert.equal(input.opened, true);
  assert.equal(input.accept, "");
  assert.equal(input.capture, "");
  assert.equal(input.multiple, false);
  assert.equal(devices.getUserMedia.mock.callCount(), 0);
  const file = new File(["x"], "photo.jpg", { type: "image/jpeg" });
  input.select([file]);
  assert.deepEqual(await pending, [file]);
  assert.equal(input.removed, true);
});

test("Native attachments preserve filters and multiple selection without capture hints", async (t) => {
  const { inputs } = browser(t);
  const pending = selectAttachments({ accept: "image/*,.pdf", multiple: true, kind: "video", capture: "user" });
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].accept, "image/*,.pdf");
  assert.equal(inputs[0].capture, "");
  assert.equal(inputs[0].multiple, true);
  const files = [new File(["x"], "a.pdf"), new File(["y"], "b.jpg")];
  inputs[0].select(files);
  assert.deepEqual(await pending, files);
  assert.equal(inputs[0].removed, true);
});

test("Native attachments share cancellation and activation safeguards", async (t) => {
  const { inputs } = browser(t);
  const abort = new AbortController();
  abort.abort();
  assert.deepEqual(await selectAttachments({ signal: abort.signal }), []);
  assert.equal(inputs.length, 0);
  const pending = selectAttachments();
  inputs[0].dispatchEvent(new Event("cancel"));
  assert.deepEqual(await pending, []);
  assert.equal(inputs[0].removed, true);
  const current = new AbortController();
  const cancelled = selectAttachments({ signal: current.signal });
  current.abort();
  assert.deepEqual(await cancelled, []);
  assert.equal(inputs[1].removed, true);
  navigator.userActivation.isActive = false;
  await assert.rejects(selectAttachments(), { code: "invalid-state" });
  assert.equal(inputs.length, 2);
});
