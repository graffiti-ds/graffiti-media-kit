/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Checks the typed DOM registry and static accessibility contracts: section navigation, accessible
 * control names and theme-token contrast. These source-level checks complement browser layout
 * tests rather than replace them.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { elementsWithIds } from "./helpers/markup.mjs";

const html = await readFile(new URL("../../../playground/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../../../playground/style.css", import.meta.url), "utf8");

test("Static ID extraction ignores comments and similarly named attributes", () => {
  const sample = `<!-- <div id="comment"> -->
    <div data-id="not-an-id" title='id="also-not-an-id"'>
    <BUTTON data-id="other" id = 'real' title="a > b"></BUTTON>
    <input id=plain><span id="real"></span>`;
  assert.deepEqual(
    elementsWithIds(sample).map(({ tag, id }) => [tag, id]),
    [
      ["button", "real"],
      ["input", "plain"],
      ["span", "real"]
    ]
  );
});

// Keep the compile-time DOM contract synchronized with the actual native HTML.
test("Playground DOM type contract matches the HTML identifiers and element kinds", async () => {
  const root = new URL("../../../", import.meta.url);
  const declarations = await readFile(new URL("playground/types.d.ts", root), "utf8");
  const types = {
    a: "HTMLAnchorElement",
    audio: "HTMLAudioElement",
    button: "HTMLButtonElement",
    canvas: "HTMLCanvasElement",
    img: "HTMLImageElement",
    input: "HTMLInputElement",
    meter: "HTMLMeterElement",
    select: "HTMLSelectElement",
    textarea: "HTMLTextAreaElement",
    video: "HTMLVideoElement",
    progress: "HTMLProgressElement",
    form: "HTMLFormElement"
  };
  const elements = elementsWithIds(html);
  assert.ok(elements.length > 0, "HTML must declare element IDs");
  assert.ok(
    elements.every(({ id }) => id),
    "HTML IDs must not be empty"
  );
  const expected = Object.fromEntries(elements.map(({ tag, id }) => [id, types[tag] ?? "HTMLElement"]));
  const block = declarations.match(/export interface PlaygroundElements \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(block, "Missing PlaygroundElements interface");
  // TypeScript permits both quoted and ordinary identifier properties. Reject unknown declaration
  // shapes rather than silently dropping a property from the comparison.
  const entries = block
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*)):\s*(\w+);$/.exec(line);
      assert.ok(match, `Unsupported DOM declaration: ${line}`);
      return [match[1] ?? match[2] ?? match[3], match[4]];
    });
  const actual = Object.fromEntries(entries);
  assert.equal(Object.keys(actual).length, entries.length, "DOM declaration IDs must be unique");
  assert.equal(Object.keys(expected).length, elements.length, "HTML IDs must be unique");
  assert.deepEqual(actual, expected);
});

test("Playground section navigation follows document order and has focusable targets", () => {
  const nav = html.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)[1];
  const targets = [...nav.matchAll(/href="#([^"]+)"/g)].map(([, id]) => id);
  assert.ok(targets.length > 0);
  assert.equal(new Set(targets).size, targets.length);
  const headings = elementsWithIds(html).filter(({ tag, id }) => tag === "h2" && targets.includes(id));
  assert.deepEqual(
    headings.map(({ id }) => id),
    targets
  );
  for (const { markup } of headings) assert.match(markup, /\btabindex="-1"/);
});

test("Playground form controls and media results have accessible names", () => {
  const labels = new Set([...html.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)].map(([, id]) => id));
  for (const { tag: kind, id, markup: tag } of elementsWithIds(html)) {
    if (!["input", "select", "textarea", "meter"].includes(kind)) continue;
    // Native checkboxes are implicitly labelled by their wrapping label.
    if (/\btype="checkbox"/.test(tag)) {
      assert.ok(
        [...html.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g)].some(
          ([, body]) => body.includes(tag) && body.replace(/<[^>]*>/g, "").trim()
        ),
        id
      );
    } else assert.ok(labels.has(id), id);
  }
  assert.match(html, /<audio\b[^>]*\baria-label="[^"]+"/);
  assert.match(html, /<ol\b[^>]*\brole="list"[^>]*\btabindex="0"[^>]*\baria-label="[^"]+"/);
});

/** Relative luminance of an sRGB hex color. */
function luminance(hex) {
  const value = hex.length === 4 ? [...hex.slice(1)].map((channel) => channel.repeat(2)).join("") : hex.slice(1);
  const channels = value
    .match(/../g)
    .map((channel) => parseInt(channel, 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

/**
 * Calculates the contrast ratio of two sRGB colors, independent of foreground/background order.
 *
 * @param {string} a - First hexadecimal color.
 * @param {string} b - Second hexadecimal color.
 * @returns {number} Ratio of lighter to darker relative luminance, with the standard offset.
 */
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test("Playground theme tokens provide sufficient control and text contrast in both schemes", () => {
  const roots = [...css.matchAll(/:root\s*\{([^}]+)\}/g)];
  assert.equal(roots.length, 2);
  const tokens = (block) =>
    Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[\da-f]+);/gi)].map(([, name, value]) => [name, value]));
  const light = tokens(roots[0][1]);
  const dark = { ...light, ...tokens(roots[1][1]) };
  for (const theme of [light, dark]) {
    for (const surface of [theme.bg, theme.surface]) {
      for (const name of ["text", "muted", "focus"]) assert.ok(contrast(theme[name], surface) >= 4.5, name);
      assert.ok(contrast(theme["control-border"], surface) >= 3, "control boundary");
    }
    assert.ok(contrast(theme.primary, theme["primary-text"]) >= 4.5, "primary action text");
  }
});
