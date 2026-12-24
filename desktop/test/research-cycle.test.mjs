import assert from "node:assert/strict";
import { test } from "node:test";
import { figureResult } from "../src/domain/figure.ts";
import { branchFields, encodeNote, noteOf, gaps, replicationTable, paperChecks } from "../src/domain/workflow.ts";
import { newPapers, readCsl } from "../src/domain/studio.ts";
import { notebookProgram } from "../src/domain/notebook.ts";
import { queuePreview, queueRequest } from "../src/application/queue.ts";

const spec = {
  method: "paired-mean-python-choices",
  unit: "pair",
  score: "delta",
  count: 2,
  seed: 33,
  resamples: 500,
  quantiles: [0.025, 0.975],
};
const run = {
  id: "run_a",
  status: "completed",
  samples: 2,
  sealIntact: true,
  analysisCheck: { state: "matched", spec, mean: 0.5, ci: [0.15, 0.79] },
};
const samples = [
  { sampleId: "a", scores: { delta: 0 } },
  { sampleId: "b", scores: { delta: 1 } },
];
test("charts use the sealed asymmetric interval. Missing or changed primary results never fall back to Gaussian bars", () => {
  const result = figureResult(samples, "delta", run);
  assert.equal(result.method, "paired-bootstrap");
  assert.deepEqual(result.points[0].ci, [0.15, 0.79]);
  assert.equal(result.points[0].half, null);
  for (const altered of [
    { ...run, sealIntact: false },
    { ...run, samples: 3 },
    { ...run, analysisCheck: { state: "unchecked" } },
  ]) {
    assert.equal(figureResult(samples, "delta", altered, "delta").points[0].ci, null);
  }
  assert.equal(figureResult(samples, "delta", undefined).method, "normal");
});
test("long table comparison rejects duplicate reference cells, ambiguous rows, omissions and out of tolerance effects", () => {
  const rows = replicationTable("a,delta,0\nb,delta,1.005\nc,delta,2", samples, 0.001);
  assert.deepEqual(
    rows.map((r) => r.match),
    [true, false, false],
  );
  assert.throws(() => replicationTable("a,x,1\na,x,1", samples, 0));
  assert.equal(replicationTable("a,delta,0", [...samples, ...samples], 0)[0].match, false);
});
test("Zotero CSL batch deduplicates without conferring verification and reports gaps across aligned evidence", () => {
  const [p] = readCsl(
    JSON.stringify([
      { title: "P", DOI: "https://doi.org/10.1111/abc", author: [{ given: "Ada", family: "Lo" }], issued: { "date-parts": [[2022]] } },
    ]),
  );
  assert.equal(p.authors, "Ada Lo");
  assert.equal(p.year, "2022");
  assert.equal(newPapers([p, p], []).length, 1);
  assert.deepEqual(newPapers([p], [p]), []);
  const q = { ...p, dataset: "A", metric: "test", key: "m", claim: "", quote: "", support: "supports", cites: "missing" };
  assert.match(gaps([q, { ...q, key: "n", support: "contradicts" }]).join("\n"), /conflicting evidence/);
  assert.match(gaps([q]).join("\n"), /Missing reference/);
});
test("peer checks flag unsupported references, wrong intervals and stale figures", () => {
  const problems = paperChecks(
    "run_a CI [0.150, 0.990] DOI 10.1234/xyz",
    [],
    [run],
    [
      {
        kind: "figure",
        title: "figure1",
        id: "f",
        content: JSON.stringify({
          title: "fig",
          metric: "delta",
          runId: "run_a",
          versionId: "v",
          color: "#123456",
          annotation: "",
          point: 0,
          dashed: false,
          raw: true,
          wide: false,
          interval: true,
        }),
      },
    ],
  );
  for (const expected of [/Interval differs/, /Missing reference/, /Regenerate/]) assert.match(problems.join(" "), expected);
  assert.deepEqual(paperChecks("run_a CI [0.150, 0.790]", [], [run], []), []);
});
test("review history stays passive. A branch cannot inherit execution permissions from an imported plan", () => {
  const note = { type: "issue", subject: "Title", body: "Comment", anchor: "quote", owner: "Reviewer" };
  assert.equal(noteOf({ kind: "review", content: encodeNote(note) }).anchor, "quote");
  assert.equal(noteOf({ kind: "plan", content: encodeNote({ ...note, execute: true }) }), null);
  const parent = { id: "v", command: "python3 eval.py", sandbox: { network: true }, declaredInputs: { code: ["eval.py"] } };
  const fork = branchFields(parent, "new", "q", "h");
  assert.equal(fork.parentVersionId, "v");
  assert.equal(fork.sandbox.network, false);
  assert.equal(parent.sandbox.network, true);
  assert.throws(() => branchFields({ ...parent, archived: true }, "t", "q", "h"));
});
test("notebook promotion takes Python source in order, excluding outputs, magics and hidden kernel state", () => {
  const nb = (source) =>
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 4,
      metadata: {},
      cells: [
        { cell_type: "code", source, metadata: {}, execution_count: 1, outputs: [{ output_type: "stream", text: "PRIVATE_OUTPUT" }] },
      ],
    });
  const code = notebookProgram(nb("workbench_scores={'x':1}"));
  assert.match(code, /WORKBENCH_RUN_SAMPLES/);
  assert.doesNotMatch(code, /PRIVATE_OUTPUT/);
  assert.throws(() => notebookProgram(nb("!echo danger")));
});
const job = {
  version: { id: "v", command: "python3 run.py" },
  mode: "slurm",
  seeds: "1,2",
  allocation: { cpus: 1, gpus: 2, memoryGiB: 4, partition: "lab" },
  minutes: 30,
  parallel: 1,
  devices: "",
  retry: false,
  keepGoing: false,
  rate: 3,
};
test("budget and resource guardrails reject duplicate seeds, invalid partition and unbounded jobs", () => {
  assert.equal(queuePreview(job).gpuHours, 2);
  assert.equal(queuePreview({ ...job, retry: true }).cost, 6);
  const wide = queuePreview({ ...job, mode: "local", seeds: "1,2,3", parallel: 2, devices: "0, 1" });
  assert.deepEqual(queuePreview({ ...job, mode: "local", parallel: 1, devices: "0, 1" }).devices, [], "the field is not there for one job at a time");
  assert.deepEqual([wide.hours, wide.longest, wide.devices], [1.5, 1, ["0", "1"]]);
  for (const patch of [{ seeds: "1,01" }, { minutes: 0 }, { allocation: { ...job.allocation, partition: "gpu --extra" } }, { parallel: 0 }, { mode: "local", parallel: 2, devices: "0" }])
    assert.throws(() => queuePreview({ ...job, ...patch }));
});
test("a plan is asked of the runtime as it was looked through, with only what its place needs", () => {
  const host = { host: "gpu-box", workdir: "/w", program: "p" };
  assert.deepEqual(queueRequest(job, host), { version: "v", place: "slurm", seeds: [1, 2], minutes: 30, parallel: 1, retry: false, keepGoing: false, target: host, slurm: job.allocation });
  assert.deepEqual(queueRequest({ ...job, mode: "local", seeds: "", parallel: 2, devices: "0,1" }, null), { version: "v", place: "local", minutes: 30, parallel: 2, devices: ["0", "1"], retry: false, keepGoing: false });
  assert.equal(queueRequest({ ...job, devices: "0" }, host).devices, undefined, "a host's GPUs are not named here");
});

