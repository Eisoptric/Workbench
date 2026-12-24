import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { desktop } from "../../application/desktop";
import { when } from "../../application/when";
import { t } from "../../domain/i18n";
import type { AgentUsage, ModelUsage, UsageTally } from "../../domain/model";
import { classes } from "../ui/base/classes.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { Segmented } from "../ui/base/Segmented.js";
import { Section, TABLE } from "./Parts";

type Period = "today" | "week" | "month" | "30d" | "all" | "custom";
const PERIODS: [Period, string][] = [
  ["today", t("Today")],
  ["week", t("This week")],
  ["month", t("This month")],
  ["30d", t("Last 30 days")],
  ["all", t("All time")],
  ["custom", t("Custom")],
];
const PERIOD_KEY = "workbench.usage.period";

function startOfDay(day: Date): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate());
}

function addDays(day: Date, days: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);
}

/** yyyy-mm-dd in local time, for date inputs. */
function dayValue(day: Date): string {
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

function parseDay(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

/** The window for a period, in local days: weeks start on Monday, and a custom end day is included. */
function rangeFor(period: Period, custom: { from: string; to: string }, now = new Date()): { from?: string; to?: string } {
  const today = startOfDay(now);
  if (period === "today") return { from: today.toISOString() };
  if (period === "week") return { from: addDays(today, -((today.getDay() + 6) % 7)).toISOString() };
  if (period === "month") return { from: new Date(today.getFullYear(), today.getMonth(), 1).toISOString() };
  if (period === "30d") return { from: addDays(today, -29).toISOString() };
  if (period === "custom") {
    const from = parseDay(custom.from);
    const to = parseDay(custom.to);
    return { ...(from ? { from: from.toISOString() } : {}), ...(to ? { to: addDays(to, 1).toISOString() } : {}) };
  }
  return {};
}

function savedPeriod(): Period {
  try {
    const value = window.localStorage.getItem(PERIOD_KEY);
    return PERIODS.some(([id]) => id === value) ? (value as Period) : "month";
  } catch {
    return "month";
  }
}

/** Cents, so that a column of them lines up; less than one keeps four decimals and still shows up. */
function usd(value: number): string {
  if (value > 0 && value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function tokens(value: number): string {
  return value.toLocaleString();
}

function compact(value: number): string {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}K`;
  return `${(value / 1_000_000).toFixed(value < 10_000_000 ? 2 : 1)}M`;
}

function total(tally: UsageTally): number {
  return tally.inputTokens + tally.outputTokens;
}

/** How a table of usage is set: names take the room, and figures stand under their headings on the right. */
const USAGE_TABLE = classes(TABLE, "[&_:is(th,td):not(:first-child)]:w-px [&_:is(th,td):not(:first-child)]:text-right [&_:is(th,td):not(:first-child)]:whitespace-nowrap [&_td]:py-2.5");
/** A column that only a wide enough page has room for; the page's own width decides, not the window's. */
const WIDE_ONLY = "@max-[520px]:hidden";

/** The cost cell: a figure, a figure with unpriced calls noted, or a dash when nothing had a price. */
function Cost(props: { tally: UsageTally }) {
  const { tally } = props;
  if (tally.unpricedCalls === tally.calls) {
    return <td className="text-muted-foreground" title={t("No official price for this model, so it is not included in the bill")}>—</td>;
  }
  return (
    <td className="font-medium" title={`$${tally.costUsd}`}>
      {usd(tally.costUsd)}
      {tally.unpricedCalls ? <small className="block text-2xs font-normal text-muted-foreground">{t("+{count} unpriced", { count: tally.unpricedCalls })}</small> : null}
    </td>
  );
}

/** One of the two totals: its name, the figure in the titles' own face, and what it is made of. */
function Total(props: { label: string; figure: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{props.label}</div>
      <div className="mt-1.5 mb-2 font-(family-name:--font-title) text-[34px] leading-none font-medium lining-nums tabular-nums">{props.figure}</div>
      <p className="text-xs text-pretty text-muted-foreground">{props.children}</p>
    </div>
  );
}

/** Usage & Billing for a chosen period; it reloads when the period changes or any of `refreshOn` does. */
export function UsageBilling(props: { refreshOn?: readonly unknown[] }) {
  const [period, setPeriod] = useState<Period>(savedPeriod);
  const [custom, setCustom] = useState(() => {
    const today = startOfDay(new Date());
    return { from: dayValue(addDays(today, -6)), to: dayValue(today) };
  });

  function choose(next: Period) {
    setPeriod(next);
    try {
      window.localStorage.setItem(PERIOD_KEY, next);
    } catch {
      // Remembering the period is a convenience only.
    }
  }

  const range = rangeFor(period, custom);
  const rangeKey = `${range.from ?? ""}|${range.to ?? ""}`;
  const query = useQuery({
    queryKey: ["settings", "usage", rangeKey, ...(props.refreshOn ?? [])],
    queryFn: () => desktop.admin.usageSummary(range),
    placeholderData: keepPreviousData,
  });
  const summary = query.data ?? null;
  // A provider by its name; the records keep only its id.
  const { data: providers = [] } = useQuery({ queryKey: ["admin", "providers"], queryFn: () => desktop.admin.providers() });
  const providerName = (id: string) => providers.find((item) => item.id === id)?.label ?? id;
  const error = query.error ? (query.error instanceof Error ? query.error.message : t("Could not load usage")) : "";

  const label = PERIODS.find(([id]) => id === period)?.[1] ?? "";
  const filter = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
      <Segmented label={t("Period")} value={period} options={PERIODS.map(([value, text]) => ({ value, label: text }))} onChoose={choose} className="flex-wrap *:flex-auto" />
      {period === "custom" ? (
        <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
          <Input type="date" className="w-auto" aria-label={t("From")} value={custom.from} max={custom.to || undefined} onChange={(event) => setCustom({ ...custom, from: event.target.value })} />
          {t("to")}
          <Input type="date" className="w-auto" aria-label={t("To")} value={custom.to} min={custom.from || undefined} onChange={(event) => setCustom({ ...custom, to: event.target.value })} />
        </div>
      ) : null}
    </div>
  );

  if (!summary) {
    return (
      <>
        {filter}
        {error ? <Notice tone="bad">{error}</Notice> : <p className="text-xs text-muted-foreground">{t("Loading usage…")}</p>}
      </>
    );
  }
  const { totals } = summary;
  const window_ = period === "all" ? (summary.since ? t("since {date}", { date: when(summary.since) }) : "") : period === "custom" ? `${custom.from || "…"} – ${custom.to || "…"}` : label.toLowerCase();

  return (
    <div className="@container flex flex-col gap-7">
      <div className="flex flex-col gap-4">
        {filter}
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <div className="grid grid-cols-2 gap-x-8 gap-y-5 rounded-lg bg-card px-4.5 py-4 @max-[380px]:grid-cols-1">
          {/* A dot stays with the words before it when a line ends. */}
          <Total label={t("Total tokens")} figure={tokens(total(totals))}>
            {t("{count} input", { count: tokens(totals.inputTokens) })}
            {totals.cachedInputTokens ? ` ${t("({count} from cache, {percent}%)", { count: tokens(totals.cachedInputTokens), percent: Math.round((totals.cachedInputTokens / Math.max(1, totals.inputTokens)) * 100) })}` : ""}
            {"\u00a0· "}
            {t("{count} output", { count: tokens(totals.outputTokens) })}
            {"\u00a0· "}
            {totals.calls === 1 ? t("1 call") : t("{count} calls", { count: totals.calls })}
          </Total>
          <Total label={t("Total bill")} figure={totals.calls > 0 && totals.unpricedCalls === totals.calls ? "—" : usd(totals.costUsd)}>
            {t("USD at each model's official price")}{window_ ? `\u00a0· ${window_}` : ""}
            {totals.unpricedCalls ? `\u00a0· ${t("{count} calls on unpriced models not included", { count: totals.unpricedCalls })}` : ""}
          </Total>
        </div>
      </div>

      <Section title={t("By model")} end={t("Priced at the rate in force when each call was made")}>
        {summary.models.length === 0 ? (
          <p className={NONE}>{period === "all" ? t("No model calls recorded yet.") : t("No model calls in this period.")}</p>
        ) : (
          <table className={USAGE_TABLE}>
            <thead>
              <tr>
                <th scope="col">{t("Model")}</th>
                <th scope="col" className={WIDE_ONLY}>{t("Calls")}</th>
                <th scope="col" className={WIDE_ONLY}>{t("Input")}</th>
                <th scope="col" className={WIDE_ONLY}>{t("Output")}</th>
                <th scope="col">{t("Tokens")}</th>
                <th scope="col">{t("Cost")}</th>
              </tr>
            </thead>
            <tbody>{summary.models.map((model) => <ModelRow key={`${model.provider}/${model.model}`} model={model} provider={providerName(model.provider)} totals={totals} />)}</tbody>
          </table>
        )}
      </Section>

      <Section title={t("By agent")} end={t("Each call counts toward the model the agent was using at that moment")}>
        {summary.agents.length === 0 ? (
          <p className={NONE}>{period === "all" ? t("No agent has used a model yet.") : t("No agent used a model in this period.")}</p>
        ) : (
          <table className={USAGE_TABLE}>
            <thead>
              <tr>
                <th scope="col">{t("Agent")}</th>
                <th scope="col" className={WIDE_ONLY}>{t("Calls")}</th>
                <th scope="col">{t("Tokens")}</th>
                <th scope="col">{t("Cost")}</th>
              </tr>
            </thead>
            <tbody>{summary.agents.map((agent) => <AgentRow key={agent.agentId} agent={agent} />)}</tbody>
          </table>
        )}
      </Section>
    </div>
  );
}

/** Where a table would stand, when there is nothing to put in it. */
const NONE = "border-t border-border pt-3 text-xs text-muted-foreground";

/** What went to one model, and its share of the whole as a bar under its name. */
function ModelRow(props: { model: ModelUsage; provider: string; totals: UsageTally }) {
  const { model, totals } = props;
  const share = totals.costUsd > 0 ? model.costUsd / totals.costUsd : total(totals) ? total(model) / total(totals) : 0;
  return (
    <tr>
      <td>
        <span className="block text-sm font-medium [overflow-wrap:anywhere]">{model.label}</span>
        <span className="block text-muted-foreground [overflow-wrap:anywhere]">{props.provider} · <code>{model.model}</code></span>
        <span className="block text-muted-foreground">{model.price ?? t("No official price")}</span>
        <span className="mt-1.5 block h-[3px] max-w-60 overflow-hidden rounded-[2px] bg-muted" aria-hidden="true"><span className="block h-full bg-series-1" style={{ width: `${Math.max(share * 100, 1)}%` }} /></span>
      </td>
      <td className={WIDE_ONLY}>{model.calls}</td>
      <td className={WIDE_ONLY} title={model.cachedInputTokens ? t("{count} of these from the cache, billed at its lower rate", { count: tokens(model.cachedInputTokens) }) : undefined}>
        {tokens(model.inputTokens)}
        {model.cachedInputTokens ? <small className="block text-2xs text-muted-foreground">{t("{percent}% cached", { percent: Math.round((model.cachedInputTokens / Math.max(1, model.inputTokens)) * 100) })}</small> : null}
      </td>
      <td className={WIDE_ONLY}>{tokens(model.outputTokens)}</td>
      <td className="font-medium">{tokens(total(model))}</td>
      <Cost tally={model} />
    </tr>
  );
}

/** What one agent used, and which models it went to. */
function AgentRow(props: { agent: AgentUsage }) {
  const { agent } = props;
  return (
    <tr>
      <td>
        <span className="block text-sm font-medium [overflow-wrap:anywhere]">
          {agent.name}
          {agent.exists ? null : <span className="font-normal text-muted-foreground"> · {t("deleted")}</span>}
        </span>
        {agent.models.map((model) => (
          <span key={`${model.provider}/${model.model}`} className="block text-muted-foreground [overflow-wrap:anywhere]" title={`${model.provider} · ${model.model}`}>
            {model.label} · {t("{count} tokens", { count: compact(total(model)) })} · {model.unpricedCalls === model.calls ? t("unpriced") : usd(model.costUsd)}
          </span>
        ))}
      </td>
      <td className={WIDE_ONLY}>{agent.calls}</td>
      <td className="font-medium">{tokens(total(agent))}</td>
      <Cost tally={agent} />
    </tr>
  );
}
