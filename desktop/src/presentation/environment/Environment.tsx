import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ProgramStatus } from "../../application/admin.js";
import { desktop } from "../../application/desktop.js";
import { coalesce } from "../../application/refresh.js";
import { when, whenFull } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { bytesText, devicesText, kitState, type EnvironmentJob, type EnvironmentKit, type EnvironmentRecord, type ExperimentDraft } from "../../domain/research.js";
import { Heading, Row, Table } from "../home/Row.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { Badge } from "../ui/base/Badge.js";
import { Button } from "../ui/base/Button.js";
import { Card } from "../ui/base/Card.js";
import { CheckboxField } from "../ui/base/Checkbox.js";
import { classes } from "../ui/base/classes.js";
import { Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { messageOf, Page } from "../ui/Parts.js";
import { useRecords } from "../ui/useRecords.js";
import { RemoteTargetEditor, RentedMachines } from "./RemoteExecution.js";

const service = desktop.research;
const MUTED = "text-xs text-muted-foreground";
/** As wide as a form is read at, which is as wide as the page's text. */
const FORM = "max-w-[46rem]";
/** A line with what it is about on the left and its buttons on the right, which go under it when there is no room. */
const LINE = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2";
const JOB_LABELS = { create: t("Create the environment"), install: t("Install packages"), sync: t("Sync from the lock file") } as const;

/** The runtime's package kits in the interface's language, by id; a kit not listed here shows the runtime's English. */
const KIT_TEXT: Record<string, { title: string; what: string }> = {
  core: { title: t("What the app's helpers need"), what: t("Looking inside a model and the environment check load models with these. Installed with the environment unless you say not to.") },
  interpretability: { title: t("Interpretability"), what: t("TransformerLens for hooks and patching, SAELens for sparse autoencoders, einops for the tensor shapes.") },
  training: { title: t("Post-training"), what: t("TRL for SFT and DPO, PEFT for adapters, datasets and accelerate underneath them.") },
  analysis: { title: t("Analysis"), what: t("pandas and matplotlib for tables and figures from a run's samples.") },
  notebooks: { title: t("Notebooks"), what: t("Jupyter and a kernel, for notebooks beside the code.") },
  "language-server": { title: t("Python language server"), what: t("Basedpyright for type inference, completions, diagnostics and definition navigation in source files.") },
};

/**
 * uv as a program the app downloads, offered while this computer has none: the pinned release, its size, the download's
 * progress, and why it matters here. With uv, a computer without Python gets one as the environment is made. Once uv is
 * installed the record is read again, and this gives way to the Create form.
 */
function UvDownload(props: { hasPython: boolean; onInstalled: () => void; notify: (message: string) => void }) {
  const [status, setStatus] = useState<ProgramStatus | null>(null);
  const { notify, onInstalled } = props;
  const load = useMemo(() => coalesce(() => desktop.admin.program("uv").then(setStatus, (error) => notify(messageOf(error)))), [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const progress = status?.install;
  const busy = Boolean(progress && ["downloading", "verifying", "unpacking"].includes(progress.state));
  // A download in progress is read again often, so the bar moves.
  useEffect(() => {
    if (!busy) return undefined;
    const timer = window.setInterval(() => void load(), 700);
    return () => window.clearInterval(timer);
  }, [busy, load]);

  useEffect(() => {
    if (status?.installed) onInstalled();
  }, [status?.installed, onInstalled]);

  async function install() {
    try {
      setStatus(await desktop.admin.installProgram("uv"));
    } catch (error) {
      notify(messageOf(error));
    }
  }

  if (!status || status.installed) return null;
  const megabytes = status.downloadSize ? `${Math.round(status.downloadSize / 1048576)} MB` : "";
  const percent = progress && progress.total ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : 0;
  const text = !status.downloadVersion
    ? t("Neither uv nor Python is on this computer, and no uv download is pinned for it. Install uv (astral.sh/uv) or Python, then come back.")
    : busy
      ? progress!.state === "downloading"
        ? t("Downloading… {received} of {total} MB", { received: Math.round(progress!.received / 1048576), total: Math.round(progress!.total / 1048576) })
        : progress!.state === "verifying" ? t("Checking the download against its pinned checksum…") : t("Unpacking…")
      : props.hasPython
        ? t("With uv, a Python version can be picked and installs are faster. The app can download uv {version} from its release, checked against a checksum pinned in the app.", { version: status.downloadVersion })
        : t("Neither uv nor Python is on this computer. The app can download uv {version} from its release, checked against a checksum pinned in the app; when the environment is made, uv installs a Python first.", { version: status.downloadVersion });
  return (
    <div className={classes(FORM, props.hasPython && "mt-5 border-t border-border pt-4")}>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <p className={props.hasPython ? classes(MUTED, "flex-[1_1_260px]") : "basis-full text-sm"}>{text}</p>
        {status.downloadVersion ? (
          <Button variant={props.hasPython ? "outline" : "default"} disabled={busy} onClick={() => void install()}>
            {busy ? t("Downloading…") : progress?.state === "failed" ? t("Try Again") : megabytes ? t("Download uv ({size})", { size: megabytes }) : t("Download uv")}
          </Button>
        ) : null}
      </div>
      {busy ? <progress className="mt-3 w-full" aria-label={t("Downloading…")} max={100} value={progress!.state === "downloading" ? percent : 100} /> : null}
      {progress?.state === "failed" ? <p className="mt-2 text-xs text-destructive">{progress.error}</p> : null}
    </div>
  );
}

/** How long a job may take before it is stopped. It applies to whatever changes the managed environment, so it stands wherever that is done. */
function JobTimeout(props: { minutes: string; valid: boolean; onChange: (minutes: string) => void }) {
  return (
    <Field label={t("Job timeout (minutes)")} className="w-40 flex-none">
      <Input type="number" min={1} max={1440} step={1} aria-invalid={!props.valid || undefined} value={props.minutes} onChange={(event) => props.onChange(event.target.value)} />
    </Field>
  );
}

/** What the timeout is for, or what is wrong with it, under the form it is in. */
function TimeoutNote(props: { valid: boolean }) {
  return props.valid ? <p className={MUTED}>{t("The timeout applies to every job here: creating the environment, syncing it, and each install, kits included.")}</p> : <p className="text-xs text-destructive">{t("Choose 1 to 1440 whole minutes.")}</p>;
}

/** One thing the interpreter said about itself, between its name and where it comes from. */
function Fact(props: { label: string; value: string; title?: string; note: ReactNode }) {
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <div className={MUTED}>{props.label}</div>
      <div className="mt-0.5 text-sm font-semibold" title={props.title}>{props.value}</div>
      <div className={classes(MUTED, "mt-0.5")}>{props.note}</div>
    </div>
  );
}

/** What the interpreter answered when it was last asked: what it is, what it computes on, its packages and its programs. */
function Report({ record }: { record: EnvironmentRecord }) {
  const report = record.report;
  if (!report) return null;
  return (
    <>
      <Card className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-x-8 gap-y-4">
        <Fact label="Python" value={report.version} note={<code>{report.executable}</code>} />
        <Fact label={t("Compute")} value={devicesText(report)} note={`${t("{count} CPUs", { count: report.cpus ?? "?" })} · ${report.platform}`} />
        <Fact label={t("Checked")} value={when(record.checkedAt)} title={whenFull(record.checkedAt)} note={t("with {python}", { python: record.checkedWith ?? "" })} />
      </Card>
      <div className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(min(100%,380px),1fr))] items-start gap-x-12 gap-y-6">
        <Table label={t("Packages and their versions")}>
          <thead>
            <tr>
              <th scope="col" className="w-36">{t("Package")}</th>
              <th scope="col">{t("Version")}</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(report.packages).map(([name, installed]) => (
              <tr key={name}>
                <td className="font-mono text-xs">{name}</td>
                <td>{installed ?? <span className={MUTED}>{t("Not installed")}</span>}</td>
              </tr>
            ))}
          </tbody>
        </Table>
        {report.programs ? (
          <Table label={t("Programs on the interpreter's PATH")}>
            <thead>
              <tr>
                <th scope="col" className="w-28">{t("Program")}</th>
                <th scope="col">{t("Version")}</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(report.programs).map(([name, found]) => (
                <tr key={name}>
                  <td className="font-mono text-xs">{name}</td>
                  <td>
                    {found ? (
                      <span className="flex flex-wrap items-baseline gap-x-2.5">
                        <span>{found.version ?? t("found, no version said")}</span>
                        <code className={MUTED}>{found.path}</code>
                      </span>
                    ) : (
                      <span className={MUTED}>{t("Not on PATH")}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : null}
      </div>
    </>
  );
}

/** How a job went, in words and by the dot they stand after. */
function jobState(job: EnvironmentJob): { mark: string; text: string } {
  switch (job.status) {
    case "running": return { mark: "health-active", text: t("Running") };
    case "completed": return { mark: "health-done", text: t("Execution completed") };
    case "timed_out": return { mark: "health-warning", text: t("timed out; processes stopped") };
    case "failed": return { mark: "health-warning", text: t("failed (exit {code})", { code: job.exitCode ?? "?" }) };
    case "interrupted": return { mark: "health-warning", text: t("interrupted: the runtime that started it is gone") };
  }
}

/** The last change made to the managed environment: what ran, how it went, and the end of what it wrote. */
function Job(props: { job: EnvironmentJob; onStop: () => void }) {
  const { job } = props;
  const state = jobState(job);
  const running = job.status === "running";
  return (
    <Card className="mt-6">
      <div className={classes(LINE, "min-h-7")}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-sm">
          <strong>{JOB_LABELS[job.kind]}</strong>
          <span className={classes(state.mark, "whitespace-normal!")}>{state.text}</span>
        </div>
        {running ? (
          <Button variant="outline" size="small" onClick={props.onStop}>
            {t("Stop")}
          </Button>
        ) : (
          <span className={MUTED} title={whenFull(job.endedAt ?? job.startedAt)}>{when(job.endedAt ?? job.startedAt)}</span>
        )}
      </div>
      {job.error ? <p className="text-xs text-destructive">{job.error}</p> : null}
      {running && job.timeoutSeconds ? <p className={MUTED}>{t("Stops after {minutes} minutes. You can stop it sooner.", { minutes: job.timeoutSeconds / 60 })}</p> : null}
      <pre className="border-t border-border pt-3 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{job.logTail || t("Nothing written yet.")}</pre>
      {job.logLines > 40 ? <p className={MUTED}>{t("The last 40 of {count} lines; the whole log is in {path}.", { count: job.logLines, path: ".workbench/research/environment-job.log" })}</p> : null}
    </Card>
  );
}

/** One kit: what it is for, its packages, and once there is an environment to put it in, what is there and the way to add the rest. */
function Kit(props: { kit: EnvironmentKit; exists: boolean; disabled: boolean; onInstall: () => void }) {
  const { kit, exists } = props;
  const state = kitState(kit);
  return (
    <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_112px] items-start gap-x-8 gap-y-1.5 border-b border-border py-(--cell-y) @max-[720px]:grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {KIT_TEXT[kit.id]?.title ?? kit.title}
          {kit.bundled ? <Badge size="small">{t("Bundled")}</Badge> : null}
        </div>
        <p className={MUTED}>{KIT_TEXT[kit.id]?.what ?? kit.what}</p>
      </div>
      <div className="flex min-w-0 flex-wrap gap-x-4 pt-px text-xs text-muted-foreground @max-[720px]:order-last @max-[720px]:col-span-full">
        {kit.packages.map((item) => (
          <span key={item.name}>
            <code className={exists && item.installed ? "text-foreground" : undefined}>{item.name}</code>
            {exists ? ` ${item.installed ?? t("not installed")}` : null}
          </span>
        ))}
      </div>
      <div className="flex justify-end self-center text-xs">
        {!exists ? null : state === "installed" ? (
          <span className="health-done">{t("Installed")}</span>
        ) : (
          <Button variant="outline" size="small" disabled={props.disabled} onClick={props.onInstall}>
            {state === "partly" ? t("Install the rest") : t("Install")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The Python the project's experiments run in: a managed one the app makes and fills, or any other, what it has, and the files that pin it. */
export function Environment(props: ScreenProps) {
  const projectId = props.project.id;
  const { value, refresh } = useRecords(async () => ({ environment: await service.environment(projectId), drafts: (await service.experiments(projectId)).items }), props.notify);
  const [python, setPython] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [withCore, setWithCore] = useState(true);
  const [version, setVersion] = useState("");
  const [extra, setExtra] = useState("");
  const [timeoutMinutes, setTimeoutMinutes] = useState("30");
  const timeoutSeconds = Number(timeoutMinutes) * 60;
  const timeoutValid = Number.isInteger(Number(timeoutMinutes)) && timeoutSeconds >= 60 && timeoutSeconds <= 86_400;
  const record = value?.environment ?? null;
  const shown = python ?? record?.python ?? record?.suggestedPython ?? "";
  const job = record?.job ?? null;
  const running = job?.status === "running";
  const managed = record?.tools.managed;

  // A running job is read again every two seconds, so its log moves.
  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [refresh, running]);

  async function act(action: () => Promise<unknown>) {
    try {
      await action();
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    }
  }

  async function save() {
    await act(() => service.setEnvironment(projectId, shown.trim()));
    setPython(null);
  }

  async function check() {
    setChecking(true);
    try {
      if (python !== null || (!record?.python && record?.suggestedPython)) await service.setEnvironment(projectId, shown.trim());
      setPython(null);
      await service.checkEnvironment(projectId);
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    } finally {
      setChecking(false);
    }
  }

  /** Adds a lock file to an experiment's environment inputs, so freezing a version records its hash. */
  async function pin(draft: ExperimentDraft, path: string) {
    const current = draft.inputs?.environment ?? [];
    if (current.includes(path)) return;
    await act(() => service.updateExperiment(projectId, draft, { inputs: { ...draft.inputs, environment: [...current, path] } }));
  }

  const newest = value?.drafts.at(-1);
  const tool = record?.tools.uv ? "uv" : record?.tools.python3 ? "python3 -m venv" : null;
  const suggested = Boolean(!record?.python && record?.suggestedPython);
  const timeout = <JobTimeout minutes={timeoutMinutes} valid={timeoutValid} onChange={setTimeoutMinutes} />;

  return (
    <Page title={t("Environment")} lead={t("Experiments and looking inside run with this Python. The app can make one in the project and fill it with what the work needs; it installs nothing you did not ask for.")}>
      <Heading data-tour="environment-interpreter">{t("Interpreter")}</Heading>
      <form
        className={classes(FORM, "flex flex-wrap items-end gap-2")}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="Python" className="flex-[1_1_300px]">
          <Input value={shown} placeholder=".venv/bin/python" spellCheck={false} onChange={(event) => setPython(event.target.value)} />
        </Field>
        {python !== null || suggested ? (
          <Button type="submit" variant="outline" disabled={python === null && !shown.trim()}>
            {t("Save")}
          </Button>
        ) : null}
        <Button variant={managed?.exists ? "default" : "outline"} disabled={checking || running || !shown.trim()} onClick={() => void check()}>
          {checking ? t("Asking…") : t("Check")}
        </Button>
      </form>
      {suggested ? <p className={classes(MUTED, "mt-2")}>{managed?.exists && record?.suggestedPython === managed.python ? t("The managed environment. Save it to keep it.") : t("Taken from the newest experiment's command. Save it to keep it.")}</p> : null}
      {record && !record.python && !record.suggestedPython ? <p className={classes(MUTED, "mt-2")}>{t("Enter the path to the Python that runs your experiments, start an experiment's command with it, or create the managed environment below.")}</p> : null}
      {record?.report ? <Report record={record} /> : record ? <p className={classes(MUTED, "mt-4")}>{t("Not checked yet. Check asks the interpreter for its version, the packages research code leans on, the devices torch can see, and which programs are on its PATH.")}</p> : null}

      <Heading data-tour="environment-managed">{t("Managed environment")}</Heading>
      {!record ? null : managed?.exists ? (
        <div className={FORM}>
          <div className={LINE}>
            <span className="flex min-w-0 flex-wrap items-center gap-x-3 text-sm [overflow-wrap:anywhere]">
              <span>
                <code>{managed.path}</code> <span className="text-muted-foreground">{t("in the project")}</span>
              </span>
              {record.python === managed.python ? <span className="health-done">{t("In use")}</span> : null}
            </span>
            <div className="flex flex-wrap gap-2">
              {record.python !== managed.python ? (
                <Button variant="outline" onClick={() => void act(() => service.setEnvironment(projectId, managed.python))}>
                  {t("Use it")}
                </Button>
              ) : null}
              <Button variant="outline" disabled={running || !timeoutValid || !record.lockFiles.length} title={record.lockFiles.length ? t("Brings it to what the lock file says") : t("No lock file at the project's root")} onClick={() => void act(() => service.installPackages(projectId, { sync: true, timeoutSeconds }))}>
                {t("Sync from lock file")}
              </Button>
            </div>
          </div>
          {record.lockFiles.length ? null : <p className={classes(MUTED, "mt-1")}>{t("No lock file at the project's root, so there is nothing to sync from; a uv.lock, requirements.txt or pyproject.toml there would be.")}</p>}
          <form
            className="mt-4 mb-2 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const names = extra.split(/[\s,]+/).filter(Boolean);
              if (names.length) void act(() => service.installPackages(projectId, { packages: names, timeoutSeconds })).then(() => setExtra(""));
            }}
          >
            <Field label={t("Other packages")} className="flex-[1_1_240px]">
              <Input value={extra} placeholder="rich scipy>=1.10" spellCheck={false} onChange={(event) => setExtra(event.target.value)} />
            </Field>
            {timeout}
            <Button type="submit" variant="outline" disabled={running || !timeoutValid || !extra.trim()}>
              {t("Install")}
            </Button>
          </form>
          <TimeoutNote valid={timeoutValid} />
        </div>
      ) : (
        <>
          {tool ? (
            <form
              className={classes(FORM, "flex flex-col items-start gap-3")}
              onSubmit={(event) => {
                event.preventDefault();
                void act(() => service.createEnvironment(projectId, { python: version.trim() || undefined, withCore, timeoutSeconds }));
              }}
            >
              <p className="text-sm">
                {t("No managed environment yet. The app can make one in the project with {tool}:", { tool })} <code>{managed?.path}</code>
              </p>
              <CheckboxField checked={withCore} onCheckedChange={setWithCore}>
                {t("Also install what the app's helpers need (torch, transformers, numpy)")}
              </CheckboxField>
              <div className="flex flex-wrap items-end gap-2">
                {record.tools.uv ? (
                  <Field label={t("Python version")} className="w-40 flex-none">
                    <Input value={version} placeholder="3.12" onChange={(event) => setVersion(event.target.value)} />
                  </Field>
                ) : null}
                {timeout}
              </div>
              <TimeoutNote valid={timeoutValid} />
              <Button type="submit" disabled={running || !timeoutValid}>
                {t("Create")}
              </Button>
            </form>
          ) : null}
          {record.tools.uv ? null : <UvDownload hasPython={Boolean(record.tools.python3)} onInstalled={() => void refresh()} notify={props.notify} />}
        </>
      )}
      {job ? <Job job={job} onStop={() => void act(() => service.stopEnvironmentJob(projectId))} /> : null}

      <Heading data-tour="environment-kits">{t("Kits")}</Heading>
      <p className={MUTED}>{t("Packages for one kind of work. Which are installed is read from the last check of the managed environment.")}</p>
      {record && !managed?.exists ? <p className="health-wait mb-2.5 text-xs">{t("Create the managed environment first")}</p> : null}
      <div className="border-t border-border empty:hidden">
        {record?.kits.map((kit) => (
          <Kit key={kit.id} kit={kit} exists={Boolean(managed?.exists)} disabled={running || !timeoutValid} onInstall={() => void act(() => service.installPackages(projectId, { kit: kit.id, timeoutSeconds }))} />
        ))}
      </div>

      <Heading data-tour="environment-locks">{t("What pins it")}</Heading>
      <p className={MUTED}>{t("A lock file frozen with a version is kept with it, so the same packages can be installed again later. Each run also records the packages it really had, and says when they are not those of the last one.")}</p>
      {record && record.lockFiles.length === 0 ? <p className={MUTED}>{t("No lock file at the project's root. A uv.lock, requirements.txt or pyproject.toml here would be listed with its hash, and can be made part of what a version freezes.")}</p> : null}
      <div className="border-t border-border empty:hidden">
        {record?.lockFiles.map((file) => (
          <Row key={file.path}>
            <span className="text-sm">
              <code>{file.path}</code> <span className={classes(MUTED, "ml-2")} title={file.sha256}>{bytesText(file.size)} · <code>{file.sha256.slice(0, 12)}</code></span>
            </span>
            {!newest ? null : newest.inputs?.environment?.includes(file.path) ? (
              <span className="health-done text-xs">{t("Frozen with each version")}</span>
            ) : (
              <Button variant="outline" size="small" className="max-w-80!" title={t("Freeze with versions of {experiment}", { experiment: newest.title })} onClick={() => void pin(newest, file.path)}>
                <span className="min-w-0 truncate">{t("Freeze with versions of {experiment}", { experiment: newest.title })}</span>
              </Button>
            )}
          </Row>
        ))}
      </div>

      <Heading>{t("Other computers")}</Heading>
      <div className="setup">
        <RemoteTargetEditor projectId={projectId} notify={props.notify} />
        <RentedMachines projectId={projectId} notify={props.notify} />
      </div>
    </Page>
  );
}
