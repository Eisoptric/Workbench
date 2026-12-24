// How a notebook is read, edited and written back, and how its outputs are shown. Running one is in contract/notebooks.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addCell, applyKernelEvent, clearAllOutputs, clearedNotebook, comeBack, withKeysOf, deleteCell, editCell, followFrom, hearKernelEvent, isNotebookPath, kernelStateLabel, mergeNotebooks, moveCell, newestOutputs, newestSince, nextKernelStatus, notebookLanguage, outputView, parseNotebook, plainText, readAt, runnableCells, serializeNotebook, shownCell } from "../src/domain/notebook.ts";

const STORED = {
  cells: [
    { cell_type: "markdown", id: "intro", metadata: { tags: ["a"] }, source: ["# Title\n", "text"] },
    { cell_type: "code", execution_count: 2, id: "run", metadata: { scrolled: true }, outputs: [{ name: "stdout", output_type: "stream", text: ["one\n", "two\n"] }], source: "print('hi')\nprint('there')" },
    { cell_type: "raw", id: "plain", metadata: {}, source: [] },
    { cell_type: "future", id: "later", metadata: {}, whatever: { nested: [1, 2] } },
  ],
  metadata: { kernelspec: { display_name: "Python 3", language: "python", name: "python3" }, custom: { keep: true } },
  nbformat: 4,
  nbformat_minor: 5,
  extra: "kept",
};
/** A file as nbformat writes one: indent 1, a line end at the end. */
const FILE = `${JSON.stringify(STORED, null, 1)}\n`;
const read = (text = FILE) => {
  const reading = parseNotebook(text);
  assert.ok("notebook" in reading, reading.problem);
  return reading.notebook;
};

test("a notebook is read as its cells, and what is not understood stays", () => {
  const notebook = read();
  assert.deepEqual(notebook.cells.map((cell) => [cell.key, cell.kind]), [["intro", "markdown"], ["run", "code"], ["plain", "raw"], ["later", "other"]]);
  assert.equal(notebook.cells[0].source, "# Title\ntext");
  assert.equal(notebook.cells[1].source, "print('hi')\nprint('there')");
  assert.equal(notebook.cells[1].executionCount, 2);
  assert.equal(notebook.cells[1].outputs.length, 1);
  assert.equal(notebook.cells[2].source, "");
});

test("a notebook with nothing changed saves as the same bytes, whatever its layout", () => {
  const odd = '{"nbformat":4, "nbformat_minor":4,\n\n\t"metadata": {"pi": 3.10, "big": 12345678901234567890, "é": "\\u00e9"} ,"cells": [ {"cell_type":"code","source":"x","outputs":[],"metadata":{},"execution_count":1.0}\n,\n  {"cell_type":"markdown", "source":[],"metadata":{}} ]}  ';
  for (const text of [FILE, JSON.stringify(STORED), odd, '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}']) {
    assert.equal(serializeNotebook(read(text)), text);
  }
});

test("editing a cell changes only that cell's bytes", () => {
  const before = read();
  const edited = editCell(before, "run", "x = 1\ny = 2\n");
  const text = serializeNotebook(edited);
  const expected = structuredClone(STORED);
  expected.cells[1].source = "x = 1\ny = 2\n";
  // The cell's source was one string in the file, and stays one.
  assert.equal(text, `${JSON.stringify(expected, null, 1)}\n`);
  const reread = read(text);
  assert.equal(reread.cells[1].source, "x = 1\ny = 2\n");
});

test("a source stored as lines stays lines, each with its line end", () => {
  const edited = editCell(read(), "intro", "first\nsecond\n\nlast");
  assert.deepEqual(JSON.parse(serializeNotebook(edited)).cells[0].source, ["first\n", "second\n", "\n", "last"]);
  assert.deepEqual(JSON.parse(serializeNotebook(editCell(read(), "intro", ""))).cells[0].source, []);
});

test("a number the JSON reader cannot keep survives in the cells and fields that did not change", () => {
  const text = '{\n "cells": [\n  {"cell_type": "code", "metadata": {"ratio": 1.0}, "source": "a", "outputs": [], "execution_count": null},\n  {"cell_type": "code", "metadata": {}, "source": "b", "outputs": [], "execution_count": null}\n ],\n "metadata": {"ratio": 2.50},\n "nbformat": 4,\n "nbformat_minor": 4\n}\n';
  const notebook = read(text);
  const saved = serializeNotebook(editCell(notebook, notebook.cells[1].key, "changed"));
  assert.ok(saved.includes('"ratio": 1.0'));
  assert.ok(saved.includes('"ratio": 2.50'));
  assert.ok(saved.includes('"changed"'));
  assert.equal(saved.split("\n")[2], text.split("\n")[2]);
});

