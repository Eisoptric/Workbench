import assert from "node:assert/strict";
import { test } from "node:test";
import { homeRecords, afterSubmission } from "../src/application/home-records.ts";
import { commandKey } from "../src/domain/command-keys.ts";

test("a slow save leaves the next question or hypothesis in the input", () => {
  assert.equal(afterSubmission("a", "a"), "");
  assert.equal(afterSubmission("ab", "a"), "ab");
  assert.equal(afterSubmission("b", "a"), "b");
});

test("Home requests the seven independent lists together and keeps working without review data", async () => {
  const names = ["questions", "hypotheses", "runs", "findings", "events", "experiments", "environment"];
  const pending = Promise.withResolvers();
  const calls = [];
  const service = Object.fromEntries(names.map((name) => [name, async () => {
    calls.push(name);
    await pending.promise;
    if (name === "environment") throw new Error("offline");
    if (name === "runs") return { items: [{ id: "done", status: "completed" }, { id: "live", status: "running" }, { id: "paper", status: "completed", build: "paper" }] };
    return { items: [{ id: name }] };
  }]));
  service.summary = async (_, id) => { calls.push(id); throw new Error("summary unavailable"); };
  service.labels = async (_, id) => { calls.push(id); return null; };
  const result = homeRecords(service, "fixture");
  assert.deepEqual(calls, names);
  pending.resolve();
  const home = await result;
  assert.deepEqual(calls.slice(-2), ["done", "done"]);
  assert.equal(home.lastWithResults.id, "done", "a paper that was compiled is no result");
  assert.deepEqual(home.runs.map((run) => run.id), ["done", "live"]);
  assert.equal(home.review, null);
  assert.equal(home.environment, null);
  assert.equal(home.questions[0].id, "questions");
  service.questions = async () => { throw new Error("unreadable"); };
  await assert.rejects(homeRecords(service, "fixture"), /unreadable/);
});

test("palette navigation stays in range and leaves composition keys to the IME", () => {
  for (const key of ["Enter", "ArrowDown", "ArrowUp"]) {
    assert.equal(commandKey({ key, isComposing: true }, 1, 4), null);
    assert.equal(commandKey({ key, keyCode: 229 }, 1, 4), null);
    assert.equal(commandKey({ key }, 0, 0), null);
  }
  assert.equal(commandKey({ key: "ArrowDown" }, 2, 3), 2);
  assert.equal(commandKey({ key: "ArrowUp" }, 0, 3), 0);
  assert.equal(commandKey({ key: "Enter" }, 1, 3), "choose");
});
