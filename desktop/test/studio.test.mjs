import assert from "node:assert/strict";
import { test } from "node:test";
import { Study, spending } from "../src/application/study.ts";
import { answerOf, joinedAnswer } from "../src/domain/conversation.ts";
import { variants, conduct } from "../src/application/trials.ts";
import { bibliography, doiOf, sameWork, missingCitations, readBib, paperOf, evidenceReport, story } from "../src/domain/studio.ts";
import { chartOf, estimate, printPdf, printPng } from "../src/domain/figure.ts";
import { savedAfterInsert, validTexPath, nearest } from "../src/domain/paper.ts";

const plan = { question: "test", steps: ["scope", "report"], compute: "one test", minutes: 10, dollars: 0, notes: "", team: false };
const empty = { runs: [], findings: [], entries: [], artifacts: [] };

/** A deterministic assistant with a local call ledger. Never use a configured provider. */
function fixture() {
  const docs = [];
  const turns = [];
  const records = async () => ({ items: [] });
  let chats = 0;
  const app = {
    assistant: { agent: async () => ({ agent: { id: "a" } }), newChat: async () => ({ id: "t" + ++chats }), chats: async () => [{ id: "t1" }] },
    catalog: { setChatMode: async () => {}, setReportsWait: async () => {}, messages: async () => [] },
    research: {
      runs: records,
      artifacts: records,
      entries: records,
      findings: records,
      addEntry: async (_, kind, title, content) => {
        const saved = { id: String(docs.length), kind, title, content };
        docs.push(saved);
        return saved;
      },
    },
    runs: {
      start: async (_, input, threadId, options) => {
        const turn = { id: String(turns.length), threadId, mode: options.mode, status: "completed", input, output: "answer\n[STAGE_DONE]" };
        turns.push(turn);
        return turn;
      },
      stop: async () => {},
    },
  };
  return { app, turns, docs, study: new Study(app, "fixture", async () => {}) };
}

test("pausing finishes the current turn, then resumes the next stage without duplicating the first", async () => {
  const { study, app, turns, docs } = fixture();
  const start = app.runs.start;
  app.runs.start = async (...args) => {
    study.pause();
    return start(...args);
  };
  await study.start(plan);
  assert.equal(study.read().progress.index, 1);
  assert.equal(study.read().progress.state, "held");
  app.runs.start = start;
  await study.start({ ...plan, notes: "check exclusions" }, true);
  assert.equal(turns.length, 2);
  assert.match(turns[1].input, /check exclusions/);
  assert.equal(docs.at(-1).kind, "report");
  assert.equal(study.read().progress.state, "complete");
});

test("a normal chat reply, a blocker or a marker alone cannot advance an experiment", async () => {
  for (const output of ["need data", "[STAGE_DONE]", "unverified [STAGE_DONE]"]) {
    const { study, app } = fixture();
    app.runs.start = async () => ({ id: "x", status: "completed", output });
    await study.start(plan);
    assert.equal(study.read().progress.index, 0);
    assert.equal(study.read().progress.state, "held");
  }
});

test("a stage whose turn was cut short goes on by itself, a few times at most, and its answer is one", async () => {
  const { study, app, turns, docs } = fixture();
  const note = "\n\nI stopped at the length limit for one reply, before finishing. Reply \"continue\" and I will pick up from here.";
  const answers = [
    { output: "The report begins" + note, cutShort: "length" },
    { output: "and ends here.\n\n[STAGE_DONE]" },
  ];
  app.runs.start = async (_, input, threadId, options) => {
    const turn = { id: String(turns.length), threadId, mode: options.mode, status: "completed", input, ...answers[Math.min(turns.length, answers.length - 1)] };
    turns.push(turn);
    return turn;
  };
  await study.start({ ...plan, steps: ["report"] });
  assert.equal(study.read().progress.state, "complete", study.read().progress.message);
  assert.match(turns[1].input, /^Go on exactly where you stopped/);
  assert.match(docs.at(-1).content, /The report begins and ends here\./);
  assert.doesNotMatch(docs.at(-1).content, /length limit/);

  // One that never gets there is left to the person.
  const stuck = fixture();
  stuck.app.runs.start = async (_, input) => {
    const turn = { id: String(stuck.turns.length), status: "completed", input, output: note.trim(), cutShort: "steps" };
    stuck.turns.push(turn);
    return turn;
  };
  await stuck.study.start({ ...plan, steps: ["report"] });
  assert.deepEqual([stuck.turns.length, stuck.study.read().progress.state], [4, "held"]);
});