test("the same source written back is not a change", () => {
  const notebook = read();
  assert.equal(serializeNotebook(editCell(notebook, "run", notebook.cells[1].source)), FILE);
});

test("cells are added, moved and deleted, and the file stays a valid notebook", () => {
  let notebook = read();
  const made = addCell(notebook, "code", "intro", () => "new-id");
  notebook = made.notebook;
  assert.equal(made.key, "new-id");
  assert.deepEqual(notebook.cells.map((cell) => cell.key), ["intro", "new-id", "run", "plain", "later"]);
  notebook = editCell(notebook, "new-id", "a = 1\n");
  let parsed = JSON.parse(serializeNotebook(notebook));
  assert.deepEqual(parsed.cells[1], { cell_type: "code", execution_count: null, id: "new-id", metadata: {}, outputs: [], source: ["a = 1\n"] });
  assert.deepEqual(parsed.cells[3].whatever, undefined);
  assert.deepEqual(parsed.cells[4].whatever, { nested: [1, 2] });
  assert.equal(parsed.extra, "kept");
  assert.deepEqual(parsed.metadata.custom, { keep: true });

  notebook = moveCell(notebook, "new-id", 1);
  notebook = moveCell(notebook, "intro", -1);
  notebook = moveCell(notebook, "later", 5);
  assert.deepEqual(notebook.cells.map((cell) => cell.key), ["intro", "run", "new-id", "plain", "later"]);
  notebook = deleteCell(notebook, "plain");
  parsed = JSON.parse(serializeNotebook(notebook));
  assert.deepEqual(parsed.cells.map((cell) => cell.id), ["intro", "run", "new-id", "later"]);

  const first = addCell(read(), "markdown", null, () => "top").notebook;
  assert.equal(first.cells[0].key, "top");
  assert.deepEqual(JSON.parse(serializeNotebook(first)).cells[0], { cell_type: "markdown", id: "top", metadata: {}, source: [] });
});

test("moving a cell away and back saves the same bytes", () => {
  const notebook = read();
  assert.equal(serializeNotebook(moveCell(moveCell(notebook, "run", 1), "run", -1)), FILE);
});

test("a new cell matches the file's indentation and depth", () => {
  const made = addCell(read(), "code", "later", () => "new-id").notebook;
  const text = serializeNotebook(made);
  assert.ok(text.includes('\n  {\n   "cell_type": "code",\n   "execution_count": null,\n   "id": "new-id",'));
  const two = `${JSON.stringify(STORED, null, 2)}\n`;
  assert.equal(serializeNotebook(editCell(read(two), "run", "changed")).startsWith("{\n  \"cells\": [\n    {"), true);
  assert.ok(serializeNotebook(addCell(read(two), "code", "later", () => "x").notebook).includes('\n    {\n      "cell_type": "code",'));
});

test("an empty notebook takes its first cell, and a last deleted cell leaves an empty list", () => {
  const empty = `${JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1)}\n`;
  const one = addCell(read(empty), "code", null, () => "first").notebook;
  const text = serializeNotebook(one);
  assert.equal(JSON.parse(text).cells[0].id, "first");
  assert.equal(text, `${JSON.stringify({ cells: [JSON.parse(text).cells[0]], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1)}\n`);
  assert.deepEqual(JSON.parse(serializeNotebook(deleteCell(one, "first"))).cells, []);
  const single = `${JSON.stringify({ cells: [{ cell_type: "raw", metadata: {}, source: [] }], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1)}\n`;
  const notebook = read(single);
  assert.deepEqual(JSON.parse(serializeNotebook(deleteCell(notebook, notebook.cells[0].key))).cells, []);
});

test("before cell ids, a new cell gets none, and every cell still has a key of its own", () => {
  const old = { cells: [{ cell_type: "code", metadata: {}, source: "a", outputs: [], execution_count: null }, { cell_type: "code", metadata: {}, source: "b", outputs: [], execution_count: null }], metadata: {}, nbformat: 4, nbformat_minor: 4 };
  const notebook = read(JSON.stringify(old));
  assert.equal(new Set(notebook.cells.map((cell) => cell.key)).size, 2);
  const made = addCell(notebook, "code", null);
  assert.equal(new Set(made.notebook.cells.map((cell) => cell.key)).size, 3);
  assert.equal(JSON.parse(serializeNotebook(made.notebook)).cells[0].id, undefined);
});

test("cells sharing an id keep keys of their own", () => {
  const same = { cells: [{ cell_type: "raw", id: "same", metadata: {}, source: [] }, { cell_type: "raw", id: "same", metadata: {}, source: [] }], metadata: {}, nbformat: 4, nbformat_minor: 5 };
  assert.equal(new Set(read(JSON.stringify(same)).cells.map((cell) => cell.key)).size, 2);
});

