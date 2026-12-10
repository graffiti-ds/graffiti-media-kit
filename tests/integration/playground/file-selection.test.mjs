/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Exercises the assembled playground file acquisition actions with simulated native selection.
 * Verifies that picker invocation stays within the initiating interaction and that cancellation is
 * handled without a spurious failure.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { startFixture } from "./helpers/application.mjs";
import { until } from "./helpers/async.mjs";

test("Native and separate attachment actions preserve synchronous acquisition and cancellation", async (t) => {
  const fixture = await startFixture(t);
  const { $, inputs } = fixture;

  try {
    // File selection must open synchronously to preserve browser user activation.
    $("attachments").click();
    assert.equal(inputs.at(-1).opened, true, "picker opens synchronously");
    assert.equal(inputs.at(-1).accept, "");
    assert.equal(inputs.at(-1).capture, "");
    assert.equal($("file-strategy").disabled, true);
    inputs.at(-1).select([new File(["secret"], "private-file.txt")]);
    await until(() => $("file-output").textContent.includes("private-file.txt"));
    assert.equal($("file-strategy").disabled, false);

    // Separate acquisition actions are explicitly opt-in and retain their original semantics.
    $("file-strategy").value = "separate";
    $("file-strategy").dispatchEvent(new Event("change"));
    assert.equal($("attachments").hidden, true);
    for (const id of ["files", "media", "native-photo", "capture-preference"]) assert.equal($(id).hidden, false);
    $("media").click();
    assert.equal(inputs.at(-1).accept, "image/*,video/*");
    inputs.at(-1).dispatchEvent(new Event("cancel"));
    await until(() => $("file-output").textContent === "Selection cancelled.");
    $("native-photo").click();
    assert.equal(inputs.at(-1).capture, "environment");
    inputs.at(-1).dispatchEvent(new Event("cancel"));
    await until(() => !$("file-strategy").disabled);
    $("file-strategy").value = "native";
    $("file-strategy").dispatchEvent(new Event("change"));
    assert.equal($("attachments").hidden, false);
    assert.equal($("native-photo").hidden, true);
  } finally {
    await fixture.cleanup();
  }
});