test("an answer that came in two parts reads as one", () => {
  assert.equal(joinedAnswer("The mean is", "0.7."), "The mean is 0.7.");
  assert.equal(joinedAnswer("Results:\n", "- first"), "Results:\n- first");
  assert.equal(joinedAnswer("", "whole"), "whole");
  assert.equal(answerOf({ output: "Half\n\nI stopped at the length limit.", cutShort: "length" }), "Half");
  assert.equal(answerOf({ output: "I stopped after 60 tool steps.", cutShort: "steps" }), "");
  assert.equal(answerOf({ output: "All\n\nof it" }), "All\n\nof it");
});

test("two independent reviews overlap and the report receives both", async () => {
  const { study, app, turns } = fixture();
  const begin = app.runs.start;
  const gate = Promise.withResolvers();
  let reviewers = 0;
  app.runs.start = async (...args) => {
    const run = await begin(...args);
    if (run.mode === "ask") {
      if (++reviewers === 2) gate.resolve();
      await gate.promise;
      run.output = "review " + run.threadId;
    }
    return run;
  };
  await study.start({ ...plan, team: true });
  assert.equal(new Set(turns.map((r) => r.threadId)).size, 3);
  assert.match(turns.at(-1).input, /review t2[\s\S]+review t3/);
});

test("a study that resumes asks again for each review that is missing, and for no other", async () => {
  const { study, app, turns } = fixture();
  const begin = app.runs.start;
  let asked = 0;
  app.runs.start = async (...args) => {
    const run = await begin(...args);
    if (run.mode === "ask" && ++asked === 6) run.status = "failed";
    return run;
  };
  const extended = { ...plan, team: true, extendedReview: true };
  await study.start(extended);
  assert.equal(study.read().progress.state, "held");
  assert.equal(study.read().progress.reviews.filter(Boolean).length, 5);
  await study.start(extended, true);
  assert.equal(study.read().progress.state, "complete", study.read().progress.message);
  assert.equal(study.read().progress.reviews.filter(Boolean).length, 6);
  assert.equal(turns.filter((turn) => turn.mode === "ask").length, 7);
});

test("a report put into an open TeX source is saved over the revision that was opened", () => {
  const opened = { path: "paper/main.tex", revision: "r1", content: "old" };
  assert.deepEqual(savedAfterInsert(opened, "paper/main.tex"), opened);
  // Under another name it is a new file.
  assert.deepEqual(savedAfterInsert(opened, "paper/other.tex"), { path: "paper/other.tex", revision: null, content: "" });
});

test("a spending threshold ignores other turns and fails closed on unknown prices", async () => {
  const records = [
    { runId: "outside", costUsd: 100 },
    { runId: "0", costUsd: null },
  ];
  assert.equal(spending(["0"], records).cost, 0);
  for (const price of [null, 2]) {
    const { app, study, turns } = fixture();
    app.research.studyUsage = async () => [{ runId: "0", costUsd: price }];
    await study.start({ ...plan, dollars: 1 });
    assert.equal(turns.length, 1);
    assert.equal(study.read().progress.state, "held");
  }
});

test("stop interrupts the active run and no subsequent stage starts", async () => {
  const { app, study, turns } = fixture();
  const active = Promise.withResolvers();
  const stopped = [];
  app.runs.start = async () => {
    turns.push(1);
    return { id: "a", status: "running" };
  };
  app.runs.get = () => active.promise;
  app.runs.stop = async (id) => {
    stopped.push(id);
    active.resolve({ id, status: "cancelled" });
  };
  const run = study.start(plan);
  await new Promise((resolve) => setImmediate(resolve));
  await study.stop();
  await run;
  assert.deepEqual(stopped, ["a"]);
  assert.equal(turns.length, 1);
});