test("a cell with a source it cannot read is kept as it is, and not edited", () => {
  const text = JSON.stringify({ cells: [{ cell_type: "code", metadata: {}, source: 7, outputs: [], execution_count: null }, 5], metadata: {}, nbformat: 4, nbformat_minor: 4 });
  const notebook = read(text);
  assert.deepEqual(notebook.cells.map((cell) => cell.kind), ["other", "other"]);
  assert.deepEqual(runnableCells(notebook), []);
  const added = addCell(notebook, "code", null, () => "x");
  const parsed = JSON.parse(serializeNotebook(added.notebook));
  assert.equal(parsed.cells[1].source, 7);
  assert.equal(parsed.cells[2], 5);
});

test("what is not nbformat 4 says why, so it opens as text instead", () => {
  assert.match(parseNotebook("not json").problem, /not JSON/);
  assert.match(parseNotebook("").problem, /not JSON/);
  assert.match(parseNotebook("[]").problem, /not a JSON object/);
  assert.match(parseNotebook(JSON.stringify({ nbformat: 3, worksheets: [] })).problem, /nbformat 3/);
  assert.match(parseNotebook(JSON.stringify({ nbformat: 4 })).problem, /no list of cells/);
});

test("the cells a repeated key means are the ones found, and strings in the way do not confuse it", () => {
  const text = '{"cells": [{"cell_type": "raw", "source": "old", "metadata": {}}], "cells": [{"cell_type": "raw", "source": "new ] } \\" {", "metadata": {}}], "metadata": {"cells": []}, "nbformat": 4, "nbformat_minor": 4}';
  const notebook = read(text);
  assert.equal(notebook.cells[0].source, 'new ] } " {');
  const edited = serializeNotebook(editCell(notebook, notebook.cells[0].key, "changed"));
  assert.equal(JSON.parse(edited).cells[0].source, "changed");
});

test("a run replaces a cell's outputs, joins its streams and stores its count", () => {
  let state = { notebook: read(), clears: new Set() };
  const apply = (event) => { state = applyKernelEvent(state.notebook, state.clears, event); };
  apply({ type: "started", seq: 1, cell: "run" });
  assert.deepEqual(state.notebook.cells[1].outputs, []);
  assert.equal(state.notebook.cells[1].executionCount, null);
  apply({ type: "output", seq: 2, cell: "run", output: { output_type: "stream", name: "stdout", text: "a" } });
  apply({ type: "output", seq: 3, cell: "run", output: { output_type: "stream", name: "stdout", text: "b" } });
  apply({ type: "output", seq: 4, cell: "run", output: { output_type: "stream", name: "stderr", text: "c" } });
  apply({ type: "output", seq: 5, cell: "run", output: { output_type: "display_data", data: { "text/plain": "d" }, metadata: {} } });
  apply({ type: "finished", seq: 6, cell: "run", status: "ok", count: 7 });
  const parsed = JSON.parse(serializeNotebook(state.notebook));
  assert.equal(parsed.cells[1].execution_count, 7);
  assert.deepEqual(parsed.cells[1].outputs.map((output) => output.text ?? output.data["text/plain"]), ["ab", "c", "d"]);
  assert.deepEqual(parsed.cells[1].metadata, { scrolled: true });
  assert.equal(parsed.cells[1].id, "run");
  // Another cell's bytes are untouched.
  assert.ok(serializeNotebook(state.notebook).includes(JSON.stringify(STORED.cells[0], null, 1).replaceAll("\n", "\n  ")));
});

test("a cleared output goes at once, or with the next output when it asks to wait", () => {
  let state = { notebook: read(), clears: new Set() };
  const apply = (event) => { state = applyKernelEvent(state.notebook, state.clears, event); };
  const output = (text) => ({ type: "output", seq: 1, cell: "run", output: { output_type: "stream", name: "stdout", text } });
  apply({ type: "started", seq: 1, cell: "run" });
  apply(output("a"));
  apply({ type: "clear", seq: 2, cell: "run", wait: true });
  assert.equal(state.notebook.cells[1].outputs.length, 1);
  apply(output("b"));
  assert.equal(state.notebook.cells[1].outputs[0].text, "b");
  apply({ type: "clear", seq: 3, cell: "run", wait: false });
  assert.deepEqual(state.notebook.cells[1].outputs, []);
});

test("an event for a cell no longer there changes nothing", () => {
  const notebook = read();
  const next = applyKernelEvent(notebook, new Set(), { type: "output", seq: 1, cell: "gone", output: {} });
  assert.equal(next.notebook, notebook);
  assert.equal(serializeNotebook(next.notebook), FILE);
});

