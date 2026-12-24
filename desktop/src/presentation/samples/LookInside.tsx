import { useState } from "react";
import { desktop } from "../../application/desktop.js";
import { when, whenFull } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import type { ActivationView, ModelNode } from "../../domain/research.js";
import { Button } from "../ui/base/Button.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { classes } from "../ui/base/classes.js";
import { messageOf } from "../ui/Parts.js";

const service = desktop.research;

/** What the runtime answered: activations, or why there are none. */
type Answer = { kind: "view"; view: ActivationView } | { kind: "unavailable"; reason: string } | null;

function unavailable(error: unknown): Answer {
  const message = messageOf(error);
  return { kind: "unavailable", reason: message };
}

/**
 * Inside a sample: the activations a run captured at each layer, and a patch of one layer from one model into another. Both
 * are asked of the runtime, which runs them in the project's own Python environment and keeps the result with the sample.
 */
export function LookInside(props: { projectId: string; runId: string; sampleId: string; modelId: string | null; candidates?: (string | null)[]; models: ModelNode[]; notify: (message: string) => void }) {
  const { projectId, runId, sampleId, models } = props;
  // The models this sample was run on, when the caller knows them; the one the caller named is first.
  const candidates = [...new Set([props.modelId, ...(props.candidates ?? [])])].filter((id): id is string => Boolean(id));
  const [modelId, setModelId] = useState<string | null>(props.modelId);
  const [answer, setAnswer] = useState<Answer>(null);
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState("");
  const [layer, setLayer] = useState("6");
  const nameOf = (id: string | null) => {
    const model = models.find((item) => item.id === id);
    return model ? model.name || model.source : t("the run's model");
  };

  async function compare() {
    setBusy(true);
    try {
      setAnswer({ kind: "view", view: await service.activations(projectId, runId, sampleId, modelId) });
    } catch (error) {
      setAnswer(unavailable(error));
    } finally {
      setBusy(false);
    }
  }

  async function patch() {
    if (!source || !modelId) return;
    setBusy(true);
    try {
      setAnswer({ kind: "view", view: await service.intervene(projectId, { runId, sampleId, sourceModelId: source, targetModelId: modelId, layer: Number(layer) }) });
    } catch (error) {
      setAnswer(unavailable(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-muted-foreground">{t("Runs with the Python the experiment's command names, in float32. The result is saved with the run and answered from there when asked again.")}</p>
      <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
        <div className="flex max-w-full flex-wrap items-end gap-2">
          {candidates.length > 1 ? (
            <Choice label={t("Model")} className="w-52" value={modelId ?? ""} options={candidates.map((id) => ({ value: id, label: nameOf(id) }))} onChange={(chosen) => { setModelId(chosen || null); setAnswer(null); }} />
          ) : null}
          <Button variant="outline" disabled={busy} onClick={() => void compare()}>
            {busy ? t("Running…") : t("Read activations at every layer")}
          </Button>
        </div>
        <div className="flex max-w-full flex-wrap items-end gap-2">
          <Choice label={t("Patch from")} className="w-52" placeholder={t("Choose a model")} value={source} options={models.filter((model) => model.id !== modelId).map((model) => ({ value: model.id, label: model.name || model.source }))} onChange={setSource} />
          <Field label={t("Patch layer")} className="w-20">
            <Input value={layer} inputMode="numeric" onChange={(event) => setLayer(event.target.value.replace(/\D/g, ""))} />
          </Field>
          <Button variant="outline" disabled={busy || !source || !modelId || !layer} onClick={() => void patch()}>
            {t("Patch into {model}", { model: nameOf(modelId) })}
          </Button>
        </div>
      </div>
      {answer?.kind === "unavailable" ? <Notice tone="wait">{answer.reason}</Notice> : null}
      {answer?.kind === "view" ? (
        <>
          <ActivationGrid caption={answer.view.top !== undefined ? t("{measure}, layer by token; the model ends on {top}", { measure: answer.view.measure, top: JSON.stringify(answer.view.top) }) : t("{measure}, layer by token", { measure: answer.view.measure })} tokens={answer.view.tokens} layers={answer.view.layers} widest={widestOf(answer.view.layers, answer.view.patched?.layers ?? [])} />
          {answer.view.patched ? (
            <ActivationGrid caption={t("The same with the residual stream after layer {layer} taken from {source}, so layers up to {layer} are its and the rest stay; it then ends on {top}", { layer: answer.view.patched.layer, source: nameOf(answer.view.patched.sourceModelId), top: JSON.stringify(answer.view.patched.top) })} tokens={answer.view.tokens} layers={answer.view.patched.layers} widest={widestOf(answer.view.layers, answer.view.patched.layers)} />
          ) : null}
          {answer.view.recordedAt ? <p className="text-xs text-muted-foreground" title={whenFull(answer.view.recordedAt)}>{t("Recorded {when} and kept with the run.", { when: when(answer.view.recordedAt) })}</p> : null}
        </>
      ) : null}
    </div>
  );
}

/** The furthest from zero that any of these readings goes, where grids are read against each other and share a scale. */
export function widestOf(...readings: ActivationView["layers"][]): number {
  return Math.max(...readings.flat().flatMap((row) => row.values.map(Math.abs)), Number.EPSILON);
}

/**
 * Layers down, tokens across, each cell as strong as its value is large: a neutral cell is nothing, and in a signed grid
 * the two directions have a color each. The numbers are in each cell's name and title, in the scale, and in the line
 * under the grid for the cell pointed at, so nothing rests on color.
 */
export function ActivationGrid(props: { caption: string; tokens: string[]; layers: ActivationView["layers"]; signed?: boolean; quietAtOrBelow?: number; widest?: number }) {
  const { tokens, layers, signed, quietAtOrBelow } = props;
  const [at, setAt] = useState<{ row: number; column: number } | null>(null);
  const widest = props.widest ?? widestOf(layers);
  const most = widest.toFixed(2);
  const nameOf = (row: number, column: number) => t("layer {layer}, {token}: {value}", { layer: layers[row]?.layer ?? "", token: tokens[column] ?? column, value: layers[row]?.values[column]?.toFixed(3) ?? "" });
  /** The heading of a row or a column, in ink while one of its cells is pointed at. */
  const heading = (on: boolean) => classes("py-0.5 font-normal! whitespace-nowrap", on ? "text-foreground!" : "text-muted-foreground");
  return (
    <figure className="m-0 flex flex-col gap-2">
      <figcaption className="max-w-[46rem] text-xs text-pretty text-muted-foreground">{props.caption}</figcaption>
      <div className="overflow-x-auto">
        <table className="text-2xs" aria-label={props.caption} onPointerLeave={() => setAt(null)}>
          <thead>
            <tr>
              <th scope="col" className={classes(heading(false), "pr-3 text-right")}>{t("Layer")}</th>
              {tokens.map((token, column) => (
                <th scope="col" key={`${column}-${token}`} className={classes(heading(at?.column === column), "px-1 text-center")}>
                  <code>{token}</code>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {layers.map((row, index) => (
              <tr key={row.layer}>
                <th scope="row" className={classes(heading(at?.row === index), "pr-3 text-right tabular-nums")}>{row.layer}</th>
                {row.values.map((value, column) => {
                  // No further from zero than the control went, so it says nothing: an outline, not a fill.
                  const quiet = quietAtOrBelow !== undefined && Math.abs(value) <= quietAtOrBelow;
                  return (
                    <td key={column} title={nameOf(index, column)} className="p-px" onPointerEnter={() => setAt({ row: index, column })}>
                      <span role="img" aria-label={value.toFixed(3)} className={classes("block h-5 min-w-5 overflow-hidden rounded-[3px] hover:ring-1 hover:ring-foreground", quiet ? "border border-border" : "bg-muted")}>
                        {quiet ? null : <span className={classes("block h-full", signed && value < 0 ? "bg-destructive" : "bg-series-1")} style={{ opacity: Math.abs(value) / widest }} />}
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-2xs text-muted-foreground tabular-nums" aria-hidden="true">
        <span className="flex items-center gap-2">
          {signed ? `−${most}` : "0"}
          <span className="h-2 w-28 rounded-full" style={{ background: signed ? "linear-gradient(90deg, var(--off), var(--card-solid), var(--series-1))" : "linear-gradient(90deg, var(--card-solid), var(--series-1))" }} />
          {most}
        </span>
        {quietAtOrBelow === undefined ? null : (
          <span className="flex items-center gap-1.5">
            <span className="size-3 rounded-[3px] border border-input" />
            {`≤ ${quietAtOrBelow.toFixed(2)}`}
          </span>
        )}
        <span className="text-foreground">{at ? nameOf(at.row, at.column) : ""}</span>
      </div>
    </figure>
  );
}
