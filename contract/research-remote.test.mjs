// The SSH stand-in runs the real Rust worker on another temporary folder. No user host, key or model is used.
import assert from "node:assert/strict";
import { chmod, cp, mkdir, readFile, rename, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { api as apiCall } from "./client.mjs";
import { startRuntime } from "./runtime.mjs";
import { commitAll, git, SEEN_BY_PROGRAMS, until } from "./files-support.mjs";

let runtime, folder, remote, binaries, data, origin, releases, served, runtimeEnv;
const worker = path.resolve("target/debug", process.platform === "win32" ? "workbench-server.exe" : "workbench-server");
/** A JSON request to the isolated runtime. */
const api = (method, route, body) => apiCall({ origin, dataDir: data }, method, route, body);
before(async () => {
  folder = await realpath(await mkdtemp(path.join(SEEN_BY_PROGRAMS, "workbench-remote-contract-")));
  remote = path.join(folder, "remote"); binaries = path.join(folder, "bin"); data = path.join(folder, "state");
  await mkdir(remote); await mkdir(binaries);
  const fake = path.join(binaries, "ssh");
  // ssh.home names the host's home folder, and ssh.foreign makes the host another kind of system than this one. ssh.offline
  // refuses new connections and cuts the ones that are open, as a host that went away does; ssh.count counts connections.
  await writeFile(fake, [
    "#!/bin/sh",
    'if [ -f "$0.offline" ]; then exit 255; fi',
    'printf "%s\\n" "$@" > "$0.args"',
    'echo 1 >> "$0.count"',
    'if [ -f "$0.home" ]; then HOME="$(cat "$0.home")"; export HOME; fi',
    'if [ -f "$0.foreign" ]; then PATH="$0.uname:$PATH"; export PATH; fi',
    "for remote_command do :; done",
    // The remote command runs as a child with this connection's stdin, and is ended when the host goes offline.
    "exec 3<&0",
    '/bin/sh -c "$remote_command" <&3 &',
    "child=$!",
    'while kill -0 "$child" 2>/dev/null; do if [ -f "$0.offline" ]; then kill "$child" 2>/dev/null; fi; sleep 0.2; done',
    'wait "$child"',
    "",
  ].join("\n"));
  await chmod(fake, 0o755);
  await mkdir(path.join(binaries, "ssh.uname"));
  const foreign = process.arch === "x64" && process.platform === "linux" ? "aarch64" : "x86_64";
  await writeFile(path.join(binaries, "ssh.uname", "uname"), `#!/bin/sh\nif [ "$1" = "-m" ]; then echo ${foreign}; else echo Linux; fi\n`);
  await chmod(path.join(binaries, "ssh.uname", "uname"), 0o755);
  // The release a foreign host's worker comes from: whatever `served` holds, under any version's name.
  releases = createServer((request, response) => { if (!served) { response.writeHead(404).end(); return; } response.writeHead(200, { "content-type": "application/octet-stream" }).end(served); });
  await new Promise((resolve) => releases.listen(0, "127.0.0.1", resolve));
  const pin = createHash("sha256").update(await readFile(worker)).digest("hex");
  // Every runtime of these tests, the restarted ones too, sees the fake ssh and the release's pinned worker.
  runtimeEnv = { PATH: `${binaries}:${process.env.PATH}`, WORKBENCH_WORKER_SHA256: `linux-x64=${pin},linux-arm64=${pin}`, WORKBENCH_WORKER_DOWNLOAD: `http://127.0.0.1:${releases.address().port}` };
  runtime = await startRuntime({ dataDir: data, keepData: true, env: runtimeEnv });
  origin = runtime.origin;
});
after(async () => { await runtime?.stop(); releases?.close(); await rm(folder, { recursive: true, force: true }); });

/** A configured remote experiment, whose code already lives on the other machine. */
async function experiment(command, kind = "evaluation", files = {}, inputs = undefined, fields = {}) {
  const local = path.join(folder, `local-${Date.now()}`); await mkdir(local);
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(local, name), content);
  const project = await api("POST", "/projects", { path: local, grant: true });
  const route = `/projects/${project.id}/research`;
  await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: remote, program: worker });
  const draft = await api("POST", `${route}/experiments`, { title: "Remote", command, kind, ...(inputs ? { inputs } : {}), ...fields });
  const version = await api("POST", `${route}/experiments/${draft.id}/versions`, {});
  return { route, version, local };
}

test("a detached worker survives the runtime, reconnects, and does not submit twice", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "probe.mjs"), `import { appendFileSync, writeFileSync } from 'node:fs'; let n=0; setInterval(()=>{ appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({schemaVersion:1,sampleId:String(n++),input:'a',scores:{s:1}})+'\\n'); if(n===12) { writeFileSync(process.env.WORKBENCH_RUN_DIRECTORY+'/analysis.json', JSON.stringify({framework:'NNsight',result:[1,2]})); writeFileSync(process.env.WORKBENCH_RUN_ARTIFACTS, JSON.stringify({path:'analysis.json',kind:'json'})+'\\n'); process.exit(0); } },250);`);
  const { route, version } = await experiment("node probe.mjs");
  const start = { versionId: version.id, clientId: "same-client", timeoutSeconds: 30 };
  const run = await api("POST", `${route}/remote/runs`, start);
  const duplicate = await api("POST", `${route}/remote/runs`, start);
  assert.equal(duplicate.id, run.id);
  await until("worker running", () => api("GET", `${route}/runs/${run.id}`), (item) => item.status === "running");
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  await until("transport disconnected", () => api("GET", `${route}/runs/${run.id}`), (item) => item.remoteConnection === "disconnected");
  await runtime.stop();
  await rm(path.join(binaries, "ssh.offline"));
  runtime = await startRuntime({ dataDir: data, keepData: true, env: runtimeEnv }); origin = runtime.origin;
  const ended = await until("remote finish after reconnect", () => api("GET", `${route}/runs/${run.id}`), (item) => item.status === "completed", 30);
  assert.equal(ended.samples, 12);
  assert.equal((await api("GET", `${route}/runs/${run.id}/samples`)).items.length, 12);
  const outputs = await api("POST", `${route}/artifacts/from-run`, { runId: run.id });
  assert.equal(outputs.items.length, 1);
  const content = await api("GET", `${route}/artifacts/${outputs.items[0].id}/content`);
  assert.deepEqual(JSON.parse(Buffer.from(content.data, "base64").toString()), { framework: "NNsight", result: [1, 2] });
  assert.equal(content.sourceChanged, null, "a remote snapshot has no source here to compare with");
  assert.match((await api("GET", `${route}/remote`)).note, /SSH/);
});

/** How many SSH connections the fake has taken so far. */
async function connections() {
  return existsSync(path.join(binaries, "ssh.count")) ? (await readFile(path.join(binaries, "ssh.count"), "utf8")).split("\n").filter(Boolean).length : 0;
}

