import { useEffect, useState, type ReactNode } from "react";
import { desktop } from "../../application/desktop.js";
import { when, whenFull } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { ablationText, controlCeiling, featurePeaks, featuresText, FINDING_LABELS, promptPatchText, readingDifference, reconstructionIsPoor, restoredByLayer, signedText, strongestPatch, type ExperimentRun, type FeaturesView, type InsideItem, type ModelCompareView, type ModelNode, type PromptPatchView } from "../../domain/research.js";
import { ActivationGrid, widestOf } from "../samples/LookInside.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { Tabs, TabsList, TabsTrigger } from "../ui/base/Tabs.js";
import { Textarea } from "../ui/base/Textarea.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { Empty, messageOf, Page } from "../ui/Parts.js";
import { useRecords } from "../ui/useRecords.js";
import { InspectionSessionBuilder } from "./InspectionSession.js";
import { Artifacts } from "../experiments/Artifacts.js";

const service = desktop.research;
const VIEWS = ["Two prompts", "Two models", "Features", "Recorded"] as const;
type View = (typeof VIEWS)[number];
/** Each view's name, as it is shown. */
const VIEW_LABELS: Record<View, string> = { "Two prompts": t("Two prompts"), "Two models": t("Two models"), Features: t("Features"), Recorded: t("Recorded") };
const KIND_LABELS: Record<InsideItem["kind"], string> = { reading: t("Activations"), sweep: t("Layer sweep"), compare: t("Two models"), prompts: t("Two prompts"), features: t("Features") };

/** Small quiet text: what a form asks for, and what a result rests on. */
const MUTED = "text-xs text-muted-foreground";
/** Fields that share a row, with what they are for at its end. */
const FIELDS = "flex flex-wrap items-end gap-3";
/** What came back, under the form that asked for it. */
const RESULT = "mt-3 flex flex-col gap-4 border-t border-border pt-6";

/** A recorded look inside, with the run it is kept with. */
type Recorded = InsideItem & { runId: string };
/** A run or a standalone session supplies immutable model references to the same analysis controls. */
type InspectionSource = Pick<ExperimentRun, "id" | "createdAt"> & { title?: string; experimentId?: string };

