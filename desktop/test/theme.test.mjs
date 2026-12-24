// The themes' colors: what must hold between them, whatever the palette.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const tokens = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");

/** Every value a token is given, in the order the themes give it (light, then dark). */
const values = (name) => [...tokens.matchAll(new RegExp(`^\\s*--${name}:\\s*([^;]+);`, "gm"))].map((match) => match[1].trim());

test("the highlight under the pointer is a veil in both themes, so it shows on a dialog as on the window", () => {
  // The dark theme's was the solid color of dialogs and menus (--elevated): a row under the pointer there, in Settings'
  // list for one, looked like every other row.
  const hover = values("hover");
  const elevated = values("elevated");
  assert.equal(hover.length, 2);
  assert.equal(elevated.length, 2);
  for (const [index, value] of hover.entries()) {
    const alpha = /^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*(0?\.\d+)\s*\)$/.exec(value)?.[1];
    assert.ok(alpha && Number(alpha) > 0 && Number(alpha) < 0.5, `--hover is ${value}`);
    assert.notEqual(value, elevated[index]);
  }
});

test("the warm-gray themes keep the brand's pigments and readable text on both surfaces", () => {
  const palette = {
    bg: ["#faf9f5", "#262624"], panel: ["#f0eee6", "#1f1e1d"], fg: ["#1f1a14", "#eee6d6"],
    muted: ["#5e5d59", "#a6a39a"], accent: ["#23407a", "#8fa8e0"], ok: ["#2f6b4f", "#6fbf8f"],
    off: ["#a8321f", "#e07a62"], gilt: ["#9c7a2e", "#c9a65a"], line: ["#e3e0d6", "#3a3936"],
  };
  for (const [name, expected] of Object.entries(palette)) assert.deepEqual(values(name), expected);
  const luminance = (hex) => {
    const [r, g, b] = hex.slice(1).match(/../g).map((part) => parseInt(part, 16) / 255)
      .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const theme of [0, 1]) {
    for (const [surface, colors] of [["bg", ["fg", "muted", "accent"]], ["panel", ["fg", "muted", "accent"]], ["accent", ["on-accent"]], ["selected", ["accent"]]]) {
      for (const color of colors) {
        const [a, b] = [surface, color].map((key) => luminance(values(key)[theme])).sort((x, y) => x - y);
        assert.ok((b + 0.05) / (a + 0.05) >= 4.5, theme + " " + color + " on " + surface);
      }
    }
  }
});