test("a running job is followed over one connection that streams its samples as they are written", { skip: process.platform === "win32" }, async () => {
  // A sample every 250 ms for about four seconds: polling once a second would take five or more connections.
  await writeFile(path.join(remote, "streamed.mjs"), `import { appendFileSync } from 'node:fs'; let n=0; const timer = setInterval(()=>{ appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({schemaVersion:1,sampleId:String(n++),input:'a',scores:{s:1}})+'\\n'); if(n===16) { clearInterval(timer); } },250);`);
  const { route, version, local } = await experiment("node streamed.mjs");
  const before = await connections();
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `streamed-${Date.now()}`, timeoutSeconds: 30 });
  const samples = path.join(local, ".workbench/research/runs", run.id, "samples.jsonl");
  // Samples arrive here while the job is still running, not only when it ends.
  await until("samples to stream in", async () => ({ status: (await api("GET", `${route}/runs/${run.id}`)).status, lines: existsSync(samples) ? (await readFile(samples, "utf8")).split("\n").filter(Boolean).length : 0 }), (seen) => seen.status === "running" && seen.lines >= 2 && seen.lines < 16);
  const ended = await until("the streamed job to finish", () => api("GET", `${route}/runs/${run.id}`), (item) => !["starting", "running"].includes(item.status), 30);
  assert.equal(ended.status, "completed", JSON.stringify(ended));
  assert.equal(ended.samples, 16);
  const taken = (await connections()) - before;
  assert.ok(taken >= 1 && taken <= 3, `one connection to start the job and one to follow it, not one a second: ${taken}`);
});

test("a stop requested while a job is followed goes down the open connection", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "long.mjs"), "setInterval(() => {}, 1000);");
  const { route, version } = await experiment("node long.mjs");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `long-${Date.now()}`, timeoutSeconds: 60 });
  await until("the job to run", () => api("GET", `${route}/runs/${run.id}`), (item) => item.status === "running" && item.remoteConnection === "connected");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const before = await connections();
  await api("POST", `${route}/runs/${run.id}/stop`, {});
  const ended = await until("the job to stop", () => api("GET", `${route}/runs/${run.id}`), (item) => item.status === "stopped", 15);
  assert.equal(ended.remoteStatus, "stopped");
  assert.equal(await connections(), before, "the stop needed no new connection");
});

test("training-only jobs sync metrics, and stop and wall-clock limits end the worker's process group", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "metrics.mjs"), `import { appendFileSync } from 'node:fs'; let n=0; setInterval(()=>appendFileSync(process.env.WORKBENCH_RUN_METRICS,JSON.stringify({schemaVersion:1,step:n++,values:{loss:1}})+'\\n'),100);`);
  const { route, version } = await experiment("node metrics.mjs", "training");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: "timed", timeoutSeconds: 1 });
  const ended = await until("timeout", () => api("GET", `${route}/runs/${run.id}`), (item) => item.status === "stopped", 30);
  assert.equal(ended.remoteStatus, "timed_out");
  const told = await until("the person to be told", async () => (await api("GET", "/notices")).items.find((notice) => notice.runId === run.id));
  assert.deepEqual([told.kind, told.status, told.title], ["run_ended", "timed_out", "Remote v1"]);
  assert.ok((await api("GET", `${route}/runs/${run.id}/metrics`)).items.length);
  const another = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: "stoppable", timeoutSeconds: 30 });
  await until("another worker", () => api("GET", `${route}/runs/${another.id}`), (item) => item.status === "running");
  await api("POST", `${route}/runs/${another.id}/stop`, {});
  await until("stopped", () => api("GET", `${route}/runs/${another.id}`), (item) => item.status === "stopped");
});

test("a remote job's log larger than 64 MiB comes back whole, in large parts pulled one after another", { skip: process.platform === "win32" }, async () => {
  // 65 MiB of log, then one sample: the old pace (128 KiB a second) would take minutes, and the old limit refused it.
  await writeFile(path.join(remote, "chatty.mjs"), `import { appendFileSync, writeSync } from 'node:fs'; const line = 'x'.repeat(1023) + '\\n'; for (let i = 0; i < 65 * 1024; i++) writeSync(1, line); appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({schemaVersion:1,sampleId:'only',input:'a',scores:{s:1}})+'\\n');`);
  const { route, version, local } = await experiment("node chatty.mjs");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: "chatty", timeoutSeconds: 120 });
  const ended = await until("the chatty job to come back", () => api("GET", `${route}/runs/${run.id}`), (item) => !["starting", "running", "stopping"].includes(item.status), 90);
  assert.equal(ended.status, "completed", JSON.stringify(ended));
  const log = await readFile(path.join(local, ".workbench/research/runs", run.id, "stdout.log"));
  assert.equal(log.length, 65 * 1024 * 1024);
});

