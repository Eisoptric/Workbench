// When things happened, in words, and scores and axes in digits that line up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { scoreCell } from "../src/domain/research.ts";
import { axisTicks } from "../src/domain/training-series.ts";
import { fullMoment, shortMoment, timeOfDay } from "../src/domain/when.ts";

const now = new Date(2026, 11, 22, 12, 0, 0);
const at = new Date(2026, 11, 21, 23, 5, 9).getTime();

test("a moment is short in a list, and whole where one is looked at", () => {
  const short = shortMoment(at, "zh-Hant", now);
  assert.match(short, /12月21日/);
  assert.match(short, /11:05/);
  assert.doesNotMatch(short, /2026|:09/, "neither this year nor the seconds");
  assert.match(fullMoment(at, "zh-Hant"), /2026.*11:05:09/);
  assert.match(timeOfDay(at, "zh-Hant"), /11:05:09/);
  assert.doesNotMatch(timeOfDay(at, "zh-Hant"), /2026/);
});

test("a moment of another year says which", () => {
  assert.match(shortMoment(new Date(2025, 11, 21, 23, 5).getTime(), "zh-Hant", now), /2025/);
});

test("a moment that is not one reads as nothing, not as Invalid Date", () => {
  for (const nothing of [undefined, null, "", "not a date"]) for (const words of [shortMoment, fullMoment, timeOfDay]) assert.equal(words(nothing, "en"), "");
});

test("scores in a column keep as many decimals as each other, and a small one keeps its digits", () => {
  assert.deepEqual([1, 0.65, -0.2126, 0, 12.34567].map(scoreCell), ["1.000", "0.650", "-0.213", "0.000", "12.346"]);
  assert.equal(scoreCell(0.0029216), "0.002922");
  assert.deepEqual([null, undefined].map(scoreCell), ["—", "—"]);
});

test("an axis has round numbers that take in everything on it", () => {
  assert.deepEqual(axisTicks(0.58, 4.67), [0, 2, 4, 6]);
  assert.deepEqual(axisTicks(0, 1), [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(axisTicks(0, 4000, 5), [0, 1000, 2000, 3000, 4000]);
  assert.deepEqual(axisTicks(-0.21, 0.34), [-0.4, -0.2, 0, 0.2, 0.4]);
  assert.deepEqual(axisTicks(0.1, 0.7), [0, 0.2, 0.4, 0.6, 0.8], "without 0.6000000000000001");
});

test("a flat curve still gets an axis with room for it", () => {
  for (const flat of [0, 0.5, -3, 1e-6]) {
    const ticks = axisTicks(flat, flat);
    assert.ok(ticks.length >= 2 && ticks[0] <= flat && ticks.at(-1) >= flat, String(ticks));
  }
});
