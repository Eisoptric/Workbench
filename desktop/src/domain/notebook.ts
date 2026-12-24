// A Jupyter notebook as the Workspace edits it. Saving keeps what is not understood and, for what did not change, the
// very bytes it was read as: each cell remembers its text in the file, so a number written `1.0` or an unusual layout
// survives an edit somewhere else. nbformat 4 is what is read and written.
import { t } from "./i18n.ts";

/** What a cell holds, as far as the app understands it. A kind it does not know is kept and not edited. */
export type CellKind = "code" | "markdown" | "raw" | "other";

/** One cell. `raw` is what the file holds for it, with everything the app does not understand; `text` its exact text in the file until it changes. */
export interface NotebookCell {
  /** Names the cell while it is open: its id when it has a good one. Not written to the file by itself. */
  key: string;
  kind: CellKind;
  source: string;
  outputs: unknown[];
  executionCount: number | null;
  raw: unknown;
  text: string | null;
}

/** A notebook read from its file. */
export interface Notebook {
  /** The file's text as read, which a notebook with nothing changed saves as. */
  original: string;
  /** The file's text before the first cell's place, and after the last cell's. */
  head: string;
  tail: string;
  /** What stands between cells, before the first, and after the last. */
  separator: string;
  leading: string;
  closing: string;
  /** One level of the file's indentation. */
  indent: string;
  /** The cells' texts as read, to tell whether anything changed. */
  originalCells: string[];
  nbformat: number;
  nbformatMinor: number;
  metadata: Record<string, unknown>;
  cells: NotebookCell[];
  /** The next number for a cell's key. */
  nextKey: number;
}

/** What reading a file came to: a notebook, or why it is not one. */
export type NotebookReading = { notebook: Notebook } | { problem: string };

/** The largest notebook that can be saved and opened again, as the runtime's limit on opening one. */
export const NOTEBOOK_SIZE_LIMIT = 8 * 1024 * 1024;

/** The filename of a notebook. */
export function isNotebookPath(path: string): boolean {
  return /\.ipynb$/i.test(path);
}

/** A plain object, as a JSON object reads. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Text stored either way a notebook may: one string, or a list of lines. */
function joined(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((line) => typeof line === "string")) return value.join("");
  return null;
}

/** Text as a list of lines, each keeping its end, as nbformat writes it. */
function asLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** Where the character after a JSON string starts. `start` is its opening quote. */
function afterString(text: string, start: number): number {
  let at = start + 1;
  while (text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
  return at + 1;
}

/** Where the character after a JSON value starts. The text has already parsed, so this only needs to find its end. */
function afterValue(text: string, start: number): number {
  const first = text[start];
  if (first === '"') return afterString(text, start);
  if (first === "{" || first === "[") {
    let depth = 0;
    let at = start;
    for (;;) {
      const character = text[at];
      if (character === '"') {
        at = afterString(text, at);
        continue;
      }
      if (character === "{" || character === "[") depth += 1;
      if (character === "}" || character === "]") depth -= 1;
      at += 1;
      if (depth === 0) return at;
    }
  }
  let at = start;
  while (at < text.length && !/[,\]}\s]/.test(text[at] as string)) at += 1;
  return at;
}

/** Where the next character that is not white space is. */
function afterSpace(text: string, start: number): number {
  let at = start;
  while (at < text.length && /\s/.test(text[at] as string)) at += 1;
  return at;
}

/** Where a parsed file's top-level "cells" array and its items are. When a key repeats, JSON means the last one. */
function findCells(text: string): { open: number; close: number; items: [number, number][] } | null {
  let found: { open: number; close: number; items: [number, number][] } | null = null;
  let at = afterSpace(text, 0) + 1;
  for (;;) {
    at = afterSpace(text, at);
    if (text[at] === "}" || at >= text.length) return found;
    if (text[at] === ",") {
      at = afterSpace(text, at + 1);
    }
    const keyEnd = afterString(text, at);
    const key = JSON.parse(text.slice(at, keyEnd)) as string;
    const value = afterSpace(text, afterSpace(text, keyEnd) + 1);
    const end = afterValue(text, value);
    if (key === "cells") {
      const items: [number, number][] = [];
      let item = afterSpace(text, value + 1);
      while (text[item] !== "]") {
        const itemEnd = afterValue(text, item);
        items.push([item, itemEnd]);
        item = afterSpace(text, itemEnd);
        if (text[item] === ",") item = afterSpace(text, item + 1);
      }
      found = { open: value + 1, close: item, items };
    }
    at = end;
  }
}