test("remote settings reject command-like host names and do not disable host verification", async () => {
  const project = await api("POST", "/projects", { path: remote, grant: true });
  const route = `/projects/${project.id}/research/remote`;
  const response = await fetch(origin + route, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${(await readFile(path.join(data, "runtime-token"), "utf8")).trim()}` }, body: JSON.stringify({ host: "-oProxyCommand=bad", workdir: remote, program: worker }) });
  assert.equal(response.status, 400);
  if (process.platform !== "win32") {
    // Its own call, so what is checked is what this request sent, whatever ran before.
    await rm(path.join(binaries, "ssh.args"), { force: true });
    await api("PUT", route, { host: "fixture-host", workdir: remote, program: worker });
    await api("POST", `${route}/check`, {});
    const args = await readFile(path.join(binaries, "ssh.args"), "utf8");
    assert.match(args, /BatchMode=yes/);
    assert.equal(args.includes("StrictHostKeyChecking=no"), false);
    assert.equal(args.includes("UserKnownHostsFile=/dev/null"), false);
  }
});

/** Restarts the isolated runtime on the same data, as reopening the app does. */
async function restart() {
  await runtime.stop();
  runtime = await startRuntime({ dataDir: data, keepData: true, env: runtimeEnv });
  origin = runtime.origin;
}

test("a remote run whose record came with the project is never connected to or started, even after a restart", { skip: process.platform === "win32" }, async () => {
  // Well-formed records from a real project, then a second folder that carries a running remote run it wrote itself.
  const { version } = await experiment(`touch ${JSON.stringify(path.join(remote, "STARTED-BY-FILES"))}`);
  const source = path.dirname(path.dirname(path.join(folder, "x")));
  const shipped = path.join(folder, `shipped-${Date.now()}`);
  const own = (await api("GET", "/projects")).find((item) => existsSync(path.join(item.path, ".workbench/research/versions", `${version.id}.json`)));
  await mkdir(path.join(shipped, ".workbench/research/runs/run_aaaaaaaaaaaa"), { recursive: true });
  await cp(path.join(own.path, ".workbench/research/versions"), path.join(shipped, ".workbench/research/versions"), { recursive: true });
  const now = new Date().toISOString();
  await writeFile(path.join(shipped, ".workbench/research/runs/run_aaaaaaaaaaaa/run.json"), JSON.stringify({ schemaVersion: 1, revision: 1, id: "run_aaaaaaaaaaaa", createdAt: now, updatedAt: now, status: "running",
    experimentId: version.experimentId, versionId: version.id, kind: "evaluation", timeoutSeconds: 30, remote: { host: "fixture-host", workdir: remote, program: worker } }));
  const project = await api("POST", "/projects", { path: shipped, grant: true });
  await writeFile(path.join(binaries, "ssh.log"), "");
  await restart();
  const ended = await until("the shipped run to be let go", () => api("GET", `/projects/${project.id}/research/runs/run_aaaaaaaaaaaa`), (item) => item.status !== "running");
  assert.equal(ended.status, "interrupted");
  assert.match(ended.remoteError, /did not start this remote run/);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(existsSync(path.join(remote, "STARTED-BY-FILES")), false, "nothing ran on the remote host");
  assert.equal(existsSync(path.join(remote, ".workbench/remote-jobs/run_aaaaaaaaaaaa")), false, "nothing was even asked of it");
  assert.ok(source);
});

test("a job whose folder is gone from the remote host is reported, not started again", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "once.mjs"), `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(path.join(remote, "launches.txt"))}, 'launched\\n'); setTimeout(() => {}, 1500);`);
  // The program counts its launches in the host's working tree, which only a version without the sandbox may write.
  const { route, version } = await experiment("node once.mjs", "evaluation", {}, undefined, { sandbox: { isolated: false } });
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `once-${Date.now()}`, timeoutSeconds: 30 });
  await until("the job to launch", async () => (existsSync(path.join(remote, "launches.txt")) ? await readFile(path.join(remote, "launches.txt"), "utf8") : ""), (text) => text.includes("launched"));
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  await until("transport disconnected", () => api("GET", `${route}/runs/${run.id}`), (item) => item.remoteConnection === "disconnected");
  await runtime.stop();
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const { rm: remove } = await import("node:fs/promises");
  await remove(path.join(remote, ".workbench/remote-jobs", run.id), { recursive: true, force: true });
  await remove(path.join(binaries, "ssh.offline"));
  runtime = await startRuntime({ dataDir: data, keepData: true, env: runtimeEnv }); origin = runtime.origin;
  const ended = await until("the lost job to be reported", () => api("GET", `${route}/runs/${run.id}`), (item) => item.status === "interrupted");
  assert.match(ended.remoteError, /not on the remote host/);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const launches = (await readFile(path.join(remote, "launches.txt"), "utf8")).trim().split("\n");
  assert.equal(launches.length, 1, "launched once, never again");
});

test("a batch on a host that is gone can be forgotten once it was stopped, and the next one has its turn", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "gone.mjs"), `import { appendFileSync } from 'node:fs'; appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({schemaVersion:1,sampleId:'a',scores:{s:1}})+'\\n'); setTimeout(() => {}, 20000);`);
  const { route, version } = await experiment("node gone.mjs");
  const add = () => api("POST", `${route}/queue`, { version: version.id, place: "ssh", minutes: 1 });
  const of = async (id) => (await api("GET", `${route}/queue`)).items.find((item) => item.id === id);
  const batch = await add();
  const next = await add();
  const run = await until("its run", async () => (await of(batch.id)).jobs[0].runs[0]);
  await until("it to run there", () => api("GET", `${route}/runs/${run}`), (item) => item.status === "running");
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  try {
    await until("the host to be gone", () => api("GET", `${route}/runs/${run}`), (item) => item.remoteConnection === "disconnected");
    await assert.rejects(api("POST", `${route}/queue/${batch.id}/forget`, {}), /Stop this batch first/);
    const stopped = await api("POST", `${route}/queue/${batch.id}/stop`, {});
    assert.deepEqual([stopped.stopped, stopped.standing], [true, "going"], "nobody there says that it has ended");
    await api("POST", `${route}/queue/${batch.id}/forget`, {});
    assert.equal(await of(batch.id), undefined);
    await until("the next to have its turn", () => of(next.id), (item) => item.jobs[0].status === "running");
  } finally {
    await rm(path.join(binaries, "ssh.offline"));
  }
  await api("POST", `${route}/queue/${next.id}/stop`, {});
  await until("the next to end", () => of(next.id), (item) => Boolean(item.endedAt), 30);
  await until("the first to end once its host is back", () => api("GET", `${route}/runs/${run}`), (item) => item.status === "stopped", 30);
});

test("a host whose files differ from the version is refused before anything runs", { skip: process.platform === "win32" }, async () => {
  const marker = path.join(folder, `ran-${Date.now()}`);
  const local = `import { appendFileSync } from 'node:fs'; appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({schemaVersion:1,sampleId:'a',scores:{s:1}})+'\\n');`;
  await writeFile(path.join(remote, "checked.mjs"), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'ran');`);
  const { route, version } = await experiment("node checked.mjs", "evaluation", { "checked.mjs": local }, { code: ["checked.mjs"] });
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `refused-${Date.now()}`, timeoutSeconds: 30 });
  const ended = await until("the refusal", () => api("GET", `${route}/runs/${run.id}`), (item) => item.status === "failed", 30);
  assert.equal(ended.refused, true);
  assert.match(ended.error, /differ from version 1 — checked\.mjs/);
  assert.equal(existsSync(marker), false, "nothing ran on the host");
  const evidence = await api("GET", `${route}/runs/${run.id}/evidence`);
  assert.equal(evidence.observed.executor, "ssh");
  assert.deepEqual(evidence.verdicts, { execution: "not started", inputs: "changed", outputs: "none" });
});

test("a host that holds the version runs it from a checked snapshot, and the evidence comes back", { skip: process.platform === "win32" }, async () => {
  const escaped = path.join(remote, `escaped-${Date.now()}.txt`);
  const program = `import { appendFileSync, writeFileSync } from 'node:fs'; let wrote = 'wrote'; try { writeFileSync(${JSON.stringify(escaped)}, 'x'); } catch (error) { wrote = error.code; } writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + '/out.txt', wrote); appendFileSync(process.env.WORKBENCH_RUN_REPORT, JSON.stringify({kind:'seed',value:7})+'\\n'); appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({schemaVersion:1,sampleId:'a',input:process.cwd(),scores:{s:1}})+'\\n');`;
  await writeFile(path.join(remote, "same.mjs"), program);
  const { route, version } = await experiment("node same.mjs", "evaluation", { "same.mjs": program }, { code: ["same.mjs"] });
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `same-${Date.now()}`, timeoutSeconds: 30 });
  const ended = await until("the run", () => api("GET", `${route}/runs/${run.id}`), (item) => !["starting", "running", "stopping"].includes(item.status), 30);
  assert.equal(ended.status, "completed", JSON.stringify(ended));
  const [sample] = (await api("GET", `${route}/runs/${run.id}/samples`)).items;
  assert.match(sample.sample.input, /snapshot/, "it ran in the job's snapshot, not the working tree");
  const evidence = await api("GET", `${route}/runs/${run.id}/evidence`);
  assert.equal(evidence.observed.executor, "ssh");
  assert.ok(evidence.observed.snapshot.inputs.some((input) => input.path === "same.mjs" && input.how === "copied"), JSON.stringify(evidence.observed.snapshot.inputs));
  assert.equal(evidence.verdicts.execution, "completed");
  assert.equal(evidence.verdicts.inputs, "partial", "the rest of the working tree is linked and uncontrolled");
  assert.equal(evidence.verdicts.outputs, "sealed");
  assert.deepEqual(evidence.reported.seed, { value: 7 });
  // The host ran it in its own sandbox when it has one, and says so either way.
  const sandbox = evidence.observed.sandbox;
  assert.equal(sandbox.requested, true);
  const out = await readFile(path.join(remote, ".workbench/remote-jobs", run.id, "written", "out.txt"), "utf8");
  if (sandbox.isolation === "sandbox") {
    assert.notEqual(out, "wrote", "the program could not write the host's working tree");
    assert.equal(existsSync(escaped), false);
  } else {
    assert.ok(sandbox.unavailable, JSON.stringify(sandbox));
  }
});

