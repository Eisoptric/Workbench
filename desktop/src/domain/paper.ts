/** Adapt the bundled paper experiment. Only the trusted template receives compiler options. */
export function paperScript(template: string, indexer: string) {
  const body = template
    .replace('"$COMPILER" -interaction=nonstopmode', '"$COMPILER" -no-shell-escape -synctex=1 -interaction=nonstopmode')
    .replace("    exit 0\nfi", indexer + "\n    exit 0\nfi");
  if (!body.includes("-no-shell-escape") || !body.includes(indexer)) throw new Error("Unsupported compiler template");
  return body;
}

/** Only plain, relative filenames can be passed to the compiler. */
export function validTexPath(path: string) {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*\.tex$/.test(path) && !path.split("/").some((s) => !s || s === "." || s === "..");
}

/** What counts as saved once a report takes the editor's place: the file opened there keeps its revision, so it can be saved over. */
export function savedAfterInsert<Saved extends { path: string; revision: string | null; content: string }>(saved: Saved, path: string) {
  return saved.path === path ? saved : { path, revision: null, content: "" };
}

export type Position = [number, number, number];

/** SyncTeX boxes are [line, page, distance from the top in PDF points]. */
export function nearest(rows: Position[], position: number, page?: number) {
  let best: Position | undefined;
  let distance = Infinity;
  for (const row of rows) {
    if (page !== undefined && page !== row[1]) continue;
    const delta = Math.abs(position - row[page === undefined ? 0 : 2]);
    if (delta < distance) {
      best = row;
      distance = delta;
    }
  }
  return best;
}
