import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { isBusy } from "../../domain/conversation.js";
import { t } from "../../domain/i18n.js";
import type { Run } from "../../domain/model.js";
import { shownInput, shownSources } from "../../domain/slash.js";
import { guideIn } from "../../domain/workbench.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Textarea } from "../ui/base/Textarea.js";
import { SendMark, StopMark } from "../ui/Icons.js";
import { FormattedOutput } from "../FormattedOutput.js";
import { ClaimsCheck } from "../ClaimsCheck.js";
import { RunChangesCard } from "../RunChanges.js";
import { RunSteps, turnState, WaitingSteps } from "../RunSteps.js";
import { shownPlace, startGuide } from "../shell/Guide.js";

/** The width a conversation is read at. In a wider pane it stands in the middle, with its message box under it. */
export const CONVERSATION = "mx-auto w-full max-w-[760px] min-w-0";
/**
 * What scrolls in a conversation's pane, which must be an `@container`: as wide as the pane, not as what its scroll bar
 * leaves of it, so that the turns and the message box under them end at the same place. An older web view leaves the room.
 */
export const TURNS = "flex min-h-full w-full flex-col gap-6 supports-[width:1cqw]:w-[100cqw]";

/** One message and what came of it: its steps and approvals, its changes, and the answer. In a project its figures can be checked. */
export function Turn(props: { run: Run; projectId?: string; onComment?: (text: string) => void; onSecondOpinion?: (answer: string) => void }) {
  const { run } = props;
  const details = [shownSources(run.input), run.mode === "ask" ? t("Reads only") : ""].filter(Boolean).join(" · ");
  const guide = guideIn(run.output ?? "");
  return (
    <article className={classes(CONVERSATION, "flex flex-none flex-col gap-3 text-sm")}>
      {run.fromTasks?.length || run.fromRuns?.length ? (
        // Not the person's message: what this chat started reported back, and the assistant was told.
        <div className="min-w-0 rounded-lg bg-card px-3 py-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]" role="note">
          <div className="mb-0.5 font-medium text-muted-foreground">
            {run.fromTasks?.length ? (run.fromTasks.length === 1 ? t("A task reported back") : t("{count} tasks reported back", { count: run.fromTasks.length })) : t("What this chat started has ended")}
          </div>
          <p>{shownInput(run.input)}</p>
        </div>
      ) : (
        <div className="max-w-[88%] min-w-0 self-end rounded-lg bg-foreground/7 px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <p>{shownInput(run.input)}</p>
          {details ? <div className="mt-0.5 truncate text-2xs text-muted-foreground" title={details}>{details}</div> : null}
        </div>
      )}
      <RunSteps run={run} busy={run.status === "running" || run.status === "queued"} />
      <RunChangesCard run={run} onComment={props.onComment} />
      {run.output ? (
        <div className="min-w-0 leading-[1.6] [overflow-wrap:anywhere]">
          <FormattedOutput text={guide.text} />
          {guide.places.length ? (
            <Button variant="outline" size="small" className="mt-3 h-auto min-h-7 max-w-full whitespace-normal" title={guide.places.map((place) => shownPlace(place).title).join(", ")} onClick={() => startGuide(guide.places)}>
              {guide.places.length === 1 ? t("Show me: {place}", { place: shownPlace(guide.places[0]).title }) : t("Walk me through it ({count} steps)", { count: guide.places.length })}
            </Button>
          ) : null}
          {props.projectId && run.status === "completed" ? (
            <div className="mt-2 empty:hidden">
              <ClaimsCheck projectId={props.projectId} text={guide.text} onSecondOpinion={props.onSecondOpinion ? () => props.onSecondOpinion?.(guide.text) : undefined} />
            </div>
          ) : null}
        </div>
      ) : isBusy(run) || run.status === "waiting_approval" ? null : run.status === "failed" ? (
        <p className="flex min-w-0 items-baseline gap-2 text-destructive [overflow-wrap:anywhere]">
          <span className="size-1.5 flex-none -translate-y-px rounded-full bg-destructive" aria-hidden="true" />
          <span className="min-w-0">{run.error || t("Failed")}</span>
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{run.status === "cancelled" ? t("Stopped") : run.error || turnState(run.status)}</p>
      )}
      <WaitingSteps run={run} />
    </article>
  );
}

/**
 * Where the next message is written: what goes along with it (`children`), its text, and under that what it can be given
 * (`tools`) and the one button that sends it, or stops what is going on. With no tools the button stands beside the text.
 * It is as tall as its text, up to a limit.
 */
export function MessageBox(props: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (text: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  ready: boolean;
  onSend: () => void;
  /** Given while something is going on that can be stopped. */
  onStop?: () => void;
  box?: RefObject<HTMLTextAreaElement | null>;
  tools?: ReactNode;
  children?: ReactNode;
}) {
  const own = useRef<HTMLTextAreaElement>(null);
  const box = props.box ?? own;
  // A web view that cannot size a box by its text is told the height, and told again when the box gets another width. While its
  // pane has no width yet every letter would be a line, so nothing is measured then.
  useEffect(() => {
    const element = box.current;
    if (!element || CSS.supports("field-sizing", "content")) return undefined;
    let width = 0;
    const fit = () => {
      if (!element.clientWidth || element.clientWidth === width) return;
      width = element.clientWidth;
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    };
    fit();
    const resizes = new ResizeObserver(fit);
    resizes.observe(element.parentElement!);
    return () => resizes.disconnect();
  }, [box, props.value]);
  return (
    <div className={classes("flex min-w-0 rounded-lg border border-input bg-field transition-[border-color] has-[textarea:focus]:border-primary", props.tools ? "flex-col" : "items-end")}>
      {props.children}
      <Textarea
        ref={box}
        className={classes("max-h-40 min-h-10 resize-none border-0 bg-transparent px-3 pb-1 focus-visible:ring-0", props.children ? "pt-1.5" : "pt-2.5")}
        aria-label={props.label}
        rows={1}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={props.onKeyDown}
      />
      <div className="flex items-center gap-0.5 p-1.5">
        {props.tools}
        {/* Two buttons and not one that changes: a second press of Send must never stop what the first one started. */}
        <Button
          key={props.onStop ? "stop" : "send"}
          variant={props.onStop ? "outline" : "default"}
          size="icon-small"
          className="ml-auto rounded-full"
          disabled={!props.onStop && !props.ready}
          aria-label={props.onStop ? t("Stop") : t("Send")}
          title={props.onStop ? t("Stop") : t("Send")}
          onClick={props.onStop ?? props.onSend}
        >
          {props.onStop ? <StopMark /> : <SendMark />}
        </Button>
      </div>
    </div>
  );
}
