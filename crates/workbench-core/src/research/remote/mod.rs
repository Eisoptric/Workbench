//! Persistent research jobs: SSH carries bounded JSON RPC; a detached Rust worker owns the remote process group. While a
//! run goes on, one SSH connection stays open and the worker streams its outputs as they grow; when it drops, the next
//! exchange starts from the bytes already here.
mod worker;
use std::collections::HashMap;
use std::io::{BufRead, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
#[cfg(test)]
use worker::advance_cursors;
pub(super) use worker::allocation;
use worker::safe_child;
pub use worker::worker_entry;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use workbench_domain::new_id;
use workbench_domain::research::{is_id, sha256_hex};
use workbench_domain::time::{iso_time, now_millis};
use workbench_tools::shell::Invocation;
use workbench_tools::{EndOnDrop, in_own_group, launch_env, no_window, run_captured};

use super::runs::Asked;
use super::{pretty, write_whole};
use crate::records::text;
use crate::{CoreError, Kernel, locked};

const OUTPUTS: [&str; 8] = [
    "samples.jsonl",
    "report.jsonl",
    "snapshot.json",
    "metrics.jsonl",
    "artifacts.jsonl",
    "stdout.log",
    "stderr.log",
    "resources.jsonl",
];
/// How much of one output a job may write before synchronization stops. Logs, metrics and resource readings grow with a
/// long training run; the records the app reads whole (samples, the report, the snapshot, the artifact list) stay small.
fn output_limit(name: &str) -> u64 {
    match name {
        "stdout.log" | "stderr.log" | "metrics.jsonl" | "resources.jsonl" => 1024 * 1024 * 1024,
        _ => 64 * 1024 * 1024,
    }
}
/// The most of a job's outputs, all together, that one message carries; while more is waiting the next one follows at once.
/// What piled up while nobody asked must not make an answer that is too long to be taken.
const CHUNK: u64 = 1024 * 1024;
/// The most one message may be: a chunk, encoded, and the state.
const MESSAGE_LIMIT: u64 = 4 * 1024 * 1024;
/// How often the worker looks at the job while a connection follows it, and how long it may stay silent before it says
/// the job is unchanged, so that both ends know the connection is alive.
const FOLLOW_EVERY: Duration = Duration::from_millis(200);
const FOLLOW_SILENCE: Duration = Duration::from_secs(5);
/// How long this side waits for a word from the worker before it treats the connection as gone.
const FOLLOW_TIMEOUT: Duration = Duration::from_secs(20);
const NOTE: &str = "Uses your SSH configuration and host verification. Install this version of workbench-server on the remote host first. Code and data are not uploaded: the host builds the run's snapshot from its own working tree and checks every file against the version, and a difference refuses the run before anything starts. Closing the app detaches; stopping explicitly requests cancellation.";
/// What a refused remote run is told to do.
const REMOTE_HINT: &str = "Bring the host's working folder to the version (with git, say), or freeze a new version, then start again.";

/// The largest file of a job's output folder that is brought here by itself, how much of it all, and for how long at most.
pub(super) const BROUGHT_ONE: u64 = 1024 * 1024;
const BROUGHT_ALL: u64 = 64 * 1024 * 1024;
const BROUGHT_WITHIN: Duration = Duration::from_secs(120);

/// The record of what this computer's runtime launched remotely, in the app's own data folder. A project's files say
/// what a run was, but they may come from anyone, so only this decides whether the app connects to a run, where to, and
/// whether it may still start it. A launch stays on record when its run has ended, for the files that are still there.
const LEDGER: &str = "remote-launches.json";
/// How long after a job's limit its host is still asked to stop it, in milliseconds.
const A_DAY: u64 = 24 * 60 * 60 * 1000;
/// How many launches that are over stay on record.
const LAUNCHES_KEPT: usize = 2000;

/// Said of a run whose remote record came with the project rather than from this runtime.
const NOT_LAUNCHED_HERE: &str = "The app did not start this remote run from this computer, so it does not connect to it or start it. Its record came with the project's files.";
/// Said of a run that was to stop, whose host did not answer, and that nobody waits for any longer.
const GIVEN_UP: &str = "Its host has not answered since it was asked to stop, and the app no longer waits for it. If the machine is still there, the job may be too; it is told to stop as soon as the host answers.";
/// Said of a run that is to stop, when nothing on this computer has to do with it any longer.
const LEFT_ALONE: &str = "Nothing on this computer follows this run any longer: its project was removed from the app while it was going, or its record came with files from elsewhere. If its machine has the job, look at it there.";
/// Said of a run whose project is being removed from the app.
const REMOVED: &str = "Its project was removed from the app while the run was going. Its host is told to stop the job as soon as it answers.";
/// Said when a file is asked for of a run that is not on record as launched here.
const NOTHING_OF_IT: &str = "The app has no record of starting this run from this computer, so it does not connect to its host. It keeps none of runs that ended under version 0.7.1 or earlier, or that came with files from elsewhere. Copy the file from there yourself.";

/// Errors that will not go away by trying again: the job is gone or was never recorded, the run is gone, the request
/// is refused, or an output is too large. Anything else, such as SSH not answering, may be temporary.
fn final_remote_error(status: u16) -> bool {
    matches!(status, 400 | 403 | 404 | 410 | 413 | 422)
}

/// Why an exchange about a run came to nothing.
enum Trouble {
    /// Nothing more will come of it: its host said so, or this computer never asked a host for it.
    Over(CoreError),
    /// The host is not there just now, or what it answered cannot be used.
    Away(CoreError),
    /// Something on this computer is in the way, such as a project on a disk that is not connected. It says nothing of the
    /// job, which goes on.
    Here(CoreError),
}

impl Trouble {
    /// What a host's answer, or its silence, comes to.
    fn of_host(error: CoreError) -> Self {
        if final_remote_error(error.status) {
            Self::Over(error)
        } else {
            Self::Away(error)
        }
    }

    /// An answer that cannot be used.
    fn unusable(message: &str) -> Self {
        Self::Away(CoreError::new(502, message))
    }
}

impl From<CoreError> for Trouble {
    fn from(error: CoreError) -> Self {
        Self::Here(error)
    }
}

impl From<std::io::Error> for Trouble {
    fn from(error: std::io::Error) -> Self {
        Self::Here(error.into())
    }
}

/// Whether this job's remote execution has a final status.
fn finished(status: &str) -> bool {
    matches!(
        status,
        "completed" | "failed" | "stopped" | "timed_out" | "refused"
    )
}

/// Whether the worker on the host refused because it is of another version of the app. Every worker says it in these words,
/// before it does anything else.
fn is_other_version(error: &CoreError) -> bool {
    error.status == 409 && error.message.starts_with("This worker is ")
}

/// An exchange that came to nothing because the host was not there, or not any longer.
fn unanswered(message: impl Into<String>) -> CoreError {
    CoreError::new(504, message)
}

/// What a run says while its host cannot be asked about it. `launched` is whether the host is known to have it.
fn cut_off(error: &CoreError, launched: bool) -> String {
    if is_other_version(error) {
        let then = if launched {
            "The job goes on there, and its results come in once that is done."
        } else {
            "The run starts once that is done."
        };
        return format!("{} {then}", error.message);
    }
    if matches!(error.status, 503 | 504) {
        return "Cannot reach the remote worker. It may still be running; cancellation is pending until acknowledged.".to_owned();
    }
    error.message.clone()
}

/// How long to wait before a host is asked again, after so many times in a row that it could not be.
fn pause_after(failures: u32) -> Duration {
    Duration::from_secs(match failures {
        0..=5 => 1,
        6..=12 => 5,
        _ => 15,
    })
}

/// Where a run was launched, with the worker its project names by now for the same host and folder. After an update of the
/// app, the worker it was launched with is of another version, which refuses this one.
fn with_worker_of(target: &Value, now: &Value) -> Value {
    let mut target = target.clone();
    let same = ["host", "workdir"]
        .iter()
        .all(|field| !text(now, field).is_empty() && target[*field] == now[*field]);
    if same && !text(now, "program").is_empty() {
        target["program"] = now["program"].clone();
    }
    target
}

/// Whether a job that has ended left files that are brought here by themselves. The host says which there are.
fn has_outputs(state: &Value) -> bool {
    let written = &state["written"];
    written["more"].as_u64().unwrap_or(0) > 0
        || written["files"].as_array().is_some_and(|files| {
            files.iter().any(|file| {
                file["size"]
                    .as_u64()
                    .is_some_and(|size| size <= BROUGHT_ONE)
            })
        })
}

/// Whether a worker's answer is the last one about a job: it has ended, and all its records have been given.
fn has_ended(answer: &Value) -> bool {
    finished(text(&answer["state"], "status")) && answer["more"] == false
}

/// Where a run's folder lies in its project: the project's folder, and the way from there. What a host sends is written by
/// that way through no link, so neither the run's folder nor one above it can lead it out of the project.
fn in_project(run: &Path) -> Result<(&Path, &Path), CoreError> {
    // <project>/.workbench/research/runs/<id>
    run.ancestors()
        .nth(4)
        .and_then(|project| Some((project, run.strip_prefix(project).ok()?)))
        .ok_or_else(|| CoreError::new(500, "The run's folder is in no project"))
}

/// Opens one of a run's records to write what its host sent, through no link, whatever changes in the folder meanwhile.
async fn record_to_write(run: &Path, name: &str) -> Result<tokio::fs::File, CoreError> {
    let (project, way) = in_project(run)?;
    let (project, record) = (project.to_path_buf(), way.join(name));
    let opened = tokio::task::spawn_blocking(move || {
        workbench_tools::file::open_beneath_to_write(&project, &record)
    });
    match opened.await.map_err(std::io::Error::other)? {
        Ok(file) => Ok(tokio::fs::File::from_std(file)),
        Err(error) if workbench_tools::file::is_no_plain_file(&error) => Err(CoreError::new(
            403,
            format!(
                "{name} is a link in the run's folder here, lies behind one or is no plain file, which the app does not write through."
            ),
        )),
        Err(error) => Err(error.into()),
    }
}

/// Saves a file a job wrote on its host in the run's output folder here, through no link.
pub(super) async fn keep_output(written: &Path, path: &str, bytes: &[u8]) -> Result<(), CoreError> {
    let run = written
        .parent()
        .ok_or_else(|| CoreError::new(500, "The output folder is in no run"))?;
    let (project, _) = in_project(run)?;
    let way = written
        .strip_prefix(project)
        .map_err(|_| CoreError::new(500, "The output folder is in no project"))?
        .join(path);
    let (project, bytes) = (project.to_path_buf(), bytes.to_vec());
    let temporary = format!(".tmp-{}", super::random_hex(8)?);
    let saved = tokio::task::spawn_blocking(move || {
        workbench_tools::file::write_beneath(&project, &way, &temporary, &bytes)
    });
    match saved.await.map_err(std::io::Error::other)? {
        Err(error) if workbench_tools::file::is_no_plain_file(&error) => Err(CoreError::new(
            403,
            "The run's output folder has a link in it.",
        )),
        saved => Ok(saved?),
    }
}

/// Fetches one file of a job's folder from where it was launched, of 16 MiB at most.
async fn artifact_bytes(target: &Value, id: &str, path: &str) -> Result<Vec<u8>, CoreError> {
    let mut bytes = Vec::new();
    let mut expected = None;
    loop {
        let response = rpc(target, &json!({ "action": "artifact", "workdir": target["workdir"], "id": id, "path": path, "cursor": bytes.len() })).await?;
        if response["size"]
            .as_u64()
            .is_none_or(|size| size > 16 * 1024 * 1024)
        {
            return Err(CoreError::new(
                413,
                "Remote artifact snapshots are limited to 16 MiB.",
            ));
        }
        if bytes.is_empty() {
            expected = response
                .get("sha256")
                .and_then(Value::as_str)
                .map(str::to_owned);
        }
        let chunk = STANDARD
            .decode(text(&response, "data"))
            .map_err(|_| CoreError::new(502, "Invalid artifact encoding."))?;
        if chunk.len() as u64 > CHUNK || (chunk.is_empty() && response["next"].is_number()) {
            return Err(CoreError::new(502, "Invalid artifact chunk."));
        }
        bytes.extend(chunk);
        if bytes.len() > 16 * 1024 * 1024 {
            return Err(CoreError::new(
                413,
                "Remote artifact snapshot is too large.",
            ));
        }
        if response["next"].is_null() {
            if expected.as_deref() != Some(sha256_hex(&bytes).as_str())
                || response["sha256"].as_str() != expected.as_deref()
            {
                return Err(CoreError::new(
                    409,
                    "The remote artifact changed during transfer.",
                ));
            }
            return Ok(bytes);
        }
        if response["next"].as_u64() != Some(bytes.len() as u64) {
            return Err(CoreError::new(502, "Invalid artifact cursor."));
        }
    }
}

/// A shell argument on the remote side; command contents themselves travel as JSON on stdin.
pub(super) fn quoted(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// Only a host alias or user@host is accepted here; extra SSH options belong in the user's SSH configuration.
pub(super) fn check_target(target: &Value) -> Result<(), CoreError> {
    if !destination_ok(text(target, "host")) {
        return Err(CoreError::new(
            400,
            "Use an SSH host alias, user@host or ssh://user@host:port, without options or shell syntax.",
        ));
    }
    // The host is Linux or macOS whatever this computer is: on Windows `Path::is_absolute` asks for a drive letter, and
    // refused every remote folder.
    if !text(target, "workdir").starts_with('/')
        || text(target, "program").is_empty()
        || text(target, "program").contains(['\n', '\r', '\0'])
    {
        return Err(CoreError::new(
            400,
            "Name an absolute remote working directory and the remote workbench-server program.",
        ));
    }
    Ok(())
}

/// Whether a host is one destination ssh takes as it is: an alias or user@host, or the same as an `ssh://` address with
/// a port, which a gateway such as GPUtw's (`ssh://pod-<id>@ssh.gputw.ai:2222`) needs. Nothing that could be an option.
pub(super) fn destination_ok(host: &str) -> bool {
    let (name, port) = match host.strip_prefix("ssh://") {
        Some(rest) => match rest.rsplit_once(':') {
            Some((name, port)) => (name, Some(port)),
            None => (rest, None),
        },
        None => (host, None),
    };
    let port_ok = port.is_none_or(|port| {
        port.len() <= 5
            && port.bytes().all(|byte| byte.is_ascii_digit())
            && port
                .parse::<u32>()
                .is_ok_and(|number| (1..=65535).contains(&number))
    });
    port_ok
        && !name.is_empty()
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"@._-".contains(&byte))
}

/// An SSH command with no terminal, agent forwarding, stored keys or disabled host verification, and a connection
/// deadline. `remote` is what the host runs, in the user's own shell there.
pub(super) fn ssh(host: &str, remote: String) -> Invocation {
    Invocation {
        file: "ssh".to_owned(),
        args: vec![
            "-T".into(),
            "-a".into(),
            "-oBatchMode=yes".into(),
            "-oConnectTimeout=10".into(),
            // A connection that follows a run stays open for hours; a dead one is noticed within a minute.
            "-oServerAliveInterval=15".into(),
            "-oServerAliveCountMax=3".into(),
            host.into(),
            remote,
        ],
        verbatim: false,
    }
}

/// This process's environment without the app's own variables, for the SSH client.
pub(super) fn ssh_env() -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
    std::env::vars_os()
        .filter(|(name, _)| !name.to_string_lossy().starts_with("WORKBENCH_"))
        .collect()
}

