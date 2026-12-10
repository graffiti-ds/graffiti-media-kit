/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Tests passive device and track inspection. */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../../../dist/index.js";
import { browser } from "../../helpers/browser.mjs";

test("Device inspection distinguishes browser support, track capabilities, constraints and settings", (t) => {
  const { devices } = browser(t);

  devices.getSupportedConstraints = () => ({ width: true, height: true });

  assert.deepEqual(api.getSupportedMediaConstraints(), { width: true, height: true });

  const track = {
    getSettings: () => ({ width: 640 }),
    getCapabilities: () => ({ width: { min: 320, max: 1920 } }),
    getConstraints: () => ({ width: { ideal: 1280 } })
  };

  assert.deepEqual(api.getMediaTrackInfo(track), {
    settings: { width: 640 },
    capabilities: { width: { min: 320, max: 1920 } },
    constraints: { width: { ideal: 1280 } }
  });

  // Missing optional track inspection methods must not prevent passive inspection.
  assert.deepEqual(api.getMediaTrackInfo({}), {});
  assert.equal(devices.getUserMedia.mock.callCount(), 0);
});
