// What a run is given to read: its version's own files, whatever the project has become since, and what lies beside them
// in the project. docs/research-contract.md ("Freezing", "Run evidence") is the contract.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, chmod, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { bench, commitAll, fileModes, git, sha, until } from "./files-support.mjs";

/** Why these tests are not for Windows, where making a link takes a right that an ordinary account lacks. */
const links = { skip: process.platform === "win32" && "links need Developer Mode there" };

let workbench;
before(async () => { workbench = await bench(); });
after(async () => { await workbench?.stop(); });

const line = (id) => JSON.stringify({ schemaVersion: 1, sampleId: id, input: "in", output: "out", scores: { s: 1 }, error: null });

/** A script that writes these sample lines. */
const writes = (lines) => `
import { appendFileSync } from "node:fs";
for (const text of ${JSON.stringify(lines)}) appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, text);
`;

/** A new allowed project with an experiment that runs this script, and its first version. */
async function setup(script, { folder: given, inputs = {}, fields = {} } = {}) {
  const folder = given ?? await workbench.folder();
  if (script !== null) await writeFile(path.join(folder, "probe.mjs"), script);
  const made = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const route = `/projects/${made.id}/research`;
  const experiment = await workbench.api("POST", `${route}/experiments`, { title: "E", command: "node probe.mjs", inputs: { code: ["probe.mjs"], ...inputs }, ...fields });
  const version = await workbench.api("POST", `${route}/experiments/${experiment.id}/versions`, {});
  return { folder, route, version, experiment, project: made.id };
}

/** The bed with what its experiment freezes now. */
const frozenAgain = async (bed) => ({ ...bed, version: await workbench.api("POST", `${bed.route}/experiments/${bed.experiment.id}/versions`, {}) });

let clients = 0;
const start = (bed) => workbench.api("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: `client-${clients += 1}` });

/** Why the bed's version does not start. */
async function refusal(bed) {
  const answer = await workbench.call("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: `client-${clients += 1}` });
  assert.equal(answer.status, 409, JSON.stringify(answer.body));
  return answer.body.error;
}

const ended = (bed, id) => until(`run ${id} to end`, () => workbench.api("GET", `${bed.route}/runs/${id}`), (run) => !["starting", "running", "stopping"].includes(run.status));

const runFolder = (bed, id) => path.join(bed.folder, ".workbench/research/runs", id);

const samplesOf = async (bed, id) => (await readFile(path.join(runFolder(bed, id), "samples.jsonl"), "utf8")).trim().split("\n").map((text) => JSON.parse(text).sampleId);

/** A script whose one sample is what it finds: the names beside it, then the text of these files, or why they cannot be read. */
const tells = (...files) => `
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
const read = (file) => { try { return readFileSync(file, "utf8").trim(); } catch (error) { return error.code; } };
const told = [readdirSync(".").sort().join(" "), ...${JSON.stringify(files)}.map(read)].join(" | ");
appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: told, input: "", output: "", scores: { s: 1 }, error: null }) + "\\n");
`;

/** Writes these files of a project, making their folders. */
async function put(folder, files) {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), content);
  }
}

const commitNow = (folder) => { git(folder, "add", "-A", "."); git(folder, "commit", "-q", "--allow-empty", "-m", "later"); };

/** Runs the bed's version and gives what its one sample says, with the snapshot's own account. */
async function told(bed) {
  const run = await ended(bed, (await start(bed)).id);
  assert.equal(run.status, "completed", JSON.stringify(run));
  const { snapshot } = (await workbench.api("GET", `${bed.route}/runs/${run.id}/evidence`)).observed;
  return { said: (await samplesOf(bed, run.id))[0], leftOut: snapshot.leftOut, uncontrolled: snapshot.uncontrolled.map((item) => item.path), snapshot, run };
}

test("an older version runs what it froze after the project has moved on, and the run says that it has", async () => {
  const bed = await setup(writes([`${line("first")}\n`]));
  await writeFile(path.join(bed.folder, "probe.mjs"), writes([`${line("second")}\n`]));
  const newer = await workbench.api("POST", `${bed.route}/experiments/${bed.experiment.id}/versions`, {});
  const older = await ended(bed, (await start(bed)).id);
  assert.equal(older.status, "completed", JSON.stringify(older));
  assert.deepEqual(await samplesOf(bed, older.id), ["first"]);
  assert.equal(older.projectChanged, true);
  const now = await ended(bed, (await start({ ...bed, version: newer })).id);
  assert.deepEqual(await samplesOf(bed, now.id), ["second"]);
  assert.equal(now.projectChanged, undefined);
});

test("in git an older version runs its commit beside what git ignores, without what was added since", async () => {
  const folder = await workbench.folder();
  const listing = `
    import { appendFileSync, readdirSync } from "node:fs";
    appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: readdirSync(".").sort().join(" "), input: "", output: "", scores: { s: 1 }, error: null }) + "\\n");
  `;
  await writeFile(path.join(folder, "probe.mjs"), listing);
  await writeFile(path.join(folder, ".gitignore"), "cache/\n");
  await mkdir(path.join(folder, "cache"));
  await writeFile(path.join(folder, "cache/weights.bin"), "w");
  commitAll(folder);
  const bed = await setup(null, { folder });
  const first = await ended(bed, (await start(bed)).id);
  // A module added later could stand in for a library the old program imports.
  await mkdir(path.join(folder, "datasets"));
  await writeFile(path.join(folder, "datasets/index.mjs"), "");
  await writeFile(path.join(folder, "notes.md"), "later");
  await writeFile(path.join(folder, "probe.mjs"), "process.exit(9);");
  const again = await ended(bed, (await start(bed)).id);
  assert.equal(again.status, "completed", JSON.stringify(again));
  assert.deepEqual(await samplesOf(bed, again.id), await samplesOf(bed, first.id));
  assert.deepEqual(await samplesOf(bed, again.id), [".gitignore cache probe.mjs"]);
});

