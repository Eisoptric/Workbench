// Deliberately finish requests out of order, with no real runtime or user data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatUpdates } from "../src/application/chat-updates.ts";
import { LiveService } from "../src/application/live.ts";
import { coalesce, delayedWrite, pollWithStatus } from "../src/application/refresh.ts";
import { SamplePages } from "../src/application/sample-pages.ts";
import { TrainingSeries } from "../src/domain/training-series.ts";
import { afterWrite, canReload, restoreBuffer } from "../src/domain/workspace-files.ts";

test("typing while saving keeps the new draft against the revision just written", () => {
  assert.deepEqual(afterWrite("a.py", "A", "AB", "2", 100), {
    dirty: true, draft: { file: "a.py", content: "AB", revision: "2" },
  });
  assert.deepEqual(afterWrite("a.py", "A", "A", "2", 100), { dirty: false, draft: undefined });
  assert.deepEqual(afterWrite("a.py", "A", "ABC", "2", 2), { dirty: true, draft: undefined });
});

test("a late source read cannot replace typing, another tab, a reopened file or a save", () => {
  const open = { path: "a", revision: "1", generation: 1 };
  assert.ok(canReload(open, { open, dirty: false }));
  assert.ok(!canReload(open, { open, dirty: true }));
  for (const other of [null, { ...open, path: "b" }, { ...open, generation: 2 }, { ...open, revision: "2" }]) {
    assert.ok(!canReload(open, { open: other, dirty: false }));
  }
});

test("session writes batch typing and flush exactly once on navigation", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let writes = 0;
  const buffer = delayedWrite(() => writes++);
  for (let i = 0; i < 100; i++) buffer.schedule();
  assert.equal(writes, 0);
  context.mock.timers.tick(250);
  assert.equal(writes, 1);
  buffer.schedule();
  buffer.flush();
  buffer.flush();
  context.mock.timers.tick(500);
  assert.equal(writes, 2);
});

test("one stream per active chat run, retired on a new run or chat", () => {
  const visit = new ChatUpdates();
  const signals = [];
  const listen = (_id, signal) => {
    signals.push(signal);
    return new Promise(() => {});
  };
  visit.watch("first", listen);
  visit.watch("first", listen);
  assert.equal(signals.length, 1);
  visit.watch("second", listen);
  assert.ok(signals[0].aborted);
  assert.ok(!signals[1].aborted);
  visit.close();
  assert.ok(signals[1].aborted);
});

test("stale chat snapshots cannot replace a stream update or cross visits", async () => {
  const visit = new ChatUpdates();
  const seen = [];
  for (const invalidate of [() => visit.changed(), () => visit.close()]) {
    const response = Promise.withResolvers();
    const read = visit.pull(() => response.promise, (items) => seen.push(...items));
    invalidate();
    response.resolve(["old"]);
    await read;
  }
  await visit.pull(async () => ["latest"], (items) => seen.push(...items));
  assert.deepEqual(seen, ["latest"]);
});

test("a burst during a read queues one follow-up, even when the first read fails", async () => {
  const first = Promise.withResolvers();
  let reads = 0;
  const refresh = coalesce(async () => {
    if (++reads === 1) await first.promise;
  });
  const pending = refresh();
  await Promise.resolve();
  for (let i = 0; i < 100; i++) assert.equal(refresh(), pending);
  assert.equal(reads, 1);
  first.reject(new Error("offline"));
  await pending;
  assert.equal(reads, 2);
  await refresh();
  assert.equal(reads, 3);
});

test("backup polling slows on connection, accelerates on disconnect and stops on close", (context) => {
  context.mock.timers.enable({ apis: ["setInterval"] });
  let status;
  let reads = 0;
  const stop = pollWithStatus({ onStatus(callback) {
    status = callback;
    callback(true);
    return () => { status = null; };
  } }, () => reads++, 15000);
  context.mock.timers.tick(14999);
  assert.equal(reads, 0);
  context.mock.timers.tick(1);
  assert.equal(reads, 1);
  status(false);
  context.mock.timers.tick(2000);
  assert.equal(reads, 2);
  stop();
  context.mock.timers.tick(30000);
  assert.equal(status, null);
  assert.equal(reads, 2);
});

test("collection filters handle bursts, legacy events, unknown writes and reconnects", () => {
  let send;
  const live = new LiveService({ stream(_path, receive) {
    send = receive;
    return new Promise(() => {});
  } });
  const seen = [];
  const stop = live.onResearchChange(() => seen.push("runs"), "runs");
  live.onResearchChange(() => seen.push("models"), "models");
  send("ready", {});
  send("research", { collections: ["questions", "runs"] });
  assert.deepEqual(seen, ["runs"]);
  send("research", { collections: ["*"] });
  send("research", {});
  stop();
  send("ready", {});
  assert.deepEqual(seen, ["runs", "runs", "models", "runs", "models", "models"]);
});

