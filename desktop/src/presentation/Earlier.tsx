import { whenFull } from "../application/when.js";
import { t } from "../domain/i18n.js";
import { earlierWordings, type EarlierState } from "../domain/research.js";

/** What a question, a hypothesis or a finding said before it was reworded, under a line that opens. Nothing for one that never was. */
export function Earlier(props: { record: { title?: string; text?: string; earlier?: EarlierState[] }; warning?: string }) {
  const states = earlierWordings(props.record);
  if (!states.length) return null;
  return (
    <details className="max-w-full text-xs">
      <summary className="text-muted-foreground">
        {states.length === 1 ? t("Reworded once") : t("Reworded {count} times", { count: states.length })}
        {props.warning ? <span className="ml-1.5 text-wait">{props.warning}</span> : null}
      </summary>
      <ul className="mt-1.5 flex flex-col gap-1.5 border-l border-border pl-3">
        {states.map((state) => (
          <li key={state.revision} className="[overflow-wrap:anywhere]">
            {state.title ?? state.text}
            <span className="ml-1.5 text-muted-foreground">
              {state.by === "assistant" ? t("by the assistant") : t("yours")} · {t("until {time}", { time: whenFull(state.until) })}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
