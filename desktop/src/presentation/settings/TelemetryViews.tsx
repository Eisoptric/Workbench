import { useState, type ReactNode } from "react";
import type { NetworkView } from "../../application/telemetry";
import { whenFull, whenTime } from "../../application/when";
import { t } from "../../domain/i18n";
import type { Attributes, MetricPoint, MetricView, TelemetryLog } from "../../domain/model";
import { Button } from "../ui/base/Button.js";
import { CHOSEN_ROW, classes } from "../ui/base/classes.js";
import { Choice } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Section, TABLE } from "./Parts";
import { formatClock, formatNumber, formatUnit, formatValue, shortId } from "./TelemetryFormat";

const SEVERITY_FLOORS: { label: string; value: number }[] = [
  { label: t("All levels"), value: 0 },
  { label: t("Info and up"), value: 9 },
  { label: t("Warnings and up"), value: 13 },
  { label: t("Errors"), value: 17 },
];

export const HINT = "text-xs text-muted-foreground";
/** A line of any list here: a hairline under it, on the page itself. */
export const LINE = "border-b border-border text-xs";
/** The headings over a list's columns. */
export const COLUMN_HEADS = "font-medium text-muted-foreground";
/** A line that opens something: its ground reaches a little past its words, which keep the page's edge. */
export const OPENS = "-mx-2.5 cursor-pointer rounded-sm px-2.5 text-left hover:bg-muted";
/** The one that is open. */
export const CHOSEN_LINE = classes(CHOSEN_ROW, "hover:bg-selected");
/** The hairline under a line that opens something, no wider than its words. */
export const LINE_WITHIN = "relative text-xs after:absolute after:inset-x-2.5 after:bottom-0 after:border-b after:border-border";

/** What a list shows when there is nothing in it yet, and what to do about it. */
export function Nothing(props: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-t border-border py-6">
      <strong>{props.title}</strong>
      <p className={HINT}>{props.children}</p>
    </div>
  );
}

export const PAGE = 25;

export function ShowMore(props: { left: number; onMore: () => void }) {
  if (props.left <= 0) return null;
  return (
    <Button type="button" variant="outline" size="small" className="mt-4 self-center" onClick={props.onMore}>
      {t("Show {count} more ({left} left)", { count: Math.min(PAGE, props.left), left: props.left })}
    </Button>
  );
}

export function Fact(props: { label: string; value: string; mono?: boolean; className?: string }) {
  return (
    <div className={classes("flex min-w-0 flex-col gap-0.5", props.className)}>
      <span className="text-2xs text-muted-foreground">{props.label}</span>
      {props.mono ? <code className="text-xs [overflow-wrap:anywhere]">{props.value}</code> : <span className="text-xs [overflow-wrap:anywhere]">{props.value}</span>}
    </div>
  );
}

const GROUPS: { prefix: string; title: string }[] = [
  { prefix: "gen_ai.", title: "LLM" },
  { prefix: "workbench.agent", title: t("Agents") },
  { prefix: "workbench.tool", title: t("Tools") },
  { prefix: "eisoptric.mcp", title: "MCP" },
  { prefix: "http.", title: "HTTP" },
  { prefix: "", title: t("Runtime") },
];

export function Metrics(props: { metrics: MetricView[] }) {
  if (props.metrics.length === 0) {
    return (
      <Nothing title={t("No metrics recorded yet")}>{t("Metrics appear once the runtime has handled requests or runs.")}</Nothing>
    );
  }
  const used = new Set<string>();
  const sections = GROUPS.map((group) => {
    const items = props.metrics.filter((metric) => !used.has(metric.name) && metric.name.startsWith(group.prefix));
    for (const item of items) used.add(item.name);
    return { ...group, items };
  }).filter((group) => group.items.length);

  return sections.map((section) => (
    <Section key={section.title} title={section.title}>
      <div className="flex flex-col gap-6 border-t border-border pt-3">
        {section.items.map((metric) => <Metric key={metric.name} metric={metric} />)}
      </div>
    </Section>
  ));
}

