import { useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { queuePreview, runQueue, type QueuePlan } from "../../application/queue.js";
import { when, whenFull } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { runStatusLabel, type ExperimentRun, type RemoteTarget } from "../../domain/research.js";
import { runHealth } from "../../domain/study-scope.js";
import { notesOf } from "../../domain/workflow.js";
import { shortId, useAction, versionTitle, type StudioProps } from "./shared.js";
import { record } from "./Cycle.js";
import { RunsOn } from "./Trials.js";
import { Heading } from "../home/Row.js";
import { Button } from "../ui/base/Button.js";
import { Card } from "../ui/base/Card.js";
import { CheckboxField } from "../ui/base/Checkbox.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Textarea } from "../ui/base/Textarea.js";
import { messageOf } from "../ui/Parts.js";
const service = desktop.research;
/** What a Slurm job is given, by the names the scheduler uses. */
const ALLOCATION = { cpus: t("CPUs"), gpus: t("GPUs"), memoryGiB: t("Memory (GiB)") };

/** A saved record, set out so that it can be read. What is not one stays as it is. */
export function laidOut(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** A queue as it was recorded when it ended: what was asked for, and each run with how it ended. */
interface PastQueue {
  mode: QueuePlan["mode"];
  seeds: string;
  minutes: number;
  rate: number;
  allocation: { cpus: number; gpus: number; memoryGiB: number; partition: string };
  estimate: { hours: number; gpuHours: number; cost: number };
  runs: [string, ExperimentRun["status"]][];
}

/** The record of a queue, or null when it is not one. */
function queueOf(text: string): PastQueue | null {
  try {
    const item = JSON.parse(text);
    return Array.isArray(item?.runs) && item.runs.every((run: unknown) => Array.isArray(run) && typeof run[0] === "string") ? item : null;
  } catch {
    return null;
  }
}

/** Where a queue ran and with what, in a line. */
function queueText(queue: PastQueue): string {
  const { allocation, estimate } = queue;
  return [
    queue.mode === "local" ? t("Local") : queue.mode === "ssh" ? "SSH" : "SSH · Slurm",
    queue.seeds ? t("Seeds") + " " + queue.seeds : "",
    queue.minutes ? t("up to {minutes} min a job", { minutes: queue.minutes }) : "",
    ...(queue.mode === "slurm" && allocation ? [allocation.partition, allocation.cpus + " CPU", allocation.gpus + " GPU", allocation.memoryGiB + " GiB"] : []),
    estimate ? estimate.hours.toFixed(2) + " h" : "",
    queue.rate && estimate ? "$" + estimate.cost.toFixed(2) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One job of a queue and how it stands. */
function Job({ run }: { run: Pick<ExperimentRun, "id" | "status"> & Partial<ExperimentRun> }) {
  return (
    <li title={run.id} className="flex items-baseline gap-4 border-b border-border py-2">
      <code className="min-w-0 flex-1 text-xs">{[shortId(run.id), run.slurmJobId].filter(Boolean).join(" · ")}</code>
      {run.samples === undefined ? null : <span className="tabular-nums">{t("{count} samples", { count: run.samples })}</span>}
      <span className={"w-44 health-" + runHealth(run)}>{runStatusLabel(run.status)}</span>
    </li>
  );
}

/** A queue is local to the open Studio. Remote job ownership remains with the paired worker. */
export function Compute(props: StudioProps) {
  const { act, busy, notice } = useAction(props.notify);
  const templates = useAction(props.notify);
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
  const place = host ? (JSON.parse(host) as RemoteTarget) : null;
  const queues = notes.filter((n) => n.type === "batch").reverse();
  const saved = notes.filter((n) => n.type === "template");
  return (
    <>
      <section className="max-w-[46rem]">
        <Heading
          className="mt-0!"
          action={
            <button type="button" className="scope-link" onClick={() => props.show("monitor")}>
              {t("Remote runs")}
            </button>
          }
        >
          {t("Compute queue")}
        </Heading>
        <div className="flex max-w-[46rem] flex-col gap-3">
          <div className="studio-row">
            <Choice
              className="flex-[1_1_280px]"
              label={t("Frozen version")}
              options={versions.map((v) => ({ value: v.id, label: versionTitle(props.records, v.id), hint: v.id + " · " + v.command }))}
              value={version?.id ?? ""}
              onChange={select}
            />
            <RunsOn
              value={mode}
              places={[
                { value: "local", label: t("Local") },
                { value: "ssh", label: "SSH" },
                { value: "slurm", label: "SSH · Slurm" },
              ]}
              onChoose={choose}
            />
          </div>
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
          {mode === "slurm" && (
            <div className="studio-row">
              <Field label={t("Partition")}>
                <Input value={allocation.partition} onChange={(e) => set({ ...allocation, partition: e.target.value })} />
              </Field>
              {(["cpus", "gpus", "memoryGiB"] as const).map((k) => (
                <Field key={k} label={ALLOCATION[k]}>
                  <Input type="number" value={allocation[k]} onChange={(e) => set({ ...allocation, [k]: Number(e.target.value) })} />
                </Field>
              ))}
            </div>
          )}
          <CheckboxField checked={retry} onCheckedChange={allow}>
            {t("Retry one failed job only if it produced no samples")}
          </CheckboxField>
          {/* What is about to run, over the box that says it was read and the button that starts it. */}
          <Card className="mt-1">
            <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-6 gap-y-2 border-b border-border pb-3.5 [&_dd]:m-0 [&_dt]:text-xs [&_dt]:text-muted-foreground">
              <dt>{t("Command")}</dt>
              <dd>{version ? <code className="text-xs">{version.command}</code> : <span className="text-wait">{t("Missing version")}</span>}</dd>
              {mode !== "local" && (
                <>
                  <dt>{t("Host")}</dt>
                  <dd>
                    {place ? <code className="text-xs">{place.host + ":" + place.workdir}</code> : <span className="text-wait">{t("No remote host configured")}</span>}
                    {/* All of what is approved: the program that is started there, and whether the machine is paid by the hour. */}
                    {place ? (
                      <span className="block text-xs text-muted-foreground">
                        <code>{place.program}</code>
                        {place.provisioned ? " · " + t("rented") + " · " + place.provisioned.instanceId : ""}
                      </span>
                    ) : null}
                  </dd>
                </>
              )}
              {error || estimate ? (
                <>
                  <dt>{t("Estimated maximum compute")}</dt>
                  <dd className={error ? "text-wait" : "tabular-nums"}>
                    {error ??
                      [
                        estimate!.hours.toFixed(2) + " h",
                        estimate!.gpuHours.toFixed(2) + " GPU h",
                        rate ? "$" + estimate!.cost.toFixed(2) : t("Price unknown"),
                      ].join(" · ")}
                  </dd>
                </>
              ) : null}
            </dl>
            <CheckboxField checked={approved === signature} onCheckedChange={(on) => approve(on ? signature : "")}>
              {t("I reviewed the command, inputs, target and resource limits")}
            </CheckboxField>
            {busy ? (
              <Button
                variant="danger"
                onClick={() => {
                  stopped.current = true;
                }}
              >
                {t("Stop")}
              </Button>
            ) : (
              <Button
                disabled={!plan || !estimate || approved !== signature || (mode !== "local" && !host)}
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
            )}
          </Card>
          <p className="text-xs text-muted-foreground">
            {t("Keep Studio open. Seed sweeps require a program that reads WORKBENCH_RUN_SEED. Estimates exclude queue and setup time.")}
          </p>
          <p role="status" className="text-xs text-muted-foreground empty:hidden">
            {notice}
          </p>
          {Object.values(runs).length ? (
            <ul className="m-0 list-none border-t border-border p-0">
              {Object.values(runs).map((r) => (
                <Job key={r.id} run={r} />
              ))}
            </ul>
          ) : null}
        </div>
        {queues.length ? (
          <>
            <h3 className="mt-7 mb-2 text-sm font-semibold">{t("Earlier queues")}</h3>
            <div className="setup">
              {queues.map((n) => {
                const queue = queueOf(n.body);
                const done = queue?.runs.filter(([, status]) => status === "completed").length ?? 0;
                return (
                  <details key={n.id}>
                    <summary title={n.subject}>
                      {versionTitle(props.records, n.subject)}{" "}
                      <small title={whenFull(n.at)}>{[queue?.runs.length ? t("{done} of {count} done", { done, count: queue.runs.length }) : "", when(n.at)].filter(Boolean).join(" · ")}</small>
                    </summary>
                    {queue ? (
                      <>
                        <p className="text-xs text-muted-foreground">{queueText(queue)}</p>
                        {queue.runs.length ? (
                          <ul className="m-0 mt-2 list-none border-t border-border p-0">
                            {queue.runs.map(([id, status]) => (
                              <Job key={id} run={props.records.runs.find((r) => r.id === id) ?? { id, status }} />
                            ))}
                          </ul>
                        ) : null}
                      </>
                    ) : (
                      <pre className="m-0 text-xs whitespace-pre-wrap">{laidOut(n.body)}</pre>
                    )}
                  </details>
                );
              })}
            </div>
          </>
        ) : null}
      </section>
      <section className="max-w-[46rem]">
        <Heading>{t("Shared lab templates")}</Heading>
        <div className="flex max-w-[46rem] flex-col items-start gap-3">
          <p className="text-xs text-muted-foreground">{t("Included in research bundles. Review imported instructions before use.")}</p>
          <Field className="w-full" label={t("Research question")}>
            <Input value={name} onChange={(e) => title(e.target.value)} />
          </Field>
          <Field className="w-full" label={t("Procedure and acceptance criteria")}>
            <Textarea value={text} onChange={(e) => edit(e.target.value)} />
          </Field>
          <Button
            variant="outline"
            disabled={!name.trim() || !text.trim() || templates.busy}
            onClick={() =>
              void templates.act(async () => {
                await record(props, { type: "template", subject: name, body: text });
                edit("");
                title("");
              })
            }
          >
            {t("Save template")}
          </Button>
        </div>
        {saved.length ? (
          <div className="setup mt-6">
            {saved.map((n) => (
              <details key={n.id}>
                <summary>{n.subject}</summary>
                <p className="whitespace-pre-wrap">{n.body}</p>
                <Button variant="outline" size="small" className="mt-3" onClick={() => props.prepare(n.subject, n.body)}>
                  {t("Open fresh study")}
                </Button>
              </details>
            ))}
          </div>
        ) : null}
      </section>
    </>
  );
}
