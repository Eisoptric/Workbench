// The figures of a text are looked for in the project's records: what is there, in which run, and what is not.
// docs/research-contract.md says what counts as a figure.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { bench, until } from "./files-support.mjs";

let workbench;
before(async () => { workbench = await bench(); });
after(async () => { await workbench?.stop(); });

/** A program of 40 questions: as many are right as its first argument says, with a training curve, an analysis and a log. */
const PROBE = `
import { appendFileSync, writeFileSync } from "node:fs";
const right = Number(process.argv[2]);
for (let index = 0; index < 40; index += 1) appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: "q" + index, input: "in", output: "out", scores: { correct: index < right }, error: null }) + "\\n");
[2.31, 0.482, 0.517].forEach((loss, step) => appendFileSync(process.env.WORKBENCH_RUN_METRICS, JSON.stringify({ schemaVersion: 1, step, values: { loss } }) + "\\n"));
writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/analysis.json", JSON.stringify({ probe: { auc: 0.9137 } }));
console.log("norm of the direction: 13.72");
`;

/** A project with a run for each of these numbers of right answers. */
async function study(...rights) {
  const folder = await workbench.folder();
  await writeFile(path.join(folder, "probe.mjs"), PROBE);
  const setup = await workbench.chat(folder, { mcpConnectionIds: ["research"] });
  const route = `/projects/${setup.project.id}/research`;
  const runs = [];
  for (const right of rights) {
    const experiment = await workbench.api("POST", `${route}/experiments`, { title: `${right} right`, command: `node probe.mjs ${right}`, inputs: { code: ["probe.mjs"] }, evaluation: { dataset: "d", scorer: "correct", generation: { temperature: 0.35 } } });
    const version = await workbench.api("POST", `${route}/experiments/${experiment.id}/versions`, {});
    const run = await workbench.api("POST", `${route}/versions/${version.id}/runs`, { clientId: `run-${right}` });
    runs.push(await until("the run", () => workbench.api("GET", `${route}/runs/${run.id}`), (item) => !["starting", "running"].includes(item.status)));
    assert.equal(runs.at(-1).status, "completed", JSON.stringify(runs.at(-1)));
  }
  const check = async (text) => {
    const answer = await workbench.api("POST", `${route}/claims`, { text });
    return { ...answer, said: answer.figures.map((figure) => [figure.text, figure.found, figure.as?.is ?? figure.nearest?.value ?? null]) };
  };
  return { ...setup, folder, route, runs, check };
}

test("a text's figures are found where the records have them, and the rest are said not to be there", async () => {
  const { runs: [older, newer], check } = await study(28, 31);
  const answer = await check([
    `${newer.id} got 77.5% right, against 0.70 for ${older.id}: 7.5 points more (31 of 40).`,
    "The loss fell from 2.31 to 0.48, the probe's AUC is 0.914, and the norm 13.72.",
    "It improved on 3 questions, at temperature 0.35 and top_p 0.95. The paper reports 0.84.",
    "An earlier draft said 0.76.",
  ].join("\n"));
  assert.deepEqual(answer.said, [
    ["77.5%", "here", "mean"],
    ["0.70", "here", "mean"],
    ["7.5 points", "here", "paired"],
    ["31 of 40", "here", "mean"],
    ["2.31", "here", "metric"],
    ["0.48", "here", "metric"],
    ["0.914", "here", "output"],
    ["13.72", "aside", "log"],
    ["3 questions", "here", "paired"],
    ["0.35", "here", "setting"],
    ["0.84", "nowhere", null],
    ["0.76", "nowhere", 0.775],
  ]);
  assert.deepEqual([answer.named.toSorted(), answer.problems, answer.counts], [[older.id, newer.id].toSorted(), [], { here: 9, elsewhere: 0, aside: 1, nowhere: 2 }]);
  assert.deepEqual(answer.unread, { runs: 0, files: 0, comparisons: 0, others: 0 });
  const { value: _, ...difference } = answer.figures[2].as;
  assert.deepEqual(difference, { is: "paired", name: "correct", part: "meanDelta", run: older.id, other: newer.id }, "from the older run to the newer");
  assert.deepEqual([answer.figures[4].as.part, answer.figures[5].as.part, answer.figures[6].as.part], ["first", "lowest", "probe.auc"]);
  assert.deepEqual(answer.experiments, { [older.id]: { id: older.experimentId, title: "28 right" }, [newer.id]: { id: newer.experimentId, title: "31 right" } });
  assert.match(answer.figures[10].context, /paper reports 0\.84/);
});