/// A time-bounded exchange with the worker. Every request carries this app's version, which a worker of another
/// version refuses.
pub(super) async fn rpc(target: &Value, request: &Value) -> Result<Value, CoreError> {
    check_target(target)?;
    let invocation = ssh(
        text(target, "host"),
        format!("exec {} --research-worker", quoted(text(target, "program"))),
    );
    let mut request = request.clone();
    request["workbenchVersion"] = json!(super::workers::VERSION);
    let answer = run_captured(
        &invocation,
        Path::new("."),
        &ssh_env(),
        request.to_string().as_bytes(),
        Duration::from_secs(20),
        MESSAGE_LIMIT as usize,
    )
    .await;
    if answer.timed_out || answer.code != Some(0) {
        return Err(unanswered(
            "SSH did not answer. Check the host, its installed worker, authentication and known_hosts; the remote job is not assumed stopped.",
        ));
    }
    worker_message(answer.stdout.as_bytes())
}

/// What one exchange about a remote run works with.
struct RemoteExchange {
    run: Value,
    version: Value,
    /// Where this computer launched it, from the ledger: never the project's own record.
    target: Value,
    launched: bool,
    /// Whether its records were fetched anew already, as they had changed while they came.
    again: bool,
    records: PathBuf,
    folder: PathBuf,
    request: Value,
}

