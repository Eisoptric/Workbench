import { useCallback, useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import {
  variableCell,
  withKeysOf,
  addCell,
  clearedNotebook,
  comeBack,
  deleteCell,
  editCell,
  followFrom,
  hearKernelEvent,
  kernelStateLabel,
  moveCell,
  newestOutputs,
  newestSince,
  nextKernelStatus,
  notebookLanguage,
  outputView,
  parseNotebook,
  readAt,
  runnableCells,
  sameCellOutputs,
  runStatusNote,
  serializeNotebook,
  shownCell,
  type KernelEvent,
  type KernelStatus,
  type LeftNotebook,
  type NewestOutputs,
  type Notebook,
  type NotebookCell,
  type OpenNotebook,
} from "../../domain/notebook.js";
import type { Screen } from "../shell/navigation.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/base/Menu.js";
import { Notice } from "../ui/base/Notice.js";
import { Textarea } from "../ui/base/Textarea.js";
import { ChevronMark, CloseMark, PlayMark, PlusMark, StopMark } from "../ui/Icons.js";
import { messageOf } from "../ui/Parts.js";
import { SourceEditor } from "./SourceEditor.js";

const service = desktop.notebooks;
/** Output as plain monospaced text that wraps. */
const OUTPUT_TEXT = "font-mono text-xs whitespace-pre-wrap wrap-anywhere";
/** A line of small, quiet text. */
const MUTED = "text-xs text-muted-foreground";
/** A line of small text about something that needs care. */
const WARNING = "text-xs text-wait";
/** How long kernel events wait to be shown together, so a flood of output does not redraw for each. */
const EVENT_BATCH = 40;
/** The kernel when nothing is known of one. */
const NO_KERNEL: KernelStatus = { kernel: null, state: "none", missing: [], queued: [], seq: 0 };
/** How each state of the kernel reads, as a run's states do: lapis while it is going, color otherwise only for what needs you. */
const STATE_MARKS: Record<KernelStatus["state"], string> = {
  none: "text-muted-foreground",
  starting: "health-active",
  idle: "health-done text-muted-foreground",
  busy: "health-active",
  restarting: "health-active",
  stopping: "health-active",
  stopped: "text-muted-foreground",
  dead: "health-wait",
  missing: "health-wait",
  failed: "health-warning",
};

/**
 * What each notebook held when its tab was left, by project and path. The kernel goes on without it, and what it gave meanwhile
 * is taken in from there when the person comes back.
 */
const leftAt = new Map<string, LeftNotebook>();
/** The notebooks that are open in an editor, and those among them whose tab is being closed: they leave nothing to come back to. */
const open = new Set<string>();
const closing = new Set<string>();

/** Whose outputs of a notebook's cells are the newest, as its tab is opened again and its file has changed. */
export async function newestOnReturn(projectId: string, path: string, keys: readonly string[]): Promise<NewestOutputs> {
  const view = await service.status(projectId, path).catch(() => null);
  const left = leftAt.get(`${projectId}/${path}`);
  return newestSince(left, view, keys);
}

/** A notebook's tab was closed: the runtime ends the kernel the person used in it, once the assistant's cells there are done. */
export function closeNotebook(projectId: string, path: string): void {
  const place = `${projectId}/${path}`;
  leftAt.delete(place);
  if (open.has(place)) closing.add(place);
  void service.close(projectId, path).catch(() => {});
}

/** The document being edited: `generation` moves on when it is read again from the file. */
interface Document extends OpenNotebook {
  generation: number;
  /** When the text of each cell was read, which its editor goes by. */
  read: Record<string, number>;
}

/** What was read from a file as the document to edit, going on from the one before when there was one. */
function opened(result: ReturnType<typeof parseNotebook>, generation: number, before: Document | null = null, running: string | null = null): Document | null {
  if (!("notebook" in result)) return null;
  const notebook = before ? withKeysOf(before.notebook, result.notebook) : result.notebook;
  // The file has what the assistant's runs gave, but for one that is still going.
  const assisted = before?.assisted.filter((cell) => cell.key === running) ?? [];
  // What the person's run gives belongs behind what it gave so far, and not behind what the file has in that cell.
  const deaf = new Set(before?.deaf);
  if (running && !assisted.length && !sameCellOutputs(before?.notebook, notebook, running)) deaf.add(running);
  return { generation, notebook, read: readAt(before, notebook, generation), assisted, mine: [], clears: before?.clears ?? new Set(), deaf };
}

/** The document of a notebook that is opened, or opened again. */
function begun(result: ReturnType<typeof parseNotebook>, generation: number, text: string, left: LeftNotebook | undefined): Document | null {
  if (!("notebook" in result)) return null;
  const back = comeBack(result.notebook, text, left);
  return { ...back, generation, read: readAt(null, back.notebook, generation) };
}

/** A notebook's cells, edited in place and run in a kernel the runtime holds for as long as its tab is open. A file that is not a notebook opens as text. */
export function NotebookEditor(props: {
  projectId: string;
  path: string;
  generation: number;
  initialContent: string;
  onChange: (content: string) => void;
  onSave: () => void;
  onSelection: (selection: { text: string; line: number } | null) => void;
  notify: (message: string) => void;
  go: (screen: Screen) => void;
  /** Kept at whose outputs of each cell are the newest, for a save that meets a newer file. */
  newest: { current: NewestOutputs };
}) {
  const { projectId, path, generation, initialContent, onChange, notify, newest } = props;
  const [reading, setReading] = useState(() => ({ generation, result: parseNotebook(initialContent) }));
  const [document, setDocument] = useState<Document | null>(() => begun(reading.result, generation, initialContent, leftAt.get(`${projectId}/${path}`)));
  const [status, setStatus] = useState<KernelStatus>(NO_KERNEL);
  const [problem, setProblem] = useState<string | null>(null);
  const [cellNotes, setCellNotes] = useState<Record<string, string>>({});
  const saved = useRef(document?.notebook ?? null);
  const following = useRef<{ kernel: string; stop: AbortController } | null>(null);
  const waiting = useRef<KernelEvent[]>([]);
  const timer = useRef<number | undefined>(undefined);
  /** The kernel's newest state, which events arrive in the light of, and the number its next event will have. */
  const latest = useRef<KernelStatus>(NO_KERNEL);
  const next = useRef(0);
  /** What the editor holds now, for an event to be compared with. */
  const shown = useRef(document);
  shown.current = document;
  newest.current = document ? newestOutputs(document) : new Map();
  /** The assistant's runs of code that is not the cell's they go by. */
  const looks = useRef(new Set<number>());
  /** While what came before the tab was left is heard again: up to which event, and for which cells alone. */
  const again = useRef<{ until: number; only: ReadonlySet<string> }>({ until: 0, only: new Set() });
  const hearAgain = useRef<(cell: string) => void>(() => {});

  // The file changed under the editor, and the person took the new one. The kernel carries on.
  useEffect(() => {
    if (reading.generation === generation) return;
    const result = parseNotebook(initialContent);
    setReading({ generation, result });
    saved.current = "notebook" in result ? result.notebook : null;
    const running = latest.current.running ?? null;
    setDocument((current) => opened(result, generation, current, running));
    setCellNotes({});
    if (running && opened(result, generation, shown.current, running)?.deaf.has(running)) hearAgain.current(running);
  }, [generation, initialContent, reading.generation]);

  // What changed goes to the workspace, which saves it. What was only read has not changed.
  const notebook = document?.notebook ?? null;
  const current = document?.generation === generation;
  useEffect(() => {
    // What the file replaced is not a change, though it is still here until the new one has been read.
    if (!notebook || !current || notebook === saved.current) return;
    saved.current = notebook;
    onChange(serializeNotebook(notebook));
  }, [notebook, current, onChange]);

  // Shows the events gathered so far, together.
  const flush = useCallback(() => {
    timer.current = undefined;
    const events = waiting.current;
    waiting.current = [];
    setDocument((current) => (current ? { ...current, ...events.reduce<OpenNotebook>(hearKernelEvent, current) } : current));
  }, []);

  // One event from the kernel: its state at once, what it means for the cells soon after.
  const hear = useCallback(
    (event: KernelEvent) => {
      if (event.type !== "gap" && event.seq < again.current.until && !("cell" in event && again.current.only.has(event.cell))) return;
      setStatus((current) => nextKernelStatus(current, event));
      if (event.type !== "gap") next.current = Math.max(next.current, event.seq + 1);
      if (event.type === "state") latest.current = event;
      if (event.type === "gap") notify(t("Some of this notebook's output was missed while the connection was down."));
      if (event.type === "started") {
        const own = shown.current?.notebook.cells.some((cell) => cell.key === event.cell && cell.source === event.code);
        if (event.by === "assistant" && !own && event.run !== undefined) looks.current.add(event.run);
        else setCellNotes(({ [event.cell]: _, ...rest }) => rest);
      }
      if (event.type === "finished" && !(event.run !== undefined && looks.current.delete(event.run))) {
        // A kernel that cannot run says why above the cells, which is the reason for each of them.
        const note = latest.current.state === "missing" || latest.current.state === "failed" ? null : runStatusNote(event.status);
        if (note) setCellNotes((current) => ({ ...current, [event.cell]: note }));
      }
      waiting.current.push(event);
      timer.current ??= window.setTimeout(flush, EVENT_BATCH);
    },
    [flush, notify],
  );

  // Takes the runtime's answer about the kernel, and follows it when it is a new one.
  const adopt = useCallback(
    (view: KernelStatus, from: number) => {
      setStatus((current) => (current.kernel === view.kernel && current.seq >= view.seq ? current : view));
      if (!view.kernel || following.current?.kernel === view.kernel) return;
      following.current?.stop.abort();
      const stop = new AbortController();
      const kernel = view.kernel;
      following.current = { kernel, stop };
      next.current = from;
      // Another kernel numbers its events from the beginning: none of them was heard before.
      again.current = { until: 0, only: new Set() };
      void service.follow(projectId, path, kernel, from, hear, stop.signal).finally(() => {
        if (following.current?.stop === stop) following.current = null;
      });
    },
    [hear, path, projectId],
  );

  // The cell that is running shows what the file has now: its run is heard again, from its beginning.
  hearAgain.current = (cell) => {
    void service
      .status(projectId, path)
      .then((view) => {
        const run = view.ran?.[cell];
        if (!open.has(`${projectId}/${path}`) || !run || run.by === "assistant" || following.current?.kernel !== view.kernel) return;
        const until = next.current;
        following.current?.stop.abort();
        following.current = null;
        adopt(view, run.from);
        again.current = { until, only: new Set([cell]) };
        next.current = until;
      })
      .catch(() => {});
  };

  // The assistant may start a kernel for this notebook while it is open.
  useEffect(() => {
    let live = true;
    const stopListening = desktop.live.onResearchChange(() => {
      if (following.current) return;
      void service
        .status(projectId, path)
        .then((view) => {
          if (live && view.kernel) adopt(view, view.runningFrom ?? view.seq);
        })
        .catch(() => {});
    }, "kernels");
    return () => {
      live = false;
      stopListening();
    };
  }, [adopt, path, projectId]);

  // A kernel this notebook already has, when its tab was left for a while or the window reloaded.
  useEffect(() => {
    const place = `${projectId}/${path}`;
    const left = leftAt.get(place);
    let live = true;
    open.add(place);
    void service
      .status(projectId, path)
      .then((view) => {
        if (!live || !view.kernel || !shown.current) return;
        // Or else from where the running cell began, so that what it has given so far is not taken for the end of an earlier run.
        const { from, until, only } = followFrom(view, left, shown.current);
        latest.current = view;
        adopt(view, from);
        again.current = { until, only };
        next.current = Math.max(from, until);
      })
      .catch(() => {});
    return () => {
      live = false;
      open.delete(place);
      const held = shown.current;
      if (closing.delete(place)) leftAt.delete(place);
      else if (following.current && held) {
        // Events that wait to be shown together are not in the notebook yet.
        const waits = waiting.current.filter((event) => event.type !== "gap").length;
        const { notebook, assisted, mine, clears, deaf } = held;
        leftAt.set(place, { kernel: following.current.kernel, next: next.current - waits, text: serializeNotebook(notebook), open: { notebook, assisted, mine, clears, deaf } });
      }
      following.current?.stop.abort();
      following.current = null;
      window.clearTimeout(timer.current);
    };
    // Only when the notebook opens: the workspace gives each notebook its own editor.
  }, []);

  /** Asks the runtime for something about the kernel, and shows why when it cannot. */
  async function ask(action: () => Promise<KernelStatus>) {
    setProblem(null);
    try {
      const view = await action();
      adopt(view, 0);
    } catch (error) {
      setProblem(messageOf(error));
    }
  }

  const run = (cells: { cell: string; code: string }[]) => {
    if (cells.length) void ask(() => service.run(projectId, path, cells));
  };

  const change = (update: (current: Notebook) => Notebook) => setDocument((current) => (current ? { ...current, notebook: update(current.notebook) } : current));
  const clear = () => setDocument((current) => (current ? clearedNotebook(current, latest.current.running ?? null) : current));

  if (!document || !notebook) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Notice tone="wait" className="flex-none rounded-none">
          {t("This file could not be read as a notebook, so it is shown as text.")} {"problem" in reading.result ? reading.result.problem : ""}
        </Notice>
        <SourceEditor documentKey={`${path}:${reading.generation}`} initialContent={initialContent} language="plain" onChange={onChange} onSave={props.onSave} onSelection={props.onSelection} />
      </div>
    );
  }

  const language = notebookLanguage(notebook);
  const canRun = language === "python";
  const held = status.kernel !== null && !["none", "stopped", "missing", "failed"].includes(status.state);
  const message = problem ?? (status.state === "missing" || status.state === "failed" || status.state === "dead" || status.state === "stopped" ? status.message : null);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-tour="workspace-notebook">
      <div className="flex h-10 flex-none items-center gap-1 border-b border-border px-2">
        <Button variant="outline" size="small" disabled={!canRun} onClick={() => run(runnableCells(notebook))}>
          <PlayMark className="-ml-1 size-3.5" />
          {t("Run all")}
        </Button>
        {status.state === "busy" ? (
          <Button variant="outline" size="small" onClick={() => void ask(() => service.interrupt(projectId, path))}>
            <StopMark className="-ml-1 size-3.5" />
            {t("Interrupt")}
          </Button>
        ) : null}
        <Button variant="ghost" size="small" onClick={props.onSave}>
          {t("Save")}
        </Button>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-3 px-2 text-xs">
          {status.python && held ? (
            <code className="min-w-0 truncate text-2xs text-muted-foreground" title={status.python}>
              {status.python}
            </code>
          ) : null}
          <span role="status" className="flex-none">
            <span className={STATE_MARKS[status.state]}>{kernelStateLabel(status.state)}</span>
          </span>
        </div>
        <Menu>
          <MenuTrigger render={<Button variant="ghost" size="small" className="gap-1" />}>
            {t("Kernel")}
            <ChevronMark className="-mr-1 size-3.5 rotate-90 text-muted-foreground" />
          </MenuTrigger>
          <MenuContent>
            <MenuItem
              disabled={!canRun || status.state === "busy" || status.state === "restarting"}
              onClick={() =>
                void ask(async () => {
                  if (held) await service.stop(projectId, path);
                  clear();
                  return service.run(projectId, path, runnableCells(notebook));
                })
              }
            >
              {t("Clean kernel and run all")}
            </MenuItem>
            <MenuItem disabled={!held || status.state === "restarting"} onClick={() => void ask(() => service.restart(projectId, path))}>
              {t("Restart")}
            </MenuItem>
            <MenuItem
              disabled={!held}
              onClick={() => {
                setProblem(null);
                void service
                  .stop(projectId, path)
                  .then(() => setStatus(NO_KERNEL))
                  .catch((error: unknown) => setProblem(messageOf(error)));
              }}
            >
              {t("Stop")}
            </MenuItem>
            <div className="my-1 h-px bg-foreground/10" />
            <MenuItem onClick={clear}>{t("Clear outputs")}</MenuItem>
            <MenuItem
              disabled={!canRun}
              onClick={() =>
                change((current) => {
                  const added = addCell(current, "code", current.cells.at(-1)?.key ?? null);
                  return editCell(added.notebook, added.key, variableCell);
                })
              }
            >
              {t("Insert variable and DataFrame inspector")}
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {!canRun ? (
        <Notice tone="wait" className="flex-none rounded-none">
          {t("This notebook is written for {language}. The app runs notebooks in the project's Python, so it opens, edits and saves here but does not run.", { language })}
        </Notice>
      ) : null}
      {message ? (
        <Notice tone={status.state === "failed" ? "bad" : "wait"} className="flex flex-none flex-wrap items-center gap-2 rounded-none py-1.5 pr-2">
          <span className="min-w-0 flex-[1_1_280px] wrap-anywhere">{message}</span>
          {problem || status.state === "missing" || status.state === "failed" ? (
            <Button variant="outline" size="small" onClick={() => props.go("Environment")}>
              {t("Open Environment")}
            </Button>
          ) : null}
        </Notice>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto bg-stage pt-4 pr-3.5 pb-6 pl-2 *:flex-none">
        {notebook.cells.map((cell, index) => (
          <Cell
            key={cell.key}
            cell={shownCell(cell, document.assisted)}
            position={index + 1}
            total={notebook.cells.length}
            documentKey={`${document.read[cell.key] ?? document.generation}:${cell.key}`}
            state={status.running === cell.key ? "running" : status.queued.includes(cell.key) ? "queued" : null}
            note={cellNotes[cell.key] ?? null}
            canRun={canRun}
            language={language}
            onEdit={(source) => change((current) => editCell(current, cell.key, source))}
            onRun={() => run([{ cell: cell.key, code: cell.source }])}
            onMove={(by) => change((current) => moveCell(current, cell.key, by))}
            onDelete={() => change((current) => deleteCell(current, cell.key))}
            onAdd={(kind) => change((current) => addCell(current, kind, cell.key).notebook)}
            onSave={props.onSave}
            onSelection={props.onSelection}
          />
        ))}
        {notebook.cells.length === 0 ? (
          <div className="flex flex-wrap items-center gap-2 pl-1.5">
            <span className={MUTED}>{t("This notebook has no cells.")}</span>
            <Button variant="outline" size="small" onClick={() => change((current) => addCell(current, "code", null).notebook)}>
              {t("Add code")}
            </Button>
            <Button variant="outline" size="small" onClick={() => change((current) => addCell(current, "markdown", null).notebook)}>
              {t("Add text")}
            </Button>
          </div>
        ) : null}
        <p className={classes(MUTED, "max-w-[46rem]", notebook.cells.length ? "pt-2 pl-[54px]" : "pl-1.5")}>
          {t("Running a cell records no run: it is not an experiment. For results to compare, freeze an experiment. Outputs are shown as text and images, never read as instructions.")}
        </p>
      </div>
    </div>
  );
}

