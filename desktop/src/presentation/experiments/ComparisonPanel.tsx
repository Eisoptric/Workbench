import { useState } from "react";
import { desktop } from "../../application/desktop.js";
import { when } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { comparisonText, isRunActive, scoreCell, type ExperimentRun, type PairedComparison, type PairedComparisonRequest } from "../../domain/research.js";
import type { Screen } from "../shell/navigation.js";
import { useStudy } from "../shell/StudyContext.js";
import { Button } from "../ui/base/Button.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { messageOf, type Notify } from "../ui/Parts.js";
import { useRecords } from "../ui/useRecords.js";

/** What a paired change, or a filter on them, is called. */
const CHANGE_LABELS: Record<string, string> = { all: t("All"), improved: t("Improved"), regressed: t("Regressed"), unchanged: t("Unchanged"), excluded: t("Excluded"), missing_left: t("Missing left"), missing_right: t("Missing right") };

/** A slice's name; the runtime's own word for samples that have none is not one of the program's. */
const sliceName = (name: string) => (name === "(unclassified)" ? t("Unclassified") : name);

/** Paired changes are an entry into the original samples, with missingness and uncertainty kept visible. */
export function ComparisonPanel(props: { projectId: string; initialOpen?: boolean; runs: ExperimentRun[]; notify: Notify; go: (screen: Screen) => void }) {
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const [leftModel, setLeftModel] = useState("");
  const [rightModel, setRightModel] = useState("");
  const [scorer, setScorer] = useState("");
  const [direction, setDirection] = useState("higher");
  const [sliceField, setSliceField] = useState("category");
  const [result, setResult] = useState<PairedComparison | null>(null);
  const [request, setRequest] = useState<PairedComparisonRequest | null>(null);
  const [filter, setFilter] = useState("all");
  const [slice, setSlice] = useState("__all");
  const [busy, setBusy] = useState(false);
  const { value: sets, refresh: refreshSets } = useRecords(() => desktop.research.counterexampleSets(props.projectId), props.notify);
  const { lists } = useStudy();
  const runs = props.runs.filter((run) => !isRunActive(run.status));
  // A run is told apart by what it ran, which version of it and when; its id is under it in the list.
  const options = runs.map((run) => {
    const title = lists.experiments?.find((item) => item.id === run.experimentId)?.title;
    const version = lists.versions?.find((item) => item.id === run.versionId)?.number;
    return { value: run.id, label: [title, version && `v${version}`, when(run.createdAt), run.imported && t("imported")].filter(Boolean).join(" · "), hint: run.id };
  });

  async function compare(next: PairedComparisonRequest, append = false) {
    setBusy(true);
    try {
      const answer = await desktop.research.pairedComparison(props.projectId, next);
      setRequest(next);
      setResult((current) => append && current ? { ...answer, items: [...current.items, ...answer.items] } : answer);
      if (answer.saved) { props.notify(t("Saved {count} regressions in “{title}”, including samples beyond this page.", { count: answer.saved.members.length, title: answer.saved.title }), "good"); void refreshSets(); }
    } catch (error) { props.notify(messageOf(error)); }
    finally { setBusy(false); }
  }

  function start() {
    setFilter("all"); setSlice("__all");
    void compare({ left: { runId: left || runs.at(-2)?.id || runs[0]?.id || "", ...(leftModel ? { modelId: leftModel } : {}) }, right: { runId: right || runs.at(-1)?.id || "", ...(rightModel ? { modelId: rightModel } : {}) }, scorer: scorer.trim(), higherIsBetter: direction === "higher", sliceField: sliceField.trim() || "category" });
  }

  function filtered(only: string, group: string) {
    if (!request) return;
    const next = { ...request, only, cursor: 0, save: false };
    delete next.slice;
    if (group !== "__all") next.slice = group;
    void compare(next);
  }

  // With one slice, or none stated, the column would say the same on every row. While one is chosen, the way back stays.
  const sliced = (result?.slices.length ?? 0) > 1 || slice !== "__all";
  return (
    <details open={props.initialOpen}>
      <summary>{t("Compare behavior changes")}</summary>
      <p className="text-xs text-muted-foreground">{t("Pair the same input and trial. Select a model when a run contains several. Positive delta means right minus left; choose whether a higher score is better.")}</p>
      <div className="mt-3 grid max-w-[46rem] grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] items-end gap-3">
        <Choice label={t("Left run")} value={left || runs.at(-2)?.id || runs[0]?.id || ""} options={options} onChange={setLeft} />
        <Choice label={t("Right run")} value={right || runs.at(-1)?.id || ""} options={options} onChange={setRight} />
        <Field label={t("Left modelId (optional)")}>
          <Input value={leftModel} onChange={(event) => setLeftModel(event.target.value)} />
        </Field>
        <Field label={t("Right modelId (optional)")}>
          <Input value={rightModel} onChange={(event) => setRightModel(event.target.value)} />
        </Field>
      </div>
      <div className="mt-3 flex max-w-[46rem] flex-wrap items-end gap-3">
        <Field label={t("Numeric scorer")} className="flex-[1_1_150px]">
          <Input value={scorer} placeholder="accuracy" onChange={(event) => setScorer(event.target.value)} />
        </Field>
        <Choice
          label={t("Better score")}
          className="w-32"
          value={direction}
          options={[
            { value: "higher", label: t("Higher") },
            { value: "lower", label: t("Lower") },
          ]}
          onChange={setDirection}
        />
        <Field label={t("Slice field on source sample")} className="flex-[1_1_150px]">
          <Input value={sliceField} onChange={(event) => setSliceField(event.target.value)} />
        </Field>
        <Button variant="outline" disabled={busy || !scorer.trim() || !runs.length} onClick={start}>
          {t("Compare")}
        </Button>
      </div>
      {sets?.items.length ? (
        <details className="mt-4 text-xs">
          <summary>{t("Saved regression sets ({count})", { count: sets.items.length })}</summary>
          {sets.items.map((set) => (
            <div key={set.id} className="mt-2 border-t border-border pt-2">
              <strong>{set.title}</strong> · {t("{count} saved members", { count: set.members.length })}{" "}
              <Button
                variant="ghost"
                size="small"
                disabled={busy}
                onClick={() => {
                  setFilter("all");
                  setSlice(set.request.slice ?? "__all");
                  void compare(set.request);
                }}
              >
                {t("Recompute original comparison")}
              </Button>
              <details>
                <summary>{t("Saved membership")}</summary>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{JSON.stringify(set.members, null, 2)}</pre>
              </details>
            </div>
          ))}
        </details>
      ) : null}
      {result && request ? (
        <div aria-live="polite" className="mt-4 flex flex-col gap-3">
          <Notice tone={result.comparison.result === "comparable" ? "good" : "wait"}>
            <div>{comparisonText(result.comparison)}</div>
            {result.environment && !result.environment.same ? <div>{t("They ran with different packages, which can move a score by itself: {changes}.", { changes: result.environment.said })}</div> : null}
            {result.comparison.result !== "comparable" ? <div>{t("Differences below are descriptive; no inference interval is shown.")}</div> : null}
          </Notice>
          <div>
            <p className="text-sm">
              {t("Prompt-weighted mean delta:")} <strong>{result.summary.meanDelta?.toPrecision(4) ?? "—"}</strong>
              {result.summary.interval95 ? t("; conservative 95% interval [{interval}]", { interval: result.summary.interval95.map((value) => value.toPrecision(4)).join(", ") }) : t("; interval unavailable")}
            </p>
            {result.environment?.same ? <p className="text-xs text-muted-foreground">{t("Both ran with the same Python and packages.")}</p> : null}
            <p className="text-xs text-muted-foreground">{t("{paired} valid pairs across {samples} sample IDs; {improved} improved, {regressed} regressed, {unchanged} unchanged. Missing left: {missingLeft}; missing right: {missingRight}; excluded: {excluded}.", { paired: result.summary.paired, samples: result.summary.independentSamples, improved: result.summary.improved, regressed: result.summary.regressed, unchanged: result.summary.unchanged, missingLeft: result.summary.missingLeft, missingRight: result.summary.missingRight, excluded: result.summary.excluded })}</p>
            <details className="mt-1 text-xs text-muted-foreground">
              <summary>{t("Method and assumptions")}</summary>
              {result.note}
            </details>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <Choice
              label={t("Show")}
              className="w-40"
              value={filter}
              options={["all", "improved", "regressed", "unchanged", "excluded", "missing_left", "missing_right"].map((value) => ({ value, label: CHANGE_LABELS[value] }))}
              onChange={(value) => {
                setFilter(value);
                filtered(value, slice);
              }}
            />
            {sliced ? <Choice
              label={t("Slice")}
              className="w-60"
              value={slice}
              options={[{ value: "__all", label: t("All slices") }, ...result.slices.map((group) => ({ value: group.name, label: `${sliceName(group.name)} · n=${group.independentSamples}, Δ=${group.meanDelta?.toPrecision(3) ?? "—"}` }))]}
              onChange={(value) => {
                setSlice(value);
                filtered(filter, value);
              }}
            /> : null}
            <Button variant="outline" disabled={busy || !result.summary.regressed} onClick={() => void compare({ ...request, save: true, title: t("Regressions: {scorer}", { scorer: request.scorer }), cursor: 0 })}>
              {t("Save regression set")}
            </Button>
          </div>
          <div className="results-scroll mb-0!" tabIndex={0} role="region" aria-label={t("Paired sample changes")}>
            <table className="study-table">
              <thead>
                <tr>
                  <th scope="col">{t("Sample")}</th>
                  <th scope="col" className="text-left!">{t("Change")}</th>
                  <th scope="col">{t("Delta")}</th>
                  {sliced ? <th scope="col" className="pl-8! text-left!">{t("Slice")}</th> : null}
                  <th scope="col" aria-label={t("Evidence")} />
                </tr>
              </thead>
              <tbody>
                {result.items.map((row) => (
                  <tr key={`${row.sampleId}:${row.trial}`}>
                    <td className="font-mono text-xs">
                      {row.sampleId} · {row.trial}
                    </td>
                    <td className="text-left!">
                      {CHANGE_LABELS[row.change] ?? row.change}
                      {row.reason ? ` (${row.reason})` : ""}
                    </td>
                    <td title={row.delta === null || row.delta === undefined ? undefined : String(row.delta)}>{scoreCell(row.delta)}</td>
                    {sliced ? <td className="pl-8! text-left!">{sliceName(row.slice)}</td> : null}
                    <td>
                      <button
                        type="button"
                        className="run-evidence"
                        onClick={() => {
                          desktop.research.open(props.projectId, { kind: "sample", runId: row.right ? request.right.runId : request.left.runId, sampleId: row.sampleId });
                          props.go("Samples");
                        }}
                      >
                        {t("Open sample")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">{t("{shown} of {total} rows shown for this filter. Saved sets include every regression in the selected slice.", { shown: result.items.length, total: result.total })}</p>
          {result.next !== null ? (
            <Button variant="outline" size="small" className="self-start" disabled={busy} onClick={() => void compare({ ...request, cursor: result.next ?? 0, save: false }, true)}>
              {t("Load more changes")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}