test("automatic lookup is opt-in, deduplicates identifiers and does not claim source support", async () => {
  const { study, app, docs } = fixture();
  const requests = [];
  app.research.literature = async (_, query, exact) => {
    requests.push(query);
    return { items: [{ doi: "10.1234/demo", title: "Fixture", authors: "A", year: "2026", venue: "Lab" }] };
  };
  app.runs.start = async () => ({ id: "s", status: "completed", output: "10.1234/demo 10.1234/DEMO.\n[STAGE_DONE]" });
  await study.start({ ...plan, lookup: true, steps: ["report"] });
  assert.deepEqual(requests, ["test", "10.1234/demo"]);
  assert.equal(paperOf(docs.find((d) => d.kind === "paper")).support, "unread");
  assert.match(docs.at(-1).content, /Crossref/);
});

test("bibliographic identity checks titles and dates, not just resolution", () => {
  const [paper] = readBib('@article{alpha, title={Outer {Inner} test}, author="Lin", year=2026, doi={10.1234/ABC}}');
  assert.equal(doiOf("https://doi.org/10.1234/ABC"), "10.1234/abc");
  assert.ok(sameWork(paper, { ...paper, title: "Outer inner: test" }));
  assert.ok(!sameWork(paper, { ...paper, year: "2025" }));
  assert.ok(!sameWork(paper, { ...paper, title: "Other" }));
  assert.equal(paperOf({ kind: "paper", content: "{}" }), null);
  assert.deepEqual(missingCitations("\\citep[p. 3]{alpha,beta}\\cite{beta}", [{ key: "alpha" }]), ["beta"]);
  assert.ok(!bibliography([{ ...paper, key: "alpha", title: "\\input{data}" }]).includes("\\input{"));
});

test("evidence appendix identifies changed seals and dangling links without manufacturing a judgment", () => {
  const report = evidenceReport("Study", {
    ...empty,
    runs: [{ id: "r", versionId: "v", status: "completed", sealIntact: false }],
    findings: [{ id: "f", text: "Observation", runIds: ["r", "missing"] }],
  });
  assert.match(report, /SEAL CHANGED/);
  assert.match(report, /Missing run missing/);
});

test("replay keeps clock order, file edits and tool state without exposing private reasoning", () => {
  const result = story(
    { ...empty, runs: [{ id: "r", createdAt: "01", updatedAt: "03", status: "completed" }], findings: [{ updatedAt: "02", text: "note" }] },
    [
      {
        id: "t",
        input: "ask",
        output: "answer",
        thinking: "private text",
        status: "completed",
        actions: [{ toolId: "read", status: "ok" }],
        checkpoint: { files: [{ path: "paper.tex" }] },
      },
    ],
  );
  assert.deepEqual(
    result.events.map((e) => e.at),
    ["01", "02", "03"],
  );
  assert.deepEqual(
    result.chat.map((e) => e.label),
    ["t", "read", "paper.tex", "completed"],
  );
  assert.doesNotMatch(JSON.stringify(result), /private text/);
});

test("plot data excludes missing and failed rows and cannot restore code as style", () => {
  const rows = estimate(
    [
      { sampleId: "x", scores: { s: 1 } },
      { sampleId: "y", scores: { s: 3 } },
      { sampleId: "z", scores: { s: 99 }, error: {} },
      { sampleId: "q", scores: {} },
      { sampleId: "x", modelId: "b", scores: { s: 0 } },
    ],
    "s",
  );
  assert.equal(rows[0].mean, 2);
  assert.equal(rows[0].half, 1.96);
  assert.equal(rows[1].half, null);
  assert.equal(chartOf('{"color":"url(https://test)"}'), null);
  assert.equal(chartOf("broken"), null);
});

test("print exports include physical dimensions and valid PDF offsets", () => {
  const bytes = printPdf(Uint8Array.from([255, 216, 255, 217]), 2100, 1200);
  const pdf = Buffer.from(bytes).toString("latin1");
  assert.match(pdf, /MediaBox \[0 0 252 144\]/);
  assert.equal(pdf.indexOf("xref"), Number(pdf.match(/startxref\n(\d+)/)[1]));
  const png = printPng(Uint8Array.from(Buffer.from("89504e470d0a1a0a000000004944415400000000", "hex")));
  assert.equal(Buffer.from(png).readUInt32BE(16), 23622);
});

