// What a figure writes beside its data: round values on the axis, and the models by their names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chartOf, distinctNames, estimate, figureTicks, fitNames, meanDot, sharedName, textWidth } from "../src/domain/figure.ts";
import { axisTicks } from "../src/domain/training-series.ts";

const texts = (low, high) => figureTicks(low, high).map((tick) => tick.text);

test("an axis has round values around its data: negative, tiny, and when low and high are the same", () => {
  for (const [low, high] of [[-2.97, 5.69], [-0.9, -0.31], [0, 3e-7], [1.2e-5, 1.9e-5], [0.3, 0.3], [0, 0], [-4, -4], [0, 23456]]) {
    const ticks = axisTicks(low, high);
    assert.ok(ticks.length >= 2 && ticks.length <= 8, `${low} to ${high}: ${ticks}`);
    assert.ok(ticks[0] <= low && ticks.at(-1) >= high, `${low} to ${high}: ${ticks}`);
    // A step is one, two, two and a half or five of something, and every value is as short as its step.
    const step = ticks[1] - ticks[0];
    assert.match(step.toExponential(6), /^(1|2|2\.5|5)\.?0*e/);
    for (const [index, value] of ticks.entries()) {
      assert.ok(String(value).length <= 8, String(value));
      assert.ok(Math.abs(value - ticks[0] - index * step) < step * 1e-6);
    }
  }
});

test("an axis over values that differ by rounding alone has ticks that differ, so the line can be drawn", () => {
  for (const [low, high] of [[0.6931471805599452, 0.6931471805599453], [0.9999999999999999, 1], [-3.0000000000000004, -3], [1e-20, 1.0000000000000002e-20]]) {
    const ticks = axisTicks(low, high);
    assert.equal(new Set(ticks).size, ticks.length, String(ticks));
    assert.ok(ticks.length >= 2 && ticks[0] <= low && ticks.at(-1) >= high, `${low} to ${high}: ${ticks}`);
  }
});

test("a figure draws its lines within its data's range, with one at zero, and does not widen the range", () => {
  assert.deepEqual(texts(-2.97, 5.69), ["−2", "0", "2", "4"]);
  assert.deepEqual(texts(0, 1), ["0", "0.2", "0.4", "0.6", "0.8", "1.0"]);
  assert.deepEqual(texts(-0.3, 0.3), ["−0.2", "0", "0.2"]);
  assert.deepEqual(texts(0, 0), ["0"]);
  assert.deepEqual(texts(0, 1e-7), ["0", "2e−8", "4e−8", "6e−8", "8e−8", "1e−7"]);
  assert.deepEqual(texts(0, 23456), ["0", "5,000", "10,000", "15,000", "20,000"]);
  // The figure's range always reaches zero, so the line at zero is always among them.
  for (const [low, high] of [[-7.1, 0], [-0.0004, 0.002], [0, 12], [-1e6, 3e6], [-0.01, 90]]) {
    const ticks = figureTicks(low, high);
    assert.ok(ticks.some((tick) => tick.value === 0 && tick.text === "0"), `${low} to ${high}`);
    assert.ok(ticks.every((tick) => tick.value >= low && tick.value <= high), `${low} to ${high}`);
  }
});

test("what the models' names begin with is said once, in whole words, and each keeps some of its own", () => {
  assert.deepEqual(sharedName(["pythia-160m @ 1000", "pythia-160m @ 5000", "pythia-160m @ 143000"]), { shared: "pythia-160m", own: ["1000", "5000", "143000"] });
  assert.deepEqual(sharedName(["pythia-160m-sft", "pythia-160m-sft-long"]), { shared: "pythia-160m", own: ["sft", "sft-long"] });
  assert.deepEqual(sharedName(["EleutherAI/pythia-160m", "EleutherAI/pythia-410m"]), { shared: "EleutherAI/pythia", own: ["160m", "410m"] });
  // Not half a word, not the sign of a number, and not when it would leave one without a name.
  assert.deepEqual(sharedName(["llama-7b", "llama-70b"]), { shared: "llama", own: ["7b", "70b"] });
  assert.deepEqual(sharedName(["lr -1", "lr -2"]), { shared: "lr", own: ["-1", "-2"] });
  assert.deepEqual(sharedName(["gpt2", "gpt2-medium"]), { shared: "", own: ["gpt2", "gpt2-medium"] });
  assert.deepEqual(sharedName(["one model"]), { shared: "", own: ["one model"] });
  assert.deepEqual(sharedName([]), { shared: "", own: [] });
});

test("two models of one name are told apart by the end of their ids", () => {
  assert.deepEqual(distinctNames(["base", "tuned", "base"], ["model_00aa11bb", "model_22cc33dd", "model_44ee55ff"]), ["base aa11bb", "tuned", "base ee55ff"]);
});