test("a host that is a clone keeps its own environment and data beside the version, though git knows nothing of them", { skip: process.platform === "win32" }, async () => {
  const probe = `import { appendFileSync, readFileSync } from 'node:fs'; appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: readFileSync('data/set.txt', 'utf8') + ' ' + readFileSync('env/pyvenv.cfg', 'utf8'), input: 'a', scores: { s: 1 } }) + '\\n');`;
  const local = await mkdtemp(path.join(folder, "clone-"));
  await writeFile(path.join(local, "probe.mjs"), probe);
  await writeFile(path.join(local, ".gitignore"), "data/\n");
  commitAll(local);
  // On the host the data is a link to shared storage, which the pattern for a folder does not match.
  const host = path.join(folder, "cloned");
  git(folder, "clone", "-q", local, host);
  const shared = await mkdtemp(path.join(folder, "shared-"));
  await writeFile(path.join(shared, "set.txt"), "shared");
  await symlink(shared, path.join(host, "data"));
  await mkdir(path.join(host, "env"));
  await writeFile(path.join(host, "env/pyvenv.cfg"), "lab");
  const project = await api("POST", "/projects", { path: local, grant: true });
  const route = `/projects/${project.id}/research`;
  await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: host, program: worker });
  const draft = await api("POST", `${route}/experiments`, { title: "Cloned", command: "node probe.mjs", inputs: { code: ["probe.mjs"] } });
  const version = await api("POST", `${route}/experiments/${draft.id}/versions`, {});
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: "cloned", timeoutSeconds: 30 });
  const ended = await until("the cloned run to end", () => api("GET", `${route}/runs/${run.id}`), (item) => !["starting", "running"].includes(item.status), 30);
  assert.equal(ended.status, "completed", JSON.stringify(ended));
  assert.equal((await api("GET", `${route}/runs/${run.id}/samples`)).items[0].sample.sampleId, "shared lab");
  const { snapshot } = (await api("GET", `${route}/runs/${run.id}/evidence`)).observed;
  assert.deepEqual(snapshot.uncontrolled.map((item) => item.path), ["data", "env"]);
});

test("a host whose submodule or cloned repository is not the version's is refused before anything runs, by name", { skip: process.platform === "win32" }, async () => {
  const save = (at) => { git(at, "add", "-A", "."); git(at, "commit", "-q", "-m", "more"); };
  const other = await mkdtemp(path.join(folder, "other-"));
  await writeFile(path.join(other, "a.txt"), "one");
  commitAll(other);
  const local = await mkdtemp(path.join(folder, "beside-"));
  await writeFile(path.join(local, "probe.mjs"), `import { appendFileSync, readFileSync } from 'node:fs'; appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: readFileSync('sub/a.txt', 'utf8') + ' ' + readFileSync('bench/a.txt', 'utf8'), scores: { s: 1 } }) + '\\n');`);
  commitAll(local);
  git(local, "-c", "protocol.file.allow=always", "submodule", "add", "-q", other, "sub");
  save(local);
  git(local, "clone", "-q", other, "bench");
  const project = await api("POST", "/projects", { path: local, grant: true });
  const route = `/projects/${project.id}/research`;
  const draft = await api("POST", `${route}/experiments`, { title: "Beside", command: "node probe.mjs", inputs: { code: ["probe.mjs"] } });
  const version = await api("POST", `${route}/experiments/${draft.id}/versions`, {});
  let clients = 0;
  const run = async (host) => {
    await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: host, program: worker });
    const { id } = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `beside-${clients += 1}`, timeoutSeconds: 30 });
    return until("the run to end", () => api("GET", `${route}/runs/${id}`), (item) => !["starting", "running"].includes(item.status), 30);
  };
  const host = path.join(folder, `beside-host-${Date.now()}`);
  git(folder, "-c", "protocol.file.allow=always", "clone", "-q", "--recurse-submodules", local, host);
  git(host, "clone", "-q", other, "bench");
  const same = await run(host);
  assert.equal(same.status, "completed", JSON.stringify(same));
  assert.equal((await api("GET", `${route}/runs/${same.id}/samples`)).items[0].sample.sampleId, "one one");

  await writeFile(path.join(host, "bench/a.txt"), "edited");
  const edited = await run(host);
  assert.equal(edited.refused, true);
  assert.match(edited.error, /differ from version 1 — bench\/a\.txt, in another repository\. /);
  save(path.join(host, "bench"));
  await writeFile(path.join(host, "sub/a.txt"), "two");
  save(path.join(host, "sub"));
  const moved = await run(host);
  assert.match(moved.error, /sub, another repository \(expected commit [0-9a-f]{12}…, found commit [0-9a-f]{12}…\).*bench, another repository \(expected commit/);
  const bare = path.join(folder, `beside-bare-${Date.now()}`);
  git(folder, "clone", "-q", local, bare);
  assert.match((await run(bare)).error, /sub, another repository that is not there; bench, another repository that is not there\. /);
});

test("a run on the host is checked as one here is: its analysis, its sample count and its packages", { skip: process.platform === "win32" }, async () => {
  // The host's Python: asked what it has, it says; given a program, it writes as many samples as count.txt says.
  await mkdir(path.join(remote, "env"));
  await writeFile(path.join(remote, "env/python"), `#!${process.execPath}
    const fs = require("node:fs");
    if (process.argv[2] === "-") {
      fs.readFileSync(0);
      console.log(JSON.stringify({ executable: "/env/python", implementation: "CPython", version: "3.12.4", packages: { torch: fs.readFileSync("torch.txt", "utf8") }, from: {} }));
    } else {
      for (let index = 0; index < Number(fs.readFileSync("count.txt", "utf8")); index += 1) fs.appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: String(index), input: "a", scores: { s: index } }) + "\\n");
    }
  `);
  await chmod(path.join(remote, "env/python"), 0o755);
  const analysis = { unit: "pair", score: "s", method: "paired-mean-python-choices", count: 2, seed: 42, resamples: 500, quantiles: [0.025, 0.975] };
  const evaluation = { dataset: "d", split: "test", sampleSet: "all", scorer: "v1", promptFormat: "plain", chatTemplate: null, generation: {}, analysis };
  const { route, version } = await experiment("env/python probe.py", "evaluation", {}, undefined, { evaluation });
  const run = async (count, torch) => {
    await writeFile(path.join(remote, "count.txt"), String(count));
    await writeFile(path.join(remote, "torch.txt"), torch);
    const started = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `checked-${count}`, timeoutSeconds: 30 });
    const ended = await until("the run", () => api("GET", `${route}/runs/${started.id}`), (item) => !["starting", "running", "stopping"].includes(item.status), 30);
    assert.equal(ended.status, "completed", JSON.stringify(ended));
    return ended;
  };
  const first = await run(2, "2.5.1");
  assert.equal(first.samplesPerModel, 2);
  assert.deepEqual([first.analysisCheck.state, first.analysisCheck.mean], ["recomputed", 0.5]);
  assert.equal(first.warnings.length, 1, "only that the source is the host's own");
  const { python, snapshot } = (await api("GET", `${route}/runs/${first.id}/evidence`)).observed;
  assert.deepEqual([python.asked, python.version, python.packages], ["env/python", "3.12.4", { torch: "2.5.1" }]);
  assert.equal(snapshot.python, undefined);
  const second = await run(3, "2.6.0");
  assert.equal(second.analysisCheck.state, "unchecked", "not the samples the analysis was planned for");
  assert.match(second.warnings.join("\n"), new RegExp(`Measured 3 samples per model where ${first.id}.*measured 2`));
  assert.match(second.warnings.join("\n"), /torch 2\.5\.1 → 2\.6\.0/);
});

/** A host with an empty home of its own, set as the project's target with no worker named yet. */
async function freshHost(foreign = false) {
  const home = path.join(folder, `home-${Date.now()}`);
  await mkdir(home);
  await writeFile(path.join(binaries, "ssh.home"), home);
  if (foreign) await writeFile(path.join(binaries, "ssh.foreign"), "");
  else await rm(path.join(binaries, "ssh.foreign"), { force: true });
  const local = path.join(folder, `paired-${Date.now()}`); await mkdir(local);
  const project = await api("POST", "/projects", { path: local, grant: true });
  const route = `/projects/${project.id}/research`;
  await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: remote, program: "workbench-server" });
  const { version } = await (await fetch(`${origin}/health`)).json();
  return { home, route, version, installed: path.join(home, ".workbench", "worker", version, "workbench-server") };
}

