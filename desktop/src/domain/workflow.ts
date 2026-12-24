import { t } from "./i18n.ts";
import { type Entry, type Paper, texText, doiOf, reportDois } from "./studio.ts";
import type { ExperimentRun, FrozenVersion } from "./research.ts";
import { chartOf } from "./figure.ts";

/** Small, portable records in the existing Studio collection. Never restore execution authority. */
export type NoteKind = "branch" | "decision" | "template" | "issue" | "response" | "replication" | "batch";
export type Note = {
  type: NoteKind;
  subject: string;
  body: string;
  parent?: string;
  runId?: string;
  target?: string;
  anchor?: string;
  owner?: string;
  state?: string;
  version?: string;
  questionId?: string;
  experimentId?: string;
  source?: string;
  reference?: string;
};
export function encodeNote(note: Note) {
  return JSON.stringify({ schema: "research-note/1", ...note });
}
export function noteOf(entry: Entry): Note | null {
  if (!["plan", "review"].includes(entry.kind) || !entry.content.includes('"research-note/1"')) return null;
  try {
    const value = JSON.parse(entry.content);
    if (
      value.schema !== "research-note/1" ||
      !["branch", "decision", "template", "issue", "response", "replication", "batch"].includes(value.type) ||
      typeof value.body !== "string" ||
      typeof value.subject !== "string" ||
      !Object.values(value).every((v) => typeof v === "string")
    )
      return null;
    return value;
  } catch {
    return null;
  }
}
export function notesOf(entries: Entry[]) {
  return entries.flatMap((entry) => {
    const note = noteOf(entry);
    return note ? [{ ...note, id: entry.id, at: entry.createdAt }] : [];
  });
}

/** Candidate gaps describe the library, not claims of novelty about the entire field. */
export function gaps(papers: Paper[]) {
  const issues: string[] = [];
  const groups = new Map<string, Paper[]>();
  const known = new Set(papers.map((p) => p.key));
  for (const p of papers) {
    if (!p.quote.trim() || p.support === "unread" || !p.claim.trim()) issues.push(p.key + " · " + t("Missing passage or assessment"));
    if (!p.dataset || !p.method || !p.metric || !p.result) issues.push(p.key + " · " + t("Incomplete comparison"));
    for (const ref of String(p.cites ?? "")
      .split(/[,\s]+/)
      .filter(Boolean))
      if (!known.has(ref)) issues.push(p.key + " → " + ref + " · " + t("Missing reference"));
    if (p.dataset && p.metric) {
      const id = [p.dataset, p.metric].join(" / ").trim().toLowerCase();
      groups.set(id, [...(groups.get(id) ?? []), p]);
    }
  }
  for (const [name, group] of groups) {
    if (group.length === 1) issues.push(name + " · " + t("Only one study in this library"));
    if (group.some((p) => p.support === "supports") && group.some((p) => p.support === "contradicts"))
      issues.push(name + " · " + t("Check conflicting evidence") + " · " + group.map((p) => p.key).join(", "));
  }
  return issues;
}

/** Compare a long-form table (sample ID, score, reference) with raw observations. No duplicate or omitted identities. */
export function replicationTable(
  text: string,
  samples: { sampleId: string; scores?: Record<string, unknown> | null; error?: unknown }[],
  tolerance: number,
) {
  const byId = new Map<string, typeof samples>();
  for (const row of samples) {
    const list = byId.get(row.sampleId) ?? [];
    list.push(row);
    byId.set(row.sampleId, list);
  }
  if (!Number.isFinite(tolerance) || tolerance < 0 || !text.trim()) throw Error(t("Invalid table or tolerance"));
  const seen = new Set<string>();
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const [sample, score, expected, ...rest] = line.split(/[,\t]/).map((x) => x.trim());
      const key = JSON.stringify([sample, score]);
      if (!sample || !score || !expected || rest.length || !Number.isFinite(Number(expected)) || seen.has(key))
        throw Error(t("Invalid table or tolerance"));
      seen.add(key);
      const matches = byId.get(sample);
      const actual = matches?.length === 1 && !matches[0].error ? matches[0].scores?.[score] : null;
      const difference = typeof actual === "number" && Number.isFinite(actual) ? actual - Number(expected) : null;
      return {
        sample,
        score,
        expected: Number(expected),
        actual: difference === null ? null : actual,
        difference,
        match: difference !== null && Math.abs(difference) <= tolerance + Number.EPSILON * Math.abs(Number(expected)),
      };
    });
}

