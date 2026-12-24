// Makes the example study that the app opens on the first day: runs its programs for real, on an isolated runtime with
// temporary data, and saves the evidence as a research bundle beside them. Needs `cargo build -p workbench-server` first,
// and Python 3. Run it again after a change to the programs, the texts below or the format of the records:
//   node scripts/example-study.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { api, until } from "../contract/client.mjs";
import { startRuntime } from "../contract/runtime.mjs";

const example = fileURLToPath(new URL("../crates/workbench-core/src/research/example/", import.meta.url));
const PYTHON = process.env.EXAMPLE_PYTHON ?? "/usr/bin/python3";
/** The texts of the study, in English and in Traditional Chinese. */
const said = (en, zh) => ({ en, zh });
const TEXT = {
  question: said("Does a small model learn the rule, or where the name stands?", "小模型學到的是規則，還是名字的位置？"),
  position: said("Trained on one order of names, it learns where the right name stands and not that it was said once.", "只用一種名字順序訓練時，它學到的是正確名字的位置，而不是「只說過一次」。"),
  longer: said("Training it for longer repairs that.", "訓練得更久就能修正這個問題。"),
  one: said("Trained on one order", "只用一種順序訓練"),
  both: said("Trained on both orders", "兩種順序都訓練"),
  easy: said("Asked only the order it was trained on", "只問訓練過的那種順序"),
  figure: said("Figure 1: the order it never saw", "圖 1：沒看過的那種順序"),
  noticed: said(
    "After 800 steps on one order, all misses are on sentences that repeat the first name. The weights of “said once” and “came first” grew together, so nothing told the model which of the two is the rule.",
    "只用一種順序訓練 800 步後，答錯的全部是重複第一個名字的句子。「只說過一次」和「出現在前面」這兩個權重一起變大，所以模型無從分辨哪一個才是規則。",
  ),
  concluded: said("Variety in the training sentences fixed it, and more steps did not. The scores asked on the easy order alone must not be compared with the others.", "讓訓練句子有變化才修正了問題，多訓練幾步並沒有用。只問簡單順序的分數，不能拿來和其他分數比較。"),
  report: said("Rule or position? What the runs show", "規則還是位置？這些執行說明了什麼"),
};

