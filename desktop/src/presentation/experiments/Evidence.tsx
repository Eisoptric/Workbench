import { useEffect, useState, type ReactNode } from "react";
import { desktop } from "../../application/desktop.js";
import { whenFull, whenTime } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { bytesText, durationText, packagesShown, type RunEvidence, type RunPython, type RunSandbox, type Uncontrolled } from "../../domain/research.js";
import { inputCounts, runsRead } from "../../domain/study-scope.js";
import { Badge } from "../ui/base/Badge.js";
import { classes } from "../ui/base/classes.js";
import { messageOf } from "../ui/Parts.js";

const MUTED = "text-xs text-muted-foreground";
const WARNING = "text-xs text-wait";
/** One column of facts, under what they are. */
const COLUMN = "flex min-w-0 flex-col gap-1";

/** One thing known about the run: its name quietly, then what it was. Without a name it is a line of its own. */
function Fact(props: { name?: string; warn?: boolean; children?: ReactNode }) {
  return (
    <div className={classes("text-xs wrap-anywhere", props.warn && "text-wait")}>
      {props.name ? <span className="text-muted-foreground">{props.name}: </span> : null}
      {props.children}
    </div>
  );
}

/** The words and tone of each verdict, so none rests on its color. */
function verdict(axis: "execution" | "inputs" | "outputs", value: string): { text: string; tone: "good" | "wait" | "bad" | "info" | "neutral" } {
  if (axis === "execution") {
    if (value === "completed") return { text: t("Ran to completion"), tone: "good" };
    if (value === "running") return { text: t("Running"), tone: "info" };
    if (value === "not started") return { text: t("Not started"), tone: "bad" };
    return { text: t("Did not complete ({status})", { status: value }), tone: "bad" };
  }
  if (axis === "inputs") {
    if (value === "verified") return { text: t("All inputs verified"), tone: "good" };
    if (value === "partial") return { text: t("Inputs partly controlled"), tone: "wait" };
    if (value === "changed") return { text: t("Inputs changed"), tone: "bad" };
    return { text: t("Inputs not verified"), tone: "wait" };
  }
  if (value === "sealed") return { text: t("Outputs sealed"), tone: "good" };
  if (value === "changed") return { text: t("Outputs changed after sealing"), tone: "bad" };
  if (value === "incomplete") return { text: t("Outputs incomplete"), tone: "wait" };
  if (value === "pending") return { text: t("Outputs pending"), tone: "neutral" };
  return { text: t("No outputs"), tone: "wait" };
}

/** How something a run read, and its version did not fix, is named: another repository with its commit. */
function uncontrolledText(item: Uncontrolled): string {
  if (item.kind === "missing repository") return t("{path}, which was not there", { path: item.path });
  const at = item.commit ? `${item.path} @ ${item.commit.slice(0, 10)}` : item.path;
  return item.changed ? t("{path}, with edits of its own", { path: at }) : at;
}

/** How a file got into the snapshot, in words. */
function howText(how: string): string {
  if (how === "from the commit") return t("from the commit");
  if (how === "saved copy") return t("from the saved copy");
  if (how === "linked") return t("linked, checked before and after");
  return t("copied");
}

/** What a model's revision pins, in words: a commit or hash fixes the weights, a name such as `main` can move. */
function Revision({ model }: { model: { weightsRevision: string | null; floating: boolean; revisionKind?: string } }) {
  const kind = model.revisionKind ?? (model.floating ? (model.weightsRevision ? "name" : "none") : "commit");
  if (kind === "name") return t("revision “{revision}” is a name, so it can come to mean other weights", { revision: model.weightsRevision ?? "" });
  if (kind !== "commit" && kind !== "hash") return t("no revision, so the weights are not fixed");
  // The hash stands in the sentence as every other hash here is written.
  const [before, after] = (kind === "commit" ? t("pinned to commit {revision}", { revision: "\n" }) : t("pinned to hash {revision}", { revision: "\n" })).split("\n");
  return <>{before}<code title={model.weightsRevision ?? undefined}>{(model.weightsRevision ?? "").slice(0, 12)}</code>{after}</>;
}

