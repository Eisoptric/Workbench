// Tries two sets of Claude Code and Codex versions the way the app uses them, and writes down what each does and which tools
// it gives its model. For each set it starts an isolated runtime, has it download the real programs, and runs one chat turn
// on each: the model, played by a stand-in API on this computer, asks for one shell command. No account, no real model.
//
//   cargo build -p workbench-server
//   node scripts/agent-programs-trial.mjs <earlier agent-programs.json> <new agent-programs.json> <out.json> [--programs <folder>]
//
// `--programs` names a folder of programs downloaded before (`<program>/<version>`, as in the app's `tools`), to skip the download.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startRuntime } from "../contract/runtime.mjs";
import { fromRegistry } from "./agent-programs-update.mjs";

const PROGRAMS = ["claude-code", "codex"];
/** The command the stand-in model asks for: it leaves a file in the chat's folder. */
const COMMAND = "echo tried > trial.txt";
/** Variables the programs may see. The rest of this process's environment, a token say, stays away from them. */
const KEPT = ["PATH", "TMPDIR", "TEMP", "TMP", "LANG", "USER", "SystemRoot"];

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

/** The tools in a request to Anthropic's API, without the app's own. */
export function claudeTools(request) {
  return (request.tools ?? [])
    .filter((tool) => !tool.name.startsWith("mcp__") && !tool.defer_loading)
    .map((tool) => ({ name: tool.name, inputs: Object.keys(tool.input_schema?.properties ?? {}).sort(), digest: digest([tool.description, tool.input_schema]) }))
    .sort((left, right) => (left.name < right.name ? -1 : 1));
}

/**
 * The tools in a request to OpenAI's API. Codex sends them beside the input or as an item of it, some grouped in namespaces.
 * Those it calls from inside its `exec` tool are only described, in that tool's text, each under a heading with its name.
 */