/// One message from the worker, or the error it reports.
fn worker_message(bytes: &[u8]) -> Result<Value, CoreError> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| {
        CoreError::new(
            502,
            "The remote worker returned an invalid or oversized response.",
        )
    })?;
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        // The worker says how it failed, so that a job that is gone is not mistaken for a host that is away.
        let status = value
            .get("status")
            .and_then(Value::as_u64)
            .and_then(|status| u16::try_from(status).ok())
            .filter(|status| (400..600).contains(status))
            .unwrap_or(502);
        return Err(CoreError::new(status, error));
    }
    Ok(value)
}

/// The project's saved remote target, if it has one.
pub(super) async fn read_target(records: &Path) -> Result<Option<Value>, CoreError> {
    Ok(
        match tokio::fs::read(safe_child(records, "remote.json").await?).await {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes).ok(),
            Err(_) => None,
        },
    )
}

impl Kernel {
    /// Reads or sets the project's explicit remote execution target; credentials remain with SSH.
    pub async fn research_remote(
        &self,
        project: &str,
        target: Option<&Value>,
    ) -> Result<Value, CoreError> {
        let records = if target.is_some() {
            self.records_for_writing(project).await?
        } else {
            self.records_folder(project).await?
        };
        if let Some(target) = target {
            check_target(target)?;
            let mut value = json!({ "host": target["host"], "workdir": target["workdir"], "program": target["program"] });
            // A machine the app rented stays marked as the app's while its host is the same, whoever saves the folder or
            // the worker; a host the person names is theirs.
            let earlier = read_target(&records).await?;
            if let Some(earlier) = earlier.filter(|earlier| earlier["host"] == target["host"])
                && earlier.get("provisioned").is_some_and(Value::is_object)
            {
                value["provisioned"] = earlier["provisioned"].clone();
            }
            write_whole(&records.join("remote.json"), &pretty(&value)?).await?;
            self.move_launches(project, &value).await?;
        }
        let target = read_target(&records).await?;
        Ok(json!({ "target": target, "note": NOTE }))
    }

    /// Checks a configured host without starting a job or changing SSH trust.
    pub async fn research_remote_check(&self, project: &str) -> Result<Value, CoreError> {
        let settings = self.research_remote(project, None).await?;
        let check = rpc(
            &settings["target"],
            &json!({ "action": "check", "workdir": settings["target"]["workdir"] }),
        )
        .await?;
        // A worker from before versions were told says none, and it is not this app's either.
        if text(&check, "version") != super::workers::VERSION {
            return Err(CoreError::new(
                409,
                format!(
                    "The worker on the host is not the app {}. Connect in Environment to install the matching one.",
                    super::workers::VERSION
                ),
            ));
        }
        Ok(check)
    }

    /// Saves a remote launch intent before SSH runs. Retrying the same client/version cannot submit twice.
    pub async fn research_remote_start(
        self: &Arc<Self>,
        project: &str,
        request: &Value,
    ) -> Result<Value, CoreError> {
        self.remote_start_as(project, request, None, Asked::default())
            .await
    }

    /// The same, for whoever asks for it: the assistant from a chat, or the queue.
    pub(super) async fn remote_start_as(
        self: &Arc<Self>,
        project: &str,
        request: &Value,
        thread: Option<&str>,
        asked: Asked,
    ) -> Result<Value, CoreError> {
        let client = text(request, "clientId");
        if client.is_empty() {
            return Err(CoreError::new(400, "A remote start needs clientId."));
        }
        let version = self
            .research_record(project, "versions", text(request, "versionId"))
            .await?;
        if version.get("imported") == Some(&json!(true)) || version["archived"] == true {
            return Err(CoreError::new(
                409,
                "Set a command and freeze a new executable version before starting a remote job.",
            ));
        }
        let reads_runs = version["inputs"].as_array().is_some_and(|inputs| {
            inputs
                .iter()
                .any(|input| input["role"] == super::freeze::RUN_INPUT)
        });
        if reads_runs {
            return Err(CoreError::new(
                409,
                "This version reads finished runs, whose files are on this computer. Run it here.",
            ));
        }
        let timeout = request
            .get("timeoutSeconds")
            .and_then(Value::as_u64)
            .unwrap_or(3600);
        if !(1..=604800).contains(&timeout) {
            return Err(CoreError::new(
                400,
                "Choose a wall-clock limit from 1 second to 7 days.",
            ));
        }
        let settings = self.research_remote(project, None).await?;
        check_target(&settings["target"])?;
        if !request["slurm"].is_null() {
            allocation(&request["slurm"], timeout)?;
            let check = rpc(
                &settings["target"],
                &json!({"action":"check","workdir":settings["target"]["workdir"]}),
            )
            .await?;
            if check["slurmWorker"] != true {
                return Err(CoreError::new(409, "Install a Slurm-capable worker first."));
            }
        }
        let records = self.records_for_writing(project).await?;
        let lock = self.records_lock(&records);
        let _writing = lock.lock().await;
        let runs = self.research_runs(project).await?;
        if let Some(run) = runs["items"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|run| text(run, "clientId") == client)
        {
            if run["versionId"] != version["id"] {
                return Err(CoreError::new(
                    409,
                    "This clientId already belongs to another version.",
                ));
            }
            self.heard_of(&asked, project, run).await;
            return Ok(run.clone());
        }
        self.still_wanted(project, &asked).await?;
        let id = new_id("run")?;
        // Recorded here first: a run whose record exists only in the project is never connected to.
        self.note_launch(
            project,
            &id,
            json!({ "target": settings["target"], "launched": false, "until": now_millis() + (timeout * 1000 + A_DAY) as i64 }),
        )
        .await?;
        let now = iso_time(now_millis());
        let mut run = json!({ "schemaVersion": 1, "revision": 1, "id": id, "createdAt": now, "updatedAt": now, "status": "starting", "clientId": client,
            "experimentId": version["experimentId"], "versionId": version["id"], "kind": version.get("kind").cloned().unwrap_or(json!("evaluation")),
            "remote": settings["target"], "timeoutSeconds": timeout, "resumeFrom": request.get("resumeFrom"), "remoteConnection": "connecting", "warnings": [NOTE] });
        if !request["slurm"].is_null() {
            run["slurm"] = request["slurm"].clone()
        }
        if let Some(thread) = thread {
            run["threadId"] = json!(thread);
        }
        asked.record(&mut run);
        let folder = Self::collection_folder(&records, "runs").await?.join(&id);
        tokio::fs::create_dir_all(&folder).await?;
        write_whole(&folder.join("run.json"), &pretty(&run)?).await?;
        self.heard_of(&asked, project, &run).await;
        self.follow_remote(project.to_owned(), id);
        self.collection_changed("runs");
        Ok(run)
    }

