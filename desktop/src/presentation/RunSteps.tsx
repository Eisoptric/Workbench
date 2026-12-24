import { Fragment, useState, type ComponentProps, type ReactNode } from "react";
import {
  groupedSteps, actionLine,
  isBusy,
  isWaitingStep,
  formatDuration,
  formatPayload,
  runSteps,
  type ActionLine,
  type RunStep,
} from "../domain/conversation";
import { t } from "../domain/i18n";
import type { PermissionScope, Run, RunAction, RunThought } from "../domain/model";
import { suggestedPattern } from "../domain/permissions";
import { desktop } from "../application/desktop";
import { RecordingPlayer } from "./RecordingPlayer";
import { activateOnKey } from "./keyboard";
import { SCOPE_CHOICES } from "./settings/Permissions";
import { Badge } from "./ui/base/Badge";
import { Button } from "./ui/base/Button";
import { classes } from "./ui/base/classes";
import { Dialog, DialogContent, DialogTitle } from "./ui/base/Dialog";
import { Choice } from "./ui/base/Field";
import { Input } from "./ui/base/Input";
import { ChevronMark, CloseMark } from "./ui/Icons";

/** A line of the log: its words start where the answer's do, and stay quiet until it is pointed at. */
const STEP_LINE = "-ml-[5px] flex h-auto min-h-6 max-w-full min-w-0 items-center justify-start gap-1.5 rounded-sm border border-transparent px-1 py-px text-left text-xs font-normal text-muted-foreground";

/** What a line opened, beside a hairline that says it belongs to that line. */
const STEP_LIST = "ml-px flex min-w-0 flex-col gap-0.5 border-l border-border pl-3";

/** A line of the log that opens, with the arrow after its words. */
function StepRow({ open, className, children, ...props }: Omit<ComponentProps<typeof Button>, "className"> & { open: boolean; className?: string }) {
  return (
    <Button variant="ghost" size="small" className={classes(STEP_LINE, "shrink select-none hover:text-foreground", className)} aria-expanded={open} {...props}>
      {children}
      <ChevronMark className={classes("size-3.5 text-(--subtle) transition-transform", open && "rotate-90")} />
    </Button>
  );
}

/**
 * A run's work as a quiet Antigravity-style list: "Thought for 13s ›" rows between one-line tool
 * calls ("Analyzed TS mcp.ts#L1-73"), under a collapsible header, with "Working" while it runs.
 */
export function RunSteps(props: { run: Run; busy: boolean }) {
  const { run, busy } = props;
  // What waits for an answer is shown apart, so that it is never folded away; see WaitingSteps.
  const steps = runSteps(run).filter((step) => !isWaitingStep(step));
  const [override, setOverride] = useState<boolean | null>(null);
  const childWaiting = Boolean(run.children?.some((child) => child.status === "waiting_approval"));
  if (!steps.length) return busy ? <WorkingRow /> : null;
  const open = override ?? (busy || !run.output || childWaiting);

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <StepRow open={open} className="font-medium" onClick={() => setOverride(!open)}>
        {/* Folded while the run works, it names what the run is doing, a command or a path of any length: it is cut short to fit. */}
        <span className={classes("min-w-0 truncate", busy && !open && "animate-pulse")}>{busy && !open ? currentLabel(steps) : doneLabel(steps)}</span>
      </StepRow>
      {open ? (
        <div className={STEP_LIST}>
          {groupedSteps(steps).map((group) => {
            const items = group.map((step) =>
              step.kind === "thought" ? (
                <ThoughtRow key={step.key} thought={step.thought} />
              ) : (
                <ActionRow key={step.key} runId={run.id} action={step.action} restorable={!busy && Boolean(run.checkpoint?.steps?.some((entry) => entry.actionId === step.action.id))}>
                  {step.action.toolId === "delegate" && run.children?.length ? <SubAgentRuns runs={run.children} /> : null}
                </ActionRow>
              ),
            );
            const first = group[0];
            return first.kind === "action" && group.length > 1 ? <GroupRow key={first.key} name={first.action.toolId} count={group.length}>{items}</GroupRow> : items;
          })}
          {busy ? <WorkingRow /> : null}
        </div>
      ) : busy ? (
        <WorkingRow />
      ) : null}
    </div>
  );
}

