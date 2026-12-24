import { referencedRuns, changedLines } from "../../domain/study-scope.js";
import { Handoff } from "./Handoff.js";
import { useStudy } from "../shell/StudyContext.js";
import { subLabels } from "../shell/navigation.js";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { desktop } from "../../application/desktop.js";
import { when, whenFull } from "../../application/when.js";
import { noteOf } from "../../domain/workflow.js";
import { phases, type Plan } from "../../application/study.js";
import { t } from "../../domain/i18n.js";
import { byAssistant, durationText, FINDING_LABELS, type ExperimentRun } from "../../domain/research.js";
import { analysisStatus, reviewHeader } from "../../domain/audit.js";
import { manuscriptPaths, studyEvidence, evidenceReport } from "../../domain/studio.js";
import {
  ARTIFACT_LABELS,
  ENTRY_LABELS,
  runTitle,
  shortId,
  turnLabel,
  useAction,
  versionTitle,
  views,
  type View,
  type StudioProps,
} from "./shared.js";
import { Turn } from "../assistant/Turn.js";
import { ClaimsCheck } from "../ClaimsCheck.js";
import { Evidence } from "../experiments/Evidence.js";
import { Artifacts } from "../experiments/Artifacts.js";
import { ResearchBundle } from "../experiments/ResearchBundle.js";
import { FormattedOutput } from "../FormattedOutput.js";
import { Heading, Row } from "../home/Row.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { CheckMark, ChevronMark, CloseMark, PlusMark } from "../ui/Icons.js";
import { Loading, messageOf } from "../ui/Parts.js";
import { Badge } from "../ui/base/Badge.js";
import { Button } from "../ui/base/Button.js";
import { CheckboxField } from "../ui/base/Checkbox.js";
import { classes } from "../ui/base/classes.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/base/Menu.js";
import { Textarea } from "../ui/base/Textarea.js";
import { useRecords } from "../ui/useRecords.js";
import { Library } from "./Library.js";
import { Figures } from "./Figures.js";
import { Manuscript } from "./Manuscript.js";
import { Replay } from "./Replay.js";
import { ResearchMap } from "./Cycle.js";
import { Lab, PeerReview } from "./Review.js";
import { Compute } from "./Compute.js";
import { pageOf } from "./exportPage.js";
import { Trials, Monitor, runChoices } from "./Trials.js";