    /// Explicit cancellation is persisted even while a host is disconnected; the next exchange delivers it. Asked again while
    /// the host still does not answer, the run ends here without it.
    pub async fn research_remote_stop(
        self: &Arc<Self>,
        project: &str,
        id: &str,
    ) -> Result<Value, CoreError> {
        let records = self.records_folder(project).await?;
        let lock = self.records_lock(&records);
        let _writing = lock.lock().await;
        let mut run = self.research_run(project, id).await?;
        if !workbench_domain::research::run_is_active(text(&run, "status")) {
            return Ok(run);
        }
        let followed = locked(&self.research.remote).contains_key(id);
        let launch = self.launch(project, id).await;
        if !followed && launch.is_none_or(|launch| launch["endedAt"].is_string()) {
            // Its project was removed from the app since, or it came with files from elsewhere: no answer would ever come.
            self.let_go(&records, &mut run, LEFT_ALONE).await?;
            return Ok(run);
        }
        if run["status"] == "stopping" && super::task_reports::is_lost(&run) {
            // Asked to once more, with a host that says nothing: whoever asks will not wait for it any longer. It is still
            // told to stop, should it come back.
            self.note_launch(project, id, json!({ "letGo": true }))
                .await?;
            self.let_go(&records, &mut run, GIVEN_UP).await?;
            self.stop_launch(project.to_owned(), id.to_owned());
            return Ok(run);
        }
        run["status"] = json!("stopping");
        run["cancelRequested"] = json!(true);
        write_whole(
            &records.join("runs").join(id).join("run.json"),
            &pretty(&run)?,
        )
        .await?;
        self.wake_follower(id);
        self.collection_changed("runs");
        Ok(run)
    }

    /// Ends a run here without its host, saying why. What came of it so far is sealed as it is. The caller holds the records.
    async fn let_go(&self, records: &Path, run: &mut Value, why: &str) -> Result<(), CoreError> {
        let folder = records.join("runs").join(text(run, "id"));
        run["status"] = json!("interrupted");
        run["remoteConnection"] = json!("ended");
        run["remoteError"] = json!(why);
        run["endedAt"] = json!(iso_time(now_millis()));
        run["updatedAt"] = run["endedAt"].clone();
        super::runs::seal_here(&folder, run).await;
        write_whole(&folder.join("run.json"), &pretty(run)?).await?;
        self.collection_changed("runs");
        Ok(())
    }

    /// Follows a remote run until it ends: one exchange to start it or catch up, then one connection that stays open
    /// while the worker streams what the run writes. A dropped connection is retried from the bytes already here, a second
    /// later at first and then less often. This side may stop at any time; only the remote worker owns the computation.
    pub(super) fn follow_remote(self: &Arc<Self>, project: String, id: String) {
        let waker = Arc::new(tokio::sync::Notify::new());
        {
            let mut followed = locked(&self.research.remote);
            if followed.contains_key(&id) {
                return;
            }
            followed.insert(id.clone(), Arc::clone(&waker));
        }
        let kernel = Arc::clone(self);
        tokio::spawn(async move {
            let mut failures = 0;
            loop {
                if kernel.research.ending.load(Ordering::SeqCst) {
                    break;
                }
                // Nobody waits for it any longer, and whoever decided that knows.
                let run = kernel.research_run(&project, &id).await;
                if run.is_ok_and(|run| run["remoteConnection"] == "ended") {
                    break;
                }
                let outcome = match kernel.sync_remote(&project, &id).await {
                    // Output is still waiting: pull the next part now rather than a second later.
                    Ok((false, true)) => continue,
                    Ok((false, false)) => {
                        failures = 0;
                        kernel.stream_remote(&project, &id, &waker).await
                    }
                    other => other.map(|(complete, _)| complete),
                };
                let over = match outcome {
                    Ok(over) => over,
                    Err(Trouble::Over(error)) => {
                        let _ = kernel.remote_ended(&project, &id, &error).await;
                        true
                    }
                    Err(Trouble::Away(error)) => {
                        failures += 1;
                        let told = kernel
                            .remote_disconnected(&project, &id, &error, true)
                            .await;
                        if let Ok(true) = told {
                            break;
                        }
                        false
                    }
                    Err(Trouble::Here(error)) => {
                        if kernel.nobody_waits(&project, &id).await {
                            break;
                        }
                        failures += 1;
                        let _ = kernel
                            .remote_disconnected(&project, &id, &error, false)
                            .await;
                        false
                    }
                };
                if over {
                    // Whoever let it go meanwhile knows, and the host is still to be told.
                    let launch = kernel.launch(&project, &id).await;
                    if launch.is_some_and(|launch| launch["letGo"] == true) {
                        break;
                    }
                    let _ = kernel.launch_over(&project, &id).await;
                    if let Ok(run) = kernel.research_run(&project, &id).await {
                        kernel.run_news(&project, &run).await;
                    }
                    break;
                }
                // A stop, or a worker named meanwhile, is not kept waiting.
                tokio::select! {
                    () = tokio::time::sleep(pause_after(failures)) => {}
                    () = waker.notified() => {}
                }
            }
            locked(&kernel.research.remote).remove(&id);
        });
    }

    /// Wakes the follower of a run, so that a stop requested here reaches the worker now rather than at the next exchange.
    fn wake_follower(&self, id: &str) {
        if let Some(waker) = locked(&self.research.remote).get(id) {
            waker.notify_one();
        }
    }

    /// Whether nobody waits for a run's results any longer: its project was removed from the app, or its record from the
    /// others. A folder that is not there at all may come back, with its disk.
    async fn nobody_waits(&self, project: &str, id: &str) -> bool {
        let gone = self.run_is_gone(project, id).await;
        if gone && self.workdir(project).is_ok() {
            let _ = self.launch_over(project, id).await;
        }
        gone
    }

    /// The launches on record, by project and run.
    async fn launches(&self) -> serde_json::Map<String, Value> {
        let _reading = self.research.remote_ledger.lock().await;
        match tokio::fs::read(self.store.root().join(LEDGER)).await {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
            Err(_) => serde_json::Map::new(),
        }
    }

