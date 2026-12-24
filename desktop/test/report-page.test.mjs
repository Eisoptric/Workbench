import assert from "node:assert/strict";
import { test } from "node:test";
import { escaped, estimatesSvg, pageScores, reportPage, withoutTitle } from "../src/domain/report-page.ts";

const words = { language: "en", kind: "Report", figures: "Figures", runs: "Runs", runsNote: "Sealed.", columns: { run: "Run", status: "Status", samples: "Samples", scores: "Scores", checks: "Checks" }, footer: "Made here." };
const chart = { title: "Layers", metric: "auc", runId: "run_1", versionId: "version_1", color: "#23407a", interval: true, estimates: [{ name: "<base>", n: 1200, mean: 0.5, ci: [0.4, 0.6] }, { name: "tuned", n: 1200, mean: 0.9, ci: null }] };

test("a report's page needs nothing from outside, and nothing in a name becomes markup", () => {
  const hostile = '"><script>alert(1)</script>';
  const page = reportPage({ title: hostile, date: "today", body: "<p>made already</p>", pictures: [{ image: "data:image/png;base64,AA", caption: hostile }], runs: [{ id: "run_1", name: hostile, status: "Completed", samples: "2", scores: [hostile], checks: [{ text: hostile, ok: true }] }], words });
  assert.equal(page.includes("<script"), false);
  assert.match(page, /default-src 'none'; img-src data:; style-src 'unsafe-inline'/);
  assert.equal(/(src|href)="(?!data:)/.test(page), false, "no address but the pictures' own");
  assert.match(page, /<p>made already<\/p>/);
  assert.match(page, /<code>run_1<\/code>/);
});

test("of a run's steps the last ones are kept, and of different models the first", () => {
  const model = (modelId, mean) => ({ modelId, scores: { correct: { mean }, words: { mean: null } } });
  const steps = pageScores([model("step 5", 0.7), model("step 50", 0.8), model("step 800", 0.9)], 2);
  assert.deepEqual([steps.shown.map((score) => [score.model.modelId, score.mean]), steps.more], [[["step 800", 0.9], ["step 50", 0.8]], 1]);
  const models = pageScores([model("base", 0.1), model("tuned", 0.2)], 6);
  assert.deepEqual([models.shown.map((score) => score.model.modelId), models.more], [["base", "tuned"], 0]);
  assert.deepEqual(pageScores([model(null, 0.3)], 6).shown.map((score) => score.mean), [0.3]);
});

test("a saved figure is drawn from its estimates, and one without any is left out", () => {
  const svg = estimatesSvg(chart);
  assert.equal(svg.match(/<circle/g).length, 2);
  assert.match(svg, /&lt;base&gt;/);
  assert.match(svg, /n = 1,200/);
  assert.equal(svg.match(/M\d+(\.\d)?,\d+(\.\d)?V/g).length, 1, "an interval only where there is one");
  assert.equal(estimatesSvg({ ...chart, estimates: [] }), "");
  assert.equal(/NaN|undefined/.test(estimatesSvg({ ...chart, estimates: [{ name: "one", n: 1, mean: 0, ci: null }] })), false);
  assert.equal(withoutTitle("# Layers\n\nText", "Layers"), "\nText");
  assert.equal(withoutTitle("# Other\nText", "Layers"), "# Other\nText");
  assert.equal(escaped(`a & "b" <c>`), "a &amp; &quot;b&quot; &lt;c&gt;");
});
