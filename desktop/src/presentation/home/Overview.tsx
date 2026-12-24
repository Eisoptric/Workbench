import { useEffect, useState } from "react";
import { t } from "../../domain/i18n.js";
import { desktop } from "../../application/desktop.js";
import { useStudy } from "../shell/StudyContext.js";
import { runHealth } from "../../domain/study-scope.js";
import { isResult, scoreCell, scoreNumber, runStatusLabel, type SampleLine } from "../../domain/research.js";
import { Heading } from "./Row.js";
import { askAssistant } from "../../application/assistant-requests.js";

/** Return to the evidence for a question without inferring which run the author considers primary. */
export function Overview({ project }: { project: string }) {
  const { scope, inspect, current, navigate } = useStudy();
  const [focused, set] = useState("");
  const run =
    scope.runs.find((r) => r.id === focused) ?? scope.runs.filter((r) => isResult(r) && r.status === "completed" && r.sealIntact !== false).at(-1);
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
          .filter(([, v]) => scoreNumber(v) !== null)
          .map(([k]) => k),
      ),
    ),
  ].slice(0, 6);
  const title = (id: string) => scope.experiments.find((d) => d.id === id)?.title;
  const openSamples = (id: string) => {
    desktop.research.open(project, { kind: "sample", runId: id });
    navigate("Samples");
  };
  return (
    <div className="home-pair">
      <section>
        <Heading action={<button type="button" className="scope-link" onClick={() => navigate("Experiments")}>{t("Compare runs")}</button>}>{t("Recent experiments")}</Heading>
        <div className="run-strip">
          {scope.runs
            .filter(isResult)
            .slice(-6)
            .reverse()
            .map((r) => {
              const name = title(r.experimentId) ?? r.id;
              const number = scope.versions.find((v) => v.id === r.versionId)?.number;
              return (
                <div className="run-line" key={r.id} data-selected={run?.id === r.id}>
                  <button type="button" onClick={() => set(r.id)} className="run-name">
                    <strong>{name}</strong>
                    <small>
                      <span className={"health-" + runHealth(r)}>{runStatusLabel(r.status)}</span>
                      {number ? <span>· v{number}</span> : null}
                      <span>· {t("{count} samples", { count: r.samples ?? 0 })}</span>
                    </small>
                  </button>
                  <button
                    type="button"
                    className="run-evidence"
                    aria-pressed={current?.runId === r.id}
                    title={r.id}
                    aria-label={`${t("Evidence")} · ${name}`}
                    onClick={() => {
                      set(r.id);
                      inspect({ runId: r.id });
                    }}
                  >
                    {t("Evidence")}
                  </button>
                </div>
              );
            })}
        </div>
      </section>
      <section>
        <Heading action={run ? <button type="button" className="scope-link" onClick={() => openSamples(run.id)}>{t("Open Samples")}</button> : null}>{t("Result preview")}</Heading>
        {run ? (
          <>
            {rows.length && metrics.length ? (
              // The chosen value's mark reaches 6px past the last column.
              <div className="-mx-1.5 overflow-x-auto px-1.5">
                <table className="study-table">
                  <thead>
                    <tr>
                      <th scope="col">{t("Sample")}</th>
                      {metrics.map((m) => (
                        <th scope="col" key={m}>{m}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 6).map((r, i) => (
                      <tr key={i}>
                        <td>{r.sampleId}</td>
                        {metrics.map((field) => {
                          const value = r.scores?.[field];
                          return (
                            <td key={field}>
                              {!r.error && (typeof value === "number" || typeof value === "boolean") ? (
                                <button
                                  type="button"
                                  title={String(value)}
                                  aria-pressed={current?.runId === run.id && current.field === field && r.sampleId === current.sampleId}
                                  onClick={() => inspect({ runId: run.id, sampleId: r.sampleId, value, field })}
                                >
                                  {typeof value === "boolean" ? String(value) : scoreCell(value)}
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
              <p className="border-t border-border pt-3 text-xs text-muted-foreground">{t("{count} samples", { count: run.samples ?? 0 })}</p>
            )}
            <div className="study-actions preview-foot">
              <span className="min-w-0 flex-1 truncate">{title(run.experimentId) ?? run.id}</span>
              <button
                type="button"
                className="scope-link"
                onClick={() => askAssistant(t("Find exceptions in this run and explain what remains uncertain.") + " " + run.id)}
              >
                {t("Ask assistant")}
              </button>
            </div>
          </>
        ) : (
          <p className="border-t border-border pt-3 text-xs text-muted-foreground">{t("None yet")}</p>
        )}
      </section>
    </div>
  );
}