/** A cell as the app sees it, with the key it goes by. */
function readCell(raw: unknown, text: string | null, key: string): NotebookCell {
  const fields = isObject(raw) ? raw : {};
  const known = fields.cell_type === "code" || fields.cell_type === "markdown" || fields.cell_type === "raw";
  const source = joined(fields.source);
  const usable = known && source !== null;
  return {
    key,
    kind: usable ? (fields.cell_type as CellKind) : "other",
    source: source ?? "",
    outputs: Array.isArray(fields.outputs) ? fields.outputs : [],
    executionCount: typeof fields.execution_count === "number" ? fields.execution_count : null,
    raw,
    text,
  };
}

/** Reads a notebook's file. What is not nbformat 4 says why, and is opened as text instead. */
export function parseNotebook(text: string): NotebookReading {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { problem: t("It is not JSON: {reason}.", { reason: error instanceof Error ? error.message : String(error) }) };
  }
  if (!isObject(parsed)) return { problem: t("It is not a JSON object.") };
  if (parsed.nbformat !== 4) return { problem: t("It is nbformat {version}, and the app opens nbformat 4.", { version: String(parsed.nbformat) }) };
  if (!Array.isArray(parsed.cells)) return { problem: t("It has no list of cells.") };
  const place = findCells(text);
  if (!place || place.items.length !== parsed.cells.length) return { problem: t("Its list of cells could not be found.") };

  const ids = new Set((parsed.cells as unknown[]).map((raw) => (isObject(raw) ? raw.id : undefined)));
  const seen = new Set<string>();
  let nextKey = 0;
  // A number never makes a key that is another cell's id.
  const numbered = () => {
    do nextKey += 1; while (ids.has(`cell-${nextKey}`));
    return `cell-${nextKey}`;
  };
  const originalCells: string[] = [];
  const cells = (parsed.cells as unknown[]).map((raw, index) => {
    const [from, to] = place.items[index] as [number, number];
    const cellText = text.slice(from, to);
    originalCells.push(cellText);
    const id = isObject(raw) && typeof raw.id === "string" ? raw.id : "";
    const key = id && !seen.has(id) ? id : numbered();
    seen.add(key);
    return readCell(raw, cellText, key);
  });

  const first = place.items[0];
  const last = place.items.at(-1);
  const second = place.items[1];
  const indent = /^\s*\{\r?\n([ \t]+)"/.exec(text)?.[1] ?? (/^\s*\{\s*"/.test(text) && !text.includes("\n") ? "" : " ");
  const lineEnd = indent ? "\n" : "";
  return {
    notebook: {
      original: text,
      head: text.slice(0, place.open),
      tail: text.slice(place.close),
      leading: first ? text.slice(place.open, first[0]) : `${lineEnd}${indent}${indent}`,
      closing: last ? text.slice(last[1], place.close) : `${lineEnd}${indent}`,
      separator: first && second ? text.slice(first[1], second[0]) : `,${lineEnd}${indent}${indent}`,
      indent,
      originalCells,
      nbformat: 4,
      nbformatMinor: typeof parsed.nbformat_minor === "number" ? parsed.nbformat_minor : 0,
      metadata: isObject(parsed.metadata) ? parsed.metadata : {},
      cells,
      nextKey,
    },
  };
}

/** A cell's text for the file, at the depth cells sit in it. */
function cellText(notebook: Notebook, cell: NotebookCell): string {
  if (cell.text !== null) return cell.text;
  const depth = notebook.leading.split("\n").at(-1) ?? "";
  return JSON.stringify(cell.raw, null, notebook.indent).replaceAll("\n", `\n${depth}`);
}

/** The notebook's file. With nothing changed, exactly what was read. */
export function serializeNotebook(notebook: Notebook): string {
  const { cells, originalCells } = notebook;
  if (cells.length === originalCells.length && cells.every((cell, index) => cell.text === originalCells[index])) return notebook.original;
  if (cells.length === 0) return `${notebook.head}${notebook.tail}`;
  return `${notebook.head}${notebook.leading}${cells.map((cell) => cellText(notebook, cell)).join(notebook.separator)}${notebook.closing}${notebook.tail}`;
}

