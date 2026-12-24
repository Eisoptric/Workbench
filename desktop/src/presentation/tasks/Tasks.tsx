import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { filterTasks } from "../../domain/research-lists.js";
import { Input } from "../ui/base/Input.js";
import { desktop } from "../../application/desktop.js";
import type { WorktreeStatus } from "../../application/catalog.js";
import { coalesce } from "../../application/refresh.js";
import { standingState, TASK_PREFIX, TASK_STATE_LABELS, taskState, type TaskStanding } from "../../domain/assistant.js";
import { isBusy } from "../../domain/conversation.js";
import { t } from "../../domain/i18n.js";
import type { Agent, Conversation } from "../../domain/model.js";
import { lockedPathOf, type ResearchEvent, type ResearchPolicy } from "../../domain/research.js";
import { askToConfirm } from "../../infrastructure/confirm.js";
import { CONVERSATION, GO_ON, MessageBox, Turn, TURNS } from "../assistant/Turn.js";
import { useConversation } from "../assistant/useConversation.js";
import { FilePath } from "../RunChanges.js";
import { turnState } from "../RunSteps.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { Badge } from "../ui/base/Badge.js";
import { Button } from "../ui/base/Button.js";
import { Field } from "../ui/base/Field.js";
import { Textarea } from "../ui/base/Textarea.js";
import { CHOSEN_ROW, classes } from "../ui/base/classes.js";
import { Empty, messageOf } from "../ui/Parts.js";
import { useFollow } from "../ui/useFollow.js";
import { Split } from "../ui/Split.js";

const research = desktop.research;
const STATES = ["decision", "running", "waiting", "unfinished", "review", "open", "finished"] as const;
const MUTED = "text-xs text-muted-foreground";
/** The dot before the tasks that want something, and before those at work. The rest stand still, and have none. */
const STATE_DOTS: Partial<Record<(typeof STATES)[number], string>> = { decision: "bg-wait", unfinished: "bg-wait", running: "bg-info", waiting: "bg-info" };
/** Up to this width a task's overview stands above its conversation and not beside it, as styles/theme.css has it. */
const NARROW = 725;

/** What shows or hides a part of a task: marked while that part shows. */
const TOGGLE = "text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground";

