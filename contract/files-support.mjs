// What the files-* contract tests share: a runtime with no view of the developer's git settings, temporary folders, and
// agents on a fake model that follows a script. Everything else goes over HTTP.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { api as apiCall, fakeServer, request as apiRequest, settled, until as pollUntil } from "./client.mjs";
import { startRuntime } from "./runtime.mjs";

/** A git configuration with nothing in it. Git for Windows cannot open the null device, so there it is an empty file. */
const NO_CONFIG = process.platform === "win32" ? emptyFile() : os.devNull;
/** Git settings that keep the developer's own out of a test, for the runtime and the test's own git calls. */
export const GIT_ALONE = { GIT_CONFIG_GLOBAL: NO_CONFIG, GIT_CONFIG_SYSTEM: NO_CONFIG };

function emptyFile() {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "workbench-contract-git-")), "empty.gitconfig");
  writeFileSync(file, "");
  return file;
}

/** Why a test does not run on Windows: each names what Windows lacks, or what the test would need written for it. */
const notOnWindows = (reason) => ({ skip: process.platform === "win32" && reason });
export const cannotPause = notOnWindows("Windows cannot pause a process");
export const fileModes = notOnWindows("Windows has no file modes");
export const shellPython = notOnWindows("its Python is a shell script around python3");

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Where a test keeps what a sandboxed program has to see beside its project: on Linux the sandbox gives a program a `/tmp`
 * of its own, so what lies there does not count.
 */
export const SEEN_BY_PROGRAMS = process.platform === "linux" ? "/var/tmp" : os.tmpdir();