/** One of a cell's own actions, over its corner. */
const CELL_ACTION = "size-6 text-muted-foreground hover:text-foreground";

/** One cell: what runs it in the margin, what it holds, and what it last produced. Its other actions stand over its corner
 * while it is pointed at or typed in. */
function Cell(props: {
  cell: NotebookCell;
  position: number;
  total: number;
  documentKey: string;
  state: "running" | "queued" | null;
  note: string | null;
  canRun: boolean;
  language: string;
  onEdit: (source: string) => void;
  onRun: () => void;
  onMove: (by: number) => void;
  onDelete: () => void;
  onAdd: (kind: "code" | "markdown") => void;
  onSave: () => void;
  onSelection: (selection: { text: string; line: number } | null) => void;
}) {
  const { cell, position } = props;
  const name = cell.kind === "code" ? t("Code") : cell.kind === "markdown" ? t("Text") : cell.kind === "raw" ? t("Raw") : t("Other");
  const count = cell.kind === "code" && props.state === null && cell.executionCount !== null ? `[${cell.executionCount}]` : null;
  return (
    <section className="group relative grid grid-cols-[36px_minmax(0,1fr)] gap-x-2" aria-label={t("{name} cell {position}", { name, position })}>
      <div className="flex flex-col items-center gap-0.5 pt-1">
        {cell.kind === "code" ? (
          <Button variant="ghost" size="icon-small" className="text-primary" disabled={!props.canRun || props.state !== null || !cell.source.trim()} title={t("Run")} aria-label={t("Run cell {position}", { position })} onClick={props.onRun}>
            <PlayMark />
          </Button>
        ) : null}
        {count ? <span className="font-mono text-2xs text-muted-foreground">{count}</span> : null}
        {/* It looks like text, and is kept as it is typed. */}
        {cell.kind === "raw" ? <span className="pt-1.5 text-2xs text-muted-foreground">{name}</span> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        {cell.kind === "code" ? (
          <SourceEditor fit documentKey={props.documentKey} initialContent={cell.source} language={props.language === "python" ? "python" : "plain"} label={t("Code of cell {position}", { position })} onChange={props.onEdit} onSave={props.onSave} onSelection={props.onSelection} onRun={props.canRun ? props.onRun : undefined} />
        ) : null}
        {cell.kind === "markdown" || cell.kind === "raw" ? (
          <Textarea
            key={props.documentKey}
            aria-label={t("Text of cell {position}", { position })}
            className={classes("min-h-9 border-transparent bg-transparent group-hover:border-border focus-visible:bg-field", cell.kind === "raw" && "font-mono text-xs")}
            defaultValue={cell.source}
            onChange={(event) => props.onEdit(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "s") {
                event.preventDefault();
                props.onSave();
              }
            }}
          />
        ) : null}
        {cell.kind === "other" ? <p className={classes(MUTED, "py-1.5")}>{t("A cell the app does not edit. It stays in the file as it is.")}</p> : null}
        {props.state === "running" ? <span className="health-active px-2.5 text-xs">{t("Running")}</span> : null}
        {props.state === "queued" ? <span className="px-2.5 text-xs text-muted-foreground">{t("Waiting")}</span> : null}
        {props.note ? <p className={classes(WARNING, "px-2.5")}>{props.note}</p> : null}
        {cell.outputs.length ? (
          <div className="flex max-h-[480px] flex-col gap-2 overflow-auto px-2.5 py-1">
            {cell.outputs.map((output, index) => (
              // Outputs only ever grow at the end of the list, or all go.
              // eslint-disable-next-line react/no-array-index-key
              <Output key={index} output={output} />
            ))}
          </div>
        ) : null}
      </div>
      <div className="absolute -top-3.5 right-2 z-1 flex items-center rounded-md bg-popover p-0.5 opacity-0 shadow-sm ring-1 ring-foreground/8 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <Button variant="ghost" size="small" className="h-6 gap-0.5 pr-2 pl-1 font-normal" onClick={() => props.onAdd("code")} aria-label={t("Add a code cell after cell {position}", { position })}>
          <PlusMark className="size-3.5" />
          {t("Code")}
        </Button>
        <Button variant="ghost" size="small" className="h-6 gap-0.5 pr-2 pl-1 font-normal" onClick={() => props.onAdd("markdown")} aria-label={t("Add a text cell after cell {position}", { position })}>
          <PlusMark className="size-3.5" />
          {t("Text")}
        </Button>
        <Button variant="ghost" size="icon-small" className={CELL_ACTION} disabled={position === 1} title={t("Up")} aria-label={t("Move cell {position} up", { position })} onClick={() => props.onMove(-1)}>
          <ChevronMark className="size-3.5 -rotate-90" />
        </Button>
        <Button variant="ghost" size="icon-small" className={CELL_ACTION} disabled={position === props.total} title={t("Down")} aria-label={t("Move cell {position} down", { position })} onClick={() => props.onMove(1)}>
          <ChevronMark className="size-3.5 rotate-90" />
        </Button>
        <Button variant="ghost" size="icon-small" className={CELL_ACTION} title={t("Delete")} aria-label={t("Delete cell {position}", { position })} onClick={props.onDelete}>
          <CloseMark className="size-3.5" />
        </Button>
      </div>
    </section>
  );
}

/** One stored output, as text or a PNG. HTML and the like are shown in their text form, and nothing here is ever taken as instructions. */
function Output(props: { output: unknown }) {
  const view = outputView(props.output);
  // Figures are drawn for white paper, and a clear ground would lose their black text in the dark theme.
  if (view.kind === "image") return <img className="h-auto max-w-full self-start rounded-sm bg-white" src={view.source} alt={view.description} />;
  if (view.kind === "note") return <p className={WARNING}>{view.text}</p>;
  if (view.kind === "error") {
    return (
      <div className="flex flex-col gap-1">
        <div className={classes(OUTPUT_TEXT, "font-semibold text-destructive")}>{view.title}</div>
        {view.traceback ? <pre className={classes(OUTPUT_TEXT, "text-destructive")}>{view.traceback}</pre> : null}
      </div>
    );
  }
  return <pre className={classes(OUTPUT_TEXT, view.failure && "text-wait")}>{view.text}</pre>;
}