test("a run that ended without a count leaves the outputs it made", () => {
  let state = { notebook: read(), clears: new Set() };
  const apply = (event) => { state = applyKernelEvent(state.notebook, state.clears, event); };
  apply({ type: "started", seq: 1, cell: "run" });
  apply({ type: "output", seq: 2, cell: "run", output: { output_type: "stream", name: "stdout", text: "a" } });
  apply({ type: "finished", seq: 3, cell: "run", status: "aborted", count: null });
  assert.equal(state.notebook.cells[1].outputs.length, 1);
});

test("a cell skipped keeps the outputs it had", () => {
  const notebook = read();
  const next = applyKernelEvent(notebook, new Set(), { type: "finished", seq: 1, cell: "run", status: "skipped", count: null });
  assert.equal(serializeNotebook(next.notebook), FILE);
});

test("clearing outputs leaves cells that have none as they were", () => {
  const notebook = clearAllOutputs(read());
  const parsed = JSON.parse(serializeNotebook(notebook));
  assert.deepEqual(parsed.cells[1].outputs, []);
  assert.equal(parsed.cells[1].execution_count, null);
  assert.equal(notebook.cells[0].text !== null, true);
  const clean = read(serializeNotebook(notebook));
  assert.equal(serializeNotebook(clearAllOutputs(clean)), serializeNotebook(clean));
});

test("HTML and SVG are never shown as what they are: a PNG, then text", () => {
  const data = (fields) => ({ output_type: "display_data", data: fields, metadata: {} });
  assert.deepEqual(outputView(data({ "text/html": "<b onclick='x()'>hi</b>", "text/plain": "a frame" })), { kind: "text", text: "a frame", failure: false });
  assert.deepEqual(outputView(data({ "text/html": ["<script>", "x()</script>"] })), { kind: "text", text: "<script>x()</script>", failure: false });
  assert.deepEqual(outputView(data({ "image/svg+xml": "<svg onload='x()'/>" })), { kind: "text", text: "<svg onload='x()'/>", failure: false });
  const image = outputView(data({ "image/png": "iVBORw0KGgo=\n", "text/plain": "<Figure>" }));
  assert.deepEqual(image, { kind: "image", source: "data:image/png;base64,iVBORw0KGgo=", description: "<Figure>" });
  assert.equal(outputView(data({ "image/png": '"><script>' })).kind, "note");
  assert.equal(outputView(data({})).kind, "note");
  assert.deepEqual(outputView(data({ "application/json": { a: 1 } })), { kind: "text", text: '{\n  "a": 1\n}', failure: false });
  assert.deepEqual(outputView({ output_type: "execute_result", data: { "text/plain": "42" }, metadata: {}, execution_count: 1 }), { kind: "text", text: "42", failure: false });
});

test("streams, errors and notes are shown plainly, and what is not understood says so", () => {
  assert.deepEqual(outputView({ output_type: "stream", name: "stdout", text: ["a\n", "b"] }), { kind: "text", text: "a\nb", failure: false });
  assert.equal(outputView({ output_type: "stream", name: "stderr", text: "x" }).failure, true);
  assert.deepEqual(outputView({ output_type: "error", ename: "ValueError", evalue: "boom", traceback: ["\u001b[0;31mValueError\u001b[0m", "line"] }), { kind: "error", title: "ValueError: boom", traceback: "ValueError\nline" });
  assert.deepEqual(outputView({ output_type: "display_data", data: { "text/plain": "left out" }, metadata: { workbench: { truncated: true } } }), { kind: "note", text: "left out" });
  assert.equal(outputView({ output_type: "future" }).kind, "note");
  assert.equal(outputView(5).kind, "note");
});

test("text reads as a terminal would leave it", () => {
  assert.equal(plainText("\u001b[1;32mok\u001b[0m"), "ok");
  assert.equal(plainText("10%\r50%\r100%\nnext\r\n"), "100%\nnext\n");
});

test("only code cells with something in them run", () => {
  let notebook = read();
  notebook = editCell(addCell(notebook, "code", "run", () => "blank").notebook, "blank", "   \n");
  assert.deepEqual(runnableCells(notebook), [{ cell: "run", code: "print('hi')\nprint('there')" }]);
});

test("a notebook's language is what it says, else Python", () => {
  assert.equal(notebookLanguage(read()), "python");
  const language = (metadata) => notebookLanguage(read(JSON.stringify({ cells: [], metadata, nbformat: 4, nbformat_minor: 5 })));
  assert.equal(language({}), "python");
  assert.equal(language({ kernelspec: { language: "R" } }), "r");
  assert.equal(language({ language_info: { name: "julia" } }), "julia");
});