const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), "workbench-example-")));
const folder = path.join(temporary, "example-study");
await cp(path.join(example, "project"), folder, { recursive: true });
const runtime = await startRuntime({ env: { PATH: `${path.dirname(PYTHON)}:/usr/bin:/bin` } });
try {
  const call = (method, route, body) => api(runtime, method, route, body);
  const project = await call("POST", "/projects", { path: folder, grant: true });
  const route = `/projects/${project.id}/research`;
  /** The Traditional Chinese texts of the records, by the record's file in the bundle. */
  const translated = {};
  const add = async (collection, fields, texts = {}) => {
    const record = await call("POST", `${route}/${collection}`, { ...fields, ...Object.fromEntries(Object.entries(texts).map(([field, text]) => [field, text.en])) });
    translated[`${collection}/${record.id}.json`] = Object.fromEntries(Object.entries(texts).map(([field, text]) => [field, text.zh]));
    return record;
  };
  const question = await add("questions", {}, { title: TEXT.question });
  const position = await add("hypotheses", { questionId: question.id }, { title: TEXT.position });
  const longer = await add("hypotheses", { questionId: question.id }, { title: TEXT.longer });

  const evaluation = { dataset: "data/questions.jsonl", split: "all 32", sampleSet: "two names, one said twice", scorer: "correct: the name that was said once", promptFormat: "plain text", chatTemplate: null, generation: {} };
  const measured = async (title, command, more = {}, fields = {}) => {
    const experiment = await add("experiments", { questionId: question.id, hypothesisId: position.id, command, inputs: { code: ["names.py"], data: ["data/questions.jsonl"] }, seeds: [1], evaluation: { ...evaluation, ...more }, sandbox: { isolated: true, network: false }, ...fields }, { title });
    return { experiment, version: await call("POST", `${route}/experiments/${experiment.id}/versions`, {}) };
  };
  const ended = (id) => until(`run ${id}`, () => call("GET", `${route}/runs/${id}`), (run) => !["starting", "running"].includes(run.status), { ms: 60_000 });
  const runs = {};
  const sweep = async (title, command) => {
    const { version } = await measured(title, command);
    const batch = await call("POST", `${route}/queue`, { version: version.id, seeds: [1, 2, 3] });
    const done = await until("the queue", async () => (await call("GET", `${route}/queue`)).items.find((item) => item.id === batch.id), (item) => Boolean(item.endedAt), { ms: 120_000 });
    return done.jobs.map((job) => job.runs.at(-1));
  };
  runs.one = await sweep(TEXT.one, "python3 names.py --orders one");
  // The same model asked only what it was trained on: its score is higher, and it is not the same measurement.
  const easy = await measured(TEXT.easy, "python3 names.py --orders one --questions data/easy.jsonl", { dataset: "data/easy.jsonl", split: "second name twice, 16" }, { inputs: { code: ["names.py"], data: ["data/easy.jsonl"] } });
  runs.easy = [(await call("POST", `${route}/versions/${easy.version.id}/runs`, { clientId: "easy" })).id];
  await ended(runs.easy[0]);
  runs.both = await sweep(TEXT.both, "python3 names.py --orders both");
  const drawing = await add("experiments", { questionId: question.id, hypothesisId: position.id, kind: "analysis", command: "python3 figure.py", inputs: { code: ["figure.py"], runs: [...runs.one, ...runs.both] }, sandbox: { isolated: true, network: false } }, { title: TEXT.figure });
  const version = await call("POST", `${route}/experiments/${drawing.id}/versions`, {});
  runs.figure = [(await call("POST", `${route}/versions/${version.id}/runs`, { clientId: "figure" })).id];
  const all = await Promise.all(Object.values(runs).flat().map(ended));
  assert.deepEqual([...new Set(all.map((run) => run.status))], ["completed"], JSON.stringify(all.map((run) => [run.id, run.status, run.error])));

  const numbers = JSON.parse((await call("GET", `${route}/runs/${runs.figure[0]}/output?path=numbers.json`)).text)["mean share right by step"];
  const last = { one: numbers.one["800"], both: numbers.both["800"] };
  const shares = await Promise.all([...runs.one, ...runs.both].map(async (id) => (await call("GET", `${route}/runs/${id}/summary`)).models.find((model) => model.modelId === "step 800").scores.correct.mean));
  const percent = (share) => `${Math.round(share * 1000) / 10}%`;
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const [one, both] = [mean(shares.slice(0, 3)), mean(shares.slice(3))];
  assert.ok(one > 0.6 && one < 0.85 && both === 1 && last.one < 0.7, JSON.stringify({ one, both, last }));

  await add("findings", { kind: "ai_suggestion", by: "assistant", runIds: runs.one }, { text: TEXT.noticed });
  await add("findings", { kind: "conclusion", runIds: [...runs.one, ...runs.both, ...runs.easy] }, { text: TEXT.concluded });
  for (const [hypothesis, verdict] of [[position, "supported"], [longer, "refuted"]]) await call("PATCH", `${route}/hypotheses/${hypothesis.id}`, { expectedRevision: 1, verdict });
  const [first] = runs.one, [other] = runs.both, [figure] = runs.figure;
  const cited = (ids) => ids.join(", ");
  await add("studio", { kind: "report" }, {
    title: TEXT.report,
    content: said(
      `# ${TEXT.report.en}\n\nA model of a few numbers reads “When Mary and John went to the store, John gave a book to” and gives back one of the two names. The right one was said once.\n\n| Trained on | Seeds | Right after 800 steps |\n|---|---|---|\n| one order | 3 | ${percent(one)} |\n| both orders | 3 | ${percent(both)} |\n\nOn the order it never saw, the first model is right ${percent(last.one)} of the time and the second ${percent(last.both)} (Figure 1, ${figure}). More steps do not help: see ${first} from step 50 on, against ${other}.\n\nRuns: ${cited(runs.one)} on one order, ${cited(runs.both)} on both.\n\n**Limits.** 32 questions, three seeds, and a model that was made to show this.\n`,
      `# ${TEXT.report.zh}\n\n只有幾個數字的模型讀「When Mary and John went to the store, John gave a book to」，再從兩個名字中選一個。正確答案是只說過一次的那個。\n\n| 訓練資料 | 種子數 | 800 步後答對 |\n|---|---|---|\n| 一種順序 | 3 | ${percent(one)} |\n| 兩種順序 | 3 | ${percent(both)} |\n\n在沒看過的順序上，第一個模型答對 ${percent(last.one)}，第二個 ${percent(last.both)}（圖 1，${figure}）。多訓練幾步沒有用：可以比較 ${first} 第 50 步之後的結果和 ${other}。\n\n執行：一種順序是 ${cited(runs.one)}，兩種順序是 ${cited(runs.both)}。\n\n**限制。** 只有 32 題、三個種子，而且這個模型就是為了示範而做的。\n`,
    ),
  });

  const exported = await call("POST", `${route}/bundles/export`, { path: "study.json" });
  assert.deepEqual(exported.unavailable, []);
  const bundle = JSON.parse(await readFile(path.join(folder, "study.json"), "utf8"));
  // Nothing of the computer it was made on: its folders, its user and what its Python has.
  const home = os.homedir();
  const temporaries = await realpath(os.tmpdir());
  const places = [[temporaries, "/temporary"], [folder, "/example-study"], [await realpath(runtime.dataDir), "/app-data"], [runtime.dataDir, "/app-data"], [temporary, "/temporary"], [home, "/home/example"]].sort((a, b) => b[0].length - a[0].length);
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const files = [];
  for (const file of bundle.files) {
    let bytes = Buffer.from(file.data, "base64");
    const sealed = file.path.startsWith("objects/") || file.path.endsWith("/samples.jsonl");
    // How much processor and memory a run of a second took is of no use to anyone.
    if (file.path.endsWith("/resources.jsonl")) continue;
    let content = bytes.toString("utf8");
    if (file.path.endsWith("/evidence.json")) {
      const evidence = JSON.parse(content);
      const { python, sandbox } = evidence.observed;
      if (python) Object.assign(python, { asked: "python3", executable: "python3", packages: {}, from: {} });
      // Which programs keep their caches and passwords there says what is installed on it.
      if (sandbox?.writable) sandbox.writable.caches = [];
      if (sandbox?.environment?.passed) sandbox.environment.passed = sandbox.environment.passed.filter((name) => ["HOME", "PATH", "SHELL", "USER", "LOGNAME", "PYTHONDONTWRITEBYTECODE"].includes(name));
      if (sandbox?.hidden) sandbox.hidden = sandbox.hidden.filter((place) => /example-study|\.ssh$/.test(place) || place === folder);
      content = JSON.stringify(evidence, null, 2);
    }
    for (const [from, to] of places) content = content.replaceAll(from, to);
    if (sealed) assert.equal(content, bytes.toString("utf8"), `${file.path} names a place on this computer`);
    else bytes = Buffer.from(content);
    assert.equal(content.includes(os.userInfo().username), false, `${file.path} names the user`);
    files.push({ ...file, size: bytes.length, sha256: hash(bytes), data: bytes.toString("base64") });
  }
  await writeFile(path.join(example, "study.json"), JSON.stringify({ ...bundle, files, report: { markdown: "", html: "" } }));
  await writeFile(path.join(example, "study.zh-Hant.json"), JSON.stringify(translated, null, 1) + "\n");
  console.log(`${files.length} files, ${Math.round((await readFile(path.join(example, "study.json"))).length / 1024)} KB; one order ${percent(one)}, both ${percent(both)}, unseen order ${percent(last.one)}`);
} finally {
  await runtime.stop();
  await rm(temporary, { recursive: true, force: true });
}
