// The runtime's queue of runs: seeds and versions one after another or side by side, whatever the window shows, taken up
// again after a restart, and what is told when they end. docs/research-contract.md is the contract.
import assert from "node:assert/strict";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { bench, commitAll, until } from "./files-support.mjs";
import { placeProgram } from "./programs.mjs";
import * as support from "./research-queue-support.mjs";
import { batchOf, change, jobs, over, queue, reopenable, samplesOf } from "./research-queue-support.mjs";

let workbench;
before(async () => { workbench = await bench(); });
after(async () => { await workbench?.stop(); });

const setup = (options) => support.setup(workbench, options);
const assisted = (options) => support.assisted(workbench, options);

test("seeds of a version run one after another, each as a version of the same experiment, made from what was frozen", async () => {
  const bed = await setup();
  // The project moves on before anything runs: the seeds are of the version, not of this.
  await writeFile(path.join(bed.folder, "probe.mjs"), "process.exit(9);");
  const batch = await queue(bed, { seeds: [11, 7, 23], minutes: 5 });
  assert.equal(batch.title, "Probe v1, 3 seeds");
  assert.deepEqual(jobs(batch), [["seed 11", "waiting"], ["seed 7", "waiting"], ["seed 23", "waiting"]]);
  const ended = await over(bed, batch.id);
  assert.deepEqual(jobs(ended), [["seed 11", "completed"], ["seed 7", "completed"], ["seed 23", "completed"]], JSON.stringify(ended));
  assert.equal(ended.standing, "completed");
  assert.equal(ended.said, "3 of 3 completed");
  const versions = (await bed.on.api("GET", `${bed.route}/versions`)).items;
  assert.deepEqual(versions.map((version) => [version.number, version.seeds, version.experimentId]), [[1, [7], bed.experiment.id], [2, [11], bed.experiment.id], [3, [23], bed.experiment.id]]);
  assert.equal(ended.jobs[1].versionId, bed.version.id, "the seed it was frozen with is the version itself");
  assert.equal((await bed.on.api("GET", `${bed.route}/experiments`)).items.length, 1, "a sweep makes no experiments");
  const runs = (await bed.on.api("GET", `${bed.route}/runs`)).items;
  assert.deepEqual(runs.map((run) => run.batch), [batch.id, batch.id, batch.id]);
  assert.ok(runs[1].createdAt >= runs[0].endedAt, "one at a time");
  assert.deepEqual((await samplesOf(bed, runs[0].id)).map((sample) => sample.sampleId), ["only-11"]);
  // The same seeds again use the versions that are there.
  const again = await queue(bed, { seeds: [23, 11] });
  assert.deepEqual(again.jobs.map((job) => job.versionId), [ended.jobs[2].versionId, ended.jobs[0].versionId]);
  await over(bed, again.id);
  assert.equal((await bed.on.api("GET", `${bed.route}/versions`)).items.length, 3);
});

test("jobs go side by side, each with a GPU of its own, and a second batch waits its turn", async () => {
  const bed = await setup({ mode: "wait" });
  const first = await queue(bed, { seeds: [1, 2, 3], devices: ["4", "5"] });
  assert.equal(first.parallel, 2);
  const second = await queue(bed, { seeds: [4] });
  const runs = await until("two runs to go", () => bed.on.api("GET", `${bed.route}/runs`), (list) => list.items.filter((run) => run.status === "running").length === 2);
  assert.deepEqual(runs.items.map((run) => run.device).sort(), ["4", "5"]);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(jobs(await batchOf(bed, second.id)), [["seed 4", "waiting"]]);
  const progress = await bed.on.api("GET", "/progress");
  assert.deepEqual(progress.runs.filter((run) => run.projectId === bed.project).map((run) => run.title).sort(), ["Probe v2", "Probe v3"]);
  assert.deepEqual(progress.queue.filter((batch) => batch.projectId === bed.project).map((batch) => batch.id), [first.id, second.id]);
  await bed.set("");
  assert.equal((await over(bed, first.id)).standing, "completed");
  assert.equal((await over(bed, second.id)).standing, "completed");
  const outputs = new Set();
  for (const run of (await bed.on.api("GET", `${bed.route}/runs`)).items) for (const sample of await samplesOf(bed, run.id)) outputs.add(sample.output);
  assert.ok(outputs.has("4") && outputs.has("5"), [...outputs].join());
});

test("a job that fails ends the batch, unless the rest are to go on; one that wrote nothing may be tried once more", async () => {
  const bed = await setup({ mode: "fail-2" });
  const strict = await over(bed, (await queue(bed, { seeds: [1, 2, 3] })).id);
  assert.deepEqual(jobs(strict), [["seed 1", "completed"], ["seed 2", "failed"], ["seed 3", "skipped"]]);
  assert.equal(strict.jobs[1].reason, "It ended with exit code 3.");
  assert.match(strict.jobs[2].reason, /seed 2 did not complete/);
  const lenient = await over(bed, (await queue(bed, { seeds: [1, 2, 3], keepGoing: true, retry: true })).id);
  assert.deepEqual(jobs(lenient), [["seed 1", "completed"], ["seed 2", "failed"], ["seed 3", "completed"]]);
  assert.equal(lenient.jobs[1].runs.length, 2, "tried twice");
  assert.equal(lenient.said, "2 of 3 completed, 1 failed");
});