test("names under the points never run into the next, however many there are or however long", () => {
  const long = (count) => Array.from({ length: count }, (_, index) => `checkpoint-${index}-with-a-rather-long-name`);
  for (const names of [["1000", "143000"], long(2), long(5), long(8), long(13), Array.from({ length: 40 }, (_, index) => String(index * 5000)), ["基準模型", "加長訓練之後的模型"]]) {
    const room = 544 / names.length;
    const fitted = fitNames(names, room, 16);
    assert.ok(fitted.size <= 16 && fitted.size >= 12.8);
    assert.equal(fitted.names.length, names.length);
    for (const name of fitted.names) {
      assert.ok(name && name !== "…", "a name with nothing left of it");
      assert.ok(textWidth(name) * fitted.size <= room * fitted.every, name);
    }
  }
  // What fits is left as it is.
  assert.deepEqual(fitNames(["1000", "5000"], 272, 16), { size: 16, every: 1, names: ["1000", "5000"] });
});

test("very long names are shortened while ordinary names keep their text", () => {
  const unbroken = "model".repeat(20_000);
  const broken = "segment-".repeat(12_500) + "tail";
  const common = "a".repeat(100_000);
  assert.deepEqual(fitNames([unbroken, "base"], 60, 16).names, ["model…", "base"]);
  assert.deepEqual(fitNames([broken, "base"], 60, 16, 2).names, ["segm…\nsegm…", "base"]);
  const separated = sharedName([common + "x", common + "y"]);
  assert.equal(separated.shared, "");
  assert.deepEqual(separated.own.map((name) => [name.length, name.at(-1)]), [[100_001, "x"], [100_001, "y"]]);
});

test("with two lines to stand on, the names of eight models are written whole, broken after a mark of their own", () => {
  const models = ["Llama-3.1-8B", "Qwen2.5-7B", "gemma-2-9b", "Mistral-7B-v0.3", "Phi-3-mini-4k", "gpt-oss-20b", "pythia-160m", "gpt2"];
  const room = 544 / models.length;
  assert.ok(fitNames(models, room, 16).names.some((name) => name.endsWith("…")), "one line is too short for them");
  const fitted = fitNames(models, room, 16, 2);
  assert.equal(fitted.every, 1);
  assert.deepEqual(fitted.names.map((name) => name.replace("\n", "")), models);
  for (const line of fitted.names.flatMap((name) => name.split("\n"))) assert.ok(textWidth(line) * fitted.size <= room, line);
  // A name that fits is not broken, and one with no mark in it is cut as before.
  assert.equal(fitted.names.at(-1), "gpt2");
  assert.match(fitNames(["averyveryverylongname", "b"], 60, 16, 2).names[0], /^\w+…$/);
});

test("a saved figure's estimates carry the model's name and its id, and an older one without ids still opens", () => {
  const chart = { title: "", metric: "s", runId: "run_1", versionId: "v", annotation: "", point: 0, interval: true, dashed: false, wide: false, raw: true, color: "#23407a" };
  const estimates = [{ id: "model_1", name: "base", n: 2, mean: 0.5, ci: null }];
  assert.deepEqual(chartOf(JSON.stringify({ ...chart, estimates })).estimates, estimates);
  assert.equal(chartOf(JSON.stringify({ ...chart, estimates: [{ name: "model_1", n: 2, mean: 0.5, ci: null }] })).estimates[0].name, "model_1");
});

test("a figure draws its means as one size of dot, and an interval is left out only where that dot would cover it", () => {
  // Tall intervals, or none, leave the dot as large as it gets.
  assert.deepEqual([meanDot([]).radius, meanDot([60, 80]).radius], [5, 5]);
  // The shortest interval that shows decides for all of them, so no dot is larger than another.
  assert.equal(meanDot([60, 12]).radius, 4);
  for (const heights of [[60, 12], [8.6, 8.6], [5, 40], [3, 40], [0, 0]]) {
    const { radius, hidden } = meanDot(heights);
    assert.ok(radius >= 2.5 && radius <= 5, String(radius));
    for (const height of heights) if (height >= hidden) assert.ok(2 * radius <= height, `${height}: a dot of ${2 * radius}`);
  }
  // One too short to be seen does not make the others' dots smaller.
  assert.deepEqual(meanDot([1, 60]), meanDot([60]));
});

test("a figure draws right and wrong as one and zero, and leaves out a scorer's word", () => {
  const line = (sampleId, score) => ({ sampleId, modelId: "m", scores: { correct: score } });
  const [group] = estimate([line("a", true), line("b", false), line("c", true), line("d", true), line("e", "maybe")], "correct");
  assert.deepEqual([group.n, group.mean, group.values], [4, 0.75, [1, 0, 1, 1]]);
});