/** The notebook with one cell changed. A cell it does not have, which a late event may name, changes nothing. */
function changeCell(notebook: Notebook, key: string, change: (cell: NotebookCell) => NotebookCell): Notebook {
  const index = notebook.cells.findIndex((cell) => cell.key === key);
  if (index < 0) return notebook;
  const cells = [...notebook.cells];
  cells[index] = change(cells[index] as NotebookCell);
  return { ...notebook, cells };
}

/** The cell with new stored fields, keeping the rest and where they stand. */
function withFields(cell: NotebookCell, fields: Record<string, unknown>): NotebookCell {
  return { ...cell, raw: { ...(isObject(cell.raw) ? cell.raw : {}), ...fields }, text: null };
}

/** The cell's source as the file stored it: a string stays a string, and a list stays a list. */
export function editCell(notebook: Notebook, key: string, source: string): Notebook {
  return changeCell(notebook, key, (cell) => {
    if (cell.source === source) return cell;
    const stored = isObject(cell.raw) && typeof cell.raw.source === "string" ? source : asLines(source);
    return { ...withFields(cell, { source: stored }), source };
  });
}

/** A new empty cell after `after`, or first without one. A notebook whose format has cell ids gives it one. */
export function addCell(notebook: Notebook, kind: "code" | "markdown", after: string | null, makeId: () => string = () => globalThis.crypto.randomUUID()): { notebook: Notebook; key: string } {
  let number = notebook.nextKey + 1;
  while (notebook.cells.some((cell) => cell.key === `cell-${number}`)) number += 1;
  const hasIds = notebook.nbformatMinor >= 5;
  const id = hasIds ? makeId() : null;
  const key = id ?? `cell-${number}`;
  const raw = kind === "code"
    ? { cell_type: "code", execution_count: null, ...(id ? { id } : {}), metadata: {}, outputs: [], source: [] }
    : { cell_type: "markdown", ...(id ? { id } : {}), metadata: {}, source: [] };
  const cell: NotebookCell = { key, kind, source: "", outputs: [], executionCount: null, raw, text: null };
  const at = after === null ? 0 : notebook.cells.findIndex((item) => item.key === after) + 1;
  const cells = [...notebook.cells];
  cells.splice(at, 0, cell);
  return { notebook: { ...notebook, cells, nextKey: number }, key };
}

/** The notebook without a cell. */
export function deleteCell(notebook: Notebook, key: string): Notebook {
  return { ...notebook, cells: notebook.cells.filter((cell) => cell.key !== key) };
}

/** The cell moved by `by` places, as far as there are places. */
export function moveCell(notebook: Notebook, key: string, by: number): Notebook {
  const from = notebook.cells.findIndex((cell) => cell.key === key);
  const to = Math.min(Math.max(from + by, 0), notebook.cells.length - 1);
  if (from < 0 || from === to) return notebook;
  const cells = [...notebook.cells];
  const [moving] = cells.splice(from, 1);
  cells.splice(to, 0, moving as NotebookCell);
  return { ...notebook, cells };
}

/** The cell with these outputs and this execution count. */
function setOutputs(cell: NotebookCell, outputs: unknown[], executionCount: number | null): NotebookCell {
  return { ...withFields(cell, { outputs, execution_count: executionCount }), outputs, executionCount };
}

/** Every code cell without outputs. A cell that has none already stays as it was read. */
export function clearAllOutputs(notebook: Notebook): Notebook {
  return {
    ...notebook,
    cells: notebook.cells.map((cell) => (cell.kind === "code" && (cell.outputs.length > 0 || cell.executionCount !== null) ? setOutputs(cell, [], null) : cell)),
  };
}

/** A later stream's text added to the stream before it, as a notebook stores them; other outputs stand alone. */
function withOutput(outputs: unknown[], output: unknown): unknown[] {
  const last = outputs.at(-1);
  if (isObject(last) && isObject(output) && last.output_type === "stream" && output.output_type === "stream" && last.name === output.name) {
    const before = joined(last.text) ?? "";
    const added = joined(output.text) ?? "";
    return [...outputs.slice(0, -1), { ...last, text: before + added }];
  }
  return [...outputs, output];
}

/** How a run of a cell ended. */
export type CellRunStatus = "ok" | "error" | "aborted" | "skipped" | "dead";

/** Which run of a cell an event is about: its number, and who asked for it when it was not the person. */
interface OfRun {
  seq: number;
  cell: string;
  run?: number;
  by?: "assistant";
}

