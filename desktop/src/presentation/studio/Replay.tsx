import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { desktop } from "../../application/desktop.js";
import { whenTime } from "../../application/when.js";
import { actionLine } from "../../domain/conversation.js";
import { t } from "../../domain/i18n.js";
import type { Conversation, Run } from "../../domain/model.js";
import { ASSISTANT_NAME } from "../../domain/assistant.js";
import { FINDING_LABELS, runStatusLabel, type FindingKind } from "../../domain/research.js";
import { shownInput } from "../../domain/slash.js";
import { paperOf, story } from "../../domain/studio.js";
import { runHealth } from "../../domain/study-scope.js";
import { noteOf, type NoteKind } from "../../domain/workflow.js";
import { Button } from "../ui/base/Button.js";
import { CHOSEN_ROW, classes } from "../ui/base/classes.js";
import { Choice } from "../ui/base/Field.js";
import { Segmented } from "../ui/base/Segmented.js";
import { PlayMark } from "../ui/Icons.js";
import { FormattedOutput } from "../FormattedOutput.js";
import { Evidence } from "../experiments/Evidence.js";
import { RecordingPlayer } from "../RecordingPlayer.js";
import { Turn } from "../assistant/Turn.js";
import { ARTIFACT_LABELS, dayOf, ENTRY_LABELS, turnLabel, versionTitle, type StudioProps } from "./shared.js";

type Step = ReturnType<typeof story>["events"][number] | ReturnType<typeof story>["chat"][number];

/** A step as a person would tell it: what it was about, and what happened to it, in the color of its state. */
interface Told {
  about: string;
  what: string;
  tone?: string;
  /** What to call it when it is shown on its own, where `about` is only the beginning of its text. */
  title?: string;
  text?: string;
  /** The text is an answer, which is written in Markdown. */
  answer?: boolean;
}

/** How many times faster than a step every two seconds. */
const SPEEDS = ["0.5", "1", "2", "4"].map((value) => ({ value, label: value + "×" }));

/** What a kind of record is called, whichever list it came from. */
const RECORD_LABELS: Record<string, string> = {
  ...ARTIFACT_LABELS,
  ...ENTRY_LABELS,
  refused: t("Refused"),
  integrity_changed: t("Unexplained change"),
  assisted: t("Changed"),
};

/** What a saved note is called, where that says more than the kind of record it is kept as. */
const NOTE_LABELS: Partial<Record<NoteKind, string>> = { branch: t("Branch"), decision: t("Decision"), issue: t("Review comment") };

/** The first line of a text that can be long. */
const firstLine = (text: string) => text.trim().split("\n", 1)[0];

/** The color of a state that needs somebody: one that failed, or that waits for an answer. */
const toneOf = (status: string) => (status === "failed" ? "health-warning" : status === "waiting_approval" ? "health-wait" : undefined);

/** What one step of a turn was: its message, then each tool, each file it changed, and the answer, in the order `story` lists them. */
function toldOfTurn(turn: Run, place: number): Told {
  const files = turn.checkpoint?.files ?? [];
  const action = turn.actions[place - 1];
  const file = files[place - 1 - turn.actions.length];
  if (place === 0) return { about: firstLine(shownInput(turn.input)), what: t("Message"), title: t("Message"), text: turn.input };
  if (action) return { about: actionLine(action).verb + " " + actionLine(action).target, what: turnLabel(action.status), tone: toneOf(action.status) };
  if (file) return { about: file.path, what: t("Changed"), text: [file.before, file.after].join(" → ") };
  return { about: firstLine(turn.output) || turnLabel(turn.status), what: turnLabel(turn.status), tone: toneOf(turn.status), title: t("Answer"), text: turn.output, answer: true };
}