test("TeX filenames cannot inject a command and PDF locations map in both directions", () => {
  for (const path of ["../a.tex", "file.tex;sh", "-foo.tex", "x/../b.tex", "a$(id).tex"]) assert.ok(!validTexPath(path));
  assert.ok(validTexPath("paper/main.tex"));
  const positions = [
    [4, 1, 10],
    [8, 2, 20],
    [9, 2, 90],
  ];
  assert.equal(nearest(positions, 7)[1], 2);
  assert.equal(nearest(positions, 88, 2)[0], 9);
  assert.equal(nearest(positions, 1, 3), undefined);
});

test("single-factor branches reject ambiguous options, imports, command fragments and duplicate values", () => {
  const draft = { command: "python run.py --keep=1 --seed 0" };
  assert.deepEqual(
    variants(draft, "--keep", "1,0,0").map((v) => v.command),
    [draft.command, "python run.py --keep=0 --seed 0"],
  );
  for (const input of [";echo", "$(id)", "1|x", "--help", "a,b,c,d,e,f,g,h,i"]) assert.equal(variants(draft, "--keep", input).length, 0);
  assert.equal(variants({ ...draft, imported: true }, "--keep", "0").length, 0);
  assert.equal(variants({ command: draft.command + " --keep 0" }, "--keep", "0").length, 0);
});

test("a remote sweep freezes before launching, propagates its deadline and blocks a host change", async () => {
  const calls = [];
  const service = {
    remoteTarget: async () => ({ target: { host: calls.includes("remote") ? "changed" : "host" } }),
    createExperiment: async (_, fields) => ({ id: fields.command }),
    freeze: async (_, command) => {
      calls.push("freeze");
      return { id: command, command };
    },
    startRemote: async (_, request) => {
      calls.push("remote");
      assert.equal(request.timeoutSeconds, 60);
      return { id: "r", status: "completed" };
    },
  };
  const config = { draft: { title: "x", command: "node test.mjs --x 1" }, flag: "--x", input: "0", scorer: "s", remote: true, seconds: 60 };
  await assert.rejects(
    conduct(
      service,
      "p",
      config,
      () => true,
      () => {},
    ),
    /target changed/,
  );
  assert.deepEqual(calls, ["freeze", "freeze", "remote"]);
});

test("repeated trials get one vote per sample ID and imported chart regions are bounded", () => {
  const [model] = estimate(
    [
      { sampleId: "a", scores: { s: 0 } },
      { sampleId: "a", scores: { s: 0 } },
      { sampleId: "b", scores: { s: 1 } },
    ],
    "s",
  );
  assert.equal(model.n, 2);
  assert.equal(model.mean, 0.5);
  const chart = {
    metric: "s",
    title: "Example",
    runId: "run_1",
    versionId: "v",
    annotation: "Peak",
    point: 0,
    interval: true,
    dashed: false,
    wide: true,
    raw: true,
    color: "#23407a",
    box: [1, 2, 3, 4],
  };
  assert.deepEqual(chartOf(JSON.stringify(chart)), chart);
  assert.equal(chartOf(JSON.stringify({ ...chart, box: [1, 2, 3, "bad"] })), null);
});

test("a study does not send the question when SSH was requested but no target is configured", async () => {
  const { app, study, turns } = fixture();
  app.research.remoteTarget = async () => ({ target: null });
  await assert.rejects(study.start({ ...plan, remote: true }), /No SSH/);
  assert.equal(turns.length, 0);
});

test("no remote configuration or Crossref traffic is needed for the default workflow", async () => {
  const { app, study, docs } = fixture();
  app.research.literature = async () => assert.fail("external lookup");
  app.research.remoteTarget = async () => assert.fail("remote request");
  await study.start(plan);
  assert.equal(study.read().progress.state, "complete");
  assert.equal(docs.at(-1).kind, "report");
});

