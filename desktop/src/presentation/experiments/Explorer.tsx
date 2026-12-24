import { metricRows } from "../../domain/study-scope.js";
import { useEffect, useState } from "react";
import { t } from "../../domain/i18n.js";
import { desktop } from "../../application/desktop.js";
import { askAssistant } from "../../application/assistant-requests.js";
import { columns, readChoice, storeChoice, tableState, runRows, runHealth, type TableState } from "../../domain/study-scope.js";
import { type ExperimentRun, runStatusLabel, scoreText } from "../../domain/research.js";
import { useStudy } from "../shell/StudyContext.js";
import { Button } from "../ui/base/Button.js";
import { Input } from "../ui/base/Input.js";
import { Choice } from "../ui/base/Field.js";
import { messageOf } from "../ui/Parts.js";
import { ComparisonPanel } from "./ComparisonPanel.js";

const names = {
  name: t("Experiment"),
  status: t("Status"),
  samples: t("Samples"),
  updatedAt: t("Updated"),
  metric: t("Checked mean"),
  version: t("Version"),
  seed: t("Seeds"),
};
/** A metadata-only index. Expensive score comparisons still use the paired reader, on demand. */
export function Explorer({ project, choose, notify }: { project: string; choose: (id: string) => void; notify: (s: string) => void }) {
  const { scope, inspect, compare, setCompare, navigate } = useStudy();
  const key = "table." + project + "." + scope.questionId;
  const [state, set] = useState(() => tableState(readChoice(key)));
  const [limit, more] = useState(50);
  const [wide, expand] = useState(false);
  const [pair, show] = useState(false);
  const rows = runRows(scope, state);
  const visible = columns.filter((c) => !state.hidden.includes(c));
  const picked = compare.flatMap((id) => scope.runs.filter((r) => r.id === id));
  const change = (patch: Partial<TableState>) => {
    const next = { ...state, ...patch };
    set(next);
    storeChoice(key, JSON.stringify(next));
    more(50);
  };
  const selected = (ids: string[]) => {
    setCompare(ids);
    show(false);
  };
  if (!scope.runs.length) return null;
  return (
    <section
      className={wide ? "run-explorer expanded" : "run-explorer"}
      onKeyDown={(e) => {
        if (e.key === "Escape") expand(false);
      }}
    >
      <div className="study-actions">
        <Input
          className="min-w-44 max-w-72"
          aria-label={t("Search runs")}
          placeholder={t("Search runs")}
          value={state.query}
          onChange={(e) => change({ query: e.target.value })}
        />
        <Choice
          ariaLabel={t("Run filter")}
          value={state.filter}
          options={[
            { value: "all", label: t("All") },
            { value: "done", label: t("Completed") },
            { value: "active", label: t("In progress") },
            { value: "warning", label: t("Needs attention") },
          ]}
          onChange={(filter) => change({ filter })}
        />
        <details className="field-options">
          <summary>{t("Columns")}</summary>
          <div>
            {columns.slice(1).map((c) => (
              <label key={c}>
                <input
                  type="checkbox"
                  checked={visible.includes(c)}
                  onChange={(e) => change({ hidden: e.target.checked ? state.hidden.filter((k) => k !== c) : [...state.hidden, c] })}
                />{" "}
                {names[c]}
              </label>
            ))}
          </div>
        </details>
        <button className="scope-link" onClick={() => change(tableState(""))}>
          {t("Reset")}
        </button>
        <Button variant="outline" size="small" onClick={() => expand(!wide)}>
          {wide ? t("Exit focus mode") : t("Focus table")}
        </Button>
      </div>
      <div className="results-scroll">
        <table className="study-table">
          <thead>
            <tr>
              <th>
                <input
                  aria-label={t("Select visible runs")}
                  type="checkbox"
                  checked={!!rows.length && rows.slice(0, limit).every((row) => compare.includes(row.run.id))}
                  onChange={(e) => selected(e.target.checked ? rows.slice(0, limit).map((x) => x.run.id) : [])}
                />
              </th>
              {visible.map((c) => (
                <th key={c} aria-sort={state.sort !== c ? "none" : state.reverse ? "descending" : "ascending"}>
                  <button onClick={() => change({ sort: c, reverse: state.sort === c ? !state.reverse : false })}>
                    {names[c]} {state.sort === c ? (state.reverse ? "↓" : "↑") : ""}
                  </button>
                </th>
              ))}
              <th>{t("Evidence")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((row) => {
              const r = row.run;
              const chosen = compare.includes(r.id);
              return (
                <tr key={r.id} data-selected={chosen}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={row.name + " · " + r.id}
                      checked={chosen}
                      onChange={() => selected(chosen ? compare.filter((id) => id !== r.id) : [...compare, r.id])}
                    />
                  </td>
                  {visible.map((k) => (
                    <td key={k}>
                      {k === "name" ? (
                        <button
                          title={row.command}
                          onClick={() => {
                            expand(false);
                            choose(r.experimentId);
                            document.querySelector(".experiment-settings")?.scrollIntoView({ block: "center" });
                          }}
                        >
                          {row.name}
                          <small>
                            {r.archived ? t("Archived source") + " · " : ""}
                            {r.id.slice(-8)}
                          </small>
                        </button>
                      ) : k === "status" ? (
                        <span className={"health-" + runHealth(r)}>{runStatusLabel(r.status)}</span>
                      ) : k === "metric" ? (
                        row.metric == null ? (
                          "—"
                        ) : (
                          <button
                            onClick={() => {
                              expand(false);
                              inspect({ runId: r.id, field: r.analysisCheck?.spec?.score, value: row.metric });
                            }}
                          >
                            {scoreText(row.metric)}
                          </button>
                        )
                      ) : k === "updatedAt" ? (
                        new Date(r.updatedAt).toLocaleString()
                      ) : (
                        (row[k] ?? "—")
                      )}
                    </td>
                  ))}
                  <td>
                    <button
                      onClick={() => {
                        expand(false);
                        inspect({ runId: r.id });
                      }}
                    >
                      {t("Evidence")} ↗
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="study-actions">
        <small>
          {rows.length} · {t("Selected")} {picked.length}
        </small>
        {limit < rows.length && (
          <Button variant="outline" size="small" onClick={() => more(limit + 50)}>
            {t("More")}
          </Button>
        )}
        <Button size="small" disabled={picked.length !== 2} onClick={() => show(!pair)}>
          {t("Compare two runs")}
        </Button>
        <Button
          variant="outline"
          size="small"
          disabled={!picked.length}
          onClick={() => {
            expand(false);
            askAssistant(
              t("Compare the selected runs. Check comparability before interpreting differences.") +
                "\n" +
                JSON.stringify(picked.map((r) => [r.id, r.versionId])),
            );
          }}
        >
          {t("Ask assistant")}
        </Button>
        <Button
          variant="outline"
          size="small"
          disabled={!picked.length}
          onClick={() =>
            void (async () => {
              try {
                const path = "exports/runs-" + crypto.randomUUID() + ".json";
                await desktop.research.exportFile(project, path, JSON.stringify(picked, null, 2));
                notify(path);
              } catch (e) {
                notify(messageOf(e));
              }
            })()
          }
        >
          {t("Export selection")}
        </Button>
        <button
          className="scope-link"
          onClick={() => {
            expand(false);
            navigate("map");
          }}
        >
          {t("Branch from a baseline")}
        </button>
        {picked.length > 0 && (
          <button className="scope-link" onClick={() => selected([])}>
            {t("Clear selection")}
          </button>
        )}
      </div>
      {picked.length > 1 && picked.length <= 8 && picked.every((r) => r.status === "completed" && r.sealIntact !== false) && (
        <SelectionStats key={picked.map((r) => r.id + r.revision).join("-")} project={project} runs={picked} />
      )}
      {pair && picked.length === 2 && (
        <ComparisonPanel
          key={compare.join(",")}
          projectId={project}
          runs={picked}
          notify={notify}
          go={(s) => (s === "Studio" ? navigate("study") : navigate(s))}
          initialOpen
        />
      )}
    </section>
  );
}

/** Summaries are loaded only for a small explicit selection. Never imply paired comparability from matching column names. */
function SelectionStats({ project, runs }: { project: string; runs: ExperimentRun[] }) {
  const { inspect } = useStudy();
  const [stats, save] = useState<ReturnType<typeof metricRows>>();
  const [problem, error] = useState("");
  useEffect(() => {
    let live = true;
    Promise.all(runs.map((run) => desktop.research.summary(project, run.id)))
      .then((items) => {
        if (live) save(metricRows(items));
      })
      .catch((e) => {
        if (live) error(messageOf(e));
      });
    return () => {
      live = false;
    };
  }, [project]);
  if (!stats) return <p role="status">{problem || t("Loading…")}</p>;
  return (
    <div>
      <h3>{t("Descriptive means by run and model")}</h3>
      <p className="studio-note">{t("Use paired comparison to check whether inputs match.")}</p>
      <div className="results-scroll">
        <table className="study-table">
          <thead>
            <tr>
              <th>{t("Run")}</th>
              <th>{t("Model")}</th>
              <th>n</th>
              {stats.metrics.map((m) => (
                <th key={m}>{m}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {stats.rows.map((r, i) => (
              <tr key={i}>
                <td>{r.id.slice(-8)}</td>
                <td>{r.model ?? "—"}</td>
                <td>{r.n}</td>
                {r.values.map((v, j) => (
                  <td key={j}>
                    {v === null ? (
                      "—"
                    ) : (
                      <button
                        title={String(v)}
                        onClick={() => inspect({ runId: r.id, field: [r.model, stats.metrics[j]].filter(Boolean).join(" · "), value: v })}
                      >
                        {scoreText(v)}
                      </button>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
