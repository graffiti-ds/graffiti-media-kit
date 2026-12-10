/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/** Extracts exact element IDs from the playground's static HTML source. */

/**
 * Returns opening tags with an explicit id attribute in document order. This lightweight source
 * scanner is intended for the controlled playground markup, not arbitrary HTML or script text.
 * Quoted attribute values and comments are consumed as units to avoid false ID matches.
 *
 * @param {string} html - Static playground HTML.
 * @returns {{ tag: string, id: string, markup: string }[]} Elements with explicit IDs.
 */
export function elementsWithIds(html) {
  const elements = [];
  const tags = /<!--[\s\S]*?-->|<([a-z][a-z0-9-]*)(?=\s|\/?>)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  for (const [markup, tag, attributes] of html.matchAll(tags)) {
    if (!tag) continue;
    const tokens = /([^\s=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    for (const [, name, double, single, bare] of attributes.matchAll(tokens)) {
      if (name.toLowerCase() === "id") {
        elements.push({ tag: tag.toLowerCase(), id: double ?? single ?? bare ?? "", markup });
      }
    }
  }
  return elements;
}
