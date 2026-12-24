import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { type Destination, indexStudy, questionChoice, readChoice, storeChoice } from "../../domain/study-scope.js";
import { t } from "../../domain/i18n.js";
import { useMedia } from "../ui/useMedia.js";
import { useResearchLists } from "../ui/useRecords.js";
import { Choice } from "../ui/base/Field.js";
import { desktop } from "../../application/desktop.js";
import { askAssistant, onAskAssistant } from "../../application/assistant-requests.js";
import type { ScreenProps } from "./ScreenSwitch.js";
import { FINDING_LABELS, type ExperimentRun } from "../../domain/research.js";
import { Evidence } from "../experiments/Evidence.js";
import { Button } from "../ui/base/Button.js";
import { CloseMark } from "../ui/Icons.js";
import { analysisStatus } from "../../domain/audit.js";

const names = ["questions", "hypotheses", "runs", "versions", "experiments", "findings", "models"] as const;
export interface Inspection {
  runId: string;
  field?: string;
  value?: number | boolean;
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
  /** The evidence inspector, when it stands in the assistant's place and not beside the page. */
  inspector: ReactNode;
  compare: string[];
  setCompare: (ids: string[]) => void;
}
const StudyContext = createContext<Context | null>(null);
export function useStudy() {
  const value = useContext(StudyContext);
  if (!value) throw Error("Missing study context");
  return value;
}

/** A choice in the title bar: words with a chevron, and a surface only under the pointer. */
export const BAR_CHOICE =
  "h-8 w-auto max-w-full gap-1 border-transparent bg-transparent pr-1.5 pl-2 hover:bg-muted";

/** How many runs a question has, under its title in the list. */
function runCount(count: number) {
  return count === 1 ? t("1 run") : t("{count} runs", { count });
}

/** Project changes unmount this provider. Changing the research question never discards the editor. */
export function StudyProvider(
  props: ScreenProps & { destination: Destination; navigate: (page: Destination) => void; scopeSlot: HTMLElement | null; assistant: boolean; children: ReactNode },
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
  const runsOf = (id: string) =>
    indexStudy({ questions: [], hypotheses: lists.hypotheses ?? [], runs: lists.runs ?? [], versions: lists.versions ?? [], experiments: lists.experiments ?? [], findings: [] }, id).runs.length;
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
  // The rail, a page wide enough to work in, the assistant and the inspector: without room for all four, the last takes the
  // assistant's place until it is closed.
  const roomForAll = useMedia("(min-width: 1465px)");
  // What was asked for last is what shows: a question for the assistant, or opening it, puts the evidence in its place away.
  useEffect(() => (roomForAll ? undefined : onAskAssistant(() => inspect(null), false)), [roomForAll]);
  // The assistant can also be open because the screen gone to has it open: then nobody asked for it, and the evidence stays.
  const from = useRef(props.destination);
  useEffect(() => {
    if (props.assistant && !roomForAll && from.current === props.destination) inspect(null);
    from.current = props.destination;
  }, [props.assistant, props.destination]);
  const selected = scope.runs.find((r) => r.id === current?.runId);
  const inspector = current && selected ? <Inspector key={selected.id} run={selected} project={project} target={current} /> : null;
  const inPlaceOfAssistant = props.assistant && !roomForAll;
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
        inspector: inPlaceOfAssistant ? inspector : null,
        compare,
        setCompare,
      }}
    >
      {props.scopeSlot
        ? createPortal(
            <div className="study-scope" data-question={scope.questionId} data-shared={shared || undefined} title={shared ? t("Shared project resources") : undefined}>
              <span aria-hidden="true" className="scope-mark">§</span>
              <Choice
                ariaLabel={t("Active research question")}
                triggerClassName={BAR_CHOICE}
                value={questionId || "all"}
                options={[
                  { value: "all", label: t("All questions"), hint: runCount(lists.runs?.length ?? 0) },
                  ...(lists.questions ?? []).map((q) => ({ value: q.id, label: q.title, hint: runCount(runsOf(q.id)) })),
                  ...(props.destination === "study" ? [] : [{ value: "+study", label: t("Open in Autopilot"), separated: true }]),
                ]}
                onChange={(value) => (value === "+study" ? props.navigate("study") : choose(value))}
              />
            </div>,
            props.scopeSlot,
          )
        : null}
      <div className="relative flex min-h-0 flex-1">
        {props.children}
        {inPlaceOfAssistant ? null : inspector}
        {/* Where it lies over the page: what it covers is dimmed, and pressing that closes it, as with the assistant. */}
        {inspector && !inPlaceOfAssistant ? <button type="button" className="proof-scrim" aria-label={t("Close")} onClick={() => inspect(null)} /> : null}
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
        <span>{t("Evidence inspector")}</span>
        <Button variant="ghost" size="icon-small" className="-mr-1.5" aria-label={t("Close")} onClick={() => inspect(null)}>
          <CloseMark />
        </Button>
      </header>
      <h2 className="study-heading">{draft?.title ?? run.id}</h2>
      {target.field && (
        <p className="mt-2 text-xs text-muted-foreground">
          {[target.sampleId, target.field].filter(Boolean).join(" · ")}
          <strong className="proof-number text-foreground">{typeof target.value === "boolean" ? String(target.value) : target.value}</strong>
        </p>
      )}
      <p className="mt-1 text-xs text-muted-foreground" title={analysisStatus(run, scope.findings, true)}>
        {details}
        <br />
        <code>{run.id}</code>
        <br />
        <code>{run.versionId}</code>
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="small"
          variant="outline"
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
                JSON.stringify({ ...target, version: run.versionId, check: analysisStatus(run, scope.findings, true) }),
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
          <div key={f.id} className="finding">
            <p>{f.text}</p>
            <div className="finding-source">
              <span className={f.kind === "ai_suggestion" ? "text-violet" : undefined}>{FINDING_LABELS[f.kind]}</span>
            </div>
          </div>
        ))}
    </aside>
  );
}