/** What the runtime says about a notebook's kernel. `docs/research-contract.md` has the same list. */
export type KernelEvent =
  | ({ type: "state"; seq: number } & KernelStatus)
  /** `code` is what the assistant ran, which may not be what the cell has. */
  | ({ type: "started"; code?: string } & OfRun)
  | ({ type: "output"; output: unknown } & OfRun)
  | ({ type: "clear"; wait: boolean } & OfRun)
  | ({ type: "finished"; status: CellRunStatus; count: number | null } & OfRun)
  | { type: "ended"; seq: number }
  | { type: "gap" };

/** A notebook's kernel as far as the runtime has said. */
export interface KernelStatus {
  kernel: string | null;
  state: "none" | "starting" | "idle" | "busy" | "restarting" | "stopping" | "stopped" | "dead" | "missing" | "failed";
  python?: string;
  message?: string | null;
  missing: string[];
  running?: string | null;
  /** The number of the event the running cell began with. */
  runningFrom?: number | null;
  queued: string[];
  seq: number;
  /** The event each cell last began with in this kernel, by its key, and whether the assistant ran it. Only the first word about a kernel has it. */
  ran?: Record<string, { from: number; by?: string }>;
}

/** What is not kept in the file about a run in progress: cells whose outputs go when their next output comes. */
export type PendingClears = ReadonlySet<string>;

/** A kernel's event applied to the notebook and to the cells waiting for a clear. Other events change neither. */
export function applyKernelEvent(notebook: Notebook, clears: PendingClears, event: KernelEvent): { notebook: Notebook; clears: PendingClears } {
  const without = (cell: string) => {
    const next = new Set(clears);
    next.delete(cell);
    return next;
  };
  switch (event.type) {
    case "started":
      return { notebook: changeCell(notebook, event.cell, (cell) => setOutputs(cell, [], null)), clears: without(event.cell) };
    case "output":
      return {
        notebook: changeCell(notebook, event.cell, (cell) => setOutputs(cell, withOutput(clears.has(event.cell) ? [] : cell.outputs, event.output), cell.executionCount)),
        clears: without(event.cell),
      };
    case "clear":
      if (event.wait) return { notebook, clears: new Set(clears).add(event.cell) };
      return { notebook: changeCell(notebook, event.cell, (cell) => setOutputs(cell, [], cell.executionCount)), clears: without(event.cell) };
    case "finished":
      if (event.count === null) return { notebook, clears: without(event.cell) };
      return { notebook: changeCell(notebook, event.cell, (cell) => setOutputs(cell, cell.outputs, event.count)), clears: without(event.cell) };
    default:
      return { notebook, clears };
  }
}

/** An open notebook with what its kernel gives: the person's runs change it, and the assistant's are shown beside it. */
export interface OpenNotebook {
  notebook: Notebook;
  /** The cells the assistant has run, with what that gave. The runtime saves it in the file, so it is no edit of the person's. */
  assisted: NotebookCell[];
  /** The cells whose outputs the person cleared, or that they ran, after the assistant did. */
  mine: string[];
  clears: PendingClears;
  /** The cells that show other outputs than those of the run that goes on in them, which is not taken in until they begin again. */
  deaf: ReadonlySet<string>;
}

/** A notebook's tab as it was left: what it held, as text and as it was open, and the kernel's events it had taken in, up to `next`. */
export interface LeftNotebook {
  kernel: string;
  next: number;
  text: string;
  open: OpenNotebook;
}

/** Whose outputs of a cell are the newest, by the cell's key, where that is known. */
export type NewestOutputs = ReadonlyMap<string, "mine" | "theirs">;

/** What an open notebook knows of that, for a save that meets a newer file: the assistant ran a cell last, or the person ran or cleared it. */
export function newestOutputs(open: OpenNotebook): NewestOutputs {
  return new Map([...open.mine.map((key) => [key, "mine"] as const), ...open.assisted.map((cell) => [cell.key, "theirs"] as const)]);
}

/**
 * Whose outputs of each of these cells are the newest when the person comes back to a notebook whose file has changed: those of
 * whoever ran it since its tab was left, or else what was known then. Of a cell that nobody ran here the file has the newer ones.
 */
export function newestSince(left: LeftNotebook | undefined, view: Pick<KernelStatus, "kernel" | "ran"> | null, keys: readonly string[]): NewestOutputs {
  const known: NewestOutputs = left ? newestOutputs(left.open) : new Map();
  return new Map(keys.map((key) => {
    const run = view?.ran?.[key];
    const by = run ? (run.by === "assistant" ? "theirs" : "mine") : "theirs";
    const since = run !== undefined && !(left && left.kernel === view?.kernel && run.from < left.next);
    return [key, since ? by : (known.get(key) ?? by)];
  }));
}

