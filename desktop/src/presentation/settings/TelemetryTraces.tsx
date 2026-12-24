import { useQuery } from "@tanstack/react-query";
import { Fragment, useMemo, useState } from "react";
import { desktop } from "../../application/desktop";
import { whenFull } from "../../application/when";
import { t } from "../../domain/i18n";
import type { Attributes, SpanKindName, SpanRecord, TelemetryLog, TraceSummary } from "../../domain/model";
import { Button } from "../ui/base/Button.js";
import { CheckboxField } from "../ui/base/Checkbox.js";
import { classes } from "../ui/base/classes.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { ChevronMark } from "../ui/Icons.js";
import { Section } from "./Parts";
import { formatAgo, formatDuration, formatValue } from "./TelemetryFormat";
import { CHOSEN_LINE, COLUMN_HEADS, Fact, HINT, LINE, LINE_WITHIN, LogRow, Nothing, OPENS, PAGE, ShowMore } from "./TelemetryViews";

/** The columns of the list of traces: what it was, its spans, how long it took beside the others, and when. */
const TRACE_COLUMNS = "grid grid-cols-[minmax(0,1fr)_56px_minmax(88px,22%)_72px] items-center gap-x-4";

export function TraceList(props: { traces: TraceSummary[]; onOpen: (traceId: string) => void }) {
  const [query, setQuery] = useState("");
  const [hideRoutine, setHideRoutine] = useState(true);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const routine = props.traces.filter((trace) => trace.routine).length;
  const shown = props.traces.filter((trace) => {
    if (hideRoutine && trace.routine) return false;
    if (errorsOnly && trace.errorCount === 0) return false;
    if (query && !`${trace.rootName} ${trace.traceId}`.toLowerCase().includes(query.toLowerCase())) return false;
    return true;
  });
  const longest = Math.max(1, ...shown.map((trace) => trace.durationMs));
  const [limit, setLimit] = useState(PAGE);

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Input className="w-auto min-w-50 flex-1" aria-label={t("Filter traces")} placeholder={t("Filter by span name or trace id…")} value={query} onChange={(event) => setQuery(event.target.value)} />
        <CheckboxField className="text-xs" checked={hideRoutine} onCheckedChange={setHideRoutine}>{t("Hide polling ({count})", { count: routine })}</CheckboxField>
        <CheckboxField className="text-xs" checked={errorsOnly} onCheckedChange={setErrorsOnly}>{t("Errors only")}</CheckboxField>
      </div>
      {shown.length === 0 ? (
        <Nothing title={t("No traces yet")}>{t("Send a message to an agent, then come back.")}</Nothing>
      ) : (
        <div className="flex flex-col">
          <div className={classes(LINE, TRACE_COLUMNS, COLUMN_HEADS, "pb-1.5")}>
            <span>{t("Trace")}</span>
            <span className="text-right">{t("Spans")}</span>
            <span className="w-14 text-right">{t("Duration")}</span>
            <span className="text-right">{t("When")}</span>
          </div>
          {shown.slice(0, limit).map((trace) => (
            <button
              key={trace.traceId}
              type="button"
              className={classes(LINE_WITHIN, TRACE_COLUMNS, OPENS, "min-h-8.5 tabular-nums")}
              title={`${trace.rootName}\ntrace ${trace.traceId}`}
              onClick={() => props.onOpen(trace.traceId)}
            >
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="truncate">{trace.rootName}</span>
                {trace.errorCount ? <span className="flex-none text-destructive">{t("{count} failed", { count: trace.errorCount })}</span> : null}
              </span>
              <span className="text-right">{trace.spanCount}</span>
              <span className="flex items-center gap-2">
                {/* The time is what is read, in a column of its own; the bar says how it compares. */}
                <span className="w-14 flex-none text-right whitespace-nowrap">{formatDuration(trace.durationMs)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block h-1.5 rounded-[3px] bg-series-1" style={{ width: `${Math.max(3, (trace.durationMs / longest) * 100)}%` }} />
                </span>
              </span>
              <span className="text-right whitespace-nowrap text-muted-foreground" title={whenFull(trace.startMs)}>{formatAgo(trace.startMs)}</span>
            </button>
          ))}
          <ShowMore left={shown.length - limit} onMore={() => setLimit((current) => current + PAGE)} />
        </div>
      )}
    </>
  );
}

type SpanNode = SpanRecord & { depth: number };

