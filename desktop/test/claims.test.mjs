// What the interface says of a text's figures once the runtime has looked for them.
import assert from "node:assert/strict";
import test from "node:test";
import { checkedSummary, describedNumber, hasFigures, passedText, problemOfRun, shownValue, unreadText } from "../src/domain/claims.ts";

test("a check is offered only for a text that states figures", () => {
  for (const text of ["It scored 0.71.", "87%", "87 ％", "93/120 were right", "190 of 200 questions right, 30 points more", "200 題答對 190 題，多了 30 個百分點", "with n = 120", "3 倍", "$99\\%$"]) assert.equal(hasFigures(text), true, text);
  for (const text of ["I made a file.", "Step 3 of the plan", "```\nx = 0.5\n```\nDone."]) assert.equal(hasFigures(text), false, text);
});

test("a check says how many figures are there, and does not call the others wrong", () => {
  const answer = (here, elsewhere, nowhere, aside = 0) => ({ named: [], looked: 1, problems: [], experiments: {}, more: 0, unread: { runs: 0, files: 0, comparisons: 0, others: 0 }, counts: { here, elsewhere, aside, nowhere }, figures: Array.from({ length: here + elsewhere + nowhere + aside }, () => ({ text: "1.0", context: "", found: "here" })) });
  assert.equal(checkedSummary(answer(0, 0, 0)), "There are no results to look for in this text.");
  assert.equal(checkedSummary(answer(1, 0, 0)), "The one figure is in the records.");
  assert.equal(checkedSummary(answer(4, 0, 0)), "All 4 figures are in the records.");
  assert.equal(checkedSummary(answer(3, 1, 1)), "3 of 5 figures are in the records.");
  assert.equal(checkedSummary(answer(3, 0, 0, 1)), "3 of 4 figures are in the records.", "a number in a log is no result");
  assert.equal(unreadText(answer(1, 0, 0)), "");
  assert.equal(unreadText({ ...answer(1, 0, 1), unread: { runs: 2, files: 6, comparisons: 0, others: 0 } }), "Not looked through, so a figure may still be there: 2 runs, of which only the sums were read; 6 files its runs wrote.");
  assert.equal(passedText(answer(1, 0, 0)), "");
  assert.equal(passedText({ ...answer(1, 0, 0), passed: ["4.0", "0.05"] }), "Not looked for, as they read as settings, versions, limits or amounts: 4.0, 0.05.");
  assert.match(passedText({ ...answer(1, 0, 0), passed: Array.from({ length: 11 }, (_, at) => `0.${at + 1}`) }), /0\.8 and 3 more\.$/);
});

test("each number of the records is said in words", () => {
  const said = (is, name, part) => describedNumber({ is, name, part, run: "run_a", value: 1 });
  assert.equal(said("mean", "accuracy"), "mean of accuracy");
  assert.equal(said("paired", "accuracy", "meanDelta"), "accuracy compared sample by sample (mean difference)");
  assert.equal(said("paired", "accuracy", "interval95.0"), "accuracy compared sample by sample (95% interval)");
  assert.equal(said("paired", "accuracy", "independentSamples"), "accuracy compared sample by sample (independentSamples)");
  assert.equal(said("metric", "loss", "lowest"), "loss in training (lowest)");
  assert.equal(said("output", "analysis.json", "ci.0"), "analysis.json · ci.0");
  assert.equal(said("count", "samples"), "number of samples");
  assert.equal(said("count", "correct", "rest"), "samples that did not have correct");
  assert.equal(said("average", "correct", "mean of 5 runs"), "average of correct over 5 runs");
  assert.equal(said("average", "correct", "deviation of 5 runs"), "standard deviation of correct between 5 runs");
  assert.equal(problemOfRun("samples_changed"), "Its samples changed after it ended.");
  assert.deepEqual([0.77499, 1204, 0.000123456, -0.2215].map(shownValue), ["0.775", "1204", "0.0001235", "−0.2215"]);
});
