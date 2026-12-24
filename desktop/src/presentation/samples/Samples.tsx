import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { askAssistant } from "../../application/assistant-requests.js";
import { desktop } from "../../application/desktop.js";
import { when } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { sampleIndex } from "../../domain/research-lists.js";
import {
  EVALUATION_FIELD_LABELS,
  changeRereadsList,
  comparisonFactors,
  everyComparison,
  labelsOf,
  readSamplePages,
  reviewProgress,
  isResult,
  runHasResults,
  runStatusLabel,
  sampleIdParts,
  sampleErrorText,
  sampleModel,
  sampleText,
  type AcrossRow,
  type LabelAgreement,
  type OpenTarget,
  type RunLabels,
  type RunSummary,
  type SampleItem,
  type SampleLine,
} from "../../domain/research.js";
import { runHealth } from "../../domain/study-scope.js";
import { Heading } from "../home/Row.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { useStudy } from "../shell/StudyContext.js";
import { Button } from "../ui/base/Button.js";
import { Card, CardTitle } from "../ui/base/Card.js";
import { CHOSEN_ROW, classes } from "../ui/base/classes.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Segmented } from "../ui/base/Segmented.js";
import { messageOf } from "../ui/Parts.js";
import { Split } from "../ui/Split.js";
import { useRecords } from "../ui/useRecords.js";
import { LookInside } from "./LookInside.js";

const service = desktop.research;
/** The most lines the runtime gives in one page. */
const PAGE_LINES = 200;
/** Which of a run's samples are listed. */
type Only = "all" | "disputed" | "errors";
const ONLY: { value: Only; label: string }[] = [
  { value: "all", label: t("All") },
  { value: "disputed", label: t("Disputed") },
  { value: "errors", label: t("Errors") },
];
/** The plain set of labels, shown in the interface's language; what is saved stays the word itself. */
const LABEL_NAMES: Record<string, string> = { Correct: t("Correct"), Wrong: t("Wrong"), Invalid: t("Invalid"), Unsure: t("Unsure") };
/** What can be said of a sample that is kept, under the words the records use. */
const QUALITY = [{ value: "valid", label: t("Valid") }, { value: "questionable", label: t("Questionable") }, { value: "invalid", label: t("Invalid") }];
const DIRECTION = [{ value: "against", label: t("Counterexample") }, { value: "supports", label: t("Supports") }, { value: "unclear", label: t("Unclear") }];
/** Small quiet text; the same for what a person should look into, and for what went wrong. */
const MUTED = "text-xs text-muted-foreground";
const WARNING = "text-xs text-wait";
const FAILURE = "text-xs text-destructive";
/** What a model was given and what it said: data, set as code, with its line breaks. */
const TEXT = "font-mono text-sm wrap-anywhere whitespace-pre-wrap";

/** The word for a value the records keep, or the value itself when it is not one of ours; nothing when there is none. */
function wordFor(options: { value: string; label: string }[], value: string | undefined): string | undefined {
  return options.find((option) => option.value === value)?.label ?? value;
}

/** The label saved on a line, if any, with who set it. */
function savedLabel(labels: RunLabels | null, line: SampleLine) {
  return Object.values(labels?.labels ?? {}).find((item) => item.sampleId === line.sampleId && item.trial === (line.trial ?? 0) && (item.modelId ?? null) === (line.modelId ?? null));
}

/** The label a line has, if any. */
function labelOf(labels: RunLabels | null, line: SampleLine): string | undefined {
  return savedLabel(labels, line)?.label;
}

/** Whether a person's label and the scorer's own word disagree. */
function disputed(labels: RunLabels | null, line: SampleLine): boolean {
  return Object.values(labels?.labels ?? {}).some((item) => item.sampleId === line.sampleId && item.trial === (line.trial ?? 0) && (item.modelId ?? null) === (line.modelId ?? null) && item.agreesWithScorer === false);
}