    /// What this runtime recorded of a remote launch, if it made one.
    async fn launch(&self, project: &str, id: &str) -> Option<Value> {
        self.launches().await.remove(&format!("{project}/{id}"))
    }

    /// The runs launched from this computer that have not ended, each with its project.
    pub(super) async fn remote_going(&self) -> Vec<(String, String)> {
        let launches = self.launches().await;
        let going = launches
            .iter()
            .filter(|(_, launch)| launch["endedAt"].is_null());
        going
            .filter_map(|(key, _)| key.split_once('/'))
            .map(|(project, run)| (project.to_owned(), run.to_owned()))
            .collect()
    }

    /// Follows the runs that were launched from this computer and have not ended, after a start of the app. What a removed
    /// project had going is stopped.
    pub(super) async fn follow_launches(self: &Arc<Self>) {
        for (project, id) in self.remote_going().await {
            let removed = self
                .workdir(&project)
                .is_err_and(|error| error.status == 404);
            let run = self.research_run(&project, &id).await;
            let launch = self.launch(&project, &id).await;
            if removed || launch.is_some_and(|launch| launch["letGo"] == true) {
                self.stop_launch(project, id);
            } else if run
                .is_ok_and(|run| !workbench_domain::research::run_is_active(text(&run, "status")))
            {
                let _ = self.launch_over(&project, &id).await;
            } else {
                self.follow_remote(project, id);
            }
        }
    }

    /// Has the runs of a project on this host, in this folder, go by the worker that is named now.
    async fn move_launches(&self, project: &str, now: &Value) -> Result<(), CoreError> {
        let theirs = format!("{project}/");
        let mut moved = Vec::new();
        self.change_launches(|launches| {
            for (key, launch) in launches.iter_mut() {
                let Some(id) = key.strip_prefix(&theirs) else {
                    continue;
                };
                let target = with_worker_of(&launch["target"], now);
                if target != launch["target"] {
                    launch["target"] = target;
                    moved.push(id.to_owned());
                }
            }
        })
        .await?;
        for id in moved {
            self.wake_follower(&id);
        }
        Ok(())
    }

    /// Changes the record of launches.
    async fn change_launches(
        &self,
        change: impl FnOnce(&mut serde_json::Map<String, Value>),
    ) -> Result<(), CoreError> {
        let _writing = self.research.remote_ledger.lock().await;
        let path = self.store.root().join(LEDGER);
        let mut launches = match tokio::fs::read(&path).await {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
            Err(_) => serde_json::Map::new(),
        };
        let before = launches.clone();
        change(&mut launches);
        if launches == before {
            return Ok(());
        }
        write_whole(&path, &pretty(&Value::Object(launches))?).await
    }

    /// Notes something of one launch, keeping what else is on record of it.
    async fn note_launch(&self, project: &str, id: &str, noted: Value) -> Result<(), CoreError> {
        let key = format!("{project}/{id}");
        self.change_launches(|launches| {
            let launch = launches.entry(key).or_insert_with(|| json!({}));
            if let (Some(launch), Value::Object(noted)) = (launch.as_object_mut(), noted) {
                launch.extend(noted);
            }
        })
        .await
    }

    /// Records that a launch is over. One that a host has stays on record, the newest of them; another is forgotten. One that
    /// was let go is over once its host was told.
    async fn launch_over(&self, project: &str, id: &str) -> Result<(), CoreError> {
        let key = format!("{project}/{id}");
        self.change_launches(|launches| {
            if launches
                .get(&key)
                .is_some_and(|launch| launch["letGo"] == true)
            {
                return;
            }
            let known = launches
                .get(&key)
                .is_some_and(|launch| launch["launched"] == true);
            if known {
                launches[&key]["endedAt"] = json!(iso_time(now_millis()));
            } else {
                launches.remove(&key);
            }
            let mut ended: Vec<(String, String)> = launches
                .iter()
                .filter(|(_, launch)| launch["endedAt"].is_string())
                .map(|(key, launch)| (text(launch, "endedAt").to_owned(), key.clone()))
                .collect();
            ended.sort();
            let many = ended.len().saturating_sub(LAUNCHES_KEPT);
            for (_, key) in ended.into_iter().take(many) {
                launches.remove(&key);
            }
        })
        .await
    }

    /// Has the hosts end the runs of a project that is being removed, and forgets those that have ended.
    pub(super) async fn stop_launches_of(self: &Arc<Self>, project: &str) {
        let theirs = format!("{project}/");
        let mut going = Vec::new();
        let _ = self
            .change_launches(|launches| {
                launches
                    .retain(|key, launch| !key.starts_with(&theirs) || launch["endedAt"].is_null());
                let left = launches.keys().filter_map(|key| key.strip_prefix(&theirs));
                going.extend(left.map(str::to_owned));
            })
            .await;
        let records = self.records_folder(project).await;
        for id in going {
            if let Ok(records) = &records {
                let lock = self.records_lock(records);
                let _writing = lock.lock().await;
                if let Ok(mut run) = self.research_run(project, &id).await
                    && workbench_domain::research::run_is_active(text(&run, "status"))
                {
                    let _ = self.let_go(records, &mut run, REMOVED).await;
                }
            }
            let _ = self
                .note_launch(project, &id, json!({ "letGo": true }))
                .await;
            self.stop_launch(project.to_owned(), id);
        }
    }

    /// Asks a host to end a run that nobody here follows any longer, however long the host cannot be reached.
    fn stop_launch(self: &Arc<Self>, project: String, id: String) {
        let kernel = Arc::clone(self);
        tokio::spawn(async move {
            let mut failures = 0;
            while !kernel.research.ending.load(Ordering::SeqCst) {
                let launch = kernel.launch(&project, &id).await;
                let Some(launch) = launch.filter(|launch| launch["endedAt"].is_null()) else {
                    return;
                };
                kernel.wake_follower(&id);
                // It may be on its way to the host just now, and a stop must not come there first.
                let followed = locked(&kernel.research.remote).contains_key(&id);
                if launch["launched"] != true && followed {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }
                // By now the job has reached its limit, which its host keeps by itself.
                let past = launch["until"]
                    .as_i64()
                    .is_some_and(|until| now_millis() > until);
                if past || launch["launched"] != true && launch["unsure"] != true {
                    break;
                }
                let target = &launch["target"];
                let request = json!({ "action": "stop", "workdir": target["workdir"], "id": id });
                match rpc(target, &request).await {
                    Err(error) if !final_remote_error(error.status) => failures += 1,
                    // The request is with the job, which ends itself, or there is no job.
                    _ => break,
                }
                tokio::time::sleep(pause_after(failures)).await;
            }
            if !kernel.research.ending.load(Ordering::SeqCst) {
                let _ = kernel
                    .change_launches(|launches| {
                        launches.remove(&format!("{project}/{id}"));
                    })
                    .await;
            }
        });
    }

    /// Brings a file of a run from the host that this computer launched it on, with the worker named for that host by now.
    /// The project's own files never say where: they may come from anyone.
    pub(super) async fn remote_file(
        &self,
        project: &str,
        run: &Value,
        path: &str,
    ) -> Result<Vec<u8>, CoreError> {
        if run["archived"] == true {
            return Err(CoreError::new(
                409,
                "Archived remote references are not automatically reconnected.",
            ));
        }
        let id = text(run, "id");
        let launch = self.launch(project, id).await;
        let launch = launch.filter(|launch| launch["launched"] == true);
        let launch = launch.ok_or_else(|| CoreError::new(403, NOTHING_OF_IT))?;
        artifact_bytes(&launch["target"], id, path).await
    }

