import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { scoreText } from "../../domain/research.js";
import { axisTicks, TrainingSeries } from "../../domain/training-series.js";
import { Button } from "../ui/base/Button.js";
import { Choice } from "../ui/base/Field.js";
import { messageOf } from "../ui/Parts.js";

/** How often a running run's new metrics are read. */
const FOLLOW_MS = 3000;
/**
 * Training events are plotted by their own step, never averaged as evaluation samples. While the run is still going
 * the curve follows it, reading what the program wrote after the last whole line already read, and once more as it ends.
 */
export function TrainingMetrics(props: { projectId: string; runId: string; live: boolean; notify: (text: string) => void }) {
  const { projectId, runId, live, notify } = props;
  const series = useMemo(() => new TrainingSeries(), [projectId, runId]);
  const [metric, setMetric] = useState("");
  /** The step under the pointer, while it is over the plot. */
  const [pointed, point] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [, redraw] = useState(0);
  const followed = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, [series]);

  const read = useCallback(async (mode: "page" | "live" | "finish") => {
    if (mode !== "live") setBusy(true);
    const count = series.count;
    const next = series.next;
    try {
      await series.read((cursor) => desktop.research.metrics(projectId, runId, cursor), mode, () => active.current);
    } catch (error) {
      if (active.current) notify(messageOf(error));
    } finally {
      if (active.current && (count !== series.count || next !== series.next)) redraw((version) => version + 1);
      if (active.current && mode !== "live") setBusy(false);
    }
  }, [projectId, runId, notify, series]);

  useEffect(() => {
    if (!live) {
      void read(followed.current ? "finish" : "page");
      followed.current = false;
      return;
    }
    followed.current = true;
    void read("live");
    const timer = setInterval(() => void read("live"), FOLLOW_MS);
    return () => clearInterval(timer);
  }, [live, read]);

  const names = [...series.metrics.keys()];
  const chosen = names.includes(metric) ? metric : names[0];
  const curve = series.metrics.get(chosen);
  const { next, count } = series;
  if (!curve) {
    if (!live) return null;
    return (
      <section className="rounded-lg bg-card px-4 py-3.5">
        <h2 className="text-sm font-semibold">{t("Training metrics")}</h2>
        <p className="text-xs text-muted-foreground">{t("Waiting for the run's first training metrics…")}</p>
      </section>
    );
  }
  const { minimum, maximum, first, last } = curve;
  const values = axisTicks(minimum, maximum);
  const steps = axisTicks(first, last, 5).filter((step) => step >= first && step <= last);
  // Where a step and a value stand in the plot, in percent from its top left corner.
  const across = (step: number) => ((step - first) / (last - first || 1)) * 100;
  const down = (value: number) => ((values.at(-1)! - value) / (values.at(-1)! - values[0])) * 100;
  const points = curve.points();
  const path = points.map((point, index) => `${index ? "L" : "M"}${across(point.step)} ${down(point.value)}`).join("");
  // What is read out: the point nearest the pointer, or else where the curve has got to.
  const shown = pointed === null ? points[points.length - 1] : points.reduce((near, point) => (Math.abs(point.step - pointed) < Math.abs(near.step - pointed) ? point : near));
  const place = { left: `${across(shown.step)}%`, top: `${down(shown.value)}%` };
  return (
    <section className="rounded-lg bg-card px-4 pt-3.5 pb-4">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div>
          <h2 className="text-sm font-semibold">{t("Training metrics")}</h2>
          <p className="text-xs text-muted-foreground tabular-nums">
            {t("Training step")} {shown.step.toLocaleString()} · <strong className="font-semibold text-foreground">{scoreText(shown.value)}</strong>
          </p>
        </div>
        <Choice ariaLabel={t("Metric")} triggerClassName="w-auto min-w-36" value={chosen} options={names.map((value) => ({ value, label: value }))} onChange={setMetric} />
      </div>
      <figure className="m-0">
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 pr-4 text-2xs text-muted-foreground tabular-nums">
          <div className="flex h-44 flex-col-reverse justify-between text-right">
            {values.map((value) => <span key={value} className="flex h-0 items-center justify-end whitespace-nowrap">{axisLabel(value)}</span>)}
          </div>
          <div
            className="relative h-44"
            onPointerMove={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              point(first + ((event.clientX - box.left) / box.width) * (last - first));
            }}
            onPointerLeave={() => point(null)}
          >
            {values.map((value) => <span key={value} className="absolute inset-x-0 h-px bg-border" style={{ top: `${down(value)}%` }} />)}
            {pointed === null ? null : <span className="absolute inset-y-0 w-px bg-input" style={{ left: place.left }} />}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" role="img" aria-label={t("{metric} by training step, {first} to {last}", { metric: chosen, first, last })}>
              <path d={path} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
            <span className="absolute -mt-1 -ml-1 size-2 rounded-full bg-series-1 ring-2 ring-(--card-solid)" style={place} />
          </div>
          <span />
          <div className="relative mt-2 h-4">
            {steps.map((step) => <span key={step} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${across(step)}%` }}>{axisLabel(step)}</span>)}
          </div>
        </div>
        <figcaption className="mt-2 text-xs text-muted-foreground">
          {next !== null
            ? t("{metric}, in its source units. {count} events loaded; more available. Missing metrics are omitted; events keep source order.", { metric: chosen, count })
            : t("{metric}, in its source units. {count} events loaded. Missing metrics are omitted; events keep source order.", { metric: chosen, count })}
          {live ? ` ${t("The run is still going: new metrics appear as it writes them.")}` : ""}
        </figcaption>
      </figure>
      {next !== null && !live ? (
        <Button variant="outline" size="small" className="mt-3" disabled={busy} onClick={() => void read("page")}>
          {t("Load more metrics")}
        </Button>
      ) : null}
    </section>
  );
}

/** A round number of an axis, in as many digits as it has. */
function axisLabel(value: number): string {
  return value.toLocaleString(undefined, { maximumSignificantDigits: 6 });
}