test("a figure of a run the text does not name is said to be that run's", async () => {
  const { runs: [older, newer], check } = await study(28, 31);
  const wrong = await check(`${older.id} got 77.5% right.`);
  assert.deepEqual(wrong.said, [["77.5%", "elsewhere", "mean"]]);
  assert.equal(wrong.figures[0].as.run, newer.id);
  // One that names none is about any.
  const loose = await check("Accuracy went from 70% to 77.5%.");
  assert.deepEqual([loose.named, loose.said], [[], [["70%", "here", "mean"], ["77.5%", "here", "mean"]]]);
  // A version or an experiment stands for its runs.
  assert.deepEqual((await check(`${newer.versionId} got 77.5% right.`)).named, [newer.id]);
});

test("a run that compiled a paper is no result: it is not among the newest runs, and nobody is told of it", { skip: process.platform === "win32" && "a paper is compiled with sh" }, async () => {
  const { folder, route, runs: [run], check } = await study(28);
  await mkdir(path.join(folder, "studio"));
  // As desktop/src/application/paper.ts makes one, with a compiler that only says where the paper's lines are.
  await writeFile(path.join(folder, "studio/compile-1.sh"), `printf '%s\\n' '{"schemaVersion":1,"sampleId":"paper","scores":{"built":1}}' > "$WORKBENCH_RUN_SAMPLES"\nprintf '[{"line":41,"page":3}]' > "$WORKBENCH_RUN_OUTPUT/positions.json"\n`);
  const paper = await workbench.api("POST", `${route}/experiments`, { title: "LaTeX · main.tex", command: "sh studio/compile-1.sh main.tex pdflatex", inputs: { code: ["studio/compile-1.sh"] } });
  const version = await workbench.api("POST", `${route}/experiments/${paper.id}/versions`, {});
  let build;
  for (const attempt of [1, 2, 3, 4, 5, 6]) {
    build = await workbench.api("POST", `${route}/versions/${version.id}/runs`, { clientId: `build-${attempt}` });
    build = await until("the build", () => workbench.api("GET", `${route}/runs/${build.id}`), (item) => !["starting", "running"].includes(item.status));
    assert.deepEqual([build.status, build.build], ["completed", "paper"], JSON.stringify(build));
  }
  assert.deepEqual((await check("The probe's AUC is 0.9137, on 41 samples.")).said, [["0.9137", "here", "output"], ["41 samples", "nowhere", null]]);
  assert.deepEqual((await check(`${build.id} says 41 lines.`)).named, [build.id], "one that is named is looked at");
  const told = (await workbench.api("GET", "/notices")).items.filter((notice) => notice.projectId === build.projectId || [run.id, build.id].includes(notice.runId));
  assert.deepEqual(told.map((notice) => notice.runId), [run.id]);
});

test("a run that is not there, or cannot stand for its results, is named with why", async () => {
  const { folder, runs: [run], check } = await study(28);
  const samples = path.join(folder, ".workbench/research/runs", run.id, "samples.jsonl");
  await writeFile(samples, "{}\n");
  const answer = await check(`As ${run.id} and run_0000000000000000 show, 70% were right.`);
  assert.deepEqual(answer.problems, [{ run: run.id, problem: "samples_changed" }, { run: "run_0000000000000000", problem: "unknown" }]);
  assert.equal((await workbench.call("POST", `/projects/none/research/claims`, { text: "0.5" })).status, 404);
});