/** Inside a model on prompts of your own, and everything already looked at in this project. A run supplies the Python and weights. */
export function Inspect(props: ScreenProps) {
  const projectId = props.project.id;
  const { value, refresh } = useRecords(
    async () => {
      const completed = (await service.runs(projectId)).items.filter((run) => run.status === "completed");
      const sessions = (await service.inspectionSessions(projectId)).items;
      const runs: InspectionSource[] = [...completed, ...sessions].sort((left, right) => left.createdAt < right.createdAt ? 1 : -1);
      const findings = (await service.findings(projectId)).items;
      const models = (await service.models(projectId)).items;
      const experiments = (await service.experiments(projectId)).items;
      const recorded: Recorded[] = [];
      for (const run of runs) for (const item of (await service.insideList(projectId, run.id)).items) recorded.push({ ...item, runId: run.id });
      recorded.sort((left, right) => ((left.recordedAt ?? "") < (right.recordedAt ?? "") ? 1 : -1));
      return { runs, models, experiments, recorded, sessions, findings };
    },
    props.notify,
  );
  const [view, setView] = useState<View>("Two prompts");
  // A sample the Samples screen sent here; taken once, so the form is the person's afterwards.
  const [sent] = useState(() => {
    const session = service.loadSession(projectId);
    if (session.inspect) service.saveSession(projectId, { ...session, inspect: undefined });
    return session.inspect ?? null;
  });
  const [runId, setRunId] = useState(sent?.runId ?? "");
  const runs = value?.runs ?? [];
  const models = value?.models ?? [];
  const chosenRun = runs.find((run) => run.id === runId) ?? runs[0] ?? null;

  const session = value?.sessions.find((item) => item.id === chosenRun?.id);
  const availableModels = session ? models.filter((model) => session.models.some((snapshot) => snapshot.modelId === model.id)).map((model) => {
    const snapshot = session.models.find((item) => item.modelId === model.id)!;
    return { ...model, source: snapshot.source, weightsRevision: snapshot.weightsRevision ?? undefined, name: snapshot.name || model.name };
  }) : models;
  const sessionFindings = value?.findings.filter((finding) => session && finding.inspectionIds?.includes(session.id)) ?? [];

  /** A run by its experiment's name and when it began, or a session by its own; its id, which nobody reads, stays under it. */
  const sourceName = (run: InspectionSource) => `${run.title ? t("Session: {title}", { title: run.title }) : (value?.experiments.find((item) => item.id === run.experimentId)?.title ?? t("Run"))} · ${when(run.createdAt)}`;

  const record = async (text: string, run: string) => {
    try {
      await service.addFinding(projectId, text, "observation", run.startsWith("inspection_") ? [] : [run], run.startsWith("inspection_") ? [run] : undefined);
      await refresh();
      props.notify(t("Recorded as an observation."), "good");
    } catch (error) {
      props.notify(messageOf(error));
    }
  };

  return (
    <Page title={t("Inspect")} lead={t("Look inside a model on prompts of your own. Prompts typed here are one case each, not a measurement: an experiment is what measures.")}>
      <InspectionSessionBuilder projectId={projectId} models={models} notify={props.notify} go={props.go} onCreated={(id) => { setRunId(id); void refresh(); }} />
      {!runs.length && value ? <p className="mt-4 text-muted-foreground">{t("Start an inspection session above, or use a completed experiment's Python and model references.")}</p> : null}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <Tabs value={view} onValueChange={(item) => setView(item as View)}>
          <TabsList aria-label={t("What to look at")}>
            {VIEWS.map((item) => (
              <TabsTrigger key={item} value={item}>
                {VIEW_LABELS[item]}
                {item === "Recorded" && value?.recorded.length ? <span className="tabular-nums">{value.recorded.length}</span> : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {view !== "Recorded" ? (
          <Choice
            label={t("Python and weights from")}
            className="flex-row items-center gap-2 whitespace-nowrap"
            triggerClassName="w-auto min-w-72 max-w-full"
            value={chosenRun?.id ?? ""}
            options={runs.map((run) => ({ value: run.id, label: sourceName(run), hint: run.id.slice(-8) }))}
            onChange={setRunId}
          />
        ) : null}
      </div>
      {session ? <p className={classes(MUTED, "mt-3")} title={session.models.map((model) => `${model.name || model.source} @ ${model.weightsRevision || t("floating")}`).join("\n")}>{t("Session Python: {python}. Models: {models}.", { python: session.python, models: session.models.map((model) => `${model.name || model.source} (${model.weightsRevision?.slice(0, 12) || t("floating")})`).join(", ") })} {session.note}</p> : null}
      {session?.archived ? <Notice tone="wait" className="mt-3">{t("This is archived evidence. Create a new inspection session with this machine's Python and models to compute new results.")}</Notice> : null}
      {view === "Two prompts" && chosenRun ? <TwoPrompts projectId={projectId} run={chosenRun} models={availableModels} sent={sent} notify={props.notify} onDone={refresh} onRecord={record} /> : null}
      {view === "Two models" && chosenRun ? <TwoModels projectId={projectId} run={chosenRun} models={availableModels} sent={sent} notify={props.notify} onDone={refresh} /> : null}
      {view === "Features" && chosenRun ? <Features projectId={projectId} run={chosenRun} models={availableModels} sent={sent} onDone={refresh} onRecord={record} /> : null}
      {view === "Recorded" ? <RecordedList items={value?.recorded ?? []} models={models} /> : null}
      {session ? (
        <div className="setup mt-10">
          {sessionFindings.map((finding) => (
            <div key={finding.id} className="finding">
              <p>{finding.text}</p>
              <div className="finding-source">{FINDING_LABELS[finding.kind]}</div>
            </div>
          ))}
          <Artifacts key={session.id} projectId={projectId} inspectionId={session.id} notify={props.notify} go={props.go} />
        </div>
      ) : null}
    </Page>
  );
}

/** A model's name, or its id when the project no longer has it. */
function modelName(models: ModelNode[], id: string | null | undefined): string {
  const model = models.find((item) => item.id === id);
  return model ? model.name || model.source : (id ?? t("the run's model"));
}

/** Chooses a model of the project. */
function ModelChoice(props: { label: string; models: ModelNode[]; value: string; onChange: (id: string) => void }) {
  const options = props.models.map((model) => ({ value: model.id, label: model.name || model.source }));
  return <Choice label={props.label} className="w-52" placeholder={t("Choose a model")} value={props.value} options={options} onChange={props.onChange} />;
}

/** One question to put to a model: what it asks, what it needs, and under them what came back. */
function Asking(props: { title: string; lead?: string; result?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-7 flex flex-col gap-4">
      <div className="flex max-w-[46rem] flex-col gap-4">
        <div>
          <h2 className="study-heading">{props.title}</h2>
          {props.lead ? <p className={classes(MUTED, "mt-1")}>{props.lead}</p> : null}
        </div>
        {props.children}
      </div>
      {props.result ? <div className={RESULT}>{props.result}</div> : null}
    </section>
  );
}

type Sent = { modelId: string | null; input: string; expected?: string; alternative?: string } | null;

/** A clean prompt patched into a corrupted one, at every layer and position. */
function TwoPrompts(props: { projectId: string; run: InspectionSource; models: ModelNode[]; sent: Sent; notify: (message: string) => void; onDone: () => Promise<void> | void; onRecord: (text: string, run: string) => Promise<void> }) {
  const [modelId, setModelId] = useState(props.sent?.modelId ?? "");
  const [clean, setClean] = useState(props.sent?.input ?? "");
  const [corrupted, setCorrupted] = useState("");
  const [expected, setExpected] = useState(props.sent?.expected ?? "");
  const [alternative, setAlternative] = useState(props.sent?.alternative ?? "");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<PromptPatchView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setProblem(null);
    try {
      setAnswer(await service.patchPrompts(props.projectId, props.run.id, { modelId, clean, corrupted, expected, alternative }));
      await props.onDone();
    } catch (error) {
      setAnswer(null);
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Asking
      title={t("Where does the answer come from?")}
      lead={t("The corrupted prompt runs with one layer and position restored from the clean prompt at a time. Both need the same number of tokens, so change a word for a word.")}
      result={answer ? <PatchResult view={answer} models={props.models} onRecord={(text) => props.onRecord(text, props.run.id)} /> : null}
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-3">
        <Field label={t("Clean prompt")}><Textarea value={clean} placeholder="When Mary and John went to the store, John gave a drink to" onChange={(event) => setClean(event.target.value)} /></Field>
        <Field label={t("Corrupted prompt")}><Textarea value={corrupted} placeholder="When Mary and John went to the store, Mary gave a drink to" onChange={(event) => setCorrupted(event.target.value)} /></Field>
      </div>
      <div className={FIELDS}>
        <ModelChoice label={t("Model")} models={props.models} value={modelId} onChange={setModelId} />
        <Field label={t("Expected word")} className="w-32"><Input value={expected} placeholder=" Mary" onChange={(event) => setExpected(event.target.value)} /></Field>
        <Field label={t("Against")} className="w-32"><Input value={alternative} placeholder=" John" onChange={(event) => setAlternative(event.target.value)} /></Field>
        <Button disabled={busy || !modelId || !clean.trim() || !corrupted.trim() || !expected || !alternative} onClick={() => void run()}>
          {busy ? t("Patching…") : t("Patch every layer and position")}
        </Button>
      </div>
      <p className={MUTED}>{t("Spaces count: a name in the middle of a sentence usually starts with one.")}</p>
      {problem ? <Notice tone="bad">{problem}</Notice> : null}
    </Asking>
  );
}

/** What a patch across prompts brought back, read against its control. */
function PatchResult(props: { view: PromptPatchView; models: ModelNode[]; onRecord?: (text: string) => Promise<void> }) {
  const { view } = props;
  const ceiling = controlCeiling(view);
  const best = strongestPatch(view);
  const toRows = (rows: number[][]) => rows.map((values, index) => ({ layer: view.layers[index] ?? index, values }));
  // The result and its control are read against each other, so a cell of either is as strong as its value is on one scale.
  const widest = widestOf(toRows(view.recovery), toRows(view.control));
  return (
    <>
      <p>
        {best ? t("Layer {layer} at {token} brings back {share}%.", { layer: best.layer, token: JSON.stringify(best.token), share: (best.recovery * 100).toFixed(1) }) : t("No layer and position brought back more than the control.")}{" "}
        <span className={MUTED}>{t("A random change of the same size moved at most {share}%.", { share: (ceiling * 100).toFixed(1) })}</span>
        <br />
        <span className={MUTED}>{t("Clean ends on {cleanTop}, margin {cleanMargin}. Corrupted ends on {corruptedTop}, margin {corruptedMargin}.", { cleanTop: JSON.stringify(view.cleanTop), cleanMargin: view.cleanMargin, corruptedTop: JSON.stringify(view.corruptedTop), corruptedMargin: view.corruptedMargin })}</span>
      </p>
      <ActivationGrid signed quietAtOrBelow={ceiling} caption={t("How much of the margin comes back, layer by token. Blue brings it back, red pushes it away, an outline is no further than the control went.")} tokens={view.tokens} layers={toRows(view.recovery)} widest={widest} />
      <details>
        <summary className="mb-2 text-xs text-muted-foreground">{t("The control")}</summary>
        <ActivationGrid signed caption={t("The same places given a random change of the same size as the difference between the prompts.")} tokens={view.tokens} layers={toRows(view.control)} widest={widest} />
      </details>
      {props.onRecord ? <Button variant="outline" className="self-start" onClick={() => void props.onRecord?.(promptPatchText(view, modelName(props.models, view.modelId)))}>{t("Record as an observation")}</Button> : null}
    </>
  );
}

/** Two models read on one prompt, and where they differ. */
function TwoModels(props: { projectId: string; run: InspectionSource; models: ModelNode[]; sent: Sent; notify: (message: string) => void; onDone: () => Promise<void> | void }) {
  const parentOf = (id: string | null | undefined) => props.models.find((model) => model.id === id)?.parentId ?? "";
  const [modelId, setModelId] = useState(props.sent?.modelId ?? "");
  const [otherModelId, setOtherModelId] = useState(parentOf(props.sent?.modelId));
  const [input, setInput] = useState(props.sent?.input ?? "");
  const [expected, setExpected] = useState(props.sent?.expected ?? "");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ModelCompareView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Choosing a child offers its parent, the comparison most often wanted.
  useEffect(() => {
    if (!otherModelId && modelId) setOtherModelId(parentOf(modelId));
  }, [modelId]);

  async function run() {
    setBusy(true);
    setProblem(null);
    try {
      setAnswer(await service.compareModels(props.projectId, props.run.id, { modelId, otherModelId, input, ...(expected ? { expected } : {}) }));
      await props.onDone();
    } catch (error) {
      setAnswer(null);
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Asking title={t("Where do two models part?")} result={answer ? <CompareResult view={answer} models={props.models} /> : null}>
      <Field label={t("Prompt")}><Textarea value={input} placeholder="When Mary and John went to the store, John gave a drink to" onChange={(event) => setInput(event.target.value)} /></Field>
      <div className={FIELDS}>
        <ModelChoice label={t("Model")} models={props.models} value={modelId} onChange={setModelId} />
        <ModelChoice label={t("Against")} models={props.models.filter((model) => model.id !== modelId)} value={otherModelId} onChange={setOtherModelId} />
        <Field label={t("Expected word, if any")} className="w-40"><Input value={expected} placeholder=" Mary" onChange={(event) => setExpected(event.target.value)} /></Field>
        <Button disabled={busy || !modelId || !otherModelId || !input.trim()} onClick={() => void run()}>
          {busy ? t("Reading…") : t("Read both")}
        </Button>
      </div>
      {problem ? <Notice tone="bad">{problem}</Notice> : null}
    </Asking>
  );
}

/** Both readings, and the first less the second. */
function CompareResult(props: { view: ModelCompareView; models: ModelNode[] }) {
  const { view, models } = props;
  const name = modelName(models, view.modelId);
  const other = modelName(models, view.otherModelId);
  const widest = widestOf(view.layers, view.otherLayers);
  return (
    <>
      <p>
        {t("{name} ends on {top}, {other} on {otherTop}.", { name, top: JSON.stringify(view.top), other, otherTop: JSON.stringify(view.otherTop) })} <span className={MUTED}>{view.measure}.</span>
      </p>
      <ActivationGrid signed caption={t("{name} less {other}. Blue is higher in {name}, red in {other}.", { name, other })} tokens={view.tokens} layers={readingDifference(view.layers, view.otherLayers)} />
      <ActivationGrid caption={name} tokens={view.tokens} layers={view.layers} widest={widest} />
      <ActivationGrid caption={other} tokens={view.tokens} layers={view.otherLayers} widest={widest} />
    </>
  );
}

/** Where an SAE comes from: a release of SAELens, or a folder. */
const SAE_SOURCES = [{ value: "release", label: t("SAELens release") }, { value: "path", label: t("Local folder") }];

/** One layer on one prompt read through a sparse autoencoder, with one feature set to zero if asked. */
function Features(props: { projectId: string; run: InspectionSource; models: ModelNode[]; sent: Sent; onDone: () => Promise<void> | void; onRecord: (text: string, run: string) => Promise<void> }) {
  const [modelId, setModelId] = useState(props.sent?.modelId ?? "");
  const [prompt, setPrompt] = useState(props.sent?.input ?? "");
  const [layer, setLayer] = useState("");
  const [source, setSource] = useState("release");
  const [release, setRelease] = useState("");
  const [saeId, setSaeId] = useState("");
  const [path, setPath] = useState("");
  const [expected, setExpected] = useState(props.sent?.expected ?? "");
  const [alternative, setAlternative] = useState(props.sent?.alternative ?? "");
  const [ablate, setAblate] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<FeaturesView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const named = source === "path" ? Boolean(path.trim()) : Boolean(release.trim() && saeId.trim());
  const margin = Boolean(expected && alternative);

  async function run() {
    setBusy(true);
    setProblem(null);
    try {
      setAnswer(await service.readFeatures(props.projectId, props.run.id, {
        modelId,
        prompt,
        layer: Number(layer),
        ...(source === "path" ? { saePath: path.trim() } : { saeRelease: release.trim(), saeId: saeId.trim() }),
        ...(margin ? { expected, alternative } : {}),
        ...(margin && ablate ? { ablate: Number(ablate) } : {}),
      }));
      await props.onDone();
    } catch (error) {
      setAnswer(null);
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Asking
      title={t("What does a sparse autoencoder find at this layer?")}
      lead={t("The SAE must have been made for this model's residual stream. Layer counts as in a patch: layer 7 is the stream leaving block 7, which SAELens calls blocks.8.hook_resid_pre or blocks.7.hook_resid_post.")}
      result={answer ? <FeaturesResult view={answer} models={props.models} onPick={margin ? (feature) => setAblate(String(feature)) : undefined} onRecord={(text) => props.onRecord(text, props.run.id)} /> : null}
    >
      <Field label={t("Prompt")}><Textarea value={prompt} placeholder="When Mary and John went to the store, John gave a drink to" onChange={(event) => setPrompt(event.target.value)} /></Field>
      <div className={FIELDS}>
        <ModelChoice label={t("Model")} models={props.models} value={modelId} onChange={setModelId} />
        <Field label={t("Layer")} className="w-20"><Input value={layer} inputMode="numeric" placeholder="7" onChange={(event) => setLayer(event.target.value.replace(/\D/g, ""))} /></Field>
      </div>
      <div className={FIELDS}>
        <Choice label={t("SAE from")} className="w-52" value={source} options={SAE_SOURCES} onChange={setSource} />
        {source === "path" ? (
          <Field label={t("Folder")} className="flex-[1_1_220px]"><Input value={path} placeholder="saes/layer-7" onChange={(event) => setPath(event.target.value)} /></Field>
        ) : (
          <>
            <Field label={t("Release")} className="flex-[1_1_160px]"><Input value={release} placeholder="gpt2-small-res-jb" onChange={(event) => setRelease(event.target.value)} /></Field>
            <Field label={t("SAE id")} className="flex-[1_1_200px]"><Input value={saeId} placeholder="blocks.8.hook_resid_pre" onChange={(event) => setSaeId(event.target.value)} /></Field>
          </>
        )}
      </div>
      <div className={FIELDS}>
        <Field label={t("Expected word, if any")} className="w-40"><Input value={expected} placeholder=" Mary" onChange={(event) => setExpected(event.target.value)} /></Field>
        <Field label={t("Against")} className="w-32"><Input value={alternative} placeholder=" John" onChange={(event) => setAlternative(event.target.value)} /></Field>
        <Field label={t("Feature to ablate, if any")} className="w-44"><Input value={ablate} inputMode="numeric" disabled={!margin} placeholder={margin ? t("a feature's id") : t("needs both words")} onChange={(event) => setAblate(event.target.value.replace(/\D/g, ""))} /></Field>
        <Button disabled={busy || !modelId || !prompt.trim() || !layer || !named || Boolean(expected) !== Boolean(alternative)} onClick={() => void run()}>
          {busy ? t("Reading…") : ablate && margin ? t("Read and ablate feature {feature}", { feature: ablate }) : t("Read features")}
        </Button>
      </div>
      {problem ? <Notice tone="bad">{problem}</Notice> : null}
    </Asking>
  );
}

/** A results table: hairlines between rows, words at the page's edge, numbers on the right. The words of a row are ink, as its numbers are. */
const TABLE = "text-xs [&_:is(th,td)]:py-1.5 [&_:is(th,td)]:pr-6 [&_:is(th,td)]:pl-0 [&_:is(th,td)]:text-left [&_:is(th,td)]:align-baseline [&_tbody_:is(th,td)]:border-t [&_tbody_:is(th,td)]:border-border [&_:is(th,td):last-child]:pr-0 [&_tbody_th]:font-normal! [&_tbody_th]:text-foreground!";
const NUMBER = "text-right! whitespace-nowrap tabular-nums";

/** How well a prompt was rebuilt, the features found by id with what activates them here, and an ablation read against its control. */
function FeaturesResult(props: { view: FeaturesView; models: ModelNode[]; onPick?: (feature: number) => void; onRecord?: (text: string) => Promise<void> }) {
  const { view, models } = props;
  const { reconstruction, sae } = view;
  const name = modelName(models, view.modelId);
  const peaks = featurePeaks(view);
  const explained = reconstruction.varianceExplained;
  return (
    <>
      <p>
        {explained === null ? t("One token has no variance to explain.") : t("The SAE explains {share}% of the variance on this prompt.", { share: (explained * 100).toFixed(1) })}{" "}
        <span className={MUTED}>{t("Relative error {error}, {count} features active per token. {name} ends on {top}.", { error: reconstruction.relativeError, count: reconstruction.meanActiveFeatures, name, top: JSON.stringify(view.top) })}</span>
      </p>
      {reconstructionIsPoor(view) ? <Notice tone="wait">{t("This SAE rebuilds the prompt poorly, so its features say little here. It may have been made for other weights.")}</Notice> : null}
      <p className={MUTED}>
        <code>{sae.path ?? `${sae.release} / ${sae.id}`}</code>: {sae.trainedOn ? t("reads {hook}, {width} features, trained on {data}.", { hook: sae.hookName, width: sae.width, data: sae.trainedOn }) : t("reads {hook}, {width} features.", { hook: sae.hookName, width: sae.width })}
        {sae.startTokenAdded ? ` ${t("A start token was added, as it was trained with.")}` : ""}
        {sae.centered ? ` ${t("The stream's mean over dimensions was removed, as it was trained without; the model's LayerNorms ignore it.")}` : ""}
        {reconstruction.tokensLeftOut ? ` ${reconstruction.tokensLeftOut === 1 ? t("1 special token is left out and left as it was.") : t("{count} special tokens are left out and left as they were.", { count: reconstruction.tokensLeftOut })}` : ""}
      </p>
      <FeatureEffects view={view} />
      <div className="overflow-x-auto">
        <table className={TABLE} aria-label={t("The strongest features at each token")}>
          <thead><tr><th scope="col">{t("Token")}</th><th scope="col">{t("Strongest features, with activation")}</th></tr></thead>
          <tbody>
            {view.tokens.map((token, position) => (
              <tr key={`${position}-${token}`}>
                <th scope="row" className="whitespace-nowrap"><code>{token}</code></th>
                <td>
                  <div className="flex flex-wrap gap-x-3">
                    {view.features[position]?.length ? view.features[position].map(({ feature, activation }) => (
                      <span key={feature} className="inline-grid grid-cols-[5ch_5ch] gap-x-2 text-right whitespace-nowrap tabular-nums">
                        {props.onPick ? <button type="button" className="run-link rounded-sm" aria-label={t("Choose feature {feature} to ablate", { feature })} onClick={() => props.onPick?.(feature)}>{feature}</button> : <code>{feature}</code>}
                        <span className="text-muted-foreground tabular-nums">{activation.toFixed(1)}</span>
                      </span>
                    )) : <span className="text-muted-foreground">{t("Not read")}</span>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary className="text-xs text-muted-foreground">{t("Each feature, and what activates it here")}</summary>
        <div className="mt-2 flex flex-col gap-1 pl-5 text-xs">
          {peaks.map((item) => <div key={item.feature}><code>{item.feature}</code> <span className="text-muted-foreground">{t("peaks at {peak}, at {tokens}", { peak: item.peak.toFixed(1), tokens: item.tokens.map((token) => JSON.stringify(token)).join(", ") })}</span></div>)}
        </div>
      </details>
      <p className={MUTED}>{t("A feature here is its number and the tokens above, not a name: a label would be a guess until it is tested. Numbers belong to this SAE on these weights, so features are not compared across models. One prompt is one case, not a measurement.")}</p>
      {props.onRecord ? <Button variant="outline" className="self-start" onClick={() => void props.onRecord?.(featuresText(view, name))}>{t("Record as an observation")}</Button> : null}
    </>
  );
}

/** What splicing the reconstruction did to the margin, and a feature set to zero beside its control. */
function FeatureEffects(props: { view: FeaturesView }) {
  const { margins, ablation, expected, alternative } = props.view;
  if (!margins) return null;
  const row = (what: string, margin: number, change: number) => (
    <tr>
      <th scope="row">{what}</th>
      <td className={NUMBER}>{margin}</td>
      <td className={NUMBER}>{signedText(change)}</td>
    </tr>
  );
  return (
    <>
      <div className="overflow-x-auto">
        <table className={TABLE} aria-label={t("The margin of {expected} over {alternative}", { expected: expected ?? "", alternative: alternative ?? "" })}>
          <thead>
            <tr>
              <th scope="col">{t("Margin of {expected} over {alternative}", { expected: JSON.stringify(expected), alternative: JSON.stringify(alternative) })}</th>
              <th scope="col" className={NUMBER}>{t("Margin")}</th>
              <th scope="col" className={NUMBER}>{t("Change")}</th>
            </tr>
          </thead>
          <tbody>
            <tr><th scope="row">{t("The model as it is")}</th><td className={NUMBER}>{margins.plain}</td><td /></tr>
            {row(t("Unmodified reconstruction spliced in, from the model as it is"), margins.spliced, margins.spliceChange)}
            {ablation ? row(t("Feature {feature} set to zero (activation up to {activation}), from the reconstruction", { feature: ablation.feature, activation: ablation.activation }), ablation.margin, ablation.change) : null}
            {ablation?.control ? row(t("Control: random feature {feature} set to zero (activation up to {activation}), from the reconstruction", { feature: ablation.control.feature, activation: ablation.control.activation }), ablation.control.margin, ablation.control.change) : null}
          </tbody>
        </table>
      </div>
      {ablation ? <p>{ablationText(props.view)}</p> : null}
    </>
  );
}

/** Everything looked at in this project, newest first, wherever it was asked. */
function RecordedList(props: { items: Recorded[]; models: ModelNode[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const keyOf = (item: Recorded) => `${item.runId}:${item.key ?? item.recordedAt}`;
  if (!props.items.length) return <Empty inPage title={t("Nothing recorded yet")}>{t("What you and the assistant look at inside a model is kept here, with the run it used.")}</Empty>;
  return (
    <div className="setup mt-6">
      {props.items.map((item) => {
        const key = keyOf(item);
        return (
          <details key={key} open={open === key} onToggle={(event) => { if (event.currentTarget.open) setOpen(key); else if (open === key) setOpen(null); }}>
            <summary>
              <span className="flex-none">{KIND_LABELS[item.kind]}</span>
              <span className="min-w-0 truncate pl-3 font-normal text-muted-foreground">{describe(item, props.models)}</span>
              <small className="flex-none" title={whenFull(item.recordedAt)}>{[item.current === false ? t("by an earlier helper") : null, when(item.recordedAt)].filter(Boolean).join(" · ")}</small>
            </summary>
            {open === key ? <div className="flex flex-col gap-4 pt-2"><RecordedItem item={item} models={props.models} /></div> : null}
          </details>
        );
      })}
    </div>
  );
}

/** One line on what a recorded look was at. */
function describe(item: Recorded, models: ModelNode[]): string {
  if (item.kind === "sweep" && item.samples.length === 1) return t("{source} into {target}, 1 sample", { source: modelName(models, item.sourceModelId), target: modelName(models, item.targetModelId) });
  if (item.kind === "sweep") return t("{source} into {target}, {count} samples", { source: modelName(models, item.sourceModelId), target: modelName(models, item.targetModelId), count: item.samples.length });
  if (item.kind === "compare") return t("{model} against {other}", { model: modelName(models, item.modelId), other: modelName(models, item.otherModelId) });
  if (item.kind === "prompts") return modelName(models, item.modelId);
  if (item.kind === "features") return t("{model}, layer {layer}, {sae}", { model: modelName(models, item.modelId), layer: item.layer, sae: item.sae.path ?? `${item.sae.release} / ${item.sae.id}` });
  return t("{model} on {sample}", { model: modelName(models, item.modelId), sample: item.sampleId });
}

/** A recorded look, as it was seen. */
function RecordedItem(props: { item: Recorded; models: ModelNode[] }) {
  const { item, models } = props;
  if (item.kind === "prompts") return <PatchResult view={item} models={models} />;
  if (item.kind === "compare") return <CompareResult view={item} models={models} />;
  if (item.kind === "features") return <FeaturesResult view={item} models={models} />;
  if (item.kind === "sweep") {
    const totals = restoredByLayer(item);
    return <p>{t("Restored of {count}, by layer {layers}: {totals}. The Experiments screen shows it sample by sample.", { count: item.samples.length, layers: item.layers.join(", "), totals: totals.join(" ") })}</p>;
  }
  return <ActivationGrid caption={item.measure} tokens={item.tokens} layers={item.layers} />;
}
