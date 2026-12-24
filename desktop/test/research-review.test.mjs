import assert from "node:assert/strict";
import { test } from "node:test";
import { observations, analysisStatus } from "../src/domain/audit.ts";
import { citationGroups, studyEvidence, evidenceReport } from "../src/domain/studio.ts";
import { scoreText } from "../src/domain/research.ts";
import { modelsChanged, onModelsChanged } from "../src/application/model-changes.ts";
import { groupedSteps } from "../src/domain/conversation.ts";

const run = {
  id: "r",
  versionId: "v1",
  samplesSha256: "abc",
  status: "completed",
  analysisCheck: {
    state: "mismatch",
    spec: { score: "delta", quantiles: [0.025, 0.975] },
    mean: 0.002921576,
    ci: [0.002432946, 0.003476262],
  },
};
const review = { id: "fix", kind: "conclusion", runIds: ["r"], analysisReview: { reviewer: "Reviewer", seal: "abc", versionId: "v1" } };
test("corrections remain visible in reports with the original discrepancy, seal and approver", () => {
  const report = evidenceReport("Test", { runs: [run], findings: [review], entries: [], artifacts: [] });
  assert.match(report, /Reported interval or mean differs.*0.003476262.*Reviewer.*fix/);
  assert.doesNotMatch(analysisStatus({ ...run, sealIntact: false }, [review]), /Reviewer/);
  assert.doesNotMatch(analysisStatus({ ...run, versionId: "v2" }, [review]), /Reviewer/);
  assert.match(analysisStatus({ id: "other" }, []), /not checked/);
});
test("on screen the check's figures are rounded and its interval is said in words; a report has them in full", () => {
  assert.match(analysisStatus(run, []), /delta = 0\.002922 .*95% interval 0\.002433 to 0\.003476/);
  assert.match(analysisStatus(run, [], true), /delta = 0\.002921576 .*\[0\.002432946, 0\.003476262\]/);
});
test("a design suggestion, missing run or incomplete result cannot finish the observation milestone", () => {
  assert.deepEqual(observations([{ kind: "ai_suggestion", runIds: ["r"] }, { kind: "observation", runIds: ["missing"] }, review], [run]), [
    review,
  ]);
  assert.deepEqual(observations([review], [{ ...run, status: "failed" }]), []);
});
test("scope does not leak an old project note, mixed comparison, unrelated manuscript or bibliography", () => {
  const records = {
    runs: [run, { id: "old" }],
    findings: [review, { text: "other" }, { text: "mixed", runIds: ["r", "old"] }],
    artifacts: [{ runId: "old", title: "draft" }],
    entries: [],
  };
  const scoped = studyEvidence(records, new Set(["r"]));
  assert.deepEqual(scoped, { runs: [run], findings: [review], artifacts: [], entries: [] });
});
test("seven supplement DOIs group together while independent papers with identical titles remain distinct", () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ title: "Study", doi: "10.1234/abc.s00" + i }));
  assert.deepEqual(
    citationGroups([...items, { title: "Study", doi: "10.1234/different" }]).map((x) => x.length),
    [7, 1],
  );
});
test("model connection updates notify a mounted subscriber only until it leaves", () => {
  let count = 0;
  const stop = onModelsChanged(() => count++);
  modelsChanged();
  stop();
  modelsChanged();
  assert.equal(count, 1);
});
test("small effects retain significant digits", () => {
  assert.equal(scoreText(0.002921576), "0.002922");
  assert.equal(Number(scoreText(3.48e-6)), 3.48e-6);
});
test("stage groups retain details and never swallow failures or approval prompts", () => {
  const tool = (status) => ({ kind: "action", action: { toolId: "research_skill", status } });
  const steps = [tool("completed"), tool("completed"), tool("failed"), tool("waiting_approval"), { kind: "thought" }, tool("completed")];
  const groups = groupedSteps(steps);
  assert.deepEqual(
    groups.map((g) => g.length),
    [2, 1, 1, 1, 1],
  );
  assert.deepEqual(groups.flat(), steps);
});
