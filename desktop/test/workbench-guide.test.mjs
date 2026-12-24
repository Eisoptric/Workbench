// What the assistant is told about the interface, and what it may do with it: name a known place, and nothing else.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { assistantRole, assistantRunMode, CHAT_MODES, chatModeOf } from "../src/domain/chat-mode.ts";
import { isWaitingStep, runSteps } from "../src/domain/conversation.ts";
import { isAtEnd } from "../src/domain/follow.ts";
import { shownSources } from "../src/domain/slash.ts";
import { assistantInstructions, batchName, GUIDE_PLACES, guideIn, guidePlace, HELP_REQUESTS, isWorkScreen, jobName, missedText, noticeText, quitQuestion, SCREENS, statusText, TOUR_STEPS, windowTitle, workbenchState } from "../src/domain/workbench.ts";

const presentation = fileURLToPath(new URL("../src/presentation", import.meta.url));
const sources = readdirSync(presentation, { recursive: true }).filter((name) => String(name).endsWith(".tsx")).map((name) => readFileSync(path.join(presentation, String(name)), "utf8")).join("\n");

test("every place the assistant may point at is marked in the interface", () => {
  for (const place of GUIDE_PLACES) {
    if (place.id.startsWith("rail-")) continue;
    assert.ok(sources.includes(`data-tour="${place.id}"`), `${place.id} is not marked`);
  }
  assert.ok(sources.includes("data-tour={`rail-${item}`}"));
  assert.equal(new Set(GUIDE_PLACES.map((place) => place.id)).size, GUIDE_PLACES.length);
  for (const screen of SCREENS) assert.ok(guidePlace(`rail-${screen}`));
});

test("an answer's marks become known places, once each and in order, and never reach the reader", () => {
  const { text, places } = guideIn("First freeze.\n[[workbench:show experiments-freeze]]\nThen sweep. [[workbench:show experiments-sweep]] [[workbench:show experiments-freeze]]");
  assert.deepEqual(places.map((place) => place.id), ["experiments-freeze", "experiments-sweep"]);
  assert.doesNotMatch(text, /workbench:show/);
  assert.match(text, /First freeze/);
});

test("a mark for anything else is dropped: model output cannot name a place, a script or a screen of its own", () => {
  for (const mark of ["not-a-real-place", "../../etc", "x\"]<script>", "Settings"]) {
    assert.deepEqual(guideIn(`Look. [[workbench:show ${mark}]]`).places, [], mark);
  }
  assert.deepEqual(guideIn("[[workbench:click experiments-freeze]]").places, [], "there is no such thing as a click");
  assert.deepEqual(guideIn("nothing here"), { text: "nothing here", places: [] });
});

test("a mark still arriving is not shown while the answer streams", () => {
  for (const partial of ["[", "[[", "[[wor", "[[workbench:", "[[workbench:show exper", "[[workbench:show experiments-freeze]"]) {
    assert.equal(guideIn(`Next. ${partial}`).text, "Next.", partial);
  }
  assert.equal(guideIn("A list [1] stays").text, "A list [1] stays");
});

