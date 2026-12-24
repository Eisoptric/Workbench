// The SSH stand-in runs the real Rust worker on another temporary folder. No user host, key or model is used.
import assert from "node:assert/strict";
import { chmod, cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { api as apiCall } from "./client.mjs";
import { startRuntime } from "./runtime.mjs";
import { commitAll, git, until } from "./files-support.mjs";

let runtime, folder, remote, binaries, data, origin, releases, served, runtimeEnv;
const worker = path.resolve("target/debug", process.platform === "win32" ? "workbench-server.exe" : "workbench-server");
/** A JSON request to the isolated runtime. */
const api = (method, route, body) => apiCall({ origin, dataDir: data }, method, route, body);
before(async () => {
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "workbench-remote-contract-")));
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