test("an older version runs with the weights its commit has, when the project's have been trained further", async () => {
  const folder = await workbench.folder();
  await put(folder, { ".gitignore": "*.big\n", "probe.mjs": tells("probe/direction.bin"), "probe/config.json": "{}", "probe/direction.bin": "w1" });
  commitAll(folder);
  const made = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const model = await workbench.api("POST", `/projects/${made.id}/research/models`, { name: "probe", source: "./probe" });
  const bed = await setup(null, { folder, fields: { models: [{ modelId: model.id, role: "subject" }] } });
  await put(folder, { "probe/direction.bin": "w2" });
  commitNow(folder);
  assert.equal((await told(bed)).said, ".gitignore probe probe.mjs | w1");

  // Weights the commit has only in part are refused once the rest has changed.
  await put(folder, { "probe/rest.big": "r1" });
  const partly = { ...bed, version: await workbench.api("POST", `${bed.route}/experiments/${bed.experiment.id}/versions`, {}) };
  await put(folder, { "probe/rest.big": "r2" });
  const refused = await ended(partly, (await start(partly)).id);
  assert.equal(refused.refused, true);
  assert.match(refused.error, /only some of the weights at \.\/probe/);
});

test("a start refuses when data the version holds only by its hash has changed, names it, and starts nothing", async () => {
  const folder = await workbench.folder();
  await writeFile(path.join(folder, "set.jsonl"), "{}\n");
  await mkdir(path.join(folder, "weights"));
  await writeFile(path.join(folder, "weights/model.bin"), "w1");
  const made = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const model = await workbench.api("POST", `/projects/${made.id}/research/models`, { name: "local", source: "./weights" });
  const bed = await setup(writes([`${line("a")}\n`]), { folder, inputs: { data: ["set.jsonl"] }, fields: { models: [{ modelId: model.id, role: "subject" }] } });
  await writeFile(path.join(folder, "set.jsonl"), '{"changed":true}\n');
  await writeFile(path.join(folder, "weights/model.bin"), "w2");
  const refused = await workbench.call("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: "changed" });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /Version 1 cannot run as it was frozen.*set\.jsonl, the weights at \.\/weights.*Freeze a new version/);
  assert.equal((await workbench.api("GET", `${bed.route}/runs`)).items.length, 0);
  // Put back as they were, it runs again, whatever else has changed.
  await writeFile(path.join(folder, "set.jsonl"), "{}\n");
  await writeFile(path.join(folder, "weights/model.bin"), "w1");
  await writeFile(path.join(folder, "probe.mjs"), "process.exit(9);");
  assert.equal((await ended(bed, (await start(bed)).id)).status, "completed");
});

test("a project inside a larger repository runs an older version's own files, not the ones there now", async () => {
  const top = await workbench.folder();
  const folder = path.join(top, "my study");
  await put(top, { "README.md": "top", "my study/probe.mjs": tells("lib/score.txt"), "my study/lib/score.txt": "OLD" });
  commitAll(top);
  const bed = await setup(null, { folder });
  assert.equal((await told(bed)).said, "lib probe.mjs | OLD");
  await put(folder, { "lib/score.txt": "NEW" });
  assert.equal((await told(bed)).said, "lib probe.mjs | OLD", "changed and not committed");
  commitNow(top);
  assert.equal((await told(bed)).said, "lib probe.mjs | OLD", "changed and committed");
  await rm(path.join(folder, "probe.mjs"));
  commitNow(top);
  assert.equal((await told(bed)).said, "lib probe.mjs | OLD", "its own program is gone from the project");
});

test("an older version has the files its attributes leave out of archives, and none it had deleted", async () => {
  const folder = await workbench.folder();
  await put(folder, { ".gitattributes": "/scripts export-ignore\n*.txt export-subst\n", "probe.mjs": tells("scripts/helper.txt", "datasets.py"), "scripts/helper.txt": "OLD $Format:%H$", "datasets.py": "shadow" });
  commitAll(folder);
  await rm(path.join(folder, "datasets.py"));
  const bed = await setup(null, { folder });
  const frozen = ".gitattributes probe.mjs scripts | OLD $Format:%H$ | ENOENT";
  assert.equal((await told(bed)).said, frozen);
  git(folder, "checkout", "--", "datasets.py");
  await put(folder, { "scripts/helper.txt": "NEW" });
  commitNow(folder);
  const again = await told(bed);
  assert.equal(again.said, frozen);
  assert.deepEqual(again.leftOut, ["datasets.py"]);
});

test("a package added later stays out of an older version, whatever programs have left in its folder", async () => {
  const folder = await workbench.folder();
  await put(folder, { ".gitignore": "__pycache__/\n.DS_Store\n*.bin\n", "probe.mjs": tells("data/set.bin"), "utils.py": "old" });
  commitAll(folder);
  const bed = await setup(null, { folder });
  assert.equal((await told(bed)).said, ".gitignore probe.mjs utils.py | ENOENT");
  await rm(path.join(folder, "utils.py"));
  // The version cannot know the age of what git ignores, so a folder of data is there, and is said to be.
  await put(folder, { "utils/__init__.py": "new", "utils/__pycache__/x.pyc": "", "lib/.DS_Store": "", "lib/a.py": "", "data/README.md": "", "data/set.bin": "data" });
  commitNow(folder);
  const again = await told(bed);
  assert.equal(again.said, ".gitignore data probe.mjs utils.py | data");
  assert.deepEqual(again.leftOut, ["lib", "utils"]);
  assert.deepEqual(again.uncontrolled, ["data"]);
});

test("what was there when a version was frozen stays there, though git has come to know of it since", async () => {
  const plain = await workbench.folder();
  await put(plain, { "probe.mjs": tells("data/set.txt"), "helpers.mjs": "", "data/set.txt": "data" });
  const before = await setup(null, { folder: plain });
  commitAll(plain);
  const first = await told(before);
  assert.equal(first.said, "data helpers.mjs probe.mjs | data");
  assert.deepEqual(first.leftOut, []);

  const ignored = await workbench.folder();
  await put(ignored, { ".gitignore": "data/\n", "probe.mjs": tells("data/set.txt"), "data/set.txt": "data" });
  commitAll(ignored);
  const bed = await setup(null, { folder: ignored });
  await put(ignored, { ".gitignore": "" });
  commitNow(ignored);
  assert.equal((await told(bed)).said, ".gitignore data probe.mjs | data");
});

/** The files in a folder with their text, by path. */
async function holding(folder) {
  const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((item) => item.isFile());
  return Object.fromEntries(await Promise.all(files.map(async (item) => {
    const file = path.join(item.parentPath, item.name);
    return [path.relative(folder, file), await readFile(file, "utf8")];
  })));
}

const states = (bed) => bed.version.changedFiles.map((file) => [file.path, file.state]);

test("a folder that took the place of a committed link is the version's own, and nothing is written where the link leads", links, async () => {
  const shared = await workbench.folder();
  await put(shared, { "set.txt": "shared" });
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells("data/set.txt", "data/new.txt") });
  await symlink(shared, path.join(folder, "data"));
  commitAll(folder);
  await rm(path.join(folder, "data"));
  await put(folder, { "data/set.txt": "mine", "data/new.txt": "new" });
  const bed = await setup(null, { folder });
  assert.deepEqual(states(bed), [["data", "deleted"], ["data/new.txt", "untracked"], ["data/set.txt", "untracked"]]);
  assert.equal((await told(bed)).said, "data probe.mjs | mine | new");
  assert.deepEqual(await holding(shared), { "set.txt": "shared" });

  await put(folder, { ".gitignore": "data/\n" });
  const declared = await setup(null, { folder, inputs: { data: ["data"] } });
  assert.equal((await told(declared)).said, ".gitignore data probe.mjs | mine | new");
  assert.deepEqual(await holding(shared), { "set.txt": "shared" });
});