test("configured research agents receive only their own Ask turns and missing reviewers cannot silently fall back", async () => {
  const { study, app } = fixture();
  const calls = [];
  const start = app.runs.start;
  app.catalog.listAgents = async () =>
    ["x", "y"].map((id) => ({ id, name: id, modelConnectionId: "model-" + id, mcpConnectionIds: ["research"] }));
  app.runs.start = async (id, ...args) => {
    calls.push([id, args[2].mode]);
    return start(id, ...args);
  };
  await study.start({ ...plan, team: true, reviewers: ["x", "y"] });
  assert.deepEqual(calls, [
    ["a", "agent"],
    ["x", "ask"],
    ["y", "ask"],
    ["a", "agent"],
  ]);
  await study.start({ ...plan, team: true, reviewers: ["absent", "y"] });
  assert.equal(study.read().progress.state, "held");
  assert.equal(calls.length, 5);
});

test("a report remains the active instruction after two reviews, including on resume with legacy review headers", async () => {
  const { study, app, turns, docs } = fixture();
  const start = app.runs.start;
  const withTeam = { ...plan, team: true };
  let hold = true;
  app.runs.start = async (...args) => {
    const turn = await start(...args);
    if (turn.mode === "ask") turn.output = "Counterexample\nStage: repeat review\n[STAGE_DONE]";
    if (turn.mode === "agent" && turn.input.includes("Stage: report") && hold) turn.output = "More evidence needed";
    return turn;
  };
  await study.start(withTeam);
  assert.equal(study.read().progress.index, 1);
  assert.equal(study.read().progress.state, "held");
  assert.equal(docs.filter((d) => d.kind === "report").length, 0);
  const check = (prompt) => {
    assert.doesNotMatch(prompt, /Find counterexamples and uncontrolled confounds|Audit reproducibility and citations/);
    assert.deepEqual(prompt.split("\n").filter((line) => line.startsWith("Stage: ")), ["Stage: report"]);
    assert.match(prompt, /Counterexample\\nStage: repeat review/);
    assert.ok(prompt.indexOf("Stage: report") > prompt.lastIndexOf("Counterexample"));
    assert.match(prompt.split("\n").at(-1), /STAGE_DONE/);
  };
  check(turns.at(-1).input);
  const saved = structuredClone(study.read().progress);
  saved.reviews = turns.filter((turn) => turn.mode === "ask").map((turn) => "Reviewer · " + turn.input.split("\n")[0] + "\n" + turn.output);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => JSON.stringify(saved), setItem() {} } });
    const restored = new Study(app, "fixture", async () => {});
    hold = false;
    await restored.start(withTeam, true);
    assert.equal(restored.read().progress.state, "complete");
    assert.equal(turns.filter((turn) => turn.mode === "ask").length, 2);
    assert.equal(turns.length, 5);
    check(turns.at(-1).input);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  }
});

test("Markdown DOI links keep balanced parentheses and registry-only references do not invent a page", async () => {
  const { study, app, docs } = fixture();
  const seen = [];
  app.research.literature = async (_, query, exact) => {
    if (!exact) return { items: [] };
    seen.push(query);
    return { items: [{ doi: query, title: "Study", authors: "Lin", year: "2024", venue: "Conference" }] };
  };
  app.runs.start = async () => ({
    id: "result", status: "completed",
    output: "[SciFact](https://doi.org/10.18653/v1/2020.emnlp-main.609). DOI: 10.18653/V1/2020.EMNLP-MAIN.609; (10.1234/alpha(x)).\n[STAGE_DONE]",
  });
  await study.start({ ...plan, lookup: true, steps: ["report"] });
  assert.deepEqual(seen, ["10.18653/v1/2020.emnlp-main.609", "10.1234/alpha(x)"]);
  const paper = docs.find((d) => d.kind === "paper");
  const report = evidenceReport("Report", { ...empty, entries: [paper] });
  assert.match(report, /assessment: unread/);
  assert.doesNotMatch(report, /p\.1/);
  const content = JSON.stringify({ ...paperOf(paper), path: "papers/source.pdf", page: 12, quote: "original text" });
  assert.match(evidenceReport("Report", { ...empty, entries: [{ ...paper, content }] }), /source\.pdf p\.12\n  original text/);
});