test("the assistant is told every screen and place, and that the person does the work", () => {
  const told = assistantInstructions();
  for (const screen of SCREENS) assert.ok(told.includes(`${screen}:`), screen);
  for (const place of GUIDE_PLACES) assert.ok(told.includes(`- ${place.id}:`), place.id);
  assert.match(told, /Without computer use you cannot click/);
  assert.match(told, /you may operate the app itself/);
  assert.match(told, /Never click in the Assistant panel itself/);
  assert.match(told, /set a hypothesis's verdict, label samples and write conclusions/);
  assert.match(told, /Never overwrite a verdict or a label the person set/);
  assert.match(told, /Modes, releasing a lock, merging a task and loosening a run's sandbox are theirs/);
  assert.equal(TOUR_STEPS.filter((step) => told.includes(step.text)).length, TOUR_STEPS.length - 2, "the same words as the tour");
});

test("the state sent with a message and the names read from outside say where things stand", () => {
  assert.equal(workbenchState({ screen: "Home", project: "P" }), "Screen: Home\nProject: P");
  assert.equal(workbenchState({ screen: "Workspace", project: "P", chatMode: "manual", file: "a.py", run: { id: "r", status: "running" }, sampleId: "s" }), "Screen: Workspace\nProject: P\nThis chat's mode: manual\nOpen file: a.py\nLatest run: r, running\nSample on screen: s");
  assert.equal(windowTitle("Samples", "Pythia"), "Samples – Pythia – Workbench");
  assert.equal(windowTitle("Home", null), "Home – Workbench");
  assert.equal(statusText({ screen: "Home", project: "P", runtime: "ready" }), "Home screen, project P. Runtime ready.");
  assert.deepEqual(SCREENS.filter(isWorkScreen), ["Workspace", "Samples", "Inspect"]);
  assert.ok(HELP_REQUESTS.length >= 1);
});

test("a chat's mode says what the assistant may do, and a chat nobody has set only reads", () => {
  assert.equal(chatModeOf({}), "manual");
  assert.equal(chatModeOf({ chatMode: "pair" }), "pair");
  // Every mode goes on in the same chat, so choosing another one partway keeps the conversation.
  assert.deepEqual(CHAT_MODES.map((mode) => assistantRunMode(mode.id)), ["ask", "agent", "agent", "agent"]);
  assert.match(assistantRole("delegate_auto"), /asks nothing/);
  assert.match(assistantRole("pair", "codex"), /cannot ask/);
  assert.match(assistantRole("pair", "claude-code"), /approval/);
  for (const mode of ["delegate", "delegate_auto"]) {
    assert.match(assistantRole(mode), /on the project itself/, "it says plainly that nothing keeps this work apart");
    assert.doesNotMatch(assistantRole(mode), /each message|until you merge/i);
  }
});

test("a message says what went with it, leaving out the screen that goes with every message", () => {
  const block = (name) => `<workbench_context sources="${name}">x</workbench_context>`;
  assert.equal(shownSources(`hi${block("the screen you are on")}`), "");
  assert.equal(shownSources(`hi${block("selected research question")}${block("the screen you are on")}`), "", "the message box names the question already");
  assert.equal(shownSources(`hi${block("a.py; b.py")}${block("the screen you are on")}${block("sample s1")}`), "a.py; b.py, sample s1");
});

test("a chat keeps up only while the person is reading its end", () => {
  assert.equal(isAtEnd({ scrollTop: 600, clientHeight: 400, scrollHeight: 1000 }), true);
  assert.equal(isAtEnd({ scrollTop: 560, clientHeight: 400, scrollHeight: 1000 }), true, "a few pixels short still counts");
  assert.equal(isAtEnd({ scrollTop: 300, clientHeight: 400, scrollHeight: 1000 }), false, "scrolled up to read");
  assert.equal(isAtEnd({ scrollTop: 0, clientHeight: 400, scrollHeight: 300 }), true, "nothing to scroll");
});

test("a step waiting for an answer can be told apart, however much the turn has said", () => {
  const run = { id: "r", status: "waiting_approval", output: "A lot was said.", actions: [{ id: "a", toolId: "code", status: "completed" }, { id: "b", toolId: "code", status: "waiting_approval" }, { toolId: "code", status: "waiting_approval" }] };
  assert.deepEqual(runSteps(run).filter(isWaitingStep).map((step) => step.action.id), ["b"]);
});

test("quitting asks first only while something still works, and names only what does", () => {
  assert.equal(quitQuestion({ chats: 0, runs: 0, commands: 0 }), null);
  assert.equal(quitQuestion({ chats: 1, runs: 0, commands: 2 }), "Quit the app? These stop when it quits:\n• Chats still answering: 1\n• Background commands: 2");
  const runs = quitQuestion({ chats: 0, runs: 3, commands: 0 });
  assert.match(runs, /Experiment runs on this computer: 3/);
  assert.match(runs, /can be resumed later/);
  assert.match(quitQuestion({ chats: 0, runs: 1, commands: 0, waiting: 4 }), /goes on when the app opens again.*waiting in it: 4/);
});

test("what ended while the app was closed is told once in a few lines, and chats' turns are not part of it", () => {
  const notice = (kind, status, title) => ({ id: title, at: "", kind, status, title });
  assert.equal(missedText([]), "");
  assert.equal(missedText([notice("turn_ended", "completed", "Task: x")]), "");
  assert.equal(missedText([notice("run_ended", "interrupted", "Probe v1"), notice("turn_ended", "completed", "x")]), "While the app was closed or starting:\nAn experiment run did not complete: Probe v1");
  const many = missedText(["a", "b", "c", "d", "e"].map((title) => notice("run_ended", "completed", title))).split("\n");
  assert.deepEqual([many.length, many[1], many.at(-1)], [5, "An experiment run completed: c", "And 2 more, in Experiments."]);
});

test("a notice says what happened and to what, and does not call an unfinished queue done", () => {
  const said = (kind, status) => noticeText({ id: "n", at: "", kind, status, title: "Probe v3" });
  assert.deepEqual(said("run_ended", "completed"), { title: "An experiment run completed", body: "Probe v3" });
  assert.equal(said("run_ended", "protocol_error").title, "An experiment run did not complete");
  assert.equal(said("run_ended", "timed_out").title, "An experiment run was stopped at its time limit");
  assert.equal(noticeText({ id: "n", at: "", kind: "turn_ended", status: "completed", title: "Task: x", goesOn: { runs: 1, batches: [] } }).title, "Waiting for the runs it started");
  assert.equal(said("queue_ended", "completed").title, "The queue is done");
  assert.equal(said("queue_ended", "incomplete").title, "The queue ended before all of it completed");
  assert.equal(noticeText({ id: "n", at: "", kind: "queue_ended", status: "completed", title: "Probe v3, 4 seeds" }, (text, params) => (params ? `${text} ${JSON.stringify(params)}` : text)).body, '{version}, {count} seeds {"version":"Probe v3","count":"4"}');
  assert.deepEqual(["Probe v3, 1 seeds", "3 versions", "Probe v3", "My own name, 4 seeds"].map((title) => batchName(title)), ["Probe v3, 1 seed", "3 versions", "Probe v3", "My own name, 4 seeds"]);
  assert.deepEqual(["seed 11", "Probe v3"].map((label) => jobName(label)), ["Seed 11", "Probe v3"]);
  assert.equal(said("turn_waiting", "waiting_approval").title, "A task needs your decision");
  assert.equal(said("turn_ended", "failed").title, "A task failed");
});

test("a task whose last answer was cut off is not told as finished", () => {
  const notice = { id: "n", at: "", kind: "turn_ended", status: "completed", title: "Task: x", cutShort: "length" };
  assert.equal(noticeText(notice).title, "A task stopped before it was finished");
});