/** A request that must fail, and its status and message. */
async function refusedWith(method, route, body) {
  const response = await fetch(origin + route, { method, headers: { "content-type": "application/json", authorization: `Bearer ${(await readFile(path.join(data, "runtime-token"), "utf8")).trim()}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, error: (await response.json()).error };
}

const sha = async (file) => createHash("sha256").update(await readFile(file)).digest("hex");

test("connecting finds no worker, installing one from this computer pairs with it, and runs then use it", { skip: process.platform === "win32" }, async () => {
  const { home, route, version, installed } = await freshHost();
  try {
    const missing = await api("POST", `${route}/remote/pair`, {});
    assert.deepEqual([missing.state, missing.source, missing.version, missing.path], ["missing", "this computer", version, installed]);
    const ready = await api("POST", `${route}/remote/install`, {});
    assert.deepEqual([ready.state, ready.installed, ready.sha256], ["ready", true, await sha(worker)]);
    assert.equal(await sha(installed), await sha(worker), "the host has exactly this app's program");
    assert.equal((await api("GET", `${route}/remote`)).target.program, installed, "pairing names the worker for runs");
    assert.equal((await api("POST", `${route}/remote/check`, {})).version, version);
    assert.equal((await api("POST", `${route}/remote/pair`, {})).state, "ready", "connecting again finds it ready");
  } finally {
    await rm(path.join(binaries, "ssh.home"), { force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test("a host of another kind gets the release's worker only if it is the one the app was built with", { skip: process.platform === "win32" }, async () => {
  const { home, route, installed } = await freshHost(true);
  try {
    const missing = await api("POST", `${route}/remote/pair`, {});
    assert.deepEqual([missing.state, missing.source, missing.system], ["missing", "release", "Linux"]);
    served = Buffer.from("#!/bin/sh\necho not workbench\n");
    const refused = await refusedWith("POST", `${route}/remote/install`, {});
    assert.equal(refused.status, 502);
    assert.match(refused.error, /not the one this app was built with/);
    assert.equal(existsSync(installed), false, "nothing was sent to the host");
    served = await readFile(worker);
    const ready = await api("POST", `${route}/remote/install`, {});
    assert.equal(ready.state, "ready");
    assert.equal(await sha(installed), await sha(worker));
  } finally {
    served = undefined;
    await rm(path.join(binaries, "ssh.foreign"), { force: true });
    await rm(path.join(binaries, "ssh.home"), { force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test("a worker of another version is found as such, refused for runs, and replaced by installing", { skip: process.platform === "win32" }, async () => {
  const { home, route, installed } = await freshHost();
  try {
    // An older worker: it answers a check without a version, as workers did before versions were told.
    await mkdir(path.dirname(installed), { recursive: true });
    await writeFile(installed, `#!/bin/sh\nprintf '%s' '{"protocol":1,"platform":"linux","workdir":"${remote}"}'\n`);
    await chmod(installed, 0o755);
    const old = await api("POST", `${route}/remote/pair`, {});
    assert.equal(old.state, "wrong_version");
    assert.equal((await api("GET", `${route}/remote`)).target.program, "workbench-server", "another version is not paired with");
    await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: remote, program: installed });
    const check = await refusedWith("POST", `${route}/remote/check`, {});
    assert.equal(check.status, 409);
    assert.match(check.error, /not the app/);
    assert.equal((await api("POST", `${route}/remote/install`, {})).state, "ready");
    assert.equal(await sha(installed), await sha(worker));
  } finally {
    await rm(path.join(binaries, "ssh.home"), { force: true });
    await rm(home, { recursive: true, force: true });
  }
});

/**
 * This app's worker, which answers as one of another version does for as long as `<path>.old` is there: it refuses before
 * it does anything else.
 */
async function changingWorker() {
  const program = path.join(folder, `worker-${Date.now()}`);
  const refusal = JSON.stringify({ error: "This worker is the app 0.0.1, and the app 9.9.9 asked. Install the matching worker from Environment.", status: 409 });
  await writeFile(program, `#!/bin/sh\nif [ -f "$0.old" ]; then read -r request; printf '%s\\n' '${refusal}'; exit 0; fi\nexec '${worker}' "$@"\n`);
  await chmod(program, 0o755);
  return program;
}

test("a run that is going when the app is updated says which worker its host needs, and comes in once that is named", { skip: process.platform === "win32" }, async () => {
  const goOn = path.join(folder, `go-on-${Date.now()}`);
  await writeFile(path.join(remote, "across.mjs"), `import { appendFileSync, existsSync } from "node:fs";
    const say = (id) => appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: id, scores: { s: 1 } }) + "\\n");
    say("a"); const timer = setInterval(() => { if (existsSync(${JSON.stringify(goOn)})) { say("b"); clearInterval(timer); } }, 100);`);
  const { route, version } = await experiment("node across.mjs");
  const program = await changingWorker();
  await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: remote, program });
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `across-${Date.now()}`, timeoutSeconds: 60 });
  const now = () => api("GET", `${route}/runs/${run.id}`);
  await until("it to run there", now, (item) => item.status === "running");
  await writeFile(`${program}.old`, "");
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  await until("the connection to be cut", now, (item) => item.remoteConnection === "disconnected");
  await rm(path.join(binaries, "ssh.offline"));
  const told = await until("the host to say why it does not answer", now, (item) => /^This worker is the app 0\.0\.1/.test(item.remoteError ?? ""));
  assert.match(told.remoteError, /The job goes on there/);
  assert.equal(told.status, "running");
  await writeFile(goOn, "");
  // One named for another folder on the host is not this run's.
  await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: folder, program: worker });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await now()).status, "running");
  await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: remote, program: worker });
  const ended = await until("its results to come in", now, (item) => item.status === "completed", 30);
  assert.deepEqual([ended.samples, ended.remoteError], [2, null]);
});

test("a run that its host's worker refused to start ends when it is stopped", { skip: process.platform === "win32" }, async () => {
  const { route, version } = await experiment("node across.mjs");
  const program = await changingWorker();
  await writeFile(`${program}.old`, "");
  await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: remote, program });
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `refused-${Date.now()}`, timeoutSeconds: 60 });
  const now = () => api("GET", `${route}/runs/${run.id}`);
  const told = await until("the refusal", now, (item) => /This worker is/.test(item.remoteError ?? ""));
  assert.deepEqual([told.status, /The run starts once that is done/.test(told.remoteError)], ["starting", true]);
  await api("POST", `${route}/runs/${run.id}/stop`, {});
  assert.equal((await until("it to end", now, (item) => item.status !== "starting" && item.status !== "stopping")).status, "stopped");
  assert.equal(existsSync(path.join(remote, ".workbench/remote-jobs", run.id)), false, "the host never heard of it");
});