/** How the run's program was confined, in a line, and whether that line is a warning. */
function sandboxLine(sandbox: RunSandbox | null | undefined, isolation: string | undefined): { text: string; warn: boolean } {
  if (!sandbox) {
    return isolation === "sandbox" ? { text: t("Isolated in the system sandbox"), warn: false } : { text: t("Protected by read-only permissions, not isolated"), warn: true };
  }
  if (sandbox.isolation === "sandbox") {
    const network = sandbox.network === "blocked" ? t("no network") : t("network allowed");
    return { text: t("Isolated by {mechanism}: read-only snapshot, {network}", { mechanism: sandbox.mechanism ?? "", network }), warn: false };
  }
  if (!sandbox.requested) return { text: t("Sandbox turned off for this version: the program could read and write anything this account can"), warn: true };
  return { text: t("Not isolated, this computer has no working sandbox: {reason}", { reason: sandbox.unavailable ?? "" }), warn: true };
}

/** Where the sandbox let the program write, and how much of the account it hid, in a line. */
function writableLine(sandbox: RunSandbox): string | null {
  if (!sandbox.writable) return null;
  const parts = [t("the run's records and output"), t("its own temporary folder")];
  if (sandbox.writable.caches.length) parts.push(t("{count} shared caches", { count: sandbox.writable.caches.length }));
  const hidden = sandbox.hidden?.length ? t("; {count} folders hidden", { count: sandbox.hidden.length }) : "";
  return t("Writable: {places}{hidden}", { places: parts.join(", "), hidden });
}

/** When the run went, and for how long: the start, the end and the time between, as far as they are known. */
function timeLine(startedAt: string | undefined, endedAt: string | undefined, exitCode: number | null | undefined): string | null {
  if (!startedAt) return null;
  const took = endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : Number.NaN;
  const went = Number.isNaN(took)
    ? t("Started {start}", { start: whenFull(startedAt) })
    : t("{start} to {end}, {duration}", { start: whenFull(startedAt), end: whenTime(endedAt), duration: durationText(took) });
  return exitCode === null || exitCode === undefined ? went : `${went} · ${t("exit code {code}", { code: exitCode }).replaceAll(" ", "\u00a0")}`;
}

/** A reported seed as its value and where the program says it applied it, or "Unknown" when it did not report one. */
function seedText(seed: Record<string, unknown> | null | undefined): string {
  if (!seed) return t("Unknown (not reported)");
  const value = seed.value === undefined ? "?" : String(seed.value);
  const applied = Array.isArray(seed.applied) && seed.applied.length ? seed.applied.join(", ") : null;
  return applied ? t("{seed}, applied to {libraries}", { seed: value, libraries: applied }) : value;
}

/** A model the program says it loaded, as its source and the revision or hash it named, or as it wrote it. */
function modelText(model: Record<string, unknown>): string {
  const source = typeof model.source === "string" ? model.source : null;
  const pinned = [model.revision, model.commit, model.sha256].find((value) => typeof value === "string" && value) as string | undefined;
  if (!source) return JSON.stringify(model);
  return pinned ? `${source} @ ${pinned.length > 16 && /^[0-9a-f]+$/i.test(pinned) ? pinned.slice(0, 12) : pinned}` : source;
}

/** What the program says it restored on resuming, or "Unknown" when it did not say. */
function resumeText(resume: Record<string, unknown> | null | undefined): string {
  if (!resume) return t("Unknown (not reported)");
  const checkpoint = typeof resume.checkpoint === "string" ? resume.checkpoint : null;
  const restored = Array.isArray(resume.restored) && resume.restored.length ? resume.restored.join(", ") : null;
  if (checkpoint && restored) return t("{checkpoint}, restored {state}", { checkpoint, state: restored });
  if (checkpoint) return checkpoint;
  if (restored) return t("restored {state}", { state: restored });
  return JSON.stringify(resume);
}