/** The steps waiting for the person's answer, open, at the end of the turn where they will be seen. */
export function WaitingSteps(props: { run: Run }) {
  const waiting = runSteps(props.run).filter(isWaitingStep);
  if (!waiting.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2" role="group" aria-label={t("Waiting for your decision")}>
      {waiting.map((step) => (step.kind === "thought" ? null : <DecisionCard key={step.key} runId={props.run.id} action={step.action} />))}
    </div>
  );
}

/** Calls of one tool that came right after each other, as one line. */
function GroupRow(props: { name: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <StepRow open={open} onClick={() => setOpen((value) => !value)}>
        <span className="min-w-0 truncate"><span className="font-mono">{props.name}</span> × {props.count}</span>
      </StepRow>
      {open ? <div className={STEP_LIST}>{props.children}</div> : null}
    </div>
  );
}

/** Where a turn stands, in a word that fits into a sentence. */
export function turnState(status: string): string {
  if (status === "waiting_approval") return t("needs your approval");
  if (status === "completed") return t("done");
  if (status === "failed") return t("failed");
  if (status === "cancelled") return t("stopped");
  return t("working");
}

/** The dot before a state that is over, or wants something. Anything else is going on now. */
const STATE_DOT: Record<string, string> = { waiting_approval: "bg-wait", completed: "bg-good", failed: "bg-destructive", cancelled: "bg-(--subtle)" };

/** The sub-agent runs a delegate step started: each one's task, state and its own steps, nested under the step. */
function SubAgentRuns(props: { runs: Run[] }) {
  return (
    <div className="my-1 flex min-w-0 flex-col gap-3">
      {props.runs.map((child) => (
        <div className="flex min-w-0 flex-col gap-1 text-xs" key={child.id}>
          <div className="min-w-0">
            <div className="truncate font-medium text-foreground" title={child.delegated?.task ?? child.input}>{child.delegated?.task ?? child.input}</div>
            <div className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
              <span className={classes("size-1.5 flex-none rounded-full", STATE_DOT[child.status] ?? "bg-info")} aria-hidden="true" />
              <span>
                <span className={classes(child.status === "waiting_approval" && "text-wait", child.status === "failed" && "text-destructive")}>{turnState(child.status)}</span> · {child.delegated?.tools === "all" ? t("sub-agent") : t("sub-agent · read-only")}
              </span>
            </div>
          </div>
          <RunSteps run={child} busy={isBusy(child)} />
          <WaitingSteps run={child} />
          {child.output ? <div className="max-h-40 overflow-auto whitespace-pre-wrap text-muted-foreground">{child.output}</div> : null}
        </div>
      ))}
    </div>
  );
}

function ThoughtRow(props: { thought: RunThought }) {
  const [open, setOpen] = useState(false);
  const { thought } = props;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <StepRow open={open} onClick={() => setOpen((value) => !value)}>
        {thought.seconds > 0 ? t("Thought for {duration}", { duration: formatDuration(thought.seconds) }) : t("Thought")}
      </StepRow>
      {open ? (
        <div className={classes(STEP_LIST, "my-1 block max-h-[380px] overflow-y-auto text-xs leading-[1.6] text-muted-foreground")}>
          <ThoughtText text={thought.text} />
        </div>
      ) : null}
    </div>
  );
}

/** Whether a step's picture is one a notebook's cells drew, not the screen. */
const isDrawing = (action: RunAction) => action.toolId === "research_notebook" || action.toolId === "research_read";

