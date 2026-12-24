import { useEffect, useMemo, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import type { Conversation, Run } from "../../domain/model.js";
import { ASSISTANT_NAME } from "../../domain/assistant.js";
import { story } from "../../domain/studio.js";
import { Button } from "../ui/base/Button.js";
import { Card } from "../ui/base/Card.js";
import { Choice } from "../ui/base/Field.js";
import { Evidence } from "../experiments/Evidence.js";
import { RecordingPlayer } from "../RecordingPlayer.js";
import { Turn } from "../assistant/Turn.js";
import type { StudioProps } from "./shared.js";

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
  const list = thread === "records" ? timeline.events : timeline.chat;
  const step = list[at];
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
  return (
    <div className="studio-stack">
      <Choice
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
      <p className="studio-note">
        {t("One recorded event per step. Chat steps use their original order. Selecting a step never runs it again.")}
      </p>
      {step ? (
        <>
          <div className="studio-row">
            <Button
              onClick={() => {
                if (at === list.length - 1) seek(0);
                play(!playing);
              }}
            >
              {playing ? t("Pause") : t("Play")}
            </Button>
            <input
              className="min-w-0 flex-1"
              type="range"
              aria-label={t("Replay")}
              value={at}
              min={0}
              max={list.length - 1}
              onChange={(e) => seek(Number(e.target.value))}
            />
            <code>
              {at + 1} / {list.length}
            </code>
            <Choice
              ariaLabel={t("Speed")}
              value={speed}
              onChange={setSpeed}
              options={["0.5", "1", "2", "4"].map((value) => ({ value, label: value + "×" }))}
            />
          </div>
          <div className="studio-grid">
            <Card className="max-h-[61vh] gap-1 overflow-auto">
              {list.map((item, i) => (
                <Button
                  key={i}
                  className="shrink-0 justify-start text-left"
                  variant={i === at ? "soft" : "ghost"}
                  aria-pressed={i === at}
                  onClick={() => {
                    seek(i);
                    play(false);
                  }}
                >
                  <code className="text-xs">{item.at ? new Date(item.at).toLocaleString() : i + 1}</code>
                  {item.label}
                </Button>
              ))}
            </Card>
            <Card>
              <h2 className="study-heading">{step.label}</h2>
              <pre className="whitespace-pre-wrap text-xs">{step.detail}</pre>
              {step.run ? <Evidence key={step.run} projectId={project} runId={step.run} /> : null}
              {turn ? (
                <details>
                  <summary>{t("Full turn")}</summary>
                  <Turn key={turn.id} run={turn} />
                </details>
              ) : null}
              {turn ? clips.map((clip) => <RecordingPlayer key={turn.id + clip.name} runId={turn.id} {...clip} />) : null}
            </Card>
          </div>
        </>
      ) : (
        <p>{t("Nothing yet.")}</p>
      )}
    </div>
  );
}