test("a batch can be paused, go on, be stopped and be forgotten, and what makes no sense is refused", async () => {
  const bed = await setup({ mode: "wait" });
  const batch = await queue(bed, { seeds: [1, 2] });
  await until("the first to run", () => batchOf(bed, batch.id), (item) => item.jobs[0].runs.length === 1);
  assert.equal((await change(bed, batch.id, "pause")).standing, "paused");
  await bed.set("");
  await until("the first to complete", () => batchOf(bed, batch.id), (item) => item.jobs[0].status === "completed");
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.deepEqual(jobs(await batchOf(bed, batch.id)), [["seed 1", "completed"], ["seed 2", "waiting"]]);
  await bed.set("wait");
  await change(bed, batch.id, "continue");
  await until("the second to run", () => batchOf(bed, batch.id), (item) => item.jobs[1].runs.length === 1);
  assert.equal((await bed.on.call("POST", `${bed.route}/queue/${batch.id}/forget`, {})).status, 409);
  await change(bed, batch.id, "stop");
  const stopped = await over(bed, batch.id);
  assert.deepEqual(jobs(stopped), [["seed 1", "completed"], ["seed 2", "stopped"]]);
  await change(bed, batch.id, "forget");
  assert.equal(await batchOf(bed, batch.id), undefined);
  for (const [request, expected] of [[{ seeds: [1, 1] }, /twice/], [{ minutes: 0 }, /1 minute/], [{ place: "ssh" }, /no remote host/], [{ version: "", versions: [] }, /Name the version/], [{ parallel: 2, devices: ["0"] }, /as many GPUs/]]) {
    const answer = await bed.on.call("POST", `${bed.route}/queue`, { version: bed.version.id, ...request });
    assert.ok(answer.status >= 400, JSON.stringify(request));
    assert.match(answer.body.error, expected);
  }
});

test("the queue goes on after the runtime restarts, and an interrupted job goes on from the samples it has", () => reopenable(async (bed, reopen) => {
  const batch = await queue(bed, { seeds: [1, 2] });
  await support.firstSample(bed, batch.id);
  await reopen(() => bed.set(""));
  const ended = await over(bed, batch.id);
  assert.deepEqual(jobs(ended), [["seed 1", "completed"], ["seed 2", "completed"]], JSON.stringify(ended));
  const [first, resumed] = ended.jobs[0].runs;
  assert.equal((await bed.on.api("GET", `${bed.route}/runs/${first}`)).status, "interrupted");
  assert.equal((await bed.on.api("GET", `${bed.route}/runs/${resumed}`)).resumes, first);
  assert.deepEqual((await samplesOf(bed, resumed)).map((sample) => sample.sampleId), ["first-1", "only-1"]);
}, { mode: "wait" }));

test("a program that starts over each time is run once more from the start, whenever the app was closed", () => reopenable(async (bed, reopen) => {
  const batch = await queue(bed, { seeds: [1, 2] });
  await support.firstSample(bed, batch.id);
  await reopen(() => bed.set("all"));
  const ended = await over(bed, batch.id);
  assert.deepEqual(jobs(ended), [["seed 1", "completed"], ["seed 2", "completed"]], JSON.stringify(ended));
  const runs = await Promise.all(ended.jobs[0].runs.map((id) => bed.on.api("GET", `${bed.route}/runs/${id}`)));
  // The second was handed the first one's sample, and wrote it again.
  assert.deepEqual(runs.map((run) => run.status), ["interrupted", "protocol_error", "completed"]);
  assert.deepEqual((await samplesOf(bed, runs[2].id)).map((sample) => sample.sampleId), ["first-1", "second-1"]);
}, { mode: "all but slowly" }));

const signals = { skip: process.platform === "win32" && "a process has no signal to ignore there" };

test("a batch that was stopped stays stopped when the app is closed before its program has ended", signals, () => reopenable(async (bed, reopen) => {
  const batch = await queue(bed, { seeds: [1, 2] });
  await support.firstSample(bed, batch.id);
  await change(bed, batch.id, "stop");
  await reopen(() => bed.set(""));
  const ended = await over(bed, batch.id);
  assert.deepEqual(jobs(ended), [["seed 1", "stopped"], ["seed 2", "skipped"]], JSON.stringify(ended));
  assert.equal(ended.jobs[0].runs.length, 1);
}, { mode: "slow to end" }));

test("jobs that go side by side are ended together when the app closes, and what it cannot read of the queue is kept", signals, () => reopenable(async (bed, reopen) => {
  const batch = await queue(bed, { seeds: [1, 2, 3, 4], parallel: 4 });
  for (const job of batch.jobs.keys()) await support.firstSample(bed, batch.id, job);
  assert.equal((await bed.on.api("GET", "/activity")).runs, 4);
  const began = Date.now();
  let took;
  await reopen(async (dataDir) => {
    took = Date.now() - began;
    const file = path.join(dataDir, "run-queue.json");
    const saved = JSON.parse(await readFile(file, "utf8"));
    saved.batches.unshift({ id: "batch_of_a_later_version", place: { kind: "elsewhere" } });
    await writeFile(file, JSON.stringify(saved));
    await bed.set("");
  });
  assert.ok(took < 8_000, `each takes three seconds to end by force: ${took} ms`);
  assert.equal((await over(bed, batch.id)).standing, "completed");
  const kept = JSON.parse(await readFile(path.join(bed.on.runtime.dataDir, "run-queue.json"), "utf8"));
  assert.deepEqual(kept.batches.map((item) => item.id), ["batch_of_a_later_version", batch.id]);
}, { mode: "stubborn" }));