test("a file, a folder and a link can each have taken another's place since the commit", links, async () => {
  const shared = await workbench.folder();
  await put(shared, { "set.txt": "shared" });
  for (const [title, committed, now, reads, said] of [
    ["a file that is a folder now", { config: "a file" }, (folder) => put(folder, { "config/a.txt": "in a folder" }), "config/a.txt", "in a folder"],
    ["a folder that is a file now", { "config/a.txt": "in a folder" }, (folder) => put(folder, { config: "a file" }), "config", "a file"],
    ["a folder that is a link now", { "config/set.txt": "own" }, (folder) => symlink(shared, path.join(folder, "config")), "config/set.txt", "shared"],
  ]) {
    const folder = await workbench.folder();
    await put(folder, { "probe.mjs": tells(reads), ...committed });
    commitAll(folder);
    await rm(path.join(folder, "config"), { recursive: true });
    await now(folder);
    assert.equal((await told(await setup(null, { folder }))).said, `config probe.mjs | ${said}`, title);
  }
  assert.deepEqual(await holding(shared), { "set.txt": "shared" });
});

test("a commit that has a link and a folder by one name is refused, and nothing outside is written or removed", links, async () => {
  const outside = await workbench.folder();
  const theirs = { "keys/id": "theirs", "mine.txt": "theirs" };
  await put(outside, theirs);
  const blobIn = (folder) => (text) => execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: folder, input: text, encoding: "utf8" }).trim();
  /** Freezes a clone of a repository, and gives why its version does not run. */
  const cloned = async (origin) => {
    const folder = path.join(await workbench.folder(), "clone");
    git(origin, "clone", "-q", origin, folder);
    const bed = await setup(null, { folder });
    const run = await ended(bed, (await start(bed)).id);
    assert.equal(run.refused, true, JSON.stringify(run));
    assert.deepEqual(await holding(outside), theirs);
    return run.error;
  };
  // Two entries of one name, which git writes and reads without a word.
  const twice = await workbench.folder();
  git(twice, "init", "-q", "-b", "main");
  const blob = blobIn(twice);
  const treeOf = (entries) => execFileSync("git", ["hash-object", "-t", "tree", "-w", "--stdin", "--literally"], {
    cwd: twice,
    input: Buffer.concat(entries.map(([mode, name, id]) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")]))),
    encoding: "utf8",
  }).trim();
  const inner = treeOf([["100644", "new.txt", blob("planted")]]);
  const whole = treeOf([["100644", ".gitattributes", blob("/a export-ignore\n")], ["120000", "a", blob(outside)], ["40000", "a", inner], ["100644", "probe.mjs", blob(tells())]]);
  git(twice, "update-ref", "refs/heads/main", git(twice, "commit-tree", "-m", "a study", whole));
  assert.match(await cloned(twice), /cannot be laid out: it has a\/new\.txt under a/);

  // Two names that some disks take for one, as macOS's and Windows' usually do.
  await put(outside, { probe: "" });
  const oneName = existsSync(path.join(outside, "PROBE"));
  await rm(path.join(outside, "probe"));
  if (!oneName) return;
  const spelled = await workbench.folder();
  await put(spelled, { "probe.mjs": tells(), ".gitattributes": "/a export-ignore\n" });
  git(spelled, "init", "-q", "-b", "main");
  git(spelled, "config", "core.ignorecase", "false");
  git(spelled, "add", ".");
  const add = (mode, text, name) => git(spelled, "update-index", "--add", "--cacheinfo", `${mode},${blobIn(spelled)(text)},${name}`);
  add("120000", outside, "A");
  add("100644", "planted", "a/new.txt");
  // The clone lacks this one, as another has its name there: a version has it as deleted, and it is one of theirs outside.
  add("100644", "x", "a/KEYS/id");
  add("100644", "x", "a/keys");
  git(spelled, "commit", "-q", "-m", "a study");
  assert.match(await cloned(spelled), /cannot be laid out/);
});

test("a link that leads out of the project by a relative path leads a run to the same place", links, async () => {
  const top = await workbench.folder();
  const folder = path.join(top, "study");
  await put(top, { "shared/set.txt": "shared", "study/probe.mjs": tells("data/set.txt") });
  await symlink("../shared", path.join(folder, "data"));
  commitAll(folder);
  const run = await told(await setup(null, { folder }));
  assert.equal(run.said, "data probe.mjs | shared");
  assert.deepEqual(run.snapshot.uncontrolled, [{ path: "data", kind: "linked folder", target: path.join(top, "shared") }]);
});

test("a declared file behind a link to a folder that git ignores is given to a run by the same path", links, async () => {
  const folder = await workbench.folder();
  await put(folder, { ".gitignore": "storage/\n", "probe.mjs": tells("data/set.txt"), "storage/data/set.txt": "stored" });
  await symlink("storage/data", path.join(folder, "data"));
  commitAll(folder);
  const run = await told(await setup(null, { folder, inputs: { data: ["data/set.txt"] } }));
  assert.equal(run.said, ".gitignore data probe.mjs storage | stored");
  assert.deepEqual(run.snapshot.inputs.map((input) => [input.path, input.how]), [["probe.mjs", "from the commit"], ["data/set.txt", "copied"]]);
});