/** The picture a step's result carries: a screenshot, or what a notebook's cells drew. */
function getScreenshotImage(action: RunAction): string | null {
  const result: unknown = action.result;
  if (isDrawing(action)) {
    const image = result && typeof result === "object" ? (result as { image?: unknown }).image : null;
    return typeof image === "string" && image.startsWith("data:image/") ? image : null;
  }
  if (action.toolId !== "computer_screenshot" && !action.toolId.includes("screenshot")) {
    return null;
  }
  if (!result) return null;
  if (typeof result === "string") return result.startsWith("data:image/") ? result : null;
  const res = result as Record<string, unknown>;
  if (typeof res.image === "string" && res.image.startsWith("data:image/")) return res.image;
  if (typeof res.screenshot === "string" && res.screenshot.startsWith("data:image/")) return res.screenshot;
  if (typeof res.base64 === "string" && res.base64) {
    return res.base64.startsWith("data:") ? res.base64 : `data:image/jpeg;base64,${res.base64}`;
  }
  return null;
}

/** A finished browser recording in a step's result, for the player. */
function getRecording(action: RunAction): { name: string; frames: number; seconds?: number } | null {
  if (action.toolId !== "browser_record_stop" || action.status !== "completed") return null;
  const result = action.result as { recording?: unknown; frames?: unknown; seconds?: unknown } | undefined;
  if (!result || typeof result.recording !== "string" || typeof result.frames !== "number" || result.frames < 1) return null;
  return { name: result.recording.split(/[/\\]/).pop() || "", frames: result.frames, ...(typeof result.seconds === "number" ? { seconds: result.seconds } : {}) };
}

function sanitizeResultForDisplay(val: unknown): unknown {
  if (!val || typeof val !== "object") return val;
  const clone = { ...(val as Record<string, unknown>) };
  if (typeof clone.image === "string" && clone.image.startsWith("data:image/")) {
    clone.image = "[picture shown above]";
  }
  if (typeof clone.screenshot === "string" && clone.screenshot.startsWith("data:image/")) {
    clone.screenshot = "[picture shown above]";
  }
  if (typeof clone.base64 === "string") {
    clone.base64 = "[picture shown above]";
  }
  return clone;
}

/** A value as text: words as they are, with their own line breaks, and the rest as JSON. A character that would not show is spelled out. */
function written(value: unknown): string {
  if (typeof value !== "string") return JSON.stringify(value, null, 2) ?? "";
  return Array.from(value, (character) => (character < " " && !"\n\r\t".includes(character) ? JSON.stringify(character).slice(1, -1) : character)).join("");
}

/**
 * What a call was given, or gave back: name by name when it has names, a short value beside its name and a long one under it.
 * It wraps, and scrolls when it is long.
 */
function Payload(props: { value: unknown }) {
  const { value } = props;
  const look = "m-0 max-h-[220px] min-w-0 overflow-auto font-mono text-xs leading-normal text-foreground";
  if (!value || typeof value !== "object" || Array.isArray(value)) return <pre className={classes(look, "whitespace-pre-wrap [overflow-wrap:anywhere]")}>{written(value)}</pre>;
  return (
    <dl className={classes(look, "grid grid-cols-[fit-content(38%)_minmax(0,1fr)] gap-x-3 gap-y-1")}>
      {Object.entries(value).map(([name, item]) => {
        const text = written(item);
        const under = text.length > 48 || text.includes("\n");
        return (
          <Fragment key={name}>
            <dt className={classes("text-muted-foreground [overflow-wrap:anywhere]", under && "col-span-2 not-first:mt-1")}>{name}</dt>
            <dd className={classes("m-0 whitespace-pre-wrap [overflow-wrap:anywhere]", under && "col-span-2 -mt-1")}>{text}</dd>
          </Fragment>
        );
      })}
    </dl>
  );
}

/** Whether a call was given anything. */
function hasArguments(action: RunAction): boolean {
  return Boolean(action.arguments && Object.keys(action.arguments).length);
}