/** Runs git in `cwd` as a throwaway identity, and gives back what it printed. */
export const git = (cwd, ...args) => execFileSync("git", args, {
  cwd,
  encoding: "utf8",
  env: { ...process.env, ...GIT_ALONE, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
}).trim();

/** A new repository on branch main in `folder`, with what is there committed. */
export function commitAll(folder) {
  git(folder, "init", "-q", "-b", "main");
  git(folder, "add", ".");
  git(folder, "commit", "-q", "-m", "init");
}

/** A tool call in a step of the script: `[tool, arguments]`. */
export const write = (file, content) => ["files", { action: "write", path: file, content }];
export const command = (text, options = {}) => ["code", { command: text, ...options }];
/**
 * A command line that `sh` and `cmd` both read the same way: Node running this code. The code is written without
 * double quotes, `$`, `%`, backticks or backslashes, which the two shells treat differently inside double quotes.
 */
export const node = (code) => `node -e "${code}"`;
/**
 * A command line that does these things in turn, on either shell: `["write", file, text]`, `["append", file, text]`,
 * `["remove", file]`, `["move", from, to]`, `["mkdir", folder]`, `["wait", milliseconds]`. A file's folders are made.
 * The list travels as base64, so names and texts in any script reach Node as they were written.
 */
export function files(...steps) {
  const list = Buffer.from(JSON.stringify(steps)).toString("base64");
  return node([
    "const fs = require('fs'), path = require('path')",
    `for (const [step, a, b] of JSON.parse(Buffer.from('${list}', 'base64').toString())) {`
      + " if (step === 'write' || step === 'append') { fs.mkdirSync(path.dirname(path.resolve(a)), { recursive: true }); fs[step + 'FileSync'](a, b); }"
      + " else if (step === 'remove') fs.rmSync(a);"
      + " else if (step === 'move') fs.renameSync(a, b);"
      + " else if (step === 'mkdir') fs.mkdirSync(a, { recursive: true });"
      + " else if (step === 'wait') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, a);"
      + " }",
  ].join("; "));
}
/** A command line that does nothing for this many seconds, on either shell. */
export const idle = (seconds) => node(`setTimeout(() => {}, ${seconds * 1000})`);

/** Reads until `done` says so, for up to `seconds`. */
export const until = (what, read, done = Boolean, seconds = 30) => pollUntil(what, read, done, { ms: seconds * 1000 });

/**
 * A fake OpenAI-compatible model. A request with `tools` takes the next step of `queue`: one call, a list of calls, or a
 * function answering the request itself. No step left means "done". Requests without tools (a chat's title, memory) just
 * get an answer and leave the queue alone. With `asked`, the inputs a test gave, only their turns take a step: a turn
 * that the app starts by itself, such as when a run ends, would otherwise take the one meant for the test's next turn.
 */
async function scriptedModel(asked) {
  const queue = [];
  const requests = [];
  let calls = 0;
  const server = await fakeServer((body, response, incoming) => {
    const heard = body.messages?.findLast((message) => message.role === "user")?.content;
    const said = typeof heard === "string" ? heard : (heard ?? []).map((part) => part.text ?? "").join("");
    const mine = !asked || [...asked].some((input) => said.startsWith(input));
    const step = body.tools?.length && mine ? queue.shift() : undefined;
    if (body.tools?.length) requests.push(body);
    if (typeof step === "function") return step(incoming, response);
    const list = step === undefined ? [] : typeof step[0] === "string" ? [step] : step;
    const toolCalls = list.map(([name, args]) => ({ id: `call_${calls += 1}`, type: "function", function: { name, arguments: JSON.stringify(args) } }));
    const message = toolCalls.length ? { role: "assistant", content: "", tool_calls: toolCalls } : { role: "assistant", content: "done" };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      id: "reply",
      object: "chat.completion",
      model: "scripted",
      choices: [{ index: 0, finish_reason: toolCalls.length ? "tool_calls" : "stop", message }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
  });
  return { queue, requests, url: server.url, stop: server.stop };
}

/** Starts a runtime; `stop()` ends it with every fake model and temporary folder the bench made. */
export async function bench({ env = {}, dataDir, keepData, cwd } = {}) {
  const runtime = await startRuntime({ env: { ...GIT_ALONE, ...env }, ...(dataDir ? { dataDir } : {}), ...(keepData ? { keepData } : {}), ...(cwd ? { cwd } : {}) });
  const models = [];
  const folders = [];

  const call = (method, route, body) => apiRequest(runtime, method, route, body);
  const api = (method, route, body) => apiCall(runtime, method, route, body);

  /** A new empty folder, by its real path: on macOS the temporary folder is reached through a link. */
  const folder = async () => {
    const made = await realpath(await mkdtemp(path.join(os.tmpdir(), "workbench-contract-files-")));
    folders.push(made);
    return made;
  };

  const finished = (runId) => until(`run ${runId} to end`, () => api("GET", `/runs/${runId}`), settled);

  /**
   * An agent on a new scripted model, and a chat. `projectFolder` makes it a project chat with access granted; without one
   * the chat is outside any project. `onlyAsked` keeps the scripted steps for the turns the test starts.
   */
  const chat = async (projectFolder, { autonomy = "bypass", onlyAsked = false, ...agentFields } = {}) => {
    const asked = onlyAsked ? new Set() : undefined;
    const model = await scriptedModel(asked);
    models.push(model);
    const connection = await api("POST", "/connections/models", { name: "Scripted", provider: "openai", model: "scripted", baseUrl: model.url });
    const agent = await api("POST", "/agents", { name: "Builder", modelConnectionId: connection.id, autonomy, ...agentFields });
    const project = projectFolder ? await api("POST", "/projects", { path: projectFolder, grant: true }) : undefined;
    const newThread = (title = "Files") => api("POST", `/agents/${agent.id}/threads`, { title, ...(project ? { projectId: project.id } : {}) });
    const thread = await newThread();
    /** Queues `steps` and starts a turn, without waiting for it. */
    const start = (steps = [], input = "go", threadId = thread.id) => {
      asked?.add(input);
      model.queue.push(...steps);
      return api("POST", `/agents/${agent.id}/runs`, { input, threadId });
    };
    /** One whole turn; it has to complete. */
    const turn = async (steps = [], input = "go", threadId = thread.id) => {
      const run = await finished((await start(steps, input, threadId)).id);
      assert.equal(run.status, "completed", run.error);
      return run;
    };
    return { model, agent, project, thread, newThread, start, turn };
  };

  const stop = async () => {
    await Promise.all(models.map((model) => model.stop()));
    await runtime.stop();
    await Promise.all(folders.map((item) => rm(item, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  };

  return { runtime, call, api, folder, finished, chat, stop };
}
