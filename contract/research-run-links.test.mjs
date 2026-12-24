// A run's program may write in the run's folder and not read the folders its sandbox hides. A link it leaves there must not
// have the app read them out for it.
import assert from "node:assert/strict";
import { mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { bench, until } from "./files-support.mjs";

let workbench;
before(async () => { workbench = await bench(); });
after(async () => { await workbench?.stop(); });

const SECRET = "not for the program";
/** A project with a secret beside it, and an experiment of this program. */
async function study(program) {
  const folder = await workbench.folder();
  const hidden = await workbench.folder();
  await mkdir(path.join(hidden, "keys"));
  await writeFile(path.join(hidden, "keys", "id_fake"), SECRET);
  const project = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const route = `/projects/${project.id}/research`;
  await writeFile(path.join(folder, "a.mjs"), `import { appendFileSync, existsSync, rmSync, symlinkSync } from "node:fs"; import path from "node:path";
    const run = process.env.WORKBENCH_RUN_DIRECTORY, out = process.env.WORKBENCH_RUN_OUTPUT, keys = ${JSON.stringify(path.join(hidden, "keys"))};
    const sample = () => appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: "a", input: "i", output: "o", scores: { s: 1 } }) + "\\n");
    ${program}`);
  const experiment = await workbench.api("POST", `${route}/experiments`, { title: "links", command: "node a.mjs", inputs: { code: ["a.mjs"] } });
  const version = await workbench.api("POST", `${route}/experiments/${experiment.id}/versions`, {});
  const run = await workbench.api("POST", `${route}/versions/${version.id}/runs`, { clientId: "one" });
  return { folder, hidden, route, run, records: path.join(folder, ".workbench/research/runs", run.id) };
}
const ended = ({ route, run }) => until("the run to end", () => workbench.api("GET", `${route}/runs/${run.id}`), (item) => !["starting", "running", "stopping"].includes(item.status));
/** Everything the app says of a run, as text. */
async function told({ route, run }) {
  const read = async (what) => JSON.stringify((await workbench.call("GET", `${route}/runs/${run.id}/${what}`)).body ?? null);
  return (await Promise.all(["samples", "log", "log?stream=stderr", "metrics", "evidence", "summary", "output", "output?path=id_fake"].map(read))).join("\n");
}

test("a link in place of a record or of the output folder leads nowhere, while the program runs and after", { skip: process.platform === "win32" }, async () => {
  const it = await study(`for (const name of ["stderr.log", "samples.jsonl", "metrics.jsonl", "report.jsonl"]) { rmSync(path.join(run, name), { force: true }); symlinkSync(path.join(keys, "id_fake"), path.join(run, name)); }
    rmSync(out, { recursive: true }); symlinkSync(keys, out); console.log("ready"); setTimeout(() => {}, 2500);`);
  await until("the links to be there", async () => (await workbench.call("GET", `${it.route}/runs/${it.run.id}/log`)).body.text, (text) => /ready/.test(text ?? ""));
  assert.doesNotMatch(await told(it), new RegExp(SECRET), "while it runs");
  const run = await ended(it);
  assert.equal(run.status, "protocol_error", "it left no samples of its own");
  assert.match(run.warnings.at(-1), /put a link, a pipe or a folder in place of samples\.jsonl, metrics\.jsonl, report\.jsonl, stderr\.log\./);
  const said = await told(it);
  assert.doesNotMatch(said, new RegExp(SECRET));
  assert.doesNotMatch(said, /"path":"id_fake"/, "not even the names of what is there");
  assert.equal(await readFile(path.join(it.hidden, "keys", "id_fake"), "utf8"), SECRET, "what they led to is untouched");
});

test("a run whose records are links in a project that came from somewhere else is not read through them", { skip: process.platform === "win32" }, async () => {
  const it = await study(`sample(); console.log("done");`);
  assert.equal((await ended(it)).status, "completed");
  for (const name of ["stdout.log", "samples.jsonl"]) {
    await unlink(path.join(it.records, name));
    await symlink(path.join(it.hidden, "keys", "id_fake"), path.join(it.records, name));
  }
  const answer = await workbench.call("GET", `${it.route}/runs/${it.run.id}/log`);
  assert.equal(answer.status, 403, JSON.stringify(answer.body));
  assert.match(answer.body.error, /stdout\.log is a link/);
  assert.doesNotMatch(await told(it), new RegExp(SECRET));
});

test("a pipe or a folder in place of a record, and a letter cut in two, keep no run going and the app opens again", { skip: process.platform === "win32" }, async () => {
  const bed = await study(`
    const { execFileSync } = await import("node:child_process"); const { mkdirSync } = await import("node:fs");
    sample(); rmSync(run + "/metrics.jsonl", { force: true }); execFileSync("mkfifo", [run + "/metrics.jsonl"]); rmSync(run + "/stderr.log", { force: true }); mkdirSync(run + "/stderr.log");
    // Lines of Chinese past the limit, so that some letter lies across it whatever its place.
    const line = JSON.stringify({ kind: "config", note: "字".repeat(3001) }) + "\\n"; appendFileSync(run + "/report.jsonl", line.repeat(120));`);
  const run = await ended(bed);
  assert.equal(run.status, "completed", JSON.stringify(run));
  assert.match(run.warnings.at(-1), /metrics\.jsonl, stderr\.log/);
  const evidence = await workbench.api("GET", `${bed.route}/runs/${run.id}/evidence`);
  assert.match(evidence.reported.problems[0], /longer than 1 MiB/);
});