/** A step that waits for a yes or a no: what it is, why it asks, what it would do, and then the answers. */
function DecisionCard(props: { runId: string; action: RunAction }) {
  const { action } = props;
  const [deciding, setDeciding] = useState(false);
  const [decisionError, setDecisionError] = useState("");
  // "Always allow": a rule for this tool, offered as a prefix of what it asked for.
  const [always, setAlways] = useState(false);
  const [pattern, setPattern] = useState(() => suggestedPattern(action.toolId, action.arguments ?? {}));
  const [scope, setScope] = useState<PermissionScope>("project");

  async function allowAlways() {
    setDeciding(true);
    setDecisionError("");
    try {
      if (action.id) await desktop.runs.allowAlways(props.runId, action.id, { scope, pattern });
    } catch (reason) {
      setDecisionError(reason instanceof Error ? reason.message : t("Could not save the rule"));
      setDeciding(false);
    }
  }

  async function decide(allow: boolean) {
    setDeciding(true);
    setDecisionError("");
    try {
      if (action.id) await desktop.runs.decide(props.runId, action.id, allow);
    } catch (reason) {
      setDecisionError(reason instanceof Error ? reason.message : t("Could not send your answer"));
      setDeciding(false);
    }
  }

  return (
    <section role="group" aria-label={t("Approve {tool}?", { tool: action.toolId })} className="@container flex min-w-0 flex-col gap-2.5 rounded-lg bg-card p-3">
      <div className="flex flex-col gap-0.5">
        <div className="flex items-baseline gap-2 text-sm font-medium">
          <span className="size-1.5 flex-none -translate-y-px rounded-full bg-wait" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{t("Allow {tool} to run?", { tool: action.toolId })}</span>
        </div>
        {action.reason ? <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{action.reason}</p> : null}
      </div>
      {hasArguments(action) ? <Payload value={action.arguments} /> : null}
      {/* In the narrowest pane yes and no stay in one row, and the rule goes under them. */}
      <div className="flex flex-wrap items-center gap-1">
        <Button size="small" disabled={deciding} onClick={() => void decide(true)}>{t("Approve")}</Button>
        {always ? null : (
          <Button variant="ghost" size="small" className="@max-[225px]:order-last @max-[225px]:-ml-2.75" disabled={deciding} onClick={() => setAlways(true)} title={t("Save a rule so calls like this one run without asking")}>
            {t("Always allow…")}
          </Button>
        )}
        <Button variant="ghost" size="small" className="-mr-1 ml-auto" disabled={deciding} onClick={() => void decide(false)}>{t("Deny")}</Button>
      </div>
      {always ? (
        <form className="flex flex-col gap-2 border-t border-border pt-2.5" onSubmit={(event) => { event.preventDefault(); void allowAlways(); }}>
          <p className="text-xs text-muted-foreground">{t("Allow")} <code className="text-foreground [overflow-wrap:anywhere]">{action.toolId}</code> {t("matching")}</p>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Input autoFocus className="h-7 w-auto flex-[1_1_110px] font-mono text-xs" aria-label={t("Rule pattern")} value={pattern} onChange={(event) => setPattern(event.target.value)} />
            <span className="flex items-center gap-2">
              {t("in")}
              <Choice ariaLabel={t("Where the rule applies")} className="w-32" triggerClassName="h-7 text-xs" value={scope} options={SCOPE_CHOICES.map((item) => ({ value: item.id, label: item.label }))} onChange={(next) => setScope(next as PermissionScope)} />
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <Button variant="outline" size="small" type="submit" disabled={deciding || !pattern.trim()}>{t("Save and approve")}</Button>
            <Button variant="ghost" size="small" disabled={deciding} onClick={() => setAlways(false)}>{t("Cancel")}</Button>
          </div>
        </form>
      ) : null}
      {decisionError ? <p className="text-xs text-destructive [overflow-wrap:anywhere]" role="alert">{decisionError}</p> : null}
    </section>
  );
}