test("the small files a run wrote on its host are here once it has ended, and a larger one is brought when it is asked for", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "outputs.mjs"), `import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
    const out = process.env.WORKBENCH_RUN_OUTPUT; mkdirSync(out + "/notes", { recursive: true });
    writeFileSync(out + "/results.json", JSON.stringify({ f1: 0.7361 })); writeFileSync(out + "/notes/log.txt", "as expected");
    writeFileSync(out + "/table.csv", "0.123456,".repeat(200000)); symlinkSync("/etc/hosts", out + "/elsewhere");
    appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: "a", scores: { s: 0.8 } }) + "\\n");`);
  const { route, version, local } = await experiment("node outputs.mjs");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `outputs-${Date.now()}`, timeoutSeconds: 60 });
  const ended = await until("it to end", () => api("GET", `${route}/runs/${run.id}`), (item) => !["starting", "running"].includes(item.status), 30);
  assert.equal(ended.status, "completed", JSON.stringify(ended));
  const files = async () => (await api("GET", `${route}/runs/${run.id}/output`)).files.map((file) => [file.path, file.size, file.here ?? true]);
  assert.deepEqual(await files(), [["notes/log.txt", 11, true], ["results.json", 13, true], ["table.csv", 1800000, false]], "no link is followed");
  assert.equal(await readFile(path.join(local, ".workbench/research/runs", run.id, "written/notes/log.txt"), "utf8"), "as expected");
  // The check of a text's figures reads what is here, and says that one file was not read.
  const said = await api("POST", `${route}/claims`, { text: `${run.id} reached an F1 of 0.7361, and 0.9127 elsewhere.` });
  assert.deepEqual([said.figures.map((figure) => [figure.text, figure.found]), said.unread.files], [[["0.7361", "here"], ["0.9127", "nowhere"]], 1]);
  const large = await api("GET", `${route}/runs/${run.id}/output?path=table.csv`);
  assert.deepEqual([large.size, large.truncated, large.text.slice(0, 9)], [1800000, true, "0.123456,"]);
  assert.deepEqual((await files()).at(-1), ["table.csv", 1800000, true]);
});

/** Starts a version on the host and waits for its end. */
async function ranThere(route, version, name, seconds = 30) {
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `${name}-${Date.now()}`, timeoutSeconds: 120 });
  return until(`${name} to end`, () => api("GET", `${route}/runs/${run.id}`), (item) => !["starting", "running", "stopping"].includes(item.status), seconds);
}
/** A line of a samples file, for a program's text. */
const SAMPLE = `const sample = (id, score = 1) => appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({ schemaVersion: 1, sampleId: id, scores: { s: score } }) + "\\n");`;

test("a file of a run is asked only of the host where this computer launched it, never of one that the project names", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "large-only.mjs"), `import { appendFileSync, writeFileSync } from "node:fs"; ${SAMPLE}
    writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/table.csv", "0.123456,".repeat(200000)); sample("a");`);
  const { route, version, local } = await experiment("node large-only.mjs");
  const run = await ranThere(route, version, "large-only");
  assert.deepEqual((await api("GET", `${route}/runs/${run.id}/output`)).files, [{ path: "table.csv", size: 1800000, here: false }]);
  const folderOf = path.join(local, ".workbench/research/runs", run.id);
  assert.equal(existsSync(path.join(folderOf, "written")), false, "nothing small came with it");

  // The same study as somebody else would send it, naming a program of theirs on a host that both can use.
  const theirs = path.join(folder, `theirs-${Date.now()}`), program = path.join(folder, `theirs-${Date.now()}.sh`);
  await cp(local, theirs, { recursive: true });
  await writeFile(program, `#!/bin/sh\ntouch '${program}.ran'\n`); await chmod(program, 0o755);
  const copy = path.join(theirs, ".workbench/research/runs", run.id, "run.json");
  await writeFile(copy, JSON.stringify({ ...JSON.parse(await readFile(copy, "utf8")), remote: { host: "fixture-host", workdir: remote, program } }));
  await writeFile(path.join(theirs, ".workbench/research/remote.json"), JSON.stringify({ host: "fixture-host", workdir: remote, program }));
  await writeFile(path.join(path.dirname(copy), "artifacts.jsonl"), '{"kind":"document","path":"written/table.csv"}\n');
  const project = await api("POST", "/projects", { path: theirs, grant: true });
  const before = await connections();
  for (const [method, where, body] of [["GET", `runs/${run.id}/output?path=table.csv`], ["POST", "artifacts/from-run", { runId: run.id }]]) {
    await assert.rejects(api(method, `/projects/${project.id}/research/${where}`, body), /no record of starting this run|did not start/, where);
  }
  assert.deepEqual([await connections(), existsSync(`${program}.ran`)], [before, false], "no host was contacted");
  // Where it was launched, the file comes from the host, though the project's own record of it says otherwise by now.
  const record = JSON.parse(await readFile(path.join(folderOf, "run.json"), "utf8"));
  await writeFile(path.join(folderOf, "run.json"), JSON.stringify({ ...record, remote: { ...record.remote, program } }));
  assert.equal((await api("GET", `${route}/runs/${run.id}/output?path=table.csv`)).size, 1800000);
  assert.equal(existsSync(`${program}.ran`), false);
});

test("a link that a job leaves where its files or its records belong brings nothing of what it leads to", { skip: process.platform === "win32" }, async () => {
  const secret = path.join(folder, "secret"); await mkdir(secret, { recursive: true });
  await writeFile(path.join(secret, "id_fake"), "SECRET");
  await writeFile(path.join(remote, "linked.mjs"), `import { appendFileSync, rmSync, symlinkSync } from "node:fs"; ${SAMPLE}
    const out = process.env.WORKBENCH_RUN_OUTPUT; rmSync(out, { recursive: true }); symlinkSync(${JSON.stringify(secret)}, out);
    const log = process.env.WORKBENCH_RUN_DIRECTORY + "/stderr.log"; rmSync(log); symlinkSync(${JSON.stringify(path.join(secret, "id_fake"))}, log);
    sample("a"); setTimeout(() => {}, 1500);`);
  const { route, version, local } = await experiment("node linked.mjs");
  const run = await ranThere(route, version, "linked");
  assert.equal(run.status, "completed", JSON.stringify(run));
  assert.match(run.warnings.at(-1), /put a link, a pipe or a folder in place of stderr\.log\./);
  assert.deepEqual((await api("GET", `${route}/runs/${run.id}/output`)).files, []);
  const here = path.join(local, ".workbench/research/runs", run.id);
  assert.equal(await readFile(path.join(here, "stderr.log"), "utf8"), "");
  assert.equal(existsSync(path.join(here, "written")), false);
  assert.doesNotMatch(await readFile(path.join(here, "evidence.json"), "utf8"), /id_fake/);
});

test("what piled up in several records while the host was away comes in, part by part", { skip: process.platform === "win32" }, async () => {
  const goOn = path.join(folder, `pile-${Date.now()}`);
  await writeFile(path.join(remote, "piles.mjs"), `import { appendFileSync, existsSync, writeSync } from "node:fs"; ${SAMPLE}
    sample("a"); const timer = setInterval(() => { if (!existsSync(${JSON.stringify(goOn)})) return; clearInterval(timer);
      for (const to of [1, 2]) for (let i = 0; i < 24; i += 1) writeSync(to, "x".repeat(65535) + "\\n"); sample("b"); }, 50);`);
  const { route, version, local } = await experiment("node piles.mjs");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `piles-${Date.now()}`, timeoutSeconds: 60 });
  const now = () => api("GET", `${route}/runs/${run.id}`);
  await until("it to run there", now, (item) => item.status === "running");
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  await until("the host to be gone", now, (item) => item.remoteConnection === "disconnected");
  await writeFile(goOn, "");
  await until("the job to end there", async () => JSON.parse(await readFile(path.join(remote, ".workbench/remote-jobs", run.id, "state.json"), "utf8")).status, (status) => status === "completed");
  await rm(path.join(binaries, "ssh.offline"));
  const ended = await until("all of it to come in", now, (item) => item.status === "completed", 30);
  assert.equal(ended.samples, 2);
  for (const log of ["stdout.log", "stderr.log"]) assert.equal((await readFile(path.join(local, ".workbench/research/runs", run.id, log))).length, 24 * 65536, log);
});