/** Evaluate explicit links and leave judgments that require a human visible. */
export function paperChecks(body: string, papers: Paper[], runs: ExperimentRun[], entries: Entry[]) {
  const issues: string[] = [];
  const linked = runs.filter((run) => body.includes(run.id));
  if (!linked.length) issues.push(t("No linked experimental run"));
  for (const id of new Set(body.match(/\brun_[A-Za-z0-9_-]+/g) ?? []))
    if (!runs.some((r) => r.id === id)) issues.push(t("Missing run") + " · " + id);
  for (const r of linked) {
    if (r.status !== "completed" || r.sealIntact === false || r.inputsChanged?.length)
      issues.push(r.id + " · " + t("Check execution and seal"));
    if (r.analysisCheck?.state !== "matched") issues.push(r.id + " · " + t("Review numerical evidence"));
    const a = r.analysisCheck;
    if (a?.ci && a.spec?.quantiles) {
      for (const m of body.matchAll(/(?:CI|區間)\s*[:：]?\s*\[\s*([+\d.eE-]+)\s*[,，]\s*([+\d.eE-]+)\s*\]/gi)) {
        if (
          linked.length === 1 &&
          [m[1], m[2]].some(
            (s, i) =>
              !Number.isFinite(Number(s)) ||
              Math.abs(Number(s) - a.ci![i]) >
                0.50001 * 10 ** (Number(s.split(/e/i)[1] ?? 0) - (s.split(/e/i)[0].split(".")[1]?.length ?? 0)),
          )
        )
          issues.push(t("Interval differs from the sealed calculation") + " · " + r.id);
      }
    }
  }
  const cited = reportDois(body);
  for (const doi of cited) if (!papers.some((p) => doiOf(p.doi) === doi)) issues.push(t("Missing reference") + " · " + doi);
  for (const p of papers)
    if (
      (cited.has(doiOf(p.doi)) || body.includes("[" + p.key + "]")) &&
      (!p.quote || p.support !== "supports" || !["registered", "matched"].includes(p.checked))
    )
      issues.push(p.key + " · " + t("Check source support"));
  for (const e of entries.filter((x) => x.kind === "figure")) {
    const c = chartOf(e.content);
    if (!c || (!body.includes(e.id) && !linked.some((r) => r.id === c.runId))) continue;
    const run = runs.find((r) => r.id === c.runId);
    if (
      !run ||
      run.versionId !== c.versionId ||
      run.sealIntact === false ||
      !c.samplesSha256 ||
      run.samplesSha256 !== c.samplesSha256 ||
      (c.interval && run.analysisCheck?.spec?.score === c.metric && c.method !== "paired-bootstrap")
    )
      issues.push(e.title + " · " + t("Regenerate figure"));
  }
  return issues;
}

/** A fork is a new, editable design. A changed source must be frozen again. */
export function branchFields(v: FrozenVersion, title: string, questionId: string, hypothesisId: string) {
  if (v.imported || v.archived || !v.command) throw Error(t("Rebuild archived versions first"));
  return {
    title,
    questionId,
    hypothesisId,
    command: v.command,
    inputs: v.declaredInputs,
    kind: v.kind,
    evaluation: v.evaluation ?? undefined,
    seeds: v.seeds,
    cwd: v.cwd,
    models: v.models?.map(({ modelId, role }) => ({ modelId, role })),
    sandbox: { isolated: true, network: false },
    parentVersionId: v.id,
  };
}

/** Render saved estimates as TeX without allowing the title, annotation or labels to inject commands. */
export function tableFromFigure(entry: Entry, runs: ExperimentRun[]) {
  const chart = chartOf(entry.content);
  const run = runs.find((r) => r.id === chart?.runId);
  const invalid = () => Error(t("Regenerate figure"));
  if (
    !chart ||
    !run ||
    run.status !== "completed" ||
    run.sealIntact !== true ||
    !chart.samplesSha256 ||
    chart.samplesSha256 !== run.samplesSha256 ||
    chart.versionId !== run.versionId
  )
    throw invalid();
  const estimates = chart.estimates;
  if (!Array.isArray(estimates) || !estimates.length || estimates.length > 100) throw invalid();
  const audit = run.analysisCheck;
  if (
    audit?.spec?.score === chart.metric &&
    (chart.method !== "paired-bootstrap" ||
      estimates.length !== 1 ||
      audit.mean !== estimates[0].mean ||
      JSON.stringify(audit.ci) !== JSON.stringify(estimates[0].ci))
  )
    throw invalid();
  const rows = estimates.map((row) => {
    if (
      typeof row?.name !== "string" ||
      !Number.isSafeInteger(row.n) ||
      !Number.isFinite(row.mean) ||
      (row.ci != null && (!Array.isArray(row.ci) || row.ci.length !== 2 || !row.ci.every(Number.isFinite)))
    )
      throw invalid();
    return [texText(row.name), row.n, row.mean, chart.interval && row.ci ? "[" + row.ci.join(", ") + "]" : "--"].join(" & ") + " \\\\";
  });
  return [
    "\\begin{table}[ht]",
    "\\centering",
    "\\begin{tabular}{lrrl}",
    "Group & n & Mean & Interval \\\\",
    "\\hline",
    ...rows,
    "\\end{tabular}",
    "\\caption{" +
      texText([entry.title, chart.metric, chart.interval ? chart.caption : "", chart.annotation, run.id].filter(Boolean).join(" / ")) +
      "}",
    "\\end{table}",
  ].join("\n");
}

/** Compare seals only across an explicit rebuild lineage, not merely because filenames match. */
export function rebuildComparison(runs: ExperimentRun[], versions: FrozenVersion[]) {
  const byVersion = new Map(versions.map((v) => [v.id, v]));
  return runs.flatMap((run) => {
    const origin = byVersion.get(run.versionId)?.rebuiltFrom;
    if (!origin) return [];
    return runs
      .filter((other) => other.versionId === origin)
      .map((other) => {
        const comparable = [run, other].every((r) => r.status === "completed" && r.sealIntact === true && !!r.samplesSha256 && !!r.samples);
        return { run: run.id, source: other.id, version: origin, match: comparable ? run.samplesSha256 === other.samplesSha256 : null };
      });
  });
}
