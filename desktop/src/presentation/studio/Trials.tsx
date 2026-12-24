import { useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { conduct, variants } from "../../application/trials.js";
import { when } from "../../application/when.js";
import { isRunActive, runStatusLabel, type ExperimentRun } from "../../domain/research.js";
import { runHealth } from "../../domain/study-scope.js";
import { t } from "../../domain/i18n.js";
import { Heading } from "../home/Row.js";
import { Button } from "../ui/base/Button.js";
import { CheckboxField } from "../ui/base/Checkbox.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Segmented } from "../ui/base/Segmented.js";
import { ComparisonPanel } from "../experiments/ComparisonPanel.js";
import { Evidence } from "../experiments/Evidence.js";
import { RemoteRun } from "../environment/RemoteExecution.js";
import { Resources } from "../workspace/Resources.js";
import { useAction, versionTitle, type StudioProps } from "./shared.js";

const service = desktop.research;
/** How the line to a run's host stands. */
const CONNECTIONS: Record<string, string> = {
  connecting: t("Connecting…"),
  connected: t("Connected"),
  disconnected: t("Disconnected"),
  unresponsive: t("Not responding"),
  ended: t("Connection ended"),
  archived: t("Imported"),
};

/** How the host says a run stands, where that is not one of the run's own states. */
const HOST_STATES: Record<string, string> = { refused: t("Refused by the host"), timed_out: t("Timed out") };

/** Runs to choose from, told apart by what each one ran and when. Its id is under it in the list, for whoever looks for that. */
export function runChoices(records: StudioProps["records"], runs: ExperimentRun[]) {
  return runs.map((run) => ({
    value: run.id,
    label: versionTitle(records, run.versionId) + " · " + when(run.createdAt),
    hint: [run.remote?.host, run.id.slice(-8), runStatusLabel(run.status)].filter(Boolean).join(" · "),
  }));
}

/** Where runs go, among the fields of a form. */
export function RunsOn<Place extends string>(props: { value: Place; places: readonly { value: Place; label: string }[]; disabled?: boolean; onChoose: (place: Place) => void }) {
  return (
    <div className="flex flex-none! flex-col gap-1.5 text-xs text-muted-foreground">
      {t("Runs on")}
      <Segmented label={t("Runs on")} value={props.value} options={props.places} disabled={props.disabled} onChoose={props.onChoose} />
    </div>
  );
}

/** Preview every branch and the measured direction before launching a bounded series. */
export function Trials(props: StudioProps) {
  const [selected, select] = useState("");
  const [flag, setFlag] = useState("--dropout");
  const [input, setInput] = useState("0, 0.1, 0.2");
  const [scorer, setScorer] = useState("accuracy");
  const [model, setModel] = useState("");
  const [higher, setHigher] = useState(true);
  const [remote, setRemote] = useState(false);
  const [minutes, setMinutes] = useState(30);
  /** The runs of the last series, each under the command it ran: the plan can be edited after it. */
  const [log, setLog] = useState<Record<string, { value: string; run: ExperimentRun }>>({});
  const cancel = useRef(false);
  const { act, busy, notice } = useAction(props.notify);
  const drafts = props.records.experiments.filter((item) => !item.imported && item.command);
  const draft = drafts.find((d) => d.id === selected) ?? drafts.at(-1);
  const commands = draft ? variants(draft, flag, input) : [];
  const project = props.project.id;
  const place = (command: string) => draft?.id + " " + command;
  const past = Object.entries(log).filter(([key]) => !commands.some((item) => place(item.command) === key));
  return (
    <>
      <Heading className="mt-0!">{t("One-factor study")}</Heading>
      <div className="flex max-w-[46rem] flex-col items-start gap-3">
        <p className="text-xs text-muted-foreground">
          {t(
            "Choose a simple command with one existing option, such as --dropout 0.1. The first row is the control. Up to eight alternatives run in order. The local sandbox has no network or extra environment keys. Keep the app open to schedule subsequent runs.",
          )}
        </p>
        <Choice
          className="w-full"
          disabled={busy}
          label={t("Experiment")}
          value={draft?.id ?? ""}
          options={drafts.map((d) => ({ value: d.id, label: d.title, hint: d.command }))}
          onChange={select}
        />
        {draft ? <code className="text-xs text-muted-foreground">{draft.command}</code> : null}
        <fieldset
          className="m-0 grid w-full min-w-0 grid-cols-2 items-end gap-3 border-0 p-0 @min-[620px]:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_150px]"
          disabled={busy}
        >
          <Field label={t("Option")}>
            <Input className="font-mono text-xs" value={flag} onChange={(e) => setFlag(e.target.value)} />
          </Field>
          <Field label={t("Values separated by commas")}>
            <Input className="font-mono text-xs" value={input} onChange={(e) => setInput(e.target.value)} />
          </Field>
          <Field label={t("Minutes per run")}>
            <Input type="number" value={minutes} min={1} max={10080} onChange={(e) => setMinutes(Number(e.target.value))} />
          </Field>
          <Field label={t("Numeric scorer")}>
            <Input value={scorer} onChange={(e) => setScorer(e.target.value)} />
          </Field>
          <Field label={t("Model ID if needed")}>
            <Input className="font-mono text-xs" value={model} onChange={(e) => setModel(e.target.value)} />
          </Field>
          <RunsOn
            disabled={busy}
            value={remote ? "ssh" : "local"}
            places={[
              { value: "local", label: t("Local") },
              { value: "ssh", label: "SSH" },
            ]}
            onChoose={(place) => setRemote(place === "ssh")}
          />
        </fieldset>
        <CheckboxField disabled={busy} checked={higher} onCheckedChange={setHigher}>
          {t("Higher is better")}
        </CheckboxField>
        {remote ? (
          <p className="text-xs text-wait">
            {t("Uses the configured host and its existing checkout. Remote execution is not isolated by the desktop sandbox.")}
          </p>
        ) : null}
        {commands.length ? (
          <ol className="m-0 w-full list-none rounded-lg bg-card px-4 py-1">
            {commands.map((item, i) => {
              const run = log[place(item.command)]?.run;
              return (
                <li key={item.value} className="flex items-baseline gap-4 border-t border-border py-2 first:border-t-0">
                  <code className="w-14 flex-none truncate text-xs" title={item.value}>
                    {item.value}
                  </code>
                  <code className="min-w-0 flex-1 text-xs text-muted-foreground">{item.command}</code>
                  {run ? (
                    <span className={"text-xs health-" + runHealth(run)} title={run.id}>
                      {runStatusLabel(run.status)}
                    </span>
                  ) : i === 0 ? (
                    <span className="flex-none text-xs text-muted-foreground">{t("Control")}</span>
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : null}
        {past.length ? (
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {t("Last series")}
            {past.map(([key, { value, run }]) => (
              <span key={key} title={run.id} className="inline-flex items-baseline gap-1.5">
                <code>{value}</code>
                <span className={"health-" + runHealth(run)}>{runStatusLabel(run.status)}</span>
              </span>
            ))}
          </p>
        ) : null}
        {commands.length < 2 ? <p className="text-xs text-wait">{t("Choose one existing flag and at least one different value.")}</p> : null}
        {busy ? (
          <Button
            variant="danger"
            onClick={() => {
              cancel.current = true;
            }}
          >
            {t("Stop")}
          </Button>
        ) : (
          <Button
            disabled={!draft || commands.length < 2 || !scorer.trim() || minutes < 1 || minutes > 10080}
            onClick={() =>
              void act(async () => {
                if (!draft) return;
                setLog({});
                cancel.current = false;
                await conduct(
                  service,
                  project,
                  { draft, flag, input, scorer, model, higher, remote, seconds: minutes * 60 },
                  () => !cancel.current,
                  (run, value) => setLog((old) => ({ ...old, [place(commands.find((item) => item.value === value)?.command ?? value)]: { value, run } })),
                );
                await props.refresh();
                return cancel.current ? t("Stopped") : t("Paired results saved in Findings");
              })
            }
          >
            {t("Freeze and run all branches")}
          </Button>
        )}
        <p role="status" className="text-xs text-muted-foreground empty:hidden">
          {notice}
        </p>
      </div>
      <div className="setup mt-8">
        <ComparisonPanel projectId={project} runs={props.records.runs} notify={props.notify} go={props.go} />
      </div>
    </>
  );
}

/** Show the worker's last known status and live resources. Lost connectivity is not a failed experiment. */
export function Monitor(props: StudioProps) {
  const serviceId = props.project.id;
  const remote = props.records.runs.filter((r) => r.remote);
  const [selected, select] = useState("");
  const [experiment, setExperiment] = useState("");
  const current = remote.find((r) => r.id === selected) ?? remote.at(-1);
  const { act, busy } = useAction(props.notify);
  const active = remote.some((r) => isRunActive(r.status));
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void props.refresh(), 10000);
    return () => clearInterval(timer);
  }, [active, props.refresh]);
  const draft = props.records.experiments.find((e) => e.id === experiment) ?? props.records.experiments.at(-1);
  const [tail, setTail] = useState("");
  useEffect(() => {
    if (!current) return;
    let live = true;
    void service
      .log(serviceId, current.id, "stderr")
      .then((r) => {
        if (live) setTail(r.text);
      })
      .catch(() => {
        if (live) setTail("");
      });
    return () => {
      live = false;
    };
  }, [serviceId, current]);
  return (
    <>
      <div className="studio-row max-w-[46rem]">
        {current ? <Choice className="flex-1" label={t("Run")} value={current.id} onChange={select} options={runChoices(props.records, remote)} /> : null}
        {current && isRunActive(current.status) && !current.archived ? (
          <Button
            disabled={busy}
            variant="danger"
            onClick={() =>
              void act(async () => {
                await service.stopRun(serviceId, current.id);
                await props.refresh();
              })
            }
          >
            {t("Request stop")}
          </Button>
        ) : null}
        <Button variant="outline" onClick={() => void props.refresh()}>
          {t("Refresh")}
        </Button>
        <Button variant="outline" onClick={() => props.go("Environment")}>
          {t("Environment")}
        </Button>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        {t("A launched SSH job can outlive the app. Reopen this project to follow it. The desktop coordinates subsequent work while open.")}
      </p>
      {current ? (
        <section className="mt-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className={"health-" + runHealth(current)}>{runStatusLabel(current.status)}</span>
            <span className="text-muted-foreground">
              {[CONNECTIONS[current.remoteConnection ?? ""] ?? current.remoteConnection, !current.remoteStatus || current.remoteStatus === current.status ? "" : (HOST_STATES[current.remoteStatus] ?? runStatusLabel(current.remoteStatus as ExperimentRun["status"]))]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <code className="text-xs text-muted-foreground">{current.remote?.host}</code>
          </div>
          {current.remoteError ? <p className="text-wait">{current.remoteError}</p> : null}
          <Resources key={current.id} projectId={serviceId} run={current} notify={props.notify} />
          {tail ? <pre className="m-0 max-h-52 overflow-auto rounded-lg bg-card px-4 py-3 text-xs whitespace-pre-wrap">{tail}</pre> : null}
          <Evidence key={"ev" + current.id} projectId={serviceId} runId={current.id} />
        </section>
      ) : (
        <p className="mt-6 text-muted-foreground">{t("Nothing yet.")}</p>
      )}
      {draft ? (
        <div className="setup mt-10">
          <RemoteRun
            key={draft.id}
            projectId={serviceId}
            versions={props.records.versions.filter((v) => v.experimentId === draft.id)}
            notify={props.notify}
            onStarted={() => {
              select("");
              void props.refresh();
            }}
          >
            <Choice
              className="flex-[1_1_100%]"
              label={t("Experiment")}
              value={draft.id}
              options={props.records.experiments.map((e) => ({ value: e.id, label: e.title }))}
              onChange={setExperiment}
            />
          </RemoteRun>
        </div>
      ) : null}
    </>
  );
}
