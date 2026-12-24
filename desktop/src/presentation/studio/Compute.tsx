import { useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { queuePreview, runQueue, type QueuePlan } from "../../application/queue.js";
import { t } from "../../domain/i18n.js";
import type { ExperimentRun } from "../../domain/research.js";
import { notesOf } from "../../domain/workflow.js";
import { useAction, type StudioProps } from "./shared.js";
import { record } from "./Cycle.js";
import { Button } from "../ui/base/Button.js";
import { Card } from "../ui/base/Card.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Textarea } from "../ui/base/Textarea.js";
import { messageOf } from "../ui/Parts.js";
const service = desktop.research;

/** A queue is local to the open Studio. Remote job ownership remains with the paired worker. */
export function Compute(props: StudioProps) {
  const { act, busy, notice } = useAction(props.notify);
  const [id, select] = useState(""),
    [name, title] = useState(""),
    [text, edit] = useState("");
  const [mode, choose] = useState<QueuePlan["mode"]>("local"),
    [seeds, setSeeds] = useState(""),
    [minutes, time] = useState(30),
    [rate, price] = useState(0),
    [retry, allow] = useState(false);
  const [allocation, set] = useState({ cpus: 2, gpus: 1, memoryGiB: 8, partition: "" });
  const [runs, log] = useState<Record<string, ExperimentRun>>({});
  const [approved, approve] = useState("");
  const stopped = useRef(false);
  useEffect(
    () => () => {
      stopped.current = true;
    },
    [],
  );
  const versions = props.records.versions.filter((v) => !v.archived && !v.imported && v.command);
  const version = versions.find((v) => v.id === id) ?? (!id ? versions.at(-1) : undefined);
  const plan = version ? { version, mode, seeds, minutes, rate, retry, allocation } : null;
  const notes = notesOf(props.records.entries);
  let estimate: ReturnType<typeof queuePreview> | undefined, error;
  try {
    if (plan) estimate = queuePreview(plan);
  } catch (e) {
    error = messageOf(e);
  }
  const project = props.project.id;
  const [host, target] = useState("");
  useEffect(() => {
    target("");
    if (mode !== "local")
      void service
        .remoteTarget(project)
        .then((r) => target(r.target ? JSON.stringify(r.target) : ""))
        .catch((e) => props.notify(messageOf(e)));
  }, [mode, project]);
  const signature = JSON.stringify([plan, host]);
  return (
    <div className="studio-stack">
      <Card className="studio-stack">
        <h2 className="study-heading">{t("Compute queue")}</h2>
        <div className="studio-row">
          <Choice
            label={t("Frozen version")}
            options={versions.map((v) => ({ value: v.id, label: v.id + " · " + v.command }))}
            value={version?.id ?? ""}
            onChange={select}
          />
          <Choice
            label={t("Execution")}
            options={[
              { value: "local", label: t("Local") },
              { value: "ssh", label: "SSH" },
              { value: "slurm", label: "SSH · Slurm" },
            ]}
            value={mode}
            onChange={(v) => choose(v as typeof mode)}
          />
        </div>
        {mode !== "local" && <p>{host || t("No remote host configured")}</p>}
        {mode === "slurm" && (
          <div className="studio-row">
            <Field label={t("Partition")}>
              <Input value={allocation.partition} onChange={(e) => set({ ...allocation, partition: e.target.value })} />
            </Field>
            {(["cpus", "gpus", "memoryGiB"] as const).map((k) => (
              <Field key={k} label={k}>
                <Input type="number" value={allocation[k]} onChange={(e) => set({ ...allocation, [k]: Number(e.target.value) })} />
              </Field>
            ))}
          </div>
        )}
        <div className="studio-row">
          <Field label={t("Seeds · leave blank for exact version")}>
            <Input placeholder="11, 23, 47" value={seeds} onChange={(e) => setSeeds(e.target.value)} />
          </Field>
          <Field label={t("Minutes per job")}>
            <Input type="number" min="1" value={minutes} onChange={(e) => time(Number(e.target.value))} />
          </Field>
          <Field label={t("Hourly rate per job")}>
            <Input type="number" min="0" value={rate} onChange={(e) => price(Number(e.target.value))} />
          </Field>
        </div>
        <label>
          <input type="checkbox" checked={retry} onChange={(e) => allow(e.target.checked)} />{" "}
          {t("Retry one failed job only if it produced no samples")}
        </label>
        <p>
          {error ??
            (estimate
              ? t("Estimated maximum compute") +
                " · " +
                estimate.hours.toFixed(2) +
                " h · " +
                estimate.gpuHours.toFixed(2) +
                " GPU h · " +
                (rate ? "$" + estimate.cost.toFixed(2) : t("Price unknown"))
              : t("Missing version"))}
        </p>
        <code className="wrap-anywhere">{version?.command}</code>
        <p className="studio-note">
          {t("Keep Studio open. Seed sweeps require a program that reads WORKBENCH_RUN_SEED. Estimates exclude queue and setup time.")}
        </p>
        <label>
          <input type="checkbox" checked={approved === signature} onChange={(e) => approve(e.target.checked ? signature : "")} />{" "}
          {t("I reviewed the command, inputs, target and resource limits")}
        </label>
        <div className="studio-row">
          <Button
            disabled={busy || !plan || !estimate || approved !== signature || (mode !== "local" && !host)}
            onClick={() =>
              void act(async () => {
                if (!plan) return;
                if (mode !== "local" && JSON.stringify((await service.remoteTarget(project)).target) !== host)
                  throw Error(t("Remote target changed"));
                stopped.current = false;
                log({});
                approve("");
                const actual = new Map<string, ExperimentRun>();
                try {
                  await runQueue(
                    service,
                    project,
                    plan,
                    () => !stopped.current,
                    (r) => {
                      actual.set(r.id, r);
                      log(Object.fromEntries(actual));
                    },
                  );
                } finally {
                  await record(props, {
                    type: "batch",
                    subject: plan.version.id,
                    version: plan.version.id,
                    body: JSON.stringify({
                      mode,
                      seeds,
                      rate,
                      minutes,
                      allocation,
                      estimate,
                      runs: [...actual.values()].map((r) => [r.id, r.status]),
                    }),
                  });
                }
              })
            }
          >
            {t("Start reviewed queue")}
          </Button>
          <Button
            disabled={!busy}
            variant="outline"
            onClick={() => {
              stopped.current = true;
            }}
          >
            {t("Stop")}
          </Button>
          <Button variant="outline" onClick={() => props.show("monitor")}>
            {t("Remote runs")}
          </Button>
        </div>
        {Object.values(runs).map((r) => (
          <p key={r.id}>
            {r.id} · {r.status} · {r.slurmJobId} · {r.samples}
          </p>
        ))}
        {notes
          .filter((n) => n.type === "batch")
          .reverse()
          .map((n) => (
            <details key={n.id}>
              <summary>
                {n.subject} · {n.at}
              </summary>
              <pre className="whitespace-pre-wrap">{n.body}</pre>
            </details>
          ))}
      </Card>
      <Card className="studio-stack">
        <h2 className="study-heading">{t("Shared lab templates")}</h2>
        <p>{t("Included in research bundles. Review imported instructions before use.")}</p>
        <Field label={t("Research question")}>
          <Input value={name} onChange={(e) => title(e.target.value)} />
        </Field>
        <Field label={t("Procedure and acceptance criteria")}>
          <Textarea value={text} onChange={(e) => edit(e.target.value)} />
        </Field>
        <Button
          disabled={!name.trim() || !text.trim() || busy}
          onClick={() =>
            void act(async () => {
              await record(props, { type: "template", subject: name, body: text });
              edit("");
              title("");
            })
          }
        >
          {t("Save template")}
        </Button>
        {notes
          .filter((n) => n.type === "template")
          .map((n) => (
            <details key={n.id}>
              <summary>{n.subject}</summary>
              <p className="whitespace-pre-wrap">{n.body}</p>
              <Button onClick={() => props.prepare(n.subject, n.body)}>{t("Open fresh study")}</Button>
            </details>
          ))}
      </Card>
      <p role="status">{notice}</p>
    </div>
  );
}