export function codexTools(request) {
  const found = [];
  const visit = (tools, prefix) => {
    for (const tool of tools ?? []) {
      if (tool.type === "namespace") {
        visit(tool.tools, tool.name === "functions" ? prefix : `${prefix}${tool.name}.`);
        continue;
      }
      const name = `${prefix}${tool.name ?? tool.type}`;
      const [text, ...nested] = (tool.description ?? "").split(/^### (?=`)/m);
      found.push({ name, inputs: Object.keys(tool.parameters?.properties ?? {}).sort(), digest: digest([text, tool.parameters, tool.format]) });
      for (const section of nested) {
        const inner = /^`([^`]+)`/.exec(section)?.[1];
        if (!inner) continue;
        const input = /\(args: \{\n([\s\S]*?)^\}\)/m.exec(section)?.[1] ?? "";
        found.push({ name: `${name}: ${inner}`, inputs: [...input.matchAll(/^ {2}(\w+)\??:/gm)].map((match) => match[1]).sort(), digest: digest(section.split(/^## /m)[0]) });
      }
    }
  };
  visit(request.tools, "");
  for (const item of request.input ?? []) if (item.type === "additional_tools") visit(item.tools, "");
  return found.filter((tool) => !tool.name.includes("mcp__")).sort((left, right) => (left.name < right.name ? -1 : 1));
}

/** The tools whose inputs the Agent SDK's type file declares: also ones it offers only to some accounts. */
export function declaredTools(types) {
  return [...new Set([...types.matchAll(/^export (?:interface|type) (\w+)Input\b/gm)].map((match) => match[1]))].sort();
}

const events = (items) => items.map((item) => `event: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`).join("");

/** Anthropic's streamed answer: the command as a call of `Bash`, or the closing words once it has the result. */
function claudeAnswer(request) {
  const answered = JSON.stringify(request.messages ?? []).includes('"tool_result"');
  const call = !answered && (request.tools ?? []).some((tool) => tool.name === "Bash");
  const block = call ? { type: "tool_use", id: "toolu_trial", name: "Bash", input: {} } : { type: "text", text: "" };
  const delta = call ? { type: "input_json_delta", partial_json: JSON.stringify({ command: COMMAND, description: "Leaves a file" }) } : { type: "text_delta", text: "Tried." };
  return events([
    { type: "message_start", message: { id: "msg_trial", type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ]);
}

/** OpenAI's streamed answer: the command through whichever shell tool this Codex has, or the closing words after it. */
function codexAnswer(request) {
  const answered = (request.input ?? []).some((item) => /_call_output$/.test(item.type));
  const names = codexTools(request).map((tool) => tool.name);
  let item = { type: "message", id: "msg_trial", role: "assistant", content: [{ type: "output_text", text: "Tried." }] };
  if (!answered) {
    const direct = [["exec_command", { cmd: COMMAND }], ["shell_command", { command: COMMAND }], ["shell", { command: ["sh", "-c", COMMAND] }]].find(([name]) => names.includes(name));
    if (names.includes("exec: exec_command")) {
      item = { type: "custom_tool_call", id: "ctc_trial", call_id: "call_trial", name: "exec", input: `text((await tools.exec_command(${JSON.stringify({ cmd: COMMAND })})).output);` };
    } else if (direct) item = { type: "function_call", id: "fc_trial", call_id: "call_trial", name: direct[0], arguments: JSON.stringify(direct[1]) };
  }
  const response = { id: "resp_trial", object: "response", status: "completed", output: [item], usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } };
  return events([
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ]);
}

/** The stand-in for both companies' APIs. `tools` fills with what each program offers its model. */
async function startApi() {
  const tools = {};
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const route = `${request.method} ${request.url.split("?")[0]}`;
      const program = route === "POST /v1/messages" ? "claude-code" : route === "POST /v1/responses" ? "codex" : null;
      if (!program) return response.writeHead(404, { "content-type": "application/json" }).end('{"error":{"type":"not_found_error","message":"The stand-in has no such route"}}');
      const asked = JSON.parse(body);
      const offered = program === "codex" ? codexTools(asked) : claudeTools(asked);
      // A program also asks for small things, such as a title, without its tools: the fullest list is the chat's.
      if (offered.length > (tools[program]?.length ?? 0)) tools[program] = offered;
      response.writeHead(200, { "content-type": "text/event-stream" }).end(program === "codex" ? codexAnswer(asked) : claudeAnswer(asked));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, tools, stop: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

/** Reads until `done(value)` holds, or answers the last value read when the time is up. */
async function until(read, done, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Tries one program on a running runtime, step by step; a step that fails is written down and ends the trial of it. */
async function tryProgram(program, api, folder) {
  const checks = [];
  let reported = null;
  const check = async (name, step) => {
    try {
      await step();
      checks.push({ name, ok: true });
    } catch (error) {
      checks.push({ name, ok: false, detail: String(error.message).slice(0, 300) });
      throw error;
    }
  };
  const expect = (condition, detail) => { if (!condition) throw new Error(detail); };
  try {
    await check("Downloads, matches its checksum and starts", async () => {
      let status = await api("GET", `/programs/${program}`);
      // Without its own copy the app uses one it finds on the PATH, which is not the version under trial.
      const own = (item) => item.installed && item.source === "workbench";
      if (!own(status)) {
        await api("POST", `/programs/${program}/install`, {});
        status = await until(() => api("GET", `/programs/${program}`), (item) => own(item) || item.install?.state === "failed", 10 * 60_000);
      }
      expect(own(status) && status.version, status.install?.error ?? "The program did not start");
      reported = status.version;
    });
    await check("Lists its models", async () => {
      const listed = await api("GET", `/llm/providers/${program}/models`);
      expect(listed.source === "listed", listed.error ?? "The app fell back to the names it knows");
    });
    await check("Runs a command in a chat, after approval in Claude Code", async () => {
      const connection = await api("POST", "/connections/models", { provider: program, model: "default" });
      const agent = await api("POST", "/agents", { name: "Trial", modelConnectionId: connection.id, autonomy: "review", mcpConnectionIds: [] });
      await mkdir(folder, { recursive: true });
      const project = await api("POST", "/projects", { path: folder, grant: true });
      const thread = await api("POST", `/agents/${agent.id}/threads`, { title: "Trial", projectId: project.id });
      const { id } = await api("POST", `/agents/${agent.id}/runs`, { input: "Try the shell.", threadId: thread.id });
      const running = (run) => ["queued", "running"].includes(run.status);
      let run = await until(() => api("GET", `/runs/${id}`), (item) => !running(item), 90_000);
      // Codex has no approval of its own: its sandbox holds its commands (crates/workbench-core/src/codex.rs).
      if (program === "claude-code") {
        const card = run.actions.find((action) => action.status === "waiting_approval");
        expect(card?.toolId === "Bash", `No approval card for Bash: ${run.status} ${run.error ?? ""}`);
        await api("POST", `/runs/${id}/actions/${card.id}/decision`, { allow: true });
        run = await until(() => api("GET", `/runs/${id}`), (item) => !running(item) && item.status !== "waiting_approval", 90_000);
      }
      expect(run.status === "completed", `The turn ended as ${run.status}: ${run.error ?? ""}`);
      const left = await readFile(path.join(folder, "trial.txt"), "utf8").catch(() => "");
      expect(left.trim() === "tried", `The command left no file: ${JSON.stringify(run.actions).slice(0, 200)}`);
    });
  } catch {
    // The check that failed is in the list.
  }
  return { reported, checks };
}

/** Tries every program of one manifest, on a runtime, a data folder and a home of their own. */
async function trySet(manifestFile, programs) {
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "workbench-programs-trial-")));
  const dataDir = path.join(folder, "data");
  const api = await startApi();
  let runtime;
  try {
    await mkdir(path.join(folder, "home"));
    await mkdir(path.join(dataDir, "codex"), { recursive: true });
    if (programs) await cp(programs, path.join(dataDir, "tools"), { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
    // The app hands Codex no API address, so Codex reads the stand-in's from its own settings.
    await writeFile(path.join(dataDir, "codex", "config.toml"), `model_provider = "trial"\n[model_providers.trial]\nname = "Trial"\nbase_url = "${api.url}/v1"\nwire_api = "responses"\n`);
    runtime = await startRuntime({
      dataDir,
      env: {
        HOME: path.join(folder, "home"),
        USERPROFILE: path.join(folder, "home"),
        WORKBENCH_PROGRAM_PACKAGES: path.resolve(manifestFile),
        ANTHROPIC_BASE_URL: api.url,
        ANTHROPIC_API_KEY: "stand-in",
        // Claude Code otherwise sends the model only the names of its less used tools.
        ENABLE_TOOL_SEARCH: "false",
      },
    });
    const token = (await readFile(path.join(dataDir, "runtime-token"), "utf8")).trim();
    const call = async (method, route, body) => {
      const response = await fetch(`${runtime.origin}${route}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await response.text();
      if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text}`);
      return text ? JSON.parse(text) : undefined;
    };
    const results = await Promise.all(PROGRAMS.map(async (program) => {
      const tried = await tryProgram(program, call, path.join(folder, "projects", program));
      return [program, { version: Object.values(manifest[program])[0].version, ...tried, tools: api.tools[program] ?? [] }];
    }));
    return Object.fromEntries(results);
  } finally {
    await runtime?.stop();
    await api.stop();
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** The tools an Agent SDK version declares, from the type file in its npm package; empty when it cannot be read. */
async function declaredBy(version) {
  try {
    const archive = await fromRegistry(`@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-${version}.tgz`);
    const read = spawnSync("tar", ["-xzO", "-f", "-", "package/sdk-tools.d.ts"], { input: archive, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    return declaredTools(read.stdout ?? "");
  } catch {
    return [];
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [earlier, next, out, flag, programs] = process.argv.slice(2);
  if (!out || (flag && (flag !== "--programs" || !programs))) throw new Error("Usage: node scripts/agent-programs-trial.mjs <earlier agent-programs.json> <new agent-programs.json> <out.json> [--programs <folder>]");
  for (const name of Object.keys(process.env)) if (!KEPT.includes(name)) delete process.env[name];
  const [from, to] = await Promise.all([trySet(earlier, programs), trySet(next, programs)]);
  await Promise.all([from, to].map(async (set) => { set["claude-code"].declared = await declaredBy(set["claude-code"].version); }));
  await writeFile(out, `${JSON.stringify({ from, to }, null, 2)}\n`);
  for (const [name, set] of Object.entries({ from, to })) {
    for (const program of PROGRAMS) console.log(`${name}: ${program} ${set[program].version} (${set[program].reported}), ${set[program].tools.length} tools; ${set[program].checks.map((check) => `${check.name}: ${check.ok ? "passed" : `FAILED (${check.detail})`}`).join("; ")}`);
  }
}