test("a job that was being started when the app closed did not fail, and is started when it opens", signals, () => reopenable(async (bed, reopen) => {
  // One job runs on for a moment when it is asked to end, and the other is still being asked which Python it has.
  const { on } = bed;
  const second = await slowToStart(bed);
  const batch = await on.api("POST", `${bed.route}/queue`, { versions: [bed.version.id, second.id], parallel: 2, minutes: 5 });
  const stubborn = await until("one to run beside the other", async () => (await on.api("GET", `${bed.route}/runs`)).items.find((run) => run.status === "running"));
  await until("it to be deaf to signals", () => samplesOf(bed, stubborn.id), (samples) => samples.length > 0);
  assert.deepEqual((await on.api("GET", `${bed.route}/runs`)).items.map((run) => run.status).toSorted(), ["running", "starting"]);
  assert.equal((await on.api("GET", "/activity")).runs, 2, "one that is being started is work too");
  await reopen(() => bed.set(""));
  assert.deepEqual(jobs(await over(bed, batch.id)), [["Probe v1", "completed"], ["Slow v1", "completed"]]);
}, { mode: "stubborn" }));

/** A version whose Python takes a moment to say what it has, which every start of it waits for. */
async function slowToStart(bed) {
  const python = (wait) => `#!${process.execPath}
    const fs = require("node:fs");
    if (process.argv[2] === "-") {
      fs.readFileSync(0);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${wait});
      console.log(JSON.stringify({ version: "3.12.4", packages: {}, from: {} }));
    } else fs.appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: "asked", scores: {}, error: null }) + "\\n");
  `;
  await placeProgram(path.join(bed.folder, "python"), python(2500));
  // The project's own is asked for the job whose command names none.
  await placeProgram(path.join(bed.folder, "python-quick"), python(0));
  await bed.on.api("PUT", `${bed.route}/environment`, { python: "./python-quick" });
  const slow = await bed.on.api("POST", `${bed.route}/experiments`, { title: "Slow", command: "./python probe.mjs", inputs: { code: ["probe.mjs"] } });
  return bed.on.api("POST", `${bed.route}/experiments/${slow.id}/versions`, {});
}

test("stopping a batch stops the job that is being started, and none of it runs", signals, async () => {
  const bed = await setup();
  const version = await slowToStart(bed);
  const batch = await queue(bed, { version: version.id });
  const run = await until("its run to be made", async () => (await bed.on.api("GET", `${bed.route}/runs`)).items[0]);
  assert.equal(run.status, "starting");
  assert.equal((await change(bed, batch.id, "stop")).standing, "going", "it has not ended yet");
  assert.deepEqual(jobs(await over(bed, batch.id)), [["Slow v1", "stopped"]]);
  const ended = await bed.on.api("GET", `${bed.route}/runs/${run.id}`);
  assert.deepEqual([ended.status, ended.pid], ["stopped", undefined], "no process of it ever was");
});

test("the end of a run that could not be saved is saved when it can be, and the queue goes on", { skip: process.platform === "win32" && "folders have no such modes there" }, async () => {
  const bed = await setup({ mode: "wait" });
  const batch = await queue(bed, { seeds: [1, 2] });
  const run = await support.firstSample(bed, batch.id);
  const folder = path.join(bed.folder, ".workbench/research/runs", run);
  await chmod(folder, 0o555);
  await bed.set("");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await bed.on.api("GET", `${bed.route}/runs/${run}`)).status, "running");
  await chmod(folder, 0o755);
  assert.deepEqual(jobs(await over(bed, batch.id)), [["seed 1", "completed"], ["seed 2", "completed"]]);
});

test("removing a project ends its runs and its batches", async () => {
  const bed = await setup({ mode: "wait" });
  const batch = await queue(bed, { seeds: [1, 2] });
  const run = await support.firstSample(bed, batch.id);
  const { pid } = await until("its process", () => bed.on.api("GET", `${bed.route}/runs/${run}`), (item) => item.pid);
  await bed.on.api("DELETE", `/projects/${bed.project}`);
  await until("its program to end", async () => { try { process.kill(pid, 0); return false; } catch { return true; } });
  await until("nothing to go on", () => bed.on.api("GET", "/activity"), (activity) => activity.runs === 0 && activity.waiting === 0);
  const { batches } = JSON.parse(await readFile(path.join(workbench.runtime.dataDir, "run-queue.json"), "utf8"));
  assert.equal(batches.some((item) => item.id === batch.id), false);
});

test("a chat hears how a run it started ended, once, when it was not there to see it", async () => {
  const bed = await assisted();
  const first = await bed.chat.turn([["research_run", { action: "start", version: bed.version.id }]]);
  const run = first.actions[0].result.run;
  assert.equal(run.by, "assistant");
  const turns = await until("the chat to be told", bed.turns, (list) => list.length === 2 && list[1].status === "completed");
  assert.deepEqual([turns[1].automatic, turns[1].fromRuns], [true, [run.id]]);
  assert.match(turns[1].input, /^"Probe" version 1 completed, 1 samples\./);
  const heard = bed.chat.model.requests.at(-1).messages.at(-1);
  assert.match(JSON.stringify(heard), /Experiment runs you started have ended/);
  // One it waited for, or stopped itself, is no news to it.
  await bed.chat.turn([["research_run", { action: "start", version: bed.version.id, attempt: 2 }], ["research_read", { what: "runs" }]]);
  const before = (await until("that run's end to be told", bed.turns, (list) => list.length === 4 && list[3].status === "completed")).length;
  const waited = await bed.chat.start([["research_run", { action: "start", version: bed.version.id, attempt: 3 }]]);
  const started = (await workbench.finished(waited.id)).actions[0].result.run;
  await until("the third report", bed.turns, (list) => list.length === before + 2 && list.at(-1).status === "completed");
  assert.equal(started.versionId, bed.version.id);
  await bed.set("wait");
  const stopped = await bed.chat.turn([["research_run", { action: "start", version: bed.version.id, attempt: 4 }]]);
  const long = stopped.actions[0].result.run.id;
  await bed.chat.turn([["research_run", { action: "stop", run: long }]]);
  await until("it to stop", () => workbench.api("GET", `${bed.route}/runs/${long}`), (item) => item.status === "stopped");
  const count = (await bed.turns()).length;
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal((await bed.turns()).length, count, "nothing was reported of a run it stopped");
});