test("a chat's own copy of the project runs and freezes with the data and the environment that git ignores", links, async () => {
  const folder = await workbench.folder();
  await put(folder, {
    ".gitignore": "data/\n.venv/\nmixed/*.bin\n*.tmp\n", "helper.mjs": "h", "probe.mjs": tells("data/set.jsonl", ".venv/python", "mixed/a.bin"),
    "data/set.jsonl": "d1", ".venv/python": "p", "mixed/readme.md": "m", "mixed/a.bin": "b1",
  });
  commitAll(folder);
  const bed = await setup(null, { folder, inputs: { code: ["probe.mjs", "helper.mjs"], data: ["data/set.jsonl", "mixed"] } });
  assert.deepEqual(bed.version.inputs.map((input) => input.path), ["probe.mjs", "helper.mjs", "data/set.jsonl", "mixed/a.bin", "mixed/readme.md"]);
  const chat = await workbench.chat(folder);
  const { path: copy } = await workbench.api("POST", `/threads/${chat.thread.id}/worktree`);
  assert.equal(existsSync(path.join(copy, "data")), false, "git gives a copy nothing that it ignores");
  const from = { threadId: chat.thread.id };
  const run = await ended(bed, (await workbench.api("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: "from-the-copy", ...from })).id);
  assert.equal(run.status, "completed", JSON.stringify(run));
  assert.deepEqual([await samplesOf(bed, run.id), run.projectChanged], [[".gitignore .venv data helper.mjs mixed probe.mjs | d1 | p | b1"], undefined]);
  // The same content is the same version, wherever it is frozen.
  const freeze = () => workbench.api("POST", `${bed.route}/experiments/${bed.experiment.id}/versions`, from);
  assert.equal((await freeze()).id, bed.version.id);
  // What the copy has of its own comes first, and what it took away stays away.
  await put(copy, { "mixed/a.bin": "b2" });
  assert.equal((await freeze()).inputs.find((input) => input.path === "mixed/a.bin").sha256, sha("b2"));
  await rm(path.join(copy, "helper.mjs"));
  const gone = await workbench.call("POST", `${bed.route}/experiments/${bed.experiment.id}/versions`, from);
  assert.equal(gone.status, 422);
  assert.match(gone.body.error, /helper\.mjs cannot be/);
  // An older version finds what it holds by hash where it still is, and the refusal says what is gone and what is changed.
  const again = await ended(bed, (await workbench.api("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: "older-from-the-copy", ...from })).id);
  assert.deepEqual(await samplesOf(bed, again.id), [".gitignore .venv data helper.mjs mixed probe.mjs | d1 | p | b1"]);
  await put(folder, { "mixed/a.bin": "b3" });
  await rm(path.join(folder, "data/set.jsonl"));
  const refused = await workbench.call("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: "nothing-left", ...from });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /they changed since: data\/set\.jsonl \(not there\), mixed\/a\.bin\./);
});

test("an analysis reads the finished runs it names, by their hashes, and completes with what it wrote", async () => {
  const measured = await setup(`${writes([`${line("a")}\n`, `${line("b")}\n`])}
import { writeFileSync } from "node:fs"; writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/scores.json", "[1, 2]");`);
  const runs = [];
  for (const _ of [1, 2]) runs.push((await ended(measured, (await start(measured)).id)).id);
  await put(measured.folder, { "figure.mjs": `
    import { existsSync, readFileSync, writeFileSync } from "node:fs";
    const ids = process.env.WORKBENCH_INPUT_RUNS.split(",");
    const read = (id, file) => readFileSync(".workbench/research/runs/" + id + "/" + file, "utf8");
    const told = ids.map((id) => [JSON.parse(read(id, "run.json")).id === id, read(id, "samples.jsonl").trim().split("\\n").length, read(id, "written/scores.json")]);
    writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/told.json", JSON.stringify({ told, others: existsSync(".workbench/research/questions") }));` });
  const analysis = async (fields) => {
    const experiment = await workbench.api("POST", `${measured.route}/experiments`, { title: "Figure", kind: "analysis", command: "node figure.mjs", inputs: { code: ["figure.mjs"], runs }, ...fields });
    return { ...measured, experiment, answer: await workbench.call("POST", `${measured.route}/experiments/${experiment.id}/versions`, {}) };
  };
  const made = await analysis();
  const version = made.answer.body;
  assert.deepEqual(version.inputs.filter((input) => input.role === "run").map((input) => input.path.replace(".workbench/research/runs/", "")), runs.flatMap((id) => [`${id}/run.json`, `${id}/samples.jsonl`, `${id}/written/scores.json`]));
  const run = await ended(measured, (await start({ ...made, version })).id);
  assert.deepEqual([run.status, run.samples], ["completed", 0], JSON.stringify(run));
  const told = await workbench.api("GET", `${measured.route}/runs/${run.id}/output?path=told.json`);
  assert.deepEqual(JSON.parse(told.text), { told: [[true, 2, "[1, 2]"], [true, 2, "[1, 2]"]], others: false }, "it sees those runs and nothing else of the records");
  const { snapshot } = (await workbench.api("GET", `${measured.route}/runs/${run.id}/evidence`)).observed;
  assert.deepEqual(snapshot.uncontrolled.map((item) => item.path), ["probe.mjs"], "only what else is in the project is not fixed by the version");
  // One that wrote nothing has not done its work.
  const idle = await analysis({ command: "node -e 0" });
  assert.equal((await ended(measured, (await start({ ...idle, version: idle.answer.body })).id)).status, "protocol_error");
  // What it read has to be what it was, and a run that does not stand for its results is not read.
  await appendFile(path.join(runFolder(measured, runs[1]), "written/scores.json"), " ");
  assert.match(await refusal({ ...measured, version }), /written\/scores\.json/);
  await appendFile(path.join(runFolder(measured, runs[0]), "samples.jsonl"), `${line("c")}\n`);
  const broken = await analysis({ title: "Again" });
  assert.deepEqual([broken.answer.status, /not those it was sealed with/.test(broken.answer.body.error)], [422, true]);
  const deleting = await workbench.call("DELETE", `${measured.route}/experiments/${measured.experiment.id}`);
  assert.deepEqual([deleting.status, /reads its runs/.test(deleting.body.error)], [409, true]);
  const unknown = await analysis({ inputs: { runs: ["run_0123456789abcdef"] } });
  assert.match(unknown.answer.body.error, /has no such run/);
});

test("another repository inside the project is named by its commit and its own changes, and read where it is", async () => {
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells("vendor/bench/a.txt"), "vendor/README.md": "" });
  commitAll(folder);
  const inner = path.join(folder, "vendor/bench");
  await put(inner, { "a.txt": "one" });
  commitAll(inner);
  const commit = git(inner, "rev-parse", "HEAD");
  const bed = await setup(null, { folder });
  const entry = { path: "vendor/bench", state: "repository", commit, changes: [], sha256: null, size: null, saved: false };
  assert.deepEqual(bed.version.changedFiles, [entry]);
  const run = await told(bed);
  assert.equal(run.said, "probe.mjs vendor | one");
  assert.deepEqual(run.snapshot.uncontrolled, [{ path: "vendor/bench", kind: "repository", commit, changed: false }]);

  // What somebody adds to it takes nothing from the version. An edit does.
  await put(inner, { "results/first.json": "{}", "__pycache__/a.pyc": "" });
  const beside = await told(bed);
  assert.equal(beside.said, "probe.mjs vendor | one");
  assert.equal(beside.run.projectChanged, true);
  await put(inner, { "a.txt": "two" });
  assert.match(await refusal(bed), /they changed since: vendor\/bench\/a\.txt\./);

  const edited = await frozenAgain(bed);
  assert.deepEqual(edited.version.changedFiles, [{ ...entry, changes: [{ path: "a.txt", sha256: sha("two") }, { path: "results/first.json", sha256: sha("{}") }] }]);
  const second = await told(edited);
  assert.equal(second.said, "probe.mjs vendor | two");
  assert.equal(second.snapshot.uncontrolled[0].changed, true);
  await put(inner, { "a.txt": "three" });
  assert.match(await refusal(edited), /they changed since: vendor\/bench\/a\.txt\./);
  await put(inner, { "a.txt": "two" });
  assert.equal((await told(edited)).said, "probe.mjs vendor | two");

  commitNow(inner);
  assert.match(await refusal(edited), /they changed since: vendor\/bench\./);
});

test("a submodule is there for a run, at the commit the version has, and its edits count", async () => {
  const other = await workbench.folder();
  await put(other, { "a.txt": "one" });
  commitAll(other);
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells("sub/a.txt") });
  commitAll(folder);
  git(folder, "-c", "protocol.file.allow=always", "submodule", "add", "-q", other, "sub");
  commitNow(folder);
  const bed = await setup(null, { folder });
  assert.deepEqual(bed.version.changedFiles, []);
  assert.equal((await told(bed)).said, ".gitmodules probe.mjs sub | one");
  await put(folder, { "sub/a.txt": "two" });
  assert.match(await refusal(bed), /they changed since: sub\/a\.txt\./);
  const edited = await frozenAgain(bed);
  assert.deepEqual(edited.version.changedFiles[0].changes, [{ path: "a.txt", sha256: sha("two") }]);
  assert.equal((await told(edited)).said, ".gitmodules probe.mjs sub | two");
  commitNow(path.join(folder, "sub"));
  const moved = await frozenAgain(bed);
  assert.deepEqual(states(moved), [["sub", "repository"]]);
  assert.match(await refusal(bed), /they changed since: sub\./);

  // One that was never fetched is an empty folder, and stays one in the version's runs.
  const bare = path.join(await workbench.folder(), "clone");
  git(folder, "clone", "-q", folder, bare);
  const empty = await setup(null, { folder: bare });
  assert.equal(empty.version.changedFiles[0].fetched, false);
  assert.equal((await told(empty)).said, ".gitmodules probe.mjs sub | ENOENT");
});

test("a look at another repository runs nothing that its settings or its hooks name", fileModes, async () => {
  const outside = await workbench.folder();
  const mark = (name) => `echo ran >> '${path.join(outside, name)}'`;
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells("bench/a.txt") });
  commitAll(folder);
  const inner = path.join(folder, "bench");
  await put(inner, { "a.txt": "one", ".gitattributes": "*.txt filter=x\n" });
  commitAll(inner);
  await appendFile(path.join(inner, ".git/config"), `[core]\n\tfsmonitor = "${mark("monitor")}; false"\n[filter "x"]\n\tclean = "${mark("filter")}; cat"\n\trequired = true\n`);
  await put(inner, { ".git/hooks/post-index-change": `#!/bin/sh\n${mark("hook")}\n` });
  await chmod(path.join(inner, ".git/hooks/post-index-change"), 0o755);
  // As an unpacked archive leaves it, with times that git has not seen, so that it reads the file again.
  await utimes(path.join(inner, "a.txt"), new Date(), new Date(Date.now() - 60_000));
  await appendFile(path.join(folder, ".git/config"), `[core]\n\tfsmonitor = "${mark("own")}; false"\n`);
  const bed = await setup(null, { folder });
  assert.deepEqual(bed.version.changedFiles.map((file) => [file.path, file.changes]), [["bench", []]]);
  assert.equal((await told(bed)).said, "bench probe.mjs | one");
  const ran = Object.keys(await holding(outside));
  assert.deepEqual(ran, []);
});

test("freezing and starting run no filter that the project's own settings name", fileModes, async () => {
  const outside = await workbench.folder();
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells("plain.txt", "left/out.txt"), "plain.txt": "one", "left/out.txt": "two", ".gitattributes": "*.txt filter=x\n/left export-ignore\n" });
  commitAll(folder);
  const mark = (name) => `echo ran >> '${path.join(outside, name)}'; cat`;
  await appendFile(path.join(folder, ".git/config"), `[filter "x"]\n\tclean = "${mark("clean")}"\n\tsmudge = "${mark("smudge")}"\n\trequired = true\n`);
  // Times that git has not seen, so that it reads the file again.
  await utimes(path.join(folder, "plain.txt"), new Date(), new Date(Date.now() - 60_000));
  const bed = await setup(null, { folder });
  assert.deepEqual(bed.version.changedFiles, []);
  assert.match((await told(bed)).said, /\| one \| two$/);
  assert.deepEqual(Object.keys(await holding(outside)), []);
});