/**
 * A notebook that was read again, whose cells have no ids, with the keys that its cells went by before: a cell that has the
 * same code goes on under its key wherever it stands now, and any other gets one that no cell had. Where cells have ids, those
 * are their keys already.
 */
export function withKeysOf(before: Notebook, notebook: Notebook): Notebook {
  const named = [before, notebook].every((read) => read.cells.every((cell) => isObject(cell.raw) && cell.raw.id === cell.key));
  if (named) return notebook;
  const left = [...before.cells];
  let nextKey = Math.max(before.nextKey, notebook.nextKey);
  const known = notebook.cells.map((cell) => {
    if (isObject(cell.raw) && cell.raw.id === cell.key) return cell;
    const at = left.findIndex((item) => item.kind === cell.kind && item.source === cell.source && !(isObject(item.raw) && item.raw.id === item.key));
    return at < 0 ? null : { ...cell, key: (left.splice(at, 1)[0] as NotebookCell).key };
  });
  const taken = new Set([...before.cells, ...notebook.cells].map((cell) => cell.key));
  const cells = known.map((cell, index) => {
    if (cell) return cell;
    do nextKey += 1; while (taken.has(`cell-${nextKey}`));
    return { ...(notebook.cells[index] as NotebookCell), key: `cell-${nextKey}` };
  });
  return { ...notebook, cells, nextKey };
}

/** Whether two cells show the same outputs. */
function sameOutputs(one: NotebookCell, other: NotebookCell): boolean {
  return one.executionCount === other.executionCount && JSON.stringify(one.outputs) === JSON.stringify(other.outputs);
}

/** Whether a cell shows the same outputs in two readings of a notebook. */
export function sameCellOutputs(before: Notebook | undefined, now: Notebook, key: string): boolean {
  const [one, other] = [before, now].map((notebook) => notebook?.cells.find((cell) => cell.key === key));
  return Boolean(one && other && sameOutputs(one, other));
}

/**
 * A notebook opened again after its tab was left. When it is the very text that was left, everything goes on from there. When
 * the file was changed meanwhile, the assistant's runs go on in the cells that still have their code, and a cell that now
 * shows other outputs takes in nothing of the run it had before.
 */
export function comeBack(notebook: Notebook, text: string, left: LeftNotebook | undefined): OpenNotebook {
  if (!left) return { notebook, assisted: [], mine: [], clears: new Set(), deaf: new Set() };
  if (left.text === text) return left.open;
  notebook = withKeysOf(left.open.notebook, notebook);
  const of = (from: readonly NotebookCell[], key: string) => from.find((cell) => cell.key === key);
  const deaf = notebook.cells.filter((cell) => {
    const before = of(left.open.notebook.cells, cell.key);
    return !before || !sameOutputs(before, cell);
  });
  return {
    notebook,
    assisted: left.open.assisted.filter((cell) => of(notebook.cells, cell.key)?.source === cell.source),
    mine: left.open.mine,
    clears: left.open.clears,
    deaf: new Set(deaf.map((cell) => cell.key)),
  };
}

/**
 * Where to follow the kernel from after that, and which cells alone are to be heard up to `until`, where the tab was left: those
 * that show other outputs than the person's last run of them, which is heard again from its beginning.
 */
export function followFrom(view: KernelStatus, left: LeftNotebook | undefined, open: OpenNotebook): { from: number; until: number; only: ReadonlySet<string> } {
  const start = view.runningFrom ?? view.seq;
  if (!left || left.kernel !== view.kernel) return { from: start, until: start, only: new Set() };
  const again = [...open.deaf].filter((key) => {
    const run = view.ran?.[key];
    return run && run.by !== "assistant" && run.from < left.next;
  });
  return { from: Math.min(left.next, ...again.map((key) => view.ran?.[key]?.from ?? left.next)), until: left.next, only: new Set(again) };
}

/** The notebook without any output: its own, and what the assistant's runs show over them. One of those that is still going shows what it gives from now on. */
export function clearedNotebook<Open extends OpenNotebook>(open: Open, running: string | null = null): Open {
  const goes = open.assisted.filter((cell) => cell.key === running).map((cell) => setOutputs(cell, [], null));
  const over = open.assisted.filter((cell) => cell.key !== running).map((cell) => cell.key);
  return { ...open, notebook: clearAllOutputs(open.notebook), assisted: goes, mine: [...new Set([...open.mine, ...over])] };
}