/** Orders spans parent-first (children by start time) and records each one's depth for indenting. */
function flatten(spans: SpanRecord[]): SpanNode[] {
  const ids = new Set(spans.map((span) => span.spanId));
  const children = new Map<string, SpanRecord[]>();
  const roots: SpanRecord[] = [];
  for (const span of spans) {
    if (span.parentSpanId && ids.has(span.parentSpanId)) {
      const list = children.get(span.parentSpanId) ?? [];
      list.push(span);
      children.set(span.parentSpanId, list);
    } else {
      roots.push(span);
    }
  }
  const out: SpanNode[] = [];
  const walk = (span: SpanRecord, depth: number) => {
    out.push({ ...span, depth });
    for (const child of (children.get(span.spanId) ?? []).sort((a, b) => a.startMs - b.startMs)) walk(child, depth + 1);
  };
  for (const root of roots.sort((a, b) => a.startMs - b.startMs)) walk(root, 0);
  return out;
}

/** A line of the waterfall: the span's name on the left, where it sits in time on the right. */
const WATERFALL_ROW = "grid grid-cols-[minmax(200px,38%)_minmax(0,1fr)] items-center gap-x-4";

/** A span's bar by its kind: what came in, what was asked of somewhere else, and work inside the runtime. */
const KIND_BARS: Partial<Record<SpanKindName, string>> = { server: "bg-series-1", client: "bg-series-3" };

export function TraceDetail(props: { traceId: string; live: boolean; onBack: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["telemetry", "trace", props.traceId],
    queryFn: async () => {
      const [spans, logs] = await Promise.all([
        desktop.telemetry.trace(props.traceId),
        desktop.telemetry.logs({ traceId: props.traceId }),
      ]);
      return { spans, logs };
    },
    refetchInterval: props.live ? 3000 : false,
  });
  const spans: SpanRecord[] = query.data?.spans ?? [];
  const logs: TelemetryLog[] = query.data?.logs ?? [];
  const error = query.error instanceof Error ? query.error.message : query.error ? t("Could not load the trace") : "";

  const nodes = useMemo(() => flatten(spans), [spans]);
  const start = Math.min(...spans.map((span) => span.startMs));
  const end = Math.max(...spans.map((span) => span.startMs + span.durationMs));
  const total = Math.max(end - start, 0.001);
  const root = nodes[0];
  const errors = spans.filter((span) => span.status === "error").length;

  return (
    <>
      <div className="flex flex-col items-start gap-2">
        <Button type="button" variant="ghost" size="small" className="-ml-3 pr-2.5 pl-1.5 text-muted-foreground" onClick={props.onBack}><ChevronMark className="rotate-180" />{t("All traces")}</Button>
        <div className="flex w-full flex-wrap items-baseline justify-between gap-x-5 gap-y-0.5">
          <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{root?.name ?? t("Trace")}</h3>
          <code className="text-2xs text-muted-foreground" title={t("Trace id")}>{props.traceId}</code>
          <p className={classes("w-full", HINT)}>
            {formatDuration(total)} · {spans.length === 1 ? t("1 span") : t("{count} spans", { count: spans.length })}{errors ? <> · <span className="text-destructive">{t("{count} failed", { count: errors })}</span></> : null}
            {spans.length ? ` · ${whenFull(start)}` : ""}
          </p>
        </div>
      </div>
      {error ? <Notice tone="bad">{error}</Notice> : null}

      <div className="flex flex-col">
        <div className={classes(LINE, WATERFALL_ROW, "mb-1 pb-1.5")}>
          <span />
          <div className="relative h-4 text-2xs text-muted-foreground tabular-nums [&>span]:absolute [&>span]:top-0 [&>span]:-translate-x-1/2 [&>span]:whitespace-nowrap [&>span:first-child]:translate-x-0 [&>span:last-child]:-translate-x-full">
            {[0, 0.25, 0.5, 0.75, 1].map((step) => (
              <span key={step} style={{ left: `${step * 100}%` }}>{formatDuration(total * step)}</span>
            ))}
          </div>
        </div>
        {nodes.map((span) => {
          const left = ((span.startMs - start) / total) * 100;
          const width = Math.max((span.durationMs / total) * 100, 0.4);
          const selected = open === span.spanId;
          return (
            <Fragment key={span.spanId}>
              <button
                type="button"
                aria-expanded={selected}
                className={classes(WATERFALL_ROW, OPENS, "w-[calc(100%+20px)] text-xs", selected && CHOSEN_LINE)}
                onClick={() => setOpen(selected ? null : span.spanId)}
              >
                <span className="flex min-w-0 items-baseline gap-2" style={{ paddingLeft: span.depth * 14 }}>
                  <span className={classes("truncate", span.status === "error" && "text-destructive")}>{span.name}</span>
                  <span className="flex-none text-2xs text-muted-foreground">{span.kind}</span>
                </span>
                <span className="relative h-7 bg-[linear-gradient(to_right,var(--line)_1px,transparent_1px)] bg-[length:25%_100%]">
                  <span
                    className={classes("absolute top-2 h-3 rounded-[3px]", span.status === "error" ? "bg-destructive" : KIND_BARS[span.kind] ?? "bg-(--series-6)")}
                    style={{ left: `${left}%`, width: `${width}%` }}
                  />
                  <span
                    className={classes("absolute top-1.5 text-2xs leading-4 whitespace-nowrap tabular-nums", left + width > 82 && width > 18 ? "text-background" : "text-muted-foreground")}
                    style={
                      left + width <= 82
                        ? { left: `calc(${left + width}% + 6px)` }
                        : width > 18
                          ? { right: `calc(${100 - left - width}% + 6px)` }
                          : { right: `calc(${100 - left}% + 6px)` }
                    }
                  >
                    {formatDuration(span.durationMs)}
                  </span>
                </span>
              </button>
              {selected ? <SpanDetail span={span} traceStart={start} /> : null}
            </Fragment>
          );
        })}
      </div>

      {logs.length ? (
        <Section title={t("Logs in this trace")}>
          <div className="@container border-t border-border">
            {logs.map((line, index) => <LogRow key={`${line.timeMs}-${index}`} line={line} />)}
          </div>
        </Section>
      ) : null}
    </>
  );
}

