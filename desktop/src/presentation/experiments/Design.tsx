import { useState } from "react";
import type { AnalysisPlan } from "../../domain/audit.js";
import type { FrozenVersion } from "../../domain/research.js";
import { t } from "../../domain/i18n.js";
import { when, whenFull } from "../../application/when.js";
import { Button } from "../ui/base/Button.js";
import { Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";

/** Small quiet text. */
const MUTED = "text-xs text-muted-foreground";

/** Whether a stated plan is of the one kind this app can check. */
function checkable(plan: AnalysisPlan | undefined): plan is AnalysisPlan {
  return (
    plan?.method === "paired-mean-python-choices" && Array.isArray(plan.quantiles) && [plan.score, plan.direction, plan.stop].every((x) => typeof x === "string")
  );
}

/** A plan in one line, with everything it states. One of another kind is shown as it was written. */
function planText(plan: AnalysisPlan | undefined): string {
  if (!plan) return t("No declared analysis");
  // Only pairs are checked, so a plan about another unit says so itself.
  if (!checkable(plan) || plan.unit !== "pair") return JSON.stringify(plan);
  return [
    plan.score,
    plan.direction,
    `n=${plan.count}`,
    plan.stop,
    `${t("Bootstrap seed")} ${plan.seed}`,
    `${t("Bootstrap draws")} ${plan.resamples}`,
    plan.quantiles.join("–"),
    plan.reason,
  ]
    .filter(Boolean)
    .join(" · ");
}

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
  const supported = checkable(original);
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
    <details>
      <summary>
        {t("Analysis plan")}
        <small>{supported ? [original.score, original.direction, "n=" + original.count, original.stop].join(" · ") : t("No declared analysis")}</small>
      </summary>
      {original && !supported && (
        <p className={MUTED}>
          {t("Analysis not checked")} · {JSON.stringify(original)}
        </p>
      )}
      <p className={MUTED}>{t("Paired mean · one score per pair · Python Random.choices · linear percentile interval")}</p>
      <div className="mt-3 grid max-w-[46rem] grid-cols-[repeat(auto-fill,minmax(200px,1fr))] items-end gap-3">
        {(["score", "direction", "count", "stop", "seed", "resamples"] as const).map((k) => (
          <Field
            key={k}
            label={
              {
                score: t("Score field"),
                direction: t("Expected direction"),
                count: t("Pair count"),
                stop: t("Stop rule"),
                seed: t("Bootstrap seed"),
                resamples: t("Bootstrap draws"),
              }[k]
            }
          >
            <Input
              type={typeof plan[k] === "number" ? "number" : "text"}
              value={plan[k]}
              onChange={(e) => set({ ...plan, [k]: e.target.type === "number" ? Number(e.target.value) : e.target.value })}
            />
          </Field>
        ))}
        {[0, 1].map((i) => (
          <Field key={i} label={i ? t("Upper quantile") : t("Lower quantile")}>
            <Input
              type="number"
              step="0.001"
              value={plan.quantiles[i]}
              onChange={(e) => set({ ...plan, quantiles: plan.quantiles.map((p, k) => (k === i ? Number(e.target.value) : p)) })}
            />
          </Field>
        ))}
        <Field label={t("Reason for change")}>
          <Input value={reason} onChange={(e) => explain(e.target.value)} />
        </Field>
      </div>
      <Button variant="outline" className="mt-3" disabled={!valid} onClick={() => void save({ ...plan, reason })}>
        {t("Save for next version")}
      </Button>
      <div className="mt-4 flex flex-col gap-1 text-xs">
        <p>
          <span className="text-muted-foreground">{t("Next version")} · </span>
          {planText({ ...plan, reason })}
        </p>
        {versions.map((v) => (
          <p key={v.id} title={whenFull(v.createdAt)}>
            <span className="text-muted-foreground">
              v{v.number} · {when(v.createdAt)} ·{" "}
            </span>
            {planText(v.evaluation?.analysis)}
          </p>
        ))}
      </div>
    </details>
  );
}