test("the kernel's state comes from the runtime's newest word about it", () => {
  const status = { kernel: "k", state: "idle", missing: [], queued: [], seq: 1 };
  assert.equal(nextKernelStatus(status, { type: "started", seq: 2, cell: "a" }), status);
  assert.equal(nextKernelStatus(status, { type: "state", seq: 3, kernel: "k", state: "busy", missing: [], queued: [] }).state, "busy");
  assert.equal(kernelStateLabel("missing"), "Cannot run");
});

test("a notebook is known by its name", () => {
  assert.equal(isNotebookPath("a/b.ipynb"), true);
  assert.equal(isNotebookPath("B.IPYNB"), true);
  assert.equal(isNotebookPath("b.ipynb.txt"), false);
});

/** A notebook file of code cells, each `[id, source, output]`; an id of null leaves it out. */
const fileOf = (cells, metadata = {}) => JSON.stringify({
  cells: cells.map(([id, source, said]) => ({ cell_type: "code", execution_count: said ? 1 : null, ...(id ? { id } : {}), metadata: {}, outputs: said ? [{ output_type: "stream", name: "stdout", text: said }] : [], source })),
  metadata,
  nbformat: 4,
  nbformat_minor: 5,
}, null, 1) + "\n";
const cellsOf = (text) => JSON.parse(text).cells.map((cell) => [cell.id ?? null, cell.source, cell.outputs?.[0]?.text]);

test("what the assistant ran is shown over the cell that has the same code, and is no edit", () => {
  const notebook = parseNotebook(fileOf([["a", "1"], ["b", "2", "old"]])).notebook;
  const events = [
    { type: "started", seq: 1, cell: "a", run: 1, by: "assistant", code: "1" },
    { type: "output", seq: 2, cell: "a", run: 1, by: "assistant", output: { output_type: "stream", name: "stdout", text: "one" } },
    { type: "finished", seq: 3, cell: "a", run: 1, by: "assistant", status: "ok", count: 4 },
    { type: "started", seq: 4, cell: "b", run: 2, by: "assistant", code: "another look" },
    { type: "output", seq: 5, cell: "b", run: 2, by: "assistant", output: { output_type: "stream", name: "stdout", text: "elsewhere" } },
    { type: "finished", seq: 6, cell: "b", run: 2, by: "assistant", status: "ok", count: 5 },
  ];
  let open = events.reduce(hearKernelEvent, { notebook, assisted: [], mine: [], clears: new Set(), deaf: new Set() });
  assert.equal(open.notebook, notebook, "nothing to save");
  const [a, b] = open.notebook.cells.map((cell) => shownCell(cell, open.assisted));
  assert.deepEqual([a.outputs[0].text, a.executionCount, b.outputs[0].text], ["one", 4, "old"]);
  // Another source is not what ran.
  const edited = editCell(open.notebook, "a", "1 + 1");
  assert.deepEqual(shownCell(edited.cells[0], open.assisted).outputs, []);
  // The person's own run is newer.
  open = hearKernelEvent(open, { type: "started", seq: 7, cell: "a", run: 3 });
  assert.deepEqual([open.assisted, open.notebook === notebook], [[], false]);
});

test("a notebook's keys leave out numbers that are other cells' ids", () => {
  const { notebook } = parseNotebook(fileOf([[null, "a"], ["cell-2", "b"], [null, "c"]]));
  assert.deepEqual(notebook.cells.map((cell) => cell.key), ["cell-1", "cell-2", "cell-3"]);
  const older = parseNotebook(JSON.stringify({ cells: [{ cell_type: "code", id: "cell-1", source: "" }], metadata: {}, nbformat: 4, nbformat_minor: 4 })).notebook;
  assert.equal(addCell(older, "code", null).key, "cell-2");
});

test("a person's edits and what the assistant saved meanwhile become one file", () => {
  const base = fileOf([["a", "1"], ["b", "2"], ["c", "3"]]);
  const editing = parseNotebook(base).notebook;
  const mine = serializeNotebook(editCell(addCell(editing, "code", "a", () => "mine").notebook, "b", "2 + 2"));
  // The assistant ran `a`, and added a cell at the end that it ran.
  const theirs = fileOf([["a", "1", "one"], ["b", "2"], ["c", "3"], ["d", "4", "four"]]);
  const merged = mergeNotebooks(base, mine, theirs);
  assert.deepEqual(cellsOf(merged).map(([id, source, said]) => [id, String(source), said]), [["a", "1", "one"], ["mine", "", undefined], ["b", "2 + 2", undefined], ["c", "3", undefined], ["d", "4", "four"]]);
  assert.equal(mergeNotebooks(base, base, theirs), theirs, "with nothing unsaved it is the file, to the byte");
  assert.equal(mergeNotebooks(base, mine, base), mine);
});

