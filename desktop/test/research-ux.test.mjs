import test from "node:test";
import assert from "node:assert/strict";
import {
  areas,
  areaOf,
  indexStudy,
  runRows,
  tableState,
  questionChoice,
  changedLines,
  referencedRuns,
  uxShortcut,
  densityOf,
  inputCounts,
  runHealth,
} from "../src/domain/study-scope.ts";
import { SCREENS } from "../src/domain/workbench.ts";

const data = {
  questions: [{ id: "a" }, { id: "b" }],
  hypotheses: [
    { id: "h", questionId: "a" },
    { id: "other", questionId: "b" },
  ],
  experiments: [
    { id: "exp", title: "now B", questionId: "b" },
    { id: "legacy", title: "control", hypothesisId: "h" },
  ],
  versions: [
    { id: "old", experimentId: "exp", questionId: "a" },
    { id: "new", experimentId: "exp", questionId: "b" },
    { id: "v1", experimentId: "legacy" },
  ],
  runs: [
    { id: "run_a", versionId: "old", experimentId: "exp", status: "completed", samples: 10, analysisCheck: { mean: 0 } },
    { id: "run_ab", versionId: "new", experimentId: "exp", status: "completed", samples: 200 },
    { id: "run_c", versionId: "v1", experimentId: "legacy", status: "failed", samples: 2, sealIntact: false, analysisCheck: { mean: 20 } },
  ],
  findings: [{ id: "f1", runIds: ["run_a"] }, { id: "mixed", runIds: ["run_a", "run_ab"] }, { id: "loose" }],
};
test("each original screen and each publication tool has one destination", () => {
  const pages = areas.flatMap((a) => a.pages);
  assert.equal(new Set(pages).size, pages.length);
  for (const id of SCREENS) assert.ok(areaOf(id === "Studio" ? "study" : id));
  assert.equal(areaOf("handoff").id, "publication");
  assert.equal(areas.length, 6);
});
test("selecting a question respects frozen ancestry over a reassigned draft and excludes mixed evidence", () => {
  const s = indexStudy(data, "a");
  assert.deepEqual([...s.runIds], ["run_a", "run_c"]);
  assert.deepEqual(
    s.findings.map((f) => f.id),
    ["f1"],
  );
  assert.deepEqual([...s.experimentIds], ["legacy"]);
  assert.ok(s.artifact({ runId: "run_a" }));
  assert.ok(!s.artifact({ runId: "run_ab" }));
  assert.equal(indexStudy(data, "").findings.length, 3);
  assert.equal(questionChoice(data.questions, "a"), "a");
  assert.equal(questionChoice(data.questions, "deleted"), "b");
  assert.equal(questionChoice(data.questions, "all"), "");
});
test("sort counts numerically, keep zeros and suppress altered results", () => {
  const s = indexStudy(data, ""),
    options = tableState("corrupt");
  const rows = runRows(s, { ...options, sort: "samples", reverse: false });
  assert.deepEqual(
    rows.map((r) => r.samples),
    [2, 10, 200],
  );
  assert.equal(rows[0].metric, undefined);
  assert.equal(rows[1].metric, 0);
  assert.equal(runRows(s, { ...options, filter: "warning", query: "CONTROL run_c" }).length, 1);
  assert.equal(runHealth({ status: "completed", analysisCheck: { state: "mismatch" } }), "warning");
  assert.deepEqual(tableState(JSON.stringify({ ...options, hidden: ["name", "bad", "samples"] })).hidden, ["samples"]);
});
test("version and evidence links require complete run IDs, duplicate lines are counted separately", () => {
  assert.deepEqual(
    referencedRuns("[run_ab](path)", data.runs).map((r) => r.id),
    ["run_ab"],
  );
  const changes = changedLines("a\na\nb", "a\nb\nc");
  assert.deepEqual(changes.removed, [{ line: 2, text: "a" }]);
  assert.deepEqual(changes.added, [{ line: 3, text: "c" }]);
});
test("work area keyboard shortcuts respect IME and density has a safe default", () => {
  const chord = { metaKey: true, key: "5", altKey: true };
  assert.equal(uxShortcut(chord), "outputs");
  assert.equal(uxShortcut({ ...chord, keyCode: 229 }), null);
  assert.equal(uxShortcut({ ...chord, isComposing: true }), null);
  assert.equal(uxShortcut({ ...chord, altKey: false }), null);
  assert.equal(densityOf("weird"), "standard");
  assert.equal(densityOf("compact"), "compact");
});
test("evidence counts all five frozen inputs and supports old declarations", () => {
  assert.deepEqual(inputCounts(["code", "code", "data", "data", "scorer"].map((role) => ({ role }))), [2, 2, 1, 0]);
  assert.deepEqual(inputCounts({ code: ["a"], environment: ["env"] }), [1, 0, 0, 1]);
  assert.deepEqual(inputCounts(null), [0, 0, 0, 0]);
});

test("run summaries retain zeros, missing fields and distinct model identities", async () => {
  const { metricRows } = await import("../src/domain/study-scope.ts");
  const result = metricRows([
    {
      runId: "r",
      models: [
        { modelId: "A", samples: 3, scores: { loss: { mean: 0 } } },
        { modelId: "B", samples: 3, scores: { accuracy: { mean: 0.8 } } },
      ],
    },
  ]);
  assert.deepEqual(result.metrics, ["loss", "accuracy"]);
  assert.deepEqual(
    result.rows.map((r) => r.values),
    [
      [0, null],
      [null, 0.8],
    ],
  );
});

test("a rebuilt experiment never displays a previous or archived result before its first run", async () => {
  const { draftResults } = await import("../src/domain/study-scope.ts");
  const versions = [
    { id: "v1", experimentId: "old", archived: true },
    { id: "v2", experimentId: "new", rebuiltFrom: "v1" },
  ];
  const source = { id: "a", experimentId: "old", versionId: "v1", archived: true, status: "completed" };
  const pending = draftResults("new", [source, { ...source, experimentId: "new" }], versions);
  assert.ok(pending.rebuilt);
  assert.deepEqual(pending.runs, []);
  const now = { id: "b", experimentId: "new", versionId: "v2", status: "completed" };
  assert.deepEqual(draftResults("new", [source, now], versions).runs, [now]);
});

test("statistical review and training series have distinct React identities even for the same completed run", async () => {
  const { runPanelKey } = await import("../src/domain/study-scope.ts");
  const { metricsRun } = await import("../src/domain/research.ts");
  const latest = data.runs[0];
  const plotted = metricsRun([latest]);
  assert.equal(plotted.id, latest.id);
  assert.notEqual(runPanelKey("analysis", latest.id), runPanelKey("training", plotted.id));
});