/** One run's samples, each one across the models and runs that saw it, and a person's label on it, which never overwrites a score. */
export function Samples(props: ScreenProps & { onReview: (item: SampleItem | null) => void }) {
  const { scope, ready, inspect } = useStudy();
  const projectId = props.project.id;
  const { notify, onReview } = props;
  const { value, refresh: reloadAnnotations } = useRecords(async () => ({
    annotations: (await service.counterexamples(projectId)).items,
    runs: (await service.runs(projectId)).items.filter((run) => runHasResults(run.status) && isResult(run)),
    versions: (await service.versions(projectId)).items,
    models: (await service.models(projectId)).items,
    drafts: (await service.experiments(projectId)).items,
  }), notify);
  const [target, setTarget] = useState<Extract<OpenTarget, { kind: "sample" }> | null>(() => service.loadSession(projectId).review ?? null);
  const [runId, setRunId] = useState<string | null>(null);
  const [only, setOnly] = useState<Only>("all");
  const [items, setItems] = useState<SampleItem[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [labels, setLabels] = useState<RunLabels | null>(null);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [agreement, setAgreement] = useState<LabelAgreement | null>(null);
  const [search, setSearch] = useState("");
  const [sampleId, setSampleId] = useState<string | null>(null);
  const [rows, setRows] = useState<AcrossRow[]>([]);
  const [otherLabels, setOtherLabels] = useState<Record<string, RunLabels>>({});
  const [allRuns, setAllRuns] = useState(false);
  const [note, setNote] = useState("");
  const [quality, setQuality] = useState("valid");
  const [direction, setDirection] = useState("against");
  const [saved, setSaved] = useState<string | null>(null);
  // What is said of one sample is not carried to the next.
  useEffect(() => {
    setNote("");
    setSaved(null);
    setQuality("valid");
    setDirection("against");
  }, [runId, sampleId]);
  const [inside, setInside] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);

  const runs = (value?.runs ?? []).filter((item) => scope.runIds.has(item.id));
  const run = runs.find((item) => item.id === runId) ?? null;
  const choicesFor = (id: string) => labelsOf(value?.drafts.find((draft) => draft.id === runs.find((item) => item.id === id)?.experimentId));

  // Another screen may have asked for a run, a sample and a filter; otherwise the newest run with results.
  useEffect(() => {
    if (!value || !ready) return;
    const wanted = target?.runId && runs.some((item) => item.id === target.runId) ? target.runId : (runs.at(-1)?.id ?? null);
    setRunId(wanted);
    if (target?.runId && wanted && wanted !== target.runId) notify(t("That run has no samples to show here. These are of the newest run that has some."));
    if (target?.only) setOnly(target.only);
    setSearch("");
    setSampleId(target?.sampleId ?? null);
    // A request is followed once; reopening the screen later starts from the newest run again.
    if (target) service.saveSession(projectId, { ...service.loadSession(projectId), review: undefined });
    // Only when the records first arrive or another screen asks again.
  }, [value === null, target, ready, scope.questionId]);

  useEffect(() => service.onOpen((asked) => asked.kind === "sample" && setTarget(asked)), []);

  // The runtime filters before paging, so a dispute anywhere in the run is found. Old requests cannot replace a new run/filter.
  useEffect(() => {
    const current = ++generation.current;
    const live = () => generation.current === current;
    setItems([]);
    setNextCursor(null);
    setLabels(null);
    setSummary(null);
    setAgreement(null);
    setLoadingMore(false);
    if (!runId) return undefined;
    void (async () => {
      try {
        setLoadingMore(true);
        const [labeled, summed] = await Promise.all([service.labels(projectId, runId), service.summary(projectId, runId)]);
        if (!live()) return;
        setLabels(labeled);
        setSummary(summed);
        // Several raters' labels are compared only when there are several: the figures take a reading of the samples.
        if ((labeled.raters?.length ?? 0) >= 2) {
          const agreed = await service.labelAgreement(projectId, runId);
          if (live()) setAgreement(agreed);
        }
        await readSamplePages((cursor) => service.samples(projectId, runId, cursor, only, PAGE_LINES), {
          live,
          onPage: (page) => {
            setItems((loaded) => [...loaded, ...page.items]);
            setNextCursor(page.next);
          },
        });
      } catch (error) {
        if (live()) notify(messageOf(error));
      } finally {
        if (live()) setLoadingMore(false);
      }
    })();
    return () => { generation.current += 1; };
  }, [notify, only, projectId, runId]);

  useEffect(() => desktop.live.onResearchChange(() => setRefresh((current) => current + 1)), []);

  // A change to the records must not cost the reader their place: labels and counts update, and the list stays as it is
  // unless the change moves what its filter holds, when the new list replaces it whole.
  useEffect(() => {
    if (!refresh || !runId) return undefined;
    let live = true;
    const rereads = changeRereadsList(only);
    const current = rereads ? ++generation.current : generation.current;
    const fresh = () => live && generation.current === current;
    void (async () => {
      try {
        const [labeled, summed] = await Promise.all([service.labels(projectId, runId), service.summary(projectId, runId)]);
        if (!fresh()) return;
        setLabels(labeled);
        setSummary(summed);
        if (!rereads) return;
        const list = await readSamplePages((cursor) => service.samples(projectId, runId, cursor, only, PAGE_LINES), { live: fresh });
        if (!fresh()) return;
        setItems(list.items);
        setNextCursor(list.next);
        setLoadingMore(false);
      } catch (error) {
        if (fresh()) notify(messageOf(error));
      }
    })();
    return () => { live = false; };
    // Only when the records change; a new run or filter is the effect above.
  }, [refresh]);

  // Do not show an earlier answer or attach it to the assistant while another sample opens.
  useEffect(() => {
    setRows([]);
    setOtherLabels({});
    onReview(null);
  }, [runId, sampleId, onReview]);

  // The chosen sample across the models of this run, and across every other run that saw it when asked.
  useEffect(() => {
    if (!runId || !sampleId) return;
    let live = true;
    // This run first: the runtime says of each whether it measured like the first one.
    const chosen = allRuns ? [runId, ...runs.map((item) => item.id).filter((id) => id !== runId)] : [runId];
    void (async () => {
      try {
        const across = (await service.sampleAcross(projectId, sampleId, chosen)).rows;
        const loaded: Record<string, RunLabels> = {};
        for (const other of chosen.filter((item) => item !== runId)) loaded[other] = await service.labels(projectId, other);
        if (!live) return;
        setRows(across.filter((row) => scope.runIds.has(row.runId)));
        setOtherLabels(loaded);
        const shown = across.find((row) => row.runId === runId)?.samples[0] ?? across.flatMap((row) => row.samples)[0];
        onReview(shown ? { offset: 0, sample: shown } : null);
      } catch (error) {
        if (live) notify(messageOf(error));
      }
    })();
    return () => {
      live = false;
    };
    // `runs` changes identity with every refresh; its ids are what matter and they are in `allRuns`' choice.
  }, [allRuns, notify, onReview, projectId, refresh, runId, sampleId]);

  async function moreSamples() {
    if (!runId || nextCursor === null || loadingMore) return;
    const current = generation.current;
    setLoadingMore(true);
    try {
      const page = await readSamplePages((cursor) => service.samples(projectId, runId, cursor, only, PAGE_LINES), { from: nextCursor, live: () => generation.current === current });
      if (generation.current !== current) return;
      setItems((loaded) => [...loaded, ...page.items]);
      setNextCursor(page.next);
    } catch (error) {
      if (generation.current === current) notify(messageOf(error));
    } finally {
      if (generation.current === current) setLoadingMore(false);
    }
  }

  async function label(forRun: string, line: SampleLine, chosen: string) {
    const current = generation.current;
    try {
      await service.setLabel(projectId, forRun, line, chosen);
      const fresh = await service.labels(projectId, forRun);
      if (generation.current !== current) return;
      if (forRun === runId) setLabels(fresh);
      else setOtherLabels((current) => ({ ...current, [forRun]: fresh }));
    } catch (error) {
      notify(messageOf(error));
    }
  }

  /** Keeps a sample with what is said of it; neither the sample nor its score changes. */
  async function keep(forRun: string, sample: string) {
    try {
      await service.addCounterexample(projectId, forRun, sample, note, quality, direction);
      setNote("");
      setSaved(t("Annotation saved."));
      void reloadAnnotations();
    } catch (error) {
      notify(messageOf(error));
    }
  }

  const labelsFor = (forRun: string) => (forRun === runId ? labels : (otherLabels[forRun] ?? null));
  const lines = useMemo(() => items.flatMap((item) => item.sample ? [item.sample] : []), [items]);
  const index = useMemo(() => sampleIndex(lines, labels), [lines, labels]);
  const query = search.trim().toLowerCase();
  const listed = query ? index.filter((row) => row.sampleId.toLowerCase().includes(query)) : index;
  const current = rows.find((row) => row.runId === runId)?.samples[0] ?? lines.find((line) => line.sampleId === sampleId) ?? null;
  const progress = reviewProgress(summary, labels);

  /** Takes a sample to the Inspect screen, with the run it came from. */
  function openInInspect(line: SampleLine) {
    if (!run || typeof line.input !== "string") return;
    const words = { ...(typeof line.expected === "string" ? { expected: line.expected } : {}), ...(typeof line.alternative === "string" ? { alternative: line.alternative } : {}) };
    service.saveSession(projectId, { ...service.loadSession(projectId), inspect: { runId: run.id, modelId: line.modelId ?? null, input: line.input, ...words } });
    props.go("Inspect");
  }
  const version = (id: string | undefined) => value?.versions.find((item) => item.id === id);
  /** Which model a line is about, worked out from the version when the line does not say. */
  const modelOf = (id: string | null | undefined, versionId: string | undefined) => sampleModel(id, version(versionId), value?.models ?? []);
  const runVersion = run ? version(run.versionId) : undefined;
  /** The other runs that have this sample, which this one can differ from. */
  const others = rows.filter((row) => row.runId !== runId && row.samples.length);
  const comparing = allRuns && others.length > 0;
  const factors = comparisonFactors(runVersion?.evaluation, comparing ? everyComparison(others.map((row) => row.comparison)) : null);
  /** A run by its experiment's name; an experiment that is gone leaves the run's id. */
  const titleOf = (id: string) => value?.drafts.find((draft) => draft.id === runs.find((item) => item.id === id)?.experimentId)?.title ?? id;
  const versionName = (id: string | undefined) => `v${version(id)?.number ?? "?"}`;
  /** The sentence that says what the scorer made of the open sample, around its word for it. */
  const scores = Object.entries(current?.scores ?? {}).map(([name, score]) => `${name} = ${String(score)}`).join(", ");
  const [calledBefore, calledAfter] = (scores ? t("The scorer called it {word}, from {scores}.", { word: "\n", scores }) : t("The scorer called it {word}.", { word: "\n" })).split("\n");
  const kept = value?.annotations.filter((item) => item.runId === runId && item.sampleId === sampleId) ?? [];

  const list = (
    <nav className="flex min-h-0 min-w-0 flex-1 flex-col bg-panel" aria-label={t("Samples")} data-tour="samples-list">
      {/* The run is the list's title, and as tall as the assistant's head across the page. */}
      <div className="flex h-10 flex-none items-center border-b border-border px-1.5" data-tour="samples-run">
        <Choice
          ariaLabel={t("Run")}
          className="max-w-full"
          triggerClassName="h-7 w-auto max-w-full border-transparent bg-transparent pr-1.5 pl-2 font-semibold hover:bg-muted"
          value={runId ?? ""}
          options={runs.map((item) => ({ value: item.id, label: titleOf(item.id), hint: [versionName(item.versionId), item.status === "completed" ? null : runStatusLabel(item.status), when(item.createdAt), item.id.slice(-8)].filter(Boolean).join(" · ") }))}
          onChange={(chosen) => { setRunId(chosen); setSampleId(null); setSearch(""); }}
        />
      </div>
      <div className="flex flex-none flex-col gap-2 px-2 pt-2.5 pb-2">
        {run ? (
          <p className={classes(MUTED, "flex justify-between gap-x-2 px-1.5")} title={run.id}>
            <span className={classes("health-" + runHealth(run), "min-w-0 whitespace-normal!")}>{runStatusLabel(run.status)}</span>
            <span className="flex-none">{versionName(run.versionId)}</span>
          </p>
        ) : null}
        <div data-tour="samples-filter">
          <Segmented label={t("Which samples")} className="w-full" value={only} options={ONLY} onChoose={setOnly} />
        </div>
        {runId ? <Input type="search" className="h-7 px-2 text-xs" aria-label={t("Search loaded sample IDs")} placeholder={t("Search loaded sample IDs")} value={search} onChange={(event) => setSearch(event.target.value)} /> : null}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pb-2.5">
        {listed.map((line) => {
          const { labeled, errors } = line;
          const idParts = sampleIdParts(line.sampleId);
          const said = [labeled ? (labeled === 1 ? t("1 label") : t("{count} labels", { count: labeled })) : "", errors ? (errors === 1 ? t("1 error") : t("{count} errors", { count: errors })) : ""].filter(Boolean).join(", ");
          const state = said || t("To review");
          const chosen = line.sampleId === sampleId;
          return (
            <button type="button" key={line.sampleId} aria-current={chosen ? "true" : undefined} className={classes("flex min-h-8 w-full flex-none cursor-pointer items-center gap-2 rounded-sm border-0 px-2 py-0.5 text-left text-foreground focus-visible:-outline-offset-2", chosen ? CHOSEN_ROW : "hover:bg-muted")} title={`${line.sampleId}: ${state}`} onClick={() => setSampleId(line.sampleId)}>
              {/* Hollow until someone has looked at it. */}
              <span className={classes("size-[7px] flex-none rounded-full border border-(--subtle)", errors ? "border-destructive bg-destructive" : labeled ? "border-good bg-good" : "")} aria-hidden="true" />
              {/* The start gives way to keep the end, where ids tend to differ. */}
              <span className="flex min-w-0 flex-1 font-mono text-xs whitespace-nowrap">
                <span className="min-w-0 flex-[0_1_auto] truncate">{idParts.start}</span>
                <span className="flex-none">{idParts.end}</span>
              </span>
              {said ? <span className="max-w-[48%] shrink-0 text-2xs text-muted-foreground">{said}</span> : <span className="sr-only">{t("To review")}</span>}
            </button>
          );
        })}
        {loadingMore ? <p className={classes(MUTED, "px-2 py-1")}>{t("Loading…")}</p> : null}
        {!loadingMore && nextCursor !== null ? (
          <Button variant="ghost" size="small" className="w-fit px-2 text-muted-foreground" onClick={() => void moreSamples()}>
            {t("More")}
          </Button>
        ) : null}
        {runs.length === 0 && value ? <p className={classes(MUTED, "px-2 py-1")}>{t("No run has results yet.")}</p> : null}
        {runs.length && listed.length === 0 && !loadingMore ? <p className={classes(MUTED, "px-2 py-1")}>{t("Nothing here.")}</p> : null}
      </div>
    </nav>
  );

  /** What the run states and how far its review has come: about the run, whichever sample is open. */
  const about = run ? (
    <div className="mt-8 grid grid-cols-[repeat(auto-fit,minmax(min(100%,250px),1fr))] items-start gap-4">
      <Card className="gap-2.5">
        <div>
          <CardTitle>{t("What differs")}</CardTitle>
          <p className={MUTED}>{comparing ? t("Between this run's version and the others shown.") : !allRuns && sampleId && runs.length > 1 ? t("Stated by this run's version. Show every run to compare.") : t("Stated by this run's version.")}</p>
        </div>
        <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-5 gap-y-1 text-sm">
          {factors.map((factor) => (
            <Fragment key={factor.field}>
              <dt className={MUTED}>{EVALUATION_FIELD_LABELS[factor.field] ?? factor.field}</dt>
              <dd className={classes("m-0 wrap-anywhere", factor.state === "differs" && "text-wait", factor.state === "missing" && "text-muted-foreground")}>
                {/* With no other run beside it there is nothing to be the same as, only what this one states. */}
                {[factor.state === "differs" ? t("Changed") : factor.state === "missing" ? t("Not stated") : comparing ? t("Same") : null, factor.value].filter(Boolean).join(" · ")}
              </dd>
            </Fragment>
          ))}
          <dt className={MUTED}>{t("Infrastructure errors")}</dt>
          <dd className={classes("m-0 tabular-nums", run.infrastructureErrors && "text-destructive")}>{run.infrastructureErrors ?? 0}</dd>
        </dl>
        {run.sealIntact === false ? <p className={WARNING}>{t("The samples changed after the run was sealed. They no longer stand for its results.")}</p> : null}
      </Card>

      <Card className="gap-2.5">
        <CardTitle>{t("Review progress")}</CardTitle>
        <div>
          <div className="mb-2 h-1 overflow-hidden rounded-full bg-muted" role="img" aria-label={t("{labeled} of {total} reviewed", { labeled: progress.labeled, total: progress.total })}>
            <span className="block h-full rounded-full bg-primary" style={{ width: `${progress.total ? (progress.labeled / progress.total) * 100 : 0}%` }} />
          </div>
          <p>{t("{labeled} of {total} reviewed", { labeled: progress.labeled, total: progress.total })}</p>
          <p className={MUTED}>{labels?.agreement.compared ? t("{agreed} of {compared} with a scorer label agree with it.", { agreed: labels.agreement.agreed, compared: labels.agreement.compared }) : t("Agreement with the scorer appears as you label.")}</p>
        </div>
        {labels?.raters?.length || agreement ? (
          <div className="flex flex-col gap-0.5">
            {labels?.raters?.length ? <p className={MUTED}>{t("Raters: {raters}", { raters: labels.raters.map((rater) => `${rater.name} (${rater.labeled})`).join(", ") })}</p> : null}
            {agreement?.pairs.map((pair) => (
              <p key={pair.raters.join("+")} className={MUTED}>{t("{left} and {right}: {agreed} of {items} agree, κ = {kappa}", { left: pair.raters[0], right: pair.raters[1], agreed: pair.agreed, items: pair.items, kappa: pair.kappa === null ? "—" : pair.kappa.toFixed(2) })}</p>
            ))}
            {agreement?.fleiss && agreement.fleiss.raters > 2 ? <p className={MUTED}>{t("All {count} raters, Fleiss' κ = {kappa} on {items} samples", { count: agreement.fleiss.raters, kappa: agreement.fleiss.kappa === null ? "—" : agreement.fleiss.kappa.toFixed(2), items: agreement.fleiss.items })}</p> : null}
            {agreement?.versusScorer.filter((item) => item.rater !== "adjudicated" && item.compared).map((item) => (
              <p key={item.rater} className={MUTED}>{t("{rater} against the scorer: κ = {kappa} on {count}", { rater: item.rater, kappa: item.kappa === null ? "—" : item.kappa.toFixed(2), count: item.compared })}</p>
            ))}
          </div>
        ) : null}
      </Card>
    </div>
  ) : null;

  /** What one model said, what the scorer made of it, and what you make of it. */
  const answer = (row: AcrossRow, line: SampleLine) => {
    const model = modelOf(line.modelId, row.versionId);
    const labelled = labelsFor(row.runId);
    const chosen = labelOf(labelled, line);
    const by = savedLabel(labelled, line);
    return (
      <article key={`${row.runId}-${line.trial ?? 0}-${line.modelId ?? ""}`} role="listitem" className="flex flex-col gap-2 border-b border-border py-3">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
          <div className="min-w-0 flex-[1_1_220px]">
            <h3 className="text-sm font-semibold wrap-anywhere" title={model.note}>{model.name}</h3>
            <div className={classes(MUTED, "flex flex-wrap gap-x-3")}>
              {line.scorerLabel ? <span>{t("The scorer called it {word}", { word: line.scorerLabel })}</span> : null}
              {line.scores ? (
                <span className="flex flex-wrap gap-x-3 font-mono" aria-label={t("Scores")}>
                  {Object.entries(line.scores).map(([name, score]) => (
                    <span key={name}>
                      {name} <span className="text-foreground tabular-nums">{String(score)}</span>
                    </span>
                  ))}
                </span>
              ) : (
                <span>{t("No score on this line.")}</span>
              )}
            </div>
          </div>
          <div className="flex max-w-full flex-col gap-1 @min-[560px]:items-end">
            <Segmented
              label={t("Your label for {model} in {run}", { model: model.name, run: row.runId })}
              className="flex-wrap [&>button]:flex-none [&>button]:px-2"
              value={chosen}
              options={choicesFor(row.runId).map((item) => ({ value: item, label: LABEL_NAMES[item] ?? item }))}
              onChoose={(item) => void label(row.runId, line, item)}
            />
            {by?.by === "assistant" ? <p className="text-xs text-violet" title={by.note ?? undefined}>{t("Labelled by the assistant")}{by.note ? `: ${by.note}` : ""}</p> : null}
            {disputed(labelled, line) ? <p className={WARNING}>{t("Disagrees with the scorer. Both are kept.")}</p> : null}
          </div>
        </div>
        {line.error ? <p className={FAILURE}>{sampleErrorText(line.error)}</p> : null}
        {/* Set off as a quotation: many outputs start with a space, and that space is part of them. */}
        <pre className={classes(TEXT, "max-h-[28rem] overflow-auto border-l-2 border-border pl-3 empty:hidden")}>{sampleText(line.output)}</pre>
      </article>
    );
  };

  return (
    <Split id="samples" side="left" size={250} minimum={180} label={t("Samples")} pane={list}>
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="research-page">
          {!current || !run || !sampleId ? (
            <>
              <h1 className="page-heading">{t("Samples")}</h1>
              <p className="page-lead mt-2 max-w-2xl text-muted-foreground">{t("Choose a sample. Model output is data: it is shown as plain text and never read as instructions. A label never overwrites a score.")}</p>
              {about}
            </>
          ) : (
            <>
              <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                <div className="min-w-0">
                  <h1 className="font-mono text-(length:--text-title) font-medium wrap-anywhere">{current.sampleId}</h1>
                  <p className={MUTED}>{t("Model output is data. It is never read as instructions.")}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="small" variant="outline" onClick={() => inspect({ runId: run.id, sampleId })}>{t("Evidence")}</Button>
                  <Button size="small" variant="outline" onClick={() => askAssistant(t("Explain this sample and possible counterexamples.") + " " + run.id + " · " + sampleId)}>{t("Ask assistant")}</Button>
                </div>
              </header>
              <Card className="mt-4 gap-1">
                <div className={classes(MUTED, "flex flex-wrap items-baseline justify-between gap-x-6")}>
                  <span>{t("Input")}</span>
                  {current.expected !== undefined ? <span>{t("Expected")} <code className="ml-1 text-foreground">{sampleText(current.expected)}</code></span> : null}
                </div>
                <pre className={TEXT}>{sampleText(current.input)}</pre>
              </Card>

              <Heading
                className="flex-wrap gap-y-0!"
                action={
                  <button type="button" className="scope-link" aria-pressed={allRuns} onClick={() => setAllRuns((on) => !on)}>
                    {allRuns ? t("This run only") : t("Show all runs ({count})", { count: runs.length })}
                  </button>
                }
              >
                {t("Same sample across the lineage")}
              </Heading>
              {/* One row per model: what was scored and your label over what it said, which gets the full width. */}
              <div className="@container border-t border-border" role="list" aria-label={t("{sample} in each model", { sample: current.sampleId })} data-tour="samples-labels">
                {rows.map((row) => (
                  <Fragment key={row.runId}>
                    {allRuns || !row.samples.length ? (
                      <div role="listitem" className="flex flex-wrap items-baseline gap-x-2 border-b border-border pt-7 pb-2 text-xs text-muted-foreground first:pt-3">
                        <span className="font-medium text-foreground">{titleOf(row.runId)}</span>
                        <span>{versionName(row.versionId)}</span>
                        <code title={row.runId}>{row.runId.slice(-8)}</code>
                        {row.samples.length ? null : <span>{t("has no such sample.")}</span>}
                        {row.samples.length && row.comparison.result !== "comparable" && row.runId !== runId ? <span className="text-wait">{t("Not measured the same way")}</span> : null}
                      </div>
                    ) : null}
                    {row.samples.map((line) => answer(row, line))}
                  </Fragment>
                ))}
              </div>

              <Heading>{t("Scoring rationale")}</Heading>
              <div className="flex flex-col gap-1">
                {current.scorerLabel ? <p>{calledBefore}<strong>{current.scorerLabel}</strong>{calledAfter}</p> : null}
                {!current.scorerLabel && current.scores ? <p>{t("Scores: {scores}. The scorer gave no word for its result.", { scores })}</p> : null}
                {current.error ? <p className="text-destructive">{sampleErrorText(current.error)}</p> : null}
                {current.error ? <p className={MUTED}>{current.error.kind === "infrastructure" ? t("Excluded from the score.") : t("Counted as an error, not as a score.")}</p> : null}
                {!current.scores && !current.error ? <p>{t("No score on this line.")}</p> : null}
                <p className={MUTED}>{t("A rationale written by the program, as a scorerLabel on the line, is shown here. The score itself is never changed by a label.")}</p>
              </div>
              {about}

              <Heading data-tour="samples-inside" action={typeof current.input === "string" ? <button type="button" className="scope-link" onClick={() => openInInspect(current)}>{t("Open in Inspect")}</button> : undefined}>{t("Look inside")}</Heading>
              {inside ? (
                <LookInside projectId={projectId} runId={run.id} sampleId={sampleId} modelId={current.modelId ?? null} candidates={rows.filter((row) => row.runId === run.id).flatMap((row) => row.samples.map((line) => line.modelId ?? null))} models={value?.models ?? []} notify={notify} />
              ) : (
                <Button variant="outline" onClick={() => setInside(true)}>{t("Compare activations or patch a layer")}</Button>
              )}

              <Heading data-tour="samples-keep">{t("Keep it")}</Heading>
              <p className={MUTED}>{t("The assistant runs apart from the model under test. A sample shared with it is marked as data.")}</p>
              <p className={MUTED}>{t("Annotations never exclude samples or change scores.")}</p>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <Choice label={t("Data quality")} className="w-36" options={QUALITY} value={quality} onChange={setQuality} />
                <Choice label={t("Relation to hypothesis")} className="w-40" options={DIRECTION} value={direction} onChange={setDirection} />
                <Field label={t("Why keep this sample")} className="max-w-md flex-[1_1_220px]">
                  <Input value={note} onChange={(event) => setNote(event.target.value)} />
                </Field>
                <Button variant="outline" onClick={() => void keep(run.id, sampleId)}>{direction === "against" ? t("Save as counterexample") : t("Save annotation")}</Button>
                {saved ? <span className={classes(MUTED, "self-center")}>{saved}</span> : null}
              </div>
              {kept.length ? (
                <div className="mt-4 border-t border-border">
                  {kept.map((item) => (
                    <div key={item.id} className="flex flex-wrap items-baseline gap-x-3 border-b border-border py-2">
                      <span className="min-w-0 flex-1 wrap-anywhere">{item.note}</span>
                      <span className={classes(MUTED, "empty:hidden")}>{[wordFor(DIRECTION, item.direction), wordFor(QUALITY, item.quality)].filter(Boolean).join(" · ")}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </Split>
  );
}
