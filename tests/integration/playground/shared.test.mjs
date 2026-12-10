/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Tests shared playground presentation utilities independently of application startup, including
 * optional numeric input, error formatting, filtered track information and required DOM lookup.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { browser } from "../../helpers/browser.mjs";
import { optionalNumber } from "../../../playground/scripts/shared/form-values.js";
import { errorText } from "../../../playground/scripts/shared/error-text.js";
import { showTrackInfo, audioKeys, cameraKeys } from "../../../playground/scripts/shared/track-info.js";

test("Optional numeric fields preserve zero, fractions and invalid values", () => {
  assert.equal(optionalNumber(""), undefined);
  assert.equal(optionalNumber("0"), 0);
  assert.equal(optionalNumber("0.75"), 0.75);
  assert.equal(optionalNumber("-1"), -1);
  assert.ok(Number.isNaN(optionalNumber("invalid")));
  assert.equal(optionalNumber("Infinity"), Infinity);
});

test("Shared error presentation preserves typed codes and fallback messages", () => {
  assert.equal(errorText({ code: "permission-denied", message: "Denied" }), "permission-denied: Denied");
  assert.equal(errorText(new Error("Failure")), "unexpected: Failure");
  assert.equal(errorText("Failure"), "unexpected: Failure");
  assert.equal(errorText(null), "unexpected: null");
});

test("Track presentation retains only permitted settings and capabilities", (t) => {
  const output = { textContent: "" };
  browser(t, { document: { getElementById: () => output } });
  const track = {
    getSettings: () => ({
      deviceId: "private-device",
      groupId: "private-group",
      width: 640,
      echoCancellation: false,
      sampleRate: 0,
      frameRate: undefined
    }),
    getCapabilities: () => ({
      label: "private-label",
      width: { min: 320, max: 1280 },
      echoCancellation: [false, true],
      sampleRate: undefined
    }),
    getConstraints: () => ({ deviceId: "private-constraint" })
  };
  showTrackInfo("settings", track, cameraKeys);
  assert.equal(output.textContent, 'Settings: {"width":640}\nCapabilities: {"width":{"min":320,"max":1280}}');
  showTrackInfo("settings", track, audioKeys);
  assert.equal(
    output.textContent,
    'Settings: {"sampleRate":0,"echoCancellation":false}\nCapabilities: {"echoCancellation":[false,true]}'
  );
});

test("Track presentation handles missing tracks and inspection failures", (t) => {
  const output = { textContent: "" };
  browser(t, { document: { getElementById: () => output } });
  showTrackInfo("settings", undefined, cameraKeys);
  assert.equal(output.textContent, "No active track settings.");
  showTrackInfo("settings", {}, cameraKeys);
  assert.equal(output.textContent, "Settings: {}\nCapabilities: {}");
  showTrackInfo(
    "settings",
    {
      getSettings() {
        throw new Error("Inspection failed");
      }
    },
    cameraKeys
  );
  assert.match(output.textContent, /^unexpected: .*Inspection failed/);
});

test("DOM lookup reports missing required elements immediately", async (t) => {
  const { $ } = await import("../../../playground/scripts/shared/dom.js");
  const element = { textContent: "ready" };
  browser(t, { document: { getElementById: (id) => (id === "status" ? element : null) } });
  assert.equal($("status"), element);
  assert.throws(() => $("missing"), /Missing playground element: missing/);
});