test("refresh keeps earlier pages, shares double clicks and replaces only the growing tail", async () => {
  const pages = new SamplePages();
  const calls = [];
  const load = async (cursor) => {
    calls.push(cursor);
    if (!cursor) return { items: [{ offset: 0 }], next: 137 };
    return { items: calls.length === 2 ? [{ offset: 137 }] : [{ offset: 137 }, { offset: 289 }], next: null };
  };
  await pages.read(load);
  const first = pages.items[0];
  await pages.read(load);
  await Promise.all([pages.read(load, true), pages.read(load, true)]);
  await pages.read(load);
  assert.deepEqual(calls, [0, 137, 137]);
  assert.equal(pages.items[0], first);
  assert.deepEqual(pages.items.map((item) => item.offset), [0, 137, 289]);
});

test("ending during a slow live read drains more than ten pages without gaps or duplicates", async () => {
  const series = new TrainingSeries();
  const gate = Promise.withResolvers();
  const calls = [];
  const load = async (cursor) => {
    calls.push(cursor);
    if (!cursor) await gate.promise;
    return { items: [{ step: cursor, values: { loss: cursor } }], end: cursor + 1, next: cursor === 24 ? null : cursor + 1 };
  };
  const live = series.read(load, "live", () => true);
  const final = series.read(load, "finish", () => true);
  assert.deepEqual(calls, [0]);
  gate.resolve();
  await Promise.all([live, final]);
  assert.deepEqual(calls, Array.from({ length: 25 }, (_, i) => i));
  assert.equal(series.count, 25);
  assert.equal(series.next, null);
});

test("an ended run opens one page at a time and an abandoned page never publishes", async () => {
  const series = new TrainingSeries();
  const load = async (cursor) => ({ items: [{ step: cursor, values: { x: 1 } }], end: cursor + 13, next: cursor + 13 });
  await series.read(load, "page", () => true);
  assert.equal(series.next, 13);
  let active = true;
  const reading = series.read(load, "page", () => active);
  active = false;
  await reading;
  assert.equal(series.count, 1);
  assert.equal(series.next, 13);
});

test("100,000 steps keep spikes, endpoints and sparse metrics in bounded source order", async () => {
  const series = new TrainingSeries();
  await series.read(async (cursor) => {
    const items = Array.from({ length: 200 }, (_, index) => {
      const step = cursor + index;
      return { step, values: { loss: step === 9001 ? 42 : step === 9002 ? -3 : 1, ...(step % 10000 ? {} : { rare: step }) } };
    });
    return { items, end: cursor + 200, next: cursor === 99800 ? null : cursor + 200 };
  }, "finish", () => true);
  const curve = series.metrics.get("loss");
  const points = curve.points();
  assert.equal(series.count, 100000);
  assert.ok(points.length <= 2000);
  assert.equal(points[0].step, 0);
  assert.equal(points.at(-1).step, 99999);
  assert.ok(points.every((point, i) => !i || point.step > points[i - 1].step));
  assert.equal(Math.min(...points.map((p) => p.value)), -3);
  assert.equal(Math.max(...points.map((p) => p.value)), 42);
  assert.equal(series.metrics.get("rare").points().length, 10);
});

test("a draft from an inactive tab survives an external edit and offers conflict resolution", () => {
  const disk = { revision: "2", content: "theirs" };
  const draft = { revision: "1", content: "mine" };
  assert.deepEqual(restoreBuffer(disk, draft), { initial: "mine", dirty: true, conflict: true, revision: "1" });
  assert.deepEqual(restoreBuffer(disk), { initial: "theirs", dirty: false, conflict: false, revision: "2" });
  assert.deepEqual(restoreBuffer(disk, { ...draft, content: "theirs" }), restoreBuffer(disk));
});

test("a final metric read after a failed poll resumes from the last complete line", async () => {
  const series = new TrainingSeries();
  const gate = Promise.withResolvers();
  const poll = series.read(async (cursor) => cursor === 0
    ? { items: [{ step: 1, values: { loss: 2 } }], next: 12, end: 12 }
    : gate.promise, "live", () => true);
  await Promise.resolve();
  const finish = series.read(async (cursor) => {
    assert.equal(cursor, 12);
    return { items: [{ step: 2, values: { loss: 1 } }], next: null, end: 27 };
  }, "finish", () => true);
  gate.reject(new Error("disconnected"));
  await assert.rejects(poll, /disconnected/);
  await finish;
  assert.deepEqual(series.metrics.get("loss").points().map((point) => point.step), [1, 2]);
});