/** One tool call: what it did in a line, and what it was given and gave back when opened. */
function ActionRow(props: { runId: string; action: RunAction; restorable?: boolean; children?: ReactNode }) {
  const { action } = props;
  const [open, setOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const line = actionLine(action);
  const screenshotImg = getScreenshotImage(action);
  const recording = getRecording(action);
  const result = action.reason ? null : sanitizeResultForDisplay(action.result);
  const hasResult = Boolean(formatPayload(result));
  const state = statusTag(action.status, action.reason);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restored, setRestored] = useState("");

  async function restoreHere() {
    setRestoring(true);
    try {
      const done = await desktop.runs.restoreTo(props.runId, action.id);
      setRestored(done.files.length ? "" : t("Nothing to restore."));
      window.dispatchEvent(new Event("workbench:changes"));
    } catch (reason) {
      setRestored(reason instanceof Error ? reason.message : t("Could not restore"));
    } finally {
      setRestoring(false);
      setConfirmRestore(false);
    }
  }

  const words = (
    <>
      <span className="shrink-0">{line.verb}</span>
      <ActionTarget line={line} />
      {state ? <Badge tone={state.tone} size="small">{state.label}</Badge> : null}
    </>
  );
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="group/step flex min-w-0 items-center justify-between gap-2">
        {hasArguments(action) || action.reason || hasResult ? <StepRow open={open} title={action.toolId} onClick={() => setOpen((value) => !value)}>{words}</StepRow> : <div className={STEP_LINE} title={action.toolId}>{words}</div>}
        {props.restorable && !confirmRestore ? (
          <Button variant="ghost" size="small" className="hidden h-6 px-1.5 text-2xs text-muted-foreground group-focus-within/step:inline-flex group-hover/step:inline-flex" title={t("Put the files back to how they were just before this step")} onClick={() => setConfirmRestore(true)}>
            {t("Restore to here")}
          </Button>
        ) : null}
      </div>
      {confirmRestore ? (
        <div className="my-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="basis-full">{t("Put the files back to just before this step? Later steps and turns are undone too.")}</span>
          <Button variant="danger" size="small" disabled={restoring} onClick={() => void restoreHere()}>{t("Restore")}</Button>
          <Button variant="ghost" size="small" disabled={restoring} onClick={() => setConfirmRestore(false)}>{t("Cancel")}</Button>
        </div>
      ) : null}
      {restored ? <p className="text-xs text-muted-foreground" role="status">{restored}</p> : null}

      {props.children}

      {/* What the step saw, right below it */}
      {recording ? <RecordingPlayer runId={props.runId} name={recording.name} frames={recording.frames} seconds={recording.seconds} /> : null}
      {screenshotImg ? (
        <div
          className="group/shot relative my-1 h-[85px] w-[140px] cursor-zoom-in overflow-hidden rounded-md"
          role="button"
          tabIndex={0}
          aria-label={t("View the full picture")}
          onKeyDown={activateOnKey}
          onClick={() => setModalOpen(true)}
          title={t("Click to view the full picture")}
        >
          <img
            src={screenshotImg}
            alt={isDrawing(action) ? t("Picture from the notebook") : t("Computer Screenshot")}
            className={classes("block size-full", isDrawing(action) ? "bg-white object-contain" : "bg-black object-cover")}
            loading="lazy"
          />
          <span className="pointer-events-none absolute right-1 bottom-1 rounded-sm bg-black/75 px-1.5 text-2xs font-medium text-white group-hover/shot:bg-black">{t("Zoom")}</span>
        </div>
      ) : null}

      <Dialog open={modalOpen && Boolean(screenshotImg)} onOpenChange={(next) => { if (!next) setModalOpen(false); }}>
        <DialogContent className="w-auto max-w-[90vw] gap-0 overflow-hidden bg-black! p-0 sm:max-w-[90vw]">
          <DialogTitle className="sr-only">{isDrawing(action) ? t("Picture from the notebook") : t("Computer Screenshot")}</DialogTitle>
          {screenshotImg ? <img className={classes("block max-h-[90vh] max-w-[90vw] object-contain", isDrawing(action) && "bg-white")} src={screenshotImg} alt={t("The full picture")} /> : null}
          <Button variant="ghost" size="icon" className="absolute top-2.5 right-2.5 rounded-full bg-black/60 text-white enabled:hover:bg-black/80" aria-label={t("Close the picture")} onClick={() => setModalOpen(false)}>
            <CloseMark />
          </Button>
        </DialogContent>
      </Dialog>

      {open ? (
        <div className="my-1 flex min-w-0 flex-col gap-2.5 rounded-md bg-card px-3 py-2.5">
          {hasArguments(action) ? <Detail name={t("Arguments")}><Payload value={action.arguments} /></Detail> : null}
          {action.reason ? <Detail name={t("Reason")}><p className="text-xs whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{action.reason}</p></Detail> : hasResult ? <Detail name={t("Result")}><Payload value={result} /></Detail> : null}
        </div>
      ) : null}
    </div>
  );
}

