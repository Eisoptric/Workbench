import { createContext, useContext, useMemo, useState, useEffect, type ReactNode } from "react";
import { type Destination, indexStudy, questionChoice, readChoice, storeChoice } from "../../domain/study-scope.js";
import { t } from "../../domain/i18n.js";
import { useResearchLists } from "../ui/useRecords.js";
import { Choice } from "../ui/base/Field.js";
import { desktop } from "../../application/desktop.js";
import { askAssistant } from "../../application/assistant-requests.js";
import type { ScreenProps } from "./ScreenSwitch.js";
import type { ExperimentRun } from "../../domain/research.js";
import { Evidence } from "../experiments/Evidence.js";
import { Button } from "../ui/base/Button.js";
import { analysisStatus } from "../../domain/audit.js";

const names = ["questions", "hypotheses", "runs", "versions", "experiments", "findings", "models"] as const;
export interface Inspection {
  runId: string;
  field?: string;
  value?: number;
  sampleId?: string;
}
type SharedLists = ReturnType<typeof useResearchLists<(typeof names)[number]>>;
interface Context {
  lists: SharedLists["lists"];
  refresh: SharedLists["refresh"];
  scope: ReturnType<typeof indexStudy>;
  ready: boolean;
  choose: (id: string) => void;
  inspect: (item: Inspection | null) => void;
  navigate: (page: Destination) => void;
  destination: Destination;
  current: Inspection | null;
  compare: string[];
  setCompare: (ids: string[]) => void;
}
const StudyContext = createContext<Context | null>(null);
export function useStudy() {
  const value = useContext(StudyContext);
  if (!value) throw Error("Missing study context");
  return value;
}

/** Project changes unmount this provider. Changing the research question never discards the editor. */
export function StudyProvider(
  props: ScreenProps & { destination: Destination; navigate: (page: Destination) => void; children: ReactNode },
) {
  const project = props.project.id;
  const { lists, refresh } = useResearchLists(project, names, props.notify);
  const key = "question." + project;
  const [choice, set] = useState(() => readChoice(key));
  const [current, inspect] = useState<Inspection | null>(null);
  const [compare, setCompare] = useState<string[]>([]);
  const ready = names.every((n) => n === "models" || lists[n] != null);
  const questionId = questionChoice(lists.questions ?? [], choice);
  const scope = useMemo(
    () =>
      indexStudy(
        {
          questions: lists.questions ?? [],
          hypotheses: lists.hypotheses ?? [],
          runs: lists.runs ?? [],
          versions: lists.versions ?? [],
          experiments: lists.experiments ?? [],
          findings: lists.findings ?? [],
        },
        questionId,
      ),
    [lists, questionId],
  );
  const choose = (id: string) => {
    set(id);
    storeChoice(key, id);
    inspect(null);
    setCompare([]);
  };
  useEffect(() => {
    if (!current) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) inspect(null);
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [current]);
  useEffect(() => {
    if (ready && current && !scope.runIds.has(current.runId)) inspect(null);
  }, [ready, current, scope]);
  const selected = scope.runs.find((r) => r.id === current?.runId);
  const shared = [
    "Environment",
    "Protection",
    "Tasks",
    "Lineage",
    "Inspect",
    "library",
    "map",
    "study",
    "replay",
    "Workspace",
    "handoff",
  ].includes(props.destination);
  return (
    <StudyContext.Provider
      value={{
        lists,
        refresh,
        scope,
        ready,
        choose,
        inspect,
        navigate: props.navigate,
        destination: props.destination,
        current,
        compare,
        setCompare,
      }}
    >
      <div className="study-scope" data-question={scope.questionId}>
        <span className="scope-tag">{t("Research question")}</span>
        <Choice
          ariaLabel={t("Active research question")}
          triggerClassName="max-w-full min-w-0 truncate"
          value={questionId || "all"}
          options={[
            { value: "all", label: t("All questions") },
            ...(lists.questions ?? []).map((q) => ({ value: q.id, label: q.title, hint: q.id })),
          ]}
          onChange={choose}
        />
        {questionId && (
          <span className="scope-status">{shared ? t("Shared project resources") : t("{count} runs", { count: scope.runs.length })}</span>
        )}
        {props.destination !== "study" && (
          <button className="scope-link" onClick={() => props.navigate("study")}>
            {t("Autopilot")} ↗
          </button>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1">
        {props.children}
        {current && selected && <Inspector key={selected.id} run={selected} project={project} target={current} />}
      </div>
    </StudyContext.Provider>
  );
}

/** Inspect a single source without leaving the table, figure, sample or manuscript. */
function Inspector({ run, project, target }: { run: ExperimentRun; project: string; target: Inspection }) {
  const { scope, navigate, inspect } = useStudy();
  const draft = scope.experiments.find((d) => d.id === run.experimentId);
  const details = analysisStatus(run, scope.findings);
  return (
    <aside
      className="proof-panel"
      aria-label={t("Evidence inspector")}
      onKeyDown={(e) => {
        if (e.key === "Escape") inspect(null);
      }}
    >
      <header>
        <strong>{t("Evidence inspector")}</strong>
        <button aria-label={t("Close")} onClick={() => inspect(null)}>
          ×
        </button>
      </header>
      <h2>{draft?.title ?? run.id}</h2>
      {target.field && (
        <p>
          {target.sampleId} · {target.field}
          <strong className="proof-number">{target.value}</strong>
        </p>
      )}
      <code>
        {run.id}
        <br />
        {run.versionId}
      </code>
      <p className="my-2 text-xs">{details}</p>
      <div className="flex flex-wrap gap-1">
        <Button
          size="small"
          onClick={() => {
            desktop.research.open(project, { kind: "sample", runId: run.id, sampleId: target.sampleId });
            inspect(null);
            navigate("Samples");
          }}
        >
          {t("Samples")}
        </Button>
        <Button
          size="small"
          variant="outline"
          onClick={() => {
            askAssistant(
              t("Audit the selected evidence and identify limitations.") +
                "\n" +
                JSON.stringify({ ...target, version: run.versionId, check: details }),
            );
            inspect(null);
          }}
        >
          {t("Ask assistant")}
        </Button>
      </div>
      <Evidence projectId={project} runId={run.id} />
      {scope.findings
        .filter((f) => f.runIds?.includes(run.id))
        .map((f) => (
          <details key={f.id}>
            <summary>
              {f.kind} · {f.id.slice(-6)}
            </summary>
            <p>{f.text}</p>
          </details>
        ))}
    </aside>
  );
}
