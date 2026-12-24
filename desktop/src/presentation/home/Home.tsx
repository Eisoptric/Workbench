import { useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { afterSubmission, homeRecords } from "../../application/home-records.js";
import { when, whenFull } from "../../application/when.js";
import { observations } from "../../domain/audit.js";
import { t } from "../../domain/i18n.js";
import {
  byAssistant,
  changedSince,
  FINDING_LABELS,
  lastActive,
  isResult,
  rewordedAfterRun,
  runHasResults,
  runStatusLabel,
  type Hypothesis,
  type Verdict,
} from "../../domain/research.js";
import { runHealth } from "../../domain/study-scope.js";
import { ImportResults } from "../experiments/ImportResults.js";
import { ResearchBundle } from "../experiments/ResearchBundle.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { useStudy } from "../shell/StudyContext.js";
import { Loading, messageOf, Page } from "../ui/Parts.js";
import { Badge } from "../ui/base/Badge.js";
import { Button } from "../ui/base/Button.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { classes } from "../ui/base/classes.js";
import { useRecords } from "../ui/useRecords.js";
import { FirstStudy } from "./FirstStudy.js";
import { Overview } from "./Overview.js";
import { Earlier } from "../Earlier.js";
import { Heading, Row } from "./Row.js";

const service = desktop.research;
const VERDICTS: Verdict[] = ["undecided", "supported", "refuted", "inconclusive"];
const VERDICT_LABELS: Record<Verdict, string> = {
  undecided: t("Undecided"),
  supported: t("Supported"),
  refuted: t("Refuted"),
  inconclusive: t("Inconclusive"),
};
const VERDICT_OPTIONS = VERDICTS.map((verdict) => ({ value: verdict, label: VERDICT_LABELS[verdict] }));
/** The color of a verdict's word; the word itself always says it too. */
const VERDICT_TEXT: Record<Verdict, string> = { undecided: "", supported: "text-good", refuted: "text-destructive", inconclusive: "text-wait" };
const MUTED = "text-xs text-muted-foreground";

/** Where the work stopped, what was restored, what changed since this device last looked, and what is still open. */
export function Home(props: ScreenProps) {
  const projectId = props.project.id;
  // The visit is marked once, when the screen opens, so the list says what changed since the time before.
  const [session] = useState(() => service.loadSession(projectId));
  const visited = session.visitedAt ?? null;
  const { scope, ready, choose, lists, refresh: reload, inspect, navigate } = useStudy();
  const { value: records, refresh, failed } = useRecords(() => homeRecords(service, projectId, scope), props.notify);
  const reviewRun = scope.runs.filter((r) => isResult(r) && runHasResults(r.status)).at(-1);
  useEffect(() => {
    if (ready) void refresh();
  }, [ready, refresh, reviewRun?.id, scope.questionId]);
  const marked = useRef(false);
  useEffect(() => {
    if (!records || marked.current) return;
    marked.current = true;
    service.visit(projectId);
  }, [projectId, records]);
  const [addingQuestion, setAddingQuestion] = useState(false);
  const [addingHypothesis, setAddingHypothesis] = useState(false);
  const [question, setQuestion] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [studyHidden, setStudyHidden] = useState(() => Boolean(session.firstStudyHidden));
  const fields = { question: useRef<HTMLInputElement>(null), hypothesis: useRef<HTMLInputElement>(null) };
  const focusField = (field: "question" | "hypothesis") => {
    const input = fields[field].current;
    input?.scrollIntoView({ block: "center", behavior: "smooth" });
    input?.focus({ preventScroll: true });
  };
  const hideStudy = () => {
    setStudyHidden(true);
    service.saveSession(projectId, { ...service.loadSession(projectId), firstStudyHidden: true });
  };

  async function act(action: () => Promise<unknown>) {
    try {
      await action();
      await reload("questions", "hypotheses");
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    }
  }

  if (!records || (!ready && !failed))
    return (
      <div className="research-page">
        {failed ? (
          <Button variant="outline" onClick={() => void refresh()}>
            {t("Try again")}
          </Button>
        ) : (
          <Loading />
        )}
      </div>
    );
  const lastWithResults = scope.runs.filter((r) => isResult(r) && runHasResults(r.status)).at(-1);
  const value = {
    ...records,
    ...scope,
    lastWithResults,
    review: lastWithResults?.id === records.lastWithResults?.id ? records.review : null,
  };
  const lastRun = value.runs.at(-1);
  const lastFinding = value.findings.at(-1);
  const lastQuestion = scope.questionId ? value.questions.at(-1) : undefined;
  const undecided = value.hypotheses.filter((item) => item.verdict === "undecided");
  const alerts = value.events.filter((event) => event.kind !== "assisted");
  const urgent = value.runs.filter((run) => runHealth(run) === "warning");
  const active = lastActive([value.runs, value.findings, value.hypotheses, value.questions]);
  /** A run by its experiment's name and the version it ran, which tells it from the others of that experiment. */
  const runName = (run: { id: string; experimentId: string; versionId: string }) => {
    const title = lists.experiments?.find((item) => item.id === run.experimentId)?.title;
    const version = lists.versions?.find((item) => item.id === run.versionId);
    return title ? [title, version && "v" + version.number].filter(Boolean).join(" · ") : run.id;
  };
  const since = [
    ...changedSince(value.runs, visited).map((run) => ({
      key: run.id,
      at: run.updatedAt,
      text: t("{run}: {status}, {count} samples", { run: runName(run), status: runStatusLabel(run.status), count: run.samples ?? 0 }),
      screen: "Experiments" as const,
    })),
    ...changedSince(value.findings, visited).map((item) => ({
      key: item.id,
      at: item.updatedAt,
      text:
        item.kind === "conclusion"
          ? t("Conclusion: {text}", { text: item.text })
          : item.kind === "ai_suggestion"
            ? t("AI suggestion: {text}", { text: item.text })
            : t("Observation: {text}", { text: item.text }),
      screen: "Experiments" as const,
    })),
    ...changedSince(value.hypotheses, visited).map((item) => ({
      key: item.id,
      at: item.updatedAt,
      text: t("Hypothesis {verdict}: {title}", { verdict: VERDICT_LABELS[item.verdict] ?? item.verdict, title: item.title }),
      screen: "Experiments" as const,
    })),
    ...value.events
      .filter((event) => !visited || event.at > visited)
      .map((event, index) => ({
        key: `${event.at}-${index}`,
        at: event.at,
        text:
          event.kind === "refused"
            ? t("Refused: {reason}", { reason: event.reason })
            : event.kind === "integrity_changed"
              ? t("Unattributed changes: {paths}", { paths: event.paths.join(", ") })
              : event.recordRevision
                ? event.tool + " · " + event.path + " · r" + event.recordRevision
                : t("Accepted a change to {path}", { path: event.path }),
        screen: "Protection" as const,
      })),
  ].sort((left, right) => right.at.localeCompare(left.at));
  // Of the whole project: it can belong to another question than the one that is shown.
  const seen = lists.runs?.find((run) => run.id === session.runId);
  /** Goes to the first verdict that is still open. */
  const reviewHypotheses = () => {
    const open = value.hypotheses.findIndex((item) => item.verdict === "undecided");
    const verdict = document.querySelectorAll<HTMLElement>("[data-tour=home-hypotheses] .verdict")[open];
    verdict?.scrollIntoView({ block: "center", behavior: "smooth" });
    verdict?.focus({ preventScroll: true });
  };
  const restored = [
    session.file ? t("{file} in the editor", { file: session.file }) : null,
    session.draft ? t("an unsaved draft of {file}", { file: session.draft.file }) : null,
    seen ? t("a run of {name}", { name: runName(seen) }) : null,
  ].filter(Boolean);

  const questions = (
    <section data-tour="home-questions">
      <Heading>{t("Questions")}</Heading>
      {(lists.questions ?? []).length ? (
        <div className="border-t border-border">
          {(lists.questions ?? []).map((item) => (
            <Row key={item.id}>
              <button type="button" className="scope-link" aria-current={item.id === scope.questionId ? "true" : undefined} onClick={() => choose(item.id)}>
                {item.title}
              </button>
              {item.id === scope.questionId ? <span className={MUTED}>{t("Shown above")}</span> : null}
            </Row>
          ))}
        </div>
      ) : null}
      <form
        className="mt-3 flex max-w-[46rem] flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (question.trim() && !addingQuestion) {
            setAddingQuestion(true);
            void act(async () => {
              const saved = await service.addQuestion(projectId, question.trim());
              choose(saved.id);
              setQuestion((current) => afterSubmission(current, question));
            }).finally(() => setAddingQuestion(false));
          }
        }}
      >
        <Field label={t("New question")} className="flex-[1_1_160px]">
          <Input ref={fields.question} value={question} onChange={(event) => setQuestion(event.target.value)} />
        </Field>
        <Button type="submit" variant="outline" disabled={addingQuestion || !question.trim()}>
          {t("Add")}
        </Button>
      </form>
    </section>
  );
  const claims = (
    <div className="home-pair">
      <section className="self-start" data-tour="home-hypotheses">
        <Heading>{t("Hypotheses")}</Heading>
        <p className={MUTED}>
          {t("You or the assistant set a verdict, and it says which of you did. A run that completes says only that it executed.")}
        </p>
        {value.hypotheses.length ? (
          <div className="border-t border-border">
            {value.hypotheses.map((item: Hypothesis) => (
              <Row key={item.id}>
                <span className="flex flex-col items-start gap-1">
                  {item.title}
                  {item.verdict !== "undecided" && byAssistant(item) ? (
                    <Badge tone="violet">{t("Assistant suggestion · not signed off")}</Badge>
                  ) : null}
                  <Earlier record={item} warning={rewordedAfterRun(item, value.experiments, value.runs) ? t("after a run tested it") : undefined} />
                </span>
                <Choice
                  ariaLabel={`${t("Verdict")} · ${item.title}`}
                  className="-mr-[9px]"
                  triggerClassName={classes("verdict", VERDICT_TEXT[item.verdict])}
                  value={item.verdict}
                  options={VERDICT_OPTIONS}
                  onChange={(verdict) => void act(() => service.setVerdict(projectId, item, verdict as Verdict))}
                />
              </Row>
            ))}
          </div>
        ) : null}
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (hypothesis.trim() && !addingHypothesis) {
              setAddingHypothesis(true);
              void act(async () => {
                await service.addHypothesis(projectId, hypothesis.trim(), lastQuestion?.id);
                setHypothesis((current) => afterSubmission(current, hypothesis));
              }).finally(() => setAddingHypothesis(false));
            }
          }}
        >
          <Field label={t("New hypothesis")} className="flex-[1_1_160px]">
            <Input ref={fields.hypothesis} value={hypothesis} onChange={(event) => setHypothesis(event.target.value)} />
          </Field>
          <Button type="submit" variant="outline" disabled={addingHypothesis || !hypothesis.trim()}>
            {t("Add")}
          </Button>
        </form>
      </section>
      <section>
        <Heading>{t("Findings")}</Heading>
        {value.findings.length ? (
          value.findings
            .slice()
            .reverse()
            .map((item) => (
              <div className="finding" key={item.id}>
                <p>{item.text}</p>
                <div className="finding-source">
                  <span className={item.kind === "ai_suggestion" ? "text-violet" : undefined}>
                    {FINDING_LABELS[item.kind]}
                    {byAssistant(item) ? ` · ${t("by the assistant")}` : ""}
                  </span>
                  {item.runIds?.map((id) => (
                    <button type="button" className="run-evidence" key={id} title={id} aria-label={`${t("Evidence")} · ${id}`} onClick={() => inspect({ runId: id })}>
                      {id.slice(-8)}
                    </button>
                  ))}
                </div>
                <Earlier record={item} />
              </div>
            ))
        ) : (
          <p className={MUTED}>{t("None yet")}</p>
        )}
      </section>
    </div>
  );

  return (
    <Page
      title={
        lastQuestion
          ? lastQuestion.title
          : lists.questions?.length
            ? props.project.name
            : t("Start {project}", { project: props.project.name })
      }
      lead={
        lastRun
          ? undefined
          : lastFinding
            ? t("Latest note: {text}", { text: lastFinding.text })
            : lastQuestion
              ? t("No runs or findings for this question yet.")
              : t("Write down the question this project is trying to answer, then work on it.")
      }
    >
      {lastRun || alerts.length ? (
        <p className="home-status">
          {lastRun ? <span>{value.runs.length === 1 ? t("1 run") : t("{count} runs", { count: value.runs.length })}</span> : null}
          {urgent.length ? (
            <span className="health-warning">{urgent.length === 1 ? t("1 needs attention") : t("{count} need attention", { count: urgent.length })}</span>
          ) : null}
          {lastRun ? <span>{value.findings.length === 1 ? t("1 finding") : t("{count} findings", { count: value.findings.length })}</span> : null}
          {lastRun && active ? <span title={whenFull(active)}>{t("Last active {time}", { time: when(active) })}</span> : null}
          {alerts.length ? (
            <button type="button" className="scope-link" onClick={() => props.go("Protection")}>
              {t("Refusals and unexplained changes")} · {alerts.length}
            </button>
          ) : null}
        </p>
      ) : null}
      {lastRun || studyHidden ? (
        <div className="mt-5 flex flex-wrap gap-2">
          {!lastRun ? null : urgent.length ? (
            <Button onClick={() => inspect({ runId: urgent.at(-1)!.id })}>{t("Inspect flagged result")}</Button>
          ) : undecided.length ? (
            <Button onClick={reviewHypotheses}>{t("Review hypotheses")}</Button>
          ) : (
            <Button onClick={() => navigate("Experiments")}>{t("Open Experiments")}</Button>
          )}
          <Button variant={lastRun ? "outline" : "default"} onClick={() => props.go("Workspace")}>
            {restored.length ? t("Restore last layout") : t("Continue in the workspace")}
          </Button>
          {value.lastWithResults ? (
            <Button
              variant="outline"
              onClick={() => {
                service.open(projectId, { kind: "sample", runId: value.lastWithResults!.id });
                props.go("Samples");
              }}
            >
              {value.review
                ? t("Continue sample review ({labeled} of {total})", { labeled: value.review.labeled, total: value.review.total })
                : t("Continue sample review")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {restored.length && (lastRun || studyHidden) ? (
        <p className={classes(MUTED, "mt-2")} title={t("Records come from the project folder; what was open comes from this device.")}>{t("The workspace reopens with {items}.", { items: restored.join(t(", ")) })}</p>
      ) : null}
      {lastRun ? <Overview key={scope.questionId} project={projectId} /> : null}
      {!studyHidden && !lastRun ? (
        <FirstStudy
          progress={{
            environmentChecked: Boolean(value.environment?.python && value.environment.report),
            questions: value.questions.length,
            hypotheses: value.hypotheses.length,
            experiments: value.experiments.filter((item) => !item.imported).length,
            imported: value.runs.filter((run) => run.imported).length,
            runsWithResults: value.runs.filter((run) => !run.imported && runHasResults(run.status)).length,
            labeled: value.review?.labeled ?? 0,
            findings: observations(value.findings, value.runs).length,
          }}
          go={props.go}
          onField={focusField}
          onHide={hideStudy}
        />
      ) : null}
      {/* A project that has not run anything starts from its question; one that has, from what its runs say. */}
      {lastRun ? null : questions}
      {claims}
      {visited && since.length ? (
        <section>
          <Heading>{t("Since your last visit")}</Heading>
          <p className={MUTED}>{t("On this device, {time}.", { time: when(visited) })}</p>
          <div className="border-t border-border">
            {since.slice(0, 8).map((item) => (
              <Row key={item.key}>
                <span>{item.text}</span>
                <button type="button" className="run-evidence" onClick={() => props.go(item.screen)}>
                  {item.screen === "Protection" ? t("Decide") : t("See")}
                </button>
              </Row>
            ))}
          </div>
        </section>
      ) : null}
      {lastRun ? questions : null}
      <Heading>{t("Import and export")}</Heading>
      <div className="setup">
        <ImportResults
          projectId={projectId}
          onImported={() => {
            void refresh();
            props.go("Experiments");
          }}
          notify={props.notify}
        />
        <ResearchBundle projectId={projectId} notify={props.notify} go={props.go} onImported={() => void refresh()} />
      </div>
    </Page>
  );
}