/**
 * When the text of each cell was read, by its key, once `notebook` has been read as `generation`: a cell that has the text it
 * had before was read when it was then, so its editor goes on with its cursor and what can be undone.
 */
export function readAt(before: { notebook: Notebook; read: Record<string, number> } | null, notebook: Notebook, generation: number): Record<string, number> {
  const known = new Map(before?.notebook.cells.map((cell) => [cell.key, cell]));
  return Object.fromEntries(
    notebook.cells.map(({ key, kind, source }) => {
      const same = known.get(key);
      return [key, same && same.kind === kind && same.source === source ? (before?.read[key] ?? generation) : generation];
    }),
  );
}

/** A kernel's event taken in by an open notebook. The assistant may run other code under a cell's name, which is not that cell's. */
export function hearKernelEvent(open: OpenNotebook, event: KernelEvent): OpenNotebook {
  if (!("cell" in event)) return open;
  const begins = event.type === "started";
  if (open.deaf.has(event.cell) && event.by !== "assistant") {
    if (!begins) return open;
    open = { ...open, deaf: new Set([...open.deaf].filter((key) => key !== event.cell)) };
  }
  const others = begins ? open.assisted.filter((cell) => cell.key !== event.cell) : open.assisted;
  const before = begins ? open.mine.filter((key) => key !== event.cell) : open.mine;
  const mine = begins && event.by !== "assistant" ? [...before, event.cell] : before;
  if (event.by !== "assistant") return { ...applyKernelEvent(open.notebook, open.clears, event), assisted: others, mine, deaf: open.deaf };
  const ran = begins ? open.notebook.cells.filter((cell) => cell.key === event.cell && cell.source === event.code) : [];
  const next = applyKernelEvent({ ...open.notebook, cells: [...others, ...ran] }, open.clears, event);
  return { notebook: open.notebook, assisted: next.notebook.cells, mine, clears: next.clears, deaf: open.deaf };
}

/** A cell as it is shown: with what the assistant's run of the very code it has gave, when there was one. */
export function shownCell(cell: NotebookCell, assisted: NotebookCell[]): NotebookCell {
  const run = assisted.find((item) => item.key === cell.key && item.source === cell.source);
  return run ? { ...cell, outputs: run.outputs, executionCount: run.executionCount } : cell;
}

/** Whether the cells two notebooks share stand in the same order. */
function sameOrder(left: Notebook, right: Notebook): boolean {
  const shared = (from: Notebook, other: Notebook) => from.cells.map((cell) => cell.key).filter((key) => other.cells.some((cell) => cell.key === key));
  return shared(left, right).join("\n") === shared(right, left).join("\n");
}

/** A cell that both sides changed without two new sources: the file's, whose type and metadata are what someone gave it, with the person's source and the newer outputs. */
function together(own: NotebookCell, other: NotebookCell, newest: "mine" | "theirs"): NotebookCell {
  const source = isObject(own.raw) ? own.raw.source : own.source;
  const cell = { ...withFields(other, { source }), source: own.source };
  return other.kind !== "code" || newest === "theirs" ? cell : setOutputs(cell, own.outputs, own.executionCount);
}

/**
 * One file from the person's unsaved notebook and a newer one on disk, which both grew from `base`: cell by cell, what one
 * side left alone is taken from the other. Where both changed a cell, a new source goes before new outputs, and of two
 * outputs those that `newest` says are the newer, or else the person's. A cell that one side deleted stays deleted when the
 * other did no more than run it. Null when both gave a cell a new source, or the file has one for a cell the person deleted,
 * which the person has to choose between. Cells without ids are known by where they stand, and one that was moved, or put in
 * another's place, is not the one the file has there: null too, when the file changed that one or some came or went.
 */
