import { useState } from "react";
import type { AnalysisPlan } from "../../domain/audit.js";
import type { FrozenVersion } from "../../domain/research.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { Input } from "../ui/base/Input.js";

/** Changed assumptions belong to a new version. Previously measured plans remain visible. */
export function Design({
  original,
  versions,
  save,
  measured,
}: {
  original?: AnalysisPlan;
  versions: FrozenVersion[];
  save: (plan: AnalysisPlan) => Promise<void>;
  measured: boolean;
}) {
  const supported =
    original?.method === "paired-mean-python-choices" &&
    Array.isArray(original.quantiles) &&
    [original.score, original.direction, original.stop].every((x) => typeof x === "string");
  const [plan, set] = useState<AnalysisPlan>(
    supported
      ? original
      : {
          method: "paired-mean-python-choices",
          unit: "pair",
          score: "delta",
          count: 200,
          direction: "positive",
          stop: "fixed sample count",
          seed: 20261221,
          resamples: 10000,
          quantiles: [0.025, 0.975],
        },
  );
  const [reason, explain] = useState("");
  const numbers = [plan.seed, plan.count, plan.resamples];
  const valid =
    plan.method === "paired-mean-python-choices" &&
    numbers.every((n) => Number.isSafeInteger(n) && n >= 0) &&
    plan.count >= 2 &&
    plan.resamples >= 100 &&
    plan.resamples <= 100000 &&
    plan.resamples * plan.count <= 20000000 &&
    plan.quantiles[0] > 0 &&
    plan.quantiles[1] < 1 &&
    plan.quantiles[0] < plan.quantiles[1] &&
    plan.score.trim() &&
    plan.stop.trim() &&
    plan.direction.trim() &&
    (!measured || reason.trim());
  return (
    <details className="my-3 rounded-md border border-border p-3 text-sm">
      <summary>
        {t("Analysis plan")} ·{" "}
        {supported ? [original.score, original.direction, "n=" + original.count, original.stop].join(" · ") : t("No declared analysis")}
      </summary>
      {original && !supported && (
        <p>
          {t("Analysis not checked")} · {JSON.stringify(original)}
        </p>
      )}
      <p>{t("Paired mean · one score per pair · Python Random.choices · linear percentile interval")}</p>
      <div className="grid gap-2 sm:grid-cols-3">
        {(["score", "direction", "count", "stop", "seed", "resamples"] as const).map((k) => (
          <label key={k}>
            {
              {
                score: t("Score field"),
                direction: t("Expected direction"),
                count: t("Pair count"),
                stop: t("Stop rule"),
                seed: t("Bootstrap seed"),
                resamples: t("Bootstrap draws"),
              }[k]
            }
            <Input
              type={typeof plan[k] === "number" ? "number" : "text"}
              value={plan[k]}
              onChange={(e) => set({ ...plan, [k]: e.target.type === "number" ? Number(e.target.value) : e.target.value })}
            />
          </label>
        ))}
        {[0, 1].map((i) => (
          <label key={i}>
            {i ? t("Upper quantile") : t("Lower quantile")}
            <Input
              type="number"
              step="0.001"
              value={plan.quantiles[i]}
              onChange={(e) => set({ ...plan, quantiles: plan.quantiles.map((p, k) => (k === i ? Number(e.target.value) : p)) })}
            />
          </label>
        ))}
        <label>
          {t("Reason for change")}
          <Input value={reason} onChange={(e) => explain(e.target.value)} />
        </label>
      </div>
      <Button disabled={!valid} onClick={() => void save({ ...plan, reason })}>
        {t("Save for next version")}
      </Button>
      {versions.map((v) => (
        <p key={v.id}>
          v{v.number} · {v.createdAt} · {JSON.stringify(v.evaluation?.analysis ?? t("No declared analysis"))}
        </p>
      ))}
      <p>
        {t("Next version")} · {JSON.stringify({ ...plan, reason })}
      </p>
    </details>
  );
}
