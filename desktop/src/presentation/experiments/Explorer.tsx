import { metricRows } from "../../domain/study-scope.js";
import { useEffect, useState } from "react";
import { t } from "../../domain/i18n.js";
import { desktop } from "../../application/desktop.js";
import { askAssistant } from "../../application/assistant-requests.js";
import { columns, readChoice, storeChoice, tableState, runRows, runHealth, type RunColumn, type TableState } from "../../domain/study-scope.js";
import { type ExperimentRun, lineageOrder, runStatusLabel, scoreCell } from "../../domain/research.js";
import { when, whenFull } from "../../application/when.js";
import { useStudy } from "../shell/StudyContext.js";
import { Button } from "../ui/base/Button.js";
import { Input } from "../ui/base/Input.js";
import { Menu, MenuCheckboxItem, MenuContent, MenuTrigger } from "../ui/base/Menu.js";
import { classes } from "../ui/base/classes.js";
import { ChevronMark } from "../ui/Icons.js";
import { Checkbox } from "../ui/base/Checkbox.js";
import { Choice } from "../ui/base/Field.js";
import { messageOf, type Notify } from "../ui/Parts.js";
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
/** How many runs the page shows before "More": what fits above the fold without a scroll box of its own. */
const FIRST = 8;
/** A metadata-only index. Expensive score comparisons still use the paired reader, on demand. */
export function Explorer({ project, choose, notify, current, others }: { project: string; choose: (id: string) => void; notify: Notify; current?: string; others?: () => void }) {
  const { scope, inspect, current: inspected, compare, setCompare, navigate } = useStudy();
  const key = "table." + project + "." + scope.questionId;
  const [state, set] = useState(() => tableState(readChoice(key)));
  const [limit, more] = useState(FIRST);
  const [wide, expand] = useState(false);
  const [pair, show] = useState(false);
  const rows = runRows(scope, state);
  // A button to show the last row or two would take the room they need.
  const shown = wide ? Math.max(limit, 50) : rows.length <= limit + 2 ? rows.length : limit;
  // A column nobody has a value for yet says nothing seven times over; it comes back with the first value.
  const scored = rows.some((row) => row.metric != null);
  const visible = columns.filter((c) => !state.hidden.includes(c) && (c !== "metric" || scored));
  const picked = compare.flatMap((id) => scope.runs.filter((r) => r.id === id));
  const change = (patch: Partial<TableState>) => {
    const next = { ...state, ...patch };
    set(next);
    storeChoice(key, JSON.stringify(next));
    more(FIRST);
  };
  const selected = (ids: string[]) => {
    setCompare(ids);
    show(false);
  };
  const inOrder = (c: RunColumn) => (state.sort !== c ? "none" : state.reverse ? "descending" : "ascending");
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
          type="search"
          className="max-w-64"
          aria-label={t("Search runs")}
          placeholder={t("Search runs")}
          value={state.query}
          onChange={(e) => change({ query: e.target.value })}
        />
        <Choice
          ariaLabel={t("Run filter")}
          triggerClassName="w-auto min-w-24"
          value={state.filter}
          options={[
            { value: "all", label: t("All") },
            { value: "done", label: t("Completed") },
            { value: "active", label: t("In progress") },
            { value: "warning", label: t("Needs attention") },
          ]}
          onChange={(filter) => change({ filter })}
        />
        <Menu>
          <MenuTrigger render={<Button variant="outline" className="pr-2" />}>
            {t("Columns")}
            <ChevronMark className="size-3.5 rotate-90 text-muted-foreground" />
          </MenuTrigger>
          <MenuContent align="start">
            {columns.slice(1).map((c) => {
              const empty = c === "metric" && !scored;
              return (
                <MenuCheckboxItem
                  key={c}
                  disabled={empty}
                  hint={empty ? t("No values yet") : undefined}
                  checked={!state.hidden.includes(c)}
                  onCheckedChange={(on) => change({ hidden: on ? state.hidden.filter((k) => k !== c) : [...state.hidden, c] })}
                >
                  {names[c]}
                </MenuCheckboxItem>
              );
            })}
          </MenuContent>
        </Menu>
        {JSON.stringify(state) !== JSON.stringify(tableState("")) ? (
          <Button variant="ghost" size="small" onClick={() => change(tableState(""))}>
            {t("Reset")}
          </Button>
        ) : null}
        <div className="-mr-2.75 ml-auto flex flex-wrap justify-end">
          {others ? (
            <Button variant="ghost" size="small" className="text-muted-foreground" onClick={others}>
              {t("Include other and unassigned experiments")}
            </Button>
          ) : null}
          <Button variant="ghost" size="small" className="text-muted-foreground" onClick={() => expand(!wide)}>
            {wide ? t("Exit focus mode") : t("Focus table")}
          </Button>
        </div>
      </div>
      <div className="run-index">
        <table className="study-table">
          <thead>
            <tr>
              <th>
                <Checkbox
                  aria-label={t("Select visible runs")}
                  checked={!!rows.length && rows.slice(0, shown).every((row) => compare.includes(row.run.id))}
                  onCheckedChange={(on) => selected(on ? rows.slice(0, shown).map((x) => x.run.id) : [])}
                />
              </th>
              {visible.map((c) => (
                <th key={c} data-column={c} aria-sort={inOrder(c)}>
                  <button type="button" onClick={() => change({ sort: c, reverse: state.sort === c ? !state.reverse : false })}>
                    {names[c]}
                    {/* Beside the word and not after it, so that the word stays over its column. */}
                    {state.sort === c ? <ChevronMark className={classes("absolute top-1/2 left-full size-2.5 -translate-y-1/2", state.reverse ? "rotate-90" : "-rotate-90")} /> : null}
                  </button>
                </th>
              ))}
              <th aria-label={t("Evidence")} />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map((row) => {
              const r = row.run;
              const chosen = compare.includes(r.id);
              return (
                <tr key={r.id} data-selected={r.experimentId === current}>
                  <td>
                    <Checkbox
                      aria-label={row.name + " · " + r.id}
                      checked={chosen}
                      onCheckedChange={() => selected(chosen ? compare.filter((id) => id !== r.id) : [...compare, r.id])}
                    />
                  </td>
                  {visible.map((k) => (
                    <td key={k} data-column={k}>
                      {k === "name" ? (
                        <button
                          type="button"
                          className="run-title"
                          title={row.command}
                          aria-current={r.experimentId === current ? "true" : undefined}
                          onClick={() => {
                            expand(false);
                            choose(r.experimentId);
                            document.querySelector(".record-header")?.scrollIntoView({ block: "nearest" });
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
                            type="button"
                            title={String(row.metric)}
                            onClick={() => {
                              expand(false);
                              inspect({ runId: r.id, field: r.analysisCheck?.spec?.score, value: row.metric });
                            }}
                          >
                            {scoreCell(row.metric)}
                          </button>
                        )
                      ) : k === "updatedAt" ? (
                        <span title={whenFull(r.updatedAt)}>{when(r.updatedAt)}</span>
                      ) : k === "version" ? (
                        row.version ? `v${row.version}` : "—"
                      ) : (
                        (row[k] ?? "—")
                      )}
                    </td>
                  ))}
                  <td>
                    <button
                      type="button"
                      className="run-evidence"
                      aria-pressed={inspected?.runId === r.id}
                      onClick={() => {
                        expand(false);
                        inspect({ runId: r.id });
                      }}
                    >
                      {t("Evidence")}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length ? null : <p className="px-2.5 py-3 text-xs text-muted-foreground">{t("Nothing matches.")}</p>}
      </div>
      {shown < rows.length ? (
        <Button variant="ghost" size="small" className="-ml-2.75 justify-self-start text-muted-foreground" onClick={() => more(shown + 50)}>
          {t("Show {count} more", { count: Math.min(50, rows.length - shown) })}
        </Button>
      ) : null}
      {picked.length ? (
        <div className="study-actions pick-bar" role="group" aria-label={t("{count} selected", { count: picked.length })}>
          <span className="mr-1 text-xs text-muted-foreground">{t("{count} selected", { count: picked.length })}</span>
          <Button variant="outline" size="small" disabled={picked.length !== 2} onClick={() => show(!pair)}>
            {t("Compare two runs")}
          </Button>
          <Button
            variant="outline"
            size="small"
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
            onClick={() =>
              void (async () => {
                try {
                  const path = "exports/runs-" + crypto.randomUUID() + ".json";
                  await desktop.research.exportFile(project, path, JSON.stringify(picked, null, 2));
                  notify(t("Written to {path} in the project.", { path }), "good");
                } catch (e) {
                  notify(messageOf(e));
                }
              })()
            }
          >
            {t("Export selection")}
          </Button>
          <Button
            variant="outline"
            size="small"
            onClick={() => {
              expand(false);
              navigate("map");
            }}
          >
            {t("Branch from a baseline")}
          </Button>
          <span className="flex-1" />
          <Button variant="ghost" size="small" className="text-muted-foreground" onClick={() => selected([])}>
            {t("Clear selection")}
          </Button>
        </div>
      ) : null}
      {picked.length > 1 && picked.length <= 8 && picked.every((r) => r.status === "completed" && r.sealIntact !== false) ? (
        <SelectionStats key={picked.map((r) => r.id + r.revision).join("-")} project={project} runs={picked} />
      ) : null}
      {pair && picked.length === 2 ? (
        <div className="setup">
          <ComparisonPanel
            key={compare.join(",")}
            projectId={project}
            runs={picked}
            notify={notify}
            go={(s) => (s === "Studio" ? navigate("study") : navigate(s))}
            initialOpen
          />
        </div>
      ) : null}
    </section>
  );
}

/** Summaries are loaded only for a small explicit selection. Never imply paired comparability from matching column names. */
function SelectionStats({ project, runs }: { project: string; runs: ExperimentRun[] }) {
  const { inspect, lists } = useStudy();
  const models = lists.models ?? [];
  const nameOf = (id: string) => {
    const model = models.find((item) => item.id === id);
    return model?.name || model?.source || id;
  };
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
  if (!stats) return <p role="status" className="text-xs text-muted-foreground">{problem || t("Loading…")}</p>;
  // Run by run as they were chosen, and in each the models from parent to child, as the score chart has them.
  const order = lineageOrder(models).map((item) => item.model.id);
  const place = (list: string[], id: string | undefined) => (id && list.includes(id) ? list.indexOf(id) : list.length);
  const chosen = runs.map((run) => run.id);
  const rows = [...stats.rows].sort((a, b) => place(chosen, a.id) - place(chosen, b.id) || place(order, a.model ?? undefined) - place(order, b.model ?? undefined));
  return (
    <div>
      <h3 className="text-sm font-semibold">{t("Descriptive means by run and model")}</h3>
      <p className="mb-2 text-xs text-muted-foreground">{t("Use paired comparison to check whether inputs match.")}</p>
      <div className="results-scroll">
        <table className="study-table">
          <thead>
            <tr>
              <th>{t("Run")}</th>
              <th className="text-left!">{t("Model")}</th>
              <th>n</th>
              {stats.metrics.map((m) => (
                <th key={m}>{m}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="font-mono text-xs" title={r.id}>{r.id.slice(-8)}</td>
                <td className="text-left!" title={r.model ?? undefined}>{r.model ? nameOf(r.model) : "—"}</td>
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
                        {scoreCell(v)}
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
