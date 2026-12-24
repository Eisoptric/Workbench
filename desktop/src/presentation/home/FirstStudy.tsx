import { askAssistant } from "../../application/assistant-requests.js";
import { openExampleStudy } from "../../application/example-study.js";
import { comparePrompt, firstStudySteps, nextStep, offersComparison, type StepAction, type StudyProgress } from "../../domain/first-study.js";
import { t } from "../../domain/i18n.js";
import type { Screen } from "../../domain/workbench.js";
import { CheckMark } from "../ui/Icons.js";
import { Button } from "../ui/base/Button.js";
import { Card } from "../ui/base/Card.js";
import { classes } from "../ui/base/classes.js";

/**
 * The first study as a checklist at the top of Home: each step is done when the records say so, and the next one
 * says why it matters and offers what to do, including handing it to the assistant.
 */
export function FirstStudy(props: { progress: StudyProgress; go: (screen: Screen) => void; onField: (field: "question" | "hypothesis") => void; onHide: () => void }) {
  const steps = firstStudySteps(props.progress);
  const next = nextStep(steps);
  if (!next) return null;
  const done = steps.filter((step) => step.done).length;

  const act = (action: StepAction) => {
    if (action.kind === "screen") props.go(action.screen);
    else if (action.kind === "field") props.onField(action.field);
    else askAssistant(action.prompt);
  };

  return (
    <Card className="mt-7 px-5" role="region" aria-label={t("Your first study")}>
      <div className="flex items-baseline gap-2.5">
        <h2 className="study-heading">{t("Your first study")}</h2>
        <span className="text-xs text-muted-foreground tabular-nums">{t("{done} of {count} done", { done, count: steps.length })}</span>
        <span className="flex-1" />
        <Button variant="ghost" size="small" className="-mr-2.75 text-muted-foreground" onClick={props.onHide}>
          {t("Hide")}
        </Button>
      </div>
      <div className="flex gap-1" aria-hidden="true">
        {steps.map((step) => <span key={step.id} className={classes("h-1 flex-1 rounded-full", step.done ? "bg-good" : step.id === next.id ? "bg-(--line-strong)" : "bg-muted")} />)}
      </div>
      {done === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border pb-3">
          <p className="min-w-0 flex-[1_1_320px] text-xs text-muted-foreground">{t("New here? The example study is a small finished one: runs you can open sample by sample, a figure and a report. It opens as a project of its own and changes nothing in this one.")}</p>
          <Button size="small" variant="outline" onClick={openExampleStudy}>
            {t("Open the example study")}
          </Button>
        </div>
      ) : null}
      {offersComparison(props.progress) ? (
        // The quickest way to something worth reading: two evaluations already at hand, compared sample by sample. The
        // question, hypothesis and the rest can follow once there is a regression to explain.
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border pb-3">
          <p className="min-w-0 flex-[1_1_320px] text-xs text-muted-foreground">{t("Already have two evaluations of the same samples, from two checkpoints or models? Start there: the assistant brings both in and shows which samples regressed.")}</p>
          <Button size="small" variant="outline" onClick={() => askAssistant(comparePrompt())}>
            {t("Compare two evaluations")}
          </Button>
        </div>
      ) : null}
      <ol className="m-0 flex list-none flex-col p-0">
        {steps.map((step, index) => {
          const current = step.id === next.id;
          return (
            <li key={step.id} className="flex flex-col gap-1 py-1.5" aria-current={current ? "step" : undefined}>
              <div className={classes("flex items-center gap-2.5 text-sm", current && "font-medium")}>
                <span aria-hidden="true" className={classes("grid size-5 flex-none place-items-center rounded-full text-2xs tabular-nums", step.done ? "bg-(--ok-bg) text-good" : current ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                  {step.done ? <CheckMark className="size-3" /> : index + 1}
                </span>
                <span className={classes(step.done && "text-muted-foreground")}>{step.title}</span>
                <span className="sr-only">{step.done ? t("Done") : t("Not done yet")}</span>
              </div>
              {current ? (
                <div className="mb-1 ml-7.5 flex flex-col gap-2.5">
                  <p className="text-xs text-muted-foreground">{step.why}</p>
                  <div className="flex flex-wrap gap-2">
                    {step.actions.map((item, position) => (
                      <Button key={item.label} size="small" variant={position === 0 ? "default" : "outline"} onClick={() => act(item.action)}>
                        {item.label}
                      </Button>
                    ))}
                  </div>
                  {step.id === "results" ? <p className="text-xs text-muted-foreground">{t("The request opens in the assistant's box for you to read and send. It previews each file and imports only after you agree.")}</p> : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