/** One part of an opened step, under its name. */
function Detail(props: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="eyebrow">{props.name}</div>
      {props.children}
    </div>
  );
}

function ActionTarget(props: { line: ActionLine }) {
  const { line } = props;
  if (!line.target) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
      {line.badge ? <span className="shrink-0 rounded-[4px] bg-muted px-1 font-mono text-2xs leading-4">{line.badge}</span> : null}
      <span className={classes("truncate text-foreground/85 group-hover/button:text-foreground", line.mono && "font-mono")}>{line.target}</span>
      {line.suffix ? <span className="shrink-0 font-mono">{line.suffix}</span> : null}
    </span>
  );
}

function WorkingRow() {
  return <div className="health-active animate-pulse text-xs leading-6">{t("Working")}</div>;
}

/** Plain reasoning text: blank-line paragraphs, "**Heading**" lines, inline **bold** and `code`. */
function ThoughtText(props: { text: string }) {
  const paragraphs = props.text.split(/\n{2,}/).map((item) => item.trim()).filter(Boolean);
  return (
    <>
      {paragraphs.map((paragraph, index) => {
        const heading = paragraph.match(/^\*\*(.+?)\*\*$/);
        if (heading) return <p key={index} className="mt-2.5 mb-1 font-semibold text-foreground first:mt-0">{heading[1]}</p>;
        return <p key={index} className="mb-2 whitespace-pre-wrap last:mb-0 [overflow-wrap:anywhere]">{inline(paragraph)}</p>;
      })}
    </>
  );
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={index} className="font-semibold text-foreground">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={index} className="rounded-[4px] bg-foreground/7 px-1 py-px text-2xs">{part.slice(1, -1)}</code>;
    return part;
  });
}

function currentLabel(steps: RunStep[]): string {
  const last = steps.at(-1);
  if (!last) return t("Thinking");
  if (last.kind === "thought") return t("Thinking");
  const line = actionLine(last.action);
  return [line.verb, line.target].filter(Boolean).join(" ");
}

function doneLabel(steps: RunStep[]): string {
  const thoughts = steps.filter((step): step is Extract<RunStep, { kind: "thought" }> => step.kind === "thought");
  const actions = steps.length - thoughts.length;
  const seconds = thoughts.reduce((sum, step) => sum + step.thought.seconds, 0);
  const parts: string[] = [];
  if (thoughts.length) parts.push(seconds > 0 ? t("Thought for {duration}", { duration: formatDuration(seconds) }) : t("Thought"));
  if (actions) parts.push(actions === 1 ? t("1 tool call") : t("{count} tool calls", { count: actions }));
  return parts.join(" · ");
}

/** The state of a step that is not simply done. Only a failure is red: a step that was refused did what it was told. */
function statusTag(status: string, reason?: string): { label: string; tone: "bad" | "wait" | "info" | "neutral" } | null {
  if (status === "failed") return { label: t("Failed"), tone: "bad" };
  // An Ask or Plan turn refuses its own writes: not a failure, the mode working as meant.
  if (status === "denied" && reason?.includes("mode only reads")) return { label: t("Skipped (read-only mode)"), tone: "neutral" };
  if (status === "denied") return { label: t("Denied"), tone: "neutral" };
  if (status === "waiting_approval") return { label: t("Waiting for approval"), tone: "wait" };
  if (status === "sleeping") return { label: t("Waiting"), tone: "info" };
  return null;
}
