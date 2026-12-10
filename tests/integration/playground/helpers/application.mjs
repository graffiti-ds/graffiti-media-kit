/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Shared fixture for independent playground integration tests using deterministic browser
 * API doubles. Each test file initializes the application in its own Node test process.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { browser, Input, delay } from "../../../helpers/browser.mjs";
import { until } from "./async.mjs";
import { elementsWithIds } from "./markup.mjs";

/**
 * Minimal DOM element stand-in supporting the properties and operations used by the playground.
 * Does not simulate browser rendering, physical hardware or operating system dialogs.
 */
class Element extends EventTarget {
  children = [];
  value = "";
  textContent = "";
  checked = false;
  disabled = false;
  hidden = false;
  width = 640;
  height = 80;
  readyState = 2;

  append(...children) {
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.children = children;
  }

  get options() {
    return this.children;
  }

  removeAttribute(name) {
    delete this[name];
  }

  remove() {}

  click() {
    if (!this.disabled) this.dispatchEvent(new Event("click"));
  }

  async play() {}

  pause() {}

  load() {}

  getContext() {
    return { clearRect() {}, fillRect() {} };
  }
}

/**
 * Starts the assembled playground with deterministic browser doubles and element IDs derived from
 * the actual HTML.
 *
 * @param {import("node:test").TestContext} t - Test owning the browser mocks and fixture.
 */
export async function startFixture(t) {
  // Derive element identifiers from the actual HTML to detect missing playground controls.
  const html = await readFile(new URL("../../../../playground/index.html", import.meta.url), "utf8");
  const elements = new Map(elementsWithIds(html).map(({ id }) => [id, new Element()]));

  const $ = (id) => {
    assert.ok(elements.has(id), `Missing HTML element: ${id}`);
    return elements.get(id);
  };

  // Reproduce initial form values that would normally be established by the browser.
  for (const [id, value] of Object.entries({
    "photo-method": "auto",
    "live-facing": "environment",
    facing: "environment",
    "file-strategy": "native",
    duration: "60",
    size: "10",
    lang: "en-US",
    policy: "local-only",
    "speech-restarts": "0",
    "speech-restart-delay": "250",
    "diagnostic-filter": "all"
  }))
    $(id).value = value;

  // Reading this unrelated selector identifies a global control synchronization pass.
  let controlReads = 0;
  let strategy = $("file-strategy").value;
  Object.defineProperty($("file-strategy"), "value", {
    get() {
      controlReads++;
      return strategy;
    },
    set(value) {
      strategy = value;
    }
  });

  $("continuous").checked = true;
  $("interim").checked = true;

  const inputs = [];
  const body = new Element();
  const window = new EventTarget();

  // Install native API doubles before importing the playground entry point.
  const { devices } = browser(t, {
    window,
    document: Object.assign(new EventTarget(), {
      visibilityState: "visible",
      getElementById: $,
      body,
      createElement(tag) {
        if (tag === "input") {
          const input = new Input();
          inputs.push(input);
          return input;
        }

        return new Element();
      }
    }),
    Option: class {
      constructor(text, value) {
        this.text = text;
        this.value = value;
      }
    },
    requestAnimationFrame: (callback) => setTimeout(callback, 0),
    getComputedStyle: () => ({ color: "black" })
  });

  await import("../../../../playground/scripts/main.js");

  return {
    $,
    devices,
    inputs,
    get controlReads() {
      return controlReads;
    },
    async cleanup() {
      window.dispatchEvent(new Event("pagehide"));
      await until(() => !$("cleanup").disabled);
      await delay(10);
    }
  };
}
