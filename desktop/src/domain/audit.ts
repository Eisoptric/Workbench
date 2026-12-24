import type { ExperimentRun, Finding } from "./research.js";
import { t } from "./i18n.ts";

/** One scored difference per independent pair. */
export interface AnalysisPlan {
  method: string;
  unit: string;
  score: string;
  direction: string;
  stop: string;
  count: number;
  seed: number;
  resamples: number;
  quantiles: number[];
  reason?: string;
}
export interface AnalysisCheck {
  state: "unchecked" | "matched" | "mismatch" | "recomputed";
  spec?: AnalysisPlan;
  mean?: number;
  ci?: number[];
  reported?: (number | null)[];
}
export interface AnalysisReview {
  reviewer: string;
  seal: string;
  versionId: string;
  result: AnalysisCheck;
}

/** A plan or a suggestion is not an observed result. */
export function observations(findings: Finding[], runs: ExperimentRun[]) {
  const ids = new Set(runs.filter((r) => r.status === "completed" && r.sealIntact !== false).map((r) => r.id));
  return findings.filter((f) => f.kind !== "ai_suggestion" && (f.inspectionIds?.length || f.runIds?.some((id) => ids.has(id))));
}

/** Keep review identity attached to one intact version, including on historical reports. */
export function analysisStatus(run: ExperimentRun, findings: Finding[]) {
  if (run.sealIntact === false) return t("Seal changed · review invalid");
  const a = run.analysisCheck;
  if (!a || !Array.isArray(a.ci) || !Array.isArray(a.spec?.quantiles) || !["matched", "mismatch", "recomputed"].includes(a.state))
    return t("Analysis not checked");
  const reviewed = findings
    .filter(
      (f) =>
        f.analysisReview &&
        f.analysisReview.seal === run.samplesSha256 &&
        f.analysisReview.versionId === run.versionId &&
        f.runIds?.includes(run.id),
    )
    .at(-1);
  const status =
    a.state === "mismatch"
      ? t("Reported interval or mean differs")
      : a.state === "matched"
        ? t("Mean and interval matched")
        : t("Recomputed · no complete claim");
  const review = reviewed?.analysisReview ? reviewed.analysisReview.reviewer + " · " + reviewed.id : t("Awaiting researcher review");
  return [status, a.spec.score + " = " + a.mean, "p " + a.spec.quantiles.join(" / ") + " → [" + a.ci.join(", ") + "]", review].join(" · ");
}

/** Put current review status before any historical, potentially superseded narrative. */
export function reviewHeader(runs: ExperimentRun[], findings: Finding[]) {
  return runs.map((r) => "- " + r.id + " · " + r.versionId + " · " + analysisStatus(r, findings)).join("\n");
}
