import { useState, type ReactNode } from "react";
import { desktop } from "../../application/desktop.js";
import { when, whenFull } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { runnableVersion, type FrozenVersion, type RemoteTarget, type RentedMachine, type WorkerPairing } from "../../domain/research.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { messageOf, type Notify } from "../ui/Parts.js";
import { useRecords } from "../ui/useRecords.js";

const MUTED = "text-xs text-muted-foreground";
/** Fields side by side, as wide as a form is read at. */
const FIELDS = "mt-3 flex max-w-[46rem] flex-wrap items-end gap-3";

/** What a pairing found, in words. */
function pairingText(pairing: WorkerPairing): string {
  const where = `${pairing.host} (${pairing.system} ${pairing.machine})`;
  switch (pairing.state) {
    case "ready": return t("The app {version}'s worker is ready on {host}. Runs there use it.", { version: pairing.version, host: where });
    case "missing": return t("{host} has no worker for the app {version} yet.", { host: where, version: pairing.version });
    case "wrong_version": return t("The worker on {host} is not the app {version}{found}. Install the matching one.", { host: where, version: pairing.version, found: pairing.found ? ` (${pairing.found})` : "" });
    case "broken": return t("The worker on {host} did not answer: {reason}", { host: where, reason: pairing.reason ?? "" });
    case "unsupported": return pairing.reason ?? t("This host's system is not supported.");
  }
}

/**
 * Configures an existing SSH host and pairs with this app's worker there. Connecting saves the host, finds the
 * worker and, when it is ready, uses it; when it is missing or another version, the person can install it, after
 * reading where it goes and where it comes from. Connecting never starts compute or changes host trust.
 */
export function RemoteTargetEditor(props: { projectId: string; notify: Notify }) {
  const { value, refresh } = useRecords(() => desktop.research.remoteTarget(props.projectId), props.notify);
  const [draft, setDraft] = useState<RemoteTarget | null>(null);
  const [busy, setBusy] = useState<"" | "connecting" | "installing">("");
  const [pairing, setPairing] = useState<WorkerPairing | null>(null);
  const [confirming, setConfirming] = useState(false);
  const target = draft ?? value?.target ?? { host: "", workdir: "", program: "workbench-server" };
  const change = (key: keyof RemoteTarget, text: string) => {
    setDraft({ ...target, [key]: text });
    setPairing(null);
    setConfirming(false);
  };

  async function connect() {
    setBusy("connecting");
    setPairing(null);
    setConfirming(false);
    try {
      await desktop.research.setRemoteTarget(props.projectId, target);
      setDraft(null);
      setPairing(await desktop.research.pairRemoteWorker(props.projectId));
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    } finally {
      setBusy("");
    }
  }

  async function install() {
    setBusy("installing");
    setConfirming(false);
    try {
      setPairing(await desktop.research.installRemoteWorker(props.projectId));
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    } finally {
      setBusy("");
    }
  }

  const installable = pairing && (pairing.state === "missing" || pairing.state === "wrong_version" || pairing.state === "broken") && pairing.source;
  return (
    <details>
      <summary>
        {t("Remote execution over SSH")}
        <small>{value?.target?.host ? <code>{value.target.host}</code> : value ? t("Not set") : null}</small>
      </summary>
      <p className={MUTED}>{t("Name a Linux or macOS host you can already sign in to with ssh, and the project's folder there; the code and data must already be in it. Connecting finds the app's worker on the host and can install it. SSH uses your existing configuration and known_hosts; the app stores no keys or passwords.")}</p>
      <div className={FIELDS}>
        <Field label={t("SSH host, user@host or ssh://user@host:port")} className="flex-[1_1_260px]">
          <Input value={target.host} placeholder="gpu-box" spellCheck={false} onChange={(event) => change("host", event.target.value)} />
        </Field>
        <Field label={t("Existing remote project directory")} className="flex-[1_1_260px]">
          <Input value={target.workdir} placeholder="/home/me/research" spellCheck={false} onChange={(event) => change("workdir", event.target.value)} />
        </Field>
      </div>
      <details className="mt-3 max-w-[46rem]">
        <summary className="text-xs">{t("Worker program")}</summary>
        <Field label={t("The workbench-server runs use on the host; connecting fills it in")} className="mt-2">
          <Input value={target.program} spellCheck={false} onChange={(event) => change("program", event.target.value)} />
        </Field>
      </details>
      <Button variant="outline" className="mt-4" disabled={busy !== "" || !target.host || !target.workdir || !target.program} onClick={() => void connect()}>
        {busy === "connecting" ? t("Connecting…") : t("Connect")}
      </Button>
      {pairing ? (
        <Notice tone={pairing.state === "ready" ? "good" : "wait"} className="mt-3 max-w-[46rem] py-3">
          <p>
            {pairingText(pairing)}
            {pairing.installed ? ` ${t("Installed and checked.")}` : ""}
          </p>
          {installable && !confirming ? (
            <Button variant="outline" size="small" className="mt-2.5" disabled={busy !== ""} onClick={() => setConfirming(true)}>
              {busy === "installing" ? t("Installing…") : t("Install worker")}
            </Button>
          ) : null}
          {installable && confirming ? (
            <>
              <p className="mt-2.5 text-sm font-medium">{t("Install the app {version}'s worker at {path} on {host}?", { version: pairing.version, path: pairing.path, host: pairing.host })}</p>
              <p className="mt-1">
                {pairing.source === "this computer" ? t("It is this computer's own copy of the app's program, sent over ssh.") : t("It is downloaded from this version's GitHub release, checked against the hash built into this app, and sent over ssh only if it matches.")}{" "}
                {t("It goes into your home folder, needs no administrator rights, and is hashed again on the host.")}
              </p>
              <div className="mt-2.5 flex gap-2">
                <Button size="small" onClick={() => void install()}>
                  {t("Install")}
                </Button>
                <Button variant="ghost" size="small" onClick={() => setConfirming(false)}>
                  {t("Cancel")}
                </Button>
              </div>
            </>
          ) : null}
        </Notice>
      ) : null}
    </details>
  );
}

