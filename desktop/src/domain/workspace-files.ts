import type { ResearchSession } from "./research.js";

/** Renaming changes the open path, its tab and its draft together, leaving experiment references alone. */
export function renamedFileSession(session: ResearchSession, from: string, to: string): ResearchSession {
  return {
    ...session,
    file: session.file === from ? to : session.file,
    tabs: session.tabs?.map((path) => path === from ? to : path),
    draft: session.draft?.file === from ? { ...session.draft, file: to } : session.draft,
  };
}

/** A new notebook needs its document structure before its editor can open it; other files begin empty. */
export function newFileContent(path: string): string {
  return path.toLowerCase().endsWith(".ipynb")
    ? JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 2) + "\n"
    : "";
}

/** Text entered during a save is based on the newly written revision, and still needs saving. */
export function afterWrite(file: string, written: string, current: string, revision: string, limit: number) {
  const dirty = written !== current;
  return { dirty, draft: dirty && current.length <= limit ? { file, content: current, revision } : undefined };
}

/** A background read may replace only the unchanged buffer it started from. */
export function canReload(
  original: { path: string; generation: number; revision: string | null },
  current: { open: typeof original | null; dirty: boolean },
) {
  return !current.dirty && original.path === current.open?.path &&
    original.generation === current.open.generation && original.revision === current.open.revision;
}

/** A changed base revision raises a conflict but must never silently discard a tab's draft. */
export function restoreBuffer(view: { content: string; revision: string }, draft?: { content: string; revision: string | null }) {
  const initial = draft?.content ?? view.content;
  const dirty = initial !== view.content;
  const revision = dirty && draft ? draft.revision : view.revision;
  return { initial, dirty, revision, conflict: dirty && revision !== view.revision };
}