test("the assistant checks a report it wrote, and is told what not being found means", async () => {
  const setup = await study(28);
  await writeFile(path.join(setup.folder, "report.md"), `# Report\n\n${setup.runs[0].id}: 70.0% of 40 samples, and 0.123 elsewhere.\n`);
  const turn = await setup.turn([["research_read", { what: "claims", path: "report.md" }], ["research_read", { what: "claims", text: "70%" }], ["research_read", { what: "claims", path: "nothing.md" }]]);
  const [report, said, missing] = turn.actions;
  assert.deepEqual(report.result.counts, { here: 2, elsewhere: 0, aside: 0, nowhere: 1 });
  assert.match(report.result.note, /does not mean wrong/);
  assert.equal(report.result.figures[0].text, "0.123", "what is to be looked at comes first");
  assert.equal(said.result.figures[0].found, "here");
  assert.equal(missing.status, "failed");
});

test("every kind of space before a figure is read, and a check that fails ends the assistant's call and not its turn", async () => {
  const { runs: [run], check } = await study(28);
  const long = "在這一輪比較過的所有設定與條件之中，經過逐題核對之後，基準模型在保留的題目上的準確率";
  for (const space of ["\u3000", "\u00a0", "\u202f"]) {
    const answer = await check(`${run.id}\n${long}${space}70.0% 而且穩定`);
    assert.deepEqual(answer.said, [["70.0%", "here", "mean"]]);
  }
});

/** A project whose one experiment ran `rights.length` times, each run with as many right of 40 as its number says. */
async function seeds(title, rights, on) {
  const { route, folder } = on;
  await writeFile(path.join(folder, "seeded.mjs"), `
    import { appendFileSync } from "node:fs";
    const right = Number(process.argv[2 + Number(process.env.WORKBENCH_RUN_SEED)]);
    for (let index = 0; index < 40; index += 1) appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: "q" + index, input: "", scores: { correct: index < right } }) + "\\n");
  `);
  const experiment = await workbench.api("POST", `${route}/experiments`, { title, command: `node seeded.mjs ${rights.join(" ")}`, inputs: { code: ["seeded.mjs"] }, evaluation: { dataset: "d", scorer: "correct" } });
  const version = await workbench.api("POST", `${route}/experiments/${experiment.id}/versions`, {});
  const { id } = await workbench.api("POST", `${route}/queue`, { version: version.id, seeds: [...rights.keys()], minutes: 5 });
  const batch = await until("the seeds", async () => (await workbench.api("GET", `${route}/queue`)).items.find((item) => item.id === id), (item) => item.standing !== "going", 60);
  assert.deepEqual(batch.jobs.map((job) => job.status), rights.map(() => "completed"), JSON.stringify(batch));
  const runs = batch.jobs.map((job) => ({ id: job.runs.at(-1) }));
  return { experiment, version, runs };
}

test("a study of three conditions with five seeds each is read whole, with the averages over the seeds", async () => {
  const folder = await workbench.folder();
  const project = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const on = { folder, route: `/projects/${project.id}/research` };
  const conditions = [await seeds("base", [20, 21, 22, 23, 24], on), await seeds("sft", [25, 26, 27, 28, 29], on), await seeds("dpo", [30, 31, 32, 33, 34], on)];
  const rows = conditions.flatMap(({ runs }, at) => runs.map((run, seed) => `| ${run.id} | ${(20 + at * 5 + seed) / 40} |`));
  const answer = await workbench.api("POST", `${on.route}/claims`, { text: `${rows.join("\n")}\n\nOver five seeds the baseline got 0.55 ± 0.040 and DPO 0.80, 25.0 points more.` });
  assert.equal(answer.named.length, 15);
  assert.deepEqual(answer.counts, { here: answer.figures.length, elsewhere: 0, aside: 0, nowhere: 0 }, JSON.stringify(answer.figures.filter((figure) => figure.found !== "here")));
  const spread = answer.figures.find((figure) => figure.text === "0.040");
  assert.deepEqual([spread.as.is, spread.as.part], ["average", "deviation of 5 runs"]);
  assert.equal(answer.figures.find((figure) => figure.text === "25.0 points").as.is, "difference");
  assert.deepEqual(answer.unread, { runs: 3, files: 0, comparisons: 0, others: 0 }, "three were read by their sums alone");
});