/** GPUtw's own words for a machine that is still rented, in the interface's; one not listed here is shown as it came. */
const MACHINE_STATES: Record<string, string> = { DEPLOYING: t("Starting"), RUNNING: t("Running"), STOPPED: t("Stopped") };

/** How a rented machine stands, in a word. */
function machineState(machine: RentedMachine): string {
  if (machine.state === "stopped") return t("Stopped");
  if (machine.state === "deleted") return t("deleted");
  return machine.status ? (MACHINE_STATES[machine.status] ?? machine.status) : t("rented");
}

/** One machine the app rented: its name, how it stands, what it costs, and the way to stop it while it does. */
function Machine(props: { machine: RentedMachine; busy: string; onStop: () => void }) {
  const { machine, busy } = props;
  const rented = machine.state === "rented";
  // GPUtw can have stopped it by itself, before the app has ended the rental.
  const going = rented && machine.status !== "STOPPED";
  const price = machine.hourlyRate != null ? t("{price} an hour", { price: String(machine.hourlyRate) }) : t("price not given");
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-1.5 text-xs last:border-b-0">
      <code className="min-w-40 flex-[1_1_160px] text-foreground">{machine.name || machine.instanceId}</code>
      <span className={classes("min-w-24", going ? "health-active" : "health-none")}>{machineState(machine)}</span>
      <span className="flex-[2_1_260px] text-muted-foreground" title={whenFull(machine.endedAt)}>
        {rented || !machine.endedAt ? t("{price} · stops itself {hours} h after it was rented", { price, hours: String(machine.autoStopHours) }) : t("{price} · ended {when}", { price, when: when(machine.endedAt) })}
      </span>
      <span className="flex min-w-16 justify-end">
        {rented ? (
          <Button variant="outline" size="small" disabled={busy !== ""} onClick={props.onStop}>
            {busy === machine.instanceId ? t("Stopping…") : t("Stop")}
          </Button>
        ) : null}
      </span>
    </li>
  );
}

/**
 * The person's GPUtw key, which lets the assistant rent GPU machines for the project, and the machines it rented. The
 * key goes to the runtime once and never comes back; every rental waits for the person's approval in the chat, and
 * every machine stops itself when its timer ends. A machine can be stopped here at any time.
 */