/** The settings the program says it resolved, by name; the values are in the evidence file. */
function configText(config: Record<string, unknown> | null | undefined): string {
  if (!config) return t("Unknown (not reported)");
  const inner = config.resolved && typeof config.resolved === "object" ? (config.resolved as Record<string, unknown>) : config;
  const names = Object.keys(inner).filter((name) => name !== "kind");
  return names.length ? t("{count} settings reported: {names}", { count: names.length, names: names.join(", ") }) : t("reported, with no settings in it");
}

/** The Python a run used and what it has, as it said itself before the run started. */
function PythonFacts(props: { python: RunPython }) {
  const { python } = props;
  if (!python.version) return <Fact warn>{t("Packages not recorded for {python}: {reason}", { python: python.asked, reason: python.reason ?? "" })}</Fact>;
  const { shown, rest } = packagesShown(python);
  const edited = Object.entries(python.from ?? {}).filter(([, source]) => source.editable).map(([name]) => name);
  return (
    <>
      <Fact>
        {t("Python {version}", { version: python.version })} · {t("{count} packages", { count: Object.keys(python.packages ?? {}).length })}
        {python.sha256 ? <> · <code title={python.sha256}>{python.sha256.slice(0, 12)}</code></> : null}
        {python.by === "uv" ? <> · {t("the project's .venv, which uv uses")}</> : null}
      </Fact>
      {python.by === "project" ? <Fact warn>{t("The command names no Python, so this is the project's. The program may have used another.")}</Fact> : null}
      {shown.length ? <Fact>{shown.join(", ")}{rest > 0 ? ` ${t("and {count} more", { count: rest })}` : ""}</Fact> : null}
      {edited.length ? <Fact warn>{t("Installed from a folder that can be edited, which no version pins: {packages}", { packages: edited.join(", ") })}</Fact> : null}
    </>
  );
}

/** How many files a version names in each role, in a line. */
function inputsText(inputs: unknown): string {
  const roles = [t("code"), t("data"), t("scorer"), t("environment")];
  const named = inputCounts(inputs).flatMap((count, index) => (count ? [`${count} ${roles[index]}`] : []));
  const runs = runsRead(inputs).length;
  if (runs) named.push(runs === 1 ? t("1 finished run") : t("{count} finished runs", { count: runs }));
  return named.length ? named.join(", ") : t("none declared");
}

/**
 * A run's evidence in three columns: what the version expected, what the app observed, and what the program reported.
 * The verdicts say how far each goes, and the limits of hashes are always stated.
 */