export function mergeNotebooks(base: string, mine: string, theirs: string, newest: NewestOutputs = new Map()): string | null {
  const readings = [base, mine, theirs].map(parseNotebook);
  const [before, here, there] = readings.map((reading) => ("notebook" in reading ? reading.notebook : null));
  if (!before || !here || !there) return null;
  const all = [before, here, there];
  const named = all.every((notebook) => notebook.cells.every((cell) => isObject(cell.raw) && cell.raw.id === cell.key));
  const keys = all.map((notebook) => notebook.cells.map((cell) => cell.key));
  if (!named && !keys.every((list) => list.join("\n") === keys[0]?.join("\n"))) return null;

  const merged = new Map<string, NotebookCell>();
  for (const key of new Set(keys.flat())) {
    const [was, own, other] = all.map((notebook) => notebook.cells.find((cell) => cell.key === key));
    if (!named && other?.text !== was?.text && own?.source !== was?.source && own?.source !== other?.source) return null;
    let kept: NotebookCell | undefined;
    if (other?.text === was?.text) kept = own;
    // Outputs that the person cleared are a change of theirs, though the cell is as it was before the assistant ran it.
    else if (own?.text === was?.text && !(own && newest.get(key) === "mine")) kept = other;
    else if (own && other) {
      if (other.source === was?.source || other.source === own.source) kept = together(own, other, newest.get(key) ?? "mine");
      else if (own.source === was?.source) kept = other;
      else return null;
    } else if (own) kept = own.source === was?.source ? undefined : own;
    else if (other && other.source !== was?.source) return null;
    if (kept) merged.set(key, kept);
  }

  // The order of the side that moved something, with the other side's new cells after the ones they followed there.
  const [first, second] = sameOrder(before, here) ? [there, here] : [here, there];
  const order = first.cells.map((cell) => cell.key).filter((key) => merged.has(key));
  second.cells.forEach((cell, index) => {
    if (!merged.has(cell.key) || order.includes(cell.key)) return;
    const previous = second.cells.slice(0, index).map((item) => item.key).filter((item) => order.includes(item)).at(-1);
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, cell.key);
  });
  const frame = here.head === before.head && here.tail === before.tail ? there : here;
  return serializeNotebook({ ...frame, cells: order.map((key) => merged.get(key) as NotebookCell) });
}

/** The status the runtime's newest word gives, or what was known. */
export function nextKernelStatus(status: KernelStatus, event: KernelEvent): KernelStatus {
  return event.type === "state" ? event : status;
}

/** What the kernel's state means, in a word or two. */
export function kernelStateLabel(state: KernelStatus["state"]): string {
  const labels: Record<KernelStatus["state"], string> = {
    none: t("No kernel"),
    starting: t("Starting"),
    idle: t("Idle"),
    busy: t("Running"),
    restarting: t("Restarting"),
    stopping: t("Stopping"),
    stopped: t("Stopped"),
    dead: t("Stopped by itself"),
    missing: t("Cannot run"),
    failed: t("Could not start"),
  };
  return labels[state];
}

/** Why a run ended, when that is worth saying beside a cell. */
export function runStatusNote(status: CellRunStatus): string | null {
  const notes: Record<CellRunStatus, string | null> = {
    ok: null,
    error: null,
    aborted: t("Stopped before it finished."),
    skipped: t("Not run: an earlier cell did not finish."),
    dead: t("The kernel stopped while this ran."),
  };
  return notes[status];
}

/** The language a notebook says it is written in, or python when it does not say. */
export function notebookLanguage(notebook: Notebook): string {
  const spec = notebook.metadata.kernelspec;
  const info = notebook.metadata.language_info;
  const fromSpec = isObject(spec) && typeof spec.language === "string" ? spec.language : "";
  const fromInfo = isObject(info) && typeof info.name === "string" ? info.name : "";
  return (fromSpec || fromInfo || "python").toLowerCase();
}

/** The names of a notebook's cells, or none when the text is no notebook. */
export function notebookCellKeys(text: string): string[] {
  const read = parseNotebook(text);
  return "notebook" in read ? read.notebook.cells.map((cell) => cell.key) : [];
}

/** The code cells that have something to run, in order, as the runtime takes them. */
export function runnableCells(notebook: Notebook): { cell: string; code: string }[] {
  return notebook.cells.filter((cell) => cell.kind === "code" && cell.source.trim()).map((cell) => ({ cell: cell.key, code: cell.source }));
}

/** A stored output as it is shown. Nothing here is ever rendered as anything but text or a PNG. */
export type OutputView =
  | { kind: "text"; text: string; failure: boolean }
  | { kind: "error"; title: string; traceback: string }
  | { kind: "image"; source: string; description: string }
  | { kind: "note"; text: string };

/** Text as a terminal would leave it: no color codes, and a line a carriage return overwrote keeps only its last write. */
export function plainText(text: string): string {
  // eslint-disable-next-line no-control-regex
  const noColor = text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
  return noColor
    .split("\n")
    .map((line) => {
      const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
      return trimmed.slice(trimmed.lastIndexOf("\r") + 1);
    })
    .join("\n");
}