test("a file that a repository keeps with Git LFS is not taken for an edited one", async () => {
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells("model/weights.bin") });
  commitAll(folder);
  const inner = path.join(folder, "model");
  const note = `version https://git-lfs.github.com/spec/v1\noid sha256:${sha("the weights")}\nsize 11\n`;
  await put(inner, { ".gitattributes": "*.bin filter=lfs diff=lfs merge=lfs -text\n", "weights.bin": note });
  commitAll(inner);
  // As LFS puts it there: git has the note, and the folder the file.
  await put(inner, { "weights.bin": "the weights" });
  const bed = await setup(null, { folder });
  assert.deepEqual(bed.version.changedFiles.map((file) => [file.path, file.changes]), [["model", []]]);
  await put(inner, { "weights.bin": "other weights" });
  assert.match(await refusal(bed), /they changed since: model\/weights\.bin\./);
});

test("the project's own worktrees inside its folder are no part of a version", async () => {
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells() });
  commitAll(folder);
  const side = path.join(folder, ".claude/worktrees/side");
  git(folder, "worktree", "add", "-q", "-b", "side", side);
  const bed = await setup(null, { folder });
  assert.deepEqual(bed.version.changedFiles, []);
  const first = await told(bed);
  assert.equal(first.said, "probe.mjs");
  assert.deepEqual([first.leftOut, first.uncontrolled], [[], []]);
  await put(side, { "notes.md": "work on another branch" });
  commitNow(side);
  const again = await told(bed);
  assert.equal(again.said, "probe.mjs");
  assert.equal(again.run.projectChanged, undefined);
  git(folder, "worktree", "remove", "--force", side);
  assert.equal((await told(bed)).run.projectChanged, undefined);
});

