//! Experiment runs: a process per run, saved before it exists, identified so a restart can find it, and sealed when it
//! ends. `docs/research-contract.md` says what each status means.
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::{Value, json};
#[cfg(not(windows))]
use tokio::process::Command;
use workbench_domain::new_id;
use workbench_domain::research::{
    MAX_SAMPLE_LINE, SCHEMA_VERSION, is_id, is_paper_build, run_is_active, sample_identity,
};
use workbench_domain::time::{iso_time, now_millis};
use workbench_tools::{force, in_own_group, terminate};

use super::evidence;
use super::freeze::{hash_file, is_as_frozen};
use super::{ResearchState, isolation, pretty, read_record, write_whole};
use crate::records::text;
use crate::{CoreError, Kernel, locked};

/// A process that has been asked to stop gets this long before it is ended by force.
const GRACE: Duration = Duration::from_secs(3);
/// How long after the end of a run could not be saved it is tried again.
const SAVE_AGAIN: Duration = Duration::from_secs(2);
/// How often a project that could not be read when the app started is looked for.
const LOOK_FOR_FOLDER: Duration = Duration::from_secs(10);
/// How many bad lines a run records.
const PROBLEMS_KEPT: usize = 20;
/// The process's id and start time, written by the app as soon as it starts, so a runtime that dies later still knows
/// which process was the run's.
const IDENTITY_FILE: &str = "process.identity";
/// Starts the command. The app alone writes the identity: the program cannot run `ps` in the macOS sandbox, and in the
/// Linux one its own id is not the one the app started, so a second writer could only replace the right record.
#[cfg(not(windows))]
const WRAPPER: &str = r#"exec /bin/sh -c "$WORKBENCH_RUN_COMMAND""#;

/// The line the system's shell is given to start a version's command: on macOS and Linux one that hands over to a
/// shell of the command's own, and on Windows the command itself, since cmd takes its line as written and has no
/// `exec`.
fn starting_line(command: &str) -> &str {
    #[cfg(windows)]
    {
        command
    }
    #[cfg(not(windows))]
    {
        let _ = command;
        WRAPPER
    }
}

/// A run this runtime started and has not finished.
#[derive(Debug)]
pub(super) struct ActiveRun {
    pid: u32,
    thread: Option<String>,
    pub(super) project: String,
    /// Whether its process has ended, and only its record is still to be saved.
    pub(super) over: bool,
}

/// What a samples file holds once its process has ended.
#[derive(Debug)]
pub(super) struct Scan {
    pub(super) samples: u64,
    infrastructure_errors: u64,
    pub(super) problems: Vec<Value>,
    partial_line: bool,
}

/// Reads a samples file line by line, without holding it in memory.
pub(super) fn scan_samples(path: &Path) -> std::io::Result<Scan> {
    let mut scan = Scan {
        samples: 0,
        infrastructure_errors: 0,
        problems: Vec::new(),
        partial_line: false,
    };
    let file = match super::open_record(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(scan),
        Err(error) => return Err(error),
    };
    let mut reader = BufReader::new(file);
    let mut seen = HashSet::new();
    let mut line = Vec::new();
    let mut number = 0;
    loop {
        line.clear();
        let read = (&mut reader)
            .take(MAX_SAMPLE_LINE + 1)
            .read_until(b'\n', &mut line)?;
        if read == 0 {
            return Ok(scan);
        }
        number += 1;
        if line.last() != Some(&b'\n') {
            if read as u64 > MAX_SAMPLE_LINE {
                scan.problems
                    .push(json!({ "line": number, "reason": "The line is too long." }));
            } else {
                scan.partial_line = true;
                scan.problems
                    .push(json!({ "line": number, "reason": "The last line was not finished." }));
            }
            return Ok(scan);
        }
        let parsed = serde_json::from_slice::<Value>(&line)
            .map_err(|error| format!("It is not JSON: {error}."))
            .and_then(|value| sample_identity(&value).map(|identity| (value, identity)))
            .and_then(|(value, identity)| {
                if seen.insert(identity) {
                    Ok(value)
                } else {
                    Err("This sample, trial and model already appeared.".to_owned())
                }
            });
        match parsed {
            Ok(value) => {
                scan.samples += 1;
                if value.pointer("/error/kind").and_then(Value::as_str) == Some("infrastructure") {
                    scan.infrastructure_errors += 1;
                }
            }
            Err(reason) => {
                if scan.problems.len() < PROBLEMS_KEPT {
                    scan.problems
                        .push(json!({ "line": number, "reason": reason }));
                }
            }
        }
    }
}

/// What ended a run says about it, from its exit code and samples.
fn status_after(exit: Option<i32>, scan: &Scan) -> &'static str {
    match exit {
        Some(0) if scan.problems.is_empty() && scan.samples > 0 => "completed",
        Some(0) => "protocol_error",
        _ => "failed",
    }
}

/// Said of a run whose training metrics cannot be read.
pub(super) const BAD_METRICS: &str = "The training metrics stream is malformed or incomplete.";

/// How a run ended whose process did without an error, here or on a host: by what kind it is, its samples, how many training
/// metrics it gave and whether they can be read, and whether it wrote any file.
pub(super) fn status_of_done(
    kind: &str,
    scan: &Scan,
    metrics: (u64, bool),
    wrote: bool,
) -> &'static str {
    if !metrics.1 {
        "protocol_error"
    } else if scan.problems.is_empty()
        // An analysis has done its work when it wrote something down; it need not score anything.
        && (kind == "analysis" && wrote || kind == "training" && metrics.0 > 0)
    {
        "completed"
    } else {
        status_after(Some(0), scan)
    }
}

/// The start time the system reports for a process, or nothing if it is gone.
#[cfg(windows)]
async fn process_start_time(pid: u32) -> Option<String> {
    tokio::task::spawn_blocking(move || workbench_tools::process_started(pid))
        .await
        .ok()
        .flatten()
}

/// The start time the system reports for a process, or nothing if it is gone.
#[cfg(not(windows))]
async fn process_start_time(pid: u32) -> Option<String> {
    let output = Command::new("ps")
        .args(["-o", "lstart=", "-p", &pid.to_string()])
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .output()
        .await
        .ok()?;
    let printed = String::from_utf8_lossy(&output.stdout);
    let printed = printed.split_whitespace().collect::<Vec<_>>().join(" ");
    (!printed.is_empty()).then_some(printed)
}

/// The process id and start time on record for a run's process.
async fn recorded_identity(directory: &Path) -> Option<(u32, String)> {
    let text = tokio::fs::read_to_string(directory.join(IDENTITY_FILE))
        .await
        .ok()?;
    let mut lines = text.lines();
    let pid = lines.next()?.trim().parse().ok()?;
    let started = lines
        .next()?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    Some((pid, started))
}

/// Asks a process group to end, then ends it by force after a moment if it has not, and waits until it is gone.
pub(super) async fn end_group(pid: u32) {
    end_groups(&[pid]).await;
}

