// Notebook kernels: the runtime holds one helper per open notebook, passes on what it says, limits what it keeps, and
// leaves no process behind. A stand-in "python" plays the helper; docs/research-contract.md is the contract.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { bench, commitAll, until } from "./files-support.mjs";
import { placeProgram } from "./programs.mjs";

let workbench;
before(async () => { workbench = await bench(); });
after(async () => { await workbench?.stop(); });

/** The stand-in Python: notes the first line of the helper it is handed, then becomes the helper beside it. */
const python = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const [, own, , , code, folder] = process.argv;
fs.writeFileSync("helper-first-line", code.split("\\n")[0] + "\\n");
process.argv.splice(2, Infinity, folder);
import(require("node:url").pathToFileURL(path.join(path.dirname(own), "helper.mjs")).href);
`;

/** Plays the helper's side of the protocol. What a cell does is what its code says; `mode` changes how it starts. */
const helper = `
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const mode = (() => { try { return readFileSync("mode", "utf8").trim(); } catch { return ""; } })();
writeFileSync("helper.pid", String(process.pid));
writeFileSync("helper.env", JSON.stringify(Object.keys(process.env)));
writeFileSync("helper.folder", process.argv[2]);
const say = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
if (mode === "missing") { say({ event: "missing", packages: ["jupyter_client", "ipykernel"] }); process.exit(0); }
if (mode === "failing") { process.stderr.write("a traceback\\n"); say({ event: "failed", message: "The kernel could not start: no." }); process.exit(1); }
if (mode === "crashing") { process.stderr.write("something broke\\n"); process.exit(3); }
if (mode === "stubborn") process.on("SIGTERM", () => {});
say({ event: "ready", python: "/env/bin/python", version: "3.12" });
let count = 0;
let hanging = null;
let dead = false;
const pending = [];
const tried = (step) => { try { return String(step() ?? "ok").trim(); } catch (error) { return error.code; } };
const finish = (cell, status) => { hanging = null; say({ event: "finished", cell, status, count: status === "ok" ? (count += 1) : null }); };
for await (const line of createInterface({ input: process.stdin })) {
  const command = JSON.parse(line);
  if (command.op === "stop") { if (mode !== "stubborn") process.exit(0); continue; }
  if (command.op === "interrupt" && hanging) {
    say({ event: "output", cell: hanging, output: { output_type: "error", ename: "KeyboardInterrupt", evalue: "", traceback: ["KeyboardInterrupt"] } });
    finish(hanging, "error");
    for (const waiting of pending.splice(0)) finish(waiting, "skipped");
    continue;
  }
  if (command.op === "restart") { if (hanging) finish(hanging, "aborted"); for (const waiting of pending.splice(0)) finish(waiting, "skipped"); count = 0; say({ event: "restarted" }); continue; }
  if (command.op !== "run") continue;
  const { cell, code } = command;
  if (hanging) { pending.push(cell); continue; }
  if (dead) { finish(cell, "dead"); continue; }
  say({ event: "started", cell });
  if (code === "hang") { hanging = cell; continue; }
  if (code === "flood") {
    for (let index = 0; index < 4; index += 1) say({ event: "output", cell, output: { output_type: "stream", name: "stdout", text: "é".repeat(400 * 1024) } });
    say({ event: "output", cell, output: { output_type: "stream", name: "stdout", text: "after the limit" } });
  } else if (code === "image") {
    say({ event: "output", cell, output: { output_type: "display_data", data: { "image/png": "A".repeat(3 * 1024 * 1024) }, metadata: {} } });
  } else if (code === "plot") {
    say({ event: "output", cell, output: { output_type: "display_data", data: { "image/png": "QUJD", "text/plain": "<Figure>" }, metadata: {} } });
  } else if (code === "huge") {
    say({ event: "output", cell, output: { output_type: "stream", name: "stdout", text: "x".repeat(9 * 1024 * 1024) } });
  } else if (code === "noise") {
    process.stdout.write("not a line of the protocol\\n");
  } else if (code === "die") {
    process.exit(7);
  } else if (code === "kill") {
    dead = true;
    finish(cell, "dead");
    say({ event: "dead" });
    continue;
  } else if (code.startsWith("slow ")) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    say({ event: "output", cell, output: { output_type: "stream", name: "stdout", text: code.slice(5) } });
  } else if (code === "frames") {
    for (let frame = 0; frame < 250; frame += 1) {
      say({ event: "clear", cell, wait: true });
      say({ event: "output", cell, output: { output_type: "display_data", data: { "image/png": "A".repeat(80 * 1024), "text/plain": "frame " + frame }, metadata: {} } });
    }
  } else if (code === "files") {
    const said = [tried(() => readFileSync(process.argv[2] + "/data.csv", "utf8")), tried(() => writeFileSync(process.argv[2] + "/made.txt", "x"))];
    say({ event: "output", cell, output: { output_type: "stream", name: "stdout", text: said.join(" | ") } });
  } else {
    say({ event: "output", cell, output: { output_type: "stream", name: "stdout", text: code } });
  }
  finish(cell, "ok");
}
`;

/** A project with a notebook in a folder, the stand-in as its Python, and `mode` for how the helper starts. */
async function project(mode = "") {
  const folder = await workbench.folder();
  const made = await workbench.api("POST", "/projects", { path: folder });
  await workbench.api("POST", `/projects/${made.id}/access`, {});
  await mkdir(path.join(folder, "notes"));
  await writeFile(path.join(folder, "notes/a.ipynb"), JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }));
  await placeProgram(path.join(folder, "python"), python);
  await writeFile(path.join(folder, "helper.mjs"), helper);
  if (mode) await writeFile(path.join(folder, "mode"), mode);
  const route = `/projects/${made.id}/research`;
  await workbench.api("PUT", `${route}/environment`, { python: "./python" });
  return { folder, id: made.id, route, notebook: `${route}/notebook` };
}

const NOTEBOOK = "notes/a.ipynb";

/** A notebook's code cell with an id, as Jupyter stores it. */
const codeCell = (id, source) => ({ cell_type: "code", execution_count: null, id, metadata: {}, outputs: [], source });

/** A project chat whose agent has the research tools, over the same stand-in, with these cells in the notebook. */
async function assisted(cells, mode = "") {
  const place = await project(mode);
  const chat = await workbench.chat(place.folder, { mcpConnectionIds: ["research"] });
  assert.equal(chat.project.id, place.id);
  await writeFile(path.join(place.folder, NOTEBOOK), JSON.stringify({ cells, metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1));
  return { ...place, ...chat };
}

/** One call of the notebook tool and what the assistant was answered. */
async function ask(place, args, tool = "research_notebook") {
  const turn = await place.turn([[tool, { path: NOTEBOOK, ...args }]]);
  const action = turn.actions.at(-1);
  return action.status === "completed" ? action.result : { refused: action.reason };
}

/** The notebook's cells as the file has them now. */
const written = async (place) => JSON.parse(await readFile(path.join(place.folder, NOTEBOOK), "utf8")).cells;
const run = (place, ...cells) => workbench.api("POST", `${place.notebook}/run`, { path: NOTEBOOK, cells: cells.map(([cell, code]) => ({ cell, code })) });
const status = (place) => workbench.api("GET", `${place.notebook}?path=${encodeURIComponent(NOTEBOOK)}`);

/** Whether a process is there. One that ended and has not been reaped does not count: nothing is left of it but its record. */
function alive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

const helperPid = async (place) => until("the helper to start", async () => {
  try {
    return await readFile(path.join(place.folder, "helper.pid"), "utf8");
  } catch {
    return "";
  }
});
const gone = (pid, seconds = 15) => until(`process ${pid} to end`, async () => !alive(pid), Boolean, seconds);

/** Follows a kernel's events as they come: `.seen` so far, and `.until` to wait for one. Ends with the stream. */
async function follow(place, kernel, from = 0) {
  const token = (await readFile(path.join(workbench.runtime.dataDir, "runtime-token"), "utf8")).trim();
  const controller = new AbortController();
  const response = await fetch(`${workbench.runtime.origin}${place.notebook}/events?path=${encodeURIComponent(NOTEBOOK)}&kernel=${kernel}&after=${from}`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
  assert.equal(response.status, 200);
  const seen = [];
  let pushed = false;
  const done = (async () => {
    let buffer = "";
    const decoder = new TextDecoder();
    try {
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const data = /^data: (.*)$/m.exec(buffer.slice(0, index))?.[1];
          buffer = buffer.slice(index + 2);
          if (data) seen.push(JSON.parse(data));
          pushed = !data;
        }
      }
    } catch {
      // Aborted by the test.
    }
  })();
  return {
    seen,
    done,
    stop: () => controller.abort(),
    /** Whether something came after the last event. */
    pushed: () => pushed,
    until: (what, check) => until(what, async () => seen.find(check)),
  };
}

test("a cell runs in the notebook's kernel, its output streams, and the notebook's folder is where it runs", async () => {
  const place = await project();
  const before = await status(place);
  assert.equal(before.state, "none");
  assert.equal(before.kernel, null);
  const started = await workbench.api("POST", `${place.notebook}/start`, { path: NOTEBOOK });
  assert.ok(started.kernel);
  const again = await workbench.api("POST", `${place.notebook}/start`, { path: NOTEBOOK });
  assert.equal(again.kernel, started.kernel);
  const events = await follow(place, started.kernel);
  await events.until("the kernel to be ready", (event) => event.type === "state" && event.state === "idle");
  await run(place, ["one", "print('hi')"]);
  const output = await events.until("its output", (event) => event.type === "output" && event.cell === "one");
  assert.deepEqual(output.output, { output_type: "stream", name: "stdout", text: "print('hi')" });
  const finished = await events.until("it to finish", (event) => event.type === "finished" && event.cell === "one");
  assert.equal(finished.status, "ok");
  assert.equal(finished.count, 1);
  assert.equal(events.seen.findIndex((event) => event.type === "started") < events.seen.indexOf(output), true);
  assert.equal(await readFile(path.join(place.folder, "helper.folder"), "utf8"), path.join(place.folder, "notes"));
  assert.match(await readFile(path.join(place.folder, "helper-first-line"), "utf8"), /^"""Holds one Jupyter kernel/);
  const now = await until("it to rest", () => status(place), (view) => view.state === "idle");
  assert.equal(now.python, "/env/bin/python");
  events.stop();
  await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK });
});

test("the last event of a burst is pushed on by an empty comment, long before the next keep-alive", async () => {
  const place = await project();
  const started = await workbench.api("POST", `${place.notebook}/start`, { path: NOTEBOOK });
  const events = await follow(place, started.kernel);
  await run(place, ["one", "print('hi')"]);
  await events.until("it to rest", (event) => event.type === "state" && event.state === "idle" && events.seen.some((other) => other.type === "finished"));
  // WebKit may keep the end of a burst until more arrives. Keep-alives come every 20 seconds.
  await until("the comment", async () => events.pushed(), Boolean, 5);
  events.stop();
  await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK });
});

test("the helper gets no WORKBENCH_ variable from the runtime", async () => {
  const place = await project();
  await workbench.api("POST", `${place.notebook}/start`, { path: NOTEBOOK });
  const pid = await helperPid(place);
  const names = await until("the helper's environment", async () => {
    try {
      return JSON.parse(await readFile(path.join(place.folder, "helper.env"), "utf8"));
    } catch {
      return null;
    }
  });
  assert.deepEqual(names.filter((name) => name.startsWith("WORKBENCH_")), []);
  await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK });
  await gone(pid);
});

test("cells run in order, and an interrupt stops the running one with the error it raises", async () => {
  const place = await project();
  const view = await run(place, ["first", "hang"], ["second", "later"]);
  assert.deepEqual(view.queued.toSorted(), ["first", "second"]);
  const events = await follow(place, view.kernel);
  await events.until("the first to start", (event) => event.type === "started" && event.cell === "first");
  const running = await status(place);
  assert.equal(running.running, "first");
  assert.equal(running.state, "busy");
  await workbench.api("POST", `${place.notebook}/interrupt`, { path: NOTEBOOK });
  const finished = await events.until("it to stop", (event) => event.type === "finished" && event.cell === "first");
  assert.equal(finished.status, "error");
  assert.ok(events.seen.some((event) => event.type === "output" && event.output.ename === "KeyboardInterrupt"));
  const second = await events.until("the second to be skipped", (event) => event.type === "finished" && event.cell === "second");
  assert.equal(second.status, "skipped");
  assert.equal(events.seen.some((event) => event.type === "started" && event.cell === "second"), false);
  assert.equal((await until("it to rest", () => status(place), (item) => item.state === "idle")).running, null);
  events.stop();
  await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK });
});

test("a restart keeps the helper, lets the running cell go, and a kernel it does not have cannot be restarted", async () => {
  const place = await project();
  assert.equal((await workbench.call("POST", `${place.notebook}/restart`, { path: NOTEBOOK })).status, 409);
  assert.equal((await workbench.call("POST", `${place.notebook}/interrupt`, { path: NOTEBOOK })).status, 409);
  const view = await run(place, ["first", "hang"]);
  const events = await follow(place, view.kernel);
  await events.until("it to start", (event) => event.type === "started");
  await workbench.api("POST", `${place.notebook}/restart`, { path: NOTEBOOK });
  const finished = await events.until("it to be let go", (event) => event.type === "finished");
  assert.equal(finished.status, "aborted");
  const after = await until("it to rest", () => status(place), (item) => item.state === "idle");
  assert.equal(after.kernel, view.kernel);
  events.stop();
  await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK });
});

test("without the packages the runtime says which, points at the kit, and running again checks again", async () => {
  const place = await project("missing");
  const view = await run(place, ["one", "x"]);
  const missing = await until("the helper to answer", () => status(place), (item) => item.state === "missing");
  assert.deepEqual(missing.missing, ["jupyter_client", "ipykernel"]);
  assert.match(missing.message, /jupyter_client or ipykernel/);
  assert.match(missing.message, /Notebooks kit under Environment/);
  assert.deepEqual(missing.queued, []);
  const events = await follow(place, view.kernel);
  await events.done;
  assert.ok(events.seen.some((event) => event.type === "finished" && event.cell === "one" && event.status !== "ok"));
  assert.equal(events.seen.at(-1).type, "ended");

  await writeFile(path.join(place.folder, "mode"), "");
  const next = await run(place, ["two", "y"]);
  assert.notEqual(next.kernel, view.kernel);
  const running = await follow(place, next.kernel);
  await running.until("it to run now", (event) => event.type === "finished" && event.cell === "two" && event.status === "ok");
  running.stop();
  await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK });
  // The notebook itself never needed a kernel.
  const opened = await workbench.api("GET", `${place.route}/source?path=${encodeURIComponent(NOTEBOOK)}`);
  assert.equal(opened.kind, "file");
});

test("a Python that is not there, or none at all, is refused with what to do", async () => {
  const place = await project();
  await workbench.api("PUT", `${place.route}/environment`, { python: "./no-such-python" });
  const absent = await workbench.call("POST", `${place.notebook}/start`, { path: NOTEBOOK });
  assert.equal(absent.status, 422);
  assert.match(absent.body.error, /could not start.*Environment/s);
  await workbench.api("PUT", `${place.route}/environment`, { python: "" });
  const none = await workbench.call("POST", `${place.notebook}/run`, { path: NOTEBOOK, cells: [{ cell: "a", code: "b" }] });
  assert.equal(none.status, 422);
  assert.match(none.body.error, /No Python is set/);
});

test("a helper that fails or crashes says why, and nothing stays waiting", async () => {
  const failing = await project("failing");
  const first = await run(failing, ["one", "x"]);
  const failed = await until("it to fail", () => status(failing), (item) => item.state === "failed" && item.message.includes("a traceback"));
  assert.match(failed.message, /could not start: no\./);
  assert.equal(failed.kernel, first.kernel);

  const crashing = await project("crashing");
  await run(crashing, ["one", "x"]);
  const stopped = await until("it to end", () => status(crashing), (item) => item.state === "stopped");
  assert.match(stopped.message, /something broke/);
  assert.deepEqual(stopped.queued, []);
  assert.equal(stopped.running, null);
});

test("a helper that dies with a cell running lets the cell go", async () => {
  const place = await project();
  const view = await run(place, ["one", "die"]);
  const events = await follow(place, view.kernel);
  await events.done;
  const finished = events.seen.find((event) => event.type === "finished" && event.cell === "one");
  assert.equal(finished.status, "aborted");
  assert.equal(events.seen.at(-1).type, "ended");
});

test("output has a limit, its text keeps its start, and a note says what happened", async () => {
  const place = await project();
  const view = await run(place, ["flood", "flood"], ["image", "image"], ["huge", "huge"], ["after", "noise"], ["small", "still here"]);
  const events = await follow(place, view.kernel);
  await events.until("the last to finish", (event) => event.type === "finished" && event.cell === "small");

  const of = (cell) => events.seen.filter((event) => event.type === "output" && event.cell === cell).map((event) => event.output);
  const flood = of("flood");
  const kept = flood.filter((output) => output.output_type === "stream").map((output) => output.text).join("");
  assert.ok(kept.length > 0);
  assert.ok(Buffer.byteLength(kept) <= 2 * 1024 * 1024);
  assert.ok(!kept.includes("�"));
  assert.ok(!kept.includes("after the limit"));
  const note = flood.at(-1);
  assert.equal(note.metadata.workbench.truncated, true);
  assert.match(note.data["text/plain"], /kept the first 2 MB/);
  assert.equal(flood.filter((output) => output.metadata?.workbench?.truncated).length, 1);

  const image = of("image");
  assert.equal(image.length, 1);
  assert.equal(image[0].metadata.workbench.truncated, true);
  assert.equal(image[0].data["image/png"], undefined);

  assert.match(of("huge")[0].data["text/plain"], /kept the first 2 MB/);
  // A line that is not the protocol's changes nothing, and each cell has a limit of its own.
  assert.deepEqual(of("after"), []);
  assert.equal(of("small")[0].text, "still here");
  events.stop();
  await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK });
});

test("a client that comes back hears what it missed, once", async () => {
  const place = await project();
  const view = await run(place, ["one", "text"]);
  const first = await follow(place, view.kernel);
  const finished = await first.until("it to finish", (event) => event.type === "finished");
  first.stop();
  await run(place, ["two", "more"]);
  const back = await follow(place, view.kernel, finished.seq + 1);
  await back.until("the second", (event) => event.type === "finished" && event.cell === "two");
  assert.equal(back.seen.some((event) => event.cell === "one"), false);
  assert.ok(back.seen.every((event, index) => index === 0 || event.seq === back.seen[index - 1].seq + 1));
  back.stop();
  await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK });
  const reconnect = await workbench.call("GET", `${place.notebook}/events?path=${encodeURIComponent(NOTEBOOK)}&kernel=${view.kernel}`);
  assert.equal(reconnect.status, 404);
});

test("a path out of the project, into its records, or not a notebook is refused", async () => {
  const place = await project();
  await writeFile(path.join(place.folder, "note.txt"), "text");
  const refused = async (requested, code) => {
    for (const call of [
      () => workbench.call("POST", `${place.notebook}/start`, { path: requested }),
      () => workbench.call("POST", `${place.notebook}/run`, { path: requested, cells: [{ cell: "a", code: "b" }] }),
      () => workbench.call("GET", `${place.notebook}?path=${encodeURIComponent(requested)}`),
    ]) {
      assert.equal((await call()).status, code, requested);
    }
  };
  await refused("../outside.ipynb", 403);
  await refused("notes/../../outside.ipynb", 403);
  await refused("/etc/outside.ipynb", 403);
  await refused(".workbench/research/x.ipynb", 403);
  await refused("note.txt", 400);
  await refused("notes/none.ipynb", 404);
  assert.equal((await workbench.call("POST", `${place.notebook}/stop`, { path: "../outside.ipynb" })).status, 403);
  assert.equal(await readdir(place.folder).then((names) => names.includes("helper.pid")), false);
  const empty = await workbench.call("POST", `${place.notebook}/run`, { path: NOTEBOOK, cells: [] });
  assert.equal(empty.status, 400);
});

test("stopping ends the helper, and one that ignores being asked and signalled is ended by force", async () => {
  const place = await project();
  await workbench.api("POST", `${place.notebook}/start`, { path: NOTEBOOK });
  const pid = await helperPid(place);
  assert.equal(alive(pid), true);
  assert.deepEqual(await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK }), { stopped: true });
  assert.equal(alive(pid), false);
  assert.deepEqual(await workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK }), { stopped: false });
  assert.equal((await status(place)).state, "none");

  const stubborn = await project("stubborn");
  await workbench.api("POST", `${stubborn.notebook}/start`, { path: NOTEBOOK });
  const held = await helperPid(stubborn);
  await workbench.api("POST", `${stubborn.notebook}/stop`, { path: NOTEBOOK });
  assert.equal(alive(held), false);
});

test("a kernel goes when its project is removed, and when the app loses access to the project", async () => {
  const place = await project();
  await workbench.api("POST", `${place.notebook}/start`, { path: NOTEBOOK });
  const pid = await helperPid(place);
  await workbench.call("DELETE", `/projects/${place.id}`);
  assert.equal(alive(pid), false);

  const other = await project();
  await workbench.api("POST", `${other.notebook}/start`, { path: NOTEBOOK });
  const held = await helperPid(other);
  await workbench.api("POST", `/projects/${other.id}/access`, { granted: false });
  assert.equal(alive(held), false);
});

test("a kernel goes when the runtime stops, and when it dies without a word", async () => {
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    const own = workbench;
    workbench = await bench();
    try {
      const place = await project();
      await workbench.api("POST", `${place.notebook}/start`, { path: NOTEBOOK });
      const pid = await helperPid(place);
      assert.equal(alive(pid), true);
      workbench.runtime.child.kill(signal);
      await gone(pid);
    } finally {
      await workbench.stop();
      workbench = own;
    }
  }
});

test("a notebook opens up to 8 MB, and another file only up to 2 MB", async () => {
  const place = await project();
  const large = JSON.stringify({ cells: [], metadata: { pad: "x".repeat(3 * 1024 * 1024) }, nbformat: 4, nbformat_minor: 5 });
  await writeFile(path.join(place.folder, "large.ipynb"), large);
  await writeFile(path.join(place.folder, "large.txt"), large);
  await writeFile(path.join(place.folder, "larger.ipynb"), "x".repeat(9 * 1024 * 1024));
  assert.equal((await workbench.api("GET", `${place.route}/source?path=large.ipynb`)).content.length, large.length);
  assert.equal((await workbench.call("GET", `${place.route}/source?path=large.txt`)).status, 413);
  assert.equal((await workbench.call("GET", `${place.route}/source?path=larger.ipynb`)).status, 413);
});

test("the assistant runs the file's own cells, reads what they give, and the outputs are saved beside them", async () => {
  const place = await assisted([
    { cell_type: "markdown", id: "words", metadata: {}, source: ["# Look"] },
    codeCell("one", ["print('a')\n", "print('b')"]),
    codeCell("two", "c"),
    codeCell("empty", []),
  ]);
  const all = await ask(place, { action: "run" });
  assert.equal(all.ended, true, JSON.stringify(all));
  assert.deepEqual(all.cells, [
    { cell: "one", status: "ok", count: 1, output: "print('a')\nprint('b')" },
    { cell: "two", status: "ok", count: 2, output: "c" },
  ]);
  assert.match(all.note, /saved in the notebook's file/);
  const kept = await written(place);
  assert.deepEqual(kept[1].outputs, [{ output_type: "stream", name: "stdout", text: "print('a')\nprint('b')" }]);
  assert.deepEqual([kept[1].execution_count, kept[2].execution_count, kept[3].execution_count], [1, 2, null]);
  assert.deepEqual(kept[0], { cell_type: "markdown", id: "words", metadata: {}, source: ["# Look"] });

  const one = await ask(place, { action: "run", cells: [{ cell: "two" }] });
  assert.deepEqual(one.cells, [{ cell: "two", status: "ok", count: 3, output: "c" }], "only what was asked for");
  const look = await ask(place, { what: "notebook" }, "research_read");
  assert.deepEqual(look.cells.map((cell) => [cell.cell, cell.count]), [["one", 1], ["two", 3]]);
  assert.match((await ask(place, { action: "run", cells: [{ cell: "nine" }] })).refused, /no code cell "nine".*one, two/);
  assert.match((await ask(place, { action: "run", cells: [] })).refused, /Leave it out/);
});

test("code that is not the file's is run and read, and its output is not saved as that cell's", async () => {
  const place = await assisted([codeCell("one", "a")]);
  const answer = await ask(place, { action: "run", cells: [{ cell: "one", code: "quick look" }] });
  assert.deepEqual(answer.cells, [{ cell: "one", status: "ok", count: 1, output: "quick look" }]);
  assert.match(answer.note, /Not saved in the notebook's file for one/);
  assert.deepEqual((await written(place))[0].outputs, []);
});

test("a cell that runs on leaves the assistant with what has come, and is saved when it ends", async () => {
  const place = await assisted([codeCell("slow", "hang"), codeCell("after", "b")]);
  const answer = await ask(place, { action: "run", seconds: 1 });
  assert.equal(answer.ended, false);
  assert.deepEqual([answer.state, answer.running, answer.queued], ["busy", "slow", ["after"]]);
  assert.deepEqual(answer.cells, [{ cell: "slow", status: "running" }, { cell: "after", status: "queued" }]);
  assert.match(answer.note, /what=notebook/);
  await ask(place, { action: "interrupt" });
  const [slow, after] = await until("the outputs to be saved", () => written(place), (cells) => cells[0].outputs.length > 0);
  assert.equal(slow.outputs[0].ename, "KeyboardInterrupt");
  assert.deepEqual(after.outputs, [], "a skipped cell keeps what it had");
  const look = await ask(place, { what: "notebook" }, "research_read");
  assert.deepEqual(look.cells, [{ cell: "slow", status: "error", output: "KeyboardInterrupt" }, { cell: "after", status: "skipped" }]);
});

test("a notebook open in the app hears of the assistant's runs as the assistant's, and the file has their outputs", async () => {
  const place = await assisted([codeCell("one", "a"), codeCell("drawn", "plot"), codeCell("slow", "slow b")]);
  const started = await workbench.api("POST", `${place.notebook}/start`, { path: NOTEBOOK });
  const events = await follow(place, started.kernel);
  await events.until("the kernel to be ready", (event) => event.type === "state" && event.state === "idle");
  await run(place, ["one", "the person's"]);
  const answer = await ask(place, { action: "run", cells: [{ cell: "one" }, { cell: "drawn" }] });
  assert.match(answer.note, /saved in the notebook's file/);
  assert.equal(answer.cells[1].output, "[a picture, image/png]\n<Figure>");
  assert.equal(answer.image, undefined, "a server of the person's own may run a model that takes text only");
  const cells = await written(place);
  assert.deepEqual([cells[0].outputs[0].text, cells[1].outputs[0].data["image/png"]], ["a", "QUJD"]);
  const about = events.seen.filter((event) => event.cell === "one" && event.type !== "state").map(({ type, run, by, code }) => ({ type, run, by, code }));
  assert.deepEqual(about, [
    { type: "started", run: 1, by: undefined, code: "the person's" },
    { type: "output", run: 1, by: undefined, code: undefined },
    { type: "finished", run: 1, by: undefined, code: undefined },
    { type: "started", run: 2, by: "assistant", code: "a" },
    { type: "output", run: 2, by: "assistant", code: undefined },
    { type: "finished", run: 2, by: "assistant", code: undefined },
  ]);
  // Opened while a cell runs, a notebook can follow it from where it began.
  await run(place, ["slow", "slow b"]);
  const going = await until("it to begin", () => status(place), (item) => item.running === "slow");
  const began = await events.until("word that it began", (event) => event.type === "started" && event.cell === "slow");
  assert.equal(going.runningFrom, began.seq, JSON.stringify(going));
  assert.equal((await until("it to end", () => status(place), (item) => item.state === "idle")).runningFrom, null);
  events.stop();
});

test("a cell run again while an earlier run of it goes on is answered and saved with its own output", async () => {
  const place = await assisted([codeCell("train", "slow old")]);
  assert.equal((await ask(place, { action: "run", seconds: 1 })).ended, false);
  await writeFile(path.join(place.folder, NOTEBOOK), JSON.stringify({ cells: [codeCell("train", "new")], metadata: {}, nbformat: 4, nbformat_minor: 5 }));
  const again = await ask(place, { action: "run", cells: [{ cell: "train" }] });
  assert.deepEqual([again.ended, again.cells], [true, [{ cell: "train", status: "ok", count: 2, output: "new" }]]);
  const [train] = await written(place);
  assert.deepEqual([train.outputs[0].text, train.execution_count], ["new", 2]);
  // The same beside a run of the person's.
  await run(place, ["train", "slow the person's"]);
  assert.deepEqual((await ask(place, { action: "run", cells: [{ cell: "train", code: "a look" }] })).cells, [{ cell: "train", status: "ok", count: 4, output: "a look" }]);
  // And two looks under one name in one call.
  const twice = await ask(place, { action: "run", cells: [{ cell: "scratch", code: "first" }, { cell: "scratch", code: "second" }] });
  assert.deepEqual(twice.cells.map((cell) => cell.output), ["first", "second"]);
});

test("a kernel that has died runs nothing, and the file keeps what its cells gave before", async () => {
  const place = await assisted([codeCell("train", "three hours"), codeCell("big", "kill")]);
  const first = await ask(place, { action: "run" });
  assert.equal(first.state, "dead");
  const before = await written(place);
  assert.equal(before[0].outputs[0].text, "three hours");
  const again = await ask(place, { action: "run" });
  assert.deepEqual(again.cells.map((cell) => cell.status), ["dead", "dead"]);
  assert.match(again.note, /No cell ran/);
  assert.match(again.message, /Restart it/);
  assert.deepEqual(await written(place), before);
});

test("a cell that draws over its output does not push out what the cells before it gave", async () => {
  const place = await assisted([codeCell("data", "WARNING: 512 rows dropped"), codeCell("train", "frames"), codeCell("test", "0.93")]);
  const answer = await ask(place, { action: "run" });
  assert.deepEqual(answer.cells.map((cell) => [cell.cell, cell.output]), [["data", "WARNING: 512 rows dropped"], ["train", "[a picture, image/png]\nframe 249"], ["test", "0.93"]]);
  assert.equal((await written(place))[1].outputs.length, 1);
  const look = await ask(place, { what: "notebook" }, "research_read");
  assert.match(look.note, /cells that ran early may be missing here/);
});

test("a locked notebook is run and read, and its file is left as it is", async () => {
  const place = await assisted([codeCell("one", "a")]);
  await workbench.api("PUT", `${place.route}/policy`, { expectedRevision: 0, locked: ["notes"] });
  const answer = await ask(place, { action: "run" });
  assert.equal(answer.cells[0].output, "a");
  assert.match(answer.note, /not in the notebook's file: it is locked/);
  assert.deepEqual((await written(place))[0].outputs, []);
});

test("in a chat's own copy of the project a notebook uses the project's Python and that copy's files, and its kernel goes with it", async () => {
  const place = await assisted([]);
  await writeFile(path.join(place.folder, ".gitignore"), ["python", "helper.mjs", "helper*", ".workbench/"].join("\n"));
  await writeFile(path.join(place.folder, "notes/data.csv"), "1,2");
  await writeFile(path.join(place.folder, NOTEBOOK), JSON.stringify({ cells: [codeCell("one", "files")], metadata: {}, nbformat: 4, nbformat_minor: 5 }));
  commitAll(place.folder);
  const own = await workbench.api("POST", `/threads/${place.thread.id}/worktree`);
  const answer = await ask(place, { action: "run" });
  assert.equal(answer.ended, true, JSON.stringify(answer));
  assert.equal(answer.cells[0].output, "1,2 | ok");
  assert.equal(existsSync(path.join(own.path, "notes/made.txt")), true);
  assert.match(answer.note, /saved in the notebook's file/);
  assert.deepEqual((await written(place))[0].outputs, [], "the project's own notebook is as it was");
  const pid = await readFile(path.join(own.path, "helper.pid"), "utf8");
  assert.equal(alive(pid), true);
  await workbench.api("POST", `/threads/${place.thread.id}/worktree/finish`, { how: "discard" });
  await gone(pid);
});

test("without the packages the assistant is told which, and nothing is written", async () => {
  const place = await assisted([codeCell("one", "a")], "missing");
  const answer = await ask(place, { action: "run" });
  assert.equal(answer.state, "missing");
  assert.match(answer.message, /Notebooks kit/);
  assert.deepEqual(answer.cells, [{ cell: "one", status: "skipped" }]);
  assert.match(answer.note, /No cell ran/);
});

test("what a cell gave is saved where it ran, whatever became of the chat that asked for it", async () => {
  // Its chat is deleted.
  const place = await assisted([codeCell("train", "slow trained for hours")]);
  assert.equal((await ask(place, { action: "run", seconds: 1 })).ended, false);
  await workbench.api("DELETE", `/threads/${place.thread.id}`);
  const [train] = await until("the output to be saved", () => written(place), (cells) => cells[0].outputs.length > 0);
  assert.equal(train.outputs[0].text, "trained for hours");
  // Its chat gets a copy of the project meanwhile, whose notebook is another one.
  const other = await assisted([codeCell("train", "slow in the project")]);
  await writeFile(path.join(other.folder, ".gitignore"), ["python", "helper.mjs", "helper*", ".workbench/"].join("\n"));
  commitAll(other.folder);
  assert.equal((await ask(other, { action: "run", seconds: 1 })).ended, false);
  const own = await workbench.api("POST", `/threads/${other.thread.id}/worktree`);
  await until("the output to be saved", () => written(other), (cells) => cells[0].outputs.length > 0);
  assert.deepEqual(JSON.parse(await readFile(path.join(own.path, NOTEBOOK), "utf8")).cells[0].outputs, []);
});

test("a notebook of another language is not run, and keeps its outputs", async () => {
  const place = await assisted([]);
  const cell = { ...codeCell("fit", "summary(m)"), outputs: [{ output_type: "stream", name: "stdout", text: "[1] 0.8731" }] };
  for (const metadata of [{ kernelspec: { name: "ir", language: "R" } }, { language_info: { name: "julia" } }]) {
    const file = JSON.stringify({ cells: [cell], metadata, nbformat: 4, nbformat_minor: 5 });
    await writeFile(path.join(place.folder, NOTEBOOK), file);
    assert.match((await ask(place, { action: "run" })).refused, /written for (r|julia)/);
    assert.equal(await readFile(path.join(place.folder, NOTEBOOK), "utf8"), file);
  }
});

test("a turn that runs cells has the notebook among its changes, and can be taken back", async () => {
  const old = { ...codeCell("one", "new result"), outputs: [{ output_type: "stream", name: "stdout", text: "accuracy 0.93 after three hours" }] };
  const place = await assisted([old]);
  const before = await readFile(path.join(place.folder, NOTEBOOK), "utf8");
  const turn = await place.turn([["research_notebook", { action: "run", path: NOTEBOOK }]]);
  assert.equal((await written(place))[0].outputs[0].text, "new result");
  const { files } = await workbench.api("GET", `/runs/${turn.id}/changes`);
  assert.deepEqual(files.map((file) => [file.path, file.review, file.modifiedSince]), [[NOTEBOOK, "pending", false]]);
  await workbench.api("POST", `/runs/${turn.id}/changes/revert`, {});
  assert.equal(await readFile(path.join(place.folder, NOTEBOOK), "utf8"), before);
  // Written and then run in one turn: nobody else has changed it since.
  const rewritten = JSON.stringify({ cells: [codeCell("one", "again")], metadata: {}, nbformat: 4, nbformat_minor: 5 });
  const both = await place.turn([["files", { action: "write", path: NOTEBOOK, content: rewritten }], ["research_notebook", { action: "run", path: NOTEBOOK }]]);
  const changed = (await workbench.api("GET", `/runs/${both.id}/changes`)).files;
  assert.deepEqual(changed.map((file) => [file.path, file.modifiedSince]), [[NOTEBOOK, false]]);
});

test("what the person saved while a cell of an ended turn runs on is not taken for that turn's", async () => {
  const place = await assisted([codeCell("one", "x")]);
  const file = (cells) => JSON.stringify({ cells, metadata: {}, nbformat: 4, nbformat_minor: 5 });
  const slow = codeCell("slow", "hang");
  const turn = await place.turn([["files", { action: "write", path: NOTEBOOK, content: file([slow]) }], ["research_notebook", { action: "run", path: NOTEBOOK, seconds: 1 }]]);
  assert.equal(turn.actions[1].result.ended, false);
  const source = await workbench.api("GET", `${place.route}/source?path=${encodeURIComponent(NOTEBOOK)}`);
  await workbench.api("PUT", `${place.route}/source`, { path: NOTEBOOK, content: file([slow, codeCell("mine", "two hours of work")]), expectedRevision: source.revision });
  await workbench.api("POST", `${place.notebook}/interrupt`, { path: NOTEBOOK });
  const cells = await until("the output to be saved", () => written(place), (list) => list[0].outputs.length > 0);
  assert.deepEqual(cells.map((cell) => cell.id), ["slow", "mine"]);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const [changed] = (await workbench.api("GET", `/runs/${turn.id}/changes`)).files;
  assert.equal(changed.modifiedSince, true, "to take the turn back would lose the person's cell, and that is said");
  assert.doesNotMatch(changed.diff, /two hours of work/);
});

test("the assistant is told when what a cell gave is of other code than the file has", async () => {
  const place = await assisted([codeCell("train", "lr = 0.1"), codeCell("same", "x")]);
  // The person changed the first and ran both without saving.
  await run(place, ["train", "lr = 0.01"], ["same", "x"]);
  await until("both to end", () => status(place), (view) => view.state === "idle");
  const { cells } = await ask(place, { what: "notebook" }, "research_read");
  assert.deepEqual(cells[1], { cell: "same", status: "ok", count: 2, output: "x" });
  assert.deepEqual([cells[0].output, cells[0].ran], ["lr = 0.01", "lr = 0.01"]);
  assert.match(cells[0].note, /The file has other code for this cell/);
  // Asked for again in a kernel that is gone, a run says so by itself, beside what the cell gave before.
  await run(place, ["end", "kill"], ["same", "x"]);
  await until("the kernel to be gone", () => status(place), (view) => view.state === "dead");
  const after = (await ask(place, { what: "notebook" }, "research_read")).cells.filter((cell) => cell.cell === "same");
  assert.deepEqual(after.map((cell) => [cell.status, cell.output]), [["ok", "x"], ["dead", undefined]]);
});

test("closing a notebook ends the kernel the person used, once the assistant's cells there are done, and no other", async () => {
  const close = (place) => workbench.api("POST", `${place.notebook}/stop`, { path: NOTEBOOK, closed: true });
  const theirs = await assisted([codeCell("one", "a")]);
  await ask(theirs, { action: "run" });
  await close(theirs);
  assert.equal((await status(theirs)).state, "idle", "only the assistant used it");
  await run(theirs, ["one", "a"]);
  await until("it to be done", () => status(theirs), (view) => view.state === "idle");
  const pid = await helperPid(theirs);
  assert.deepEqual(await close(theirs), { stopped: true });
  await gone(pid);

  const both = await assisted([codeCell("slow", "slow the assistant's")]);
  await run(both, ["mine", "slow the person's"]);
  const answering = ask(both, { action: "run" });
  await until("the assistant's to wait", () => status(both), (view) => view.queued.includes("slow"));
  await close(both);
  const answer = await answering;
  assert.deepEqual(answer.cells, [{ cell: "slow", status: "ok", count: 2, output: "the assistant's" }]);
  await gone(await helperPid(both));
  // Opened again before that, it stays.
  const again = await assisted([codeCell("slow", "slow the assistant's")]);
  await run(again, ["mine", "a"]);
  const second = ask(again, { action: "run" });
  await until("the assistant's to run", () => status(again), (view) => view.running === "slow");
  await close(again);
  await status(again);
  await second;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await status(again)).state, "idle");
});

test("a notebook that is renamed while the assistant's cell runs keeps its kernel, and the output goes into the file there", async () => {
  const place = await assisted([codeCell("train", "slow trained")]);
  assert.equal((await ask(place, { action: "run", seconds: 1 })).ended, false);
  const renamed = "notes/b.ipynb";
  await workbench.api("POST", `${place.route}/source/rename`, { path: NOTEBOOK, newPath: renamed });
  const view = await workbench.api("GET", `${place.notebook}?path=${encodeURIComponent(renamed)}`);
  assert.equal(view.running, "train");
  const file = path.join(place.folder, renamed);
  const cells = await until("the output to be saved", async () => JSON.parse(await readFile(file, "utf8")).cells, ([train]) => train.outputs.length > 0);
  assert.equal(cells[0].outputs[0].text, "trained");
  assert.equal(existsSync(path.join(place.folder, NOTEBOOK)), false);
  assert.deepEqual(await workbench.api("POST", `${place.notebook}/stop`, { path: renamed }), { stopped: true });
});