test("in a cell both sides changed, a new source goes before outputs, and two new sources are for the person", () => {
  const base = fileOf([["a", "1"], ["b", "2"]]);
  assert.deepEqual(cellsOf(mergeNotebooks(base, fileOf([["a", "edited"], ["b", "2"]]), fileOf([["a", "1", "one"], ["b", "2"]])))[0], ["a", "edited", undefined]);
  assert.deepEqual(cellsOf(mergeNotebooks(base, fileOf([["a", "1", "mine"], ["b", "2"]]), fileOf([["a", "theirs"], ["b", "2"]])))[0], ["a", "theirs", undefined]);
  assert.deepEqual(cellsOf(mergeNotebooks(base, fileOf([["a", "1", "mine"], ["b", "2"]]), fileOf([["a", "1", "theirs"], ["b", "2"]])))[0], ["a", "1", "mine"]);
  assert.equal(mergeNotebooks(base, fileOf([["a", "mine"], ["b", "2"]]), fileOf([["a", "theirs"], ["b", "2"]])), null);
  // Deleted here, and only run there; deleted here, and rewritten there.
  assert.deepEqual(cellsOf(mergeNotebooks(base, fileOf([["b", "2"]]), fileOf([["a", "1", "one"], ["b", "2"]]))), [["b", "2", undefined]]);
  assert.equal(mergeNotebooks(base, fileOf([["b", "2"]]), fileOf([["a", "rewritten"], ["b", "2"]])), null);
  // Deleted there, and edited here.
  assert.deepEqual(cellsOf(mergeNotebooks(base, fileOf([["a", "edited"], ["b", "2"]]), fileOf([["b", "2"]]))), [["a", "edited", undefined], ["b", "2", undefined]]);
  // Moved here, and run there; its metadata is the side's that changed it.
  assert.deepEqual(cellsOf(mergeNotebooks(base, fileOf([["b", "2"], ["a", "1"]]), fileOf([["a", "1", "one"], ["b", "2"]]))), [["b", "2", undefined], ["a", "1", "one"]]);
  assert.deepEqual(JSON.parse(mergeNotebooks(base, fileOf([["a", "x"], ["b", "2"]]), fileOf([["a", "1"], ["b", "2"]], { title: "T" }))).metadata, { title: "T" });
});

test("without ids, cells are known by their places only while none came or went", () => {
  const base = fileOf([[null, "a"], [null, "b"]]);
  assert.deepEqual(cellsOf(mergeNotebooks(base, fileOf([[null, "a"], [null, "edited"]]), fileOf([[null, "a", "said"], [null, "b"]]))), [[null, "a", "said"], [null, "edited", undefined]]);
  assert.equal(mergeNotebooks(base, fileOf([[null, "new"], [null, "a"], [null, "b"]]), fileOf([[null, "a", "said"], [null, "b"]])), null);
  assert.equal(mergeNotebooks(base, base, "not a notebook"), null);
  // Moved, or one deleted and another added: the output of one is not put under the other's code.
  assert.equal(mergeNotebooks(base, fileOf([[null, "b"], [null, "a"]]), fileOf([[null, "a", "said"], [null, "b"]])), null);
  assert.equal(mergeNotebooks(base, fileOf([[null, "b"], [null, "new"]]), fileOf([[null, "a"], [null, "b", "said"]])), null);
  const three = fileOf([[null, "a"], [null, "b"], [null, "c"]]);
  assert.deepEqual(cellsOf(mergeNotebooks(three, fileOf([[null, "a"], [null, "c"], [null, "b"]]), fileOf([[null, "a", "said"], [null, "b"], [null, "c"]]))), [[null, "a", "said"], [null, "c", undefined], [null, "b", undefined]]);
});

test("a save keeps the outputs of the newer run, whoever asked for it, and what the person cleared stays cleared", () => {
  const base = fileOf([["a", "lr = 0.1"], ["b", "train()"]]);
  // The person ran both and did not save. Then the assistant changed one and ran both.
  const mine = fileOf([["a", "lr = 0.1", "0.1"], ["b", "train()", "accuracy 0.71"]]);
  const theirs = fileOf([["a", "lr = 0.01", "0.01"], ["b", "train()", "accuracy 0.93"]]);
  const open = { notebook: read(mine), assisted: read(theirs).cells, mine: [], clears: new Set(), deaf: new Set() };
  assert.deepEqual(cellsOf(mergeNotebooks(base, mine, theirs, newestOutputs(open))), [["a", "lr = 0.01", "0.01"], ["b", "train()", "accuracy 0.93"]]);
  // The person ran the second again after that.
  const later = hearKernelEvent(open, { type: "started", seq: 1, cell: "b", run: 9 });
  assert.deepEqual(cellsOf(mergeNotebooks(base, mine, theirs, newestOutputs(later)))[1], ["b", "train()", "accuracy 0.71"]);
  // Cleared: the cell is as it was before the assistant ran it, and the file's outputs go all the same.
  const cleared = clearedNotebook({ ...open, notebook: read(base) });
  assert.deepEqual([cleared.assisted, cleared.mine], [[], ["a", "b"]]);
  const ran = fileOf([["a", "lr = 0.1", "0.1"], ["b", "train()", "accuracy 0.93"]]);
  assert.deepEqual(cellsOf(mergeNotebooks(base, base, ran, newestOutputs(cleared))), [["a", "lr = 0.1", undefined], ["b", "train()", undefined]]);
});

