import type { ExperimentDraft, ExperimentRun, Finding, FrozenVersion, Hypothesis, Question, ResearchArtifact } from "./research.js";
import type { Screen } from "./workbench.js";

/** Six stable work areas, with the legacy screen IDs still addressable from the palette and tours. */
export const areas = [
  { id: "overview", icon: "Home", pages: ["Home", "study", "replay"] },
  { id: "knowledge", icon: "Studio", pages: ["library", "map"] },
  { id: "experiments", icon: "Experiments", pages: ["Experiments", "Lineage", "trials", "compute", "monitor"] },
  { id: "analysis", icon: "Workspace", pages: ["Workspace", "Samples", "Data", "Inspect", "lab"] },
  { id: "publication", icon: "Tasks", pages: ["outputs", "figures", "manuscript", "peer", "handoff"] },
  { id: "lab", icon: "Environment", pages: ["Environment", "Tasks", "Protection"] },
] as const;
export type Destination = (typeof areas)[number]["pages"][number];
export type Subview = Exclude<Destination, Screen>;
export function areaOf(destination: Destination) {
  return areas.find((a) => a.pages.some((p) => p === destination))!;
}

export interface StudyRecords {
  questions: Question[];
  hypotheses: Hypothesis[];
  experiments: ExperimentDraft[];
  versions: FrozenVersion[];
  runs: ExperimentRun[];
  findings: Finding[];
}

/** A historical association takes priority over where a mutable experiment is filed today. */
export function indexStudy(data: StudyRecords, questionId: string) {
  const hypotheses = new Map(data.hypotheses.map((h) => [h.id, h.questionId]));
  const owner = (v: ExperimentDraft | FrozenVersion) => v.questionId || hypotheses.get(v.hypothesisId ?? "");
  const drafts = new Map(data.experiments.map((d) => [d.id, owner(d)]));
  const matches = (q?: string) => !questionId || questionId === q;
  const versions = data.versions.filter((v) => matches(owner(v) ?? drafts.get(v.experimentId)));
  const versionIds = new Set(versions.map((v) => v.id));
  const allVersions = new Set(data.versions.map((v) => v.id));
  const runs = data.runs.filter(
    (r) => !questionId || versionIds.has(r.versionId) || (!allVersions.has(r.versionId) && drafts.get(r.experimentId) === questionId),
  );
  const runIds = new Set(runs.map((r) => r.id));
  const experimentIds = new Set(data.experiments.filter((d) => matches(owner(d))).map((d) => d.id));
  const belongs = (ids?: string[]) => !questionId || Boolean(ids?.length && ids.every((id) => runIds.has(id)));
  return {
    runs,
    runIds,
    versions,
    versionIds,
    experimentIds,
    questionId,
    questions: data.questions.filter((q) => matches(q.id)),
    hypotheses: data.hypotheses.filter((h) => matches(h.questionId)),
    findings: data.findings.filter((f) => belongs(f.runIds)),
    experiments: data.experiments.filter((d) => experimentIds.has(d.id)),
    artifact: (a: ResearchArtifact) => !questionId || Boolean(a.runId && runIds.has(a.runId)),
  };
}

/** Preference keys never contain research text. Local UI state is disposable. */
export function readChoice(key: string, fallback = "") {
  try {
    return localStorage.getItem("workbench.ui." + key) ?? fallback;
  } catch {
    return fallback;
  }
}
export function storeChoice(key: string, value: string) {
  try {
    localStorage.setItem("workbench.ui." + key, value);
  } catch {
    /* Browser storage may be disabled. */
  }
}
export function questionChoice(questions: Question[], choice: string) {
  return choice === "all" ? "" : (questions.find((q) => q.id === choice)?.id ?? questions.at(-1)?.id ?? "");
}
export function runHealth(r: Pick<ExperimentRun, "status"> & Partial<ExperimentRun>) {
  if (r.sealIntact === false || r.inputsChanged?.length || r.analysisCheck?.state === "mismatch") return "warning";
  if (r.status === "completed") return "done";
  if (["starting", "running", "paused", "stopping"].includes(r.status)) return "active";
  return "warning";
}

export type RunColumn = "name" | "status" | "samples" | "updatedAt" | "metric" | "version" | "seed";
export const columns: RunColumn[] = ["name", "status", "samples", "updatedAt", "metric", "version", "seed"];
export type TableState = { query: string; filter: string; sort: RunColumn; reverse: boolean; hidden: RunColumn[] };
/** Invalid, obsolete or unavailable preferences should not hide the study. */
export function tableState(raw: string): TableState {
  const fallback: TableState = { query: "", filter: "all", sort: "updatedAt", reverse: true, hidden: ["seed"] };
  try {
    const v = JSON.parse(raw);
    if (
      typeof v.query !== "string" ||
      !["all", "done", "active", "warning"].includes(v.filter) ||
      !columns.includes(v.sort) ||
      !Array.isArray(v.hidden)
    )
      return fallback;
    return { ...v, reverse: !!v.reverse, hidden: columns.filter((k) => k !== "name" && v.hidden.includes(k)) };
  } catch {
    return fallback;
  }
}

