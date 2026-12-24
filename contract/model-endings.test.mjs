// How a model's reply ended: one that was cut at its length limit or declined is not taken for a finished one, whichever
// provider it came from. All providers here are fake, on this computer.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { actedSinceAsking, agentOn, call, fakeServer, turn } from "./model-harness.mjs";
import { startRuntime } from "./runtime.mjs";

let runtime;
let folder;
const stops = [];
before(async () => {
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "workbench-contract-endings-")));
  runtime = await startRuntime({ env: { ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "" } });
});
after(async () => {
  await runtime?.stop();
  await Promise.all(stops.map((stop) => stop()));
  await rm(folder, { recursive: true, force: true });
});

/** A stand-in for a provider that gives these answers to requests with tools, one after another, and the last from then on. */
async function provider(...answers) {
  let at = 0;
  const server = await fakeServer((body, response) => {
    // A chat's title and memory are asked for without tools, and say nothing here.
    const answer = body.tools?.length ? answers[Math.min(at++, answers.length - 1)] : answers.at(-1);
    const said = typeof answer === "function" ? answer(body) : answer;
    response.writeHead(said.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(said.body ?? said));
  });
  stops.push(server.stop);
  return server;
}

/** A Chat Completions answer. */
const chat = (message, finish = "stop") => ({ id: "r", object: "chat.completion", model: "scripted", choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content: null, ...message } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
const asked = (server) => server.requests.filter((body) => body.tools?.length);

test("an answer cut at the length limit is kept, and says that it is not whole", async () => {
  const server = await provider(chat({ content: "The first half" }, "length"), chat({ content: "and the rest" }));
  const setup = await agentOn(runtime, server);
  const run = await turn(runtime, setup, "write a report");
  assert.deepEqual([run.status, run.cutShort], ["completed", "length"]);
  assert.match(run.output, /^The first half\n\nI stopped at the length limit for one reply/);
  assert.equal(asked(server)[0].max_completion_tokens, 16_000, "there is room for a long one");
  const next = await turn(runtime, setup, "continue");
  assert.deepEqual([next.output, next.cutShort], ["and the rest", undefined]);
});

test("a thought that used up the whole reply does not leave an empty answer", async () => {
  const run = await turn(runtime, await agentOn(runtime, await provider(chat({ content: "", reasoning_content: "hm, ".repeat(20) }, "length"))));
  assert.match(run.output, /^I stopped at the length limit/);
});

test("a tool call that a reply was cut in is not run, and the model is told to do it in parts", async () => {
  const whole = call("files", { action: "write", path: "whole.txt", content: "all of it" }, "call_whole");
  const half = { id: "call_half", type: "function", function: { name: "files", arguments: '{"action":"write","path":"half.txt","content":"the first' } };
  const server = await provider(chat({ tool_calls: [whole, half] }, "length"), chat({ content: "done in parts" }));
  const run = await turn(runtime, await agentOn(runtime, server, { folder }));
  assert.deepEqual(run.actions.map((action) => action.status), ["completed", "failed"]);
  assert.match(run.actions[1].reason, /length limit in the middle of this call, so the call was not run/);
  assert.equal(await readFile(path.join(folder, "whole.txt"), "utf8"), "all of it");
  assert.equal(existsSync(path.join(folder, "half.txt")), false);
  const told = asked(server)[1].messages.filter((item) => item.role === "tool");
  assert.match(told.at(-1).content, /smaller parts/);
  assert.deepEqual([run.status, run.output, run.cutShort], ["completed", "done in parts", undefined]);
});

test("a request that the model or its provider declined fails with what they say of it", async () => {
  const claude = { id: "m", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: "Half an ans" }, { type: "tool_use", id: "toolu_1", name: "files", input: { action: "write", path: "declined.txt", content: "x" } }], stop_reason: "refusal", stop_details: { type: "refusal", category: "frontier_llm", explanation: "This request was declined for a test." }, usage: { input_tokens: 1, output_tokens: 1 } };
  const gemini = { promptFeedback: { blockReason: "PROHIBITED_CONTENT" }, usageMetadata: { promptTokenCount: 1 } };
  for (const [name, answer, connection, said] of [
    ["Claude", claude, { provider: "claude", secret: "made-up-value" }, /It says: This request was declined for a test\./],
    ["an OpenAI-compatible server", chat({ refusal: "I can't help with that." }), {}, /It says: I can't help with that\./],
    ["a filter", chat({ content: "Half" }, "content_filter"), {}, /or its provider did\. The same model/],
    ["Gemini", gemini, { provider: "gemini", secret: "made-up-value" }, /or its provider did\. The same model/],
  ]) {
    const run = await turn(runtime, await agentOn(runtime, await provider(answer), { folder, connection }));
    assert.deepEqual([run.status, run.cutShort, run.output], ["failed", "declined", ""], name);
    assert.match(run.error, /^Scripted declined this request/, name);
    assert.match(run.error, said, name);
  }
  assert.equal(existsSync(path.join(folder, "declined.txt")), false, "none of its calls were run");
});

