import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { desktop } from "../../application/desktop.js";
import {
  isRunActive,
  reopenedRun,
  runOfExperiment,
  runStatusLabel,
  tabAfterClosing,
  type ExperimentDraft,
  type ExperimentRun,
  type FindingKind,
  type SampleItem,
  type SourceView,
} from "../../domain/research.js";
import { EMPTY_TREE, foldersToRead, keyMove, parentOf, refreshed, revealed, toggled, treeRows, type TreeEntry, type TreeState } from "../../domain/file-tree.js";
import { SamplePages } from "../../application/sample-pages.js";
import { coalesce, delayedWrite, pollWithStatus } from "../../application/refresh.js";
import { afterWrite, canReload, restoreBuffer, newFileContent, renamedFileSession } from "../../domain/workspace-files.js";
import { t } from "../../domain/i18n.js";
import { isNotebookPath, mergeNotebooks, NOTEBOOK_SIZE_LIMIT, notebookCellKeys, type NewestOutputs } from "../../domain/notebook.js";
import { LookInside } from "../samples/LookInside.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { Button } from "../ui/base/Button.js";
import { CHOSEN_ROW, classes } from "../ui/base/classes.js";
import { Choice } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { Tabs, TabsList, TabsTrigger } from "../ui/base/Tabs.js";
import { ChevronMark, CloseMark, OpenMark, PencilMark, PlayMark, PlusMark } from "../ui/Icons.js";
import { messageOf } from "../ui/Parts.js";
import { useResearchLists } from "../ui/useRecords.js";
import { Split } from "../ui/Split.js";
import { closeNotebook, newestOnReturn, NotebookEditor } from "./NotebookEditor.js";
import { Resources } from "./Resources.js";
import { DocumentView } from "./DocumentView.js";
import { SourceEditor } from "./SourceEditor.js";
import { EditorDocuments } from "../../infrastructure/code-editor.js";
import { LanguageServices } from "../../application/language-services.js";
import { languageOf } from "../../domain/code-languages.js";
import { isLibraryPath, LIBRARY_PREFIX } from "../../domain/language-server.js";
import { Terminal } from "./Terminal.js";
import { FileActionDialog, type FileAction } from "./FileActionDialog.js";
import { WorkspaceFindingsPanel, WorkspaceRunSummary, WorkspaceSamplesPanel } from "./WorkspacePanels.js";
import { Artifacts } from "../experiments/Artifacts.js";
import { RunControls } from "../experiments/RunControls.js";
import { AgentBrowserView, useAgentBrowser } from "../assistant/AgentBrowser.js";
import { askToConfirm } from "../../infrastructure/confirm.js";
import { browserHost } from "../../domain/model.js";
import { runHealth } from "../../domain/study-scope.js";

const service = desktop.research;
const SIDEBAR_LISTS = ["questions", "models", "experiments", "versions", "findings"] as const;
/** The panels under the editor, by the name each shows: the tabs show these names. */
const PANEL = { run: t("Run"), resources: t("Resources"), samples: t("Samples"), findings: t("Findings"), activations: t("Activations"), artifacts: t("Artifacts"), terminal: t("Terminal") };
const PANELS = Object.values(PANEL);
type Panel = string;
/** The head of a pane. One height for all of them, so that the line under it runs on from pane to pane. */
const HEAD = "flex h-10 flex-none items-center border-b border-border";
/** One row of the file tree, or of the files found: a file's name as code, indented by depth. */
const TREE_ROW = "group flex min-h-[26px] w-full cursor-default items-center gap-1 rounded-sm pr-1 pl-2 text-left font-mono text-xs select-none focus-visible:-outline-offset-2";
/** A name in the side pane that leads to another screen: up to three lines of it, with the whole in its title. */
const ENTRY = "flex min-h-7 w-full cursor-pointer items-center rounded-sm border-0 bg-transparent px-2 py-1 text-left text-xs text-foreground focus-visible:-outline-offset-2";
/** One of the tabs over the editor: an open file, or the assistant's browser. */
const TAB = "group flex h-7 min-w-0 flex-none items-center rounded-md pr-0.5 pl-2.5 text-xs";
const TAB_NAME = "flex min-w-0 cursor-pointer items-center gap-1.5 self-stretch border-0 bg-transparent text-inherit";
/** What closes a tab: there on the one shown, and on another once it is pointed at. */
const TAB_CLOSE = "ml-0.5 grid size-6 flex-none cursor-pointer place-items-center rounded-sm border-0 bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground";
/** The results' tabs are the head of their pane and not a control in it: plain words, with a lapis line under the one shown. */
const RESULT_TAB = "min-h-0 rounded-none px-0 focus-visible:-outline-offset-4 data-active:bg-transparent data-active:shadow-[inset_0_-2px_0_var(--accent)]";
/** A line of small, quiet text. */
const MUTED = "text-xs text-muted-foreground";
/** The experiment bar's choice for an experiment not made yet: the next run makes it. */
const NEW_EXPERIMENT = "new";
/** Unsaved text is kept on this device up to this size: a notebook's images would not fit, and writing them on every change is slow. */
const LARGEST_DRAFT = 1024 * 1024;

/** The file open in the editor. `revision` is null for a file not saved yet. */
interface OpenFile {
  path: string;
  initial: string;
  revision: string | null;
  /** Moves on when the editor must take new content from outside. */
  generation: number;
  /** A paper or a figure, shown and never edited. */
  document?: { mime: string; data: string };
  /** An installed package's file a definition opened: shown, never saved. */
  readOnly?: boolean;
}

/** What the workspace is looking at, which the assistant can be given. */
export interface WorkspaceFocus {
  file: string | null;
  selection: { text: string; line: number } | null;
  run: ExperimentRun | null;
  errorOutput: string;
  sample: SampleItem | null;
}

/** A file's text that is not saved, with the revision it began from. */
type Unsaved = Map<string, { content: string; revision: string | null }>;
/** Each project's unsaved texts, and its open notebooks as they were last read or saved, which hold while another project is open. */
const buffers = new Map<string, { unsaved: Unsaved; bases: Map<string, { content: string; revision: string }> }>();
function buffersOf(project: string) {
  const held = buffers.get(project) ?? { unsaved: new Map(), bases: new Map() };
  buffers.set(project, held);
  return held;
}

/** Whether a notebook is larger than the app opens. */
const tooLarge = (text: string) => new TextEncoder().encode(text).length > NOTEBOOK_SIZE_LIMIT;
const TOO_LARGE = t("This notebook is over 8 MB with its outputs, so it would not open again. Clear its outputs, then save.");

function isConflict(error: unknown): boolean {
  return /changed since/i.test(messageOf(error));
}