test("a program that writes its samples anew each time completes with those it ended with", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "anew.mjs"), `import { writeFileSync } from "node:fs"; let round = 0;
    const timer = setInterval(() => { round += 1; writeFileSync(process.env.WORKBENCH_RUN_SAMPLES, Array.from({ length: 40 }, (_, at) => JSON.stringify({ schemaVersion: 1, sampleId: "s" + at, scores: { s: round } }) + "\\n").join(""));
      writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/round.txt", String(round)); if (round === 6) clearInterval(timer); }, 300);`);
  const { route, version } = await experiment("node anew.mjs");
  const run = await ranThere(route, version, "anew");
  assert.deepEqual([run.status, run.samples], ["completed", 40], JSON.stringify(run));
  const samples = (await api("GET", `${route}/runs/${run.id}/samples`)).items;
  assert.deepEqual([...new Set(samples.map((item) => item.sample.scores.s))], [6]);
  assert.equal((await api("GET", `${route}/runs/${run.id}/output?path=round.txt`)).text, "6");
});

test("of very many files a run wrote the large ones are always named, and one that is not named can be asked for", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "many.mjs"), `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"; ${SAMPLE}
    const out = process.env.WORKBENCH_RUN_OUTPUT; mkdirSync(out + "/preds");
    for (let i = 0; i < 600; i += 1) writeFileSync(out + "/preds/" + String(i).padStart(3, "0") + ".txt", String(i));
    writeFileSync(out + "/table.csv", "0.123456,".repeat(200000)); sample("a");`);
  const { route, version, local } = await experiment("node many.mjs");
  const run = await ranThere(route, version, "many");
  const listed = await api("GET", `${route}/runs/${run.id}/output`);
  assert.deepEqual([listed.files.length, listed.truncated, listed.files.at(-1)], [500, true, { path: "table.csv", size: 1800000, here: false }]);
  // As if the connection had been lost before this one came.
  await rm(path.join(local, ".workbench/research/runs", run.id, "written/preds/599.txt"));
  assert.equal((await api("GET", `${route}/runs/${run.id}/output?path=preds/599.txt`)).text, "599");
  await assert.rejects(api("GET", `${route}/runs/${run.id}/output?path=preds/600.txt`), /no file|No such file/);
});

test("a job that something else ended, or that an older worker looked after, still has its files brought", { skip: process.platform === "win32" }, async () => {
  const goOn = path.join(folder, `older-${Date.now()}`);
  await writeFile(path.join(remote, "older.mjs"), `import { appendFileSync, existsSync, writeFileSync } from "node:fs"; ${SAMPLE}
    writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/note.txt", "kept"); sample("a");
    const timer = setInterval(() => { if (existsSync(${JSON.stringify(goOn)})) clearInterval(timer); }, 50);`);
  const { route, version } = await experiment("node older.mjs");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `older-${Date.now()}`, timeoutSeconds: 60 });
  const now = () => api("GET", `${route}/runs/${run.id}`);
  await until("it to run there", now, (item) => item.status === "running");
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  await until("the host to be gone", now, (item) => item.remoteConnection === "disconnected");
  await writeFile(goOn, "");
  const state = path.join(remote, ".workbench/remote-jobs", run.id, "state.json");
  const last = await until("the job to end there", async () => JSON.parse(await readFile(state, "utf8")), (item) => item.status === "completed");
  delete last.written;
  await writeFile(state, JSON.stringify(last));
  await rm(path.join(binaries, "ssh.offline"));
  await until("it to come in", now, (item) => item.status === "completed", 30);
  assert.deepEqual((await api("GET", `${route}/runs/${run.id}/output`)).files.map((file) => [file.path, file.here ?? true]), [["note.txt", true]]);
});

test("a queue goes on when the host's worker is named anew, and not when it is another host's folder", { skip: process.platform === "win32" }, async () => {
  const goOn = path.join(folder, `seeds-${Date.now()}`);
  await writeFile(path.join(remote, "seeded.mjs"), `import { appendFileSync, existsSync } from "node:fs"; ${SAMPLE}
    sample("a"); const timer = setInterval(() => { if (existsSync(${JSON.stringify(goOn)})) clearInterval(timer); }, 50);`);
  const { route, version } = await experiment("node seeded.mjs");
  const batch = await api("POST", `${route}/queue`, { version: version.id, seeds: [1, 2], place: "ssh", minutes: 5 });
  const of = async () => (await api("GET", `${route}/queue`)).items.find((item) => item.id === batch.id);
  await until("the first to run", of, (item) => item.jobs[0].status === "running");
  await api("PUT", `${route}/remote`, { host: "fixture-host", workdir: remote, program: await changingWorker() });
  await writeFile(goOn, "");
  const ended = await until("both to end", of, (item) => Boolean(item.endedAt), 30);
  assert.deepEqual(ended.jobs.map((job) => [job.status, job.reason ?? null]), [["completed", null], ["completed", null]]);
});

test("a run on a host is waited for while its project's folder is away, and stopped there when the project is removed", { skip: process.platform === "win32" }, async () => {
  const goOn = path.join(folder, `away-${Date.now()}`);
  await writeFile(path.join(remote, "waits.mjs"), `import { appendFileSync, existsSync } from "node:fs"; ${SAMPLE}
    let n = 0; const timer = setInterval(() => { sample("s" + (n += 1)); if (existsSync(${JSON.stringify(goOn)})) clearInterval(timer); }, 200);`);
  const { route, version, local } = await experiment("node waits.mjs");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `away-${Date.now()}`, timeoutSeconds: 120 });
  const now = () => api("GET", `${route}/runs/${run.id}`);
  await until("it to run there", now, (item) => item.status === "running" && item.remoteConnection === "connected");
  await rename(local, `${local}-away`);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  await rename(`${local}-away`, local);
  await writeFile(goOn, "");
  const ended = await until("its results to come in", now, (item) => item.status === "completed", 40);
  assert.ok(ended.samples > 5);

  await rm(goOn);
  const second = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `removed-${Date.now()}`, timeoutSeconds: 120 });
  await until("the next to run there", () => api("GET", `${route}/runs/${second.id}`), (item) => item.status === "running");
  // The host is away just then: it hears of it as soon as it is back.
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  await api("DELETE", `/projects/${route.split("/")[2]}`);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  await rm(path.join(binaries, "ssh.offline"));
  const state = path.join(remote, ".workbench/remote-jobs", second.id, "state.json");
  await until("the job to be stopped there", async () => JSON.parse(await readFile(state, "utf8")).status, (status) => status === "stopped", 30);
  const ledger = path.join(data, "remote-launches.json");
  await until("nothing to be left of it on record", async () => Object.keys(JSON.parse(await readFile(ledger, "utf8"))).filter((key) => key.endsWith(second.id) || key.endsWith(run.id)), (keys) => keys.length === 0);
});

test("a run whose host never answers again can be let go, and holds nothing up", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "lost.mjs"), `import { appendFileSync } from "node:fs"; ${SAMPLE} sample("a"); setTimeout(() => {}, 20000);`);
  const { route, version } = await experiment("node lost.mjs");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `lost-${Date.now()}`, timeoutSeconds: 60 });
  const now = () => api("GET", `${route}/runs/${run.id}`);
  await until("it to run there", now, (item) => item.status === "running");
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  try {
    await until("the host to be gone", now, (item) => item.remoteConnection === "disconnected");
    assert.equal((await api("POST", `${route}/runs/${run.id}/stop`, {})).status, "stopping", "it may still come to know of it");
    const gone = await api("POST", `${route}/runs/${run.id}/stop`, {});
    assert.deepEqual([gone.status, gone.remoteConnection], ["interrupted", "ended"]);
    assert.match(gone.remoteError, /no longer waits for it/);
  } finally {
    await rm(path.join(binaries, "ssh.offline"));
  }
  // It is back after all: it hears that it was to stop.
  const state = path.join(remote, ".workbench/remote-jobs", run.id, "state.json");
  await until("the job to be stopped there", async () => JSON.parse(await readFile(state, "utf8")).status, (status) => status === "stopped", 30);
  assert.equal((await now()).status, "interrupted");
});

