import { useCallback, useEffect, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { queuePreview, queueRequest, type QueuePlan } from "../../application/queue.js";
import { when, whenFull } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { runnableVersion, runStatusLabel, type ExperimentRun, type JobStatus, type QueueBatch, type QueueJob, type RemoteTarget } from "../../domain/research.js";
import { runHealth } from "../../domain/study-scope.js";
import { batchName, jobName } from "../../domain/workbench.js";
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
  title?: string;
  seeds?: string;
  minutes: number;
  rate?: number;
  parallel?: number;
  allocation?: { cpus: number; gpus: number; memoryGiB: number; partition: string } | null;
  /** What an earlier version of the app worked out before it started. */
  estimate?: { hours: number; gpuHours: number; cost: number };
  /** Each job by name, with why it did not complete. Queues the window ran, before the runtime did, have none. */
  jobs?: { version: string; label: string; status: JobStatus; runs: string[]; reason?: string | null }[];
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
    queue.parallel && queue.parallel > 1 ? t("{count} at once", { count: queue.parallel }) : "",
    ...(queue.mode === "slurm" && allocation ? [allocation.partition, allocation.cpus + " CPU", allocation.gpus + " GPU", allocation.memoryGiB + " GiB"] : []),
    estimate ? estimate.hours.toFixed(2) + " h" : "",
    queue.rate && estimate ? "$" + estimate.cost.toFixed(2) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One run of a queue from before the runtime kept them, and how it stands. */
function PastRun({ run }: { run: Pick<ExperimentRun, "id" | "status"> & Partial<ExperimentRun> }) {
  return (
    <li title={run.id} className="flex items-baseline gap-4 border-b border-border py-2">
      <code className="min-w-0 flex-1 text-xs">{[shortId(run.id), run.slurmJobId].filter(Boolean).join(" · ")}</code>
      {run.samples === undefined ? null : <span className="tabular-nums">{t("{count} samples", { count: run.samples })}</span>}
      <span className={"w-32 flex-none health-" + runHealth(run)}>{runStatusLabel(run.status)}</span>
    </li>
  );
}

/** What a job's state is called. */
const jobStatusLabel = (status: JobStatus) =>
  ({ waiting: t("Waiting"), running: t("Running"), completed: t("Completed"), failed: t("Failed"), stopped: t("Stopped"), skipped: t("Not run") })[status];

/** The color of a job's state, as of a run in that state. */
const jobHealth = (status: JobStatus) => ({ waiting: "none", running: "active", completed: "done", failed: "warning", stopped: "wait", skipped: "none" })[status];

/** One job of a queue: its name, its run and how it stands, and why when it did not complete. */
function QueuedJob(props: { job: Pick<QueueJob, "label" | "status" | "runs"> & { reason?: string | null }; run?: ExperimentRun; device?: string }) {
  const { job, run } = props;
  const last = job.runs.at(-1);
  return (
    <li className="border-b border-border py-2">
      <div className="flex items-baseline gap-4">
        <span className="min-w-0 flex-1 text-sm">
          {jobName(job.label, t)}
          {last ? <code className="ml-2 text-xs text-muted-foreground" title={last}>{shortId(last)}</code> : null}
          {props.device ? <span className="ml-2 text-xs text-muted-foreground">GPU {props.device}</span> : null}
        </span>
        {run?.samples === undefined ? null : <span className="tabular-nums">{t("{count} samples", { count: run.samples })}</span>}
        <span className={"w-32 flex-none health-" + jobHealth(job.status)}>{jobStatusLabel(job.status)}</span>
      </div>
      {job.reason ? <div className="text-xs text-muted-foreground wrap-anywhere">{job.reason}</div> : null}
    </li>
  );
}

/** A batch that is going: its jobs, and what can be done about it. */
function Batch(props: { project: string; batch: QueueBatch; runs: ExperimentRun[]; changed: () => void; notify: StudioProps["notify"] }) {
  const { batch } = props;
  const [busy, setBusy] = useState(false);
  const change = (action: "pause" | "continue" | "stop" | "forget") => {
    setBusy(true);
    service
      .changeQueue(props.project, batch.id, action)
      .then(props.changed)
      .catch((error: unknown) => props.notify(messageOf(error)))
      .finally(() => setBusy(false));
  };
  return (
    <section aria-label={batchName(batch.title, t)}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium">{batchName(batch.title, t)}</span>
        <span className="flex-1 text-xs text-muted-foreground" title={whenFull(batch.createdAt)}>
          {[batch.by ? t("by the assistant") : "", queueText({ mode: batch.place.kind, minutes: batch.minutes, parallel: batch.parallel, runs: [] }), batch.place.target?.host, when(batch.createdAt)].filter(Boolean).join(" · ")}
        </span>
        {batch.stopped ? (
          <Button variant="outline" size="small" disabled={busy} title={t("Takes the batch off the list. A host that does not answer may still be working on it.")} onClick={() => change("forget")}>
            {t("Forget")}
          </Button>
        ) : (
          <>
            <Button variant="outline" size="small" disabled={busy} title={batch.paused ? undefined : t("What is running goes on; nothing more is started.")} onClick={() => change(batch.paused ? "continue" : "pause")}>
              {batch.paused ? t("Continue") : t("Pause")}
            </Button>
            <Button variant="danger" size="small" disabled={busy} onClick={() => change("stop")}>
              {t("Stop")}
            </Button>
          </>
        )}
      </div>
      {batch.stopped ? (
        <p role="status" className="health-wait mt-1 text-xs whitespace-normal!">{t("Stopping what is still running.")}</p>
      ) : null}
      <ul className="m-0 mt-2 list-none border-t border-border p-0">
        {batch.jobs.map((job) => (
          <QueuedJob key={job.id} job={job} run={props.runs.find((run) => run.id === job.runs.at(-1))} device={job.slot === undefined ? undefined : batch.devices[job.slot]} />
        ))}
      </ul>
    </section>
  );
}

/** Plans batches of runs, which the runtime then works through, and shows how they go. */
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
    [parallel, side] = useState(1),
    [devices, setDevices] = useState(""),
    [retry, allow] = useState(false),
    [keepGoing, goOn] = useState(false);
  const [allocation, set] = useState({ cpus: 2, gpus: 1, memoryGiB: 8, partition: "" });
  const [batches, setBatches] = useState<QueueBatch[]>([]);
  const [approved, approve] = useState("");
  const versions = props.records.versions.filter((v) => !v.archived && !v.imported && v.command);
  const version = versions.find((v) => v.id === id) ?? (!id ? runnableVersion(versions) : undefined);
  const plan = version ? { version, mode, seeds, minutes, rate, parallel, devices, retry, keepGoing, allocation } : null;
  const notes = notesOf(props.records.entries);
  let estimate: ReturnType<typeof queuePreview> | undefined, error;
  try {
    if (plan) estimate = queuePreview(plan);
  } catch (e) {
    error = messageOf(e);
  }
  const project = props.project.id;
  const { notify } = props;
  // The queue as the runtime has it, read again whenever it or a run changes.
  const look = useCallback(() => {
    service
      .queue(project)
      .then((queue) => setBatches(queue.items))
      .catch((error: unknown) => notify(messageOf(error)));
  }, [project, notify]);
  useEffect(() => {
    look();
    return desktop.live.onResearchChange(look, "queue", "runs");
  }, [look]);
  const going = batches.filter((batch) => !batch.endedAt);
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
              options={[...versions].reverse().map((v) => ({ value: v.id, label: versionTitle(props.records, v.id), hint: [v.seedOf && v.seeds?.length ? t("Seed {seed}", { seed: v.seeds.join(", ") }) : "", v.id, v.command].filter(Boolean).join(" · ") }))}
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
            <Field label={t("Jobs at once")}>
              <Input type="number" min="1" max="16" value={parallel} onChange={(e) => side(Number(e.target.value))} />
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
          {mode === "local" && parallel > 1 ? (
            <Field label={t("GPUs, one for each job at once · leave blank to let the program choose")}>
              <Input placeholder="0, 1" value={devices} onChange={(e) => setDevices(e.target.value)} />
            </Field>
          ) : null}
          <CheckboxField checked={keepGoing} onCheckedChange={goOn}>
            {t("Go on with the other jobs when one fails")}
          </CheckboxField>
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
                        parallel > 1 ? t("done within {hours} h", { hours: estimate!.longest.toFixed(2) }) : "",
                        estimate!.gpuHours.toFixed(2) + " GPU h",
                        rate ? "$" + estimate!.cost.toFixed(2) : t("Price unknown"),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                  </dd>
                </>
              ) : null}
            </dl>
            <CheckboxField checked={approved === signature} onCheckedChange={(on) => approve(on ? signature : "")}>
              {t("I reviewed the command, inputs, target and resource limits")}
            </CheckboxField>
            <Button
              disabled={busy || !plan || !estimate || approved !== signature || (mode !== "local" && !host)}
              onClick={() =>
                void act(async () => {
                  if (!plan) return;
                  await service.queueRuns(project, queueRequest(plan, place));
                  approve("");
                  look();
                })
              }
            >
              {t("Add to the queue")}
            </Button>
          </Card>
          <p className="text-xs text-muted-foreground">
            {t("The queue goes on whatever the window shows, one batch at a time on each machine. Quitting the app interrupts the job that is running here. It is taken up again when the app opens: a program that skips the samples it already has goes on from them, and any other starts over. Seeds need a program that reads WORKBENCH_RUN_SEED. Estimates leave out waiting and setup.")}
          </p>
          <p role="status" className="text-xs text-muted-foreground empty:hidden">
            {notice}
          </p>
        </div>
        {going.length ? (
          <>
            <h3 className="mt-7 mb-2 text-sm font-semibold">{t("In the queue")}</h3>
            <div className="flex flex-col gap-6">
              {going.map((batch) => (
                <Batch key={batch.id} project={project} batch={batch} runs={props.records.runs} changed={look} notify={props.notify} />
              ))}
            </div>
          </>
        ) : null}
        {queues.length ? (
          <>
            <h3 className="mt-7 mb-2 text-sm font-semibold">{t("Earlier queues")}</h3>
            <div className="setup">
              {queues.map((n) => {
                const queue = queueOf(n.body);
                const ended = queue?.jobs?.map((job) => job.status) ?? queue?.runs.map(([, status]) => status) ?? [];
                const done = ended.filter((status) => status === "completed").length;
                const failed = ended.filter((status) => status === "failed").length;
                return (
                  <details key={n.id}>
                    <summary title={n.subject}>
                      {versionTitle(props.records, n.subject)}{" "}
                      <small title={whenFull(n.at)}>{[ended.length ? t("{done} of {count} done", { done, count: ended.length }) : "", failed ? t("{count} failed", { count: failed }) : "", when(n.at)].filter(Boolean).join(" · ")}</small>
                    </summary>
                    {queue ? (
                      <>
                        <p className="text-xs text-muted-foreground">{queueText(queue)}</p>
                        {queue.jobs?.length ? (
                          <ul className="m-0 mt-2 list-none border-t border-border p-0">
                            {queue.jobs.map((job) => (
                              <QueuedJob key={job.label + job.version} job={job} run={props.records.runs.find((run) => run.id === job.runs.at(-1))} />
                            ))}
                          </ul>
                        ) : queue.runs.length ? (
                          <ul className="m-0 mt-2 list-none border-t border-border p-0">
                            {queue.runs.map(([id, status]) => (
                              <PastRun key={id} run={props.records.runs.find((r) => r.id === id) ?? { id, status }} />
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