const service = desktop.research;
/** Every studio tool uses the same project and the same immutable run IDs. */
export default function Studio(props: ScreenProps) {
  const project = props.project.id;
  const { destination, navigate, scope } = useStudy();
  const view = views.find((v) => v === destination) ?? "study";
  const { value, refresh, failed } = useRecords(async () => {
    const [runs, findings, artifacts, entries, experiments, versions, events] = await Promise.all([
      service.runs(project),
      service.findings(project),
      service.artifacts(project),
      service.entries(project),
      service.experiments(project),
      service.versions(project),
      service.events(project),
    ]);
    return {
      runs: runs.items,
      findings: findings.items,
      artifacts: artifacts.items,
      entries: entries.items,
      experiments: experiments.items,
      versions: versions.items,
      events: events.items,
    };
  }, props.notify);
  const [visited, setVisited] = useState<Set<View>>(new Set([view]));
  if (!visited.has(view)) setVisited(new Set([...visited, view]));
  const [prepared, setPrepared] = useState<Plan>();
  const prepare: StudioProps["prepare"] = (question, notes, literature = false) => {
    const study = desktop.study(project).read();
    if (study.busy || study.progress?.state === "held") {
      props.notify(t("Finish the active study first"));
      return;
    }
    setPrepared({
      question,
      notes,
      minutes: 60,
      dollars: 0,
      compute: t("One CPU smoke test, no paid training or new datasets."),
      team: false,
      literatureOnly: literature,
      steps: literature
        ? [phases[0], t("Review sources and write a literature synthesis, separating unverified references. Do not run experiments.")]
        : [...phases],
    });
    select("study");
  };
  const panels = {
    handoff: Handoff,
    map: ResearchMap,
    lab: Lab,
    peer: PeerReview,
    compute: Compute,
    study: Autopilot,
    outputs: Deliverables,
    library: Library,
    figures: Figures,
    manuscript: Manuscript,
    replay: Replay,
    trials: Trials,
    monitor: Monitor,
  };
  const select = (tab: View) => {
    setVisited((was) => new Set([...was, tab]));
    navigate(tab);
  };
  // Each page has a scroll place of its own: one that is opened starts at its title, and one gone back to is as it was left.
  return (
    <>
      {[...visited].map((key) => {
        const Panel = panels[key];
        const scoped = value && scope.questionId && ["trials", "monitor", "compute", "figures"].includes(key);
        const records = scoped
          ? {
              ...value,
              runs: scope.runs,
              versions: scope.versions,
              experiments: scope.experiments,
              findings: scope.findings,
              artifacts: value.artifacts.filter(scope.artifact),
            }
          : value;
        return (
          <div key={key} className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]" hidden={key !== view}>
            <div className="studio research-page">
              <h1 className="page-heading">{subLabels[key]}</h1>
              {failed ? (
                <Button variant="outline" className="mt-5" onClick={() => void refresh()}>
                  {t("Try again")}
                </Button>
              ) : null}
              {!records && !failed ? <Loading /> : null}
              {records ? (
                <div className="mt-5">
                  <Panel {...props} records={records} refresh={refresh} show={select} prepare={prepare} prepared={prepared} />
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </>
  );
}

/** A staged study writes to a new Auto chat only after an explicit start. */
function Autopilot(props: StudioProps) {
  const study = desktop.study(props.project.id);
  const { progress, turns, busy } = useSyncExternalStore(study.subscribe, study.read);
  const [plan, setPlan] = useState<Plan>(
    () =>
      progress?.plan ?? {
        question: "",
        steps: [...phases],
        minutes: 60,
        dollars: 0,
        compute: t("One CPU smoke test, no paid training or new datasets."),
        team: false,
        notes: "",
      },
  );
  const [reviewers, setReviewers] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    if (!plan.team) return;
    let live = true;
    void Promise.all([desktop.catalog.listAgents(), desktop.catalog.listModels()])
      .then(([agents, models]) => {
        if (live)
          setReviewers(
            agents
              .filter((agent) => agent.modelConnectionId && agent.mcpConnectionIds.includes("research"))
              .map((agent) => ({
                value: agent.id,
                label: agent.name + " · " + (models.find((m) => m.id === agent.modelConnectionId)?.name ?? agent.modelConnectionId),
              })),
          );
      })
      .catch((e) => props.notify(messageOf(e)));
    return () => {
      live = false;
    };
  }, [plan.team, props.notify]);
  const [fresh, setFresh] = useState(!progress);
  useEffect(() => {
    if (props.prepared) {
      setPlan(props.prepared);
      setFresh(true);
    }
  }, [props.prepared]);
  const active = fresh ? null : progress;
  const update = (patch: Partial<Plan>) => setPlan({ ...plan, ...patch });
  const index = active?.index ?? 0;
  const asked = busy || Boolean(active);
  const measured = active ? props.records.runs.filter((r) => r.status === "completed" && r.samples && r.threadId === active.thread) : [];
  const run = () => {
    setFresh(false);
    void study
      .start(plan, Boolean(active))
      .then(props.refresh)
      .catch((e) => {
        setFresh(!active);
        props.notify(messageOf(e));
      });
  };
  const literature = (on: boolean) =>
    update({
      literatureOnly: on,
      steps: on
        ? [
            phases[0],
            t("Review sources and write a literature synthesis, separating unverified references. Do not run experiments."),
          ]
        : [...phases],
    });
  return (
    <>
      <div className="grid grid-cols-2 items-start gap-x-14 gap-y-10 @max-[790px]:grid-cols-1">
        <section className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-2.5">
            <h2 className="study-heading">{t("Research question")}</h2>
            {/* Once it is under way the question is what the page is about, and no longer a field. */}
            <div
              className={classes("grows text-base", asked ? "after:p-0" : "after:border after:border-transparent after:px-2.5 after:py-2")}
              data-text={plan.question}
            >
              <Textarea
                className={classes("min-h-24 text-base", asked && "min-h-0 resize-none border-0 bg-transparent p-0 disabled:opacity-100")}
                aria-label={t("Research question")}
                value={plan.question}
                disabled={asked}
                onChange={(e) => update({ question: e.target.value })}
                placeholder={t("What do you want to test?")}
              />
            </div>
            {active ? (
              <div role="status" className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                  <Badge tone={active.state === "running" ? "accent" : active.state === "held" ? "wait" : "good"}>
                    {active.state === "running" ? t("Running") : active.state === "held" ? t("Paused") : t("Execution completed")}
                  </Badge>
                  <span>{durationText(active.elapsed)}</span>
                  {plan.dollars ? <span>${active.cost.toFixed(3)}</span> : null}
                </div>
                {active.message ? <p>{active.message}</p> : null}
                {active.state === "complete" && plan.literatureOnly ? <p>{t("Literature review · check source support")}</p> : null}
                {active.state === "complete" && !plan.literatureOnly ? (
                  measured.length ? (
                    measured.map((r) => (
                      <p key={r.id} title={r.id}>
                        {runTitle(props.records, r.id)} · {analysisStatus(r, props.records.findings)}
                      </p>
                    ))
                  ) : (
                    <p>{t("Missing experimental samples · analysis and researcher review pending")}</p>
                  )
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="grid grid-cols-2 items-end gap-3">
            <Field label={t("Time limit (min)")}>
              <Input
                type="number"
                min={1}
                disabled={busy}
                value={plan.minutes}
                onChange={(e) => update({ minutes: Number(e.target.value) })}
              />
            </Field>
            <Field label={t("API stop threshold (USD, 0 disables)")}>
              <Input
                type="number"
                min={0}
                disabled={busy}
                value={plan.dollars}
                onChange={(e) => update({ dollars: Number(e.target.value) })}
              />
            </Field>
          </div>
          <Field label={t("Compute instructions")}>
            <Input disabled={busy} value={plan.compute} onChange={(e) => update({ compute: e.target.value })} />
          </Field>
          <Field label={t("Additional instructions")}>
            <Textarea disabled={busy} value={plan.notes} onChange={(e) => update({ notes: e.target.value })} />
          </Field>
          <div className="flex flex-col gap-2.5">
            <CheckboxField checked={!!plan.literatureOnly} disabled={asked} onCheckedChange={literature}>
              {t("Literature only")}
            </CheckboxField>
            <CheckboxField disabled={busy} checked={Boolean(plan.lookup)} onCheckedChange={(lookup) => update({ lookup })}>
              {t("Send the question to Crossref and check up to ten cited DOIs")}
            </CheckboxField>
            <CheckboxField disabled={busy} checked={Boolean(plan.remote)} onCheckedChange={(remote) => update({ remote })}>
              {t("Use the configured SSH worker for experiments")}
            </CheckboxField>
            <CheckboxField disabled={busy} checked={plan.team} onCheckedChange={(team) => update({ team })}>
              {t("Run two independent read-only reviews before writing the report")}
            </CheckboxField>
            {plan.team ? (
              <div className="ml-6 flex flex-col gap-3">
                <CheckboxField disabled={busy} checked={!!plan.extendedReview} onCheckedChange={(extendedReview) => update({ extendedReview })}>
                  {t("Add literature, methods, statistics and peer review (six calls total)")}
                </CheckboxField>
                <div className="grid grid-cols-2 gap-3">
                  {[
                    t("Counterexample reviewer"),
                    t("Reproducibility reviewer"),
                    ...(plan.extendedReview ? [t("Literature"), t("Method"), t("Statistics"), t("Peer review")] : []),
                  ].map((role, i) => (
                    <Choice
                      key={role}
                      label={role}
                      disabled={busy}
                      value={plan.reviewers?.[i] || "default"}
                      options={[{ value: "default", label: t("Research assistant") }, ...reviewers]}
                      onChange={(value) => {
                        const next = [...(plan.reviewers ?? ["", ""])];
                        next[i] = value === "default" ? "" : value;
                        update({ reviewers: next });
                      }}
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          <p className="studio-note">
            {t(
              "Auto can edit this project and run experiments. Stay in the app for scheduling. Limits check recorded calls and elapsed time, so a call can exceed the threshold. Compute instructions are advisory. Stopping the assistant does not stop experiments.",
            )}
          </p>
          <div className="study-actions">
            {busy ? (
              <>
                <Button variant="outline" onClick={() => study.pause()}>
                  {t("Pause after step")}
                </Button>
                <Button variant="danger" onClick={() => void study.stop().catch((e) => props.notify(messageOf(e)))}>
                  {t("Stop")}
                </Button>
              </>
            ) : (
              <>
                {active?.state !== "complete" ? (
                  <Button disabled={!plan.question.trim() || !plan.steps.length || plan.steps.some((s) => !s.trim())} onClick={run}>
                    {active ? t("Resume study") : t("Start in Auto")}
                  </Button>
                ) : null}
                {active?.report ? <Button onClick={() => props.show("outputs")}>{subLabels.outputs}</Button> : null}
                {active && !turns.length && active.ids.length ? (
                  <Button variant="outline" onClick={() => props.show("replay")}>
                    {t("Replay")}
                  </Button>
                ) : null}
                {active ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setFresh(true);
                      update({ question: "", notes: "" });
                    }}
                  >
                    {t("New study")}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </section>
        <section className="min-w-0">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="study-heading">{t("Study plan")}</h2>
            <span className="text-xs text-muted-foreground tabular-nums">
              {index} / {plan.steps.length}
            </span>
          </div>
          {/* The rule over the list, which fills as the study goes on. */}
          <progress className="mt-3 h-0.5! w-full" aria-label={t("Study plan")} value={index} max={plan.steps.length} />
          <ol className="m-0 list-none p-0">
            {plan.steps.map((step, i) => (
              <Step
                key={i}
                place={i + 1}
                text={step}
                state={i < index ? "done" : active && i === index ? "now" : "ahead"}
                locked={busy || i < index}
                onChange={(text) => update({ steps: plan.steps.map((s, n) => (n === i ? text : s)) })}
                onRemove={
                  !busy && i >= index && i < plan.steps.length - 1
                    ? () => update({ steps: plan.steps.filter((_, n) => n !== i) })
                    : undefined
                }
              />
            ))}
          </ol>
          {!busy && index < plan.steps.length ? (
            <Button
              variant="ghost"
              size="small"
              className="mt-2 -ml-3 text-muted-foreground"
              onClick={() => update({ steps: [...plan.steps.slice(0, -1), "", ...plan.steps.slice(-1)] })}
            >
              <PlusMark />
              {t("Add step before report")}
            </Button>
          ) : null}
        </section>
      </div>
      {active && (active.sources?.length || turns.length) ? (
        <div className="setup mt-10">
          {active.sources?.length ? (
            <details>
              <summary>
                Crossref <small>{active.sources.length}</small>
              </summary>
              {active.sources.map((item) => (
                <p key={item.doi} className="mb-1">
                  {item.title} <code className="text-xs text-muted-foreground">{item.doi}</code>
                </p>
              ))}
            </details>
          ) : null}
          {turns
            .slice()
            .reverse()
            .map((turn) => (
              <details key={turn.id} open={turn.status === "waiting_approval" || turn.status === "running"}>
                <summary title={turn.id}>
                  <span className="min-w-0 truncate">{stageOf(turn.input)}</span>
                  <small className="flex-none">
                    {turnLabel(turn.status)}
                    {turn.actions.length === 1 ? " · " + t("1 tool call") : null}
                    {turn.actions.length > 1 ? " · " + t("{count} tool calls", { count: turn.actions.length }) : null}
                  </small>
                </summary>
                {/* The chat's column centers itself; here an answer stands under its own line, like all of the page. */}
                <div className="max-w-[780px] pl-5">
                  <Turn run={turn} projectId={props.project.id} />
                </div>
              </details>
            ))}
        </div>
      ) : null}
    </>
  );
}

/** The stage a turn was sent to do, out of the instructions it was sent with, or their first line. */
function stageOf(input: string): string {
  return /^Stage: (.+)$/m.exec(input)?.[1] ?? input.split("\n", 1)[0];
}

/** One step of the plan: words to read, and the field they are changed in once they are pointed at. */
function Step(props: {
  place: number;
  text: string;
  state: "done" | "now" | "ahead";
  locked: boolean;
  onChange: (text: string) => void;
  onRemove?: () => void;
}) {
  return (
    <li className="group flex items-start gap-1 border-b border-border py-1">
      <span
        className={classes(
          "flex h-8 w-5 flex-none items-center text-xs tabular-nums",
          props.state === "done" ? "text-good" : props.state === "now" ? "font-semibold text-primary" : "text-muted-foreground",
        )}
      >
        {props.state === "done" ? <CheckMark className="-ml-0.5" /> : props.place}
      </span>
      <div className="grows min-w-0 flex-1 text-sm after:border after:border-transparent after:px-2 after:py-1.5" data-text={props.text}>
        <Textarea
          className={classes(
            "min-h-0 resize-none overflow-hidden border-transparent bg-transparent px-2 py-1.5 disabled:opacity-100",
            "focus-visible:bg-field enabled:hover:border-input enabled:hover:bg-field",
            props.state === "done" && "text-muted-foreground",
          )}
          rows={1}
          aria-label={String(props.place)}
          disabled={props.locked}
          value={props.text}
          onChange={(e) => props.onChange(e.target.value)}
        />
      </div>
      {props.onRemove ? (
        <Button
          variant="ghost"
          size="icon-small"
          className="mt-0.5 -mr-1.5 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
          aria-label={t("Remove step")}
          onClick={props.onRemove}
        >
          <CloseMark />
        </Button>
      ) : (
        <span className="-mr-1.5 w-7 flex-none" />
      )}
    </li>
  );
}

/** The report's source and its preview: as tall as each other, and what is left of the window under what chooses them. */
const PANE = "h-[clamp(20rem,calc(100vh-30rem),42rem)] overflow-auto";

/** Reports and project artifacts share the same findings and evidence links. */
function Deliverables(props: StudioProps) {
  const { records, project, refresh } = props;
  const [selected, setSelected] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const { busy, act, notice } = useAction(props.notify);
  const [paths, setPaths] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    void desktop.projects
      .files(project.id, ".md")
      .then((list) => {
        if (current) setPaths(list);
      })
      .catch(() => {
        if (current) setPaths([]);
      });
    return () => {
      current = false;
    };
  }, [project.id, records.runs, records.findings]);
  const [reference, cite] = useState("none");
  const [scope, setScope] = useState("");
  const study = useStudy();
  // Every question can scope the evidence, named by its own title; one with no experiments yet cites no runs.
  const questions = (study.lists.questions ?? []).map((q) => q.id);
  const questionTitle = (id: string) => study.lists.questions?.find((q) => q.id === id)?.title ?? id;
  useEffect(() => {
    setScope("");
    cite("none");
  }, [study.scope.questionId]);
  const chosen = scope || (questions.includes(study.scope.questionId) ? study.scope.questionId : questions.at(-1)) || "none";
  /** The question a run was made for: the one its version was frozen with, or its experiment's. */
  const questionOf = (r: ExperimentRun) =>
    records.versions.find((v) => v.id === r.versionId)?.questionId ?? records.experiments.find((e) => e.id === r.experimentId)?.questionId;
  const selectedRuns = new Set(records.runs.filter((r) => questionOf(r) === chosen).map((r) => r.id));
  const extra = records.runs.find((r) => r.id === reference && !selectedRuns.has(r.id));
  if (extra) selectedRuns.add(extra.id);
  const reports = records.entries.filter((entry) => {
    if (noteOf(entry) || !["report", "plan", "review"].includes(entry.kind)) return false;
    const linked = referencedRuns(entry.content, records.runs);
    return !study.scope.questionId || !linked.length || linked.every((r) => study.scope.runIds.has(r.id));
  });
  const report = reports.find((r) => r.id === selected) ?? reports.at(-1);
  const [run, setRun] = useState("");
  const evidence = useRef<HTMLHeadingElement>(null);
  const previous = report
    ? reports
        .slice(0, reports.indexOf(report))
        .filter((e) => e.title === report.title && e.kind === report.kind)
        .at(-1)
    : undefined;
  const body = report ? (edits[report.id] ?? report.content) : "";
  const delta = previous ? changedLines(previous.content, body) : null;
  // The Markdown files and saved documents a report can be started from.
  const manuscripts = [
    ...manuscriptPaths(paths, records.artifacts).map((path) => ({
      key: path,
      title: path,
      open: async () => {
        const view = await service.readSource(project.id, path);
        if (view.kind !== "file") throw new Error(t("Source hash changed"));
        return view.content;
      },
    })),
    ...records.artifacts
      .filter((a) => a.packaged && a.kind === "document" && (a.mime === "text/markdown" || a.sourcePath?.endsWith(".md")))
      .map((a) => ({
        key: a.id,
        title: a.title,
        open: async () => {
          const item = await service.artifactContent(project.id, a.id);
          if (item.sha256 !== a.sha256) throw new Error(t("Source hash changed"));
          const text = new TextDecoder().decode(Uint8Array.from(atob(item.data), (c) => c.charCodeAt(0)));
          return (a.runId ? a.runId + "\n\n" : "") + text;
        },
      })),
  ];
  const cited = records.runs.filter((r) => body.includes(r.id));
  const shownRun = run || records.runs.at(-1)?.id;
  return (
    <>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <Choice
            className="max-w-[30rem] flex-[3_1_300px]"
            label={t("Evidence scope")}
            value={chosen}
            onChange={(id) => {
              setScope(id);
              cite("none");
            }}
            options={[
              ...questions.map((id) => ({ value: id, label: questionTitle(id) })),
              { value: "none", label: t("No question selected") },
              { value: "all", label: t("Entire project · includes unrelated work") },
            ]}
          />
          {chosen !== "all" && chosen !== "none" ? (
            <Choice
              className="max-w-[22rem] flex-[2_1_220px]"
              label={t("Cite another run")}
              value={extra?.id ?? "none"}
              onChange={cite}
              options={[
                { value: "none", label: t("None") },
                ...runChoices(
                  records,
                  records.runs.filter((r) => r.id === extra?.id || !selectedRuns.has(r.id)),
                ),
              ]}
            />
          ) : null}
        </div>
        <div className="study-actions">
          <Button
            disabled={busy || chosen === "none"}
            onClick={() =>
              void act(async () => {
                const saved = await service.addEntry(
                  project.id,
                  "report",
                  project.name,
                  evidenceReport(
                    project.name,
                    chosen === "all" ? records : studyEvidence(records, selectedRuns),
                    "Scope · " +
                      chosen +
                      (chosen !== "all" && extra ? "\nExplicit cross-study citation · " + extra.id + " · " + extra.versionId : ""),
                  ),
                );
                await refresh();
                setSelected(saved.id);
              })
            }
          >
            {t("Generate evidence report")}
          </Button>
          {manuscripts.length ? (
            <Menu>
              <MenuTrigger render={<Button variant="outline" className="pr-2" disabled={busy} />}>
                {t("Open manuscript as report copy")}
                <ChevronMark className="size-3.5 rotate-90 text-muted-foreground" />
              </MenuTrigger>
              <MenuContent align="start" className="min-w-(--anchor-width)">
                {manuscripts.map((item) => (
                  <MenuItem
                    key={item.key}
                    onClick={() =>
                      void act(async () => {
                        const saved = await service.addEntry(project.id, "report", item.title, await item.open());
                        await refresh();
                        setSelected(saved.id);
                      })
                    }
                  >
                    {item.title}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          ) : null}
          <Button variant="outline" onClick={() => props.show("manuscript")}>
            {t("Open LaTeX")}
          </Button>
        </div>
      </div>
      {report ? (
        <section className="mt-8 flex flex-col gap-4 border-t border-border pt-7">
          <div className="flex flex-wrap items-end gap-2">
            <Choice
              className="max-w-[30rem] flex-[1_1_240px]"
              label={t("Reports, reviews and plans")}
              value={report.id}
              onChange={setSelected}
              options={reports
                .map((r) => ({ value: r.id, label: r.title, hint: ENTRY_LABELS[r.kind] + " · " + when(r.createdAt) }))
                .reverse()}
            />
            <span className="mr-auto flex h-8 items-center px-1 text-xs text-muted-foreground" title={whenFull(report.createdAt)}>
              {ENTRY_LABELS[report.kind]} · {when(report.createdAt)}
            </span>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const path = `exports/report-${crypto.randomUUID()}.md`;
                    const status = reviewHeader(cited, records.findings);
                    await service.exportFile(project.id, path, status && !body.includes(status) ? status + "\n\n" + body : body);
                    service.open(project.id, { kind: "file", path });
                    props.go("Workspace");
                  })
                }
              >
                {t("Export Markdown")}
              </Button>
              <Button
                variant="outline"
                disabled={busy || !body.trim()}
                title={t("One file for somebody without the app: the report, its figures and the runs behind it. It opens in any browser.")}
                onClick={() =>
                  void act(async () => {
                    const page = await pageOf(project.id, report, body, records, cited);
                    const link = document.createElement("a");
                    link.href = URL.createObjectURL(new Blob([page], { type: "text/html" }));
                    link.download = `${report.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "report"}.html`;
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
                  })
                }
              >
                {t("Export page")}
              </Button>
              <Button
                variant="outline"
                disabled={busy || !body.trim()}
                onClick={() =>
                  void act(async () => {
                    const saved = await service.addEntry(project.id, "report", report.title, body);
                    await refresh();
                    setSelected(saved.id);
                  })
                }
              >
                {t("Save as new report")}
              </Button>
            </div>
          </div>
          <ClaimsCheck projectId={project.id} text={body} />
          {previous && delta ? (
            <details>
              <summary>
                {t("Changes since previous draft")}{" "}
                <span className="font-normal text-muted-foreground tabular-nums">
                  +{delta.added.length} −{delta.removed.length}
                </span>
              </summary>
              <div className="mt-2 max-h-72 overflow-auto rounded-lg bg-card px-4 py-3 font-mono text-xs">
                {delta.removed.map((l) => (
                  <div className="text-destructive" key={l.line}>
                    − {l.line} · {l.text}
                  </div>
                ))}
                {delta.added.map((l) => (
                  <div className="text-good" key={l.line}>
                    + {l.line} · {l.text}
                  </div>
                ))}
              </div>
            </details>
          ) : null}
          <div className="grid grid-cols-2 gap-4 @max-[690px]:grid-cols-1">
            <Field label="Markdown">
              <Textarea
                className={classes(PANE, "resize-y rounded-lg px-4 py-3 font-mono text-xs field-sizing-fixed")}
                aria-label="Markdown"
                value={body}
                onChange={(e) => setEdits({ ...edits, [report.id]: e.target.value })}
              />
            </Field>
            <div className="flex min-w-0 flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">{t("Preview")}</span>
              <div className={classes(PANE, "rounded-lg bg-card px-5 py-4")}>
                {/* What is known of the runs it cites, before anything the report says about them. */}
                {cited.length ? (
                  <div className="mb-4 flex flex-col gap-1 border-b border-border pb-3 text-xs text-muted-foreground">
                    {cited.map((r) => (
                      <div key={r.id} className="flex items-baseline gap-3" title={r.id}>
                        <span className="min-w-0 flex-1">
                          {versionTitle(records, r.versionId)} · {analysisStatus(r, records.findings)}
                        </span>
                        {study.scope.runIds.has(r.id) ? (
                          <button
                            type="button"
                            className="run-evidence text-xs!"
                            aria-label={t("Evidence") + " · " + shortId(r.id)}
                            onClick={() => study.inspect({ runId: r.id })}
                          >
                            {t("Evidence")}
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
                <FormattedOutput text={body} />
              </div>
            </div>
          </div>
        </section>
      ) : null}
      <Heading>{t("Findings")}</Heading>
      {records.findings.length ? (
        records.findings.map((f) => (
          <div className="finding" key={f.id}>
            <p>{f.text}</p>
            <div className="finding-source">
              <span className={f.kind === "ai_suggestion" ? "text-violet" : undefined}>
                {FINDING_LABELS[f.kind]}
                {byAssistant(f) ? " · " + t("by the assistant") : f.kind === "ai_suggestion" ? "" : " · " + t("yours")}
              </span>
              {(f.runIds ?? []).map((id) => (
                <button
                  key={id}
                  type="button"
                  className="run-evidence"
                  title={runTitle(records, id)}
                  aria-label={t("Samples") + " · " + id}
                  onClick={() => {
                    service.open(project.id, { kind: "sample", runId: id });
                    props.go("Samples");
                  }}
                >
                  {shortId(id)}
                </button>
              ))}
              {f.inspectionIds?.length ? (
                <button type="button" className="scope-link" onClick={() => props.go("Inspect")}>
                  {t("Inspect")}
                </button>
              ) : null}
            </div>
          </div>
        ))
      ) : (
        <p className="text-xs text-muted-foreground">{t("None yet")}</p>
      )}
      <Heading ref={evidence}>{t("Evidence and outputs")}</Heading>
      {records.runs.length ? (
        <Choice
          className="mb-3 max-w-[30rem]"
          ariaLabel={t("Evidence and outputs")}
          value={shownRun ?? ""}
          options={runChoices(records, records.runs).reverse()}
          onChange={setRun}
        />
      ) : null}
      {shownRun ? <Evidence key={shownRun} projectId={project.id} runId={shownRun} /> : null}
      {records.artifacts.length ? (
        <>
          <h3 className="mt-6 mb-1 text-sm font-semibold">{t("Saved outputs")}</h3>
          <div className="border-t border-border">
            {records.artifacts.map((a) => (
              <Row key={a.id}>
                <div>
                  <div className="font-medium">{a.title}</div>
                  <div className="text-xs text-muted-foreground">
                    {ARTIFACT_LABELS[a.kind] ?? a.kind} · {a.runId ? runTitle(records, a.runId) : (a.inspectionId ?? a.uri)}
                    {a.runId ? <code className="ml-1.5" title={a.runId}>{shortId(a.runId)}</code> : null}
                  </div>
                </div>
                {a.runId ? (
                  <button
                    type="button"
                    className="run-evidence px-2"
                    onClick={() => {
                      setRun(a.runId!);
                      // It opens over this list, which can be longer than the window.
                      evidence.current?.scrollIntoView({ block: "start", behavior: "smooth" });
                    }}
                  >
                    {t("Evidence")}
                  </button>
                ) : null}
                {a.packaged ? (
                  <button
                    type="button"
                    className="run-evidence w-20 text-right! disabled:opacity-50"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        const item = await service.artifactContent(project.id, a.id);
                        const link = document.createElement("a");
                        link.href = URL.createObjectURL(
                          new Blob([Uint8Array.from(atob(item.data), (c) => c.charCodeAt(0))], { type: item.mime }),
                        );
                        const extension =
                          (
                            {
                              "application/json": "json",
                              "application/pdf": "pdf",
                              "image/png": "png",
                              "image/jpeg": "jpg",
                              "image/webp": "webp",
                            } as Record<string, string>
                          )[item.mime] ?? "txt";
                        link.download = a.id + "." + extension;
                        link.click();
                        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
                      })
                    }
                  >
                    {t("Download")}
                  </button>
                ) : (
                  <span className="w-20" />
                )}
              </Row>
            ))}
          </div>
        </>
      ) : null}
      <div className={classes("setup", records.artifacts.length ? "border-t-0!" : shownRun && "mt-6")}>
        <Artifacts key={run} projectId={project.id} runId={shownRun} notify={props.notify} go={props.go} />
        <ResearchBundle projectId={project.id} notify={props.notify} go={props.go} onImported={() => void refresh()} />
      </div>
      {notice}
    </>
  );
}