test("other providers' words for a reply that was cut are understood too", async () => {
  const claude = { id: "m", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: "Half" }], stop_reason: "max_tokens", usage: { input_tokens: 1, output_tokens: 1 } };
  const gemini = { candidates: [{ content: { parts: [{ text: "Half" }] }, finishReason: "MAX_TOKENS" }], usageMetadata: { promptTokenCount: 1 } };
  for (const [answer, provided] of [[claude, "claude"], [gemini, "gemini"], [chat({ content: "Half" }, "length"), "deepseek"]]) {
    const run = await turn(runtime, await agentOn(runtime, await provider(answer), { connection: { provider: provided, secret: "made-up-value" } }));
    assert.deepEqual([run.cutShort, run.output.split("\n")[0]], ["length", "Half"], provided);
  }
});

test("a model that does not give long replies is asked for a shorter one, and then at once", async () => {
  const server = await provider((body) => (body.max_completion_tokens > 4096
    ? { status: 400, body: { error: { message: `max_completion_tokens is too large: ${body.max_completion_tokens}. This model supports at most 4096 completion tokens.` } } }
    : chat({ content: "short" })));
  const setup = await agentOn(runtime, server);
  assert.equal((await turn(runtime, setup)).output, "short");
  assert.equal((await turn(runtime, setup, "again")).output, "short");
  assert.deepEqual(asked(server).map((body) => body.max_completion_tokens), [16_000, 4096, 4096]);
});

test("a turn that used up its tool steps says so in the same way", async () => {
  const server = await provider((body) => (body.tools?.length ? chat({ tool_calls: [call("files", { action: "list", path: "." }, `call_${Math.random()}`)] }, "tool_calls") : chat({ content: "x" })));
  const run = await turn(runtime, await agentOn(runtime, server, { folder }));
  assert.deepEqual([run.status, run.cutShort], ["completed", "steps"]);
  assert.match(run.output, /^I stopped after \d+ tool steps/);
  assert.equal(actedSinceAsking(asked(server).at(-1).messages), true);
});

test("a reply that the provider broke off says so, one with an error in it fails, and so does an empty one", async () => {
  const gemini = { candidates: [{ content: { parts: [] }, finishReason: "MALFORMED_FUNCTION_CALL" }], usageMetadata: { promptTokenCount: 1 } };
  for (const [answer, provided] of [[chat({ content: "Half" }, "insufficient_system_resource"), "deepseek"], [gemini, "gemini"]]) {
    const run = await turn(runtime, await agentOn(runtime, await provider(answer), { connection: { provider: provided, secret: "made-up-value" } }));
    assert.deepEqual([run.status, run.cutShort], ["completed", "interrupted"], provided);
    assert.match(run.output, /provider ended this reply early/);
  }
  const failed = await turn(runtime, await agentOn(runtime, await provider({ error: { message: "upstream is down" } })));
  assert.deepEqual([failed.status, failed.error], ["failed", "upstream is down"]);
  const empty = await turn(runtime, await agentOn(runtime, await provider(chat({ content: "" }))));
  assert.match(empty.error, /without an answer/);
});

test("a declined message does not go along with the next one", async () => {
  const server = await provider(chat({ content: "" }, "content_filter"), chat({ content: "Four." }));
  const setup = await agentOn(runtime, server);
  assert.equal((await turn(runtime, setup, "the objected one")).cutShort, "declined");
  assert.equal((await turn(runtime, setup, "2 + 2?")).output, "Four.");
  assert.doesNotMatch(JSON.stringify(asked(server).at(-1).messages), /the objected one/);
});

test("a limit on what an account may use at once is met with a shorter reply, without holding it against the model", async () => {
  const server = await provider((body) => (body.max_completion_tokens > 4096
    ? { status: 413, body: { error: { message: "Request too large: tokens per minute limit 12000, requested 20000" } } }
    : chat({ content: "short" })));
  const setup = await agentOn(runtime, server);
  assert.equal((await turn(runtime, setup)).output, "short");
  await turn(runtime, setup);
  assert.deepEqual(asked(server).map((body) => body.max_completion_tokens), [16_000, 4096, 16_000, 4096]);
});
