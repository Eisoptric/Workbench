import { useEffect, useRef, useState, type ReactNode } from "react";
import { desktop } from "../application/desktop.js";
import { checkedSummary, describedNumber, hasFigures, passedText, problemOfRun, shownValue, unreadText, type CheckedFigure, type CheckedText, type RecordedNumber } from "../domain/claims.js";
import { t } from "../domain/i18n.js";
import { useStudy } from "./shell/StudyContext.js";
import { Button } from "./ui/base/Button.js";
import { classes } from "./ui/base/classes.js";
import { ChevronMark } from "./ui/Icons.js";
import { messageOf } from "./ui/Parts.js";

/**
 * Looks for a text's figures in the project's records, when asked, and shows which are there and which are not. No model takes
 * part. A second opinion by one is `onSecondOpinion`'s to arrange.
 */
export function ClaimsCheck(props: { projectId: string; text: string; onSecondOpinion?: () => void }) {
  const { projectId, text } = props;
  const [checked, setChecked] = useState<CheckedText | null>(null);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const [listed, setListed] = useState(false);
  // An answer that comes back for a text that has changed since is not this text's.
  const current = useRef(text);
  current.current = text;
  useEffect(() => {
    setChecked(null);
    setProblem("");
    setListed(false);
  }, [text]);
  if (!hasFigures(text)) return null;

  async function check() {
    setWorking(true);
    setProblem("");
    try {
      const answer = await desktop.research.claims(projectId, text);
      if (current.current === text) setChecked(answer);
    } catch (error) {
      if (current.current === text) setProblem(messageOf(error));
    } finally {
      setWorking(false);
    }
  }

  if (!checked)
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="ghost" size="small" className="-ml-2.5 text-muted-foreground" disabled={working} title={t("Looks for each figure in this project's records. No model takes part.")} onClick={() => void check()}>
          {working ? t("Checking…") : t("Check the figures")}
        </Button>
        {problem ? <span className="health-warning min-w-0 text-xs whitespace-normal" role="alert">{problem}</span> : null}
      </div>
    );

  const there = checked.figures.filter((figure) => figure.found === "here");
  const open = checked.figures.filter((figure) => figure.found !== "here");
  const settled = !open.length && !checked.problems.length;
  const unread = open.length ? unreadText(checked) : "";
  const passed = passedText(checked);
  return (
    <section className="flex min-w-0 flex-col gap-2.5 rounded-lg bg-card p-3 text-xs" aria-label={t("Figures checked against the records")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span role="status" className={classes("min-w-0 font-medium whitespace-normal!", settled ? "health-done" : "health-wait")}>{checkedSummary(checked)}</span>
        <Button variant="ghost" size="small" className="-my-1 ml-auto text-muted-foreground" onClick={() => setChecked(null)}>
          {t("Hide")}
        </Button>
      </div>
      {checked.problems.map(({ run, problem: reason }) => (
        <p key={run} className="min-w-0">
          <code className="text-2xs">{run}</code> <span className="text-wait">{problemOfRun(reason)}</span>
        </p>
      ))}
      {open.length ? <Figures figures={open} experiments={checked.experiments} /> : null}
      {unread ? <p>{unread}</p> : null}
      {there.length ? (
        <div className="min-w-0">
          <button type="button" className="flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground" aria-expanded={listed} onClick={() => setListed(!listed)}>
            <ChevronMark className={classes("size-3.5 transition-transform", listed && "rotate-90")} />
            {there.length === 1 ? t("The one that is there") : t("The {count} that are there", { count: there.length })}
          </button>
          {listed ? <Figures className="mt-2" figures={there} experiments={checked.experiments} /> : null}
        </div>
      ) : null}
      {passed ? <p className="text-muted-foreground">{passed}</p> : null}
      {checked.more ? <p className="text-muted-foreground">{t("{count} more figures were not looked for. Check the text in parts.", { count: checked.more })}</p> : null}
      <p className="text-muted-foreground">
        {t("A figure that is not there may come from a paper, or be worked out from others. One that is there may still be said of the wrong thing.")}
      </p>
      {props.onSecondOpinion ? (
        <div>
          <Button variant="outline" size="small" title={t("A new chat that can only read checks what this answer says against the records.")} onClick={props.onSecondOpinion}>
            {t("Get a second opinion")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** Figures with the words around them, each over what the records have for it. */
function Figures(props: { figures: CheckedFigure[]; experiments: CheckedText["experiments"]; className?: string }) {
  return (
    <ul className={classes("m-0 flex min-w-0 list-none flex-col gap-2 p-0", props.className)}>
      {props.figures.map((figure) => (
        <li key={figure.text + figure.context} className="min-w-0">
          <div className="flex min-w-0 items-baseline gap-2">
            <strong className="flex-none font-medium tabular-nums">{figure.text}</strong>
            <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{figure.context}</span>
          </div>
          <div className={classes("min-w-0", figure.found === "here" ? "text-muted-foreground" : "text-wait")}>{verdictOf(figure, props.experiments)}</div>
        </li>
      ))}
    </ul>
  );
}

/** What the records have for one figure. */
function verdictOf(figure: CheckedFigure, experiments: CheckedText["experiments"]): ReactNode {
  if (figure.found === "nowhere") {
    if (!figure.nearest) return t("Not in the records.");
    return (
      <>
        {t("Not in the records. The nearest is {value}:", { value: shownValue(figure.nearest.value) })} <Origin number={figure.nearest} experiments={experiments} />
      </>
    );
  }
  if (!figure.as) return null;
  return (
    <>
      {figure.found === "elsewhere" ? t("Only in a run this text does not name:") + " " : null}
      {figure.found === "aside" ? t("Not among the results. The same number is only here:") + " " : null}
      <Origin number={figure.as} experiments={experiments} />
    </>
  );
}

/** Where a number of the records is from: what it is, and its run, whose evidence opens beside the page when it is in view here. */
function Origin(props: { number: RecordedNumber; experiments: CheckedText["experiments"] }) {
  const { number, experiments } = props;
  const { inspect, scope } = useStudy();
  const runs = [number.run, ...(number.other ? [number.other] : [])].filter(Boolean);
  /** A run by its experiment's title, and by the end of its identifier too when others go by that title. */
  const name = (run: string) => {
    const title = experiments[run]?.title;
    if (!title) return run;
    return Object.values(experiments).filter((experiment) => experiment.title === title).length > 1 ? `${title} (${run.slice(-8)})` : title;
  };
  return (
    <span className="text-muted-foreground">
      {describedNumber(number)}
      {runs.map((run, index) => (
        <span key={run}>
          {index ? " → " : " · "}
          {scope.runIds.has(run) ? (
            <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-primary underline decoration-primary/40 underline-offset-3 hover:decoration-primary" title={run} onClick={() => inspect({ runId: run })}>
              {name(run)}
            </button>
          ) : (
            <span title={run}>{name(run)}</span>
          )}
        </span>
      ))}
    </span>
  );
}
