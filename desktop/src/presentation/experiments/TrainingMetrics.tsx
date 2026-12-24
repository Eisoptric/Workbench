import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { TrainingSeries } from "../../domain/training-series.js";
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
    return <section className="my-3 rounded-lg bg-panel p-3">
      <h2 className="mb-2 text-sm font-semibold">{t("Training metrics")}</h2>
      <p className="m-0 text-sm text-muted-foreground">{t("Waiting for the run's first training metrics…")}</p>
    </section>;
  }
  const { minimum, maximum, first, last } = curve;
  const path = curve.points().map((point, index) => `${index ? "L" : "M"}${48 + (point.step - first) / (last - first || 1) * 580},${142 - (point.value - minimum) / (maximum - minimum || 1) * 115}`).join(" ");
  return <section className="my-3 rounded-lg bg-panel p-3">
    <h2 className="mb-2 text-sm font-semibold">{t("Training metrics")}</h2>
    <Choice label={t("Metric")} value={chosen} options={names.map((value) => ({ value, label: value }))} onChange={setMetric} />
    <figure className="m-0 mt-2"><svg viewBox="0 0 660 180" className="w-full" role="img" aria-label={t("{metric} by training step, {first} to {last}", { metric: chosen, first, last })}>
      <path d="M48 22V142H628" fill="none" stroke="var(--line-strong)" />
      <path d={path} fill="none" stroke="var(--series-1)" strokeWidth="2" />
      <text x="3" y="30" fill="var(--muted)" fontSize="10">{maximum.toPrecision(4)}</text><text x="3" y="142" fill="var(--muted)" fontSize="10">{minimum.toPrecision(4)}</text>
      <text x="48" y="160" fill="var(--muted)" fontSize="10">{first}</text><text x="610" y="160" fill="var(--muted)" fontSize="10">{last}</text><text x="310" y="176" fill="var(--muted)" fontSize="11">{t("Training step")}</text>
    </svg><figcaption className="text-xs text-muted-foreground">{next !== null ? t("{metric}, in its source units. {count} events loaded; more available. Missing metrics are omitted; events keep source order.", { metric: chosen, count }) : t("{metric}, in its source units. {count} events loaded. Missing metrics are omitted; events keep source order.", { metric: chosen, count })}{live ? ` ${t("The run is still going: new metrics appear as it writes them.")}` : ""}</figcaption></figure>
    {next !== null && !live ? <Button variant="outline" disabled={busy} onClick={() => void read("page")}>{t("Load more metrics")}</Button> : null}
  </section>;
}