/** Preserve a frozen snapshot's identity. Unchecked values are absent, not zero. */
export function runRows(scope: ReturnType<typeof indexStudy>, state: TableState) {
  const versions = new Map(scope.versions.map((v) => [v.id, v]));
  const names = new Map(scope.experiments.map((e) => [e.id, e.title]));
  const words = state.query.trim().toLowerCase().split(/\s+/);
  return scope.runs
    .map((run) => {
      const v = versions.get(run.versionId);
      const metric = run.sealIntact === false ? undefined : run.analysisCheck?.mean;
      return {
        run,
        name: names.get(run.experimentId) ?? run.experimentId,
        status: run.status,
        samples: run.samples,
        updatedAt: run.updatedAt,
        metric,
        version: v?.number,
        seed: v?.seeds?.join(", "),
        command: v?.command,
      };
    })
    .filter(
      (r) =>
        (state.filter === "all" || runHealth(r.run) === state.filter) &&
        words.every((w) => [r.name, r.run.id, r.run.versionId, r.seed, r.command, r.status].join(" ").toLowerCase().includes(w)),
    )
    .sort((a, b) => {
      const x = a[state.sort],
        y = b[state.sort];
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      return (
        (state.reverse ? -1 : 1) *
        (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }))
      );
    });
}

/** An explicit run token, not a substring, anchors a manuscript or review to its sources. */
export function referencedRuns(text: string, runs: ExperimentRun[]) {
  const ids = new Set(text.match(/\brun_[a-zA-Z0-9_-]+\b/g) ?? []);
  return runs.filter((r) => ids.has(r.id));
}

/** Report line changes without conflating insertions with modified scientific values. */
export function changedLines(before: string, after: string) {
  const subtract = (a: string, b: string) => {
    const available = new Map<string, number>();
    for (const line of b.split("\n")) available.set(line, (available.get(line) ?? 0) + 1);
    return a.split("\n").flatMap((line, i) => {
      const count = available.get(line) ?? 0;
      if (!count) return line.trim() ? [{ line: i + 1, text: line }] : [];
      available.set(line, count - 1);
      return [];
    });
  };
  return { removed: subtract(before, after), added: subtract(after, before) };
}

export type Density = "comfortable" | "standard" | "compact";
export function densityOf(value: string): Density {
  return value === "compact" || value === "comfortable" ? value : "standard";
}
export function uxShortcut(e: { key: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing: boolean; keyCode: number }) {
  if (e.isComposing || e.keyCode === 229 || !e.altKey || !(e.metaKey || e.ctrlKey)) return null;
  return (
    (
      { "1": "Home", "2": "library", "3": "Experiments", "4": "Workspace", "5": "outputs", "6": "Environment" } as Record<
        string,
        Destination
      >
    )[e.key] ?? null
  );
}

/** The finished runs whose files are among a version's inputs, each once. */
export function runsRead(inputs: unknown): string[] {
  const read = Array.isArray(inputs) ? inputs.filter((input) => input?.role === "run") : [];
  return [...new Set(read.map((input) => /\/runs\/(run_\w+)\//.exec(String(input.path))?.[1] ?? "").filter(Boolean))];
}

/** Run evidence has used both a list of frozen inputs and older grouped declarations. */
export function inputCounts(value: unknown) {
  const roles = ["code", "data", "scorer", "environment"] as const;
  return roles.map((role) => {
    if (Array.isArray(value)) return value.filter((v) => v?.role === role).length;
    const fields = value && typeof value === "object" ? (value as Record<string, unknown>)[role] : null;
    return Array.isArray(fields) ? fields.length : 0;
  });
}

/** Compare only matching score names. A missing score must stay missing even when another model reported it. */
export function metricRows(summaries: import("./research.js").RunSummary[]) {
  const models = summaries.flatMap((summary) => summary.models.map((model) => ({ id: summary.runId, model })));
  const metrics = [...new Set(models.flatMap((row) => Object.keys(row.model.scores)))];
  return {
    metrics,
    rows: models.map(({ id, model }) => ({
      id,
      model: model.modelId,
      n: model.samples,
      values: metrics.map((metric) => model.scores[metric]?.mean ?? null),
    })),
  };
}

/** Archived source evidence belongs to its original experiment, not to a pending rebuild. */
export function draftResults(draftId: string | undefined, all: ExperimentRun[], versions: FrozenVersion[]) {
  const own = versions.filter((v) => v.experimentId === draftId);
  const rebuilt = own.some((v) => !!v.rebuiltFrom);
  const runs = all.filter(
    (r) => !!draftId && r.experimentId === draftId && (!rebuilt || (!r.archived && own.some((v) => v.id === r.versionId))),
  );
  return { runs, own, rebuilt };
}

/** The latest score and the training series can be siblings backed by the same run. */
export function runPanelKey(panel: "analysis" | "training", id: string) {
  return panel + "-" + id;
}