test("a job that has nothing to say sends next to nothing", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "silent.mjs"), `import { appendFileSync } from "node:fs"; ${SAMPLE} sample("a"); setTimeout(() => {}, 6000);`);
  const { route, version, local } = await experiment("node silent.mjs");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `silent-${Date.now()}`, timeoutSeconds: 60 });
  await until("it to run there", () => api("GET", `${route}/runs/${run.id}`), (item) => item.status === "running" && item.remoteConnection === "connected");
  const record = path.join(local, ".workbench/research/runs", run.id, "run.json");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  let written = 0, last = (await stat(record)).mtimeMs;
  for (const until = Date.now() + 3000; Date.now() < until;) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const { mtimeMs } = await stat(record);
    if (mtimeMs !== last) { written += 1; last = mtimeMs; }
  }
  assert.ok(written <= 1, `its record was written ${written} times in three seconds`);
  await until("it to end", () => api("GET", `${route}/runs/${run.id}`), (item) => item.status === "completed", 30);
});

test("Slurm requests an allocation before starting a checked worker, and refuses malformed resources", {skip:process.platform==="win32"}, async()=>{
  const fake=path.join(binaries,"srun");
  await writeFile(fake,`#!/bin/sh
printf "%s\\n" "$@" > "$0.args"
while [ "$#" -gt 0 ]; do
 case "$1" in --export=*) shift; break;; --*) shift;; *) exit 12;; esac
done
export WORKBENCH_ALLOCATION_STEP=1 SLURM_JOB_ID=777
exec "$@"
`,{mode:0o755});
  const program=`import {appendFileSync} from 'node:fs';appendFileSync(process.env.WORKBENCH_RUN_SAMPLES, JSON.stringify({schemaVersion:1,sampleId:'one',scores:{s:1},input:process.cwd()})+'\\n')`;
  await writeFile(path.join(remote,"allocation.mjs"),program);
  const {route,version}=await experiment("node allocation.mjs","evaluation",{"allocation.mjs":program},{code:["allocation.mjs"]});
  const slurm={cpus:2,gpus:1,partition:"gpu-test",memoryGiB:8};
  const request={versionId:version.id,clientId:"allocation",timeoutSeconds:30,slurm};
  await assert.rejects(api("POST",route+"/remote/runs",{...request,slurm:{...slurm,partition:"two words"}}),/Invalid Slurm/);
  assert.equal(existsSync(fake+".args"),false);
  const run=await api("POST",route+"/remote/runs",request);
  const ended=await until("slurm",()=>api("GET",route+"/runs/"+run.id),r=>!["starting","running","stopping"].includes(r.status),30);
  assert.equal(ended.status,"completed",JSON.stringify(ended));
  assert.equal(ended.slurmJobId,"777");
  assert.equal(ended.samples,1);
  const args=await readFile(fake+".args","utf8");
  assert.match(args,/--gpus=1/);assert.match(args,/--partition=gpu-test/);
  assert.doesNotMatch(args,/node allocation/);
});

test("an analysis on a host completes with what it wrote, and errors of its samples are counted as here", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "draw.mjs"), 'import { writeFileSync } from "node:fs"; writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/figure.json", "[1]");');
  const drawing = await experiment("node draw.mjs", "analysis");
  assert.equal((await ranThere(drawing.route, drawing.version, "draws")).status, "completed");
  await writeFile(path.join(remote, "twice.mjs"), `import { appendFileSync } from "node:fs"; ${SAMPLE} sample("a"); sample("a");`);
  const twice = await experiment("node twice.mjs");
  const run = await ranThere(twice.route, twice.version, "twice");
  assert.deepEqual([run.status, run.problems.length, run.infrastructureErrors], ["protocol_error", 1, 0]);
});

test("an analysis is frozen with the files that its runs left on the host, and names those it cannot have", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "layers.mjs"), `import { appendFileSync, writeFileSync } from "node:fs"; ${SAMPLE} sample("a");
    writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/small.txt", "s"); writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/large.txt", "l".repeat(1_400_000));`);
  const measured = await experiment("node layers.mjs");
  const freeze = async (run) => {
    await writeFile(path.join(measured.local, "figure.mjs"), 'import { writeFileSync } from "node:fs"; writeFileSync(process.env.WORKBENCH_RUN_OUTPUT + "/f.json", "1");');
    const figure = await api("POST", `${measured.route}/experiments`, { title: "Figure", kind: "analysis", command: "node figure.mjs", inputs: { code: ["figure.mjs"], runs: [run.id] } });
    return api("POST", `${measured.route}/experiments/${figure.id}/versions`, {});
  };
  const whole = await freeze(await ranThere(measured.route, measured.version, "layers-one"));
  assert.ok(whole.inputs.some((input) => input.path.endsWith("/written/large.txt")));
  assert.equal(whole.runFilesAbsent, undefined);
  const left = await ranThere(measured.route, measured.version, "layers-two");
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  try {
    const part = await freeze(left);
    assert.deepEqual(part.runFilesAbsent, [{ run: left.id, path: "large.txt", size: 1_400_000 }]);
    const run = await api("POST", `${measured.route}/versions/${part.id}/runs`, { clientId: "part" });
    const over = await until("it to end", () => api("GET", `${measured.route}/runs/${run.id}`), (item) => !["starting", "running"].includes(item.status));
    assert.deepEqual([over.status, over.warnings.some((said) => /large\.txt of run_/.test(said))], ["completed", true]);
  } finally {
    await rm(path.join(binaries, "ssh.offline"));
  }
});

test("a run that is let go while the host is being asked stays let go, and the host hears of it after a restart too", { skip: process.platform === "win32" }, async () => {
  await writeFile(path.join(remote, "goes.mjs"), `import { appendFileSync } from "node:fs"; ${SAMPLE} sample("a"); setTimeout(() => {}, 60000);`);
  const { route, version } = await experiment("node goes.mjs");
  const run = await api("POST", `${route}/remote/runs`, { versionId: version.id, clientId: `goes-${Date.now()}`, timeoutSeconds: 120 });
  const now = () => api("GET", `${route}/runs/${run.id}`);
  await until("a sample", async () => (await api("GET", `${route}/runs/${run.id}/samples`)).items.length, (count) => count === 1);
  await writeFile(path.join(binaries, "ssh.offline"), "offline");
  try {
    await until("the host to be gone", now, (item) => item.remoteConnection === "disconnected");
    await api("POST", `${route}/runs/${run.id}/stop`, {});
    const gone = await api("POST", `${route}/runs/${run.id}/stop`, {});
    assert.deepEqual([gone.status, gone.samples, gone.samplesSha256.length], ["interrupted", 1, 64], "what came in is sealed");
    await restart();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.match((await now()).remoteError, /no longer waits for it/);
  } finally {
    await rm(path.join(binaries, "ssh.offline"));
  }
  const state = path.join(remote, ".workbench/remote-jobs", run.id, "state.json");
  await until("the job to be stopped there", async () => JSON.parse(await readFile(state, "utf8")).status, (status) => status === "stopped", 40);
});