/// The same for several at once, which share that moment.
async fn end_groups(pids: &[u32]) {
    for pid in pids {
        terminate(*pid);
    }
    let deadline = tokio::time::Instant::now() + GRACE;
    while pids.iter().any(|pid| group_exists(*pid)) {
        if tokio::time::Instant::now() >= deadline {
            for pid in pids.iter().filter(|pid| group_exists(**pid)) {
                force(*pid);
            }
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Whether any process of the group is still there.
pub(super) fn group_exists(pid: u32) -> bool {
    workbench_tools::group_alive(pid)
}

/// Whichever test hook holds a run at a moment a crash could happen.
async fn test_hold(moment: &str) {
    if std::env::var("WORKBENCH_RESEARCH_TEST_HOLD").is_ok_and(|held| held == moment) {
        // A test may let the run go on by creating this file; otherwise the hold outlasts the test.
        let release = std::env::var_os("WORKBENCH_RESEARCH_TEST_RELEASE").map(PathBuf::from);
        for _ in 0..12_000 {
            if release.as_ref().is_some_and(|file| file.exists()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

impl ResearchState {
    fn holds_thread(&self, thread: &str) -> bool {
        let of = |held: &Option<String>| held.as_deref() == Some(thread);
        locked(&self.active).values().any(|run| of(&run.thread))
            || locked(&self.starting).values().any(|run| of(&run.thread))
    }
}

impl Kernel {
    /// A chat's worktree stays while an experiment runs in it.
    pub(crate) fn refuse_if_running_experiment(&self, thread: &str) -> Result<(), CoreError> {
        if self.research.holds_thread(thread) {
            return Err(CoreError::new(
                409,
                "An experiment is running in this chat's folder. Stop it first.",
            ));
        }
        Ok(())
    }

    /// Every run of a project, newest last, each ended run saying whether its samples still match their seal. The
    /// check is by size and time once a run's file has been hashed, so a long list stays quick.
    pub async fn research_runs(&self, project: &str) -> Result<Value, CoreError> {
        let records = self.records_folder(project).await?;
        let (mut items, problems) = read_runs(&records).await?;
        for run in &mut items {
            if let Some(intact) = self.seal_intact(&records, run).await {
                run["sealIntact"] = json!(intact);
            }
        }
        Ok(json!({ "items": items, "problems": problems }))
    }

    /// One run.
    pub async fn research_run(&self, project: &str, id: &str) -> Result<Value, CoreError> {
        if !is_id(id) {
            return Err(not_found());
        }
        let records = self.records_folder(project).await?;
        let mut run = read_record(&run_file(&records, id))
            .await
            .map_err(|reason| super::cannot_use(id, &reason))?
            .ok_or_else(not_found)?;
        if let Some(intact) = self.seal_intact(&records, &run).await {
            run["sealIntact"] = json!(intact);
        }
        Ok(run)
    }

    /// Whether an ended run's samples still match the hash they were sealed with; nothing for a run with no seal.
    /// A changed file no longer stands for the run's results, wherever it is read.
    pub(super) async fn seal_intact(&self, records: &Path, run: &Value) -> Option<bool> {
        let sealed = run.get("samplesSha256").and_then(Value::as_str)?;
        if run_is_active(text(run, "status")) || sealed.is_empty() {
            return None;
        }
        let path = records
            .join("runs")
            .join(text(run, "id"))
            .join("samples.jsonl");
        let info = tokio::fs::metadata(&path).await.ok()?;
        let modified = info.modified().ok()?;
        if let Some((size, time, intact)) = locked(&self.research.seals).get(&path)
            && *size == info.len()
            && *time == modified
        {
            return Some(*intact);
        }
        let end = run.get("samplesSize").and_then(Value::as_u64).unwrap_or(0);
        let intact = info.len() == end
            && hash_file(&path)
                .await
                .is_ok_and(|(sha256, _)| sha256 == sealed);
        locked(&self.research.seals).insert(path, (info.len(), modified, intact));
        Some(intact)
    }

    /// Starts a version's command, unless this `clientId` already did.
    pub async fn research_start_run(
        self: &Arc<Self>,
        project: &str,
        version_id: &str,
        client_id: &str,
        thread: Option<&str>,
    ) -> Result<(Value, bool), CoreError> {
        self.start_run_as(project, version_id, client_id, thread, Asked::default())
            .await
    }

    /// The same, for whoever asks for it: the assistant, or the queue.
    pub(super) async fn start_run_as(
        self: &Arc<Self>,
        project: &str,
        version_id: &str,
        client_id: &str,
        thread: Option<&str>,
        asked: Asked,
    ) -> Result<(Value, bool), CoreError> {
        self.start_research_run(project, version_id, client_id, thread, None, asked)
            .await
    }

    /// Starts a run of a version, new or taking over from a run that ended before its work was done. The start is a task of
    /// its own: whoever asked for it may go away, as a chat that is stopped does, without leaving a run half started.
    async fn start_research_run(
        self: &Arc<Self>,
        project: &str,
        version_id: &str,
        client_id: &str,
        thread: Option<&str>,
        resume: Option<Resume>,
        asked: Asked,
    ) -> Result<(Value, bool), CoreError> {
        let kernel = Arc::clone(self);
        let [project, version, client] = [project, version_id, client_id].map(str::to_owned);
        let thread = thread.map(str::to_owned);
        let preparing = asked.batch.is_none().then(|| Preparing::of(self));
        tokio::spawn(async move {
            let with = StartWith {
                thread: thread.as_deref(),
                resume,
                asked,
                preparing,
            };
            let begun = kernel
                .begin_research_run(&project, &version, &client, with)
                .await;
            // While the app closes, the next start of it settles what this one leaves.
            if let Err(error) = &begun
                && !kernel.research.ending.load(Ordering::SeqCst)
            {
                kernel.never_began(&project, &client, &error.message).await;
            }
            begun
        })
        .await
        .map_err(|error| CoreError::new(500, error.to_string()))?
    }

    /// Ends the record of a run whose start came to nothing after it was made, for want of room on the disk, say: no process
    /// of it exists that would.
    async fn never_began(&self, project: &str, client: &str, reason: &str) {
        let Ok(records) = self.records_folder(project).await else {
            return;
        };
        let Ok(Some(run)) = run_with_client(&records, client).await else {
            return;
        };
        let id = text(&run, "id");
        if run["status"] != "starting" || locked(&self.research.active).contains_key(id) {
            return;
        }
        let _ = tokio::fs::remove_dir_all(self.snapshot_folder(id)).await;
        let _ = self
            .settle_run(&records, id, |run| {
                run["status"] = json!("failed");
                run["error"] = json!(reason);
                run["endedAt"] = json!(iso_time(now_millis()));
            })
            .await;
    }

    async fn begin_research_run(
        self: &Arc<Self>,
        project: &str,
        version_id: &str,
        client_id: &str,
        with: StartWith<'_>,
    ) -> Result<(Value, bool), CoreError> {
        let StartWith {
            thread,
            resume,
            asked,
            preparing,
        } = with;
        if client_id.is_empty() {
            return Err(CoreError::new(
                400,
                "A start needs a \"clientId\", so repeating it starts nothing.",
            ));
        }
        let version = self
            .research_record(project, "versions", version_id)
            .await?;
        if version.get("imported").and_then(Value::as_bool) == Some(true)
            || version["archived"] == true
        {
            return Err(CoreError::new(
                409,
                "Imported versions describe past results. Set a command and freeze a new version to execute it.",
            ));
        }
        let source = self.research_source(project, thread)?;
        let records = self.records_for_writing(project).await?;
        if let Some(existing) = run_with_client(&records, client_id).await? {
            self.heard_of(&asked, project, &existing).await;
            return Ok((existing, false));
        }
        // A version runs as it was frozen, whatever the project has become since: its files come from git and the copies
        // saved with it. When the project has moved on, that is said on the run, and what the version holds only by its
        // hash, such as data and local weights, has to be there still.
        let now = self.frozen_content(&records, &source, &version).await;
        let as_frozen = now
            .as_ref()
            .is_ok_and(|content| is_as_frozen(&version, content));
        let (models, held) = match now {
            Ok(content) if as_frozen => (content["models"].clone(), Vec::new()),
            _ => self.still_there(&source, &version).await?,
        };

        let lock = self.records_lock(&records);
        let writing = lock.lock().await;
        if let Some(existing) = run_with_client(&records, client_id).await? {
            self.heard_of(&asked, project, &existing).await;
            return Ok((existing, false));
        }
        // Looking through its data may have taken long.
        self.still_wanted(project, &asked).await?;
        let id = new_id("run")?;
        let now = iso_time(now_millis());
        let directory = records.join("runs").join(&id);
        tokio::fs::create_dir_all(&directory).await?;
        let carried = match &resume {
            Some(resume) => Some(carry(resume, &version, &directory).await?),
            None => None,
        };
        let mut run = json!({
            "schemaVersion": SCHEMA_VERSION,
            "id": id,
            "revision": 1,
            "versionId": version_id,
            "experimentId": text(&version, "experimentId"),
            "clientId": client_id,
            "threadId": thread,
            "status": "starting",
            "kind": version.get("kind").cloned().unwrap_or(json!("evaluation")),
            "createdAt": now,
            "updatedAt": now,
        });
        if !as_frozen {
            run["projectChanged"] = json!(true);
        }
        if is_paper_build(&version) {
            run["build"] = json!("paper");
        }
        asked.record(&mut run);
        if let (Some(resume), Some(carried)) = (&resume, &carried) {
            run["resumes"] = json!(resume.from);
            run["carried"] = carried.clone();
        }
        // From the moment the run can be seen, a stop of it is noted.
        let _starting = Starting::of(self, &id, project, thread);
        drop(preparing);
        write_whole(&directory.join("run.json"), &pretty(&run)?).await?;
        drop(writing);
        // Now, and not when it has started: the turn that asks for it may be stopped before that, and the run goes on.
        self.heard_of(&asked, project, &run).await;
        self.collection_changed("runs");

        // The run reads its own copy of the version, checked file by file, never the folder being edited.
        let snapshot = match self
            .prepare_snapshot(&records, &source, &version, &held, &id)
            .await
        {
            Ok(snapshot) => snapshot,
            Err(error) => {
                let reason = error.to_string();
                let _ = evidence::write(&directory, &evidence::refused(&version, &reason)).await;
                let refused = self
                    .settle_run(&records, &id, |run| {
                        run["status"] = json!("failed");
                        run["refused"] = json!(true);
                        run["error"] = json!(reason);
                        run["endedAt"] = json!(iso_time(now_millis()));
                    })
                    .await?;
                return Ok((refused, true));
            }
        };
        let seeds = seeds_of(&version);
        let mut observed = snapshot.observed;
        observed["source"] = json!(source);
        let working_folder = snapshot.tree.join(text(&version, "cwd"));
        let mut sources = vec![source.clone()];
        if let Ok(project_folder) = self.workdir(project)
            && project_folder != source
        {
            sources.push(project_folder);
        }
        let placement = isolation::Placement {
            tree: snapshot.tree,
            temporary: self.snapshot_folder(&id).join("tmp"),
            records: directory.clone(),
            protected: ["run.json", evidence::EVIDENCE, "resources.jsonl"]
                .iter()
                .map(|name| directory.join(name))
                .collect(),
            sources,
            readable: resume
                .iter()
                .flat_map(|resume| {
                    std::iter::once(resume.directory.clone()).chain(resume.checkpoint.clone())
                })
                .collect(),
        };
        let mut starting = evidence::starting(&version, &observed, &seeds, &models);
        // What a resumed run took over is part of what the app saw, beside the snapshot it ran from.
        if let Some(carried) = &carried {
            starting["observed"]["resume"] = carried.clone();
        }
        // Written before anything is asked or started, so that what a crash leaves behind is found and removed.
        evidence::write(&directory, &starting).await?;
        starting["observed"]["python"] = super::packages::observed(
            &version,
            &placement,
            &isolation::data_folders(self.store.root()),
            &working_folder,
            text(&version, "command"),
            self.research_python(project).await.ok().as_deref(),
        )
        .await;
        evidence::write(&directory, &starting).await?;
        test_hold("before-process").await;
        if self.research.ending.load(Ordering::SeqCst) {
            // The next start of the app settles it, as it does any run this one leaves behind.
            return Err(CoreError::new(503, "The app is closing."));
        }
        if self.asked_to_stop(&id) {
            let closed = self
                .close_snapshot(&id, &directory, &observed, &source, true)
                .await;
            let stopped = self
                .settle_ended(&records, &id, Some(&closed), |run| {
                    run["status"] = json!("stopped");
                    run["endedAt"] = json!(iso_time(now_millis()));
                })
                .await?;
            return Ok((stopped, true));
        }

        let started = self
            .spawn_run(
                &id,
                &version,
                &placement,
                &working_folder,
                &directory,
                Handed {
                    seeds: &seeds,
                    resume: resume.as_ref(),
                    device: asked.device.as_deref(),
                },
            )
            .await;
        let mut child = match started {
            Ok((child, sandbox)) => {
                evidence::sandboxed(&directory, &sandbox).await;
                if sandbox["isolation"] == "sandbox" {
                    observed["isolation"] = json!("sandbox");
                }
                child
            }
            Err(error) => {
                let closed = self
                    .close_snapshot(&id, &directory, &observed, &source, true)
                    .await;
                let failed = self
                    .settle_ended(&records, &id, Some(&closed), |run| {
                        run["status"] = json!("failed");
                        run["error"] = json!(format!("The command could not start: {error}"));
                    })
                    .await?;
                return Ok((failed, true));
            }
        };
        let pid = child.id().unwrap_or(0);
        // Recorded at once, before anything else can stop the runtime.
        if let Some(started) = process_start_time(pid).await {
            let _ = write_whole(
                &directory.join(IDENTITY_FILE),
                format!("{pid}\n{started}\n").as_bytes(),
            )
            .await;
        }
        locked(&self.research.active).insert(
            id.clone(),
            ActiveRun {
                pid,
                thread: thread.map(str::to_owned),
                project: project.to_owned(),
                over: false,
            },
        );
        self.sample_resources(pid, directory.clone());
        test_hold("after-process").await;
        let running = self
            .settle_run(&records, &id, |run| {
                if run["status"] == "starting" {
                    run["status"] = json!("running");
                }
                run["pid"] = json!(pid);
                run["startedAt"] = json!(iso_time(now_millis()));
            })
            .await?;
        // A stop asked for in the moment its process came to be found none to end, and so did the removal of its project.
        let removed = self
            .workdir(project)
            .is_err_and(|error| error.status == 404);
        if self.asked_to_stop(&id) || removed {
            self.end_soon(&id, pid);
        }

        let kernel = Arc::clone(self);
        let finishing = FinishingRun {
            project: project.to_owned(),
            records,
            source,
            directory,
            id,
            version,
            observed,
            pid,
        };
        tokio::spawn(async move {
            let exit = child.wait().await.ok().and_then(|status| status.code());
            kernel.finish_run(finishing, exit).await;
        });
        Ok((running, true))
    }

    /// The version's command in its own process group, in the sandbox the version asks for, with its output in the
    /// run's folder. Also what was recorded about the sandbox.
    async fn spawn_run(
        &self,
        id: &str,
        version: &Value,
        placement: &isolation::Placement,
        working_folder: &Path,
        directory: &Path,
        handed: Handed<'_>,
    ) -> std::io::Result<(tokio::process::Child, Value)> {
        let Handed {
            seeds,
            resume,
            device,
        } = handed;
        let stdout = tokio::fs::File::create(directory.join("stdout.log"))
            .await?
            .into_std()
            .await;
        let stderr = tokio::fs::File::create(directory.join("stderr.log"))
            .await?
            .into_std()
            .await;
        let (mut command, sandbox) = isolation::command(
            version,
            placement,
            &isolation::data_folders(self.store.root()),
            working_folder,
            starting_line(text(version, "command")),
        )
        .await?;
        command
            .env("WORKBENCH_RUN_COMMAND", text(version, "command"))
            .env("WORKBENCH_RUN_ID", id)
            .env("WORKBENCH_RUN_TOKEN", workbench_domain::random_hex(16)?)
            .env("WORKBENCH_RUN_VERSION", text(version, "id"))
            .env("WORKBENCH_RUN_DIRECTORY", directory)
            .env("WORKBENCH_RUN_SAMPLES", directory.join("samples.jsonl"))
            .env("WORKBENCH_RUN_METRICS", directory.join("metrics.jsonl"))
            .env("WORKBENCH_RUN_ARTIFACTS", directory.join("artifacts.jsonl"))
            .env("WORKBENCH_RUN_REPORT", directory.join(evidence::REPORT))
            .stdin(Stdio::null())
            .stdout(stdout)
            .stderr(stderr);
        // What a resumed run takes over from. Its samples are already in WORKBENCH_RUN_SAMPLES; the program skips those and
        // restores its state from WORKBENCH_RESUME_FROM, as its report then says.
        if let Some(resume) = resume {
            command
                .env("WORKBENCH_RESUME_RUN", &resume.from)
                .env("WORKBENCH_RESUME_DIRECTORY", &resume.directory);
            if let Some(checkpoint) = &resume.checkpoint {
                command.env("WORKBENCH_RESUME_FROM", checkpoint);
            }
        }
        // Passed, not applied: whether the program used a seed is for its report to say.
        if let Some(first) = seeds.first() {
            command
                .env("WORKBENCH_RUN_SEED", first)
                .env("WORKBENCH_RUN_SEEDS", seeds.join(","));
        }
        let read = crate::records::strings(&version["declaredInputs"], "runs");
        if !read.is_empty() {
            command.env("WORKBENCH_INPUT_RUNS", read.join(","));
        }
        // The one GPU it takes, among several jobs of the queue that go at once.
        if let Some(device) = device {
            command.env("CUDA_VISIBLE_DEVICES", device);
        }
        in_own_group(&mut command);
        Ok((command.spawn()?, sandbox))
    }

    /// Asks a run to stop. A run that already ended stays as it ended.
    pub async fn research_stop_run(
        self: &Arc<Self>,
        project: &str,
        id: &str,
    ) -> Result<Value, CoreError> {
        let current = self.research_run(project, id).await?;
        if current.get("remote").is_some() {
            return self.research_remote_stop(project, id).await;
        }
        let records = self.records_folder(project).await?;
        // One whose process does not exist yet is stopped by whoever is starting it, before the process does.
        if let Some(being) = locked(&self.research.starting).get_mut(id) {
            being.stop = true;
        }
        let pid = locked(&self.research.active).get(id).map(|run| run.pid);
        if pid.is_none() && !self.asked_to_stop(id) {
            if run_is_active(text(&current, "status")) {
                // On record as going, with nothing here that is: its end could not be saved. This is it.
                self.interrupt(&records, id, "gone").await;
                return self.research_run(project, id).await;
            }
            return Ok(current);
        }
        let stopping = self
            .change_active_run(&records, id, |run| run["status"] = json!("stopping"))
            .await?;
        if let Some(pid) = pid {
            self.end_soon(id, pid);
        }
        Ok(stopping)
    }

    /// Ends the experiment runs of a project that is being removed.
    pub(crate) async fn research_stop_project(self: &Arc<Self>, project: &str) {
        self.queue_forget_project(project).await;
        let theirs: Vec<(String, u32)> = locked(&self.research.active)
            .iter()
            .filter(|(_, run)| run.project == project)
            .map(|(id, run)| (id.clone(), run.pid))
            .collect();
        for (id, pid) in theirs {
            if self.research_stop_run(project, &id).await.is_err() {
                self.end_soon(&id, pid);
            }
        }
        // One whose process does not exist yet is not to have one.
        for being in locked(&self.research.starting).values_mut() {
            being.stop |= being.project == project;
        }
        self.stop_launches_of(project).await;
    }

    /// Ends a run's process, whether or not its project can still be read.
    pub(super) async fn stop_anyway(self: &Arc<Self>, project: &str, id: &str) {
        if self.research_stop_run(project, id).await.is_err() {
            let pid = locked(&self.research.active).get(id).map(|run| run.pid);
            if let Some(pid) = pid {
                self.end_soon(id, pid);
            }
        }
    }

    /// Whether a stop was asked for while the run was being started.
    fn asked_to_stop(&self, id: &str) -> bool {
        let starting = locked(&self.research.starting);
        starting.get(id).is_some_and(|being| being.stop)
    }

    /// Refuses a start whose project was removed from the app, or whose batch was stopped or forgotten, while it was being
    /// prepared.
    pub(super) async fn still_wanted(&self, project: &str, asked: &Asked) -> Result<(), CoreError> {
        self.workdir(project)?;
        if let Some(batch) = &asked.batch
            && !self.queue_wants(batch).await
        {
            return Err(CoreError::new(409, "The queue was stopped."));
        }
        Ok(())
    }

    /// Has the chat that asked for a run hear how it ends.
    pub(super) async fn heard_of(&self, asked: &Asked, project: &str, run: &Value) {
        if let Some(chat) = &asked.heard_by
            && run_is_active(text(run, "status"))
        {
            self.watch_run(chat, project, text(run, "id")).await;
        }
    }

    /// Whether a run is gone for good: its project was removed from the app, or its record from among the others. A folder
    /// that is not there at all may come back with its disk, and the app's access to it may be given again.
    pub(super) async fn run_is_gone(&self, project: &str, id: &str) -> bool {
        match self.records_folder(project).await {
            Ok(records) => {
                let runs = records.join("runs");
                let there = tokio::fs::try_exists(runs.join(id)).await.unwrap_or(true);
                !there && tokio::fs::read_dir(&runs).await.is_ok()
            }
            Err(error) => error.status == 404,
        }
    }

    /// Asks a run's process to end, and ends it by force if it has not after a moment.
    fn end_soon(self: &Arc<Self>, id: &str, pid: u32) {
        terminate(pid);
        let kernel = Arc::clone(self);
        let run = id.to_owned();
        tokio::spawn(async move {
            tokio::time::sleep(GRACE).await;
            if locked(&kernel.research.active).contains_key(&run) {
                force(pid);
            }
        });
    }

    /// Pauses a running run's whole process where it is. It keeps its memory and devices, a GPU's included, and is still
    /// going: it can be continued or stopped, and a restart of the app ends it as it would a running one.
    pub async fn research_pause_run(
        self: &Arc<Self>,
        project: &str,
        id: &str,
    ) -> Result<Value, CoreError> {
        let current = self.research_run(project, id).await?;
        if current.get("remote").is_some() {
            return Err(CoreError::new(
                501,
                "A remote run cannot be paused yet. Stop it, or let it finish.",
            ));
        }
        match text(&current, "status") {
            "paused" => return Ok(current),
            "running" => {}
            status => {
                return Err(CoreError::new(
                    409,
                    format!("Only a running run can be paused; this one is {status}."),
                ));
            }
        }
        let pid = locked(&self.research.active).get(id).map(|run| run.pid);
        let records = self.records_folder(project).await?;
        if !pid.is_some_and(workbench_tools::pause_group) {
            return Err(CoreError::new(
                409,
                if cfg!(windows) {
                    "Runs cannot be paused on Windows."
                } else {
                    "The run's process has already ended."
                },
            ));
        }
        self.change_active_run(&records, id, |run| {
            if run["status"] == "running" {
                run["status"] = json!("paused");
                run["pausedAt"] = json!(iso_time(now_millis()));
            }
        })
        .await
    }

    /// Lets a paused run go on from where it was, adding the pause to the time it spent paused.
    pub async fn research_continue_run(
        self: &Arc<Self>,
        project: &str,
        id: &str,
    ) -> Result<Value, CoreError> {
        let current = self.research_run(project, id).await?;
        match text(&current, "status") {
            "running" => return Ok(current),
            "paused" => {}
            status => {
                return Err(CoreError::new(
                    409,
                    format!("Only a paused run can be continued; this one is {status}."),
                ));
            }
        }
        let pid = locked(&self.research.active).get(id).map(|run| run.pid);
        let records = self.records_folder(project).await?;
        if !pid.is_some_and(workbench_tools::continue_group) {
            return Err(CoreError::new(409, "The run's process has already ended."));
        }
        let now = now_millis();
        self.change_active_run(&records, id, |run| {
            if run["status"] != "paused" {
                return;
            }
            let since = run["pausedAt"]
                .as_str()
                .and_then(workbench_domain::time::parse_iso)
                .unwrap_or(now);
            let before = run["pausedSeconds"].as_f64().unwrap_or(0.0);
            run["pausedSeconds"] = json!(before + (now - since).max(0) as f64 / 1000.0);
            run["status"] = json!("running");
            if let Some(fields) = run.as_object_mut() {
                fields.remove("pausedAt");
            }
        })
        .await
    }

    /// Starts the same version again, taking over from a run that stopped, was interrupted or failed before its work was
    /// done. The samples it finished are already in the new run's samples file for the program to skip; a training run's
    /// program restores from `checkpoint`, by default the last one the run listed, and its metrics up to that step come
    /// along. A resumed run is a new run that says which one it resumes.
    pub async fn research_resume_run(
        self: &Arc<Self>,
        project: &str,
        id: &str,
        client_id: &str,
        checkpoint: Option<&str>,
        step: Option<u64>,
        thread: Option<&str>,
    ) -> Result<(Value, bool), CoreError> {
        self.resume_run_as(
            project,
            id,
            client_id,
            checkpoint,
            step,
            thread,
            Asked::default(),
        )
        .await
    }

    /// The same, for whoever asks for it: the assistant, or the queue.
    #[expect(
        clippy::too_many_arguments,
        reason = "each says what to take over from, or who asks"
    )]
    pub(super) async fn resume_run_as(
        self: &Arc<Self>,
        project: &str,
        id: &str,
        client_id: &str,
        checkpoint: Option<&str>,
        step: Option<u64>,
        thread: Option<&str>,
        asked: Asked,
    ) -> Result<(Value, bool), CoreError> {
        let previous = self.research_run(project, id).await?;
        if previous.get("remote").is_some() {
            return Err(CoreError::new(
                501,
                "A remote run is resumed by starting it again on its host with resumeFrom.",
            ));
        }
        let status = text(&previous, "status");
        if !matches!(status, "stopped" | "interrupted" | "failed") {
            return Err(CoreError::new(
                409,
                format!(
                    "Only a run that stopped, was interrupted or failed can be resumed; this one is {status}. A paused run is continued."
                ),
            ));
        }
        let records = self.records_folder(project).await?;
        let directory = tokio::fs::canonicalize(records.join("runs").join(id)).await?;
        let mut allowed = vec![directory.clone()];
        allowed.extend(
            self.workdir(project)
                .ok()
                .and_then(|folder| std::fs::canonicalize(folder).ok()),
        );
        let (checkpoint, step) = match checkpoint.filter(|given| !given.is_empty()) {
            Some(given) => {
                let path = within(&directory.join(given), &allowed).ok_or_else(|| {
                    CoreError::new(
                        400,
                        "The checkpoint must be a file or folder in the run it resumes or in the project.",
                    )
                })?;
                (Some(path), step)
            }
            None => match newest_checkpoint(&directory, &allowed).await {
                Some((path, listed)) => (Some(path), step.or(listed)),
                None => (None, step),
            },
        };
        let resume = Resume {
            from: id.to_owned(),
            directory,
            checkpoint,
            step,
        };
        self.start_research_run(
            project,
            text(&previous, "versionId"),
            client_id,
            thread,
            Some(resume),
            asked,
        )
        .await
    }

    /// Changes a run's saved record, whatever its status.
    async fn settle_run(
        &self,
        records: &Path,
        id: &str,
        change: impl FnOnce(&mut Value),
    ) -> Result<Value, CoreError> {
        let lock = self.records_lock(records);
        let _writing = lock.lock().await;
        let file = run_file(records, id);
        let mut run = read_record(&file)
            .await
            .map_err(|reason| super::cannot_use(id, &reason))?
            .ok_or_else(not_found)?;
        change(&mut run);
        run["revision"] = json!(run["revision"].as_u64().unwrap_or(0) + 1);
        run["updatedAt"] = json!(iso_time(now_millis()));
        write_whole(&file, &pretty(&run)?).await?;
        self.collection_changed("runs");
        Ok(run)
    }

    /// Ends a run's record. Its evidence is completed first, so whoever reads the run as ended reads whole evidence.
    async fn settle_ended(
        &self,
        records: &Path,
        id: &str,
        closed: Option<&Value>,
        change: impl FnOnce(&mut Value),
    ) -> Result<Value, CoreError> {
        let lock = self.records_lock(records);
        let _writing = lock.lock().await;
        let file = run_file(records, id);
        let mut run = read_record(&file)
            .await
            .map_err(|reason| super::cannot_use(id, &reason))?
            .ok_or_else(not_found)?;
        let was_active = run_is_active(text(&run, "status"));
        change(&mut run);
        run["revision"] = json!(run["revision"].as_u64().unwrap_or(0) + 1);
        run["updatedAt"] = json!(iso_time(now_millis()));
        if was_active && !run_is_active(text(&run, "status")) {
            evidence::finish(&records.join("runs").join(id), &run, closed).await;
        }
        write_whole(&file, &pretty(&run)?).await?;
        self.collection_changed("runs");
        Ok(run)
    }

    /// Changes a run's record only if it has not ended.
    async fn change_active_run(
        &self,
        records: &Path,
        id: &str,
        change: impl FnOnce(&mut Value),
    ) -> Result<Value, CoreError> {
        self.settle_run(records, id, |run| {
            if run_is_active(text(run, "status")) {
                change(run);
            }
        })
        .await
    }

    /// Seals a run whose process has ended.
    async fn finish_run(&self, finishing: FinishingRun, exit: Option<i32>) {
        let FinishingRun {
            project,
            records,
            source,
            directory,
            id,
            version,
            observed,
            pid,
        } = finishing;
        // What the process left running must not keep writing after the seal.
        if group_exists(pid) {
            end_group(pid).await;
        }
        if self.research.ending.load(Ordering::SeqCst) {
            return;
        }
        // On Windows the run had a container registered for itself; nothing runs in it any more.
        if let Ok(Some(evidence)) = super::read_record(&directory.join(evidence::EVIDENCE)).await
            && let Some(container) = evidence["observed"]["sandbox"]["container"].as_str()
        {
            workbench_tools::appcontainer::forget(container);
        }
        let links = super::without_links(&directory).await;
        let closed = self
            .close_snapshot(&id, &directory, &observed, &source, true)
            .await;
        let changed = closed["changed"].clone();
        let metric_path = directory.join("metrics.jsonl");
        let metrics =
            tokio::task::spawn_blocking(move || super::imports::metric_output(&metric_path))
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or((0, false));
        let wrote = {
            let written = evidence::written_files(&directory).await;
            written["files"]
                .as_array()
                .is_some_and(|files| !files.is_empty())
        };
        let sealed = seal(&directory).await;
        let checked = match &sealed {
            Ok((_, fields)) => {
                self.check_ended(&project, &id, &version, &directory, fields)
                    .await
            }
            Err(_) => super::checks::Checked::default(),
        };
        let ended_at = iso_time(now_millis());
        let settled = |run: &mut Value| {
            if !run_is_active(text(run, "status")) {
                return;
            }
            let stopped = text(run, "status") == "stopping";
            match &sealed {
                Ok((scan, fields)) => {
                    run["status"] = json!(if stopped {
                        "stopped"
                    } else if exit == Some(0) {
                        status_of_done(text(&version, "kind"), scan, metrics, wrote)
                    } else {
                        status_after(exit, scan)
                    });
                    if !metrics.1 {
                        run["error"] = json!(BAD_METRICS);
                    }
                    merge(run, fields);
                }
                Err(error) => {
                    run["status"] = json!("failed");
                    run["error"] = json!(format!("The samples could not be read: {error}"));
                }
            }
            run["exitCode"] = json!(exit);
            run["endedAt"] = json!(ended_at);
            run["inputsChanged"] = json!(changed);
            checked.record(run);
            super::add_warning(run, super::links_said(&links));
        };
        let mut told = false;
        let saved = loop {
            let saved = self
                .settle_ended(&records, &id, Some(&closed), settled)
                .await;
            let Err(error) = &saved else { break saved };
            // A disk that is full now may have room again soon, and one that is not connected may be back. Until then the run is
            // on record as going, and whoever waits for its end would wait for ever.
            if self.research.ending.load(Ordering::SeqCst) || self.run_is_gone(&project, &id).await
            {
                break saved;
            }
            // Its process no longer needs the computer, whatever becomes of its record.
            if let Some(run) = locked(&self.research.active).get_mut(&id) {
                run.over = true;
            }
            self.research.queue.look();
            if !told {
                let said =
                    format!("The end of run {id} could not be saved, and is tried again: {error}");
                crate::log("runtime", "warning", &said);
                told = true;
            }
            tokio::time::sleep(SAVE_AGAIN).await;
        };
        locked(&self.research.active).remove(&id);
        match saved {
            Ok(run) => self.run_news(&project, &run).await,
            Err(error) => eprintln!("Could not save the end of research run {id}: {error}"),
        }
        // The queue counts the runs that are going, and this one no longer is.
        self.collection_changed("runs");
    }

    /// Ends this runtime's runs because it is stopping: each one is interrupted, its samples kept.
    pub async fn research_end_runs(&self) {
        self.research.ending.store(true, Ordering::SeqCst);
        let active: Vec<(String, u32, String)> = locked(&self.research.active)
            .iter()
            .map(|(id, run)| (id.clone(), run.pid, run.project.clone()))
            .collect();
        let pids: Vec<u32> = active.iter().map(|(_, pid, _)| *pid).collect();
        end_groups(&pids).await;
        for (id, _, project) in active {
            if let Ok(records) = self.records_folder(&project).await {
                self.interrupt(&records, &id, "ended").await;
                // The window is gone, or about to be. It is told when the app opens again.
                let _ = self
                    .settle_run(&records, &id, |run| run["tellLater"] = json!(true))
                    .await;
            }
        }
    }

    /// Runs a runtime that died left behind: those still on record as active become interrupted. A process is ended
    /// only when it is confirmed to be the same one.
    pub async fn research_recover(self: &Arc<Self>) {
        self.recover_runs().await;
        // Only now: what the last runtime left behind has been settled, and is reported and queued as it ended.
        self.follow_task_reports();
        self.follow_run_reports();
        self.keep_queue();
    }

    /// Settles the runs that were going when the last runtime ended. Those of a project that cannot be read yet, as when its
    /// disk is not connected, are settled once it can.
    async fn recover_runs(self: &Arc<Self>) {
        let projects: Vec<String> = self.store.read(|state| {
            state
                .projects
                .iter()
                .map(|project| text(project, "id").to_owned())
                .collect()
        });
        let mut away = Vec::new();
        for project in projects {
            if !self.recover_project(&project).await {
                away.push(project);
            }
        }
        self.follow_launches().await;
        if away.is_empty() {
            return;
        }
        let kernel = Arc::clone(self);
        tokio::spawn(async move {
            while !away.is_empty() {
                tokio::time::sleep(LOOK_FOR_FOLDER).await;
                if kernel.research.ending.load(Ordering::SeqCst) {
                    return;
                }
                for project in std::mem::take(&mut away) {
                    if !kernel.recover_project(&project).await {
                        away.push(project);
                    }
                }
            }
        });
    }

    /// Settles one project's runs. Gives whether that is done: not when the project is not there to be read.
    async fn recover_project(self: &Arc<Self>, project: &str) -> bool {
        let folder = match self.workdir(project) {
            Ok(folder) => folder,
            Err(error) => return error.status == 404,
        };
        if !tokio::fs::try_exists(&folder).await.unwrap_or(false) {
            return false;
        }
        let Ok(records) = self.records_folder(project).await else {
            return true;
        };
        let Ok((runs, _)) = read_runs(&records).await else {
            return false;
        };
        for run in runs.iter().filter(|run| run["tellLater"] == true) {
            let id = text(run, "id");
            let told = self
                .settle_run(&records, id, |run| crate::records::remove(run, "tellLater"))
                .await;
            if let Ok(run) = told {
                self.run_news(project, &run).await;
            }
        }
        let ours = |id: &str| {
            locked(&self.research.active).contains_key(id)
                || locked(&self.research.starting).contains_key(id)
        };
        for run in runs.iter().filter(|run| run_is_active(text(run, "status"))) {
            let id = text(run, "id");
            // Started since, by this runtime.
            if ours(id) {
                continue;
            }
            if run.get("remote").is_some() {
                self.follow_remote(project.to_owned(), id.to_owned());
                continue;
            }
            let directory = records.join("runs").join(id);
            let process = match recorded_identity(&directory).await {
                None => "none",
                Some((pid, started)) => match process_start_time(pid).await {
                    Some(now) if now == started => {
                        // A sandboxed program is in the group of the sandbox that started it.
                        end_group(workbench_tools::group_of(pid).unwrap_or(pid)).await;
                        "ended"
                    }
                    Some(_) => "gone",
                    None if group_exists(pid) => {
                        // The leader is gone but something of its group lives; it is the same group only if it
                        // has not been reused, which cannot be told apart here.
                        "unconfirmed"
                    }
                    None => "gone",
                },
            };
            // One whose files bring the app to grief must not keep it from opening, nor the others from being settled.
            let kernel = Arc::clone(self);
            let (theirs, name) = (records.clone(), id.to_owned());
            let settled =
                tokio::spawn(async move { kernel.interrupt(&theirs, &name, process).await });
            if let Err(error) = settled.await {
                eprintln!("Could not settle research run {id}: {error}");
            }
            // The app was gone when it ended, and nobody has heard of it.
            if let Ok(run) = self.research_run(project, id).await {
                self.run_news(project, &run).await;
            }
        }
        true
    }

    /// Seals a run as interrupted, or as stopped when that is what it was being, saying what became of its process.
    async fn interrupt(&self, records: &Path, id: &str, process: &str) {
        let directory = records.join("runs").join(id);
        let links = super::without_links(&directory).await;
        let sealed = seal(&directory).await;
        // A snapshot left by the interrupted run is checked and removed; its evidence is kept.
        let observed = super::read_record(&directory.join(evidence::EVIDENCE))
            .await
            .ok()
            .flatten()
            .map(|evidence| evidence["observed"].clone())
            .unwrap_or(Value::Null);
        let closed = if observed.get("snapshot").is_some() {
            let source = PathBuf::from(text(&observed["snapshot"], "source"));
            // Only a process known to have ended has let go of its snapshot.
            let remove = matches!(process, "ended" | "none");
            Some(
                self.close_snapshot(id, &directory, &observed["snapshot"], &source, remove)
                    .await,
            )
        } else {
            if process == "none" {
                // It was still being made, and nothing ever ran in it.
                let _ = tokio::fs::remove_dir_all(self.snapshot_folder(id)).await;
            }
            None
        };
        let saved = self
            .settle_ended(records, id, closed.as_ref(), |run| {
                if !run_is_active(text(run, "status")) {
                    return;
                }
                run["status"] = json!(if run["status"] == "stopping" {
                    "stopped"
                } else {
                    "interrupted"
                });
                run["process"] = json!(process);
                run["endedAt"] = json!(iso_time(now_millis()));
                if let Ok((_, fields)) = &sealed {
                    merge(run, fields);
                }
                super::add_warning(run, super::links_said(&links));
            })
            .await;
        if let Err(error) = saved {
            eprintln!("Could not save research run {id} as interrupted: {error}");
        }
        locked(&self.research.active).remove(id);
    }
}

/// What is known of a run while it is being started: where it belongs, and whether it was asked to stop.
#[derive(Debug)]
pub(super) struct BeingStarted {
    project: String,
    thread: Option<String>,
    stop: bool,
}

/// What a start comes with beside its version: the chat whose folder it starts from, the run it takes over from, who asks for
/// it, and the place that the queue leaves it until it is on record.
struct StartWith<'a> {
    thread: Option<&'a str>,
    resume: Option<Resume>,
    asked: Asked,
    preparing: Option<Preparing>,
}

/// A run that is to start and is not on record yet, while its data is looked through. The queue leaves it its place.
struct Preparing(Arc<Kernel>);

impl Preparing {
    fn of(kernel: &Arc<Kernel>) -> Self {
        kernel.research.preparing.fetch_add(1, Ordering::SeqCst);
        Self(Arc::clone(kernel))
    }
}

impl Drop for Preparing {
    fn drop(&mut self) {
        self.0.research.preparing.fetch_sub(1, Ordering::SeqCst);
        self.0.research.queue.look();
    }
}

/// A run that is being started: for as long as this is held, a stop is noted for it.
struct Starting {
    kernel: Arc<Kernel>,
    id: String,
}

impl Starting {
    fn of(kernel: &Arc<Kernel>, id: &str, project: &str, thread: Option<&str>) -> Self {
        let being = BeingStarted {
            project: project.to_owned(),
            thread: thread.map(str::to_owned),
            stop: false,
        };
        locked(&kernel.research.starting).insert(id.to_owned(), being);
        Self {
            kernel: Arc::clone(kernel),
            id: id.to_owned(),
        }
    }
}

impl Drop for Starting {
    fn drop(&mut self) {
        locked(&self.kernel.research.starting).remove(&self.id);
    }
}

/// What a run is handed beside its version: the seeds to pass, what it resumes, if it does, and the GPU it takes, if it is
/// told one.
struct Handed<'a> {
    seeds: &'a [String],
    resume: Option<&'a Resume>,
    device: Option<&'a str>,
}

/// Who asked for a run, when it was not the person from a screen, the batch of the queue it belongs to, the GPU it is to
/// take, and the chat that hears how it ends.
#[derive(Clone, Debug, Default)]
pub(super) struct Asked {
    pub by: Option<String>,
    pub batch: Option<String>,
    pub device: Option<String>,
    pub heard_by: Option<String>,
}

impl Asked {
    /// The same for a run the assistant starts from this chat.
    pub fn by_assistant(chat: Option<&str>) -> Self {
        Self {
            by: Some(workbench_domain::research::BY_ASSISTANT.to_owned()),
            heard_by: chat.map(str::to_owned),
            ..Self::default()
        }
    }

    /// Writes it on the run's record.
    pub fn record(&self, run: &mut Value) {
        for (field, value) in [
            ("by", &self.by),
            ("batch", &self.batch),
            ("device", &self.device),
        ] {
            if let Some(value) = value {
                run[field] = json!(value);
            }
        }
    }
}

/// What a resumed run takes over from: the run, its folder (which the program may read), the checkpoint its program
/// restores, and the step that checkpoint was saved at.
struct Resume {
    from: String,
    directory: PathBuf,
    checkpoint: Option<PathBuf>,
    step: Option<u64>,
}

/// A path, made whole, if it lies in one of these folders.
fn within(path: &Path, folders: &[PathBuf]) -> Option<PathBuf> {
    let path = std::fs::canonicalize(path).ok()?;
    folders
        .iter()
        .any(|folder| path.starts_with(folder))
        .then_some(path)
}

/// All of a record that a run's program wrote, when it is there and no link.
async fn read_by_program(path: &Path) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut file = tokio::fs::File::from_std(super::open_record(path).ok()?);
    tokio::io::AsyncReadExt::read_to_end(&mut file, &mut bytes)
        .await
        .ok()?;
    Some(bytes)
}

/// The last checkpoint a run listed in its artifacts manifest that is still there, with the step it says it was saved at.
async fn newest_checkpoint(
    directory: &Path,
    allowed: &[PathBuf],
) -> Option<(PathBuf, Option<u64>)> {
    let manifest = read_by_program(&directory.join("artifacts.jsonl")).await?;
    let manifest = String::from_utf8(manifest).ok()?;
    manifest.lines().rev().find_map(|line| {
        let entry: Value = serde_json::from_str(line).ok()?;
        if entry["kind"] != "checkpoint" {
            return None;
        }
        let path = within(&directory.join(entry["path"].as_str()?), allowed)?;
        let step = entry["step"]
            .as_u64()
            .or_else(|| entry["metadata"]["step"].as_u64());
        Some((path, step))
    })
}

/// Copies into a resumed run's folder what the run it takes over finished: an evaluation's whole samples, or a training
/// run's metrics up to the checkpoint's step. Only whole lines come along. What was carried, and its hash.
async fn carry(resume: &Resume, version: &Value, directory: &Path) -> Result<Value, CoreError> {
    let training = version["kind"] == "training";
    let name = if training {
        "metrics.jsonl"
    } else {
        "samples.jsonl"
    };
    let keep = |line: &Value| {
        if training {
            resume
                .step
                .is_some_and(|step| line["step"].as_u64().is_some_and(|at| at <= step))
        } else {
            line.get("sampleId").is_some()
        }
    };
    let text = read_by_program(&resume.directory.join(name))
        .await
        .unwrap_or_default();
    let mut kept = Vec::new();
    let mut lines = 0_u64;
    for line in text.split_inclusive(|byte| *byte == b'\n') {
        if line.last() != Some(&b'\n') {
            break;
        }
        if serde_json::from_slice::<Value>(line).is_ok_and(|value| keep(&value)) {
            kept.extend_from_slice(line);
            lines += 1;
        }
    }
    if !kept.is_empty() {
        write_whole(&directory.join(name), &kept).await?;
    }
    Ok(json!({
        "run": resume.from,
        "samples": if training { 0 } else { lines },
        "metrics": if training { lines } else { 0 },
        "sha256": workbench_domain::research::sha256_hex(&kept),
        "checkpoint": resume.checkpoint,
        "step": resume.step,
    }))
}

/// What finishing a run needs to know.
struct FinishingRun {
    project: String,
    records: PathBuf,
    source: PathBuf,
    directory: PathBuf,
    id: String,
    version: Value,
    /// What was observed making the run's snapshot.
    observed: Value,
    pid: u32,
}

/// The version's seeds as text, in order.
fn seeds_of(version: &Value) -> Vec<String> {
    version["seeds"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|seed| match seed {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        })
        .collect()
}

/// What a run records about its samples file when it ends; the hash and size fix what counts as its samples.
pub(super) async fn seal(directory: &Path) -> std::io::Result<(Scan, Value)> {
    let path = directory.join("samples.jsonl");
    // An empty file is no samples, as a missing one is: a sandboxed run's file is made empty before it starts.
    let (sha256, size) = match hash_record(&path).await {
        Ok((_, 0)) => (String::new(), 0),
        Ok(found) => found,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (String::new(), 0),
        Err(error) => return Err(error),
    };
    let scanned = path.clone();
    let scan = tokio::task::spawn_blocking(move || scan_samples(&scanned))
        .await
        .map_err(std::io::Error::other)??;
    let fields = json!({
        "samples": scan.samples,
        "infrastructureErrors": scan.infrastructure_errors,
        "problems": scan.problems,
        "partialLine": scan.partial_line,
        "samplesSha256": sha256,
        "samplesSize": size,
    });
    Ok((scan, fields))
}

/// The hash and size of a record that a run's program wrote, which is read as every other: never through a link, and never
/// waiting for whoever is at the other end of a pipe.
pub(super) async fn hash_record(path: &Path) -> std::io::Result<(String, u64)> {
    let file = super::open_record(path)?;
    super::freeze::hash_of(tokio::fs::File::from_std(file)).await
}

/// Seals what is here of a run that ends without its host's word.
pub(super) async fn seal_here(directory: &Path, run: &mut Value) {
    if let Ok((_, fields)) = seal(directory).await {
        merge(run, &fields);
    }
}

/// Copies an object's fields onto a record.
pub(super) fn merge(run: &mut Value, fields: &Value) {
    if let (Some(run), Some(fields)) = (run.as_object_mut(), fields.as_object()) {
        run.extend(
            fields
                .iter()
                .map(|(key, value)| (key.clone(), value.clone())),
        );
    }
}

fn run_file(records: &Path, id: &str) -> PathBuf {
    records.join("runs").join(id).join("run.json")
}

fn not_found() -> CoreError {
    CoreError::new(404, "No such run")
}

/// Every run in a project's records, and the ones that cannot be used.
pub(super) async fn read_runs(records: &Path) -> Result<(Vec<Value>, Vec<Value>), CoreError> {
    let mut items = Vec::new();
    let mut problems = Vec::new();
    let mut entries = match tokio::fs::read_dir(records.join("runs")).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok((items, problems)),
        Err(error) => return Err(error.into()),
    };
    while let Some(entry) = entries.next_entry().await? {
        let id = entry.file_name().to_string_lossy().into_owned();
        if !is_id(&id) {
            continue;
        }
        match read_record(&entry.path().join("run.json")).await {
            Ok(Some(run)) => items.push(run),
            Ok(None) => {}
            Err(error) => problems.push(json!({ "id": id, "error": error })),
        }
    }
    items.sort_by_key(|item| {
        (
            text(item, "createdAt").to_owned(),
            text(item, "id").to_owned(),
        )
    });
    Ok((items, problems))
}

/// The run an earlier start with this `clientId` made.
pub(super) async fn run_with_client(
    records: &Path,
    client: &str,
) -> Result<Option<Value>, CoreError> {
    let (runs, _) = read_runs(records).await?;
    Ok(runs.into_iter().find(|run| text(run, "clientId") == client))
}