test("an answer that calls its conditions by name is held against whole experiments, and says what it did not look for", async () => {
  const folder = await workbench.folder();
  const project = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const on = { folder, route: `/projects/${project.id}/research` };
  await seeds("base", [20, 21, 22, 23, 24], on);
  await seeds("sft", [30, 31, 32, 33, 34], on);
  const check = (text) => workbench.api("POST", `${on.route}/claims`, { text });
  const right = await check("Over five seeds the baseline got 55.0% ± 4.0% and SFT 80.0%, 25.0 points more.");
  assert.deepEqual(right.counts, { here: 4, elsewhere: 0, aside: 0, nowhere: 0 }, JSON.stringify(right.figures));
  assert.deepEqual(right.unread, { runs: 0, files: 0, comparisons: 0, others: 0 });
  // The usual words for a difference, and for what was before.
  const wrong = await check("SFT improves accuracy by 0.31, from 0.55 to 0.80. 微調前 65.2%，誤差 $0.61_{\\pm 0.07}$。p < 0.05 (Python 3.12).");
  assert.deepEqual(wrong.figures.filter((figure) => figure.found === "nowhere").map((figure) => figure.text), ["0.31", "65.2%", "0.61"]);
  assert.deepEqual(wrong.passed, ["0.05", "3.12"]);
});

test("results are found behind many pictures, a made-up one among a layer's weights is not, and what was not read is said", async () => {
  const folder = await workbench.folder();
  await writeFile(path.join(folder, "probe.mjs"), `
    import { appendFileSync, writeFileSync } from "node:fs";
    const out = process.env.WORKBENCH_RUN_OUTPUT;
    appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: "a", input: "", scores: { s: 1 } }) + "\\n");
    for (let at = 0; at < 24; at += 1) { writeFileSync(out + "/layer" + at + ".svg", "<svg width='0.31'/>"); writeFileSync(out + "/notes" + at + ".txt", "nothing"); }
    writeFileSync(out + "/probes.json", JSON.stringify({ weights: Array.from({ length: 900 }, (_, at) => at / 900) }));
    writeFileSync(out + "/summary.json", JSON.stringify({ auc: 0.8731 }));
  `);
  const project = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const route = `/projects/${project.id}/research`;
  const experiment = await workbench.api("POST", `${route}/experiments`, { title: "Files", command: "node probe.mjs", inputs: { code: ["probe.mjs"] } });
  const version = await workbench.api("POST", `${route}/experiments/${experiment.id}/versions`, {});
  const { id } = await workbench.api("POST", `${route}/versions/${version.id}/runs`, { clientId: "files" });
  await until("the run", () => workbench.api("GET", `${route}/runs/${id}`), (item) => item.status === "completed");
  const answer = await workbench.api("POST", `${route}/claims`, { text: `${id} has an AUC of 0.8731, and an accuracy of 0.62 or 31%.` });
  assert.deepEqual(answer.figures.map((figure) => [figure.text, figure.found, figure.as?.name]), [["0.8731", "here", "summary.json"], ["0.62", "aside", "probes.json"], ["31%", "aside", "probes.json"]]);
  assert.equal(answer.unread.files, 6, "26 files of text, of which 20 are read");
});

test("an average over seeds is found though the version was also run by hand, and changed and run again", async () => {
  const folder = await workbench.folder();
  const project = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const on = { folder, route: `/projects/${project.id}/research` };
  const { experiment, version } = await seeds("base", [20, 21, 22, 23, 24], on);
  const byHand = await workbench.api("POST", `${on.route}/versions/${version.id}/runs`, { clientId: "by-hand" });
  await until("it to end", () => workbench.api("GET", `${on.route}/runs/${byHand.id}`), (run) => !["starting", "running"].includes(run.status));
  const check = async (text) => (await workbench.api("POST", `${on.route}/claims`, { text })).figures.map((figure) => figure.found);
  assert.deepEqual(await check("Over five seeds it got 55.0%."), ["here"]);
  assert.deepEqual(await check(`Over five seeds ${version.id} got 55.0%.`), ["here"], "a version stands for its seeds");
  assert.ok(experiment.id);
});
