import { Fragment, useEffect, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { when, whenFull } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import {
  byAssistant,
  comparisonText,
  DEFAULT_LABELS,
  EVALUATION_FIELD_LABELS,
  EVALUATION_FIELD_NAMES,
  FINDING_LABELS,
  isRunActive,
  isResult,
  isRunnable,
  isSilent,
  openRunFiles,
  runnableVersion,
  metricsRun,
  runHasResults,
  runStatusLabel,
  sampleModel,
  scoreSources,
  labelsOf,
  type Comparison,
  type ExperimentDraft,
  type ExperimentRun,
  type FrozenVersion,
  type Hypothesis,
  type ModelNode,
  type ModelRole,
  type RunKind,
  type Question,
  type RunLabels,
  type RunSummary,
  type Verdict,
} from "../../domain/research.js";
import { draftResults, runHealth, runPanelKey } from "../../domain/study-scope.js";
import { RemoteRun } from "../environment/RemoteExecution.js";
import { Heading, Row, Table } from "../home/Row.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { useStudy } from "../shell/StudyContext.js";
import { ChevronMark, MoreMark } from "../ui/Icons.js";
import { Loading, messageOf } from "../ui/Parts.js";
import { Badge } from "../ui/base/Badge.js";
import { Button } from "../ui/base/Button.js";
import { Checkbox } from "../ui/base/Checkbox.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/base/Menu.js";
import { Notice } from "../ui/base/Notice.js";
import { Textarea } from "../ui/base/Textarea.js";
import { classes } from "../ui/base/classes.js";
import { Analysis } from "./Analysis.js";
import { Artifacts } from "./Artifacts.js";
import { ComparisonPanel } from "./ComparisonPanel.js";
import { DeleteExperiment } from "./DeleteExperiment.js";
import { Design } from "./Design.js";
import { Earlier } from "../Earlier.js";
import { Evidence } from "./Evidence.js";
import { RunFiles } from "./RunFiles.js";
import { ExperimentTitle } from "./ExperimentTitle.js";
import { Explorer } from "./Explorer.js";
import { ImportResults } from "./ImportResults.js";
import { Mechanism } from "./Mechanism.js";
import { Rebuild } from "./Rebuild.js";
import { ResearchBundle } from "./ResearchBundle.js";
import { RunControls } from "./RunControls.js";
import { RunSandbox } from "./RunSandbox.js";
import { RunsRead } from "./RunsRead.js";
import { ScoreChart } from "./ScoreChart.js";
import { TrainingMetrics } from "./TrainingMetrics.js";

const service = desktop.research;
const VERDICTS: Verdict[] = ["undecided", "supported", "refuted", "inconclusive"];
/** A verdict's word, as it is shown. */
const VERDICT_LABELS: Record<Verdict, string> = { undecided: t("Undecided"), supported: t("Supported"), refuted: t("Refuted"), inconclusive: t("Inconclusive") };
/** A model's role in an experiment, as it is shown. */
const ROLE_LABELS: Record<ModelRole, string> = { base: t("Base"), reference: t("Reference"), policy: t("Policy"), reward: t("Reward") };
/** The color of a verdict's word; the word itself always says it too. */
const VERDICT_TEXT: Record<Verdict, string> = { undecided: "", supported: "text-good", refuted: "text-destructive", inconclusive: "text-wait" };
/** What each kind of experiment leaves, as it is shown. */
const KIND_LABELS: Record<RunKind, string> = { evaluation: t("Scored evaluation samples"), training: t("Training metrics (samples optional)"), analysis: t("Files from finished runs (samples optional)") };
/** What a Question or Hypothesis choice holds while none is set, since a choice cannot hold an empty string. */
const NOT_SET = "__not_set";
/** Small quiet text, and a warning in the same size. */
const MUTED = "text-xs text-muted-foreground";
const WARNING = "text-xs text-wait";
/** A tile that opens the samples behind a number. */
const SOURCE = "group flex cursor-pointer flex-col items-start gap-1 rounded-lg border-0 bg-card px-4 py-3 text-left text-foreground transition-colors hover:bg-selected";

/** What an experiment measures, its frozen versions and runs, where its score comes from, and what was concluded. */
export function Experiments(props: ScreenProps) {
  const { scope, ready, choose: changeQuestion, lists, refresh } = useStudy();
  const projectId = props.project.id;

  const value =
    ready && lists.experiments
      ? {
          drafts: scope.experiments,
          versions: scope.versions,
          runs: scope.runs,
          models: lists.models ?? [],
          questions: lists.questions ?? [],
          hypotheses: lists.hypotheses ?? [],
          findings: scope.findings,
        }
      : null;
  // The experiment this page is on is the one the workspace's bar runs: either screen can change it for both.
  const [selected, setSelected] = useState<string | null>(() => service.loadSession(projectId).experimentId ?? null);
  function choose(id: string | null) {
    setSelected(id);
    if (id) service.saveSession(projectId, { ...service.loadSession(projectId), experimentId: id });
  }
  useEffect(() => service.onOpen((target) => target.kind === "experiment" && setSelected(target.experimentId)), []);
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [binding, setBinding] = useState<{ modelId: string; role: ModelRole }>({ modelId: "", role: "base" });
  const [compared, setCompared] = useState<string[]>([]);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [conclusion, setConclusion] = useState("");
  const [exported, setExported] = useState<string | null>(null);
  const [evidenceOf, setEvidenceOf] = useState<string | null>(null);
  /** The run whose files are open; an empty one when they were closed. Not chosen yet, an analysis has its newest run's open. */
  const [filesOf, setFilesOf] = useState<string | null>(null);
  /** The experiment whose findings are all listed, and not only its latest five. */
  const [everyFindingOf, showEvery] = useState<string | null>(null);
  const drafts = value?.drafts ?? [];
  const draft = drafts.find((item) => item.id === selected) ?? drafts[drafts.length - 1];
  const spec = draft?.evaluation ?? {};
  const bound = draft?.models ?? [];
  const { runs, own: versions, rebuilt } = draftResults(draft?.id, value?.runs ?? [], value?.versions ?? []);
  const pendingRebuild = rebuilt && !runs.length;
  const finished = runs.filter((run) => runHasResults(run.status));
  const newest = finished.at(-1) ?? null;
  // The version a run here starts from: the newest one frozen on this computer, which nothing has archived.
  const runnable = runnableVersion(versions);
  const openFiles = openRunFiles(filesOf, draft?.kind === "analysis", newest?.id ?? null);
  const shownFiles = runs.find((run) => run.id === openFiles.runId);
  const plotted = metricsRun(runs);
  const question = value?.questions.find((item) => item.id === draft?.questionId);
  const hypothesis = value?.hypotheses.find((item) => item.id === draft?.hypothesisId);
  const findings = (value?.findings ?? []).filter((item) => item.runIds?.some((id) => runs.some((run) => run.id === id)));
  const results = useResults(projectId, finished, newest, props.notify, draft?.revision);

  async function change(fields: Partial<ExperimentDraft>) {
    if (!draft) return;
    try {
      await service.updateExperiment(projectId, draft, fields);
      await refresh("experiments");
    } catch (error) {
      props.notify(messageOf(error));
    }
  }

  async function saveEvaluation() {
    // An empty chat template field states that there is none, which is different from not saying.
    const evaluation: Record<string, unknown> = { generation: {}, chatTemplate: null, ...spec };
    for (const key of EVALUATION_FIELD_NAMES) {
      if (key in edits) evaluation[key] = edits[key] === "" && key === "chatTemplate" ? null : edits[key];
    }
    const labels = "labels" in edits ? edits.labels.split(",").map((item) => item.trim()).filter(Boolean) : undefined;
    const labelAliases = { ...draft?.labelAliases };
    for (const [key, value] of Object.entries(edits)) {
      if (!key.startsWith("alias:")) continue;
      if (value.trim()) labelAliases[key.slice(6)] = value.trim();
      else delete labelAliases[key.slice(6)];
    }
    await change({ evaluation, models: bound, labelAliases, ...(labels === undefined ? {} : { labels }) });
    setEdits({});
  }

  async function bindModel() {
    if (!binding.modelId) return;
    await change({ models: [...bound, binding] });
    setBinding({ modelId: "", role: "base" });
  }

  async function toggleCompared(version: string) {
    const next = compared.includes(version) ? compared.filter((item) => item !== version) : [...compared, version].slice(-2);
    setCompared(next);
    setComparison(null);
    if (next.length === 2) {
      try {
        setComparison(await service.compare(projectId, next[0], next[1]));
      } catch (error) {
        props.notify(messageOf(error));
      }
    }
  }

  async function freeze() {
    if (!draft) return;
    try {
      const version = await service.freeze(projectId, draft.id);
      props.notify(t("Version {number} frozen. The next run uses it.", { number: version.number }), "good");
      await refresh("versions");
    } catch (error) {
      props.notify(messageOf(error));
    }
  }

  /** Runs a version here as it was frozen: nothing is frozen again, and what changed in the project since plays no part. */
  async function runVersion(version: FrozenVersion) {
    setStarting(true);
    try {
      const started = await service.startRun(projectId, version.id, crypto.randomUUID());
      if (started.projectChanged) props.notify(t("The project has changed since version {number} was frozen. This run uses version {number} as it was.", { number: version.number }), "good");
      await refresh("runs");
    } catch (error) {
      props.notify(messageOf(error));
    } finally {
      setStarting(false);
    }
  }

  async function conclude() {
    if (!conclusion.trim()) return;
    try {
      await service.addFinding(projectId, conclusion.trim(), "conclusion", newest ? [newest.id] : []);
      setConclusion("");
      await refresh("findings");
    } catch (error) {
      props.notify(messageOf(error));
    }
  }

  /** Writes the experiment's record as one JSON file in the project, so it can leave with the project. */
  async function exportRecord() {
    if (!draft) return;
    const path = `exports/${draft.id}-${new Date().toISOString().slice(0, 10)}.json`;
    const record = {
      experiment: draft,
      question: question ?? null,
      hypothesis: hypothesis ?? null,
      versions,
      runs,
      summaries: results.summaries,
      findings,
      models: bound.map((item) => value?.models.find((model) => model.id === item.modelId) ?? item),
    };
    try {
      await service.exportFile(projectId, path, JSON.stringify(record, null, 2) + "\n");
      setExported(path);
    } catch (error) {
      props.notify(messageOf(error));
    }
  }

  const summary = newest ? results.summaries.find((item) => item.runId === newest.id) ?? null : null;
  const sources = summary ? scoreSources(summary, results.labels) : null;
  const toSamples = (only: "disputed" | "errors" | "all") => {
    if (!newest) return;
    service.open(projectId, { kind: "sample", runId: newest.id, only });
    props.go("Samples");
  };

  // Experiments the chosen question leaves out: others' and unassigned ones.
  const elsewhere = Boolean(scope.questionId && lists.experiments && lists.experiments.length > drafts.length);
  const active = runs.find((run) => isRunActive(run.status)) ?? null;
  const nameOf = (modelId: string) => {
    const model = value?.models.find((item) => item.id === modelId);
    return model?.name ?? model?.source ?? modelId;
  };
  const concluded = findings.some((item) => item.kind === "conclusion");
  /** What there is of the experiment, in one line under its name. */
  const standing = [
    versions.length ? t("v{number} frozen", { number: (runnable ?? versions.at(-1))?.number ?? "" }) : t("Not frozen yet"),
    runs.length === 1 ? t("1 run") : t("{count} runs", { count: runs.length }),
    sources ? t("{count} samples", { count: sources.scored }) : null,
    findings.length ? (findings.length === 1 ? t("1 finding") : t("{count} findings", { count: findings.length })) : null,
    findings.length ? (concluded ? t("concluded") : t("no conclusion yet")) : null,
  ].filter(Boolean);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
      <div className="research-page">
        <h1 className="page-heading">{t("Experiments")}</h1>
        <Explorer
          key={scope.questionId}
          project={projectId}
          notify={props.notify}
          choose={choose}
          current={draft?.id}
          others={elsewhere && drafts.length > 0 ? () => changeQuestion("all") : undefined}
        />
        {/* The list of runs offers this itself; before the first run there is no list. */}
        {elsewhere && drafts.length > 0 && !scope.runs.length ? (
          <Button variant="ghost" size="small" className="mt-3 -ml-2.75 text-muted-foreground" onClick={() => changeQuestion("all")}>
            {t("Include other and unassigned experiments")}
          </Button>
        ) : null}
        {!value ? <Loading /> : null}
        {value && !drafts.length ? (
          <>
            <p className="page-lead mt-2 max-w-2xl text-muted-foreground">
              {elsewhere ? t("No experiment belongs to this question yet.") : t("Running a command in the workspace creates the first experiment.")}
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              {elsewhere ? <Button onClick={() => changeQuestion("all")}>{t("Show all experiments")}</Button> : null}
              <Button variant={elsewhere ? "outline" : "default"} onClick={() => props.go("Workspace")}>
                {t("Continue in the workspace")}
              </Button>
            </div>
          </>
        ) : null}

        {draft ? (
          <Fragment key={draft.id}>
            <header className="record-header">
              <div className="record-name">
                <Choice
                  ariaLabel={t("Experiment")}
                  triggerClassName="record-title"
                  value={draft.id}
                  options={drafts.map((item) => ({ value: item.id, label: item.title, hint: item.imported ? t("Imported") : item.command }))}
                  onChange={choose}
                />
                <p className="record-line">{standing.join(" · ")}</p>
              </div>
              <div className="record-actions">
                {active ? (
                  <>
                    <span className="health-active text-sm">{runStatusLabel(active.status)}</span>
                    <RunControls compact size="default" projectId={projectId} run={active} changed={() => void refresh("runs")} notify={props.notify} />
                  </>
                ) : runnable ? (
                  <Button disabled={starting} title={t("Runs version {number} as it was frozen.", { number: runnable.number })} onClick={() => void runVersion(runnable)}>
                    {starting ? t("Starting…") : t("Run v{number}", { number: runnable.number })}
                  </Button>
                ) : null}
                <Button
                  variant={runnable ? "outline" : "default"}
                  disabled={!!versions.length && versions.every((version) => version.archived)}
                  data-tour="experiments-freeze"
                  onClick={() => void freeze()}
                >
                  {t("New version")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    service.open(projectId, { kind: "experiment", experimentId: draft.id });
                    props.go("Workspace");
                  }}
                >
                  {t("Edit in Workspace")}
                </Button>
                <Menu>
                  <MenuTrigger data-tour="experiments-export" aria-label={t("Export or delete")} title={t("Export or delete")} className="bar-icon">
                    <MoreMark />
                  </MenuTrigger>
                  <MenuContent>
                    <MenuItem onClick={() => void exportRecord()}>{t("Export summary JSON")}</MenuItem>
                    <MenuItem className="text-destructive" onClick={() => setDeleting(true)}>
                      {t("Delete experiment")}
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </div>
            </header>
            <DeleteExperiment
              open={deleting}
              onOpenChange={setDeleting}
              projectId={projectId}
              experiment={draft}
              onDeleted={() => {
                setSelected(null);
                void refresh();
              }}
            />
            {exported ? <Notice tone="good" className="mt-3">{t("Written to {path} in the project.", { path: exported })}</Notice> : null}
            {pendingRebuild ? <Notice tone="wait" className="mt-3">{t("Rebuilt locally · not run yet. The completed source run above is archived evidence.")}</Notice> : null}

            <div className="record-links" data-tour="experiments-links">
              <Choice
                label={t("Question")}
                value={draft.questionId ?? NOT_SET}
                options={[{ value: NOT_SET, label: t("Not set") }, ...(value?.questions ?? []).map((item: Question) => ({ value: item.id, label: item.title }))]}
                onChange={(chosen) => void change({ questionId: chosen === NOT_SET ? undefined : chosen })}
              />
              <Choice
                label={t("Hypothesis")}
                value={draft.hypothesisId ?? NOT_SET}
                options={[{ value: NOT_SET, label: t("Not set") }, ...(value?.hypotheses ?? []).map((item: Hypothesis) => ({ value: item.id, label: item.title }))]}
                onChange={(chosen) => void change({ hypothesisId: chosen === NOT_SET ? undefined : chosen })}
              />
              {hypothesis ? (
                <Choice
                  label={t("Verdict")}
                  triggerClassName={VERDICT_TEXT[hypothesis.verdict]}
                  value={hypothesis.verdict}
                  options={VERDICTS.map((verdict) => ({ value: verdict, label: VERDICT_LABELS[verdict] }))}
                  onChange={(chosen) =>
                    void service
                      .setVerdict(projectId, hypothesis, chosen as Verdict)
                      .then(() => refresh("hypotheses"))
                      .catch((error: unknown) => props.notify(messageOf(error)))
                  }
                />
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <p className={MUTED}>
                {t("{finished} of {count} runs have results. Execution says nothing about whether the hypothesis holds.", { finished: finished.length, count: runs.length })}
              </p>
              {hypothesis && hypothesis.verdict !== "undecided" && byAssistant(hypothesis) ? (
                <Badge tone="violet">{t("Assistant suggestion · not signed off")}</Badge>
              ) : null}
            </div>

            <div className="mt-6 flex flex-col gap-3 empty:hidden">
              {newest && (newest.analysisCheck || spec.analysis) ? (
                <Analysis
                  key={runPanelKey("analysis", newest.id)}
                  run={newest}
                  findings={findings}
                  approve={async (name, note) => {
                    try {
                      await service.reviewAnalysis(projectId, newest, name, note);
                      await refresh("findings");
                    } catch (error) {
                      props.notify(messageOf(error));
                    }
                  }}
                />
              ) : null}
              <ScoreChart projectId={projectId} runs={finished} versions={versions} models={value?.models ?? []} summaries={results.summaries} comparisons={results.comparisons} />
              {plotted ? (
                <TrainingMetrics key={runPanelKey("training", plotted.id)} projectId={projectId} runId={plotted.id} live={isRunActive(plotted.status)} notify={props.notify} />
              ) : null}
            </div>

            {sources && newest && isResult(newest) ? (
              <>
                <Heading data-tour="experiments-sources">{t("Where the score comes from")}</Heading>
                <p className={MUTED} title={newest.id}>{t("The newest run with results, {run}.", { run: newest.id.slice(-8) })}</p>
                <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
                  <button type="button" className={SOURCE} onClick={() => toSamples("all")}>
                    <SourceName>{t("Model behavior")}</SourceName>
                    <span className={MUTED}>{t("{count} samples the scorer judged", { count: sources.scored })}</span>
                  </button>
                  <button type="button" className={SOURCE} onClick={() => toSamples("disputed")}>
                    <SourceName wait={sources.disputed > 0}>{t("Scorer in question")}</SourceName>
                    <span className={MUTED}>
                      {sources.reviewed ? t("{disputed} of {reviewed} reviewed disagree with the scorer", { disputed: sources.disputed, reviewed: sources.reviewed }) : t("Nothing reviewed yet")}
                    </span>
                  </button>
                  <button type="button" className={SOURCE} onClick={() => toSamples("errors")}>
                    <SourceName>{t("Errors")}</SourceName>
                    <span className={MUTED}>
                      {sources.otherErrors
                        ? t("{count} infrastructure, excluded; {other} model or scorer", { count: sources.infrastructure, other: sources.otherErrors })
                        : t("{count} infrastructure, excluded", { count: sources.infrastructure })}
                    </span>
                  </button>
                </div>
              </>
            ) : null}

            <Heading>{t("Findings")}</Heading>
            {findings.length ? (
              [...findings]
                .reverse()
                .slice(0, everyFindingOf === draft.id ? undefined : 5)
                .map((finding) => (
                  <div key={finding.id} className="finding">
                    <p>{finding.text}</p>
                    <div className="finding-source">
                      <span className={finding.kind === "ai_suggestion" ? "text-violet" : undefined}>
                        {FINDING_LABELS[finding.kind]} · {byAssistant(finding) ? t("by the assistant") : t("yours")}
                      </span>
                      {finding.runIds?.map((id) => (
                        <code key={id} title={id}>{id.slice(-8)}</code>
                      ))}
                    </div>
                    <Earlier record={finding} />
                  </div>
                ))
            ) : (
              <p className={MUTED}>{t("None linked to this experiment's runs yet.")}</p>
            )}
            {findings.length > 5 && everyFindingOf !== draft.id ? (
              <Button variant="ghost" size="small" className="mt-2 -ml-2.5 text-muted-foreground" onClick={() => showEvery(draft.id)}>
                {t("Show {count} more", { count: findings.length - 5 })}
              </Button>
            ) : null}
            <form
              className="mt-4 flex max-w-[46rem] flex-col items-start gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void conclude();
              }}
            >
              <div className="w-full" data-tour="experiments-conclusion">
                <Field label={t("Conclusion")}>
                  <Textarea
                    rows={2}
                    value={conclusion}
                    placeholder={newest ? t("Saved with run {run} and its exact conditions.", { run: newest.id.slice(-8) }) : t("Saved with this experiment.")}
                    onChange={(event) => setConclusion(event.target.value)}
                  />
                </Field>
              </div>
              <Button type="submit" variant="outline" disabled={!conclusion.trim()}>
                {t("Save conclusion")}
              </Button>
            </form>

            {runs.length ? (
              <>
                <Heading>{t("Runs")}</Heading>
                <Table label={t("Runs")}>
                  <thead>
                    <tr>
                      <th scope="col">{t("Run")}</th>
                      <th scope="col">{t("Version")}</th>
                      <th scope="col">{t("Models")}</th>
                      <th scope="col">{t("Execution")}</th>
                      <th scope="col" className="text-right!">{t("Samples")}</th>
                      <th scope="col" aria-label={t("Files and evidence")} />
                    </tr>
                  </thead>
                  <tbody>
                    {[...runs].reverse().map((run: ExperimentRun) => {
                      const version = versions.find((item) => item.id === run.versionId);
                      const named = results.summaries.find((item) => item.runId === run.id)?.models.map((model) => sampleModel(model.modelId, version, value?.models ?? []).name) ?? [];
                      return (
                        <Fragment key={run.id}>
                          <tr>
                            {/* The ID and the buttons keep their width beside a long warning. */}
                            <td className="whitespace-nowrap">
                              <button
                                type="button"
                                className="run-link"
                                onClick={() => {
                                  // One that has nothing but files, such as a figure's, has no place among the samples.
                                  if (!run.samples && !run.imported && !isRunActive(run.status)) return setFilesOf(run.id);
                                  service.open(projectId, { kind: "sample", runId: run.id });
                                  props.go("Samples");
                                }}
                              >
                                {run.id}
                              </button>
                            </td>
                            <td>v{version?.number ?? "?"}</td>
                            <td>{named.length > 3 ? t("{count} models", { count: named.length }) : named.join(", ") || "—"}</td>
                            <td>
                              <span className={"health-" + runHealth(run)}>
                                {run.inputsChanged?.length
                                  ? t("{status}, {count} inputs changed during it", { status: runStatusLabel(run.status), count: run.inputsChanged.length })
                                  : runStatusLabel(run.status)}
                              </span>
                              {run.archived ? <span className="ml-1 text-muted-foreground">· {t("imported archive")}</span> : null}
                              {run.imported ? (
                                <Badge tone="wait" className="ml-1.5" title={t("Imported from a file. The app did not run it, and its model, data and scorer are only described.")}>
                                  {t("Imported, not run here")}
                                </Badge>
                              ) : null}
                              {run.remote ? (
                                <div className={classes(MUTED, "my-1")}>
                                  SSH {run.remote.host}: {run.remoteConnection}, {run.remoteStatus ?? t("pending")}
                                  {run.resumeFrom ? ` · ${t("resume {run}", { run: run.resumeFrom })}` : ""}
                                  {run.remoteError ? <div className={WARNING}>{run.remoteError}</div> : null}
                                  {isRunActive(run.status) ? (
                                    <Button
                                      variant="outline"
                                      size="small"
                                      className="mt-1"
                                      title={isSilent(run) && run.status === "stopping" ? t("Its host does not answer. The run ends here without it, and the job is told to stop if the host is ever back.") : undefined}
                                      onClick={() =>
                                        void service
                                          .stopRun(projectId, run.id)
                                          .then(() => refresh("runs"))
                                          .catch((error: unknown) => props.notify(messageOf(error)))
                                      }
                                    >
                                      {isSilent(run) && run.status === "stopping" ? t("Stop waiting") : t("Request stop")}
                                    </Button>
                                  ) : null}
                                </div>
                              ) : null}
                              <RunControls projectId={projectId} run={run} changed={() => void refresh("runs")} notify={props.notify} />
                              {run.projectChanged ? <div className={MUTED}>{t("Ran as frozen; the project had changed since.")}</div> : null}
                              {run.warnings?.map((warning) => (
                                <div key={warning} className={WARNING}>{warning}</div>
                              ))}
                              {run.sealIntact === false ? (
                                <div className="text-xs text-destructive">{t("The samples changed after the run was sealed. They no longer stand for its results.")}</div>
                              ) : null}
                            </td>
                            <td className="text-right">{run.samples ?? "—"}</td>
                            <td className="text-right">
                              {run.imported ? null : (
                                <div className="flex justify-end gap-3 whitespace-nowrap">
                                  <button
                                    type="button"
                                    className="run-evidence"
                                    aria-expanded={shownFiles === run}
                                    onClick={() => setFilesOf(shownFiles === run ? "" : run.id)}
                                  >
                                    {shownFiles === run ? t("Hide files") : t("Files")}
                                  </button>
                                  <button
                                    type="button"
                                    className="run-evidence"
                                    aria-expanded={evidenceOf === run.id}
                                    onClick={() => setEvidenceOf((current) => (current === run.id ? null : run.id))}
                                  >
                                    {evidenceOf === run.id ? t("Hide evidence") : t("Evidence")}
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                          {evidenceOf === run.id ? (
                            <tr className="hover:bg-transparent!">
                              <td colSpan={6} className="border-t-0! pb-4!">
                                <Evidence projectId={projectId} runId={run.id} />
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </Table>
                {/* Under the table and not in it, as it has buttons and a table of its own. Read again when the run has ended, which is when all of it is there. */}
                {shownFiles ? <RunFiles key={`${shownFiles.id} ${isRunActive(shownFiles.status)}`} projectId={projectId} runId={shownFiles.id} asked={openFiles.asked} onClose={() => setFilesOf("")} notify={props.notify} /> : null}
              </>
            ) : null}

            {versions.length ? (
              <>
                <Heading>{t("Frozen versions")}</Heading>
                <Table label={t("Frozen versions")}>
                  <thead>
                    <tr>
                      <th scope="col">{t("Compare")}</th>
                      <th scope="col">{t("Version")}</th>
                      <th scope="col">{t("Runs")}</th>
                      <th scope="col">{t("Created")}</th>
                      <th scope="col"><span className="sr-only">{t("Run again")}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {versions.map((version: FrozenVersion) => (
                      <tr key={version.id}>
                        <td className="align-middle!">
                          <Checkbox
                            aria-label={t("Compare version {number}", { number: version.number })}
                            checked={compared.includes(version.id)}
                            onCheckedChange={() => void toggleCompared(version.id)}
                          />
                        </td>
                        <td>v{version.number}</td>
                        <td>{runs.filter((run) => run.versionId === version.id).length}</td>
                        <td title={whenFull(version.createdAt)}>{when(version.createdAt)}</td>
                        <td className="text-right">
                          {isRunnable(version) ? (
                            <Button variant="ghost" size="small" disabled={starting} title={t("Runs version {number} as it was frozen.", { number: version.number })} onClick={() => void runVersion(version)}>
                              {t("Run again")}
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
                {comparison ? <p className={classes("mt-2", comparison.result === "comparable" ? MUTED : WARNING)}>{comparisonText(comparison)}</p> : null}
              </>
            ) : null}

            <Heading>{t("Does the mechanism change too?")}</Heading>
            <Mechanism
              projectId={projectId}
              run={newest}
              summary={summary}
              models={value?.models ?? []}
              notify={props.notify}
              onRecord={async (text) => {
                try {
                  await service.addFinding(projectId, text, "observation", newest ? [newest.id] : []);
                  await refresh("findings");
                } catch (error) {
                  props.notify(messageOf(error));
                }
              }}
            />

            <Heading>{t("For the next version")}</Heading>
            <div className="setup">
              <details>
                <summary>
                  {t("Name and output format")}
                  <small>{KIND_LABELS[draft.kind ?? "evaluation"]}</small>
                </summary>
                <div className="experiment-settings">
                  <ExperimentTitle key={`${draft.id}:${draft.revision}`} title={draft.title} onRename={(title) => change({ title })} />
                  <Choice
                    label={t("Output contract for the next version")}
                    value={draft.kind ?? "evaluation"}
                    options={(Object.keys(KIND_LABELS) as RunKind[]).map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))}
                    onChange={(kind) => void change({ kind: kind as RunKind })}
                  />
                </div>
              </details>
              <details>
                <summary data-tour="experiments-measures">
                  {t("How it measures")}
                  <small>
                    {EVALUATION_FIELD_NAMES.map((key) => spec[key])
                      .filter(Boolean)
                      .join(" · ") || t("Not stated")}
                  </small>
                </summary>
                <p className="mb-3 text-sm text-muted-foreground">{t("Two runs compare only when all of this matches. Training data is not part of it.")}</p>
                <div className="grid max-w-[46rem] grid-cols-[repeat(auto-fill,minmax(200px,1fr))] items-end gap-3">
                  {EVALUATION_FIELD_NAMES.map((key) => (
                    <Field label={key === "chatTemplate" ? t("Chat template (empty for none)") : EVALUATION_FIELD_LABELS[key]} key={key}>
                      <Input value={edits[key] ?? String(spec[key] ?? "")} onChange={(event) => setEdits({ ...edits, [key]: event.target.value })} />
                    </Field>
                  ))}
                  <Field label={t("Label names, comma separated")} className="col-span-2 @max-[460px]:col-span-1">
                    <Input
                      value={edits.labels ?? (draft.labels ?? []).join(", ")}
                      placeholder={DEFAULT_LABELS.join(", ")}
                      onChange={(event) => setEdits({ ...edits, labels: event.target.value })}
                    />
                  </Field>
                  {labelsOf({ ...draft, labels: (edits.labels ?? (draft.labels ?? []).join(",")).split(",") }).map((name) => (
                    <Field label={t("Scorer word for “{name}”", { name })} key={`alias:${name}`}>
                      <Input
                        value={edits[`alias:${name}`] ?? draft.labelAliases?.[name] ?? ""}
                        placeholder={name}
                        onChange={(event) => setEdits({ ...edits, [`alias:${name}`]: event.target.value })}
                      />
                    </Field>
                  ))}
                </div>
                <p className={classes(MUTED, "mt-2")}>
                  {t("Optional wording matches, such as “Wrong name” → “Wrong”. Applies to this experiment's review comparisons, including earlier labels; original labels and scores stay unchanged.")}
                </p>
                <Button variant="outline" className="mt-3" disabled={!Object.keys(edits).length} onClick={() => void saveEvaluation()}>
                  {t("Save")}
                </Button>
              </details>
              <details>
                <summary>
                  {t("Finished runs it reads")}
                  <small>{draft.inputs?.runs?.length || t("None")}</small>
                </summary>
                <RunsRead draft={draft} drafts={lists.experiments ?? drafts} versions={lists.versions ?? []} runs={lists.runs ?? []} save={(inputs) => change({ inputs })} />
              </details>
              <details>
                <summary>{t("Sandbox")}</summary>
                <RunSandbox draft={draft} save={(fields) => change(fields)} />
              </details>
              <details>
                <summary>
                  {t("Models")}
                  <small>{bound.length || t("None")}</small>
                </summary>
                {bound.map((item) => (
                  <Row key={`${item.modelId}-${item.role}`}>
                    <span>{nameOf(item.modelId)}</span>
                    <span className={MUTED}>{ROLE_LABELS[item.role] ?? item.role}</span>
                  </Row>
                ))}
                <div className="mt-3 flex max-w-[46rem] flex-wrap items-end gap-2">
                  <Choice
                    label={t("Model")}
                    className="flex-[2_1_200px]"
                    value={binding.modelId}
                    options={(value?.models ?? []).map((model: ModelNode) => ({ value: model.id, label: model.name || model.source }))}
                    onChange={(chosen) => setBinding({ ...binding, modelId: chosen })}
                  />
                  <Choice
                    label={t("Role")}
                    className="flex-[1_1_120px]"
                    value={binding.role}
                    options={(Object.keys(ROLE_LABELS) as ModelRole[]).map((role) => ({ value: role, label: ROLE_LABELS[role] }))}
                    onChange={(chosen) => setBinding({ ...binding, role: chosen as ModelRole })}
                  />
                  <Button variant="outline" disabled={!binding.modelId} onClick={() => void bindModel()}>
                    {t("Add")}
                  </Button>
                </div>
              </details>
              {draft.kind !== "training" ? (
                <Design
                  key={draft.id + ":" + draft.revision}
                  original={spec.analysis}
                  measured={!!versions.length}
                  versions={versions}
                  save={(analysis) => change({ evaluation: { ...spec, analysis } })}
                />
              ) : null}
            </div>
          </Fragment>
        ) : null}

        <Heading>{draft ? t("Compare, import and run elsewhere") : t("Import and export")}</Heading>
        <div className="setup">
          {value?.runs.length ? <ComparisonPanel projectId={projectId} runs={value.runs} notify={props.notify} go={props.go} /> : null}
          {draft ? <RemoteRun projectId={projectId} versions={versions} notify={props.notify} onStarted={() => void refresh("runs")} /> : null}
          {draft && !pendingRebuild ? <Artifacts key={newest?.id ?? projectId} projectId={projectId} runId={newest?.id} notify={props.notify} go={props.go} /> : null}
          {versions
            .filter((version) => version.archived && version.command)
            .map((version) => (
              <Rebuild
                key={version.id}
                project={projectId}
                version={version.id}
                number={version.number}
                notify={props.notify}
                select={(id) => {
                  changeQuestion("all");
                  choose(id);
                  void refresh();
                }}
              />
            ))}
          <ImportResults
            projectId={projectId}
            onImported={(id) => {
              changeQuestion("all");
              choose(id);
              void refresh();
            }}
            notify={props.notify}
          />
          <ResearchBundle
            projectId={projectId}
            notify={props.notify}
            go={props.go}
            onImported={() => {
              changeQuestion("all");
              void refresh();
            }}
          />
        </div>
      </div>
    </div>
  );
}

/** What a tile is about, with a dot when it wants a look and an arrow that says it opens something. */
function SourceName(props: { wait?: boolean; children: string }) {
  return (
    <span className="flex w-full items-center gap-1.5 text-sm font-semibold">
      {props.wait ? <span className="size-1.5 flex-none rounded-full bg-wait" aria-hidden="true" /> : null}
      <span className="flex-1">{props.children}</span>
      <ChevronMark className="size-3.5 flex-none text-(--subtle) transition-colors group-hover:text-foreground" />
    </span>
  );
}

/** Each finished run's summary, how each version compares with the newest, and the newest run's labels. */
function useResults(projectId: string, runs: ExperimentRun[], newest: ExperimentRun | null, notify: (message: string) => void, labelRevision?: number) {
  const [summaries, setSummaries] = useState<RunSummary[]>([]);
  const [comparisons, setComparisons] = useState<Record<string, Comparison>>({});
  const [labels, setLabels] = useState<RunLabels | null>(null);
  const runKey = runs.map((run) => `${run.id}:${run.status}`).join(",");

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const loaded = await Promise.all(runs.map((run) => service.summary(projectId, run.id)));
        const last = loaded.at(-1)?.versionId;
        const distinct = last ? [...new Set(loaded.map((item) => item.versionId))] : [];
        const compared = await Promise.all(distinct.map(async (version) => [version, await service.compare(projectId, last!, version)] as const));
        const labeled = newest ? await service.labels(projectId, newest.id) : null;
        if (live) {
          setSummaries(loaded);
          setComparisons(Object.fromEntries(compared));
          setLabels(labeled);
        }
      } catch (error) {
        if (live) notify(messageOf(error));
      }
    })();
    return () => {
      live = false;
    };
    // `runKey` says when the runs changed.
  }, [labelRevision, notify, projectId, runKey, newest?.id]);

  return { summaries:summaries.filter(s=>runs.some(r=>r.id===s.runId)), comparisons, labels:labels?.runId===newest?.id?labels:null };
}
