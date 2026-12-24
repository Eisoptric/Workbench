import { referencedRuns, changedLines } from "../../domain/study-scope.js";
import { Handoff } from "./Handoff.js";
import { useStudy } from "../shell/StudyContext.js";
import { subLabels } from "../shell/navigation.js";
import { useEffect, useState, useSyncExternalStore } from "react";
import { desktop } from "../../application/desktop.js";
import { noteOf } from "../../domain/workflow.js";
import { phases, type Plan } from "../../application/study.js";
import { t } from "../../domain/i18n.js";
import { analysisStatus, reviewHeader } from "../../domain/audit.js";
import { manuscriptPaths, studyEvidence, evidenceReport } from "../../domain/studio.js";
import { useAction, views, type View, type StudioProps } from "./shared.js";
import { Turn } from "../assistant/Turn.js";
import { Evidence } from "../experiments/Evidence.js";
import { Artifacts } from "../experiments/Artifacts.js";
import { ResearchBundle } from "../experiments/ResearchBundle.js";
import { FormattedOutput } from "../FormattedOutput.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { Loading, messageOf } from "../ui/Parts.js";
import { Button } from "../ui/base/Button.js";
import { Card } from "../ui/base/Card.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Textarea } from "../ui/base/Textarea.js";
import { useRecords } from "../ui/useRecords.js";
import { Library } from "./Library.js";
import { Figures } from "./Figures.js";
import { Manuscript } from "./Manuscript.js";
import { Replay } from "./Replay.js";
import { ResearchMap } from "./Cycle.js";
import { Lab, PeerReview } from "./Review.js";
import { Compute } from "./Compute.js";
import { Trials, Monitor } from "./Trials.js";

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
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="studio research-page mx-auto w-full max-w-[1160px] px-5 py-5">
        <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="page-heading">{subLabels[view]}</h1>
          <span className="text-xs text-muted-foreground">{props.project.name}</span>
        </header>

        {failed ? (
          <Button variant="outline" onClick={() => void refresh()}>
            {t("Try again")}
          </Button>
        ) : null}
        {!value && !failed ? <Loading /> : null}
        {value
          ? [...visited].map((key) => {
              const Panel = panels[key];
              const scoped = scope.questionId && ["trials", "monitor", "compute", "figures"].includes(key);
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
                <div key={key} className="mt-5" hidden={key !== view}>
                  <Panel {...props} records={records} refresh={refresh} show={select} prepare={prepare} prepared={prepared} />
                </div>
              );
            })
          : null}
      </div>
    </div>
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
  return (
    <>
      <div className="studio-grid">
        <Card>
          <h2 className="study-heading">{t("Research question")}</h2>
          <label>
            <input
              type="checkbox"
              checked={!!plan.literatureOnly}
              disabled={busy || !!active}
              onChange={(e) =>
                update({
                  literatureOnly: e.target.checked,
                  steps: e.target.checked
                    ? [
                        phases[0],
                        t("Review sources and write a literature synthesis, separating unverified references. Do not run experiments."),
                      ]
                    : [...phases],
                })
              }
            />{" "}
            {t("Literature only")}
          </label>
          <Textarea
            aria-label={t("Research question")}
            value={plan.question}
            disabled={busy || Boolean(active)}
            onChange={(e) => update({ question: e.target.value })}
            placeholder={t("What do you want to test?")}
          />
          <div className="studio-row">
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
          <label>
            <input type="checkbox" disabled={busy} checked={Boolean(plan.lookup)} onChange={(e) => update({ lookup: e.target.checked })} />{" "}
            {t("Send the question to Crossref and check up to ten cited DOIs")}
          </label>
          <label>
            <input type="checkbox" disabled={busy} checked={Boolean(plan.remote)} onChange={(e) => update({ remote: e.target.checked })} />{" "}
            {t("Use the configured SSH worker for experiments")}
          </label>
          <label>
            <input type="checkbox" disabled={busy} checked={plan.team} onChange={(e) => update({ team: e.target.checked })} />{" "}
            {t("Run two independent read-only reviews before writing the report")}
          </label>
          {plan.team ? (
            <div className="studio-grid">
              <label>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={!!plan.extendedReview}
                  onChange={(e) => update({ extendedReview: e.target.checked })}
                />{" "}
                {t("Add literature, methods, statistics and peer review (six calls total)")}
              </label>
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
          ) : null}
          <p className="studio-note">
            {t(
              "Auto can edit this project and run experiments. Stay in the app for scheduling. Limits check recorded calls and elapsed time, so a call can exceed the threshold. Compute instructions are advisory. Stopping the assistant does not stop experiments.",
            )}
          </p>
          <div className="studio-row">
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
                {active?.report ? <Button onClick={() => props.show("outputs")}>{subLabels.outputs}</Button> : null}
              </>
            )}
          </div>
        </Card>
        <Card>
          <div className="studio-row">
            <h2 className="study-heading">{t("Study plan")}</h2>
            <code>
              {index} / {plan.steps.length}
            </code>
          </div>
          <progress className="w-full accent-(--accent)" aria-label={t("Study plan")} value={index} max={plan.steps.length} />
          {plan.steps.map((step, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className={i < index ? "text-good" : i === index ? "text-primary" : "text-muted-foreground"}>
                {i < index ? "✓" : i + 1}
              </span>
              <Textarea
                className="min-h-9 text-xs"
                rows={1}
                aria-label={String(i + 1)}
                disabled={busy || i < index}
                value={step}
                onChange={(e) => update({ steps: plan.steps.map((s, n) => (n === i ? e.target.value : s)) })}
              />
              {!busy && i >= index && i < plan.steps.length - 1 ? (
                <Button
                  variant="ghost"
                  size="small"
                  aria-label={t("Remove step")}
                  onClick={() => update({ steps: plan.steps.filter((_, n) => n !== i) })}
                >
                  ×
                </Button>
              ) : null}
            </div>
          ))}
          {!busy && index < plan.steps.length ? (
            <Button variant="outline" onClick={() => update({ steps: [...plan.steps.slice(0, -1), "", ...plan.steps.slice(-1)] })}>
              {t("Add step before report")}
            </Button>
          ) : null}
          {active ? (
            <div role="status" className="studio-note">
              {active.state === "running" ? t("Running") : active.state === "held" ? t("Paused") : t("Execution completed")} ·{" "}
              {Math.round(active.elapsed / 1000)} s {plan.dollars ? " · $" + active.cost.toFixed(3) : ""} {active.message}
              {active.state === "complete" && (
                <p>
                  {plan.literatureOnly
                    ? t("Literature review · check source support")
                    : props.records.runs
                        .filter((r) => r.status === "completed" && r.samples && r.threadId === active.thread)
                        .map((r) => r.id + " · " + analysisStatus(r, props.records.findings))
                        .join(" / ") || t("Missing experimental samples · analysis and researcher review pending")}
                </p>
              )}
            </div>
          ) : null}
        </Card>
      </div>
      {active?.sources?.length ? (
        <details className="mt-3">
          <summary>Crossref · {active.sources.length}</summary>
          {active.sources.map((item) => (
            <p key={item.doi}>
              {item.title} · {item.doi}
            </p>
          ))}
        </details>
      ) : null}
      {active && !turns.length && active.ids.length ? (
        <Button className="mt-3" variant="outline" onClick={() => props.show("replay")}>
          {t("Replay")}
        </Button>
      ) : null}
      {active
        ? turns
            .slice()
            .reverse()
            .map((turn) => (
              <details
                key={turn.id}
                className="mt-3 rounded-lg border border-border bg-card p-3"
                open={turn.status === "waiting_approval" || turn.status === "running"}
              >
                <summary>
                  {turn.status} · {turn.id} · {turn.actions.length} {t("Tool actions")}
                </summary>
                <Turn run={turn} />
              </details>
            ))
        : null}
    </>
  );
}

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
  const selectedRuns = new Set(
    records.runs
      .filter(
        (r) =>
          (records.versions.find((v) => v.id === r.versionId)?.questionId ??
            records.experiments.find((e) => e.id === r.experimentId)?.questionId) === chosen,
      )
      .map((r) => r.id),
  );
  const extra = records.runs.find((r) => r.id === reference && !selectedRuns.has(r.id));
  if (extra) selectedRuns.add(extra.id);
  const reports = records.entries.filter((entry) => {
    if (noteOf(entry) || !["report", "plan", "review"].includes(entry.kind)) return false;
    const linked = referencedRuns(entry.content, records.runs);
    return !study.scope.questionId || !linked.length || linked.every((r) => study.scope.runIds.has(r.id));
  });
  const report = reports.find((r) => r.id === selected) ?? reports.at(-1);
  const [run, setRun] = useState("");
  const previous = report
    ? reports
        .slice(0, reports.indexOf(report))
        .filter((e) => e.title === report.title && e.kind === report.kind)
        .at(-1)
    : undefined;
  const body = report ? (edits[report.id] ?? report.content) : "";
  const delta = previous ? changedLines(previous.content, body) : null;
  return (
    <div className="studio-stack">
      <Choice
        label={t("Evidence scope")}
        value={chosen}
        onChange={(id) => {
          setScope(id);
          cite("none");
        }}
        options={[
          ...questions.map((id) => ({ value: id, label: questionTitle(id), hint: id })),
          { value: "none", label: t("No question selected") },
          { value: "all", label: t("Entire project · includes unrelated work") },
        ]}
      />
      {chosen !== "all" && chosen !== "none" && (
        <Choice
          label={t("Cite another run")}
          value={extra?.id ?? "none"}
          onChange={cite}
          options={[
            { value: "none", label: t("None") },
            ...records.runs
              .filter((r) => r.id === extra?.id || !selectedRuns.has(r.id))
              .map((r) => ({ value: r.id, label: r.id + " · " + r.versionId })),
          ]}
        />
      )}
      <div className="studio-row">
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
        <Button variant="outline" onClick={() => props.show("manuscript")}>
          {t("Open LaTeX")}
        </Button>
      </div>
      {manuscriptPaths(paths, records.artifacts).map((path) => (
        <Button
          key={path}
          variant="outline"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              const view = await service.readSource(project.id, path);
              if (view.kind !== "file") throw new Error(t("Source hash changed"));
              const saved = await service.addEntry(project.id, "report", path, view.content);
              await refresh();
              setSelected(saved.id);
            })
          }
        >
          {t("Open manuscript as report copy")} · {path}
        </Button>
      ))}
      {records.artifacts
        .filter((a) => a.packaged && a.kind === "document" && (a.mime === "text/markdown" || a.sourcePath?.endsWith(".md")))
        .map((a) => (
          <Button
            key={a.id}
            variant="outline"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const item = await service.artifactContent(project.id, a.id);
                if (item.sha256 !== a.sha256) throw new Error(t("Source hash changed"));
                const text = new TextDecoder().decode(Uint8Array.from(atob(item.data), (c) => c.charCodeAt(0)));
                const saved = await service.addEntry(project.id, "report", a.title, (a.runId ? a.runId + "\n\n" : "") + text);
                await refresh();
                setSelected(saved.id);
              })
            }
          >
            {t("Open manuscript as report copy")} · {a.title}
          </Button>
        ))}
      {report ? (
        <Card>
          <Choice
            label={t("Reports, reviews and plans")}
            value={report.id}
            onChange={setSelected}
            options={reports
              .map((r) => ({ value: r.id, label: r.title + " · " + r.kind + " · " + new Date(r.createdAt).toLocaleString() }))
              .reverse()}
          />
          <div className="study-actions">
            {referencedRuns(body, study.scope.runs).map((r) => (
              <button className="scope-link" key={r.id} onClick={() => study.inspect({ runId: r.id })}>
                {t("Evidence")} · {r.id.slice(-8)}
              </button>
            ))}
          </div>
          {previous && delta && (
            <details>
              <summary>
                {t("Changes since previous draft")} · +{delta.added.length} −{delta.removed.length}
              </summary>
              <div className="results-scroll">
                {delta.removed.map((l) => (
                  <p className="health-warning" key={l.line}>
                    − {l.line} · {l.text}
                  </p>
                ))}
                {delta.added.map((l) => (
                  <p className="health-done" key={l.line}>
                    + {l.line} · {l.text}
                  </p>
                ))}
              </div>
            </details>
          )}
          <div className="studio-grid">
            <Textarea
              className="h-80 overflow-auto font-mono text-xs"
              aria-label="Markdown"
              value={body}
              onChange={(e) => setEdits({ ...edits, [report.id]: e.target.value })}
            />
            <div className="h-80 overflow-auto">
              <p>
                {reviewHeader(
                  records.runs.filter((r) => body.includes(r.id)),
                  records.findings,
                )}
              </p>
              <FormattedOutput text={body} />
            </div>
          </div>
          <div className="studio-row">
            <Button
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
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const path = `exports/report-${crypto.randomUUID()}.md`;
                  const status = reviewHeader(
                    records.runs.filter((r) => body.includes(r.id)),
                    records.findings,
                  );
                  await service.exportFile(project.id, path, status && !body.includes(status) ? status + "\n\n" + body : body);
                  service.open(project.id, { kind: "file", path });
                  props.go("Workspace");
                })
              }
            >
              {t("Export Markdown")}
            </Button>
          </div>
        </Card>
      ) : null}
      <h2 className="section-heading">{t("Findings")}</h2>
      {records.findings.map((f) => (
        <Card key={f.id}>
          <p>{f.text}</p>
          <div className="studio-row">
            {(f.runIds ?? []).map((id) => (
              <Button
                key={id}
                variant="outline"
                size="small"
                onClick={() => {
                  service.open(project.id, { kind: "sample", runId: id });
                  props.go("Samples");
                }}
              >
                {id}
              </Button>
            ))}
            {f.inspectionIds?.length ? <Button onClick={() => props.go("Inspect")}>{t("Inspect")}</Button> : null}
          </div>
        </Card>
      ))}
      {records.artifacts.length ? (
        <Card>
          <h2 className="study-heading">{t("Saved outputs")}</h2>
          {records.artifacts.map((a) => (
            <div className="studio-row" key={a.id}>
              <div>
                <strong>{a.title}</strong>
                <div className="studio-note">
                  {a.kind} · {a.runId ?? a.inspectionId ?? a.uri}
                </div>
              </div>
              {a.runId ? (
                <Button variant="outline" onClick={() => setRun(a.runId!)}>
                  {t("Evidence")}
                </Button>
              ) : null}
              {a.packaged ? (
                <Button
                  variant="outline"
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
                </Button>
              ) : null}
            </div>
          ))}
        </Card>
      ) : null}
      <Choice
        label={t("Evidence and outputs")}
        value={run || records.runs.at(-1)?.id || ""}
        options={records.runs.map((r) => ({ value: r.id, label: r.id + " · " + r.status }))}
        onChange={setRun}
      />
      {records.runs.length ? (
        <Evidence key={run || records.runs.at(-1)?.id} projectId={project.id} runId={run || records.runs.at(-1)!.id} />
      ) : null}
      <Artifacts key={run} projectId={project.id} runId={run || records.runs.at(-1)?.id} notify={props.notify} go={props.go} />
      <ResearchBundle projectId={project.id} notify={props.notify} go={props.go} onImported={() => void refresh()} />
      {notice}
    </div>
  );
}