/** What the side pane holds besides files, under a small name of its own. */
function SideSection(props: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-px">
      <h3 className="mb-1 flex items-baseline justify-between gap-2 px-2 text-xs font-medium text-muted-foreground">
        {props.title}
        {props.count === undefined ? null : <span className="font-normal tabular-nums">{props.count}</span>}
      </h3>
      {props.children}
    </section>
  );
}

/** Files, the editor, and what a run produced under them. The assistant sits beside all of it. */
export function Workspace(props: ScreenProps & { onFocus: (focus: WorkspaceFocus) => void }) {
  const projectId = props.project.id;
  const { notify, onFocus } = props;
  const [initialSession] = useState(() => service.loadSession(projectId));
  const session = useRef(initialSession);
  const opening = useRef(0);
  const pendingTab = useRef<string | null>(null);
  const mounted = useRef(false);
  const writingFile = useRef(false);
  // Home and the other screens can update the same session while this editor stays mounted.
  const pendingSession = useRef<Partial<typeof initialSession>>({});
  const storage = useMemo(() => delayedWrite(() => {
    service.saveSession(projectId, { ...service.loadSession(projectId), ...pendingSession.current });
    pendingSession.current = {};
  }), [projectId]);
  useEffect(() => {
    mounted.current = true;
    window.addEventListener("pagehide", storage.flush);
    return () => {
      mounted.current = false;
      opening.current++;
      // Another project is opened: what is not saved here waits for the person to come back.
      const { open: file, dirty: changed } = editing.current;
      if (file && changed && !file.document && !file.readOnly) unsaved.current.set(file.path, { content: content.current, revision: file.revision });
      window.removeEventListener("pagehide", storage.flush);
      storage.flush();
    };
  }, [storage]);
  const [tree, setTree] = useState<TreeState>(() => {
    const opened: TreeState = { ...EMPTY_TREE, open: session.current.treeOpen ?? [] };
    return session.current.file ? revealed(opened, session.current.file) : opened;
  });
  const [focusedRow, setFocusedRow] = useState(0);
  const [fileQuery, setFileQuery] = useState("");
  const [foundFiles, setFoundFiles] = useState<string[] | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(session.current.file ?? null);
  const [fileAction, setFileAction] = useState<FileAction | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<OpenFile | null>(null);
  const content = useRef("");
  const editorDocuments = useRef(new EditorDocuments());
  const [dirty, setDirty] = useState(false);
  // The files open as tabs, in the order they were opened; one of them is in the editor. A tab left with unsaved text
  // keeps it here until it is shown again, saved or closed.
  // An installed package's file is not kept between sessions: it opens again from its definition.
  const [tabs, setTabs] = useState<string[]>(() => (session.current.tabs ?? (session.current.file ? [session.current.file] : [])).filter((path) => !isLibraryPath(path)));
  const unsaved = useRef(buffersOf(projectId).unsaved);
  /** Each open notebook as it was last read or saved, which its unsaved text began from. */
  const bases = useRef(buffersOf(projectId).bases);
  /** Whose outputs of each cell are the newest in the notebook that is open. */
  const newest = useRef<NewestOutputs>(new Map());
  const editing = useRef<{ open: OpenFile | null; dirty: boolean }>({ open: null, dirty: false });
  editing.current = { open, dirty };
  // The centre shows a file, or the assistant's browser live as a tab of its own, which comes up when the assistant opens a
  // page and stays until it is closed.
  const [centre, setCentre] = useState<"editor" | "browser">("editor");
  const [browserTab, setBrowserTab] = useState(false);
  const browser = useAgentBrowser();
  const browsing = Boolean(browser.state?.open);
  useEffect(() => {
    if (!browsing) return;
    setBrowserTab(true);
    setCentre("browser");
  }, [browsing]);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [selection, setSelection] = useState<WorkspaceFocus["selection"]>(null);
  const [experiment, setExperiment] = useState<ExperimentDraft | null>(null);
  const [command, setCommand] = useState("");
  const [run, setRun] = useState<ExperimentRun | null>(null);
  const [samples, setSamples] = useState<SampleItem[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [selectedOffset, setSelectedOffset] = useState<number | null>(null);
  const [errorOutput, setErrorOutput] = useState("");

  const [findingText, setFindingText] = useState("");
  const [findingKind, setFindingKind] = useState<FindingKind>("observation");
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<Panel>(PANEL.run);
  const { lists, refresh } = useResearchLists(projectId, SIDEBAR_LISTS, notify);
  const sidebar = { questions: lists.questions ?? [], models: lists.models ?? [], drafts: lists.experiments ?? [], versions: lists.versions ?? [] };

  const remember = useCallback(
    (changes: Partial<typeof session.current>, typing = false) => {
      if (!mounted.current) return;
      session.current = { ...session.current, ...changes };
      Object.assign(pendingSession.current, changes);
      storage.schedule();
      if (!typing) storage.flush();
    },
    [storage],
  );
  useEffect(() => remember({ tabs }), [remember, tabs]);

  /** A folder's entries, or null when it is gone or is not a folder. */
  const readFolder = useCallback(
    async (path: string): Promise<TreeEntry[] | null> => {
      try {
        const view = await service.readSource(projectId, path);
        return view.kind === "directory" ? view.entries : null;
      } catch {
        return null;
      }
    },
    [projectId],
  );

  // Open folders are read when they are first shown.
  const pending = foldersToRead(tree).join("\n");
  useEffect(() => {
    if (!pending) return undefined;
    let live = true;
    const paths = pending.split("\n");
    void Promise.all(paths.map(async (path) => [path, await readFolder(path)] as const)).then((read) => {
      if (live) setTree((current) => refreshed(current, Object.fromEntries(read)));
    });
    return () => {
      live = false;
    };
  }, [pending, readFolder]);

  // Which folders are open is kept on this device, so the tree reopens as it was.
  useEffect(() => {
    if (JSON.stringify(session.current.treeOpen ?? []) !== JSON.stringify(tree.open)) remember({ treeOpen: [...tree.open] });
  }, [tree.open, remember]);

  // A turn of the assistant, a run, or another program may add, move or remove files: what is shown is read again.
  const shownTree = useRef(tree);
  shownTree.current = tree;
  const readShownFolders = useMemo(() => coalesce(async () => {
    const shown = Object.keys(shownTree.current.folders);
    await Promise.all(shown.map(async (path) => [path, await readFolder(path)] as const)).then((read) => setTree((latest) => refreshed(latest, Object.fromEntries(read))));
  }), [readFolder]);
  useEffect(() => {
    const stopFiles = desktop.live.onChange(readShownFolders);
    const stopRecords = desktop.live.onResearchChange(readShownFolders, "source", "runs");
    // Files changed outside the app, in a terminal or an editor, show when the window comes back.
    window.addEventListener("focus", readShownFolders);
    return () => {
      stopFiles();
      stopRecords();
      window.removeEventListener("focus", readShownFolders);
    };
  }, [readShownFolders]);

  // Finding a file by name searches the whole project, not only the folders read so far.
  useEffect(() => {
    const query = fileQuery.trim();
    if (!query) {
      // Back to the tree, which may have missed files made meanwhile.
      setFoundFiles(null);
      readShownFolders();
      return undefined;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      desktop.projects
        .files(projectId, query)
        .then((paths) => live && setFoundFiles(paths))
        .catch(() => live && setFoundFiles([]));
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [fileQuery, projectId, readShownFolders]);

  /** The chosen panel's tab stands clear of the fade at the end of a row that is too narrow for all of them. */
  const showPanelTab = useCallback((tab: HTMLElement | null) => tab?.scrollIntoView({ block: "nearest", inline: "center" }), []);
  /** Keeps the tab of the file one is on in view, however many are open; again when it grows by the dot of what is not saved. */
  const showTab = useCallback((tab: HTMLElement | null) => tab?.scrollIntoView({ block: "nearest", inline: "nearest" }), [dirty]);

  const openFile = useCallback(
    async (path: string, background?: SourceView, discard = false) => {
      if (!mounted.current || (background && pendingTab.current)) return;
      const before = editing.current.open;
      pendingTab.current = null;
      if (!background && !discard && before?.path === path) {
        setCentre("editor");
        setSelectedPath(path);
        opening.current++;
        return;
      }
      const request = ++opening.current;
      const previous = content.current;
      // Capture the outgoing text at the switch, including typing while the new file was being read.
      const switchTab = (next: OpenFile, changed = false) => {
        const leaving = editing.current;
        if (leaving.open && leaving.open.path !== path && leaving.dirty && !leaving.open.document) {
          unsaved.current.set(leaving.open.path, { content: content.current, revision: leaving.open.revision });
        }
        editing.current = { open: next, dirty: changed };
        content.current = next.initial;
        setOpen(next);
        setDirty(changed);
        setSelection(null);
        setConflict(false);
        if (!background) {
          setSelectedPath(path);
          setCentre("editor");
          setTabs((current) => (current.includes(path) ? current : [...current, path]));
        }
      };
      const generation = (before?.generation ?? 0) + 1;
      if (isLibraryPath(path)) {
        const text = languageServices.current?.libraryText(path);
        if (text === undefined) {
          notify(t("Open it again from its definition with F12."));
          setTabs((current) => current.filter((item) => item !== path));
          return;
        }
        switchTab({ path, initial: text, revision: null, generation, readOnly: true });
        storage.flush();
        return;
      }
      try {
        if (!background) pendingTab.current = path;
        const view = background ?? await service.readSource(projectId, path);
        if (request !== opening.current || view.kind === "directory") return;
        if (discard && (before !== editing.current.open || previous !== content.current)) return;
        if (view.kind === "document") {
          switchTab({ path, initial: "", revision: view.revision, generation, document: { mime: view.mime, data: view.data } });
          setTree((current) => revealed(current, path));
          remember({ file: path });
          return;
        }
        const draft = session.current.draft;
        const kept = discard ? undefined : unsaved.current.get(path) ?? (draft?.file === path ? draft : undefined);
        unsaved.current.delete(path);
        let buffer = restoreBuffer(view, kept);
        // The assistant may have run or changed a notebook while its tab was left, which asks nothing of the person as long as
        // both fit together.
        const from = bases.current.get(path);
        if (buffer.conflict && isNotebookPath(path) && from?.revision === buffer.revision) {
          const newer = await newestOnReturn(projectId, path, notebookCellKeys(view.content));
          if (request !== opening.current) {
            if (kept) unsaved.current.set(path, kept);
            return;
          }
          const merged = mergeNotebooks(from.content, buffer.initial, view.content, newer);
          if (merged !== null) buffer = { initial: merged, dirty: merged !== view.content, revision: view.revision, conflict: false };
        }
        switchTab({ path, initial: buffer.initial, revision: buffer.revision, generation }, buffer.dirty);
        if (isNotebookPath(path) && !buffer.conflict) bases.current.set(path, { content: view.content, revision: view.revision });
        setConflict(buffer.conflict);
        setTree((current) => revealed(current, path));
        remember({ file: path, ...(!buffer.dirty && draft?.file === path ? { draft: undefined } : {}) });
      } catch (error) {
        if (request === opening.current) notify(messageOf(error));
      } finally {
        if (request === opening.current) pendingTab.current = null;
      }
    },
    [notify, projectId, remember, storage],
  );

  const languageServices = useRef<LanguageServices | null>(null);
  if (!languageServices.current) languageServices.current = new LanguageServices(service, projectId, openFile, notify);
  languageServices.current.callbacks(openFile, notify);
  useEffect(() => {
    const services = languageServices.current;
    return () => services?.close();
  }, []);

  /** A rename keeps the buffer in memory, including unsaved edits, while its saved file moves on disk. */
  function beginRename(path: string) {
    if (saving) return;
    const current = editing.current.open;
    const revision = current?.path === path ? current.revision : unsaved.current.get(path)?.revision;
    setFileAction({ kind: "rename", path, revision });
  }

  /** Creates a file or moves its saved bytes, then updates every local reference without discarding a draft. */
  async function applyFileAction(path: string) {
    if (!fileAction) return;
    if (fileAction.kind === "create") {
      const made = await service.writeSource(projectId, path, newFileContent(path), null);
      path = made.path;
      setFileQuery("");
      await openFile(path);
    } else {
      const from = fileAction.path;
      const moved = await service.renameSource(projectId, from, path, fileAction.revision);
      languageServices.current?.forget(from);
      path = moved.path;
      const kept = unsaved.current.get(from);
      if (kept) { unsaved.current.delete(from); unsaved.current.set(path, kept); }
      const base = bases.current.get(from);
      if (base) { bases.current.delete(from); bases.current.set(path, { ...base, revision: moved.revision ?? base.revision }); }
      const current = editing.current;
      if (pendingTab.current === from) {
        pendingTab.current = null;
        opening.current++;
      }
      if (current.open?.path === from) {
        const next = { ...current.open, path, initial: content.current, revision: moved.revision ?? current.open.revision, generation: current.open.generation + 1 };
        editing.current = { ...current, open: next };
        setOpen(next);
        setConflict(false);
      }
      setTabs((current) => current.map((tab) => tab === from ? path : tab));
      const renamed = renamedFileSession(session.current, from, path);
      remember({ file: renamed.file, tabs: renamed.tabs, draft: renamed.draft });
      setSelectedPath(path);
      setFileQuery("");
    }
    setTree((current) => revealed(current, path));
    await readShownFolders();
  }

  // Changing the selected run retires its outstanding requests, including a pending More click.
  const choice = useRef(0);
  const selectedRun = useRef<{ id: string; pages: SamplePages; refresh: () => Promise<void> } | null>(null);
  const readSamples = useCallback(async (id: string, pages: SamplePages, more = false) => {
    await pages.read((cursor) => service.samples(projectId, id, cursor), more);
    if (selectedRun.current?.pages !== pages) return;
    setSamples(pages.items);
    setNextCursor(pages.next);
    setSelectedOffset((current) => current !== null && pages.items.some((item) => item.offset === current) ? current : pages.items[0]?.offset ?? null);
  }, [projectId]);

  const selectRun = useCallback((selected: ExperimentRun | null) => {
    selectedRun.current = null;
    setRun(selected);
    setSamples([]);
    setSelectedOffset(null);
    setNextCursor(null);
    setErrorOutput("");
    if (!selected) return;
    const { id } = selected;
    const pages = new SamplePages();
    const refresh = coalesce(async () => {
      if (selectedRun.current?.pages !== pages) return;
      const found = await service.run(projectId, id);
      if (selectedRun.current?.pages !== pages) return;
      setRun(found);
      const log = service.log(projectId, id, "stderr").then(({ text }) => {
        if (selectedRun.current?.pages === pages) setErrorOutput(text);
      });
      await Promise.all([readSamples(id, pages), log]);
    });
    selectedRun.current = { id, pages, refresh };
    void refresh().catch((error) => {
      if (selectedRun.current?.pages === pages) notify(messageOf(error));
    });
  }, [notify, projectId, readSamples]);

  /** Puts the experiment bar on an experiment, with its command and its newest run; null starts a new one on the next run. */
  const chooseExperiment = useCallback(
    async (id: string | null) => {
      const request = ++choice.current;
      try {
        const drafts = (await service.experiments(projectId)).items;
        if (choice.current !== request) return;
        const chosen = drafts.find((item) => item.id === id) ?? null;
        setExperiment(chosen);
        setCommand(chosen?.command ?? "");
        remember({ experimentId: chosen?.id });
        const newest = chosen ? (await service.runs(projectId)).items.filter((item) => item.experimentId === chosen.id).at(-1) : undefined;
        if (choice.current === request) selectRun(newest ?? null);
      } catch (error) {
        notify(messageOf(error));
      }
    },
    [notify, projectId, selectRun, remember],
  );

  // Another screen may ask for a file to be opened here, or for an experiment to be the one the bar runs.
  useEffect(
    () =>
      service.onOpen((target) => {
        if (target.kind === "file") void openFile(target.path);
        if (target.kind === "experiment") void chooseExperiment(target.experimentId);
      }),
    [chooseExperiment, openFile],
  );

  // Reopens what was open: records come from the project, the rest from this device.
  useEffect(() => {
    choice.current = 0;
    if (session.current.file) void openFile(session.current.file);
    return () => {
      selectedRun.current = null;
      choice.current++;
    };
    // Only when the workspace opens.
  }, []);

  // Reuse the sidebar's first read. Later events must not reset an edited command. The run waits for the experiment, so
  // the panels never show one experiment's run under another's name.
  const restoredExperiment = useRef(false);
  useEffect(() => {
    if (!lists.experiments || restoredExperiment.current || choice.current !== 0) return;
    restoredExperiment.current = true;
    const chosen = lists.experiments.find((item) => item.id === session.current.experimentId) ?? lists.experiments.at(-1) ?? null;
    setExperiment(chosen);
    setCommand(chosen?.command ?? "");
    // Choosing another experiment, or leaving the workspace, moves `choice` on and retires this read.
    void service.runs(projectId).then(({ items }) => {
      const last = choice.current === 0 ? reopenedRun(items, chosen?.id ?? null, session.current.runId) : null;
      if (last) selectRun(last);
    }).catch((error) => {
      if (choice.current === 0) notify(messageOf(error));
    });
  }, [lists.experiments]);

  // Run events carry status changes. Output files also grow between events.
  const activeRunId = run && isRunActive(run.status) ? run.id : null;
  const refreshRun = useCallback((id: string) => {
    const active = selectedRun.current;
    if (active?.id === id) void active.refresh().catch(() => {});
  }, []);
  useEffect(() => {
    if (!activeRunId) return;
    const refresh = () => refreshRun(activeRunId);
    const stopListening = desktop.live.onResearchChange(refresh, "runs");
    const stopPolling = pollWithStatus(desktop.live, refresh, panel === PANEL.samples ? 4000 : 15_000);
    return () => {
      stopListening();
      stopPolling();
    };
  }, [activeRunId, refreshRun, panel]);

  // A turn of the assistant may have changed the open file: follow it, unless there is unsaved text to protect.
  useEffect(() => {
    if (!open || dirty || open.readOnly) return undefined;
    let live = true;
    const refresh = coalesce(async () => {
      if (pendingTab.current) return;
      const request = opening.current;
      const view = await service.readSource(projectId, open.path);
      if (!live || writingFile.current || request !== opening.current || !canReload(open, editing.current)) return;
      if (view.kind !== "directory" && view.revision !== open.revision) await openFile(open.path, view);
    });
    const check = () => void refresh().catch(() => {});
    const stop = desktop.live.onChange(check);
    const stopSource = desktop.live.onResearchChange(check, "source");
    return () => {
      live = false;
      stop();
      stopSource();
    };
  }, [dirty, open, openFile, projectId]);

  /**
   * Saves a notebook the assistant's runs or edits changed on disk meanwhile, as one file with both sides' changes, and shows
   * it. "apart" when they do not fit together, and the person has to choose; "large" when the two would make a file too large
   * to open.
   */
  const saveTogether = useCallback(
    async (file: OpenFile, mine: string): Promise<"saved" | "apart" | "large"> => {
      const base = bases.current.get(file.path);
      if (!isNotebookPath(file.path) || !base || base.revision !== file.revision) return "apart";
      const ranLast = newest.current;
      const theirs = await service.readSource(projectId, file.path);
      const merged = theirs.kind === "file" ? mergeNotebooks(base.content, mine, theirs.content, ranLast) : null;
      if (merged === null || theirs.kind !== "file") return "apart";
      if (tooLarge(merged)) return "large";
      const saved = await service.writeSource(projectId, file.path, merged, theirs.revision);
      if (!mounted.current || editing.current.open !== file || content.current !== mine) {
        // What was typed while it was being saved is still unsaved, and meets the new file at the next save. It grew from
        // what has just been saved, not from what the notebook was before.
        if (bases.current.has(file.path)) bases.current.set(file.path, { content: mine, revision: base.revision });
        return "saved";
      }
      const next = { ...file, initial: merged, revision: saved.revision, generation: file.generation + 1 };
      bases.current.set(file.path, { content: merged, revision: saved.revision });
      editing.current = { open: next, dirty: false };
      content.current = merged;
      setOpen(next);
      setDirty(false);
      setConflict(false);
      if (session.current.draft?.file === file.path) remember({ draft: undefined });
      return "saved";
    },
    [projectId, remember],
  );

  const save = useCallback(
    async (force = false) => {
      if (!open || open.document || open.readOnly) return true;
      if (isNotebookPath(open.path) && tooLarge(content.current)) {
        notify(TOO_LARGE);
        return false;
      }
      if (writingFile.current || editing.current.open !== open) return false;
      writingFile.current = true;
      const writing = content.current;
      setSaving(true);
      try {
        let revision = open.revision;
        if (force) {
          const latest = await service.readSource(projectId, open.path);
          revision = latest.kind === "file" ? latest.revision : null;
        }
        if (!mounted.current || editing.current.open !== open) return false;
        const saved = await service.writeSource(projectId, open.path, writing, revision);
        if (isNotebookPath(open.path)) bases.current.set(open.path, { content: writing, revision: saved.revision });
        if (!mounted.current) {
          const kept = unsaved.current.get(open.path);
          if (kept?.content === writing) unsaved.current.delete(open.path);
          else if (kept?.revision === open.revision) kept.revision = saved.revision;
          return false;
        }
        languageServices.current?.saved(open.path, writing);
        if (editing.current.open !== open) {
          const kept = unsaved.current.get(open.path);
          if (kept && kept.revision === open.revision) {
            if (kept.content === writing) unsaved.current.delete(open.path);
            else kept.revision = saved.revision;
            if (session.current.draft?.file === open.path) remember({ draft: afterWrite(open.path, writing, kept.content, saved.revision, LARGEST_DRAFT).draft });
          }
          return false;
        }
        const result = afterWrite(open.path, writing, content.current, saved.revision, LARGEST_DRAFT);
        const updated = { ...open, revision: saved.revision };
        editing.current = { open: updated, dirty: result.dirty };
        setOpen(updated);
        setDirty(result.dirty);
        setConflict(false);
        if (result.dirty || session.current.draft?.file === open.path) remember({ draft: result.draft });
        return !result.dirty;
      } catch (error) {
        if (!isConflict(error)) {
          notify(messageOf(error));
          return false;
        }
        const together = await saveTogether(open, writing).catch(() => "apart" as const);
        if (together === "large") notify(TOO_LARGE);
        // Its tab may have been left meanwhile. What was not saved is kept, and asked about when the person comes back.
        const here = editing.current.open?.path === open.path;
        if (together === "apart") {
          if (here) setConflict(true);
          else notify(messageOf(error));
        }
        return together === "saved" && here && !editing.current.dirty;
      } finally {
        writingFile.current = false;
        setSaving(false);
      }
    },
    [notify, open, projectId, remember, saveTogether],
  );

  const handleEdit = useCallback(
    (next: string) => {
      const shown = editing.current.open;
      if (shown?.path !== open?.path) {
        // A cell printed while the person went to another file: this is still the notebook's text.
        if (shown && open) unsaved.current.set(open.path, { content: next, revision: unsaved.current.get(open.path)?.revision ?? open.revision });
        return;
      }
      editing.current.dirty = true;
      content.current = next;
      setDirty(true);
      if (open) remember({ draft: next.length <= LARGEST_DRAFT ? { file: open.path, content: next, revision: open.revision } : undefined }, true);
    },
    [open, remember],
  );

  /** Closes a file's tab, asking first when it holds unsaved text; the next tab, or the one before, takes its place. */
  async function closeTab(path: string) {
    const active = open?.path === path;
    if ((active ? dirty : unsaved.current.has(path)) && !(await askToConfirm(t("{file} has changes that are not saved. Close it and lose them?", { file: path })))) return;
    if (pendingTab.current === path) {
      pendingTab.current = null;
      opening.current++;
    }
    unsaved.current.delete(path);
    bases.current.delete(path);
    languageServices.current?.forget(path);
    if (isNotebookPath(path)) closeNotebook(projectId, path);
    const next = tabAfterClosing(tabs, path);
    setTabs((current) => current.filter((item) => item !== path));
    if (session.current.draft?.file === path) remember({ draft: undefined });
    if (!active) return;
    opening.current++;
    pendingTab.current = null;
    editing.current = { open: null, dirty: false };
    setOpen(null);
    if (next) {
      // Nothing of the closed file is kept: its text was given up above.
      setDirty(false);
      await openFile(next);
      return;
    }
    content.current = "";
    setDirty(false);
    setConflict(false);
    setSelection(null);
    remember({ file: undefined });
  }

  async function startRun() {
    if (!command.trim()) {
      notify(t("Enter the command that runs this experiment."));
      return;
    }
    const request = ++choice.current;
    setBusy(true);
    try {
      if (dirty && !(await save())) return;
      const code = open ? [open.path] : [];
      // Another screen may have changed the draft since this one read it.
      const latest = (await service.experiments(projectId)).items;
      let draft = latest.find((item) => item.id === experiment?.id) ?? experiment;
      if (!draft) {
        draft = await service.createExperiment(projectId, { title: t("Experiment in {project}", { project: props.project.name }), command, inputs: { code } });
      } else if (draft.command !== command || !draft.inputs?.code?.length) {
        draft = await service.updateExperiment(projectId, draft, { command, inputs: { ...draft.inputs, code: draft.inputs?.code?.length ? draft.inputs.code : code } });
      }
      if (request !== choice.current) return;
      setExperiment(draft);
      remember({ experimentId: draft.id });
      const version = await service.freeze(projectId, draft.id);
      if (request !== choice.current) return;
      const started = await service.startRun(projectId, version.id, crypto.randomUUID());
      if (request !== choice.current) return;
      remember({ runId: started.id });
      selectRun(started);
      setPanel(PANEL.run);
    } catch (error) {
      notify(messageOf(error));
    } finally {
      setBusy(false);
    }
  }



  async function moreSamples() {
    const active = selectedRun.current;
    if (!active || active.id !== run?.id || nextCursor === null) return;
    try {
      await readSamples(active.id, active.pages, true);
    } catch (error) {
      notify(messageOf(error));
    }
  }

  async function addFinding() {
    if (!findingText.trim()) return;
    try {
      await service.addFinding(projectId, findingText.trim(), findingKind, run ? [run.id] : []);
      setFindingText("");
      await refresh("findings");
    } catch (error) {
      notify(messageOf(error));
    }
  }

  const selected = samples.find((item) => item.offset === selectedOffset) ?? null;
  useEffect(() => {
    onFocus({ file: open?.path ?? null, selection, run, errorOutput, sample: selected });
  }, [errorOutput, onFocus, open?.path, run, selected, selection]);

  const rows = treeRows(tree);
  const focused = Math.min(focusedRow, Math.max(rows.length - 1, 0));
  const toggleFolder = (path: string, opened?: boolean) => setTree((current) => toggled(current, path, opened));
  const focusRow = (index: number) => {
    setFocusedRow(index);
    treeRef.current?.querySelectorAll<HTMLElement>("[role=treeitem]")[index]?.focus();
  };
  const onTreeKey = (event: React.KeyboardEvent) => {
    if ((event.target as HTMLElement).closest("button")) return;
    if (event.key === "F2" && rows[focused]?.entry.kind === "file") {
      event.preventDefault(); beginRename(rows[focused].entry.path); return;
    }
    const move = keyMove(rows, focused, event.key);
    if (move.kind === "none") return;
    event.preventDefault();
    if (move.kind === "focus") focusRow(move.index);
    else if (move.kind === "toggle") toggleFolder(move.path, move.open);
    else void openFile(move.path);
  };
  const fileTree = (
    <div ref={treeRef} role="tree" aria-label={t("Files")} className="flex flex-col" onKeyDown={onTreeKey}>
      {rows.map((row, index) => {
        const isFolder = row.entry.kind === "directory";
        const current = open?.path === row.entry.path;
        return (
          <div
            key={row.entry.path}
            role="treeitem"
            aria-level={row.depth}
            aria-expanded={isFolder ? row.expanded : undefined}
            aria-selected={current}
            tabIndex={index === focused ? 0 : -1}
            title={row.entry.path}
            className={classes(TREE_ROW, row.generated && "text-muted-foreground", current ? CHOSEN_ROW : "hover:bg-muted")}
            style={{ paddingLeft: 5 + (row.depth - 1) * 14 }}
            onFocus={() => { setFocusedRow(index); setSelectedPath(row.entry.path); }}
            onClick={() => {
              setFocusedRow(index);
              setSelectedPath(row.entry.path);
              if (isFolder) toggleFolder(row.entry.path);
              else void openFile(row.entry.path);
            }}
          >
            <span aria-hidden="true" className="size-3.5 flex-none text-(--subtle)">
              {isFolder ? <ChevronMark className={classes("size-3.5 transition-transform", row.expanded && "rotate-90")} /> : null}
            </span>
            <span className="min-w-0 truncate">{row.entry.name}</span>
            {!isFolder ? (
              <button type="button" className="ml-auto hidden size-6 flex-none cursor-pointer place-items-center rounded-sm text-muted-foreground group-focus-within:grid group-hover:grid hover:bg-muted hover:text-foreground" aria-label={t("Rename {file}", { file: row.entry.path })} title={t("Rename file")} disabled={saving} onClick={(event) => { event.stopPropagation(); beginRename(row.entry.path); }}>
                <PencilMark className="size-3.5" />
              </button>
            ) : null}
            {row.loading ? <span className="ml-auto flex-none font-sans text-2xs text-muted-foreground">{t("Loading…")}</span> : null}
          </div>
        );
      })}
    </div>
  );
  const searchBox = useRef<HTMLInputElement>(null);
  /** Both entry points create files in the selected folder. */
  function newFile() {
    const selected = rows.find((row) => row.entry.path === selectedPath)?.entry;
    const folder = selected?.kind === "directory" ? selected.path : parentOf(selectedPath ?? open?.path ?? "");
    setFileAction({ kind: "create", path: folder === "." ? "" : `${folder}/` });
  }

  const files = (
    <nav className="flex min-h-0 flex-1 flex-col bg-panel" aria-label={t("Project")} data-tour="workspace-files">
      <div className={classes(HEAD, "justify-between gap-2 pr-2 pl-3.5")}>
        <h2 className="text-sm font-semibold">{t("Files")}</h2>
        <div className="flex">
          <Button variant="ghost" size="icon-small" className="text-muted-foreground" title={t("New file")} aria-label={t("New file")} disabled={saving} onClick={newFile}><PlusMark /></Button>
          <Button variant="ghost" size="icon-small" className="text-muted-foreground" title={t("Rename file")} aria-label={t("Rename file")} disabled={saving || !selectedPath || rows.some((row) => row.entry.path === selectedPath && row.entry.kind === "directory")} onClick={() => { if (selectedPath) beginRename(selectedPath); }}><PencilMark /></Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-1.5 pt-2 pb-4 [&>*]:shrink-0">
        <section className="flex flex-col gap-2">
          <Input ref={searchBox} className="mx-0.5 h-7 w-auto px-2 text-xs" value={fileQuery} placeholder={t("Find a file")} aria-label={t("Find a file")} onChange={(event) => setFileQuery(event.target.value)} />
          {foundFiles ? (
            foundFiles.length ? (
              <div className="flex flex-col" role="list" aria-label={t("Files found")}>
                {foundFiles.map((path) => {
                  const folder = parentOf(path);
                  return (
                    // The name first: at the end of a long path it would be what is cut off.
                    <button type="button" role="listitem" key={path} title={path} aria-label={path} className={classes(TREE_ROW, "cursor-pointer gap-2", open?.path === path ? CHOSEN_ROW : "hover:bg-muted")} onClick={() => void openFile(path)}>
                      <span className="max-w-full flex-none truncate">{path.split("/").pop()}</span>
                      {folder !== "." ? <span className="min-w-0 truncate text-muted-foreground">{folder}</span> : null}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className={classes(MUTED, "px-2")}>{t("No file matches.")}</p>
            )
          ) : (
            fileTree
          )}
        </section>
        {sidebar.drafts.length ? (
          <SideSection title={t("Experiments")}>
            {[...sidebar.drafts].reverse().slice(0, 4).map((item) => (
              <button type="button" key={item.id} className={classes(ENTRY, item.id === experiment?.id ? CHOSEN_ROW : "hover:bg-muted")} title={item.title} onClick={() => { service.open(projectId, { kind: "experiment", experimentId: item.id }); props.go("Experiments"); }}>
                <span className="line-clamp-3 min-w-0 wrap-anywhere">{item.title}</span>
              </button>
            ))}
          </SideSection>
        ) : null}
        {sidebar.questions.length ? (
          <SideSection title={t("Questions")} count={sidebar.questions.length}>
            {[...sidebar.questions].reverse().slice(0, 3).map((item) => (
              <button type="button" key={item.id} className={classes(ENTRY, "hover:bg-muted")} title={item.title} onClick={() => props.go("Home")}>
                <span className="line-clamp-3 min-w-0 wrap-anywhere">{item.title}</span>
              </button>
            ))}
            {sidebar.questions.length > 3 ? (
              <button type="button" className={classes(ENTRY, "text-muted-foreground hover:bg-muted hover:text-foreground")} onClick={() => props.go("Home")}>
                {t("All {count} questions", { count: sidebar.questions.length })}
              </button>
            ) : null}
          </SideSection>
        ) : null}
        <SideSection title={t("Models")}>
          <button type="button" className={classes(ENTRY, "hover:bg-muted")} onClick={() => props.go("Lineage")}>
            {sidebar.models.length === 1 ? t("Lineage · 1 node") : t("Lineage · {count} nodes", { count: sidebar.models.length })}
          </button>
        </SideSection>
      </div>
    </nav>
  );

  // The bar speaks of the run of the experiment it is on, and of that run's version.
  const shown = runOfExperiment(run, experiment?.id ?? null);
  const shownVersion = shown ? sidebar.versions.find((item) => item.id === shown.versionId) : undefined;
  const runVersion = run ? sidebar.versions.find((item) => item.id === run.versionId) : undefined;

  const lower = (
    <div className="flex min-h-0 flex-1 flex-col bg-panel" data-tour="workspace-panels">
      {/* What to look at, then the experiment it is of and what runs it: one row where the pane is wide enough for both, two where it is not. */}
      <div className="results-head">
        <Tabs value={panel} onValueChange={(next) => setPanel(String(next))} className="results-tabs">
          <TabsList aria-label={t("Results")} className="h-full items-stretch gap-[inherit] rounded-none bg-transparent p-0">
            {PANELS.map((name) => <TabsTrigger key={name} value={name} ref={name === panel ? showPanelTab : undefined} className={RESULT_TAB}>{name}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        <div className="results-run" role="group" aria-label={t("Run an experiment")}>
          {/* The name's box reaches past its words by its own padding, so that they keep the pane's edge. */}
          <div className="-ml-2 flex max-w-[22rem] min-w-0 items-center">
            <Choice
              ariaLabel={t("Experiment")}
              triggerClassName="h-7 w-auto max-w-full border-transparent bg-transparent pr-1.5 pl-2 font-medium hover:bg-muted"
              value={experiment?.id ?? NEW_EXPERIMENT}
              options={[...[...sidebar.drafts].reverse().map((item) => ({ value: item.id, label: item.title })), { value: NEW_EXPERIMENT, label: t("New experiment"), separated: sidebar.drafts.length > 0 }]}
              onChange={(id) => void chooseExperiment(id === NEW_EXPERIMENT ? null : id)}
            />
            {experiment ? (
              <Button variant="ghost" size="icon-small" className="text-muted-foreground" title={t("Open in Experiments")} aria-label={t("Open in Experiments")} onClick={() => { service.open(projectId, { kind: "experiment", experimentId: experiment.id }); props.go("Experiments"); }}>
                <OpenMark />
              </Button>
            ) : null}
          </div>
          {shown && isRunActive(shown.status) ? (
            <div className="ml-auto flex flex-none items-center gap-3 text-xs" aria-live="polite" title={command}>
              {/* The samples so far are in the Run tab; the bar keeps to what fits beside the tabs. */}
              <span className="flex items-center gap-2">
                <span className={"health-" + runHealth(shown)}>{runStatusLabel(shown.status)}</span>
                {shownVersion ? <span className="text-muted-foreground">v{shownVersion.number}</span> : null}
              </span>
              <RunControls compact projectId={projectId} run={shown} changed={() => void refreshRun(shown.id)} notify={notify} />
            </div>
          ) : (
            <div className="flex min-w-0 flex-[1_1_300px] items-center gap-2">
              <label className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-input bg-field px-2 focus-within:border-primary focus-within:ring-3 focus-within:ring-(--focus)">
                <span aria-hidden="true" className="font-mono text-xs text-muted-foreground select-none">$</span>
                <input className="h-full min-w-0 flex-1 border-0 bg-transparent font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground" aria-label={t("Command that runs the experiment")} data-tour="workspace-command" placeholder="python probe.py" title={command} value={command} spellCheck={false} onChange={(event) => { restoredExperiment.current = true; setCommand(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter" && !busy && !event.nativeEvent.isComposing && event.keyCode !== 229) void startRun(); }} />
              </label>
              <Button size="small" data-tour="workspace-run" disabled={busy} title={t("Freezes the code and settings as a version (the last one, when nothing changed) and runs it once.")} onClick={() => void startRun()}>
                <PlayMark className="-ml-1 size-3.5" />
                {busy ? t("Starting…") : t("Freeze and run")}
              </Button>
            </div>
          )}
        </div>
      </div>
      {/* The samples tab scrolls its list and its preview apart, so it fills the panel instead of scrolling it. */}
      <div className={classes("min-h-0 flex-1", panel === PANEL.samples || panel === PANEL.terminal ? "overflow-hidden border-t border-border" : "overflow-auto px-3.5 pt-0.5 pb-4")} role="tabpanel" aria-label={panel}>
        {panel === PANEL.run ? <WorkspaceRunSummary run={run} runVersion={runVersion ?? null} stated={Boolean(shown && isRunActive(shown.status))} sampleCount={samples.length} errorOutput={errorOutput} /> : null}
        {panel === PANEL.samples ? (
          <WorkspaceSamplesPanel
            run={run}
            samples={samples}
            selected={selected}
            selectedOffset={selectedOffset}
            nextCursor={nextCursor}
            onSelect={setSelectedOffset}
            onMore={() => void moreSamples()}
          />
        ) : null}
        {panel === PANEL.findings ? (
          <WorkspaceFindingsPanel
            findings={lists.findings ?? []}
            findingText={findingText}
            findingKind={findingKind}
            onTextChange={setFindingText}
            onKindChange={setFindingKind}
            onAdd={() => void addFinding()}
          />
        ) : null}
        {panel === PANEL.resources ? (run ? <Resources key={run.id} projectId={projectId} run={run} notify={notify} /> : <p className={MUTED}>{t("Run the experiment to see what it costs.")}</p>) : null}
        {panel === PANEL.artifacts ? <Artifacts key={run?.id ?? projectId} projectId={projectId} runId={run?.id} notify={notify} go={props.go} /> : null}
        {panel === PANEL.activations ? (
          run && selected?.sample ? (
            <LookInside key={`${run.id}:${selected.sample.sampleId}`} projectId={projectId} runId={run.id} sampleId={selected.sample.sampleId} modelId={selected.sample.modelId ?? null} models={sidebar.models} notify={notify} />
          ) : (
            <p className={MUTED}>{t("Choose a sample under Samples, then look inside it here.")}</p>
          )
        ) : null}
        <div hidden={panel !== PANEL.terminal} className="h-full">
          <Terminal folder={props.project.path} active={panel === PANEL.terminal} />
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {fileAction ? <FileActionDialog key={`${fileAction.kind}:${fileAction.path}`} action={fileAction} onSubmit={applyFileAction} onClose={() => setFileAction(null)} /> : null}
      <h1 className="sr-only">{open ? t("Workspace: {path}", { path: open.path }) : t("Workspace")}</h1>
      <Split id="files" side="left" size={224} minimum={140} label={t("Files")} pane={files}>
        {/* The centre's tabs: each open file, then the assistant's browser; the saved state of the file shown on the right. */}
        <div className={HEAD}>
          <div className="flex min-w-0 flex-1 scroll-px-6 items-center gap-0.5 self-stretch overflow-x-auto pr-6 pl-1.5 [scrollbar-width:none] [-webkit-mask-image:linear-gradient(90deg,#000_calc(100%-24px),transparent)] [mask-image:linear-gradient(90deg,#000_calc(100%-24px),transparent)] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={t("Open files")}>
            {tabs.map((path) => {
              const current = centre === "editor" && open?.path === path;
              const changed = current ? dirty : unsaved.current.has(path);
              return (
                <div key={path} ref={current ? showTab : undefined} className={classes(TAB, "max-w-[220px]", current ? CHOSEN_ROW : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
                  <button type="button" role="tab" aria-selected={current} title={isLibraryPath(path) ? path.slice(LIBRARY_PREFIX.length) : path} className={classes(TAB_NAME, "font-mono")} onClick={() => void openFile(path)}>
                    <span className="truncate">{path.split("/").pop()}</span>
                    {isLibraryPath(path) ? <span className="flex-none font-sans text-2xs text-muted-foreground">{t("read-only")}</span> : null}
                    {changed ? <span className="size-1.5 flex-none rounded-full bg-wait" aria-label={t("Not saved")} /> : null}
                  </button>
                  <button type="button" className={classes(TAB_CLOSE, !current && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")} aria-label={t("Close {file}", { file: path })} onClick={() => void closeTab(path)}>
                    <CloseMark className="size-3.5" />
                  </button>
                </div>
              );
            })}
            {browserTab ? (
              <div className={classes(TAB, centre === "browser" ? CHOSEN_ROW : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
                <button type="button" role="tab" aria-selected={centre === "browser"} title={browser.frame?.url ?? browser.state?.url} className={TAB_NAME} onClick={() => setCentre("browser")}>
                  {browsing ? <span className="size-1.5 flex-none animate-pulse rounded-full bg-info" aria-hidden="true" /> : null}
                  {t("Browser")}
                  {browserHost(browser.frame?.url ?? browser.state?.url) ? <span className="max-w-[120px] truncate text-muted-foreground">{browserHost(browser.frame?.url ?? browser.state?.url)}</span> : null}
                </button>
                <button type="button" className={classes(TAB_CLOSE, centre !== "browser" && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")} aria-label={t("Close the browser tab")} title={browsing ? t("Hides the tab; the assistant keeps browsing. Browser, on the right, shows it again.") : undefined} onClick={() => { setBrowserTab(false); setCentre("editor"); }}>
                  <CloseMark className="size-3.5" />
                </button>
              </div>
            ) : null}
            {!tabs.length && !browserTab ? <span className={classes(MUTED, "px-2")}>{t("No file open")}</span> : null}
          </div>
          <div className="flex flex-none items-center gap-1 pr-2 pl-3">
            {centre === "editor" && open ? <span className={classes(MUTED, "px-1")}>{open.document ? t("Read only") : saving ? t("Saving…") : dirty ? t("Not saved") : t("Saved")}</span> : null}
            {!browserTab ? (
              <Button variant="ghost" size="small" className="px-2 text-muted-foreground" title={t("Show the assistant's browser here")} onClick={() => { setBrowserTab(true); setCentre("browser"); }}>
                {browsing ? <span className="size-1.5 animate-pulse rounded-full bg-info" aria-hidden="true" /> : null}
                {t("Browser")}
              </Button>
            ) : null}
          </div>
        </div>
        {conflict && open ? (
          <Notice tone="wait" role="alert" className="flex flex-none flex-wrap items-center gap-2 rounded-none py-1.5 pr-2 whitespace-normal">
            <span className="min-w-0 flex-[1_1_200px]">{t("This file changed since you opened it.")}</span>
            <Button variant="outline" size="small" onClick={() => void openFile(open.path, undefined, true)}>
              {t("Reload theirs")}
            </Button>
            <Button variant="outline" size="small" onClick={() => void save(true)}>
              {t("Keep mine")}
            </Button>
          </Notice>
        ) : null}
        <Split id="lower" side="bottom" size={250} minimum={124} label={t("Results")} pane={lower}>
          {centre === "browser" ? <AgentBrowserView state={browser.state} frame={browser.frame} back={{ label: t("Back to the editor"), onClick: () => setCentre("editor") }} /> : null}
          {/* The editor stays mounted behind the browser, so its text, place and undo history are kept. */}
          <div className={classes("min-h-0 flex-1 flex-col", centre === "editor" ? "flex" : "hidden")}>
          {open?.document ? (
            <DocumentView key={`${open.path}:${open.generation}`} path={open.path} mime={open.document.mime} data={open.document.data} />
          ) : open && isNotebookPath(open.path) ? (
            <NotebookEditor
              key={open.path}
              projectId={projectId}
              path={open.path}
              generation={open.generation}
              initialContent={open.initial}
              onChange={handleEdit}
              onSave={() => void save()}
              onSelection={setSelection}
              notify={notify}
              go={props.go}
              newest={newest}
            />
          ) : open ? (
            <SourceEditor
              documentKey={`${open.path}:${open.generation}`}
              cacheKey={open.path}
              documents={editorDocuments.current}
              path={open.path}
              draft={dirty}
              languageServices={languageServices.current}
              onConfigureLanguageServer={() => props.go("Environment")}
              initialContent={open.initial}
              language={languageOf(open.path)}
              readOnly={open.readOnly}
              onChange={handleEdit}
              onSave={() => void save()}
              onSelection={setSelection}
            />
          ) : (
            <div className="m-auto flex min-h-0 flex-col items-center gap-1 overflow-y-auto p-5 text-center">
              <h2 className="study-heading">{t("Workspace")}</h2>
              <p className="text-muted-foreground">{t("Open a file to write it yourself.")}</p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <Button variant="outline" onClick={newFile} disabled={saving}>{t("New file")}</Button>
                <Button variant="outline" onClick={() => searchBox.current?.focus()}>{t("Find a file")}</Button>
              </div>
            </div>
          )}
          </div>
        </Split>
      </Split>
    </div>
  );
}