/** Work handed to an agent in its own worktree: nothing reaches the project until it is merged here. */
export function Tasks(props: ScreenProps & { onOpenSettings: () => void }) {
  const { project, notify } = props;
  const [agent, setAgent] = useState<Agent | null>(null);
  const [ready, setReady] = useState(false);
  const [tasks, setTasks] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [prompt, setPrompt] = useState("");
  const [starting, setStarting] = useState(false);
  const [policy, setPolicy] = useState<ResearchPolicy | null>(null);
  const [events, setEvents] = useState<ResearchEvent[]>([]);
  /** How each open task stands, whichever one is shown. */
  const [standings, setStandings] = useState<Record<string, TaskStanding>>({});

  // Changes come in bursts while a task works: one look at a time, and one more after it.
  const load = useMemo(() => coalesce(async () => {
    try {
      const found = await desktop.assistant.agent();
      setAgent(found.agent);
      if (found.agent) setTasks(await desktop.assistant.tasks(found.agent, project.id));
      setStandings(Object.fromEntries((await research.tasks(project.id)).items.map((item) => [item.task, item])));
      setPolicy(await research.policy(project.id));
      setEvents((await research.events(project.id)).items);
    } catch (error) {
      notify(messageOf(error));
    } finally {
      setReady(true);
    }
  }), [notify, project.id]);

  useEffect(() => {
    void load();
    return desktop.live.onChange(() => void load());
  }, [load]);
  useEffect(() => desktop.live.onResearchChange(() => void load()), [load]);

  const visible = filterTasks(tasks, query, TASK_PREFIX);
  const current = tasks.find((item) => item.id === selected) ?? tasks[0] ?? null;
  const stateOf = (task: Conversation) => task.worktree ? standingState(standings[task.id]) : "finished";

  async function start() {
    if (!agent || starting || !prompt.trim()) return;
    setStarting(true);
    try {
      const thread = await desktop.assistant.startTask(agent, project.id, prompt.trim());
      setPrompt((text) => text === prompt ? "" : text);
      setQuery("");
      setSelected(thread.id);
      await load();
    } catch (error) {
      notify(messageOf(error));
    } finally {
      setStarting(false);
    }
  }

  if (ready && !agent) {
    return (
      <Empty title={t("Connect a model")} action={<Button onClick={props.onOpenSettings}>{t("Open Settings")}</Button>}>
        {t("Tasks need a model to run on.")}
      </Empty>
    );
  }

  const list = (
    <div className="flex min-h-0 flex-1 flex-col bg-panel">
      {/* As high as the task's own header beside it, so that one line runs under both. */}
      <div className="flex h-10 flex-none items-center justify-between border-b border-border px-4">
        <h2 className="study-heading">{t("Tasks")}</h2>
        <span className={classes(MUTED, "tabular-nums")}>{tasks.length}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto px-2 pt-3 pb-4 *:shrink-0">
        <form
          className={classes("mx-2 mb-4 flex flex-col items-start gap-2", tasks.length && "border-b border-border pb-4")}
          data-tour="tasks-new"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <Field label={t("New task")} className="w-full">
            <Textarea rows={3} value={prompt} placeholder={t("Clean up load_data.py and the data splits")} onChange={(event) => setPrompt(event.target.value)} />
          </Field>
          {/* With a task open, what the screen is for is that task: its Merge is the filled button. */}
          <Button type="submit" variant={current ? "outline" : "default"} className="h-auto min-h-8 max-w-full whitespace-normal" disabled={!prompt.trim() || starting}>
            {starting ? t("Starting…") : t("Start in its own worktree")}
          </Button>
          <p className={classes(MUTED, "text-pretty")}>{t("Locked files are refused, and nothing reaches the project until you merge it.")}</p>
        </form>
        {tasks.length ? <Input type="search" className="mx-2 w-auto" aria-label={t("Search tasks or branches")} placeholder={t("Search tasks or branches")} value={query} onChange={(event) => setQuery(event.target.value)} /> : null}
        {tasks.length && !visible.length ? <p className={classes(MUTED, "px-2 pt-4")}>{t("Nothing matches.")}</p> : null}
        {STATES.map((state) => {
          const group = visible.filter((task) => stateOf(task) === state);
          if (!group.length) return null;
          return (
            <section key={state} className="mt-4 flex flex-col gap-px">
              <div className={classes(MUTED, "mb-1 flex items-center gap-1.5 px-2 font-medium")}>
                {STATE_DOTS[state] ? <span className={classes("size-1.5 flex-none rounded-full", STATE_DOTS[state])} aria-hidden="true" /> : null}
                {state === "open" ? t("Open tasks") : TASK_STATE_LABELS[state]} · {group.length}
              </div>
              {group.map((task) => {
                const title = task.title?.slice(TASK_PREFIX.length);
                const chosen = task.id === current?.id;
                return (
                  <button type="button" key={task.id} aria-pressed={chosen} title={title} className={classes("flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-sm px-2 py-1.5 text-left focus-visible:-outline-offset-2", chosen ? CHOSEN_ROW : "hover:bg-muted")} onClick={() => setSelected(task.id)}>
                    <span className={classes("line-clamp-2 text-sm [overflow-wrap:anywhere]", chosen && "font-medium")}>{title}</span>
                    {task.worktree ? <span className={classes(MUTED, "truncate font-mono")} title={t("Worktree {branch}", { branch: task.worktree.branch })}>{task.worktree.branch}</span> : <span className={MUTED}>{t("Worktree closed")}</span>}
                  </button>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );

  return (
    <Split id="tasks" side="left" size={300} minimum={220} label={t("Tasks")} pane={list}>
      <h1 className="sr-only">{t("Tasks")}</h1>
      {current && agent ? (
        <TaskDetail
          key={current.id}
          task={current}
          agent={agent}
          projectId={project.id}
          policy={policy}
          events={events}
          notify={notify}
          go={props.go}
          onChanged={load}
          goesOn={standings[current.id]?.goesOn}
          checking={Boolean(standings[current.id]?.checking)}
        />
      ) : (
        <Empty title={t("No tasks yet")}>{t("Hand off batch runs, cleanups and long work here, and keep writing what you want to write yourself.")}</Empty>
      )}
    </Split>
  );
}

/** One task: what it may change, what it did, what waits for you, and what becomes of its worktree. */
function TaskDetail(props: {
  task: Conversation;
  agent: Agent;
  projectId: string;
  policy: ResearchPolicy | null;
  events: ResearchEvent[];
  notify: (message: string) => void;
  go: ScreenProps["go"];
  onChanged: () => Promise<void>;
  /** What the task goes on with by itself: runs it started. */
  goesOn: TaskStanding["goesOn"];
  /** What its last turn did is being checked. */
  checking: boolean;
}) {
  const { task, agent, projectId, policy, events, notify, onChanged } = props;
  const conversation = useConversation(agent.id, task.id, notify);
  const [status, setStatus] = useState<WorktreeStatus | null>(null);
  const [followUp, setFollowUp] = useState("");
  // Beside the conversation the overview costs nothing, and shows. Where it would take the conversation's room it opens when
  // asked for. What the person chose holds at any width.
  const detail = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(true);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const overview = chosen ?? wide;
  useLayoutEffect(() => {
    const element = detail.current!;
    const measure = () => setWide(element.clientWidth > NARROW);
    measure();
    const widths = new ResizeObserver(measure);
    widths.observe(element);
    return () => widths.disconnect();
  }, []);
  const [sending, setSending] = useState(false);
  const [log, setLog] = useState(false);

  const running = isBusy(conversation.latest);
  const goesOn = task.worktree && !running ? props.goesOn : undefined;
  const state = taskState(Boolean(task.worktree), conversation.latest?.status, running || props.checking, Boolean(goesOn), Boolean(conversation.latest?.cutShort));
  // What the task changed, which git is asked for: once a turn begins and once it ends, and not with every change elsewhere.
  const branch = task.worktree?.branch;
  useEffect(() => {
    if (!branch) {
      setStatus(null);
      return;
    }
    let current = true;
    desktop.catalog.worktreeStatus(task.id).then((result) => {
      if (current) setStatus(result);
    }).catch(() => { if (current) setStatus(null); });
    return () => { current = false; };
  }, [conversation.runs.length, running, task.id, branch]);

  const activity = useFollow<HTMLDivElement>(`${task.id}:${String(log)}`);
  const runIds = new Set(conversation.runs.map((run) => run.id));
  const own = events.filter((event) => runIds.has(event.runId));
  // One question a file, however often the task has tried.
  const refusals = new Map(own.flatMap((event) => {
    const path = lockedPathOf(event);
    return path && event.kind === "refused" && !(policy?.released ?? []).includes(path) ? [[path, event.reason] as const] : [];
  }));

  async function finish(how: "merge" | "discard") {
    const question = how === "merge" ? t("Merge {branch} into {base}?", { branch: task.worktree?.branch ?? "", base: task.worktree?.base ?? "" }) : t("Discard this task's worktree and everything in it?");
    const rest = props.checking && !running ? `\n\n${t("What it did is still being checked. If the check fails, the task does not go on to mend it.")}` : goesOn ? `\n\n${t("This task still waits for runs it started. They go on, but the task does not.")}` : "";
    if (!(await askToConfirm(question + rest))) return;
    try {
      await desktop.catalog.finishWorktree(task.id, how);
      await onChanged();
    } catch (error) {
      notify(messageOf(error));
    }
  }

  /** Deletes the task's conversation; an open worktree, with whatever was not merged, is discarded with it. */
  async function remove() {
    const question = task.worktree
      ? t("Delete this task? Its worktree and branch {branch} are discarded with it, including anything not merged.", { branch: task.worktree.branch })
      : t("Delete this task? Its conversation is removed; its worktree was already merged or discarded.");
    if (!(await askToConfirm(question))) return;
    try {
      await desktop.catalog.deleteThread(task.id);
      await onChanged();
    } catch (error) {
      notify(messageOf(error));
    }
  }

  async function followOn() {
    if (sending || conversation.busy || !followUp.trim()) return;
    setSending(true);
    try {
      if (await conversation.send(followUp.trim(), "agent")) setFollowUp((text) => text === followUp ? "" : text);
    } finally {
      setSending(false);
    }
  }

  async function release(path: string) {
    if (!policy) return;
    try {
      await research.releaseLock(projectId, policy, path);
      await onChanged();
      await conversation.send(t("{path} is released for the next version: change it, and the next run freezes a new version with it.", { path }), "agent");
    } catch (error) {
      notify(messageOf(error));
    }
  }

  return (
    <div ref={detail} className="task-detail flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="task-header flex min-h-10 flex-none items-center gap-x-4 gap-y-1 border-b border-border py-1 pr-2.5 pl-4">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <strong className="line-clamp-1 min-w-0 text-sm @max-[725px]:line-clamp-2 [overflow-wrap:anywhere]" title={task.title?.slice(TASK_PREFIX.length)}>{task.title?.slice(TASK_PREFIX.length)}</strong>
          {task.worktree ? null : <Badge tone="good">{t("Worktree closed")}</Badge>}
          {state === "decision" ? <Badge tone="wait">{t("Needs your decision")}</Badge> : null}
          {state === "running" ? <Badge tone="info">{t("Running")}</Badge> : null}
          {state === "waiting" ? <Badge tone="info">{TASK_STATE_LABELS.waiting}</Badge> : null}
          {state === "unfinished" ? <Badge tone="wait">{TASK_STATE_LABELS.unfinished}</Badge> : null}
          {conversation.latest && state === "review" ? <Badge tone="accent">{t("Ready for review")}</Badge> : null}
          {/* The overview says it too. It takes only what the task's own name leaves. */}
          {task.worktree && !overview ? <code className={classes(MUTED, "min-w-0 flex-1 truncate @max-[560px]:hidden")} title={task.worktree.branch}>{task.worktree.branch}</code> : null}
        </div>
        <div className="flex flex-none items-center gap-1">
          <div className="flex flex-none items-center gap-1">
            <Button size="small" variant="ghost" className={TOGGLE} aria-pressed={overview} onClick={() => setChosen(!overview)}>{t("Overview")}</Button>
            <Button size="small" variant="ghost" className={TOGGLE} aria-pressed={log} onClick={() => setLog((on) => !on)}>
              {t("View full log")}
            </Button>
          </div>
          <span className="mx-1 h-4 w-px flex-none bg-border" aria-hidden="true" />
          <div className="ml-auto flex flex-none items-center gap-1">
            {running && conversation.latest ? (
              <Button size="small" variant="outline" onClick={() => void conversation.stop(conversation.latest!)}>
                {t("Stop task")}
              </Button>
            ) : null}
            {running ? null : (
              <Button size="small" variant="ghost" className="text-muted-foreground" onClick={() => void remove()}>
                {t("Delete task")}
              </Button>
            )}
            {task.worktree && !running ? (
              <>
                <Button size="small" variant="outline" onClick={() => void finish("discard")}>
                  {t("Discard")}
                </Button>
                {/* While something waits for an answer, that answer is what comes next, and not the merge. */}
                <Button size="small" variant={conversation.latest && state === "review" ? "default" : "outline"} onClick={() => void finish("merge")}>
                  {t("Merge")}
                </Button>
              </>
            ) : null}
          </div>
        </div>
      </header>

      <div className="task-body">
        <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
          {refusals.size ? (
            <div className="max-h-[45%] flex-none divide-y divide-border overflow-auto border-b border-border px-4">
              {[...refusals].map(([path, reason]) => (
                <section className="flex flex-col gap-1 py-3.5" key={path}>
                  <div className="flex items-baseline gap-2 font-medium">
                    <span className="size-1.5 flex-none -translate-y-px rounded-full bg-wait" aria-hidden="true" />
                    {t("This task wants to change a locked item")}
                  </div>
                  <p>{reason}</p>
                  <p className={classes(MUTED, "max-w-[46rem] text-pretty")}>{t("The current version keeps its results. Releasing the lock lets the next run freeze a new version with the changed file, and the two can be compared.")}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <Button size="small" variant="outline" onClick={() => void release(path)}>{t("Release {path} for the next version", { path })}</Button>
                    <Button size="small" variant="outline" onClick={() => void conversation.send(t("Keep {path} as it is and continue without changing it.", { path }), "agent")}>{t("Keep it and continue")}</Button>
                    <Button size="small" variant="ghost" onClick={() => { research.open(projectId, { kind: "file", path }); props.go("Workspace"); }}>{t("Edit it myself")}</Button>
                  </div>
                </section>
              ))}
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto" ref={activity} role="log" aria-label={t("What this task did")}>
            <div className={classes(TURNS, "px-4 pt-4 pb-6")}>
              {(log ? conversation.runs : conversation.runs.slice(-1)).map((run) => (
                <Turn key={run.id} run={run} projectId={projectId} onComment={(text) => void conversation.send(text, "agent")} onGoOn={run === conversation.latest && task.worktree && !conversation.busy ? () => void conversation.send(GO_ON, "agent") : undefined} />
              ))}
            </div>
          </div>
          {task.worktree ? (
            <div className="relative flex-none px-4 pb-4 before:pointer-events-none before:absolute before:right-3 before:bottom-full before:left-0 before:h-5 before:bg-linear-to-t before:from-stage before:to-transparent">
              <div className={CONVERSATION}>
                <MessageBox label={t("Follow-up for this task")} placeholder={t("Tell it what to do next")} value={followUp} onChange={setFollowUp} ready={!sending && !conversation.busy && Boolean(followUp.trim())} onSend={() => void followOn()} />
              </div>
            </div>
          ) : null}
        </div>
        {overview ? <aside className="task-overview" aria-label={t("Overview")}>
          <h2 className="study-heading">{t("Overview")}</h2>
          <div className="task-facts">
            <Fact name={t("Can change")}>{t("Every file that is not locked")}</Fact>
            <Fact name={t("Locked")}>
              {policy?.locked.length
                ? policy.locked.map((path) => (
                    <div key={path} className="flex min-w-0" title={path}>
                      <FilePath path={path} />
                    </div>
                  ))
                : t("Nothing named; a frozen version also locks its data and scorer")}
            </Fact>
            <Fact name={t("Limits")}>
              <div>{task.worktree ? t("Sandboxed to worktree {branch}", { branch: task.worktree.branch }) : t("Worktree closed")}</div>
              <div>{t("Network: not restricted by the app")}</div>
              <div>{t("Budget: none set")}</div>
            </Fact>
          </div>

          {status?.changedFiles.length ? (
            <section>
              <h3>{t("Changed files")} · {status.changedFiles.length}</h3>
              <div className="flex flex-col gap-1">{status.changedFiles.map((path) => <div key={path} className="flex min-w-0" title={path}><FilePath path={path} /></div>)}</div>
            </section>
          ) : null}
          <section>
            <h3>{t("Activity")}</h3>
            <div className="flex flex-col gap-1">
              {task.worktree ? <Happened>{t("Created worktree {branch} from {base}", { branch: task.worktree.branch, base: task.worktree.base })}</Happened> : null}
              {conversation.runs.map((run) => (
                <Happened key={run.id} dot={run.status === "waiting_approval" ? "bg-wait" : isBusy(run) ? "bg-info" : run.status === "failed" ? "bg-destructive" : run.status === "completed" ? "bg-good" : undefined} title={run.id}>
                  {run.status === "waiting_approval" ? t("Paused: waiting for your decision") : isBusy(run) ? t("Working") : t("Turn {status}", { status: turnState(run.status) })}
                  {run.status === "waiting_approval" ? null : <> · <code>{run.id.slice(-8)}</code></>}
                </Happened>
              ))}
              {props.checking && !running ? <Happened dot="bg-info">{t("What it did is being checked. It mends what the check finds.")}</Happened> : null}
              {goesOn ? (
                <Happened dot="bg-info">
                  {goesOn.runs ? t("Waits for runs it started: {count}. It goes on when they end.", { count: goesOn.runs }) : t("Waits for its queue: {names}. It goes on when that ends.", { names: goesOn.batches.join(", ") })}
                </Happened>
              ) : null}
              {own.map((event, index) => (
                <Happened key={`${event.at}-${index}`} dot={event.kind === "refused" ? "bg-wait" : undefined}>
                  {event.kind === "refused" ? t("Refused: {reason}", { reason: event.reason }) : event.kind === "integrity_changed" ? t("Changed outside its tools: {paths}", { paths: event.paths.join(", ") }) : t("Changed {path} with your approval", { path: event.path })}
                </Happened>
              ))}
            </div>
          </section>
        </aside> : null}
      </div>
    </div>
  );
}

/** One thing that holds for a task, under its name. */
function Fact(props: { name: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-muted-foreground">{props.name}</div>
      {props.children}
    </div>
  );
}

/** One thing that happened, after a dot in the color of what it means. */
function Happened(props: { dot?: string; title?: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2 text-muted-foreground" title={props.title}>
      <span className={classes("size-1.5 flex-none -translate-y-px rounded-full", props.dot ?? "bg-input")} aria-hidden="true" />
      <span className="min-w-0">{props.children}</span>
    </div>
  );
}