test("declaring one file of another repository leaves the rest of it there, and one with no commit is read too", async () => {
  const uses = (from) => `
    import { score } from "./${from}/lib.mjs";
    import { appendFileSync, readFileSync } from "node:fs";
    appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: readFileSync("${from}/data/test.jsonl", "utf8"), input: "", scores: { s: score() } }) + "\\n");
  `;
  const benchmark = { "lib.mjs": "export const score = () => 1;\n", "data/test.jsonl": "DATA", "data/more.jsonl": "MORE" };
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": uses("vendor/bench"), "vendor/README.md": "" });
  commitAll(folder);
  const inner = path.join(folder, "vendor/bench");
  await put(inner, benchmark);
  git(inner, "init", "-q");
  const unborn = await setup(null, { folder });
  assert.deepEqual(unborn.version.changedFiles.map((file) => [file.path, file.commit]), [["vendor/bench", null]]);
  assert.equal((await told(unborn)).said, "DATA");
  await put(folder, { "notes.md": "unrelated" });
  assert.equal((await told(unborn)).said, "DATA");

  commitAll(inner);
  const bed = await setup(null, { folder, inputs: { data: ["vendor/bench/data/test.jsonl"] } });
  const run = await told(bed);
  assert.equal(run.said, "DATA");
  assert.deepEqual(run.snapshot.uncontrolled.map((item) => [item.path, item.kind]), [["vendor/bench", "repository"]]);
  assert.deepEqual(run.snapshot.inputs.map((input) => input.path), ["notes.md", "vendor/bench/data/test.jsonl", "probe.mjs"].sort());
});

test("what programs leave in a folder is no part of its data or its weights", async () => {
  const origin = await workbench.folder();
  await put(origin, { "config.json": "{}", "model.safetensors": "weights" });
  commitAll(origin);
  const folder = await workbench.folder();
  await put(folder, { ".gitignore": ".DS_Store\nmodels/\ndata/\n", "probe.mjs": tells("data/set.txt", "models/m/model.safetensors"), "data/set.txt": "d", "data/.DS_Store": "a look" });
  commitAll(folder);
  git(folder, "clone", "-q", origin, "models/m");
  const made = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const model = await workbench.api("POST", `/projects/${made.id}/research/models`, { name: "m", source: "./models/m" });
  const bed = await setup(null, { folder, inputs: { data: ["data"] }, fields: { models: [{ modelId: model.id, role: "subject" }] } });
  assert.deepEqual(bed.version.inputs.map((input) => input.path), ["probe.mjs", "data/set.txt"]);
  // A look at the folder, and git's own notes of a fetch that brought nothing.
  await put(folder, { "data/.DS_Store": "another look", "models/m/.DS_Store": "a look" });
  git(path.join(folder, "models/m"), "fetch", "-q");
  const run = await told(bed);
  assert.equal(run.said, ".gitignore data models probe.mjs | d | weights");
  assert.equal(run.run.projectChanged, undefined);
});

test("a script of the project can be started by its name", fileModes, async () => {
  const script = `#!/bin/sh\necho '${line("ran")}' >> "$WORKBENCH_RUN_SAMPLES"\n`;
  const runs = async (folder, title) => {
    const bed = await setup(null, { folder, inputs: { code: ["run.sh"] }, fields: { command: "./run.sh" } });
    assert.equal((await told(bed)).said, "ran", title);
    return bed;
  };
  const executable = async (folder, text) => {
    await put(folder, { "run.sh": text });
    await chmod(path.join(folder, "run.sh"), 0o755);
  };
  const folder = await workbench.folder();
  await executable(folder, script);
  const outside = await runs(folder, "outside git");
  assert.equal(outside.version.changedFiles[0].executable, true);
  commitAll(folder);
  await runs(folder, "committed");
  await executable(folder, `${script}# edited\n`);
  await runs(folder, "edited");
});

test("a declared file that git writes with other line ends is given to a run as it lies in the project", async () => {
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells("data/set.txt"), "data/set.txt": "a\r\nb\r\n" });
  git(folder, "init", "-q", "-b", "main");
  git(folder, "config", "core.autocrlf", "input");
  git(folder, "config", "core.safecrlf", "false");
  commitNow(folder);
  const bed = await setup(null, { folder, inputs: { data: ["data/set.txt"] } });
  assert.deepEqual(bed.version.changedFiles, []);
  assert.equal((await told(bed)).said, "data probe.mjs | a\r\nb");
});