test("reproduction compares only the linked source and never treats two absent hashes as equal", async () => {
  const { rebuildComparison } = await import("../src/domain/workflow.ts");
  const versions = [{ id: "b", rebuiltFrom: "a" }];
  const left = { ...run, versionId: "a", samplesSha256: "abc" };
  const right = { ...left, versionId: "b", id: "r2" };
  const compare = (a, b) => rebuildComparison([a, b, { ...a, versionId: "other" }], versions).map((r) => r.match);
  assert.deepEqual(compare(left, right), [true]);
  assert.deepEqual(compare(left, { ...right, samplesSha256: "cba" }), [false]);
  assert.deepEqual(compare(left, { ...right, sealIntact: false }), [null]);
});
test("TeX uses the figure's actual interval and refuses a stale or rewritten estimate", async () => {
  const { tableFromFigure } = await import("../src/domain/workflow.ts");
  const data = { ...run, versionId: "v", samplesSha256: "hash" };
  const base = {
    title: "A",
    metric: "delta",
    runId: "run_a",
    versionId: "v",
    color: "#123456",
    annotation: "",
    point: 0,
    dashed: false,
    raw: true,
    wide: false,
    interval: true,
    caption: "Paired bootstrap",
    samplesSha256: "hash",
    method: "paired-bootstrap",
    estimates: [{ name: "a", n: 2, mean: 0.5, ci: [0.15, 0.79] }],
  };
  const render = (patch) => tableFromFigure({ content: JSON.stringify({ ...base, ...patch }), title: "A%study" }, [data]);
  assert.match(render({}), /0.15, 0.79/);
  assert.throws(() => render({ samplesSha256: "changed" }));
  assert.throws(() => render({ estimates: [{ name: "a", n: 2, mean: 0.6, ci: [0, 1] }] }));
});
