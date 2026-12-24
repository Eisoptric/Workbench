// Responsive split geometry and the task and sample lists, with no browser or live project.
import { test } from "node:test";
import assert from "node:assert/strict";
import { paneLimits } from "../src/domain/panes.ts";
import { filterTasks, sampleIndex } from "../src/domain/research-lists.ts";
import { TASK_PREFIX } from "../src/domain/chats.ts";

test("nested splits constrain a saved size to their own pane, then restore it on a wider monitor", () => {
  const narrow = paneLimits("assistant", 900, 260, 610);
  assert.equal(narrow.size, 326);
  const content = 900 - narrow.size;
  assert.equal(content - paneLimits("files", content, 140, 800).size, 380);
  assert.equal(content - paneLimits("samples", content, 180, 800).size, 380);
  assert.equal(paneLimits("assistant", 1560, 260, 610).size, 610);
});

test("compact layout keeps the editor, results and task conversation usable", () => {
  assert.equal(paneLimits("tasks", 728, 220, 520).size, 308);
  assert.equal(paneLimits("files", 728, 140, 210).size, 210);
  assert.equal(paneLimits("lower", 380, 100, 520).size, 232);
  for (const width of [0, 90, 320, 800, 1440]) {
    const { min, size, max } = paneLimits("samples", width, 180, 50);
    assert.ok(0 <= min && min <= size && size <= max && max <= width);
  }
});

test("task search matches title and branch in either order, including closed tasks", () => {
  const tasks = [
    { title: TASK_PREFIX + "Compare results", worktree: { branch: "eval/atlas" } },
    { title: TASK_PREFIX + "Compare baseline" },
    { title: TASK_PREFIX + "整理資料集", worktree: { branch: "data" } },
  ];
  assert.deepEqual(filterTasks(tasks, " ATLAS   compare ", TASK_PREFIX), [tasks[0]]);
  assert.deepEqual(filterTasks(tasks, "compare", TASK_PREFIX), tasks.slice(0, 2));
  assert.deepEqual(filterTasks(tasks, "資料", TASK_PREFIX), [tasks[2]]);
  assert.deepEqual(filterTasks(tasks, "Task:", TASK_PREFIX), []);
  assert.deepEqual(filterTasks(tasks, "", TASK_PREFIX), tasks);
});

test("review list preserves first occurrence and combines labels and errors across models and trials", () => {
  const lines = [
    { sampleId: "b", modelId: "one", error: {} },
    { sampleId: "a" },
    { sampleId: "b", modelId: "two", trial: 2, error: {} },
    { sampleId: "b", modelId: "three" },
  ];
  const labels = { labels: { x: { sampleId: "b" }, y: { sampleId: "b" }, z: { sampleId: "not loaded" } } };
  assert.deepEqual(sampleIndex(lines, labels), [
    { sampleId: "b", errors: 2, labeled: 2 }, { sampleId: "a", errors: 0, labeled: 0 },
  ]);
  assert.deepEqual(sampleIndex([], null), []);
});

test("the sample index reads each label once regardless of how many IDs are listed", () => {
  let reads = 0;
  const samples = Array.from({ length: 5000 }, (_, index) => ({ sampleId: String(index) }));
  const labels = samples.map(({ sampleId }) => ({ get sampleId() { reads++; return sampleId; } }));
  assert.equal(sampleIndex(samples, { labels }).length, samples.length);
  assert.equal(reads, labels.length);
});