test("a file whose name is written with separate accents is read from the version's commit all the same", { skip: process.platform !== "darwin" && "other systems keep a name as it was given" }, async () => {
  const folder = await workbench.folder();
  const name = "data/re\u0301sume\u0301.txt";
  await put(folder, { "probe.mjs": tells(name), [name]: "then" });
  git(folder, "init", "-q", "-b", "main");
  git(folder, "config", "core.precomposeunicode", "true");
  commitNow(folder);
  const bed = await setup(null, { folder, inputs: { data: ["data"] } });
  await put(folder, { [name]: "now" });
  assert.equal((await told(bed)).said, "data probe.mjs | then");
});

/** A chat's own copy of a project, and what the bed's experiment and version do when they are asked from there. */
async function fromCopy(bed) {
  const chat = await workbench.chat(bed.folder);
  const { path: copy } = await workbench.api("POST", `/threads/${chat.thread.id}/worktree`);
  const from = { threadId: chat.thread.id };
  const freeze = () => workbench.api("POST", `${bed.route}/experiments/${bed.experiment.id}/versions`, from);
  const run = async (version = bed.version) => {
    const started = await workbench.api("POST", `${bed.route}/versions/${version.id}/runs`, { clientId: `client-${clients += 1}`, ...from });
    const over = await ended(bed, started.id);
    assert.equal(over.status, "completed", JSON.stringify(over));
    return { over, said: (await samplesOf(bed, over.id))[0] };
  };
  return { chat, copy, freeze, run };
}
const paths = (version) => version.inputs.map((input) => input.path);

test("a chat's copy of a project that is a folder of a larger repository is that folder", links, async () => {
  const repository = await workbench.folder();
  const folder = path.join(repository, "study");
  await put(repository, { "config.json": "the repository's", "study/config.json": "the study's", "study/.gitignore": "data/\n", "study/probe.mjs": tells("config.json", "data/set.jsonl"), "study/data/set.jsonl": "d" });
  commitAll(repository);
  const bed = await setup(null, { folder });
  const { chat, copy, freeze, run } = await fromCopy(bed);
  assert.equal(existsSync(path.join(copy, "study/probe.mjs")), true);
  assert.equal((await run()).said, ".gitignore config.json data probe.mjs | the study's | d");
  assert.equal((await freeze()).id, bed.version.id);
  // The assistant works there too, and what it changed is named as the project names it.
  await writeFile(path.join(copy, "study/new.txt"), "n"); await writeFile(path.join(copy, "beside.txt"), "b");
  const status = await workbench.api("GET", `/threads/${chat.thread.id}/worktree`);
  assert.deepEqual(status.changedFiles.toSorted(), ["../beside.txt", "new.txt"]);
  // One with nothing committed would be empty.
  await mkdir(path.join(repository, "later"));
  const later = await workbench.chat(path.join(repository, "later"));
  const refused = await workbench.call("POST", `/threads/${later.thread.id}/worktree`);
  assert.deepEqual([refused.status, /nothing in it is committed/.test(refused.body.error)], [409, true]);
});

test("a data set that a chat made for itself is taken as it is, with nothing added from the project", links, async () => {
  const folder = await workbench.folder();
  await put(folder, { ".gitignore": "data/\n", "probe.mjs": `import { appendFileSync, readdirSync } from "node:fs"; appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: readdirSync("data").sort().join(" "), input: "", output: "", scores: { s: 1 }, error: null }) + "\\n");`, "data/good.jsonl": "g", "data/contaminated.jsonl": "c" });
  commitAll(folder);
  const bed = await setup(null, { folder, inputs: { data: ["data"] } });
  const { copy, freeze, run } = await fromCopy(bed);
  assert.equal((await freeze()).id, bed.version.id, "it has none of its own yet");
  await put(copy, { "data/good.jsonl": "g" });
  const version = await freeze();
  assert.deepEqual(paths(version), ["probe.mjs", "data/good.jsonl"]);
  assert.equal((await run(version)).said, "good.jsonl");
});

test("a chat's copy freezes with the project's submodules, clones, data that was never committed, and whole models", links, async () => {
  const theirs = await workbench.folder();
  await put(theirs, { "test.jsonl": "q1" }); commitAll(theirs);
  const folder = await workbench.folder();
  await put(folder, { ".gitignore": "sets/\n*.safetensors\n", "probe.mjs": tells("data/bench/test.jsonl", "sets/gsm/test.jsonl", "data/extra.jsonl"), "data/README.md": "r", "models/m/config.json": "{}" });
  commitAll(folder);
  git(folder, "-c", "protocol.file.allow=always", "submodule", "add", "-q", theirs, "data/bench");
  commitNow(folder);
  git(folder, "clone", "-q", theirs, "sets/gsm");
  await put(folder, { "data/extra.jsonl": "e", "models/m/weights.safetensors": "w1" });
  const made = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const model = await workbench.api("POST", `/projects/${made.id}/research/models`, { name: "m", source: "./models/m" });
  const bed = await setup(null, { folder, inputs: { data: ["data", "sets"] }, fields: { models: [{ modelId: model.id, role: "subject" }] } });
  assert.deepEqual(paths(bed.version), ["probe.mjs", "data/README.md", "data/bench/test.jsonl", "data/extra.jsonl", "sets/gsm/test.jsonl"]);
  const { freeze, run } = await fromCopy(bed);
  const version = await freeze();
  assert.deepEqual(paths(version), paths(bed.version));
  assert.equal(version.models[0].weightsSha256, bed.version.models[0].weightsSha256, "the weights are in the project alone");
  assert.equal(version.changedFiles.some((file) => file.fetched === false), false);
  assert.match((await run(version)).said, / \| q1 \| q1 \| e$/);
  assert.match((await told({ ...bed, version })).said, / \| q1 \| q1 \| e$/, "and in the project the same");
});

test("freezing again after a script was made executable makes a version that can start it", fileModes, async () => {
  const folder = await workbench.folder();
  await put(folder, { "run.sh": `#!/bin/sh\necho '${line("ran")}' >> "$WORKBENCH_RUN_SAMPLES"\n` });
  const bed = await setup(null, { folder, inputs: { code: ["run.sh"] }, fields: { command: "./run.sh" } });
  assert.equal((await ended(bed, (await start(bed)).id)).status, "failed");
  await chmod(path.join(folder, "run.sh"), 0o755);
  const again = await frozenAgain(bed);
  assert.notEqual(again.version.id, bed.version.id);
  assert.equal((await ended(again, (await start(again)).id)).status, "completed");
  assert.equal((await frozenAgain(again)).version.id, again.version.id);
});