/** One metric: its name, its kind and unit, what it comes to, and a line for each thing it was measured on. */
function Metric(props: { metric: MetricView }) {
  const { metric } = props;
  const total = metric.type === "histogram"
    ? metric.points.reduce((sum, point) => sum + (point.histogram?.count ?? 0), 0)
    : metric.type === "sum"
      ? metric.points.reduce((sum, point) => sum + (point.value ?? 0), 0)
      : null;
  const kind = metric.type === "sum" ? (metric.monotonic ? t("counter") : t("up-down")) : metric.type === "histogram" ? t("Histogram") : metric.type === "gauge" ? t("Gauge") : metric.type;
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-5">
        <code className="text-xs font-semibold [overflow-wrap:anywhere]">{metric.name}</code>
        {total !== null ? (
          <span className="text-xs font-medium tabular-nums">
            {metric.type === "histogram" ? t("{count} recorded", { count: formatNumber(total) }) : formatUnit(total, metric.unit)}
          </span>
        ) : null}
      </div>
      <p className={HINT}>
        {metric.description ? `${metric.description} ` : ""}{kind}{metric.unit ? <> · <code>{metric.unit}</code></> : null}
      </p>
      <div className="mt-2 border-t border-border">
        {metric.type === "histogram" ? (
          <div className={classes(LINE, HISTOGRAM_COLUMNS, COLUMN_HEADS, "py-1.5")}>
            <span className="text-right">{t("Count")}</span>
            <span className="text-right">{t("Avg")}</span>
            <span className="text-right">{t("Min / Max")}</span>
            <span>{t("Distribution")}</span>
          </div>
        ) : null}
        {metric.points.map((point, index) => (
          <MetricRow key={index} point={point} metric={metric} />
        ))}
      </div>
    </div>
  );
}

/** A histogram's columns: how many, the mean, the ends, and the shape. */
const HISTOGRAM_COLUMNS = "grid grid-cols-[72px_88px_150px_minmax(80px,1fr)] items-center gap-x-6 gap-y-0.5 tabular-nums";

/** What a figure was measured on: each attribute's last word and its value. */
function Labels(props: { attributes: Attributes }) {
  const entries = Object.entries(props.attributes);
  if (!entries.length) return <span className={HINT}>{t("(no attributes)")}</span>;
  return (
    <span className="flex min-w-0 flex-wrap gap-x-3 font-mono text-2xs">
      {entries.map(([key, value]) => (
        <span key={key} className="[overflow-wrap:anywhere]" title={key}>
          <span className="text-muted-foreground">{key.split(".").pop()}</span> {formatValue(value)}
        </span>
      ))}
    </span>
  );
}

function MetricRow(props: { point: MetricPoint; metric: MetricView }) {
  const { point, metric } = props;
  if (point.histogram) {
    const { count, sum, min, max, counts } = point.histogram;
    const peak = Math.max(1, ...counts);
    return (
      <div className={classes(LINE, HISTOGRAM_COLUMNS, "py-2 *:first:col-span-full")}>
        <Labels attributes={point.attributes} />
        <span className="text-right font-medium">{formatNumber(count)}</span>
        <span className="text-right">{count ? formatUnit(sum / count, metric.unit) : "—"}</span>
        <span className="text-right text-muted-foreground">
          {min !== undefined ? formatUnit(min, metric.unit) : "—"} / {max !== undefined ? formatUnit(max, metric.unit) : "—"}
        </span>
        <span className="flex h-5 items-end gap-px *:min-w-0.5 *:flex-1 *:rounded-t-[1px] *:bg-series-1" title={t("Bucket counts, low to high")}>
          {counts.map((value, index) => (
            <span key={index} style={{ height: `${value ? Math.max(12, (value / peak) * 100) : 0}%` }} />
          ))}
        </span>
      </div>
    );
  }
  return (
    <div className={classes(LINE, "flex items-baseline justify-between gap-4 py-2 tabular-nums")}>
      <Labels attributes={point.attributes} />
      <span className="flex-none font-medium">{formatUnit(point.value ?? 0, metric.unit)}</span>
    </div>
  );
}

/* ─── Logs ─── */

export function Logs(props: { logs: TelemetryLog[]; onOpenTrace: (traceId: string) => void }) {
  const [limit, setLimit] = useState(PAGE);
  const [floor, setFloor] = useState(0);
  const [query, setQuery] = useState("");
  const shown = props.logs
    .filter((line) => line.severityNumber >= floor)
    .filter((line) => !query || line.body.toLowerCase().includes(query.toLowerCase()))
    .slice()
    .reverse();
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="w-auto min-w-50 flex-1" aria-label={t("Search log messages")} placeholder={t("Search log messages…")} value={query} onChange={(event) => setQuery(event.target.value)} />
        <Choice className="w-40" ariaLabel={t("Minimum severity")} value={String(floor)} options={SEVERITY_FLOORS.map((item) => ({ value: String(item.value), label: item.label }))} onChange={(next) => setFloor(Number(next))} />
      </div>
      {shown.length === 0 ? (
        <Nothing title={t("No log records")}>{t("Runtime log lines show up here as OpenTelemetry log records.")}</Nothing>
      ) : (
        <div className="@container flex flex-col border-t border-border">
          {shown.slice(0, limit).map((line, index) => (
            <LogRow key={`${line.timeMs}-${index}`} line={line} onOpenTrace={props.onOpenTrace} />
          ))}
          <ShowMore left={shown.length - limit} onMore={() => setLimit((current) => current + PAGE)} />
        </div>
      )}
    </>
  );
}