    /// A remote run that cannot go on: it says why, and it is no longer followed. A run that is gone stays gone.
    async fn remote_ended(
        &self,
        project: &str,
        id: &str,
        error: &CoreError,
    ) -> Result<(), CoreError> {
        let records = self.records_folder(project).await?;
        let lock = self.records_lock(&records);
        let _writing = lock.lock().await;
        let mut run = self.research_run(project, id).await?;
        if !workbench_domain::research::run_is_active(text(&run, "status")) {
            return Ok(());
        }
        // Not started here, or its job is gone: it may have run, so it is interrupted rather than failed.
        run["status"] = json!(if matches!(error.status, 403 | 410) {
            "interrupted"
        } else {
            "failed"
        });
        run["remoteConnection"] = json!("ended");
        run["remoteError"] = json!(error.message);
        run["endedAt"] = json!(iso_time(now_millis()));
        run["updatedAt"] = run["endedAt"].clone();
        let folder = records.join("runs").join(id);
        super::runs::seal_here(&folder, &mut run).await;
        write_whole(&folder.join("run.json"), &pretty(&run)?).await?;
        self.collection_changed("runs");
        Ok(())
    }

    /// Connection failure is not evidence that an expensive remote computation ended. `asked` is whether the host was asked at
    /// all. Gives whether the run is over all the same: one that was to be stopped, which the host has refused to start.
    async fn remote_disconnected(
        &self,
        project: &str,
        id: &str,
        error: &CoreError,
        asked: bool,
    ) -> Result<bool, CoreError> {
        let mut launch = self.launch(project, id).await.unwrap_or(Value::Null);
        let launched = launch["launched"] == true;
        let refused = is_other_version(error);
        if asked && !launched && !refused && launch.is_object() && launch["unsure"] != true {
            // The host may have been asked to start it, and only the answer been lost.
            launch["unsure"] = json!(true);
            self.note_launch(project, id, json!({ "unsure": true }))
                .await?;
        }
        let records = self.records_folder(project).await?;
        let lock = self.records_lock(&records);
        let _writing = lock.lock().await;
        let mut run = self.research_run(project, id).await?;
        // It was let go while the host was being asked.
        if !workbench_domain::research::run_is_active(text(&run, "status")) {
            return Ok(true);
        }
        let never = refused && !launched && launch["unsure"] != true;
        let over = never && run["cancelRequested"] == true;
        let said = if asked {
            cut_off(error, launched)
        } else {
            format!(
                "What the host has of this run cannot be taken in on this computer, and is tried again: {}",
                error.message
            )
        };
        if !over && run["remoteConnection"] == "disconnected" && run["remoteError"] == said {
            return Ok(false);
        }
        run["remoteConnection"] = json!(if over { "ended" } else { "disconnected" });
        run["remoteError"] = json!(said);
        if over {
            run["status"] = json!("stopped");
            run["remoteError"] = Value::Null;
            run["endedAt"] = json!(iso_time(now_millis()));
            run["updatedAt"] = run["endedAt"].clone();
        }
        write_whole(
            &records.join("runs").join(id).join("run.json"),
            &pretty(&run)?,
        )
        .await?;
        if over {
            self.launch_over(project, id).await?;
        }
        self.collection_changed("runs");
        Ok(over)
    }

    /// What an exchange about a remote run needs: the run, its version, where it was launched from this computer, and
    /// the request that asks the worker for everything past what is already here.
    async fn remote_exchange(
        &self,
        project: &str,
        id: &str,
        action: &str,
    ) -> Result<Option<RemoteExchange>, Trouble> {
        let run = self.research_run(project, id).await?;
        if !workbench_domain::research::run_is_active(text(&run, "status")) {
            return Ok(None);
        }
        let version = self
            .research_record(project, "versions", text(&run, "versionId"))
            .await?;
        let launch = self.launch(project, id).await;
        let launch = launch.ok_or_else(|| Trouble::Over(CoreError::new(403, NOT_LAUNCHED_HERE)))?;
        let target = launch["target"].clone();
        let launched = launch["launched"] == true;
        let again = launch["again"] == true;
        let records = self.records_folder(project).await?;
        let folder = records.join("runs").join(id);
        let mut cursors = HashMap::new();
        for name in OUTPUTS {
            cursors.insert(
                name,
                tokio::fs::metadata(folder.join(name))
                    .await
                    .map_or(0, |info| info.len()),
            );
        }
        let request = json!({ "action": action, "workdir": target["workdir"], "id": id, "cancel": run.get("cancelRequested").and_then(Value::as_bool).unwrap_or(false), "cursors": cursors });
        Ok(Some(RemoteExchange {
            run,
            version,
            target,
            launched,
            again,
            records,
            folder,
            request,
        }))
    }

    /// One bounded exchange with the worker, which starts the job the first time: whether the run is complete, and
    /// whether output is still waiting to be pulled.
    async fn sync_remote(&self, project: &str, id: &str) -> Result<(bool, bool), Trouble> {
        let Some(mut exchange) = self.remote_exchange(project, id, "sync").await? else {
            return Ok((true, false));
        };
        // Only the first exchange may start the job. After that a job the worker no longer has is reported, not resent.
        if !exchange.launched {
            let (run, version) = (&exchange.run, &exchange.version);
            // What the host must hold, so that it checks its own files against the version before it runs anything.
            let expected = json!({ "rebuiltFrom":version["rebuiltFrom"],"number": version["number"], "git": version["git"], "changedFiles": version["changedFiles"], "inputs": version["inputs"], "cwd": version["cwd"], "seeds": version["seeds"], "sandbox": version.get("sandbox").cloned().unwrap_or(Value::Null), "envNames": version.get("envNames").cloned().unwrap_or_else(|| json!([])) });
            exchange.request["start"] = json!({ "slurm":run["slurm"],"command": version["command"], "kind": run["kind"], "timeoutSeconds": run["timeoutSeconds"], "resumeFrom": run["resumeFrom"], "versionId": version["id"], "expected": expected });
        }
        let response = rpc(&exchange.target, &exchange.request).await;
        let response = response.map_err(Trouble::of_host)?;
        if !exchange.launched {
            self.note_launch(project, id, json!({ "launched": true }))
                .await?;
        }
        self.take_answer(project, id, &exchange, &response).await
    }