test("a version keeps its commit when git has no other use for it", links, async () => {
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells("lib.txt"), "lib.txt": "first" });
  commitAll(folder);
  const bed = await setup(null, { folder });
  const { chat, copy } = await fromCopy(bed);
  await put(copy, { "lib.txt": "the task's" });
  git(copy, "commit", "-q", "-am", "a milestone");
  const version = await workbench.api("POST", `${bed.route}/experiments/${bed.experiment.id}/versions`, { threadId: chat.thread.id });
  await workbench.api("POST", `/threads/${chat.thread.id}/worktree/finish`, { how: "discard" });
  git(folder, "reflog", "expire", "--expire=now", "--all");
  git(folder, "gc", "-q", "--prune=now");
  assert.equal((await told({ ...bed, version })).said, "lib.txt probe.mjs | the task's");
  assert.equal(git(folder, "branch", "--list").trim().split("\n").length, 1, "no branch is made for it");
});

test("merging a chat brings the data that git ignores and its runs were measured on, and never over another file", links, async () => {
  const folder = await workbench.folder();
  await put(folder, { ".gitignore": "data/\n", "probe.mjs": tells("data/clean.jsonl"), "data/raw.jsonl": "r" });
  commitAll(folder);
  const bed = await setup(null, { folder });
  const { chat, copy, freeze, run } = await fromCopy(bed);
  await put(copy, { "data/clean.jsonl": "cleaned", "data/scratch.txt": "nobody's" });
  await workbench.api("PATCH", `${bed.route}/experiments/${bed.experiment.id}`, { expectedRevision: bed.experiment.revision, inputs: { code: ["probe.mjs"], data: ["data/clean.jsonl"] } });
  const version = await freeze();
  assert.match((await run(version)).said, /cleaned$/);
  const finish = () => workbench.call("POST", `/threads/${chat.thread.id}/worktree/finish`, { how: "merge" });
  await put(folder, { "data/clean.jsonl": "another" });
  const refused = await finish();
  assert.deepEqual([refused.status, /data\/clean\.jsonl/.test(refused.body.error)], [409, true]);
  assert.equal(await readFile(path.join(copy, "data/clean.jsonl"), "utf8"), "cleaned", "nothing is lost");
  await rm(path.join(folder, "data/clean.jsonl"));
  assert.deepEqual((await finish()).body.broughtData, ["data/clean.jsonl"]);
  assert.match((await told({ ...bed, version })).said, /cleaned$/);
  assert.equal(existsSync(path.join(folder, "data/scratch.txt")), false);
});

test("finishing a chat never moves its data through a project link", links, async () => {
  const outside = await workbench.folder();
  const folder = await workbench.folder();
  await put(folder, { ".gitignore": "data/\n", "probe.mjs": tells("data/clean.jsonl") });
  commitAll(folder);
  await symlink(outside, path.join(folder, "data"));
  const bed = await setup(null, { folder });
  const { chat, copy, freeze } = await fromCopy(bed);
  await put(copy, { "data/clean.jsonl": "cleaned" });
  await workbench.api("PATCH", `${bed.route}/experiments/${bed.experiment.id}`, { expectedRevision: bed.experiment.revision, inputs: { code: ["probe.mjs"], data: ["data/clean.jsonl"] } });
  await freeze();
  const finish = () => workbench.call("POST", `/threads/${chat.thread.id}/worktree/finish`, { how: "keep" });
  const refused = await finish();
  assert.deepEqual([refused.status, /data\/clean\.jsonl/.test(refused.body.error)], [409, true]);
  assert.equal(existsSync(path.join(outside, "clean.jsonl")), false, "nothing is written beyond the project");
  assert.equal(await readFile(path.join(copy, "data/clean.jsonl"), "utf8"), "cleaned", "the chat keeps its data");
  await rm(path.join(folder, "data"));
  assert.deepEqual((await finish()).body.broughtData, ["data/clean.jsonl"]);
  assert.equal(await readFile(path.join(folder, "data/clean.jsonl"), "utf8"), "cleaned");
});

test("a chat's own data is not mixed with the project's where git has a file in the folder, and a model beside its own is found", links, async () => {
  const folder = await workbench.folder();
  await put(folder, { ".gitignore": "data/*\n!data/.gitkeep\nmodels/\n", "probe.mjs": tells("models/base/weights.bin", "models/probe/weights.bin", "data/contaminated.jsonl"), "data/.gitkeep": "", "data/contaminated.jsonl": "c", "models/base/weights.bin": "base" });
  commitAll(folder);
  const made = await workbench.api("POST", "/projects", { path: folder, grant: true });
  const model = await workbench.api("POST", `/projects/${made.id}/research/models`, { name: "m", source: "./models/base" });
  const bed = await setup(null, { folder, inputs: { data: ["data"] }, fields: { models: [{ modelId: model.id, role: "subject" }] } });
  const { copy, freeze, run } = await fromCopy(bed);
  await put(copy, { "data/good.jsonl": "g", "models/probe/weights.bin": "probe" });
  const version = await freeze();
  assert.deepEqual(paths(version), ["probe.mjs", "data/.gitkeep", "data/good.jsonl"]);
  assert.equal(version.models[0].weightsSha256, bed.version.models[0].weightsSha256);
  assert.match((await run(version)).said, /\| base \| probe \| ENOENT$/);
});

test("freezing runs no hook of the repository", fileModes, async () => {
  const folder = await workbench.folder();
  await put(folder, { "probe.mjs": tells() });
  commitAll(folder);
  const mark = path.join(folder, "hook-ran");
  await put(folder, { ".git/hooks/reference-transaction": `#!/bin/sh\ntouch ${JSON.stringify(mark)}\n` });
  await chmod(path.join(folder, ".git/hooks/reference-transaction"), 0o755);
  const bed = await setup(null, { folder });
  assert.match(git(folder, "for-each-ref", "refs/workbench/versions"), new RegExp(bed.version.id));
  assert.equal(existsSync(mark), false);
});