export function Evidence(props: { projectId: string; runId: string }) {
  const [evidence, setEvidence] = useState<RunEvidence | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    desktop.research
      .evidence(props.projectId, props.runId)
      .then((found) => live && setEvidence(found))
      .catch((error: unknown) => live && setProblem(messageOf(error)));
    return () => {
      live = false;
    };
  }, [props.projectId, props.runId]);

  if (problem) return <div className={WARNING}>{problem}</div>;
  if (!evidence) return <div className={MUTED}>{t("Loading…")}</div>;
  if (!evidence.recorded) return <div className={MUTED}>{t("This run was recorded before the app kept run evidence.")}</div>;

  const { expected, observed, reported, verdicts, outputs } = evidence;
  const snapshot = observed?.snapshot;
  const after = observed?.afterRun;
  const confined = sandboxLine(observed?.sandbox, snapshot?.isolation);
  // Checkpoints of one model that say the same are said once, with how many there are.
  const observedModels = (observed?.models ?? []).reduce<{ model: NonNullable<NonNullable<typeof observed>["models"]>[number]; count: number }[]>((groups, model) => {
    const same = model.weightsSha256 ? undefined : groups.find((group) => !group.model.weightsSha256 && group.model.source === model.source && group.model.floating === model.floating);
    if (same) same.count += 1;
    else groups.push({ model, count: 1 });
    return groups;
  }, []);
  const writable = observed?.sandbox ? writableLine(observed.sandbox) : null;
  const environment = observed?.sandbox && typeof observed.sandbox.environment === "object" ? observed.sandbox.environment : null;
  const went = timeLine(observed?.startedAt, observed?.endedAt, observed?.exitCode);
  return (
    <div className="flex flex-col gap-4 rounded-lg bg-card p-4" role="region" aria-label={t("Run evidence")}>
      {verdicts ? (
        <div className="flex flex-wrap gap-1.5">
          {(["execution", "inputs", "outputs"] as const).map((axis) => {
            const shown = verdict(axis, verdicts[axis]);
            return <Badge key={axis} tone={shown.tone}>{shown.text}</Badge>;
          })}
        </div>
      ) : null}
      {observed?.refused ? <div className={WARNING}>{observed.refused}</div> : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,230px),1fr))] gap-x-8 gap-y-5">
        <section className={COLUMN}>
          <div className="eyebrow mb-0.5">{t("Expected (the version)")}</div>
          <Fact name={t("Command")}><code>{expected?.command || "—"}</code>{expected?.cwd && expected.cwd !== "." ? <> · {t("in {folder}", { folder: expected.cwd })}</> : null}</Fact>
          <Fact name={t("Commit")}><code>{expected?.commit?.slice(0, 12) ?? t("none")}</code></Fact>
          <Fact name={t("Inputs")}>{inputsText(expected?.inputs)}</Fact>
          <Fact name={t("Seeds")}>{expected?.seeds?.length ? expected.seeds.join(", ") : t("none")}</Fact>
          {expected?.models?.length ? (
            expected.models.map((model) => (
              <Fact key={`${model.modelId}-${model.role}`} warn={model.floating}>
                <code>{model.source}</code> ({model.role}) · <Revision model={model} />
              </Fact>
            ))
          ) : (
            <Fact name={t("Models")}>{t("none")}</Fact>
          )}
          {expected?.resumeFrom ? <Fact name={t("Resumes from")}><code>{expected.resumeFrom}</code></Fact> : null}
        </section>
        <section className={COLUMN}>
          <div className="eyebrow mb-0.5">{t("Observed by the app")}</div>
          {observed?.executor === "ssh" ? (
            <Fact>
              {t("On {host}, by its worker", { host: observed.host ?? "" })}
              {observed.workdir ? <> · <code>{observed.workdir}</code></> : null}
              {observed.system?.platform ? <> · {observed.system.platform}{observed.system.cpus ? t(", {count} CPUs", { count: observed.system.cpus }) : ""}</> : null}
            </Fact>
          ) : observed?.platform ? (
            <Fact>{t("On this computer ({platform})", { platform: observed.platform })}</Fact>
          ) : null}
          {observed?.source?.gitCommit ? <Fact>{t("The host's tree was at commit {commit}", { commit: observed.source.gitCommit.slice(0, 12) })}</Fact> : null}
          {went ? <Fact>{went}</Fact> : null}
          {observed?.python ? <PythonFacts python={observed.python} /> : null}
          {snapshot ? (
            <>
              <Fact>{t("{count} files in the run's snapshot", { count: snapshot.files.length })} · <code title={snapshot.manifestSha256}>{snapshot.manifestSha256.slice(0, 12)}</code></Fact>
              <Fact warn={confined.warn}>{confined.text}</Fact>
              {writable ? <Fact>{writable}</Fact> : null}
              {observed?.sandbox?.devices?.length ? <Fact>{t("GPU devices it could use: {devices}", { devices: observed.sandbox.devices.map((device) => device.replace("/dev/", "")).join(", ") })}</Fact> : null}
              {observed?.sandbox?.note ? <Fact>{observed.sandbox.note}</Fact> : null}
              {environment ? (
                <Fact>
                  {t("Environment variables it named: {names}", { names: environment.declared.filter((name) => environment.passed.includes(name)).join(", ") || t("none") })}
                  {environment.missing.length ? <span className="text-wait"> · {t("named but not set: {names}", { names: environment.missing.join(", ") })}</span> : null}
                  {environment.withheld ? <> · {t("{count} others withheld", { count: environment.withheld })}</> : null}
                </Fact>
              ) : null}
              {/* The files of a run that it read are said together: there may be hundreds. */}
              {runsRead(snapshot.inputs).map((run) => (
                <Fact key={run}>{t("Read run {run}: {count} files", { run, count: snapshot.inputs.filter((input) => input.role === "run" && input.path.includes(`/${run}/`)).length })}</Fact>
              ))}
              {snapshot.inputs.filter((input) => input.role !== "run").map((input) => (
                <Fact key={input.path}>
                  <code>{input.path}</code> · {howText(input.how)} · <code title={input.sha256}>{input.sha256.slice(0, 12)}</code>
                </Fact>
              ))}
              {snapshot.leftOut?.length ? <Fact>{t("Left out, as they came after the version was frozen: {paths}", { paths: snapshot.leftOut.join(", ") })}</Fact> : null}
              {snapshot.uncontrolled.length ? (
                <Fact warn>{t("Uncontrolled, reached by link: {paths}", { paths: snapshot.uncontrolled.map(uncontrolledText).join(", ") })}</Fact>
              ) : null}
            </>
          ) : null}
          {observedModels.map(({ model, count }) => (
            <Fact key={model.modelId} warn={!model.weightsSha256}>
              <code>{model.source}</code>{count > 1 ? ` × ${count}` : ""} · {model.weightsSha256 ? <>{t("weights")} <code title={model.weightsSha256}>{model.weightsSha256.slice(0, 12)}</code></> : model.floating ? t("revision can change, weights not checked") : t("pinned revision, weights not checked here")}
            </Fact>
          ))}
          {observed?.seedsPassed?.length ? <Fact>{t("Seeds passed as WORKBENCH_RUN_SEED: {seeds}", { seeds: observed.seedsPassed.join(", ") })}</Fact> : null}
          {observed?.resume ? (
            <Fact>
              {t("Took over from run {run}: {samples} samples, {metrics} metric lines", { run: observed.resume.run.slice(0, 8), samples: observed.resume.samples, metrics: observed.resume.metrics })}
              {observed.resume.checkpoint ? <> · {t("checkpoint {checkpoint}", { checkpoint: observed.resume.checkpoint })}{observed.resume.step !== null ? t(" at step {step}", { step: observed.resume.step }) : ""}</> : null}
            </Fact>
          ) : null}
          {after && !after.checked ? <Fact warn>{t("Not checked after the run{reason}", { reason: after.reason ? `: ${after.reason}` : "" })}</Fact> : null}
          {after?.changed?.length ? <Fact warn>{t("Changed during the run: {inputs}", { inputs: after.changed.join(", ") })}</Fact> : null}
          {after?.written?.length ? <Fact>{t("{count} files written by the program, kept with the run", { count: after.written.length })}</Fact> : null}
          {after?.checked && after.kept === false ? <Fact>{t("The snapshot was removed after the run; its list and hashes stay here.")}</Fact> : null}
        </section>
        <section className={COLUMN}>
          <div className="eyebrow mb-0.5">{t("Reported by the program")}</div>
          <Fact name={t("Seed")}>{seedText(reported?.seed)}</Fact>
          <Fact name={t("Models")}>{reported?.models.length ? null : t("Unknown (not reported)")}</Fact>
          {reported?.models.map((model, index) => (
            <Fact key={index}><code>{modelText(model)}</code></Fact>
          ))}
          <Fact name={t("Settings")}>{configText(reported?.config)}</Fact>
          <Fact name={t("Resumed from")}>{resumeText(reported?.resume)}</Fact>
          {reported ? <Fact>{reported.lines === 1 ? t("1 report line") : t("{count} report lines", { count: reported.lines })}</Fact> : null}
          {reported?.problems.length ? <Fact warn>{reported.problems.join(" ")}</Fact> : null}
        </section>
      </div>
      <div className="border-t border-border pt-3">
        {outputs?.samplesSha256 ? (
          <Fact name={t("Sealed outputs")}>
            {t("{count} samples, {size}", { count: outputs.samples ?? 0, size: bytesText(outputs.samplesSize) })} · <code title={outputs.samplesSha256}>{outputs.samplesSha256.slice(0, 12)}</code>
          </Fact>
        ) : null}
        <p className="text-2xs text-muted-foreground">{t("A hash confirms which content a file had. It does not show that the program used that content, or that the scorer or the conclusion is right.")}</p>
      </div>
    </div>
  );
}
