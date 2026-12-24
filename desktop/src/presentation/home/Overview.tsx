import { useEffect, useState } from "react";
import { t } from "../../domain/i18n.js";
import { desktop } from "../../application/desktop.js";
import { useStudy } from "../shell/StudyContext.js";
import { runHealth } from "../../domain/study-scope.js";
import { scoreText, runStatusLabel, type SampleLine } from "../../domain/research.js";
import { Button } from "../ui/base/Button.js";
import { askAssistant } from "../../application/assistant-requests.js";

/** Return to the evidence for a question without inferring which run the author considers primary. */
export function Overview({ project }: { project: string }) {
  const { scope, inspect, current, navigate } = useStudy();
  const [focused, set] = useState("");
  const run =
    scope.runs.find((r) => r.id === focused) ?? scope.runs.filter((r) => r.status === "completed" && r.sealIntact !== false).at(-1);
  const [data, load] = useState<{ id: string; rows: SampleLine[] }>();
  useEffect(() => {
    let live = true;
    if (run?.samples && run.samples <= 200 && run.status === "completed" && run.sealIntact !== false)
      void desktop.research
        .allSamples(project, run.id, 201)
        .then((rows) => {
          if (live) load({ id: run.id, rows });
        })
        .catch(() => {
          if (live) load(undefined);
        });
    return () => {
      live = false;
    };
  }, [project, run?.id, run?.sealIntact, run?.samples, run?.status]);
  const rows = run && data?.id === run.id && data.rows.length === run.samples && run.sealIntact !== false ? data.rows : [];
  const metrics = [
    ...new Set(
      rows.flatMap((r) =>
        Object.entries(r.scores ?? {})
          .filter(([, v]) => typeof v === "number")
          .map(([k]) => k),
      ),
    ),
  ].slice(0, 6);
  const title = (id: string) => scope.experiments.find((d) => d.id === id)?.title;
  const pending = scope.hypotheses.filter((h) => h.verdict === "undecided");
  const urgent = scope.runs.filter((r) => runHealth(r) === "warning");
  return (
    <div className="overview">
      <div className="study-actions">
        <Button
          onClick={() =>
            urgent.length
              ? inspect({ runId: urgent.at(-1)!.id })
              : pending.length
                ? document.querySelector('[data-tour="home-hypotheses"]')?.scrollIntoView({ block: "center" })
                : navigate("Experiments")
          }
        >
          {urgent.length ? t("Inspect flagged result") : pending.length ? t("Review hypotheses") : t("Open Experiments")} →
        </Button>
        <Button variant="outline" onClick={() => navigate("library")}>
          {t("Literature")}
        </Button>
        <Button variant="outline" onClick={() => navigate("peer")}>
          {t("Peer review")}
        </Button>
        <Button variant="outline" onClick={() => navigate("outputs")}>
          {t("Deliverables")}
        </Button>
      </div>
      <div className="study-totals">
        {[
          [scope.runs.length, t("Runs")],
          [pending.length, t("Awaiting decision")],
          [urgent.length, t("Needs attention")],
          [scope.findings.length, t("Linked findings")],
        ].map(([n, label]) => (
          <div key={label}>
            <strong>{n}</strong> {label}
          </div>
        ))}
      </div>
      <div className="overview-columns">
        <section>
          <h2>{t("Recent experiments")}</h2>
          <div className="run-strip">
            {scope.runs
              .slice(-8)
              .reverse()
              .map((r) => (
                <div className="run-line" key={r.id} data-selected={run?.id === r.id}>
                  <button type="button" onClick={() => set(r.id)} className="run-name">
                    <strong>{title(r.experimentId) ?? r.id}</strong>
                    <small>
                      {runStatusLabel(r.status)} · {r.samples ?? 0} {t("Samples")} · {r.id.slice(-8)}
                    </small>
                  </button>
                  <button
                    className="scope-link"
                    title={r.id}
                    aria-label={t("Evidence") + " · " + (title(r.experimentId) ?? r.id)}
                    onClick={() => {
                      set(r.id);
                      inspect({ runId: r.id });
                    }}
                  >
                    {t("Evidence")} ↗
                  </button>
                </div>
              ))}
          </div>
          <button className="scope-link" onClick={() => navigate("Experiments")}>
            {t("Compare runs")} →
          </button>
        </section>
        <section>
          <h2>{t("Result preview")}</h2>
          {run && (
            <>
              <p>{title(run.experimentId) ?? run.id}</p>
              {rows.length && metrics.length ? (
                <div className="results-scroll">
                  <table className="study-table">
                    <thead>
                      <tr>
                        <th>{t("Sample")}</th>
                        {metrics.map((m) => (
                          <th key={m}>{m}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.slice(0, 10).map((r, i) => (
                        <tr key={i}>
                          <td>{r.sampleId}</td>
                          {metrics.map((field) => {
                            const value = r.scores?.[field];
                            return (
                              <td key={field}>
                                {!r.error && typeof value === "number" ? (
                                  <button
                                    title={String(value)}
                                    aria-pressed={current?.runId === run.id && current.field === field && r.sampleId === current.sampleId}
                                    onClick={() => inspect({ runId: run.id, sampleId: r.sampleId, value, field })}
                                  >
                                    {scoreText(value)}
                                  </button>
                                ) : (
                                  "—"
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <small>
                  {run.samples ?? 0} {t("Samples")}
                </small>
              )}
              <div className="study-actions">
                <button
                  className="scope-link"
                  onClick={() => {
                    desktop.research.open(project, { kind: "sample", runId: run.id });
                    navigate("Samples");
                  }}
                >
                  {t("Open Samples")} →
                </button>
                <button
                  className="scope-link"
                  onClick={() => askAssistant(t("Find exceptions in this run and explain what remains uncertain.") + " " + run.id)}
                >
                  {t("Ask assistant")}
                </button>
              </div>
            </>
          )}
        </section>
      </div>
      {scope.findings.length > 0 && (
        <details>
          <summary>
            {t("Linked findings")} · {scope.findings.length}
          </summary>
          {scope.findings
            .slice()
            .reverse()
            .map((f) => (
              <div key={f.id} className="study-note">
                <p>{f.text}</p>
                {f.runIds?.map((id) => (
                  <button className="scope-link" key={id} onClick={() => inspect({ runId: id })}>
                    {id}
                  </button>
                ))}
              </div>
            ))}
        </details>
      )}
    </div>
  );
}
