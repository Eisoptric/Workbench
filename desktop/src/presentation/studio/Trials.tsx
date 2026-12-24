import { useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { conduct, variants } from "../../application/trials.js";
import { isRunActive, type ExperimentRun } from "../../domain/research.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { Card } from "../ui/base/Card.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { ComparisonPanel } from "../experiments/ComparisonPanel.js";
import { Evidence } from "../experiments/Evidence.js";
import { RemoteRun } from "../environment/RemoteExecution.js";
import { Resources } from "../workspace/Resources.js";
import { useAction, type StudioProps } from "./shared.js";

const service = desktop.research;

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
  const [log, setLog] = useState<Record<string, ExperimentRun>>({});
  const cancel = useRef(false);
  const { act, busy, notice } = useAction(props.notify);
  const drafts = props.records.experiments.filter((item) => !item.imported && item.command);
  const draft = drafts.find((d) => d.id === selected) ?? drafts.at(-1);
  const commands = draft ? variants(draft, flag, input) : [];
  const project = props.project.id;
  return (
    <div className="studio-stack">
      <Card>
        <h2 className="study-heading">{t("One-factor study")}</h2>
        <p className="studio-note">
          {t(
            "Choose a simple command with one existing option, such as --dropout 0.1. The first row is the control. Up to eight alternatives run in order. The local sandbox has no network or extra environment keys. Keep the app open to schedule subsequent runs.",
          )}
        </p>
        <Choice
          disabled={busy}
          label={t("Experiment")}
          value={draft?.id ?? ""}
          options={drafts.map((d) => ({ value: d.id, label: d.title }))}
          onChange={select}
        />
        <code>{draft?.command}</code>
        <fieldset className="studio-grid m-0 border-0 p-0" disabled={busy}>
          <Field label={t("Option")}>
            <Input value={flag} onChange={(e) => setFlag(e.target.value)} />
          </Field>
          <Field label={t("Values separated by commas")}>
            <Input value={input} onChange={(e) => setInput(e.target.value)} />
          </Field>
          <Field label={t("Numeric scorer")}>
            <Input value={scorer} onChange={(e) => setScorer(e.target.value)} />
          </Field>
          <Field label={t("Model ID if needed")}>
            <Input value={model} onChange={(e) => setModel(e.target.value)} />
          </Field>
          <Field label={t("Minutes per run")}>
            <Input type="number" value={minutes} min={1} max={10080} onChange={(e) => setMinutes(Number(e.target.value))} />
          </Field>
          <div className="studio-row">
            <label>
              <input type="checkbox" checked={higher} onChange={(e) => setHigher(e.target.checked)} /> {t("Higher is better")}
            </label>
            <label>
              <input type="checkbox" checked={remote} onChange={(e) => setRemote(e.target.checked)} /> SSH
            </label>
          </div>
        </fieldset>
        {remote ? (
          <p className="text-wait">
            {t("Uses the configured host and its existing checkout. Remote execution is not isolated by the desktop sandbox.")}
          </p>
        ) : null}
        {commands.map((item) => (
          <code className="rounded bg-panel p-2" key={item.value}>
            {item.command}
          </code>
        ))}
        {commands.length < 2 ? <span className="text-wait">{t("Choose one existing flag and at least one different value.")}</span> : null}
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
                  (run, value) => setLog((old) => ({ ...old, [value]: run })),
                );
                await props.refresh();
                return cancel.current ? t("Stopped") : t("Paired results saved in Findings");
              })
            }
          >
            {t("Freeze and run all branches")}
          </Button>
        )}
        {Object.entries(log).map(([value, run]) => (
          <code key={value}>
            {value} · {run.id} · {run.status}
          </code>
        ))}
        <span role="status">{notice}</span>
      </Card>
      <ComparisonPanel projectId={project} runs={props.records.runs} notify={props.notify} go={props.go} />
    </div>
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
    <div className="studio-stack">
      <div className="studio-row">
        <Choice
          className="flex-1"
          label={t("Experiment")}
          value={draft?.id ?? ""}
          options={props.records.experiments.map((e) => ({ value: e.id, label: e.title }))}
          onChange={setExperiment}
        />
        <Button variant="outline" onClick={() => props.go("Environment")}>
          {t("Environment")}
        </Button>
        <Button variant="outline" onClick={() => void props.refresh()}>
          {t("Refresh")}
        </Button>
      </div>
      <p className="studio-note">
        {t("A launched SSH job can outlive the app. Reopen this project to follow it. The desktop coordinates subsequent work while open.")}
      </p>
      {draft ? (
        <RemoteRun
          key={draft.id}
          projectId={serviceId}
          versions={props.records.versions.filter((v) => v.experimentId === draft.id)}
          notify={props.notify}
          onStarted={() => {
            select("");
            void props.refresh();
          }}
        />
      ) : null}
      {current ? (
        <>
          <Choice
            label={t("Remote runs")}
            value={current.id}
            onChange={select}
            options={remote.map((r) => ({ value: r.id, label: r.remote?.host + " · " + r.id + " · " + r.status }))}
          />
          <Card>
            <code>
              {current.remote?.host} · {current.remoteConnection} · {current.remoteStatus ?? current.status}
            </code>
            {current.remoteError ? <p className="text-wait">{current.remoteError}</p> : null}
            {isRunActive(current.status) && !current.archived ? (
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
            <Resources key={current.id} projectId={serviceId} run={current} notify={props.notify} />
            {tail ? <pre className="max-h-52 overflow-auto whitespace-pre-wrap">{tail}</pre> : null}
            <Evidence key={"ev" + current.id} projectId={serviceId} runId={current.id} />
          </Card>
        </>
      ) : (
        <p>{t("Nothing yet.")}</p>
      )}
    </div>
  );
}