export function RentedMachines(props: { projectId: string; notify: Notify }) {
  const { value, refresh } = useRecords(() => desktop.research.rentedMachines(props.projectId), props.notify);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState("");

  async function save(text: string) {
    setBusy("key");
    try {
      await desktop.research.setComputeKey(text);
      setKey("");
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    } finally {
      setBusy("");
    }
  }

  async function stop(machine: RentedMachine) {
    setBusy(machine.instanceId);
    try {
      await desktop.research.stopRentedMachine(props.projectId, machine.instanceId);
      await refresh();
    } catch (error) {
      props.notify(messageOf(error));
    } finally {
      setBusy("");
    }
  }

  const machines = value?.machines ?? [];
  const running = machines.filter((machine) => machine.state === "rented");
  return (
    <details open={running.length > 0}>
      <summary>
        {t("GPU machines on GPUtw")}
        <small>{running.length ? <span className="health-active">{t("{count} running", { count: String(running.length) })}</span> : value?.configured ? t("Key stored") : value ? t("Not set") : null}</small>
      </summary>
      <p className={MUTED}>{t("With your GPUtw API key the assistant can rent a GPU machine for a run, connect it as this project's remote host and stop it afterwards. Each rental is billed by the hour and waits for your approval in the chat, in every mode; each machine stops itself after at most a day. The key stays in the app and is sent only to GPUtw. Add your SSH key in the GPUtw dashboard yourself.")}</p>
      {value?.configured ? (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
          <span className="health-done">{t("A GPUtw key is saved.")}</span>
          <Button variant="outline" size="small" disabled={busy !== ""} onClick={() => void save("")}>
            {t("Remove key")}
          </Button>
        </div>
      ) : (
        <div className={FIELDS}>
          <Field label={t("GPUtw API key")} className="flex-[1_1_260px]">
            <Input type="password" autoComplete="off" value={key} placeholder="gputw_live_…" onChange={(event) => setKey(event.target.value)} />
          </Field>
          <Button variant="outline" disabled={busy !== "" || !key.trim()} onClick={() => void save(key)}>
            {t("Save key")}
          </Button>
        </div>
      )}
      {machines.length ? (
        <ul className="mt-4 -mb-2 list-none border-t border-border p-0">
          {machines
            .slice()
            .reverse()
            .map((machine) => (
              <Machine key={machine.instanceId} machine={machine} busy={busy} onStop={() => void stop(machine)} />
            ))}
        </ul>
      ) : null}
    </details>
  );
}

/** What a version's program writes, in a word. */
const VERSION_KINDS = { evaluation: t("evaluation"), training: t("training"), analysis: t("analysis") } as const;

/** Starts an explicit version remotely; the command itself owns loading any supplied resume checkpoint. `children` comes first in
 * the form: what the versions are of, where the page does not say it already. */
export function RemoteRun(props: { projectId: string; versions: FrozenVersion[]; notify: Notify; onStarted: () => void; children?: ReactNode }) {
  const [selected, setSelected] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [checkpoint, setCheckpoint] = useState("");
  const [busy, setBusy] = useState(false);
  const versions = props.versions.filter((version) => !version.imported && !version.archived);
  const version = versions.find((version) => version.id === selected) ?? runnableVersion(versions);
  const seconds = Number(minutes) * 60;

  async function start() {
    if (!version) return;
    setBusy(true);
    try {
      const run = await desktop.research.startRemote(props.projectId, { versionId: version.id, clientId: crypto.randomUUID(), timeoutSeconds: seconds, ...(checkpoint.trim() ? { resumeFrom: checkpoint.trim() } : {}) });
      props.notify(t("Remote launch recorded: {run}. Closing the app detaches; Stop requests cancellation.", { run: run.id }), "good");
      props.onStarted();
    } catch (error) {
      props.notify(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details>
      <summary>{t("Run on the configured SSH host")}</summary>
      <p className={MUTED}>{t("Configure the host in Environment. Remote code is not uploaded or certified identical to these local frozen files. The remote worker records its working directory and git commit. Existing remote jobs keep their original target when settings change.")}</p>
      <div className={FIELDS}>
        {props.children}
        <Choice label={t("Executable version")} className="w-44" value={version?.id ?? ""} options={versions.map((item) => ({ value: item.id, label: `v${item.number} · ${VERSION_KINDS[item.kind ?? "evaluation"]}` }))} onChange={setSelected} />
        <Field label={t("Wall-clock limit (minutes)")} className="w-44">
          <Input type="number" min={1} max={10080} value={minutes} onChange={(event) => setMinutes(event.target.value)} />
        </Field>
        <Field label={t("Resume checkpoint on remote host (optional)")} className="flex-[1_1_240px]">
          <Input value={checkpoint} spellCheck={false} onChange={(event) => setCheckpoint(event.target.value)} />
        </Field>
      </div>
      {version?.command ? <pre className="mt-3 max-w-[46rem] rounded-lg bg-card px-3.5 py-2.5 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{version.command}</pre> : <p className={classes(MUTED, "mt-3")}>{t("Freeze an executable version above first.")}</p>}
      <p className={classes(MUTED, "mt-3")}>{t("The command receives WORKBENCH_RESUME_FROM; its framework must restore model, optimizer and random state. A new attempt is a new run. The wall-clock limit stops the process group; it is not a guarantee of GPU billing.")}</p>
      <Button variant="outline" className="mt-3" disabled={busy || !version || !Number.isInteger(seconds) || seconds < 60 || seconds > 604800} onClick={() => void start()}>
        {t("Start remote job")}
      </Button>
    </details>
  );
}