test("a chat in the middle of a later turn hears of its run when that turn has ended", async () => {
  const bed = await assisted({ mode: "wait" });
  await bed.chat.turn([], "hello");
  await bed.chat.turn([["research_run", { action: "start", version: bed.version.id }]]);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  // The third turn's model takes its time, while the run ends.
  const going = await bed.chat.start([async (_, response) => {
    await held;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "r", object: "chat.completion", model: "scripted", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "thought about it" } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  }], "something else");
  await bed.set("");
  await until("the run to end", async () => (await workbench.api("GET", `${bed.route}/runs`)).items[0], (run) => run.status === "completed");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await bed.turns()).length, 3, "nothing starts beside the turn that is going");
  release();
  assert.equal((await workbench.finished(going.id)).output, "thought about it");
  const turns = await until("the chat to be told", bed.turns, (list) => list.length === 4 && list[3].status === "completed");
  assert.equal(turns[3].fromRuns.length, 1);
});

test("where reports wait, a run's end starts no turn and comes with the next message", async () => {
  const bed = await assisted();
  await workbench.api("PATCH", `/threads/${bed.chat.thread.id}`, { reportsWait: true });
  await bed.chat.turn([["research_run", { action: "start", version: bed.version.id }]]);
  await until("the run to end", async () => (await workbench.api("GET", `${bed.route}/runs`)).items[0], (run) => run.status === "completed");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await bed.turns()).length, 1);
  const next = await bed.chat.turn([], "and now?");
  assert.match(next.input, /^and now\?[\s\S]*sources="run reports"[\s\S]*"Probe" version 1 completed/);
});

test("a chat the person stopped does not start again when its run ends, and hears of it with their next message", async () => {
  const bed = await assisted({ mode: "wait" });
  bed.chat.model.queue.push(["research_run", { action: "start", version: bed.version.id }]);
  // The turn is still at work when the person stops it.
  const going = await bed.chat.start([() => {}]);
  await until("the run to be there", async () => (await workbench.api("GET", `${bed.route}/runs`)).items, (list) => list.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 700));
  await workbench.api("POST", `/runs/${going.id}/stop`, {});
  assert.equal((await workbench.finished(going.id)).status, "cancelled");
  await bed.set("");
  await until("the run to end", async () => (await workbench.api("GET", `${bed.route}/runs`)).items[0], (run) => run.status === "completed");
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal((await bed.turns()).length, 1, "nothing starts by itself after the person stopped it");
  const next = await bed.chat.turn([], "and now?");
  assert.match(next.input, /^and now\?[\s\S]*sources="run reports"[\s\S]*"Probe" version 1 completed/);
});

