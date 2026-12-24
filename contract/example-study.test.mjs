// The example study: opened in one step, read like any study of one's own, and never in the way of one.
import assert from "node:assert/strict";
import { appendFile, readFile, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { bench, until } from "./files-support.mjs";

let workbench;
before(async () => { workbench = await bench(); });
after(async () => { await workbench?.stop(); });

const list = async (project, collection) => (await workbench.api("GET", `/projects/${project.id}/research/${collection}`)).items;
const open = (language) => workbench.api("POST", "/projects/example", { language });

test("the example study opens as a project with its runs, samples, figure and report, in the reader's language", async () => {
  const project = await open("zh-Hant");
  assert.equal(project.name, "範例研究");
  assert.ok(project.access, "it is the app's own folder, so nobody is asked");
  assert.deepEqual((await readdir(project.path)).toSorted(), [".workbench", "README.md", "data", "figure.py", "names.py"], "nothing is left of how it came");
  const runs = await list(project, "runs");
  assert.equal(runs.length, 8);
  assert.deepEqual([...new Set(runs.map((run) => `${run.status} ${run.archived}`))], ["completed true"]);
  assert.equal(runs.filter((run) => run.samples && run.sealIntact).length, 7, "all but the one that drew the figure have samples");
  assert.match(await readFile(path.join(project.path, "README.md"), "utf8"), /範例研究/);
  const [question] = await list(project, "questions");
  assert.match(question.title, /規則/);
  assert.deepEqual((await list(project, "hypotheses")).map((item) => item.verdict).toSorted(), ["refuted", "supported"]);
  const report = (await list(project, "studio")).find((entry) => entry.kind === "report");
  const checked = await workbench.api("POST", `/projects/${project.id}/research/claims`, { text: report.content });
  assert.deepEqual([checked.counts.nowhere, checked.problems], [0, []], JSON.stringify(checked.figures.filter((figure) => figure.found === "nowhere")));
  assert.ok(checked.counts.here >= 4);
  const analysis = runs.find((run) => run.kind === "analysis");
  const files = await workbench.api("GET", `/projects/${project.id}/research/runs/${analysis.id}/output`);
  assert.deepEqual(files.files.map((file) => [file.path, file.here ?? true]), [["numbers.json", true], ["right-by-step.svg", true]]);
  // Asked for again, it is the same one, whatever was done in it.
  assert.equal((await open("en")).id, project.id);
});

test("after it was removed from the app the study is made anew, and the old folder stays as it was left", async () => {
  const first = await open("en");
  await appendFile(path.join(first.path, "names.py"), "# mine\n");
  await workbench.api("DELETE", `/projects/${first.id}`);
  const second = await open("en");
  assert.notEqual(second.path, first.path);
  assert.equal(second.name, "Example study");
  assert.match(await readFile(path.join(first.path, "names.py"), "utf8"), /# mine/);
  assert.equal((await list(second, "runs")).length, 8);
  await workbench.api("DELETE", `/projects/${second.id}`);
  await rm(first.path, { recursive: true }); await rm(second.path, { recursive: true });
});

test("its experiments run on this computer beside the runs that came with it", { skip: process.platform === "win32" && "it asks for python3 by that name" }, async () => {
  const project = await open("en");
  assert.equal(existsSync(path.join(project.path, "names.py")), true);
  const route = `/projects/${project.id}/research`;
  const experiment = (await list(project, "experiments")).find((item) => item.title === "Trained on both orders");
  const version = await workbench.api("POST", `${route}/experiments/${experiment.id}/versions`, {});
  assert.notEqual(version.archived, true);
  const run = await workbench.api("POST", `${route}/versions/${version.id}/runs`, { clientId: "mine" });
  const ended = await until("it to end", () => workbench.api("GET", `${route}/runs/${run.id}`), (item) => !["starting", "running"].includes(item.status));
  assert.deepEqual([ended.status, ended.samples], ["completed", 128], JSON.stringify(ended));
});
