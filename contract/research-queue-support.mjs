// What the contract tests of the queue share: a project whose program does as it is told, batches of its runs, and a chat whose
// assistant queues them.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { bench, until } from "./files-support.mjs";

/** A program that writes what it was given as its sample, and does what `mode` beside the project says. */
const PROGRAM = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const seed = process.env.WORKBENCH_RUN_SEED ?? "none";
const say = (id, more = {}) => appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: id, input: "in", output: process.env.CUDA_VISIBLE_DEVICES ?? "", scores: { s: Number(seed) || 0 }, error: null, ...more }) + "\\n");
const mode = existsSync("outside/mode") ? readFileSync("outside/mode", "utf8").trim() : "";
if (mode.split(",").includes("fail-" + seed)) process.exit(3);
if (mode === "stubborn") { process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); say("first-" + seed); }
else if (mode === "slow to end") { process.on("SIGTERM", () => setTimeout(() => process.exit(0), 1500)); setInterval(() => {}, 1000); say("first-" + seed); }
else if (mode === "wait") { say("first-" + seed); setInterval(() => { if (readFileSync("outside/mode", "utf8").trim() !== "wait") { say("second-" + seed); process.exit(0); } }, 50); }
else if (mode.startsWith("all")) { say("first-" + seed); if (mode === "all but slowly") setInterval(() => {}, 1000); else { say("second-" + seed); } }
else { say("only-" + seed); }
`;

/** A project with that program frozen as version 1, and a folder git would ignore that says what runs do. */
export async function setup(on, { seeds = [7], mode = "", evaluation } = {}) {
  const folder = await on.folder();
  await writeFile(path.join(folder, "probe.mjs"), PROGRAM);
  await mkdir(path.join(folder, "outside"));
  const set = (text) => writeFile(path.join(folder, "outside/mode"), text);
  await set(mode);
  const made = await on.api("POST", "/projects", { path: folder, grant: true });
  const route = `/projects/${made.id}/research`;
  const experiment = await on.api("POST", `${route}/experiments`, { title: "Probe", command: "node probe.mjs", inputs: { code: ["probe.mjs"] }, seeds, ...(evaluation ? { evaluation } : {}) });
  const version = await on.api("POST", `${route}/experiments/${experiment.id}/versions`, {});
  return { on, folder, set, project: made.id, route, experiment, version };
}

/** The same project with a chat whose agent has the research tools. */
export async function assisted(on, options) {
  const bed = await setup(on, options);
  const chat = await on.chat(bed.folder, { mcpConnectionIds: ["research"] });
  assert.equal(chat.project.id, bed.project);
  /** The chat's turns, oldest first. */
  const turns = async () => {
    const recent = await on.api("GET", "/runs?limit=200");
    const ours = (recent.items ?? recent).filter((run) => run.threadId === chat.thread.id);
    // The runtime lists the newest first.
    return Promise.all(ours.reverse().map((run) => on.api("GET", `/runs/${run.id}`)));
  };
  return { ...bed, chat, turns };
}

export const queue = (bed, request) => bed.on.api("POST", `${bed.route}/queue`, { version: bed.version.id, ...request });
export const change = (bed, batch, action) => bed.on.api("POST", `${bed.route}/queue/${batch}/${action}`, {});
export const batchOf = async (bed, id) => (await bed.on.api("GET", `${bed.route}/queue`)).items.find((item) => item.id === id);
export const over = (bed, id) => until("the batch to end", () => batchOf(bed, id), (batch) => Boolean(batch?.endedAt), 60);
export const jobs = (batch) => batch.jobs.map((job) => [job.label, job.status]);
export const samplesOf = async (bed, run) => (await bed.on.api("GET", `${bed.route}/runs/${run}/samples`)).items.map((item) => item.sample);

/** The first run of a job, once it has written a sample. */
export const firstSample = async (bed, batch, job = 0) => {
  const run = await until("its run", async () => (await batchOf(bed, batch)).jobs[job].runs.at(-1));
  await until("its first sample", () => samplesOf(bed, run), (samples) => samples.length > 0);
  return run;
};

/**
 * Runs `check` with a runtime on a data folder of its own, which `reopen` ends and starts again. The bed's folder outlasts
 * the runtime that made it.
 */
export async function reopenable(check, options) {
  const dataDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "workbench-contract-queue-")));
  const bed = await setup(await bench({ dataDir, keepData: true }), options);
  const reopen = async (meanwhile) => {
    await bed.on.runtime.stop();
    await meanwhile?.(dataDir);
    bed.on = await bench({ dataDir, keepData: true });
  };
  try {
    await check(bed, reopen);
  } finally {
    await bed.on.stop();
    await rm(bed.folder, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  }
}
