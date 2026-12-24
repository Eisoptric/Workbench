import { Fragment, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { comparisonText, earlierSweeps, EVALUATION_FIELD_LABELS, heldFixed, lineageRows, mechanismOf, restoreMeasureText, runHasResults, scoreCell, type Comparison, type EvaluationSpec, type InsideItem, type ModelNode, type ModelSummary, type RunLabels } from "../../domain/research.js";
import { Heading } from "../home/Row.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { Button } from "../ui/base/Button.js";
import { Card } from "../ui/base/Card.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { Textarea } from "../ui/base/Textarea.js";
import { classes } from "../ui/base/classes.js";
import { PlusMark } from "../ui/Icons.js";
import { Empty, Loading, Page, messageOf } from "../ui/Parts.js";
import { Split } from "../ui/Split.js";
import { useRecords } from "../ui/useRecords.js";

const service = desktop.research;
/** Small quiet text. */
const MUTED = "text-xs text-muted-foreground";
/** A heading in the details, and the facts under it: their names in one column, their values in the next, on one line, or under each other in a narrow pane. */
const DETAIL_TITLE = "mt-6 mb-1.5 text-sm font-semibold";
const FACTS = "grid grid-cols-[104px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-sm wrap-anywhere *:odd:text-xs *:odd:text-muted-foreground [&_code]:text-xs @max-[250px]:grid-cols-1 @max-[250px]:gap-y-0 @max-[250px]:*:even:mb-2";
/** What a Reference model or Parent choice holds while none is chosen, since a choice cannot hold an empty string. */
const NONE = "__none";

/** The line's measures: a row's height, where in it the dot stands, the first level's place, and how far in a level goes. */
const ROW = 40;
const MIDDLE = 20.5;
const FIRST = 5.5;
const LEVEL = 20;
/** From a dot's middle to its edge. */
const REACH = 4;

/**
 * The line that joins a model to the one it came from: down a column while a line of checkpoints goes on, and across to
 * the next column where one branches. Drawn from the rows alone; the details say it in words, as the model's parent.
 */
function Track({ rows, index, measured }: { rows: ReturnType<typeof lineageRows>; index: number; measured: boolean }) {
  const { depth, branch, model } = rows[index];
  const next = rows[index + 1];
  const x = (level: number) => FIRST + level * LEVEL;
  // A column to the left is passed through while a later row still branches off it.
  const passes = (level: number) => {
    for (const later of rows.slice(index + 1)) {
      if (later.depth <= level) return false;
      if (later.depth === level + 1 && later.branch) return true;
    }
    return false;
  };
  const down = next && (next.depth > depth || (next.depth === depth && !next.branch && next.model.parentId === model.id));
  const up = index > 0 && !branch && rows[index - 1].model.id === model.parentId;
  return (
    <svg className="lineage-track" width={x(depth) + REACH + 1} height={ROW} aria-hidden="true">
      {Array.from({ length: depth }, (_, level) => (passes(level) ? <path key={level} d={`M${x(level)} 0V${ROW}`} /> : null))}
      {branch ? <path d={`M${x(depth - 1)} 0V${MIDDLE - 7}a7 7 0 0 0 7 7H${x(depth) - REACH}`} /> : null}
      {up ? <path d={`M${x(depth)} 0V${MIDDLE - REACH}`} /> : null}
      {down ? <path d={`M${x(depth)} ${MIDDLE + REACH}V${ROW}`} /> : null}
      <circle cx={x(depth)} cy={MIDDLE} r="3.5" data-measured={measured || undefined} />
    </svg>
  );
}

/** What a model's newest run found, and how much of it a person has looked at. */
interface Latest {
  runId: string;
  versionId: string;
  experimentId: string;
  summary: ModelSummary;
  /** Scored samples of this model not labeled yet. */
  toReview: number;
}

/** Each model's newest run with results. */
async function latestResults(projectId: string): Promise<Record<string, Latest>> {
  const runs = (await service.runs(projectId)).items.filter((run) => runHasResults(run.status));
  const latest: Record<string, Latest> = {};
  const labels: Record<string, RunLabels> = {};
  for (const run of runs) {
    const summary = await service.summary(projectId, run.id);
    for (const model of summary.models) {
      if (!model.modelId) continue;
      labels[run.id] ??= await service.labels(projectId, run.id);
      const labeled = Object.values(labels[run.id].labels).filter((item) => (item.modelId ?? null) === model.modelId).length;
      const errors = Object.values(model.errors).reduce((sum, count) => sum + count, 0);
      latest[model.modelId] = { runId: run.id, versionId: summary.versionId, experimentId: run.experimentId, summary: model, toReview: Math.max(0, model.samples - errors - labeled) };
    }
  }
  return latest;
}

/** The first score a summary holds, for showing one number on a node. */
function firstScore(latest: Latest | undefined): { name: string; mean: number | null } | null {
  const [entry] = Object.entries(latest?.summary.scores ?? {});
  return entry ? { name: entry[0], mean: entry[1].mean } : null;
}

/** How a model stands: whether its newest score can be read beside its parent's, whether its weights can change, and what is left to do on it. */
function standingOf(model: ModelNode, latest: Latest | undefined, compared: Comparison | undefined): { health: string; text: string } | null {
  if (compared?.result === "not_comparable") return { health: "wait", text: t("Not comparable") };
  if (compared?.result === "unknown") return { health: "none", text: t("Cannot tell") };
  if (model.floating) return { health: "wait", text: t("Revision not fixed") };
  if (latest?.toReview) return { health: "none", text: t("{count} to review", { count: latest.toReview }) };
  return firstScore(latest) ? { health: "done", text: t("Evaluated") } : null;
}

/** From checkpoints to branches, each with what was last measured on it. */
export function Lineage(props: ScreenProps) {
  const projectId = props.project.id;
  const { value, refresh } = useRecords(
    async () => {
      const models = (await service.models(projectId)).items;
      const latest = await latestResults(projectId);
      const versions = (await service.versions(projectId)).items;
      const titles = Object.fromEntries((await service.experiments(projectId)).items.map((draft) => [draft.id, draft.title]));
      // What was looked at inside each model's newest run.
      const inside: Record<string, InsideItem[]> = {};
      for (const runId of new Set(Object.values(latest).map((item) => item.runId))) inside[runId] = (await service.insideList(projectId, runId)).items;
      // A node compares with its parent only if both were measured the same way.
      const compared: Record<string, Comparison> = {};
      for (const model of models) {
        const own = latest[model.id];
        const parent = model.parentId ? latest[model.parentId] : undefined;
        if (own && parent) {
          compared[model.id] = own.versionId === parent.versionId ? { result: "comparable", differs: [], missing: [] } : await service.compare(projectId, parent.versionId, own.versionId);
        }
      }
      // What the newest measurements hold fixed: the fields every compared pair shares.
      const specs = Object.values(latest).map((item) => versions.find((version) => version.id === item.versionId)?.evaluation ?? null);
      const fixed = specs.length ? heldFixed(specs[0], { result: "comparable", differs: [], missing: [] }).filter((field) => specs.every((spec) => JSON.stringify(spec?.[field.field as keyof EvaluationSpec]) === JSON.stringify(specs[0]?.[field.field as keyof EvaluationSpec]))) : [];
      return { models, latest, compared, fixed, inside, titles };
    },
    props.notify,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ source: "", name: "", weightsRevision: "", parentId: "", trainingData: "", referenceId: "", producedBy: "" });
  const [note, setNote] = useState<string | null>(null);
  const models = value?.models ?? [];
  const current = models.find((item) => item.id === selected) ?? models.at(-1);

  async function add() {
    try {
      const added = await service.addModel(projectId, {
        source: form.source.trim(),
        name: form.name.trim() || undefined,
        weightsRevision: form.weightsRevision.trim() || undefined,
        parentId: form.parentId || undefined,
        trainingData: form.trainingData.trim() || undefined,
        referenceId: form.referenceId || undefined,
        producedBy: form.producedBy.trim() || undefined,
      });
      setForm({ source: "", name: "", weightsRevision: "", parentId: added.id, trainingData: "", referenceId: "", producedBy: "" });
      setSelected(added.id);
      setAdding(false);
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    }
  }

  const nameOf = (model: ModelNode) => model.name || model.source;
  /** The name of the model with an id, or the id itself when no such model is recorded. */
  const nameOfId = (id: string) => {
    const model = models.find((item) => item.id === id);
    return model ? nameOf(model) : id;
  };

  const field = (key: keyof typeof form, label: string, className: string) => (
    <Field label={label} className={className}>
      <Input value={form[key]} autoFocus={key === "source"} onChange={(event) => setForm({ ...form, [key]: event.target.value })} />
    </Field>
  );
  const modelChoice = (key: "referenceId" | "parentId", label: string) => (
    <Choice
      label={label}
      className="col-span-2 @max-[600px]:col-span-1"
      value={form[key] || NONE}
      options={[{ value: NONE, label: t("None") }, ...models.map((model) => ({ value: model.id, label: nameOf(model) }))]}
      onChange={(chosen) => setForm({ ...form, [key]: chosen === NONE ? "" : chosen })}
    />
  );

  // The one score the list shows, named above it when the models agree on which.
  const scoreNames = new Set(models.map((model) => firstScore(value?.latest[model.id])?.name).filter(Boolean));
  const scoreName = scoreNames.size === 1 ? [...scoreNames][0] : null;
  const measured = current ? value?.latest[current.id] : undefined;
  const parent = current?.parentId ? models.find((item) => item.id === current.parentId) : undefined;

  async function saveNote() {
    if (!current || note === null) return;
    try {
      await service.updateModel(projectId, current, { note: note.trim() });
      setNote(null);
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    }
  }

  const details = current ? (
    <div className="@container flex-1 overflow-auto bg-panel px-4 pt-4 pb-8" data-tour="lineage-details">
      <p className={MUTED}>
        {current.parentId ? (current.referenceId ? t("Policy") : t("Branch")) : t("Base model")}
        {current.floating ? "" : ` · ${t("pinned weights")}`}
      </p>
      <h2 className="mt-0.5 font-mono text-base font-medium wrap-anywhere">{nameOf(current)}</h2>
      <Button
        variant="outline"
        size="small"
        className="mt-3 mb-5"
        onClick={() => {
          setForm({ source: "", name: "", weightsRevision: "", parentId: current.id, trainingData: "", referenceId: "", producedBy: "" });
          setAdding(true);
        }}
      >
        {t("Branch from here")}
      </Button>
      <div className={FACTS}>
        <span>{t("Source")}</span>
        <code>{current.source}</code>
        <span>{t("Revision")}</span>
        {current.floating ? <span className="health-wait whitespace-normal!">{t("Not fixed, so it can change")}</span> : <code>{current.weightsRevision}</code>}
        <span>{t("Parent")}</span>
        <span title={parent?.source}>{parent ? <code>{nameOf(parent)}</code> : t("None")}</span>
        <span>{t("Reference model")}</span>
        <span>{current.referenceId ? <code>{nameOfId(current.referenceId)}</code> : t("None")}</span>
        <span>{t("Produced by")}</span>
        <span>{current.producedBy ?? t("Not recorded")}</span>
        <span>{t("Training data")}</span>
        <span>{current.trainingData ?? t("Not recorded")}</span>
      </div>
      {value?.compared[current.id] && value.compared[current.id].result !== "comparable" ? (
        <Notice tone="wait" className="mt-4">
          {t("{comparison} from its parent. Measure it the same way, or start a new experiment.", { comparison: comparisonText(value.compared[current.id]) })}
        </Notice>
      ) : null}

      <h2 className={DETAIL_TITLE}>{t("Behavior")}</h2>
      {measured ? (
        <>
          <div className={FACTS}>
            {Object.entries(measured.summary.scores).map(([name, score]) => (
              <Fragment key={name}>
                <span>{name}</span>
                <span className="tabular-nums">
                  {scoreCell(score.mean)} <span className={classes(MUTED, "ml-1.5")}>n = {score.count}</span>
                </span>
              </Fragment>
            ))}
            <span>{t("Run")}</span>
            <span title={measured.runId}>
              {value?.titles[measured.experimentId]} <code className="text-muted-foreground">{measured.runId.slice(-8)}</code>
            </span>
            <span>{t("Review")}</span>
            <span>{measured.toReview ? t("{count} samples to review", { count: measured.toReview }) : t("Every scored sample labeled")}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4">
            <button
              type="button"
              className="scope-link text-xs!"
              onClick={() => {
                service.open(projectId, { kind: "sample", runId: measured.runId });
                props.go("Samples");
              }}
            >
              {t("Open samples at this node")}
            </button>
            <button type="button" className="scope-link text-xs!" onClick={() => props.go("Experiments")}>
              {t("Open its experiment")}
            </button>
          </div>
        </>
      ) : (
        <p className={MUTED}>{t("No run has named this model. A run names one with each sample's modelId.")}</p>
      )}

      <h2 className={DETAIL_TITLE}>{t("Mechanism")}</h2>
      <Mechanism items={measured ? (value?.inside[measured.runId] ?? []) : []} modelId={current.id} nameOf={nameOfId} />

      <div className={classes(DETAIL_TITLE, "flex items-baseline justify-between gap-3")}>
        <h2 className="text-sm">{t("Your note")}</h2>
        {note === null ? (
          <button type="button" className="scope-link min-h-0! text-xs!" onClick={() => setNote(current.note ?? "")}>
            {current.note ? t("Edit note") : t("Write one")}
          </button>
        ) : null}
      </div>
      {note === null ? (
        <p className={classes("text-sm whitespace-pre-wrap", !current.note && "text-xs text-muted-foreground")}>{current.note || t("No note yet.")}</p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void saveNote();
          }}
        >
          <Textarea aria-label={t("Your note on this model")} rows={3} value={note} onChange={(event) => setNote(event.target.value)} />
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="submit" variant="outline" size="small">
              {t("Save")}
            </Button>
            <Button variant="ghost" size="small" onClick={() => setNote(null)}>
              {t("Cancel")}
            </Button>
          </div>
        </form>
      )}
    </div>
  ) : null;

  return (
    <Split id="lineage" side="right" size={320} minimum={240} label={t("Model details")} open={!value || Boolean(current)} pane={details ?? <div className="flex-1 bg-panel" />}>
      <Page title={t("Model lineage")} lead={t("From checkpoints to fine-tuned and preference-trained branches. The app records where weights are, and does not copy them.")}>
        {!value ? <Loading /> : null}
        {value && models.length === 0 && !adding ? (
          <Empty inPage title={t("No models yet")} action={<Button data-tour="lineage-add" onClick={() => setAdding(true)}>{t("Add the first model")}</Button>}>
            {t("Add a checkpoint to start a lineage.")}
          </Empty>
        ) : null}
        {models.length || adding ? (
          <Heading
            action={
              adding ? null : (
                <Button variant="outline" size="small" className="font-sans" data-tour="lineage-add" onClick={() => setAdding(true)}>
                  <PlusMark className="-ml-0.5 size-3.5" />
                  {t("Add a model")}
                </Button>
              )
            }
          >
            {t("Models")}
          </Heading>
        ) : null}

        {/* Where the button was that opens it, so that it is in sight however long the tree is. */}
        {adding ? (
          <form
            className="mt-1 mb-4 grid grid-cols-6 items-end gap-3 rounded-lg bg-card p-4 @max-[600px]:grid-cols-2"
            data-tour="lineage-add"
            onSubmit={(event) => {
              event.preventDefault();
              if (form.source.trim()) void add();
            }}
          >
            <h3 className="col-span-full text-sm font-semibold">{t("Add a model")}</h3>
            {field("source", t("Source (name or local path)"), "col-span-4 @max-[600px]:col-span-2")}
            {field("weightsRevision", t("Revision"), "col-span-2 @max-[600px]:col-span-1")}
            {field("name", t("Name"), "col-span-2 @max-[600px]:col-span-1")}
            {modelChoice("parentId", t("Parent"))}
            {modelChoice("referenceId", t("Reference model"))}
            {field("trainingData", t("Training data"), "col-span-3 @max-[600px]:col-span-2")}
            {field("producedBy", t("Produced by (a script, a training run, a release)"), "col-span-3 @max-[600px]:col-span-2")}
            <div className="col-span-full flex flex-wrap gap-2 pt-1">
              <Button type="submit" disabled={!form.source.trim()}>
                {t("Add")}
              </Button>
              <Button variant="ghost" onClick={() => setAdding(false)}>
                {t("Cancel")}
              </Button>
            </div>
          </form>
        ) : null}

        {models.length ? (
          <div className="lineage-tree" role="group" aria-label={t("Models, each under the one it came from")}>
            <div className="lineage-row h-9 text-xs font-medium text-muted-foreground" aria-hidden="true">
              <span>{t("Model")}</span>
              <span>{t("Training data")}</span>
              <span className="truncate text-right">{scoreName ?? t("Score")}</span>
              <span>{t("Status")}</span>
            </div>
            {lineageRows(models).map(({ model }, index, rows) => {
              const latest = value?.latest[model.id];
              const score = firstScore(latest);
              const standing = standingOf(model, latest, value?.compared[model.id]);
              return (
                <button type="button" key={model.id} aria-pressed={model.id === current?.id} className="lineage-row" title={[nameOf(model), standing?.text].filter(Boolean).join(" · ")} onClick={() => setSelected(model.id)}>
                  <span className="flex min-w-0 items-center gap-2">
                    <Track rows={rows} index={index} measured={Boolean(score)} />
                    <span className="min-w-0 truncate font-mono text-xs">{nameOf(model)}</span>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{model.trainingData}</span>
                  <span className={classes("truncate text-right text-sm tabular-nums", !score && "text-muted-foreground")} title={score ? score.name : undefined}>
                    {scoreCell(score?.mean)}
                  </span>
                  <span className="flex min-w-0 overflow-hidden text-xs">
                    {standing ? <span className={"health-" + standing.health}>{standing.text}</span> : null}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        {models.length && value?.fixed.length ? (
          <Card className="mt-8">
            <h3 className="text-sm font-semibold">{t("Held fixed across the measured nodes")}</h3>
            <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-x-6 gap-y-3">
              {value.fixed.map((item) => (
                <div key={item.field}>
                  <dt className={MUTED}>{EVALUATION_FIELD_LABELS[item.field] ?? item.field}</dt>
                  <dd className="m-0 font-mono text-xs">{item.value}</dd>
                </div>
              ))}
            </dl>
          </Card>
        ) : null}
      </Page>
    </Split>
  );
}

/** What was patched into a model and what came back of it, and that features of two models are not one until it is shown. */
function Mechanism(props: { items: InsideItem[]; modelId: string; nameOf: (id: string) => string }) {
  const known = mechanismOf(props.items, props.modelId);
  const readings = props.items.filter((item) => item.kind === "reading" && item.current !== false && item.modelId === props.modelId).length;
  const earlier = earlierSweeps(props.items, props.modelId);
  return (
    <div className="flex flex-col gap-2.5">
      {known.length ? (
        <div className={FACTS}>
          {known.map((item, index) => {
            const found = { layers: item.layers.join(", "), restored: item.restored, of: item.of, measure: restoreMeasureText(item.measure) };
            return (
              <Fragment key={index}>
                <span>{t("From {model}", { model: item.sourceModelId ? props.nameOf(item.sourceModelId) : "?" })}</span>
                <span>
                  {item.layers.length === 1
                    ? t("Layer {layers} restores {restored} of {of} {measure}", found)
                    : item.layers.length
                      ? t("Layers {layers} restore {restored} of {of} {measure} (tied)", found)
                      : t("No layer restores any of {of} {measure}", found)}
                </span>
              </Fragment>
            );
          })}
        </div>
      ) : (
        <p className={MUTED}>{readings ? t("{count} activation readings, no patch yet.", { count: readings }) : t("No intervention is recorded at this node. Under Experiments, sweep every layer into it from another node; a sample's Look inside does one layer.")}</p>
      )}
      {earlier ? (
        <p className={MUTED}>{earlier === 1 ? t("1 earlier sweep came from a helper that has since changed. Kept with the run, not counted here; sweep again under Experiments.") : t("{count} earlier sweeps came from a helper that has since changed. Kept with the run, not counted here; sweep again under Experiments.", { count: earlier })}</p>
      ) : null}
      <p className={MUTED}>
        <span className="block font-medium text-foreground">{t("Feature alignment across nodes")}</span>
        {t("Not set. Features from different models are not treated as the same until you record how they were aligned and test them with an intervention.")}
      </p>
    </div>
  );
}