/** What a record of the project says happened: a run by its experiment's name and its state, anything else by its kind. */
function toldOfRecord(step: Step, records: StudioProps["records"]): Told {
  const run = records.runs.find((item) => item.id === step.run);
  if (run && step.label === run.id) return { about: versionTitle(records, run.versionId), what: t("Started") };
  if (run && step.detail === run.id)
    return { about: versionTitle(records, run.versionId), what: runStatusLabel(run.status), tone: "health-" + runHealth(run) };
  const finding = FINDING_LABELS[step.label as FindingKind];
  if (finding) return { about: step.detail, what: finding, tone: step.label === "ai_suggestion" ? "text-violet" : undefined, title: finding, text: step.detail };
  const entry = records.entries.find((item) => item.createdAt === step.at && item.title === step.detail);
  const note = entry && noteOf(entry);
  return {
    about: step.detail,
    what: (note && NOTE_LABELS[note.type]) ?? RECORD_LABELS[step.label] ?? step.label,
    text: note ? note.body : entry ? paperOf(entry)?.claim : undefined,
  };
}

/** The research clock and the chat's ordered steps stay distinct when a tool has no timestamp. */
export function Replay(props: StudioProps) {
  const [threads, setThreads] = useState<Conversation[]>([]);
  const [thread, select] = useState("records");
  const [turns, setTurns] = useState<Run[]>([]);
  const [at, seek] = useState(0);
  const [speed, setSpeed] = useState("1");
  const [playing, play] = useState(false);
  const agent = threads.find((item) => item.id === thread)?.agentId;
  const [clips, setClips] = useState<{ name: string; frames: number }[]>([]);
  const project = props.project.id;
  useEffect(() => {
    let live = true;
    void desktop.catalog
      .listAgents()
      .then(async (agents) => {
        const visible = agents.filter((a) => a.name === ASSISTANT_NAME || a.mcpConnectionIds.includes("research"));
        const lists = await Promise.all(
          visible.map(async (person) => {
            const chats = await desktop.catalog.listThreads(person.id);
            return chats
              .filter((c) => c.projectId === project)
              .map((c) => ({ ...c, agentId: person.id, title: person.name + " · " + c.title }));
          }),
        );
        if (live) setThreads(lists.flat());
      })
      .catch((e) => props.notify(String(e)));
    return () => {
      live = false;
    };
  }, [project, props.records]);
  useEffect(() => {
    if (thread === "records" || !agent) return;
    let live = true;
    void desktop.catalog
      .messages(agent, thread)
      .then((list) => {
        if (live) setTurns(list);
      })
      .catch((e) => props.notify(String(e)));
    return () => {
      live = false;
    };
  }, [thread, agent, props.records]);
  const timeline = useMemo(() => story(props.records, turns), [props.records, turns]);
  const list: Step[] = thread === "records" ? timeline.events : timeline.chat;
  const told = useMemo(
    () =>
      list.map((item, i) => {
        const of = turns.find((r) => r.id === item.turn);
        return of ? toldOfTurn(of, i - list.findIndex((other) => other.turn === of.id)) : toldOfRecord(item, props.records);
      }),
    [list, turns, props.records],
  );
  const step = list[at];
  const now = told[at];
  const turn = turns.find((r) => r.id === step?.turn);
  useEffect(() => {
    setClips([]);
    if (!turn) return;
    let live = true;
    void desktop.runs
      .recordings(turn.id)
      .then((items) => {
        if (live) setClips(items);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [turn?.id]);
  useEffect(() => {
    if (!playing) return;
    if (at >= list.length - 1) {
      play(false);
      return;
    }
    const timer = setTimeout(() => seek(at + 1), 2000 / Number(speed));
    return () => clearTimeout(timer);
  }, [at, playing, speed, list.length]);
  // The list follows the step that is shown, inside its own box: the page stays where it is.
  const rows = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = rows.current;
    const row = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!box || !row) return;
    const above = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    const below = above + row.offsetHeight - box.clientHeight;
    if (above < 0) box.scrollTop += above;
    else if (below > 0) box.scrollTop += below;
  }, [at, thread]);
  return (
    <div className="flex flex-col gap-4">
      <Choice
        className="max-w-[30rem]"
        label={t("Replay source")}
        value={thread}
        options={[{ value: "records", label: t("Project record history") }, ...threads.map((c) => ({ value: c.id, label: c.title }))]}
        onChange={(v) => {
          select(v);
          setTurns([]);
          seek(0);
          play(false);
        }}
      />
      <p className="studio-note -mt-1">
        {t("One recorded event per step. Chat steps use their original order. Selecting a step never runs it again.")}
      </p>
      {step ? (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-border py-2.5">
            <Button
              className="min-w-20"
              onClick={() => {
                if (at === list.length - 1) seek(0);
                play(!playing);
              }}
            >
              {playing ? null : <PlayMark />}
              {playing ? t("Pause") : t("Play")}
            </Button>
            <input
              className="min-w-40 flex-1"
              style={{ "--at": (list.length > 1 ? (at / (list.length - 1)) * 100 : 100) + "%" } as CSSProperties}
              type="range"
              aria-label={t("Replay")}
              value={at}
              min={0}
              max={list.length - 1}
              onChange={(e) => seek(Number(e.target.value))}
            />
            <span className="min-w-12 text-right text-xs text-muted-foreground tabular-nums">
              {at + 1} / {list.length}
            </span>
            <Segmented label={t("Speed")} value={speed} options={SPEEDS} onChoose={setSpeed} />
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] items-start gap-x-12 gap-y-6 @max-[790px]:grid-cols-1">
            <div ref={rows} className="-mx-2.5 flex max-h-[max(18rem,calc(100vh-24rem))] flex-col gap-px overflow-auto">
              {list.map((item, i) => {
                const { about, what, tone } = told[i];
                return [
                  item.at && dayOf(item.at) !== dayOf(list[i - 1]?.at ?? "") ? (
                    <h3 key={"day" + i} className="px-2.5 pt-3 pb-1 text-xs font-medium text-muted-foreground first:pt-0">
                      {dayOf(item.at)}
                    </h3>
                  ) : null,
                  <button
                    key={i}
                    type="button"
                    className={classes(
                      "flex flex-none cursor-pointer items-baseline gap-3 rounded-sm px-2.5 py-1.5 text-left text-sm hover:bg-muted",
                      i === at && CHOSEN_ROW,
                    )}
                    aria-pressed={i === at}
                    title={item.run ?? undefined}
                    onClick={() => {
                      seek(i);
                      play(false);
                    }}
                  >
                    <span className={classes("flex-none text-xs text-muted-foreground tabular-nums", item.at ? "w-[6.5em]" : "w-[1.7em]")}>
                      {item.at ? whenTime(item.at) : i + 1}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{about}</span>
                    <span className={classes("flex-none text-xs text-muted-foreground", tone)}>{what}</span>
                  </button>,
                ];
              })}
            </div>
            <section className="flex min-w-0 flex-col gap-3">
              <div>
                <h2 className="study-heading">{now.title ?? now.about}</h2>
                <p className="mt-1 flex flex-wrap items-baseline gap-x-3 text-xs text-muted-foreground">
                  {now.what === now.title ? null : <span className={now.tone}>{now.what}</span>}
                  {step.at ? (
                    <span>
                      {dayOf(step.at)} · {whenTime(step.at)}
                    </span>
                  ) : null}
                  {step.run ? <code>{step.run}</code> : null}
                </p>
              </div>
              {!now.text ? null : now.answer ? <FormattedOutput text={now.text} /> : <p className="text-sm whitespace-pre-wrap">{now.text}</p>}
              {step.run ? <Evidence key={step.run} projectId={project} runId={step.run} /> : null}
              {turn ? (
                <details>
                  <summary>{t("Full turn")}</summary>
                  <Turn key={turn.id} run={turn} projectId={project} />
                </details>
              ) : null}
              {turn ? clips.map((clip) => <RecordingPlayer key={turn.id + clip.name} runId={turn.id} {...clip} />) : null}
            </section>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t("Nothing yet.")}</p>
      )}
    </div>
  );
}
