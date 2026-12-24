// The actual project, snapshot, run, manifest, artifact and bundle HTTP paths. No personal data.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { bench, until } from "./files-support.mjs";
import { paperScript } from "../desktop/src/domain/paper.ts";

let workbench;
before(async () => {
  workbench = await bench();
});
after(async () => {
  await workbench?.stop();
});

async function project() {
  const folder = await workbench.folder();
  const { id } = await workbench.api("POST", "/projects", { path: folder, grant: true });
  return { folder, route: "/projects/" + id + "/research" };
}

test("studio documents reject stale writes, travel with a bundle and cannot launch anything on import", async () => {
  const { route, folder } = await project();
  const { api, call } = workbench;
  const first = await api("POST", route + "/studio", { kind: "report", title: "<script>demo</script>", content: "original" });
  assert.equal((await call("POST", route + "/studio", { title: "unknown", kind: "command", content: "hello" })).status, 400);
  assert.equal((await call("POST", route + "/literature/search", { query: "https://example.org", exact: true })).status, 400);
  const next = await api("PATCH", route + "/studio/" + first.id, { expectedRevision: 1, content: "new" });
  assert.equal(next.revision, 2);
  assert.equal((await call("PATCH", route + "/studio/" + first.id, { expectedRevision: 1, content: "stale" })).status, 409);
  const output = await api("POST", route + "/bundles/export", { path: "exports/test.json" });
  assert.ok(!(await readFile(folder + "/" + output.htmlPath, "utf8")).includes("<script>demo"));
  const other = await project();
  const content = await readFile(folder + "/" + output.path, "utf8");
  await api("PUT", other.route + "/source", { path: "bundle.json", content, expectedRevision: null });
  const preview = await api("POST", other.route + "/bundles/preview", { path: "bundle.json" });
  await api("POST", other.route + "/bundles/import", { path: "bundle.json", expectedSha256: preview.sha256 });
  assert.equal((await api("GET", other.route + "/studio")).items[0].content, "new");
  assert.equal((await api("GET", other.route + "/runs")).items.length, 0);
});

test("compile a real two-page manuscript in an isolated run and retrieve both PDF and SyncTeX positions", async (context) => {
  if (process.platform === "win32" || spawnSync("pdflatex", ["--version"]).status !== 0) return context.skip("needs sh and pdflatex");
  const { route } = await project();
  const { api } = workbench;
  const script = paperScript(
    await readFile(new URL("../crates/workbench-core/src/research/templates/compile_paper.sh", import.meta.url), "utf8"),
    await readFile(new URL("../desktop/src/application/paper-map.sh", import.meta.url), "utf8"),
  );
  const source = "\\documentclass{article}\n\\begin{document}\nFirst\n\\newpage\nSecond\n\\end{document}\n";
  for (const [path, content] of [
    ["paper/main.tex", source],
    ["studio/build.sh", script],
  ])
    await api("PUT", route + "/source", { path, content, expectedRevision: null });
  const draft = await api("POST", route + "/experiments", {
    title: "Draft",
    command: "sh studio/build.sh paper/main.tex pdflatex",
    inputs: { code: ["studio/build.sh", "paper/main.tex"] },
    sandbox: { isolated: true, network: false },
  });
  const version = await api("POST", route + "/experiments/" + draft.id + "/versions", {});
  const run = await api("POST", route + "/versions/" + version.id + "/runs", { clientId: "paper-test" });
  const record = await until(
    "paper build",
    () => api("GET", route + "/runs/" + run.id),
    (r) => !["starting", "running", "stopping"].includes(r.status),
  );
  if (record.status !== "completed")
    assert.fail(JSON.stringify([record.error, await api("GET", route + "/runs/" + run.id + "/log?stream=stderr")]));
  const { items } = await api("POST", route + "/artifacts/from-run", { runId: run.id });
  const read = async (kind) =>
    Buffer.from((await api("GET", route + "/artifacts/" + items.find((a) => a.kind === kind).id + "/content")).data, "base64");
  assert.equal((await read("document")).subarray(0, 5).toString(), "%PDF-");
  const rows = JSON.parse((await read("json")).toString());
  assert.ok(rows.some(([line, page]) => line === 5 && page === 2));
});