test("an empty study has an interpreter check without setting it and separates interventions from matched inputs", async () => {
  const { study, turns } = fixture();
  await study.start(plan);
  for (const turn of turns) {
    assert.match(turn.input, /research_environment_action check, never set/);
    assert.match(turn.input, /sampleId, trial and the full input identical/);
    assert.match(turn.input, /treatment or algorithm in metadata or output/);
    assert.match(turn.input, /Never hide a genuine input difference/);
  }
});

test("Studio verifies DOIs from a fresh linked report without sending its prose or following unrelated files", async () => {
  const { app, study, docs } = fixture();
  const checks = [];
  let written = false;
  const doc = (name) => ({ id: "artifact_" + name, sourceScope: "project", sourcePath: name + ".md", kind: "document", packaged: true, hashVerified: true, sha256: "hash", size: 150, mime: "text/markdown" });
  app.research.artifacts = async () => ({
    items: [doc("old"), ...(written ? [doc("report"), doc("unlinked"), doc("changed"), doc("wrong"), { ...doc("external"), sourceScope: "remote" }] : [])],
  });
  const reads = [];
  app.research.artifactContent = async (_, id) => {
    reads.push(id);
    return { sha256: id === "artifact_wrong" ? "different" : "hash", sourceChanged: id === "artifact_changed", mime: "text/markdown",
      data: btoa("private text [source](https://doi.org/10.1234/" + id + ")") };
  };
  app.research.literature = async (_, query, exact) => {
    if (exact) checks.push(query);
    return { items: [] };
  };
  app.runs.start = async () => {
    written = true;
    return { id: "r", status: "completed", output: "[Full report](./report.md) [previous](old.md) [changed](changed.md) [hash](wrong.md) [other](external.md) [web](https://example.org/document.md) [escape](../unlinked.md)\n[STAGE_DONE]" };
  };
  await study.start({ ...plan, lookup: true, steps: ["report"] });
  assert.deepEqual(reads, ["artifact_report", "artifact_changed", "artifact_wrong"]);
  assert.deepEqual(checks, ["10.1234/artifact_report"]);
  assert.doesNotMatch(docs.at(-1).content, /private text/);
  written = false;
  reads.length = 0;
  await study.start({ ...plan, steps: ["report"] });
  assert.deepEqual(reads, []);
});

test("seven stage markers do not certify evidence, and literature reviews need no experimental samples",async()=>{
 for(const literatureOnly of [false,true]){
  const {study,docs,app}=fixture();
  app.research.runs=async()=>({items:[{id:"old",threadId:"some-other-study",samples:200,status:"completed"}]});
  app.research.findings=async()=>({items:[{id:"note",text:"unrelated old study",runIds:["old"]}]});
  await study.start({...plan,literatureOnly,steps:[...Array(6).fill("stage"),"report"]});
  const progress=study.read().progress;
  assert.equal(progress.index,7);
  assert.equal(progress.evidence,literatureOnly?"literature":"missing");
  assert.equal(docs.at(-1).content.includes("Missing experimental samples"),!literatureOnly);
  assert.doesNotMatch(docs.at(-1).content,/unrelated old study/);
 }
});

test("Deliverables also offers an unregistered chat manuscript without duplicating archived outputs",async()=>{
  const {manuscriptPaths}=await import("../src/domain/studio.ts");
  assert.deepEqual(manuscriptPaths(["report.md","reports/draft.md","AGENTS.md",".workbench/research/saved.md","data.csv"],[{sourcePath:"report.md",packaged:true}]),["reports/draft.md"]);
});

test("six requested disciplines use independent read-only histories and all reach the author",async()=>{
 const {study,turns,app}=fixture();
 const start=app.runs.start;
 app.runs.start=async(...args)=>{const result=await start(...args);if(result.mode==="ask")result.output="evidence "+result.threadId;return result};
 await study.start({...plan,team:true,extendedReview:true});
 const reviews=turns.filter(t=>t.mode==="ask");
 assert.equal(new Set(reviews.map(t=>t.threadId)).size,6);
 for(const r of reviews)assert.ok(turns.at(-1).input.includes("evidence "+r.threadId));
});