test("a cell the person only ran does not undo what became of it in the file", () => {
  const base = fileOf([["a", "1"], ["b", "2"]]);
  const mine = fileOf([["a", "1", "one"], ["b", "2", "two"]]);
  // Deleted, and a notebook written anew under other names.
  assert.deepEqual(cellsOf(mergeNotebooks(base, mine, fileOf([["a", "1"]]))), [["a", "1", "one"]]);
  assert.deepEqual(cellsOf(mergeNotebooks(base, mine, fileOf([["x", "1"], ["y", "2"]]))), [["x", "1", undefined], ["y", "2", undefined]]);
  // Turned into text, and given a tag.
  const changed = JSON.parse(base);
  changed.cells[0] = { cell_type: "markdown", id: "a", metadata: {}, source: "1" };
  changed.cells[1].metadata = { tags: ["parameters"] };
  const [text, tagged] = JSON.parse(mergeNotebooks(base, mine, JSON.stringify(changed))).cells;
  assert.deepEqual([text.cell_type, text.outputs, tagged.metadata.tags], ["markdown", undefined, ["parameters"]]);
  assert.equal(cellsOf(mergeNotebooks(base, mine, JSON.stringify(changed)))[1][2], "two");
  // A cell that both deleted is no question.
  assert.deepEqual(cellsOf(mergeNotebooks(base, fileOf([["b", "2", "two"]]), fileOf([["b", "2"]]))), [["b", "2", "two"]]);
});

test("a cell whose text is as it was goes on in its editor when the file is read again", () => {
  const first = read(fileOf([["a", "1"], ["b", "2"]]));
  const opened = { notebook: first, read: readAt(null, first, 1) };
  assert.deepEqual(opened.read, { a: 1, b: 1 });
  const again = read(fileOf([["a", "1", "one"], ["b", "rewritten"], ["c", "3"]]));
  const next = { notebook: again, read: readAt(opened, again, 2) };
  assert.deepEqual(next.read, { a: 1, b: 2, c: 2 });
  assert.deepEqual(readAt(next, again, 3), { a: 1, b: 2, c: 2 });
});

/** One line that a cell printed, as an event of a run that began with the event `from`. */
const printed = (seq, cell, text, by) => ({ type: "output", seq, cell, ...(by ? { by } : {}), output: { output_type: "stream", name: "stdout", text } });
const begins = (seq, cell, code, by) => ({ type: "started", seq, cell, code, ...(by ? { by } : {}) });
const saysOf = (open) => open.notebook.cells.map((cell) => shownCell(cell, open.assisted).outputs.map((output) => output.text).join(""));
/** What the editor takes in after a return: every event from where it follows, but for those it is told to leave out. */
const heard = (open, events, view, left) => {
  const { from, until, only } = followFrom(view, left, open);
  return events.filter((event) => event.seq >= from && (event.seq >= until || only.has(event.cell))).reduce(hearKernelEvent, open);
};

test("back at a notebook whose text is the one that was left, everything goes on from there", () => {
  const text = fileOf([["a", "slow", "last week"], ["b", "2"]]);
  const events = [begins(3, "a", "slow", "assistant"), printed(4, "a", "1 ", "assistant"), printed(5, "a", "2 ", "assistant"), printed(6, "a", "3", "assistant")];
  const open = events.slice(0, 2).reduce(hearKernelEvent, comeBack(read(text), text, undefined));
  const left = { kernel: "k", next: 5, text, open };
  const view = { kernel: "k", runningFrom: 3, seq: 7, ran: { a: { from: 3, by: "assistant" } } };
  const back = heard(comeBack(read(text), text, left), events, view, left);
  assert.deepEqual(saysOf(back), ["1 2 3", ""]);
  assert.equal(newestOutputs(back).get("a"), "theirs", "a save keeps them");
  // Closed and opened again, it is followed from where the cell began.
  assert.deepEqual(saysOf(heard(comeBack(read(text), text, undefined), events, view, undefined)), ["1 2 3", ""]);
});