test("a controlled ablation runs the original and a variant and records the exact regressions", async () => {
  const { conduct } = await import("../desktop/src/application/trials.ts");
  const { route } = await project();
  const { api } = workbench;
  const content = `import fs from "node:fs";
    for (const id of ["a","b"]) fs.appendFileSync(process.env.WORKBENCH_RUN_SAMPLES,JSON.stringify({
      schemaVersion:1,sampleId:id,input:id,output:"ok",scores:{accuracy:Number(process.argv.at(-1))}
    })+"\\n");`;
  await api("PUT", route + "/source", { path: "test.mjs", content, expectedRevision: null });
  const evaluation = {
    dataset: "d",
    split: "test",
    sampleSet: "held-out",
    scorer: "accuracy",
    promptFormat: "plain",
    chatTemplate: null,
    generation: {},
  };
  const draft = await api("POST", route + "/experiments", {
    title: "Example",
    command: "node test.mjs --keep 1",
    inputs: { code: ["test.mjs"] },
    evaluation,
  });
  const service = {
    createExperiment: (_, fields) => api("POST", route + "/experiments", fields),
    freeze: (_, id) => api("POST", route + "/experiments/" + id + "/versions", {}),
    startRun: (_, id, clientId) => api("POST", route + "/versions/" + id + "/runs", { clientId }),
    run: (_, id) => api("GET", route + "/runs/" + id),
    pairedComparison: (_, input) => api("POST", route + "/comparisons", input),
    addFinding: (_, text, kind, runIds) => api("POST", route + "/findings", { text, kind, runIds }),
  };
  await conduct(
    service,
    "p",
    { draft, flag: "--keep", input: "0", scorer: "accuracy", higher: true, seconds: 30, remote: false, model: "" },
    () => true,
    () => {},
    () => new Promise((resolve) => setTimeout(resolve, 100)),
  );
  const [finding] = (await api("GET", route + "/findings")).items;
  assert.equal(JSON.parse(finding.text).regressed, 2);
  assert.equal(finding.runIds.length, 2);
  assert.equal((await api("GET", route + "/experiments/" + draft.id)).revision, 1);
  assert.equal((await api("GET", route + "/counterexample_sets")).items[0].members.length, 2);
});

test("the pilot schedules real chat turns and saves the report with two independent read-only reviews", async () => {
  const { Study } = await import("../desktop/src/application/study.ts");
  const { api } = workbench;
  const { agent, model, project: projectRecord } = await workbench.chat(await workbench.folder(), { name: "Research assistant" });
  const projectId = projectRecord.id;
  const route = "/projects/" + projectId + "/research";
  const answer = (_request, response) =>
    response.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        id: "reply",
        object: "chat.completion",
        created: 1,
        model: "scripted",
        usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 },
        choices: [{ index: 0, message: { role: "assistant", content: "Fixture evidence\n[STAGE_DONE]" }, finish_reason: "stop" }],
      }),
    );
  model.queue.push(answer, answer, answer, answer);
  const app = {
    assistant: {
      agent: async () => ({ agent }),
      newChat: (_, projectId, title) => api("POST", "/agents/" + agent.id + "/threads", { title, projectId }),
    },
    catalog: { setChatMode: (id, chatMode) => api("PATCH", "/threads/" + id, { chatMode }), setReportsWait: (id, reportsWait) => api("PATCH", "/threads/" + id, { reportsWait }) },
    runs: {
      start: (_, input, threadId, { mode }) => api("POST", "/agents/" + agent.id + "/runs", { input, threadId, mode }),
      get: (id) => api("GET", "/runs/" + id),
      stop: (id) => api("POST", "/runs/" + id + "/stop", {}),
    },
    research: {
      addEntry: (_, kind, title, content) => api("POST", route + "/studio", { kind, title, content }),
      runs: () => api("GET", route + "/runs"),
      findings: () => api("GET", route + "/findings"),
      artifacts: () => api("GET", route + "/artifacts"),
      entries: () => api("GET", route + "/studio"),
    },
  };
  const study = new Study(app, projectId, () => new Promise((resolve) => setTimeout(resolve, 75)));
  await study.start({
    question: "Check evidence",
    steps: ["Baseline", "Report"],
    team: true,
    compute: "no training",
    minutes: 1,
    dollars: 0,
    notes: "",
  });
  const { progress, turns } = study.read();
  assert.equal(progress.state, "complete", progress.message);
  assert.equal(turns.length, 4);
  assert.equal(turns.filter((turn) => turn.mode === "ask").length, 2);
  assert.equal(new Set(turns.map((turn) => turn.threadId)).size, 3);
  const docs = (await app.research.entries()).items;
  assert.deepEqual(docs.map((item) => item.kind).sort(), ["plan", "report", "review"]);
  assert.match(docs.find((item) => item.kind === "report").content, /Fixture evidence/);
});