/** How loud a log record is, as the color of its word: nothing is colored until something is wrong. */
function severityColor(severity: number): string {
  if (severity >= 17) return "font-medium text-destructive";
  if (severity >= 13) return "font-medium text-wait";
  return "text-muted-foreground";
}

export function LogRow(props: { line: TelemetryLog; onOpenTrace?: (traceId: string) => void }) {
  const { line } = props;
  const service = line.attributes["workbench.service"];
  return (
    <div className={classes(LINE, "grid grid-cols-[84px_40px_76px_minmax(0,1fr)_auto] items-baseline gap-x-3 py-1.75 @max-[600px]:grid-cols-[84px_40px_minmax(0,1fr)_auto]")}>
      <span className="font-mono text-2xs text-muted-foreground">{formatClock(line.timeMs)}</span>
      <span className={classes("text-2xs", severityColor(line.severityNumber))}>{line.severity}</span>
      {/* Where it came from has a column of its own, and stands before the words where there is no room for one. */}
      <span className="truncate text-muted-foreground @max-[600px]:hidden">{service ? formatValue(service) : null}</span>
      <span className="[overflow-wrap:anywhere]">{service ? <span className="mr-1.5 hidden text-muted-foreground @max-[600px]:inline">{formatValue(service)}</span> : null}{line.body}</span>
      {line.traceId && props.onOpenTrace ? (
        <button type="button" className="cursor-pointer text-primary hover:underline" onClick={() => props.onOpenTrace?.(line.traceId!)} title={line.traceId}>
          {t("trace {id}", { id: shortId(line.traceId) })}
        </button>
      ) : <span />}
    </div>
  );
}

/**
 * Every host the runtime has sent a request to since it started, and the latest requests: the model providers and
 * tools you use, and nothing else. The same records are appended to network.log for `tail -f` or your own tools.
 */
export function Network(props: { view: NetworkView | null }) {
  const view = props.view;
  if (!view) return <p className={HINT}>{t("Loading…")}</p>;
  const remote = view.hosts.filter((host) => !host.local);
  return (
    <>
      <p className={classes(HINT, "max-w-[38rem] text-pretty")}>
        {t("Every HTTP(S) request the app's runtime has sent since {time}: hosts and paths only, never query strings or bodies. Claude Code, Codex and git run as their own programs and are not listed here; watch them with your system's firewall or network monitor.", { time: whenFull(view.since) })}
        {view.file ? <> {t("Also written to:")} <code className="[overflow-wrap:anywhere]">{view.file}</code></> : null}
      </p>
      <Section
        title={remote.length === 1 ? t("1 outside host") : t("{count} outside hosts", { count: remote.length })}
        end={t("{count} on this computer", { count: view.hosts.length - remote.length })}
      >
        {view.hosts.length === 0 ? <p className={classes(HINT, "border-t border-border pt-3")}>{t("No requests yet.")}</p> : (
          <table className={TABLE}>
            <thead>
              <tr><th scope="col">{t("Host")}</th><th scope="col">{t("Where")}</th><th scope="col" className={NUMBER}>{t("Requests")}</th><th scope="col">{t("Methods")}</th><th scope="col" className={NUMBER}>{t("Last")}</th></tr>
            </thead>
            <tbody>
              {view.hosts.map((host) => (
                <tr key={host.host}>
                  <td><code className="break-all">{host.host}</code></td>
                  <td>{host.local ? t("this computer") : t("internet")}</td>
                  <td className={NUMBER}>{host.requests}</td>
                  <td>{host.methods.join(", ")}</td>
                  <td className={classes(NUMBER, "whitespace-nowrap")} title={whenFull(host.last)}>{whenTime(host.last)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      {view.recent.length ? (
        <Section title={t("Latest requests")}>
          <table className={classes(TABLE, "border-t border-border")}>
            <tbody>
              {view.recent.slice(0, 100).map((entry, index) => (
                <tr key={`${entry.at}-${index}`}>
                  <td className="w-24 whitespace-nowrap text-muted-foreground" title={whenFull(entry.at)}>{whenTime(entry.at)}</td>
                  <td className="w-16">{entry.method}</td>
                  <td><code className="break-all">{entry.host}{entry.path}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : null}
    </>
  );
}

/** A column of figures or times, on its right edge. */
const NUMBER = "text-right!";