/** Everything recorded about one span, under its line. */
function SpanDetail(props: { span: SpanRecord; traceStart: number }) {
  const { span } = props;
  return (
    <div className="my-1.5 flex flex-col gap-4 rounded-lg bg-card px-4 py-3.5">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-4 gap-y-3">
        <Fact label={t("Duration")} value={formatDuration(span.durationMs)} />
        <Fact label={t("Starts at")} value={`+${formatDuration(span.startMs - props.traceStart)}`} />
        <Fact label={t("Kind")} value={span.kind} />
        <Fact label={t("Scope")} value={span.scope} />
        <Fact label={t("Span id")} value={span.spanId} mono />
        <Fact label={t("Status")} value={span.status === "error" ? `error${span.statusMessage ? `: ${span.statusMessage}` : ""}` : span.status} className={span.statusMessage ? "col-span-full" : undefined} />
      </div>
      {Object.keys(span.attributes).length ? <AttributeTable attributes={span.attributes} /> : <p className={HINT}>{t("No attributes.")}</p>}
      {span.events.length ? (
        <div className="flex flex-col gap-2.5 border-t border-border pt-3 text-xs">
          <h4 className="m-0 font-semibold">{t("Events")}</h4>
          {span.events.map((event, index) => (
            <div key={`${event.name}-${index}`} className="flex flex-col gap-1">
              <div className="flex items-baseline gap-2">
                <span className={classes("font-medium", event.name === "exception" && "text-destructive")}>{event.name}</span>
                <span className={HINT}>+{formatDuration(event.timeMs - props.traceStart)}</span>
              </div>
              {event.attributes["exception.message"] ? <p className="[overflow-wrap:anywhere]">{formatValue(event.attributes["exception.message"])}</p> : null}
              {event.attributes["exception.stacktrace"] ? (
                <details>
                  <summary>{t("Stack trace")}</summary>
                  <pre className="mt-1.5 max-h-55 overflow-auto rounded-md bg-muted px-3 py-2 text-2xs">{formatValue(event.attributes["exception.stacktrace"])}</pre>
                </details>
              ) : null}
              {Object.keys(event.attributes).some((key) => !key.startsWith("exception.")) ? (
                <AttributeTable
                  attributes={Object.fromEntries(Object.entries(event.attributes).filter(([key]) => !key.startsWith("exception.")))}
                />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Attributes by name, each on its own line. */
function AttributeTable(props: { attributes: Attributes }) {
  const rows = Object.entries(props.attributes).sort(([a], [b]) => a.localeCompare(b));
  return (
    <dl className="m-0 text-xs">
      {rows.map(([key, value]) => (
        <div key={key} className="grid grid-cols-[minmax(150px,34%)_minmax(0,1fr)] gap-x-4 border-t border-border py-1.5">
          <dt className="font-mono text-muted-foreground [overflow-wrap:anywhere]">{key}</dt>
          <dd className="m-0 font-mono [overflow-wrap:anywhere]">{formatValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