    /// Holds one connection open while the worker streams the run's outputs and state as they change, until the run is
    /// complete (`true`), the host has nothing more to say (`false`) or the connection is gone. A stop requested meanwhile
    /// goes down the same connection.
    async fn stream_remote(
        &self,
        project: &str,
        id: &str,
        waker: &tokio::sync::Notify,
    ) -> Result<bool, Trouble> {
        let lost = |message: String| Trouble::Away(unanswered(message));
        let Some(exchange) = self.remote_exchange(project, id, "follow").await? else {
            return Ok(true);
        };
        let invocation = ssh(
            text(&exchange.target, "host"),
            format!(
                "exec {} --research-worker",
                quoted(text(&exchange.target, "program"))
            ),
        );
        let mut command = Command::new(&invocation.file);
        no_window(&mut command);
        command
            .args(&invocation.args)
            .env_clear()
            .envs(ssh_env())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut child = command
            .spawn()
            .map_err(|error| lost(format!("SSH could not be started: {error}")))?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| lost("SSH gave no way to write to it.".to_owned()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| lost("SSH gave no way to read from it.".to_owned()))?;
        let mut request = exchange.request.clone();
        request["workbenchVersion"] = json!(super::workers::VERSION);
        stdin
            .write_all(format!("{request}\n").as_bytes())
            .await
            .map_err(|_| lost("SSH did not take the request.".to_owned()))?;
        let mut reader = BufReader::new(stdout);
        let mut line = Vec::new();
        let mut cancelled = exchange.request["cancel"] == true;
        let mut heard = tokio::time::Instant::now();
        loop {
            let mut bounded = (&mut reader).take(MESSAGE_LIMIT.saturating_sub(line.len() as u64));
            tokio::select! {
                read = tokio::time::timeout_at(heard + FOLLOW_TIMEOUT, bounded.read_until(b'\n', &mut line)) => {
                    match read {
                        Err(_) => return Err(lost("The remote worker has not answered for a while; the connection is treated as lost. The job is not assumed stopped.".to_owned())),
                        Ok(Err(_)) | Ok(Ok(0)) => return Err(lost("The connection to the remote worker ended; the job is not assumed stopped.".to_owned())),
                        Ok(Ok(_)) => heard = tokio::time::Instant::now(),
                    }
                    if line.last() != Some(&b'\n') {
                        if line.len() as u64 >= MESSAGE_LIMIT {
                            return Err(Trouble::unusable("The remote worker returned an oversized message."));
                        }
                        continue;
                    }
                    let message = std::mem::take(&mut line);
                    let response = worker_message(&message).map_err(Trouble::of_host)?;
                    let (complete, _) = self.take_answer(project, id, &exchange, &response).await?;
                    // To take it in may have needed longer than the host may be silent.
                    heard = tokio::time::Instant::now();
                    if complete || has_ended(&response) {
                        return Ok(complete);
                    }
                }
                _ = waker.notified(), if !cancelled => {
                    let run = self.research_run(project, id).await?;
                    if run.get("cancelRequested") == Some(&json!(true)) {
                        cancelled = true;
                        stdin
                            .write_all(b"{\"cancel\":true}\n")
                            .await
                            .map_err(|_| lost("The stop request could not be sent; the connection is treated as lost.".to_owned()))?;
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(1)) => {
                    if self.research.ending.load(Ordering::SeqCst) {
                        return Err(Trouble::Away(CoreError::new(503, "The app is stopping.")));
                    }
                }
            }
        }
    }

    /// Brings the small files a job wrote to its output folder, so that they are here once the run is told to have ended.
    /// Larger ones, and what is past the limits, stay on the host; the run's evidence names them, and one can be asked for.
    async fn bring_outputs(&self, id: &str, exchange: &RemoteExchange) {
        let written = exchange.folder.join(super::isolation::OUTPUT);
        let begun = tokio::time::Instant::now();
        let (mut from, mut room) = (0, BROUGHT_ALL);
        // Two names that differ in capitals alone are one file on many a computer, though they are two on the host.
        let mut taken = std::collections::HashSet::new();
        while begun.elapsed() < BROUGHT_WITHIN {
            let request = json!({ "action": "outputs", "workdir": exchange.target["workdir"], "id": id, "from": from });
            let Ok(answer) = rpc(&exchange.target, &request).await else {
                return;
            };
            for file in answer["files"].as_array().into_iter().flatten() {
                let path = text(file, "path");
                let Ok(bytes) = STANDARD.decode(text(file, "data")) else {
                    return;
                };
                let size = bytes.len() as u64;
                if !super::snapshot::plain_path(path) || size > BROUGHT_ONE || size > room {
                    return;
                }
                if !taken.insert(path.to_lowercase()) {
                    continue;
                }
                room -= size;
                if keep_output(&written, path, &bytes).await.is_err() {
                    return;
                }
            }
            match answer["next"].as_u64() {
                Some(next) if next > from => from = next,
                _ => return,
            }
        }
    }

    /// Takes in what a worker gave: the next part of each record and, once the job has ended and its records here are the
    /// host's, the files it wrote and the end of the run. Gives whether the run is complete, and whether the host is to be
    /// asked for more at once.
    async fn take_answer(
        &self,
        project: &str,
        id: &str,
        exchange: &RemoteExchange,
        response: &Value,
    ) -> Result<(bool, bool), Trouble> {
        self.keep_records(exchange, response).await?;
        if has_ended(response) {
            let changed = records_that_differ(&exchange.folder, response).await?;
            if !changed.is_empty() {
                if exchange.again {
                    return Err(Trouble::Over(CoreError::new(
                        409,
                        format!(
                            "What the host has in {} kept changing after the job had ended, so its results are not certified.",
                            changed.join(", ")
                        ),
                    )));
                }
                // The program wrote a record anew after its beginning had come here. The job is over, so it stands now.
                self.note_launch(project, id, json!({ "again": true }))
                    .await?;
                for name in changed {
                    record_to_write(&exchange.folder, name)
                        .await
                        .map_err(Trouble::Here)?
                        .set_len(0)
                        .await?;
                }
                return Ok((false, true));
            }
            if has_outputs(&response["state"]) {
                self.bring_outputs(id, exchange).await;
            }
        }
        self.settle_answer(project, id, exchange, response).await
    }

    /// Writes the next part of each record that a worker gave into the run's folder.
    async fn keep_records(
        &self,
        exchange: &RemoteExchange,
        response: &Value,
    ) -> Result<(), Trouble> {
        let folder = &exchange.folder;
        for chunk in response["files"].as_array().into_iter().flatten() {
            let name = text(chunk, "name");
            if !OUTPUTS.contains(&name) {
                return Err(Trouble::unusable("The worker named an unexpected output."));
            }
            let bytes = STANDARD
                .decode(text(chunk, "data"))
                .map_err(|_| Trouble::unusable("Invalid output encoding."))?;
            if bytes.len() as u64 > CHUNK {
                return Err(Trouble::unusable("Oversized remote output chunk."));
            }
            let offset = chunk["offset"]
                .as_u64()
                .ok_or_else(|| Trouble::unusable("Missing remote cursor."))?;
            let mut file = record_to_write(folder, name).await.map_err(Trouble::Here)?;
            if chunk["reset"] == true {
                file.set_len(0).await?;
            }
            if file.metadata().await?.len() != offset {
                return Err(Trouble::unusable("Remote stream cursor changed."));
            }
            use tokio::io::{AsyncSeekExt, AsyncWriteExt};
            file.seek(SeekFrom::Start(offset)).await?;
            file.write_all(&bytes).await?;
            file.flush().await?;
        }
        Ok(())
    }

    /// Writes how the job stands into the run's record, and once it has ended, how the run ended.
    async fn settle_answer(
        &self,
        project: &str,
        id: &str,
        exchange: &RemoteExchange,
        response: &Value,
    ) -> Result<(bool, bool), Trouble> {
        let RemoteExchange {
            version,
            records,
            folder,
            ..
        } = exchange;
        let lock = self.records_lock(records);
        let _writing = lock.lock().await;
        let mut current = self.research_run(project, id).await?;
        // It was let go while the host was answering.
        if !workbench_domain::research::run_is_active(text(&current, "status")) {
            return Ok((true, false));
        }
        let before = current.clone();
        let state = &response["state"];
        let remote_status = text(state, "status");
        current["remoteStatus"] = json!(remote_status);
        if let Some(job) = state["slurmJobId"].as_str() {
            current["slurmJobId"] = json!(job);
        }
        current["remoteConnection"] = json!(if response["unresponsive"] == true {
            "unresponsive"
        } else {
            "connected"
        });
        current["remoteError"] = if response["unresponsive"] == true {
            json!(
                "The worker heartbeat is stale. Its computation may still be running; no automatic resubmission is attempted."
            )
        } else {
            Value::Null
        };
        current["remoteSource"] = state["source"].clone();
        if state["system"].is_object() {
            current["remoteSystem"] = state["system"].clone();
        }
        current["updatedAt"] = json!(iso_time(now_millis()));
        let complete = has_ended(response);
        if complete {
            let (scan, fields) = super::runs::seal(folder).await?;
            let metrics = super::imports::metric_output(&folder.join("metrics.jsonl"))?;
            let wrote = state["written"]["files"].as_array();
            let wrote = wrote.is_some_and(|files| !files.is_empty());
            let status = match remote_status {
                "stopped" | "timed_out" => "stopped",
                "failed" | "refused" => "failed",
                _ => super::runs::status_of_done(text(&current, "kind"), &scan, metrics, wrote),
            };
            current["status"] = json!(status);
            if !metrics.1 {
                current["error"] = json!(super::runs::BAD_METRICS);
            }
            super::runs::merge(&mut current, &fields);
            current["exitCode"] = state["exitCode"].clone();
            current["endedAt"] = state["endedAt"].clone();
            if remote_status == "refused" {
                current["refused"] = json!(true);
                current["error"] = state["error"].clone();
            }
            current["inputsChanged"] = state
                .pointer("/afterRun/changed")
                .cloned()
                .unwrap_or(json!([]));
            super::evidence::remote_finished(folder, version, state, &current).await;
            // Checked as a run here is, now that its outputs are here and are what the host sealed. What was already said
            // of it stays: that the source is the host's own.
            let said = current["warnings"].as_array().cloned();
            self.check_ended(project, id, version, folder, &current.clone())
                .await
                .record(&mut current);
            if let (Some(mut said), Some(found)) = (said, current["warnings"].as_array()) {
                said.extend(found.iter().cloned());
                current["warnings"] = json!(said);
            }
            let links = state["links"].as_array().into_iter().flatten();
            let links: Vec<&str> = links.filter_map(Value::as_str).collect();
            super::add_warning(&mut current, super::links_said(&links));
        } else if current.get("cancelRequested") != Some(&json!(true)) {
            current["status"] = json!(if remote_status == "starting" {
                "starting"
            } else {
                "running"
            });
        }
        // Whoever shows runs looks at them again with each change: a sign of life, or one more reading of the load, is none.
        let grew = response["files"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|chunk| {
                !text(chunk, "data").is_empty() && text(chunk, "name") != "resources.jsonl"
            });
        let same = {
            let mut now = current.clone();
            now["updatedAt"] = before["updatedAt"].clone();
            now == before
        };
        if !same || grew {
            write_whole(&folder.join("run.json"), &pretty(&current)?).await?;
            self.collection_changed("runs");
        }
        Ok((complete, response["more"] == true))
    }
}

/// The records of a job that has ended which are not here as its host has them.
async fn records_that_differ(
    folder: &Path,
    response: &Value,
) -> Result<Vec<&'static str>, Trouble> {
    let mut found = Vec::new();
    for name in OUTPUTS {
        let hash = match super::runs::hash_record(&folder.join(name)).await {
            Ok((hash, _)) => hash,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => sha256_hex(b""),
            Err(error) => return Err(error.into()),
        };
        if response["hashes"][name] != hash {
            found.push(name);
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The remote folder is a path on the host, so it is judged as one there, on whatever system the app runs.
    #[test]
    fn a_remote_folder_is_absolute_the_way_the_host_writes_it() {
        let target = |workdir: &str| json!({ "host": "gpu-box", "workdir": workdir, "program": "workbench-server" });
        assert!(check_target(&target("/home/someone/study")).is_ok());
        for refused in ["study", "~/study", "C:\\study", ""] {
            assert!(check_target(&target(refused)).is_err(), "{refused}");
        }
    }

    #[test]
    fn a_message_moves_each_cursor_to_where_its_chunk_ended() {
        let mut cursors = json!({ "stdout.log": 10, "samples.jsonl": 0 });
        let message = json!({ "files": [
            { "name": "stdout.log", "offset": 10, "end": 1034, "reset": false, "data": "" },
            { "name": "samples.jsonl", "offset": 0, "end": 0, "reset": false, "data": "" },
            { "name": "metrics.jsonl", "offset": 0, "end": 7, "reset": true, "data": "" },
        ] });
        advance_cursors(&mut cursors, &message);
        assert_eq!(
            cursors,
            json!({ "stdout.log": 1034, "samples.jsonl": 0, "metrics.jsonl": 7 })
        );
        assert_eq!(
            worker_message(br#"{"error":"gone","status":410}"#)
                .expect_err("an error")
                .status,
            410
        );
        assert_eq!(
            worker_message(b"not json").expect_err("an error").status,
            502
        );
    }

    #[test]
    fn only_errors_that_cannot_clear_end_a_remote_run() {
        for status in [400, 403, 404, 410, 413, 422] {
            assert!(final_remote_error(status), "{status}");
        }
        for status in [409, 500, 502, 503, 504] {
            assert!(!final_remote_error(status), "{status} may clear");
        }
    }

    /// A project can come with a link where its runs are kept, or have one put there while a job goes on.
    #[cfg(unix)]
    #[tokio::test]
    async fn what_a_host_sends_is_written_through_no_link_at_the_run_s_folder_or_above_it() {
        use std::os::unix::fs::symlink;
        let work = tempfile::tempdir().expect("a folder");
        let outside = work.path().join("outside");
        std::fs::create_dir_all(outside.join("run_1")).expect("a folder");
        std::fs::write(outside.join("run_1/stdout.log"), "theirs").expect("a file");
        for (project, linked) in [("one", "runs"), ("two", "runs/run_1")] {
            let research = work.path().join(project).join(".workbench/research");
            let link = research.join(linked);
            std::fs::create_dir_all(link.parent().expect("a parent")).expect("a folder");
            let to = if linked == "runs" {
                outside.clone()
            } else {
                outside.join("run_1")
            };
            symlink(to, &link).expect("a link");
            let run = research.join("runs/run_1");
            let refused = record_to_write(&run, "stdout.log").await;
            assert_eq!(refused.expect_err("refused").status, 403, "{linked}");
            let refused = keep_output(&run.join("written"), "a/b.txt", b"ours").await;
            assert_eq!(refused.expect_err("refused").status, 403, "{linked}");
        }
        assert_eq!(
            std::fs::read(outside.join("run_1/stdout.log")).expect("it"),
            b"theirs"
        );
        assert!(!outside.join("run_1/written").exists());

        let run = work.path().join("three/.workbench/research/runs/run_1");
        std::fs::create_dir_all(&run).expect("a folder");
        record_to_write(&run, "stdout.log")
            .await
            .expect("a plain file is made");
        keep_output(&run.join("written"), "a/b.txt", b"ours")
            .await
            .expect("written");
        assert_eq!(
            std::fs::read(run.join("written/a/b.txt")).expect("it"),
            b"ours"
        );
    }
}
