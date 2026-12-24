import { useState, type CSSProperties } from "react";
import { Choice } from "../ui/base/Field.js";
import { classes } from "../ui/base/classes.js";
import { t } from "../../domain/i18n.js";
import { comparisonText, lineageOrder, scoreCell, scoreText, type Comparison, type ExperimentRun, type FrozenVersion, type ModelNode, type RunSummary } from "../../domain/research.js";

/** One bar: a model in a run, and whether it measured the same way as the first bar. */
interface Bar {
  key: string;
  label: string;
  version: number;
  mean: number | null;
  count: number;
  errors: number;
  comparison: Comparison | null;
}

/**
 * Each model's mean score, in the order the runs happened. Only what measured like the newest run shares the axis: anything else
 * is listed under it with what differs, so a difference in method never reads as a difference in the model.
 */
export function ScoreChart(props: { projectId: string; runs: ExperimentRun[]; versions: FrozenVersion[]; models: ModelNode[]; summaries: RunSummary[]; comparisons: Record<string, Comparison> }) {
  const { versions, models, summaries, comparisons } = props;
  const [scorer, setScorer] = useState<string | null>(null);

  const scorers = [...new Set(summaries.flatMap((summary) => summary.models.flatMap((model) => Object.keys(model.scores))))];
  const chosen = scorer && scorers.includes(scorer) ? scorer : scorers[0];
  if (!chosen) return null;

  const order = new Map(lineageOrder(models).map((item, position) => [item.model.id, position]));
  const changedInputs = (runId: string) => props.runs.find((run) => run.id === runId)?.inputsChanged ?? [];
  const bars: Bar[] = summaries.flatMap((summary) =>
    [...summary.models].sort((left, right) => (order.get(left.modelId ?? "") ?? Infinity) - (order.get(right.modelId ?? "") ?? Infinity)).map((model) => {
      const node = models.find((item) => item.id === model.modelId);
      return {
        key: `${summary.runId}:${model.modelId ?? ""}`,
        // An imported score says so beside its name, so it is never read as one the app measured.
        label: props.runs.find((run) => run.id === summary.runId)?.imported ? t("{name} (imported)", { name: node?.name ?? node?.source ?? model.modelId ?? t("This run") }) : (node?.name ?? node?.source ?? model.modelId ?? t("This run")),
        version: versions.find((version) => version.id === summary.versionId)?.number ?? 0,
        mean: model.scores[chosen]?.mean ?? null,
        count: model.scores[chosen]?.count ?? 0,
        errors: Object.values(model.errors).reduce((sum, count) => sum + count, 0),
        // The newest run's version is what the rest are compared with, whatever it states. A run whose inputs changed
        // while it ran stands apart: it no longer measured what its version froze.
        comparison: changedInputs(summary.runId).length
          ? { result: "not_comparable" as const, differs: [t("inputs, changed during the run ({paths})", { paths: changedInputs(summary.runId).join(", ") })], missing: [] }
          : summary.versionId === summaries.at(-1)?.versionId ? { result: "comparable" as const, differs: [], missing: [] } : (comparisons[summary.versionId] ?? null),
      };
    }),
  );
  const shared = bars.filter((bar) => bar.comparison?.result === "comparable");
  const apart = bars.filter((bar) => bar.comparison?.result !== "comparable");
  const scores = shared.map((bar) => bar.mean ?? 0);
  const lowest = Math.min(0, ...scores);
  const span = Math.max(0, ...scores) - lowest || 1;
  // Where versions have several models each, a little room says where one ends and the next begins.
  const several = new Set(shared.map((bar) => bar.version)).size < shared.length;
  const begins = (index: number) => several && index > 0 && shared[index - 1].version !== shared[index].version;

  return (
    <figure className="m-0 rounded-lg bg-card px-4 pt-3.5 pb-4" data-tour="experiments-score" aria-label={t("Mean {scorer} of each model", { scorer: chosen })}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <figcaption>
          <h2 className="text-sm font-semibold">{t("Mean score")}</h2>
          <p className="text-xs text-muted-foreground">{t("{scorer}, measured the same way as the newest run", { scorer: chosen })}</p>
        </figcaption>
        {scorers.length > 1 ? (
          <Choice ariaLabel={t("Scorer")} triggerClassName="w-auto min-w-36" value={chosen} options={scorers.map((name) => ({ value: name, label: name }))} onChange={setScorer} />
        ) : null}
      </div>
      {shared.map((bar, index) => (
        <div
          key={bar.key}
          className={classes("grid min-h-7 grid-cols-[minmax(90px,220px)_minmax(60px,1fr)_64px_var(--counts)] items-center gap-3 text-xs", begins(index) && "mt-2.5")}
          style={{ "--counts": shared.some((item) => item.errors) ? "124px" : "72px" } as CSSProperties}
          title={t("{label}, v{version}: {score} from {count} samples", { label: bar.label, version: bar.version, score: scoreText(bar.mean), count: bar.count })}
        >
          <span className="truncate">
            {bar.label} <span className="text-muted-foreground">v{bar.version}</span>
          </span>
          <span className="relative self-stretch">
            {/* Zero is one line down the whole chart; a score below it goes the other way. */}
            <span className={classes("absolute bottom-0 w-px bg-input", begins(index) ? "-top-2.5" : "top-0")} style={{ left: `${(-lowest / span) * 100}%` }} />
            <span
              className={classes("absolute top-1/2 h-2.5 -translate-y-1/2 bg-series-1", (bar.mean ?? 0) < 0 ? "rounded-l-[4px]" : "rounded-r-[4px]")}
              style={{ left: `${((Math.min(0, bar.mean ?? 0) - lowest) / span) * 100}%`, width: `${(Math.abs(bar.mean ?? 0) / span) * 100}%` }}
            />
          </span>
          <button
            type="button"
            className="cursor-pointer text-right font-medium tabular-nums hover:underline disabled:cursor-default disabled:no-underline"
            title={t("Copy full value") + " · " + bar.mean}
            disabled={bar.mean === null}
            onClick={() => void navigator.clipboard.writeText(String(bar.mean))}
          >
            {scoreCell(bar.mean)}
          </button>
          <span className="text-right text-muted-foreground tabular-nums">
            n = {bar.count}
            {bar.errors ? `, ${t("{count} errors", { count: bar.errors })}` : ""}
          </span>
        </div>
      ))}
      {apart.length ? (
        <div className="mt-3 border-t border-border pt-3 text-xs">
          <div className="text-wait">{t("Not on this chart, because they were not measured the same way:")}</div>
          {apart.map((bar) => (
            <div key={bar.key} className="mt-0.5 text-muted-foreground">
              {[`${bar.label} v${bar.version}`, scoreText(bar.mean), bar.comparison ? comparisonText(bar.comparison) : ""].filter(Boolean).join(" · ")}
            </div>
          ))}
        </div>
      ) : null}
    </figure>
  );
}