/** A data bundle's best form to show: a PNG, then its plain text, then whatever other text it has, unrendered. */
function viewOfData(data: Record<string, unknown>): OutputView {
  const plain = joined(data["text/plain"]);
  const png = joined(data["image/png"]);
  if (png !== null && /^[A-Za-z0-9+/=\s]+$/.test(png)) {
    return { kind: "image", source: `data:image/png;base64,${png.replace(/\s/g, "")}`, description: plain ? plainText(plain) : t("An image from this cell") };
  }
  if (plain !== null) return { kind: "text", text: plainText(plain), failure: false };
  for (const [type, value] of Object.entries(data)) {
    const text = joined(value);
    if (text !== null && (!type.startsWith("image/") || type === "image/svg+xml")) return { kind: "text", text, failure: false };
    if (type.endsWith("json")) return { kind: "text", text: JSON.stringify(value, null, 2), failure: false };
  }
  const types = Object.keys(data).join(", ");
  return { kind: "note", text: types ? t("An output the app does not show: {types}.", { types }) : t("An output the app does not show: it is empty.") };
}

/** How one stored output is shown. */
export function outputView(output: unknown): OutputView {
  if (!isObject(output)) return { kind: "note", text: t("An output the app does not understand. It is kept in the file.") };
  switch (output.output_type) {
    case "stream":
      return { kind: "text", text: plainText(joined(output.text) ?? ""), failure: output.name === "stderr" };
    case "error":
      return {
        kind: "error",
        title: `${String(output.ename ?? "Error")}${output.evalue ? `: ${String(output.evalue)}` : ""}`,
        traceback: plainText(Array.isArray(output.traceback) ? output.traceback.map(String).join("\n") : ""),
      };
    case "display_data":
    case "execute_result": {
      const data = isObject(output.data) ? output.data : {};
      const metadata = isObject(output.metadata) ? output.metadata : {};
      if (isObject(metadata.workbench) && metadata.workbench.truncated === true) return { kind: "note", text: joined(data["text/plain"]) ?? t("Some of this cell's output was left out.") };
      return viewOfData(data);
    }
    default:
      return { kind: "note", text: t("An output the app does not understand ({type}). It is kept in the file.", { type: String(output.output_type) }) };
  }
}

/** A visible, opt-in cell. Avoid repr of arbitrary objects or sending notebook values to a model. */
export const variableCell = `# Workbench variable overview
def _wb_overview():
    import sys
    for name, obj in list(globals().items()):
        if name.startswith("_") or name in ("In", "Out", "get_ipython", "exit", "quit"): continue
        print(name, type(obj).__name__, sys.getsizeof(obj), "shallow bytes")
        if type(obj).__name__ == "DataFrame" and type(obj).__module__.startswith("pandas."):
            print(obj.shape, "missing:", obj.isna().sum().head(20).to_dict())
            print(obj.iloc[:5,:10].to_string()[:4000])
_wb_overview()
del _wb_overview`;

/** Build a reviewable plain Python program from source cells only. It is never executed by conversion. */
export function notebookProgram(text:string){
 const read=parseNotebook(text);
 if(!("notebook" in read)||notebookLanguage(read.notebook)!=="python")throw Error(t("Select a saved Python notebook"));
 const cells=runnableCells(read.notebook).filter(c=>c.code!==variableCell);
 if(!cells.length||cells.some(c=>/^\s*[%!]/m.test(c.code)))throw Error(t("Convert notebook magics and shell cells to plain Python first"));
 const lines=cells.map((c,i)=>"# Cell "+(i+1)+"\n"+c.code).join("\n\n");
 return lines+`

# Emit a scored sample only after all cells succeeded.
import os as _wb_os, json as _wb_json, math as _wb_math
_wb_values = globals().get("workbench_scores")
if not isinstance(_wb_values, dict) or not _wb_values or not all(isinstance(k,str) and type(v) in (int,float) and _wb_math.isfinite(v) for k,v in _wb_values.items()):
    raise ValueError("Set workbench_scores to a nonempty dictionary of finite numeric scores")
with open(_wb_os.environ["WORKBENCH_RUN_SAMPLES"],"a",encoding="utf-8") as _wb_file:
    print(_wb_json.dumps(dict(schemaVersion=1,sampleId="notebook",input="all cells",output="completed",scores=_wb_values,error=None),allow_nan=False),file=_wb_file)
`;
}
