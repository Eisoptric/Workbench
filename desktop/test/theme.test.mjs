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

/** A color as three numbers, laid over another when it is a veil. */
function rgb(value, under) {
  if (value.startsWith("#")) return value.slice(1).match(/../g).map((part) => parseInt(part, 16));
  const [r, g, b, alpha] = value.match(/[\d.]+/g).map(Number);
  return [r, g, b].map((part, index) => part * alpha + under[index] * (1 - alpha));
}

/** How far two colors are apart in lightness, as WCAG counts it. */
function contrast(first, second) {
  const [dark, light] = [first, second]
    .map((color) => color.map((part) => part / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)))
    .map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b)
    .sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

test("the themes keep the brand's pigments", () => {
  const pigments = { fg: ["#1f1a14", "#eee6d6"], accent: ["#23407a", "#8fa8e0"], vermilion: ["#a8321f", "#e07a62"] };
  for (const [name, expected] of Object.entries(pigments)) assert.deepEqual(values(name), expected, name);
});

test("every word can be read on everything it is written on, in both themes", () => {
  const words = ["fg", "muted", "accent", "ok", "wait", "off", "violet"];
  for (const theme of [0, 1]) {
    const color = (name, under) => rgb(values(name)[theme], under);
    const readable = (word, surface, where) => {
      const found = contrast(color(word), surface);
      assert.ok(found >= 4.5, `${["light", "dark"][theme]}: --${word} on ${where} is ${found.toFixed(2)}`);
    };
    // The page, a pane, what floats, the row you are on and a field; and a card on the first three, which is a veil.
    for (const word of words) {
      for (const surface of ["bg", "panel", "elevated", "selected", "card-solid", "input"]) readable(word, color(surface), `--${surface}`);
      for (const surface of ["bg", "panel", "elevated"]) readable(word, color("card", color(surface)), `a card on --${surface}`);
    }
    // The words of a few choices, in their track on any of those, and of the chosen one, raised in it.
    for (const surface of ["bg", "panel", "elevated"])
      for (const ground of [color(surface), color("card", color(surface))]) {
        const track = color("track", ground);
        readable("muted", track, `a track on --${surface}`);
        readable("fg", color("raised", track), `the raised one on --${surface}`);
      }
    // A state's word on its own tint, and the words of a button that is filled.
    for (const [word, tint] of [["accent", "blue-bg"], ["ok", "ok-bg"], ["wait", "wait-bg"], ["off", "off-bg"], ["violet", "violet-bg"], ["fg", "wait-bg"], ["fg", "off-bg"], ["fg", "ok-bg"]]) readable(word, color(tint), `--${tint}`);
    for (const fill of ["accent", "blue-hover"]) readable("on-accent", color(fill), `--${fill}`);
  }
});

test("a chart's colors stand out from the page and from a card", () => {
  for (const theme of [0, 1])
    for (const series of [1, 2, 3, 4, 5, 6])
      for (const surface of ["bg", "card-solid"]) {
        const found = contrast(rgb(values(`series-${series}`)[theme]), rgb(values(surface)[theme]));
        assert.ok(found >= 3, `${["light", "dark"][theme]}: --series-${series} on --${surface} is ${found.toFixed(2)}`);
      }
});