test("a run waited for in the turn that started it is not reported again", async () => {
  const bed = await assisted();
  bed.chat.model.queue.push(["research_run", { action: "start", version: bed.version.id }]);
  // The second step waits for the run the first one started.
  bed.chat.model.queue.push(async (_, response) => {
    const [run] = (await workbench.api("GET", `${bed.route}/runs`)).items;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "r", object: "chat.completion", model: "scripted", choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: "", tool_calls: [{ id: "wait", type: "function", function: { name: "research_wait", arguments: JSON.stringify({ run: run.id }) } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
  const turn = await workbench.finished((await workbench.api("POST", `/agents/${bed.chat.agent.id}/runs`, { input: "go", threadId: bed.chat.thread.id })).id);
  assert.equal(turn.actions[1].result.ended, true, JSON.stringify(turn.actions));
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal((await bed.turns()).length, 1);
});

test("the assistant queues seeds and is told once how the whole queue went; the person gets one notice of it", async () => {
  const bed = await assisted({ mode: "fail-2" });
  const { items: earlier } = await workbench.api("GET", "/notices");
  const turn = await bed.chat.turn([["research_run", { action: "queue", version: bed.version.id, seeds: [1, 2, 3], keepGoing: true, title: "Three seeds" }]]);
  const queued = turn.actions[0].result.queue;
  assert.equal(queued.by, "assistant");
  const turns = await until("the chat to be told", bed.turns, (list) => list.length === 2 && list[1].status === "completed", 60);
  assert.deepEqual(turns[1].fromRuns, [queued.id]);
  assert.match(turns[1].input, /^The queue "Three seeds" ended: 2 of 3 completed, 1 failed\./);
  assert.match(JSON.stringify(bed.chat.model.requests.at(-1).messages.at(-1)), /seed 2.*exit code 3/);
  const looked = await bed.chat.turn([["research_read", { what: "queue" }]]);
  assert.equal(looked.actions[0].result.items[0].standing, "incomplete");
  const known = new Set(earlier.map((notice) => notice.id));
  const news = (await workbench.api("GET", "/notices")).items.filter((notice) => !known.has(notice.id) && notice.projectId === bed.project);
  assert.deepEqual(news.filter((notice) => notice.kind === "queue_ended").map((notice) => [notice.title, notice.status, notice.said]), [["Three seeds", "incomplete", "2 of 3 completed, 1 failed"]]);
  assert.deepEqual(news.filter((notice) => notice.kind === "run_ended"), [], "its jobs are told together");
  assert.ok(news.some((notice) => notice.kind === "turn_ended" && notice.threadId === bed.chat.thread.id));
  const after = await workbench.api("GET", `/notices?after=${news[0].id}`);
  assert.equal(after.items.some((notice) => notice.id === news[0].id), false);
});

test("the end of a run started by hand reaches whoever follows the runtime's events", async () => {
  const bed = await setup();
  const token = (await readFile(path.join(workbench.runtime.dataDir, "runtime-token"), "utf8")).trim();
  const controller = new AbortController();
  const response = await fetch(`${workbench.runtime.origin}/events`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
  let heard = "";
  const reading = (async () => { try { for await (const chunk of response.body) heard += Buffer.from(chunk).toString("utf8"); } catch { /* ended by the test */ } })();
  await until("the stream to open", async () => heard.includes("event: ready"));
  const run = await workbench.api("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: "by-hand" });
  const notice = await until("the notice", async () => /event: notice\ndata: (.*)/.exec(heard)?.[1]);
  controller.abort();
  await reading;
  const told = JSON.parse(notice);
  assert.deepEqual([told.kind, told.status, told.title, told.runId, told.samples], ["run_ended", "completed", "Probe v1", run.id, 1]);
});

test("a run that the assistant paused and let go on is still told when it ends, and a queue it stopped itself is not", { skip: process.platform === "win32" && "Windows cannot pause a process" }, async () => {
  const bed = await assisted({ mode: "wait" });
  const started = await bed.chat.turn([["research_run", { action: "start", version: bed.version.id }]]);
  const { id } = started.actions[0].result.run;
  await until("it to run", () => workbench.api("GET", `${bed.route}/runs/${id}`), (run) => run.status === "running");
  await bed.chat.turn([["research_run", { action: "pause", run: id }], ["research_run", { action: "continue", run: id }]]);
  await bed.set("");
  const told = await until("the chat to be told", bed.turns, (list) => list.length === 3 && list[2].status === "completed");
  assert.deepEqual(told[2].fromRuns, [id]);

  await bed.set("wait");
  const queued = await bed.chat.turn([["research_run", { action: "queue", version: bed.version.id, seeds: [1, 2] }]]);
  const batch = queued.actions[0].result.queue.id;
  await support.firstSample(bed, batch);
  await bed.chat.turn([["research_run", { action: "stop_queue", queue: batch }]]);
  await over(bed, batch);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await bed.turns()).length, 5, "it knows of what it stopped");
});

/** The bed as a git project, whose copies have the folder that says what runs do only through the project. */
async function inGit(options) {
  const bed = await assisted(options);
  await writeFile(path.join(bed.folder, ".gitignore"), "outside/\n.workbench/\n");
  commitAll(bed.folder);
  return bed;
}

test("a task whose runs are going on is not done: it says what it waits for, and its chat hears of it at the end", async () => {
  const bed = await inGit({ mode: "wait" });
  // The chat's request and the task's come at the same time: each is answered by what it asks.
  const steps = { "a long run": [["research_run", { action: "start", version: bed.version.id }]], "hand it over": [["research_task_start", { prompt: "Do a long run" }]] };
  const answer = (_, response) => {
    const { messages } = bed.chat.model.requests.at(-1);
    const asked = messages.filter((message) => message.role === "user").at(-1);
    const text = JSON.stringify(asked.content);
    const calls = messages.at(-1) === asked ? Object.entries(steps).find(([words]) => text.includes(words))?.[1] ?? [] : [];
    const message = calls.length ? { role: "assistant", content: "", tool_calls: calls.map(([name, args], index) => ({ id: `step_${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) } : { role: "assistant", content: "done" };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "r", object: "chat.completion", model: "scripted", choices: [{ index: 0, finish_reason: calls.length ? "tool_calls" : "stop", message }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  };
  const first = await bed.chat.turn(Array(12).fill(answer), "hand it over");
  const { task } = first.actions[0].result;
  const threads = () => workbench.api("GET", `/agents/${bed.chat.agent.id}/threads`);
  const status = await until("the task to wait for its run", () => workbench.api("GET", `/threads/${task}/worktree`), (item) => Boolean(item.goesOn));
  assert.deepEqual(status.goesOn, { runs: 1, batches: [] });
  await until("the task's turn to end", async () => (await workbench.api("GET", "/runs?limit=200")).find((run) => run.threadId === task)?.status, (item) => item === "completed");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await threads()).find((item) => item.id === bed.chat.thread.id).taskReports, undefined, "it has not ended, so nothing is reported");
  bed.chat.model.queue.length = 0;
  const [read] = (await bed.chat.turn([["research_task_read", { what: "status", task }]], "how is it?")).actions;
  assert.deepEqual([read.result.status, read.result.waitsFor], ["waiting_for_runs", { runs: 1, batches: [] }]);
  const notice = (await workbench.api("GET", "/notices")).items.find((item) => item.kind === "turn_ended" && item.threadId === task);
  assert.deepEqual(notice.goesOn, { runs: 1, batches: [] }, "the person is not told that it has finished");
  await bed.set("");
  const told = await until("the chat to hear of it", threads, (list) => list.find((item) => item.id === bed.chat.thread.id).taskReports?.length > 0);
  const [report] = told.find((item) => item.id === bed.chat.thread.id).taskReports;
  assert.deepEqual([report.task, report.report.status], [task, "completed"]);
  const turns = (await workbench.api("GET", "/runs?limit=200")).filter((run) => run.threadId === task);
  assert.equal(turns.length, 2, "it was told of its run, and then it was done");
  assert.equal((await workbench.api("GET", `/threads/${task}/worktree`)).goesOn, undefined);
});

test("a chat whose own copy was thrown away does not go on in the project when its run ends", async () => {
  const bed = await inGit({ mode: "wait" });
  // A run on this computer keeps the copy; a queue that waits its turn behind another does not.
  const first = await queue(bed, { seeds: [1] });
  await support.firstSample(bed, first.id);
  await workbench.api("POST", `/threads/${bed.chat.thread.id}/worktree`);
  await bed.chat.turn([["research_run", { action: "queue", version: bed.version.id, seeds: [2, 3], title: "Mine" }]]);
  assert.deepEqual((await workbench.api("GET", `/threads/${bed.chat.thread.id}/worktree`)).goesOn, { runs: 0, batches: ["Mine"] });
  await workbench.api("POST", `/threads/${bed.chat.thread.id}/worktree/finish`, { how: "discard" });
  await bed.set("");
  const mine = (await workbench.api("GET", `${bed.route}/queue`)).items.find((item) => item.title === "Mine");
  assert.equal((await over(bed, mine.id)).standing, "completed", "its runs go on without it");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await bed.turns()).length, 1, "nobody asked it to work in the project");
  const next = await bed.chat.turn([], "what came of it?");
  assert.match(next.input, /The queue \"Mine\" ended: 2 of 2 completed/);
});

test("an experiment with runs in the queue is not deleted", async () => {
  const bed = await setup({ mode: "wait" });
  const other = await workbench.api("POST", `${bed.route}/experiments`, { title: "Other", command: "node probe.mjs", inputs: { code: ["probe.mjs"] } });
  const version = await workbench.api("POST", `${bed.route}/experiments/${other.id}/versions`, {});
  const first = await queue(bed, { seeds: [1] });
  await support.firstSample(bed, first.id);
  const waiting = await workbench.api("POST", `${bed.route}/queue`, { version: version.id, seeds: [2] });
  const remove = () => workbench.call("DELETE", `${bed.route}/experiments/${other.id}?expectedRevision=1`);
  const refused = await remove();
  assert.deepEqual([refused.status, /still in the queue/.test(refused.body.error)], [409, true]);
  await change(bed, waiting.id, "stop");
  assert.equal((await remove()).status, 200);
  await change(bed, first.id, "stop");
  await over(bed, first.id);
});

test("the person is told of a run that the app's end cut short", signals, () => reopenable(async (bed, reopen) => {
  const run = await bed.on.api("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: "cut-short" });
  await until("it to run", () => samplesOf(bed, run.id), (samples) => samples.length > 0);
  bed.on.runtime.child.kill("SIGKILL");
  await reopen();
  const notice = await until("the notice", async () => (await bed.on.api("GET", "/notices")).items.find((item) => item.runId === run.id));
  assert.deepEqual([notice.kind, notice.status, notice.title], ["run_ended", "interrupted", "Probe v1"]);
}, { mode: "wait" }));

test("the person is told when a sub-agent waits for them, and what its chat then waits for", async () => {
  const folder = await workbench.folder();
  await mkdir(path.join(folder, "build"));
  const chat = await workbench.chat(folder, { autonomy: "default", mcpConnectionIds: ["general-skills"] });
  const parent = await chat.start([["delegate", { task: "Clean the build folder.", tools: "all" }], ["code", { command: "rm -rf build" }]], "tidy up");
  const child = await until("the sub-agent to wait", async () => (await workbench.api("GET", `/runs/${parent.id}`)).children?.find((run) => run.status === "waiting_approval"));
  const notice = await until("the notice", async () => (await workbench.api("GET", "/notices")).items.find((item) => item.kind === "turn_waiting" && item.turnId === child.id));
  assert.equal(notice.threadId, chat.thread.id);
  const [turn] = (await workbench.api("GET", "/progress")).turns.filter((item) => item.threadId === chat.thread.id);
  assert.deepEqual([turn.id, turn.waitingFor.map((item) => [item.turnId, item.tool, item.arguments.command])], [parent.id, [[child.id, "code", "rm -rf build"]]]);
  await workbench.api("POST", `/runs/${parent.id}/stop`);
});

/** An answer of the scripted model to whichever chat asks, by the words its last message has: the calls, or `done`. */
function byWords(chat, steps) {
  return (_, response) => {
    const { messages } = chat.model.requests.at(-1);
    const asked = messages.filter((message) => message.role === "user").at(-1);
    const text = JSON.stringify(asked.content);
    const calls = messages.at(-1) === asked ? Object.entries(steps).find(([words]) => text.includes(words))?.[1] ?? [] : [];
    const message = calls.length ? { role: "assistant", content: "", tool_calls: calls.map(([name, args], index) => ({ id: `step_${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) } : { role: "assistant", content: "done" };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "r", object: "chat.completion", model: "scripted", choices: [{ index: 0, finish_reason: calls.length ? "tool_calls" : "stop", message }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  };
}

test("a sub-agent does not get the reports meant for its chat, nor does what it reads count as told", async () => {
  const folderBed = await setup();
  const chat = await workbench.chat(folderBed.folder, { mcpConnectionIds: ["research", "general-skills"] });
  const turns = async () => (await workbench.api("GET", "/runs?limit=200")).filter((run) => run.threadId === chat.thread.id && !run.parentRunId).reverse();
  let run;
  chat.model.queue.push(["research_run", { action: "start", version: folderBed.version.id }]);
  // The run ends while the turn goes on, and then a sub-agent is asked, which looks at it.
  const wait = async (_, response) => {
    run = (await until("the run to end", async () => (await workbench.api("GET", `${folderBed.route}/runs`)).items[0], (item) => item?.status === "completed")).id;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "r", object: "chat.completion", model: "scripted", choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: "", tool_calls: [{ id: "ask", type: "function", function: { name: "delegate", arguments: JSON.stringify({ task: "Say what sparse probes are.", tools: "all" }) } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  };
  const first = await chat.start([wait, async (_, response) => {
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "r", object: "chat.completion", model: "scripted", choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: "", tool_calls: [{ id: "look", type: "function", function: { name: "research_read", arguments: JSON.stringify({ what: "log", run }) } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  }], "start it, then ask");
  await workbench.finished(first.id);
  const asked = chat.model.requests.find((request) => JSON.stringify(request.messages).includes("sparse probes are") && !JSON.stringify(request.messages).includes("start it, then ask"));
  assert.ok(asked, "the sub-agent was asked");
  assert.doesNotMatch(JSON.stringify(asked.messages), /Experiment runs you started have ended/);
  const told = await until("the chat to be told", turns, (list) => list.length === 2 && list[1].status === "completed");
  assert.deepEqual((await workbench.api("GET", `/runs/${told[1].id}`)).fromRuns, [run]);
});

test("a run that is still being started when its chat is stopped is told of all the same, and holds the queue", signals, async () => {
  const bed = await assisted();
  const slow = await slowToStart({ ...bed, on: workbench });
  const going = await bed.chat.start([["research_run", { action: "start", version: slow.id }]]);
  const run = await until("the run to be made", async () => (await workbench.api("GET", `${bed.route}/runs`)).items[0]);
  assert.equal(run.status, "starting");
  // The queue leaves it its place on this computer, though it has no process yet.
  const batch = await queue({ ...bed, on: workbench }, { seeds: [5] });
  await workbench.api("POST", `/runs/${going.id}/stop`, {});
  assert.equal((await batchOf({ ...bed, on: workbench }, batch.id)).jobs[0].status, "waiting");
  await until("the run to end", () => workbench.api("GET", `${bed.route}/runs/${run.id}`), (item) => item.status === "completed");
  await over({ ...bed, on: workbench }, batch.id);
  // The runtime gathers what ended for half a second before it tells the chat.
  await until("the chat to be told", () => workbench.api("GET", `/agents/${bed.chat.thread.agentId}/threads`), (threads) => threads.find((item) => item.id === bed.chat.thread.id).taskReports?.length > 0);
  const next = await bed.chat.turn([], "and now?");
  assert.match(next.input, /^and now\?[\s\S]*sources="run reports"[\s\S]*"Slow" version 1 completed/);
});

test("a run whose project is removed while it is being started has no process", signals, async () => {
  const bed = await setup();
  const slow = await slowToStart(bed);
  const starting = workbench.call("POST", `${bed.route}/versions/${slow.id}/runs`, { clientId: "by-hand" });
  const run = await until("the run to be made", async () => (await workbench.api("GET", `${bed.route}/runs`)).items[0]);
  await workbench.api("DELETE", `/projects/${bed.project}`);
  await starting;
  const record = JSON.parse(await readFile(path.join(bed.folder, ".workbench/research/runs", run.id, "run.json"), "utf8"));
  assert.deepEqual([record.status, record.pid], ["stopped", undefined]);
});

test("a queue stopped before its job is on record makes no run of it", async () => {
  const bed = await setup();
  await mkdir(path.join(bed.folder, "data"));
  await writeFile(path.join(bed.folder, "data/large.bin"), Buffer.alloc(120 * 1024 * 1024));
  const large = await workbench.api("POST", `${bed.route}/experiments`, { title: "Large", command: "node probe.mjs", inputs: { code: ["probe.mjs"], data: ["data"] } });
  const version = await workbench.api("POST", `${bed.route}/experiments/${large.id}/versions`, {});
  const batch = await workbench.api("POST", `${bed.route}/queue`, { version: version.id });
  await until("it to be started", () => batchOf(bed, batch.id), (item) => item.jobs[0].status === "running");
  await change(bed, batch.id, "stop");
  const ended = await over(bed, batch.id);
  const runs = (await workbench.api("GET", `${bed.route}/runs`)).items;
  // Its data takes a while to look through; a computer that is quicker than this has made the run, and then stops it.
  if (runs.length === 0) assert.deepEqual(ended.jobs.map((job) => [job.status, job.reason]), [["skipped", "The queue was stopped."]]);
  else assert.deepEqual([runs[0].status, runs[0].pid], ["stopped", undefined]);
});

test("the queue and the chat wait for a project whose folder is away, and go on when it is back", signals, () => reopenable(async (bed, reopen) => {
  const batch = await queue(bed, { seeds: [1, 2] });
  await support.firstSample(bed, batch.id);
  await reopen(async () => { await bed.set(""); await rename(bed.folder, `${bed.folder}-away`); });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  await rename(`${bed.folder}-away`, bed.folder);
  assert.deepEqual(jobs(await over(bed, batch.id)), [["seed 1", "completed"], ["seed 2", "completed"]]);
}, { mode: "wait" }));

test("a run that an ordinary quit cut short is told of when the app opens again", signals, () => reopenable(async (bed, reopen) => {
  const run = await bed.on.api("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: "quit" });
  await until("it to run", () => samplesOf(bed, run.id), (samples) => samples.length > 0);
  await reopen();
  const notices = async () => (await bed.on.api("GET", "/notices")).items.filter((item) => item.runId === run.id);
  assert.deepEqual((await until("the notice", notices, (list) => list.length > 0)).map((item) => [item.kind, item.status]), [["run_ended", "interrupted"]]);
  await reopen();
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal((await notices()).length, 1, "and once only");
}, { mode: "wait" }));

test("the end of a run waits for the check of the turn before it, and never starts a second turn beside the one that mends it", { skip: process.platform === "win32" }, async () => {
  const bed = await assisted();
  await workbench.api("PATCH", `/projects/${bed.project}`, { verifyCommand: "sleep 3; echo a test failed; exit 1" });
  const chat = await workbench.chat(bed.folder, { mcpConnectionIds: ["research", "general-skills"], autonomy: "full" });
  const turns = async () => (await workbench.api("GET", "/runs?limit=200")).filter((run) => run.threadId === chat.thread.id && !run.parentRunId).reverse();
  await chat.turn([["files", { action: "write", path: "note.txt", content: "changed" }], ["research_run", { action: "start", version: bed.version.id }]], "change it and run it");
  await until("the run to end", async () => (await workbench.api("GET", `${bed.route}/runs`)).items[0], (run) => run.status === "completed");
  assert.equal((await turns()).length, 1, "the check is still going");
  const list = await until("the turn that mends it", turns, (found) => found.length > 1 && found.every((turn) => turn.status === "completed"));
  const { input } = await workbench.api("GET", `/runs/${list[1].id}`);
  assert.match(input, /failed \(exit 1\) after your changes[\s\S]*"Probe" version 1 completed/, "one turn is told of both");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await turns()).length, 2);
});

test("waiting for a task holds until its runs have ended, and a task whose sub-agent waits for the person says so", async () => {
  const bed = await inGit({ mode: "wait" });
  const steps = { "a long run": [["research_run", { action: "start", version: bed.version.id }]], "hand it over": [["research_task_start", { prompt: "Do a long run" }]] };
  const first = await bed.chat.turn(Array(12).fill(byWords(bed.chat, steps)), "hand it over");
  const { task } = first.actions[0].result;
  await until("the task to wait for its run", () => workbench.api("GET", `/threads/${task}/worktree`), (item) => Boolean(item.goesOn));
  await until("the task's turn to end", async () => (await workbench.api("GET", "/runs?limit=200")).find((run) => run.threadId === task)?.status, (item) => item === "completed");
  // What the turn did is looked at for a moment first, and the list says so.
  const listed = await until("the look at its turn to end", async () => (await workbench.api("GET", `${bed.route}/tasks`)).items.find((item) => item.task === task), (item) => !item.checking);
  assert.deepEqual(listed, { task, status: "completed", waitingFor: 0, goesOn: { runs: 1, batches: [] } });
  bed.chat.model.queue.length = 0;
  const began = Date.now();
  const [short] = (await bed.chat.turn([["research_task_read", { what: "wait", task, seconds: 2 }]], "wait a little")).actions;
  assert.ok(Date.now() - began >= 2000, "it held for as long as it was asked to");
  assert.equal(short.result.status, "waiting_for_runs");
  await bed.set("");
});

test("a task merged or thrown away while its work is checked does not go on, and until then it is not done", { skip: process.platform === "win32" }, async () => {
  for (const how of ["merge", "discard"]) {
    const bed = await inGit();
    await workbench.api("PATCH", `/projects/${bed.project}`, { verifyCommand: "sleep 3; echo a test failed; exit 1" });
    const steps = { "Make the feature": [["files", { action: "write", path: "feature.txt", content: "made" }]], "hand it over": [["research_task_start", { prompt: "Make the feature" }]] };
    const { task } = (await bed.chat.turn(Array(12).fill(byWords(bed.chat, steps)), "hand it over")).actions[0].result;
    const standing = async () => (await workbench.api("GET", `${bed.route}/tasks`)).items.find((item) => item.task === task);
    await until("the check", standing, (item) => item?.checking === true);
    await workbench.api("POST", `/threads/${task}/worktree/finish`, { how });
    await new Promise((resolve) => setTimeout(resolve, 4500));
    const turns = (await workbench.api("GET", "/runs?limit=200")).filter((run) => run.threadId === task);
    assert.equal(turns.length, 1, `after ${how} nobody mends it in the project itself`);
    const chat = (await workbench.api("GET", `/agents/${bed.chat.agent.id}/threads`)).find((item) => item.id === bed.chat.thread.id);
    assert.equal(chat.taskReports.length, 1, "its chat is told once");
  }
});

test("a task that paused its own run is not waited for, and its chat is told", { skip: process.platform === "win32" }, async () => {
  const bed = await inGit({ mode: "wait" });
  const began = await workbench.api("POST", `${bed.route}/versions/${bed.version.id}/runs`, { clientId: "to-pause" });
  await until("it to run", () => workbench.api("GET", `${bed.route}/runs/${began.id}`), (run) => run.status === "running");
  const steps = { "Watch it": [["research_run", { action: "pause", run: began.id }]], "hand it over": [["research_task_start", { prompt: "Watch it" }]] };
  const { task } = (await bed.chat.turn(Array(12).fill(byWords(bed.chat, steps)), "hand it over")).actions[0].result;
  const threads = () => workbench.api("GET", `/agents/${bed.chat.agent.id}/threads`);
  await until("the chat to hear of it", threads, (list) => list.find((item) => item.id === bed.chat.thread.id).taskReports?.some((item) => item.task === task));
  assert.equal((await workbench.api("GET", `${bed.route}/runs/${began.id}`)).status, "paused");
  await workbench.api("POST", `${bed.route}/runs/${began.id}/stop`);
});