test("back at another text, a cell never shows the end of one run after another's", () => {
  const events = [begins(3, "a", "slow"), printed(4, "a", "mine 1 "), printed(5, "a", "mine 2"), begins(6, "a", "slow", "assistant"), printed(7, "a", "theirs 1 ", "assistant"), printed(8, "a", "theirs 2", "assistant")];
  const before = fileOf([["a", "slow", "last week"]]);
  const open = events.slice(0, 2).reduce(hearKernelEvent, comeBack(read(before), before, undefined));
  const left = { kernel: "k", next: 5, text: serializeNotebook(open.notebook), open };
  // The assistant ran the cell after the person did: the file has what that gave, and what is left of the person's run is not added.
  const now = fileOf([["a", "slow", "theirs 1 theirs 2"]]);
  const view = { kernel: "k", runningFrom: null, seq: 9, ran: { a: { from: 6, by: "assistant" } } };
  assert.equal(newestSince(left, view, ["a"]).get("a"), "theirs");
  assert.deepEqual(saysOf(heard(comeBack(read(now), now, left), events, view, left)), ["theirs 1 theirs 2"]);
  // A notebook too large to have been kept is as its file has it: the person's run is heard again from its beginning, and only that.
  const other = begins(2, "b", "x");
  const large = fileOf([["a", "slow", "last week"]]);
  const running = { kernel: "k", runningFrom: 3, seq: 6, ran: { a: { from: 3 } } };
  assert.deepEqual(saysOf(heard(comeBack(read(large), large, left), [other, ...events.slice(0, 3)], running, left)), ["mine 1 mine 2"]);
});

test("whose outputs are the newer after a return is known by who ran the cell last", () => {
  const text = fileOf([["a", "1"], ["b", "2"], ["c", "3"], ["d", "4"]]);
  const events = [begins(1, "a", "1", "assistant"), begins(2, "a", "1"), begins(3, "b", "2", "assistant")];
  const left = { kernel: "k", next: 4, text, open: events.reduce(hearKernelEvent, comeBack(read(text), text, undefined)) };
  const ran = { a: { from: 2 }, b: { from: 3, by: "assistant" }, c: { from: 9, by: "assistant" } };
  const newest = (view) => Object.fromEntries(newestSince(left, view, ["a", "b", "c", "d"]));
  assert.deepEqual(newest({ kernel: "k", ran }), { a: "mine", b: "theirs", c: "theirs", d: "theirs" });
  assert.deepEqual(newest({ kernel: "k", ran: { ...ran, b: { from: 10 } } }).b, "mine");
  assert.deepEqual(newest(null), { a: "mine", b: "theirs", c: "theirs", d: "theirs" }, "without a kernel, what was known holds");
});

test("clearing outputs leaves the assistant's cell that is still going to show what comes, and the file to keep it", () => {
  const base = fileOf([["a", "train()"], ["b", "2", "two"]]);
  const open = [begins(1, "a", "train()", "assistant"), printed(2, "a", "epoch 1 ", "assistant")].reduce(hearKernelEvent, comeBack(read(base), base, undefined));
  const cleared = hearKernelEvent(clearedNotebook(open, "a"), printed(3, "a", "epoch 2", "assistant"));
  assert.deepEqual(saysOf(cleared), ["epoch 2", ""]);
  const file = fileOf([["a", "train()", "epoch 1 epoch 2"], ["b", "2", "two"]]);
  assert.deepEqual(cellsOf(mergeNotebooks(base, serializeNotebook(cleared.notebook), file, newestOutputs(cleared))), [["a", "train()", "epoch 1 epoch 2"], ["b", "2", undefined]]);
});

test("without ids, a cell keeps its key when the notebook is read again with others before it", () => {
  const plain = (sources) => JSON.stringify({ cells: sources.map((source) => ({ cell_type: "code", execution_count: null, metadata: {}, outputs: [], source })), metadata: {}, nbformat: 4, nbformat_minor: 4 }, null, 1);
  const first = read(plain(["a", "slow", "keep"]));
  const again = withKeysOf(first, read(plain(["a", "new", "slow", "keep"])));
  assert.deepEqual(again.cells.map((cell) => [cell.source, cell.key]), [["a", "cell-1"], ["new", "cell-5"], ["slow", "cell-2"], ["keep", "cell-3"]]);
  const text = plain(["a", "new", "slow", "keep"]);
  const left = { kernel: "k", next: 1, text: "other", open: comeBack(first, "other", undefined) };
  const heardOn = [begins(1, "cell-2", "slow"), printed(2, "cell-2", "epoch")].reduce(hearKernelEvent, comeBack(read(text), text, left));
  assert.deepEqual(heardOn.notebook.cells.map((cell) => cell.outputs.length), [0, 0, 1, 0], "what a run gives lands in its own cell");
  const named = fileOf([["x", "a"], ["y", "slow"]]);
  assert.deepEqual(withKeysOf(first, read(named)).cells.map((cell) => cell.key), ["x", "y"]);
});
