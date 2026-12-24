//! The queue of experiment runs. The runtime keeps it, so it goes on whatever the window shows, one batch at a time on each
//! machine, and takes up again what the app's closing interrupted. It lives in the app's data folder and never in the
//! project: a queue that came with someone's files must not run. The rules are in `workbench_domain::research::queue`.
use std::collections::HashSet;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::{MappedMutexGuard, Mutex as AsyncMutex, MutexGuard, Notify};
use workbench_domain::new_id;
use workbench_domain::research::queue::{
    Batch, Job, JobStatus, MOST_JOBS, Need, Place, PlaceKind, Worked, batch_said, checked_plan,
    could_not_start, has_ended, look_at, stop, take_turns,
};
use workbench_domain::time::{iso_time, now_millis};

use super::runs::{Asked, run_with_client};
use super::{pretty, write_whole};
use crate::records::text;
use crate::{CoreError, Kernel, locked};

/// The queue's file in the app's data folder.
const FILE: &str = "run-queue.json";
/// How often the queue looks at its runs when nothing says they changed: for the time limits.
const LOOK: Duration = Duration::from_secs(2);
/// How many batches that have ended are kept for each project.
const ENDED_KEPT: usize = 30;

/// The queue as this runtime holds it.
#[derive(Debug, Default)]
pub(super) struct Queue {
    /// Every project's batches, once read from disk.
    held: AsyncMutex<Option<Held>>,
    /// The jobs whose runs are being started now, by id: a start takes as long as copying the data does.
    starting: Mutex<HashSet<String>>,
    /// How long the runs that are going here have worked.
    worked: Mutex<Worked>,
    /// Rung when there is something to look at.
    bell: Notify,
}

impl Queue {
    /// Has the queue looked at now, as something it does not see for itself has changed.
    pub(super) fn look(&self) {
        self.bell.notify_one();
    }
}

/// What the queue's file holds.
#[derive(Debug, Default)]
struct Held {
    /// In the order they were queued.
    batches: Vec<Batch>,
    /// What this version of the app cannot read, as another version may have written it. It is kept as it is.
    unread: Vec<Value>,
}

/// The name a job's next run is started by, however often that is tried.
fn client_of(job: &Job) -> String {
    format!("queue-{}-{}", job.id, job.runs.len() + 1)
}

/// A batch as clients see it: how it stands, in a word and in a sentence, beside what it holds.
fn shown(batch: &Batch) -> Value {
    let mut view = json!(batch);
    view["standing"] = json!(batch.standing());
    view["said"] = json!(batch_said(batch));
    view
}

/// A version the queue can run, or why it cannot.
fn runnable(version: &Value) -> Result<(), CoreError> {
    if version["imported"] == true || version["archived"] == true {
        return Err(CoreError::new(
            409,
            "Imported versions describe past results. Set a command and freeze a new version to execute it.",
        ));
    }
    Ok(())
}

impl Kernel {
    /// The queue, read from disk the first time.
    async fn queue_held(&self) -> MappedMutexGuard<'_, Held> {
        let mut held = self.research.queue.held.lock().await;
        if held.is_none() {
            *held = Some(self.queue_read().await);
        }
        MutexGuard::map(held, |held| held.get_or_insert_default())
    }

    /// The queue as it is on disk.
    async fn queue_read(&self) -> Held {
        let file = self.store.root().join(FILE);
        let Ok(bytes) = tokio::fs::read(&file).await else {
            return Held::default();
        };
        let saved: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        let Some(entries) = saved["batches"].as_array() else {
            // Not lost: the next save would write over it.
            let aside = file.with_extension("json.unreadable");
            let _ = tokio::fs::rename(&file, &aside).await;
            let said = format!(
                "The queue could not be read, and was set aside as {}",
                aside.display()
            );
            crate::log("runtime", "warning", &said);
            return Held::default();
        };
        let mut held = Held::default();
        for entry in entries {
            match serde_json::from_value(entry.clone()) {
                Ok(batch) => held.batches.push(batch),
                Err(_) => held.unread.push(entry.clone()),
            }
        }
        held
    }

    /// Keeps the queue on disk, letting go of the oldest that ended, and tells whoever shows it.
    async fn queue_save(&self, held: &mut Held) -> Result<(), CoreError> {
        let mut ended = std::collections::HashMap::new();
        for batch in held.batches.iter().filter(|batch| !batch.is_going()) {
            *ended.entry(batch.project_id.clone()).or_insert(0) += 1;
        }
        held.batches.retain(|batch| {
            let Some(count) = ended
                .get_mut(&batch.project_id)
                .filter(|count| !batch.is_going() && **count > ENDED_KEPT)
            else {
                return true;
            };
            *count -= 1;
            false
        });
        let mut entries = held.unread.clone();
        entries.extend(held.batches.iter().map(|batch| json!(batch)));
        let saved = json!({ "schemaVersion": 1, "batches": entries });
        write_whole(&self.store.root().join(FILE), &pretty(&saved)?).await?;
        self.collection_changed("queue");
        Ok(())
    }

    /// Saves the queue where nobody waits for the answer. What could not be saved is with the next change.
    async fn queue_kept(&self, held: &mut Held) {
        if let Err(error) = self.queue_save(held).await {
            let said = format!("The queue could not be saved: {error}");
            crate::log("runtime", "warning", &said);
        }
    }

    /// Works the queue for as long as the runtime runs.
    pub(super) fn keep_queue(self: &Arc<Self>) {
        let kernel = Arc::clone(self);
        tokio::spawn(async move {
            let mut changes = kernel.research_changes();
            kernel.tell_of_ended().await;
            loop {
                changes.borrow_and_update();
                let going = kernel.queue_step().await;
                tokio::select! {
                    () = kernel.research.queue.bell.notified() => {}
                    changed = changes.changed() => if changed.is_err() { return; },
                    () = tokio::time::sleep(LOOK), if going => {}
                }
                if kernel.research.ending.load(Ordering::SeqCst) {
                    return;
                }
            }
        });
    }

    /// How a job's run stands. Nothing when that cannot be read just now, as when its disk is not connected.
    async fn queue_look(&self, project: &str, run: &str) -> Option<Value> {
        match self.research_run(project, run).await {
            Ok(found) => Some(found),
            // Its program is there whatever became of its record, with the device it uses and the limit it has.
            Err(_) if locked(&self.research.active).contains_key(run) => {
                Some(json!({ "status": "running" }))
            }
            // Its project was removed, or its record: nothing will say how it went.
            Err(error) if self.run_is_gone(project, run).await => {
                Some(json!({ "status": "gone", "error": error.message }))
            }
            Err(_) => None,
        }
    }

    /// Looks at every running job once, ends what went past its time, starts what is next, and says whether anything is
    /// left to do. The queue is not held while runs are read, stopped or started.
    async fn queue_step(self: &Arc<Self>) -> bool {
        let running: Vec<(String, String, String, String)> = {
            let held = self.queue_held().await;
            let batches = held.batches.iter().filter(|batch| batch.is_going());
            batches
                .flat_map(|batch| {
                    batch
                        .jobs
                        .iter()
                        .filter(|job| job.status == JobStatus::Running && !job.starting)
                        .filter_map(|job| {
                            Some((
                                batch.project_id.clone(),
                                batch.id.clone(),
                                job.id.clone(),
                                job.runs.last()?.clone(),
                            ))
                        })
                })
                .collect()
        };
        let mut seen = Vec::new();
        for (project, batch, job, run) in running {
            if let Some(found) = self.queue_look(&project, &run).await {
                let now = now_millis();
                let worked = locked(&self.research.queue.worked).look(&run, &found, now);
                seen.push((batch, job, run, found, worked));
            }
        }
        let looked: Vec<&str> = seen.iter().map(|(_, _, run, ..)| run.as_str()).collect();
        locked(&self.research.queue.worked).keep(&looked);

        let mut over_time = Vec::new();
        let mut start = Vec::new();
        let mut over = Vec::new();
        let going = {
            let mut held = self.queue_held().await;
            let before = held.batches.clone();
            for (batch, job, run, found, worked) in &seen {
                let mut batches = held.batches.iter_mut();
                let Some(batch) = batches.find(|known| known.id == *batch) else {
                    continue;
                };
                let at = batch.jobs.iter().position(|known| {
                    known.id == *job
                        && known.status == JobStatus::Running
                        && !known.starting
                        && known.runs.last() == Some(run)
                });
                if let Some(at) = at
                    && look_at(batch, at, found, *worked) == Need::Stop
                {
                    over_time.push((batch.project_id.clone(), run.clone()));
                }
            }
            for batch in held.batches.iter_mut().filter(|batch| has_ended(batch)) {
                batch.ended_at = Some(iso_time(now_millis()));
                batch.untold = true;
                over.push(batch.clone());
            }
            let queued: HashSet<&String> = held
                .batches
                .iter()
                .flat_map(|batch| &batch.jobs)
                .filter_map(|job| job.runs.last())
                .collect();
            // One that is being started will need the computer as soon as its data is there.
            let mut others: HashSet<String> = locked(&self.research.active)
                .iter()
                .filter(|(_, run)| !run.over)
                .map(|(id, _)| id.clone())
                .collect();
            others.extend(locked(&self.research.starting).keys().cloned());
            let here = others.iter().filter(|run| !queued.contains(run)).count()
                + self.research.preparing.load(Ordering::SeqCst);
            take_turns(&mut held.batches, here);
            start.extend(self.to_start(&held.batches));
            if held.batches != before {
                self.queue_kept(&mut held).await;
            }
            held.batches.iter().any(Batch::is_going)
        };
        for (project, run) in over_time {
            self.stop_anyway(&project, &run).await;
        }
        for (batch, job) in start {
            let kernel = Arc::clone(self);
            tokio::spawn(async move { kernel.start_job(&batch, &job).await });
        }
        for batch in over {
            self.batch_ended(&batch).await;
        }
        going
    }

    /// The jobs whose next run is to be started and is not being started already.
    fn to_start(&self, batches: &[Batch]) -> Vec<(Batch, Job)> {
        let mut starting = locked(&self.research.queue.starting);
        let mut found = Vec::new();
        for batch in batches {
            for job in batch.jobs.iter().filter(|job| job.starting) {
                if starting.insert(job.id.clone()) {
                    found.push((batch.clone(), job.clone()));
                }
            }
        }
        found
    }

    /// Starts a job's next run, once however often it is tried: the run is found again by the name its start goes by.
    async fn start_job(self: &Arc<Self>, batch: &Batch, job: &Job) {
        let started = self.job_run(batch, job, &client_of(job)).await;
        if started.is_err() && self.research.ending.load(Ordering::SeqCst) {
            // The app is closing, which is no failure of the job's: it is started again, by the same name, when it opens.
            return;
        }
        let mut late = None;
        {
            let mut held = self.queue_held().await;
            let place = held.batches.iter_mut().find_map(|known| {
                let at = known.jobs.iter().position(|item| item.id == job.id)?;
                Some((known, at))
            });
            match (place, started) {
                (Some((batch, at)), Ok(run)) if batch.jobs[at].starting => {
                    let run = text(&run, "id").to_owned();
                    let job = &mut batch.jobs[at];
                    job.runs.push(run.clone());
                    job.starting = false;
                    job.resumes = None;
                    // Stopped while it was being started: it ends as its run does.
                    late = batch.stopped.then_some(run);
                }
                // Its batch was forgotten meanwhile.
                (_, Ok(run)) => late = Some(text(&run, "id").to_owned()),
                (Some((batch, at)), Err(error)) if batch.jobs[at].starting => {
                    could_not_start(batch, at, &error.message);
                }
                (_, Err(_)) => {}
            }
            self.queue_kept(&mut held).await;
            locked(&self.research.queue.starting).remove(&job.id);
        }
        if let Some(run) = late {
            self.stop_anyway(&batch.project_id, &run).await;
        }
        self.research.queue.bell.notify_one();
    }

    /// The run a job starts: of its version, or taking over from the run it had.
    async fn job_run(
        self: &Arc<Self>,
        batch: &Batch,
        job: &Job,
        client: &str,
    ) -> Result<Value, CoreError> {
        let project = &batch.project_id;
        let asked = Asked {
            by: batch.by.clone(),
            batch: Some(batch.id.clone()),
            device: job.slot.and_then(|slot| batch.devices.get(slot).cloned()),
            // The chat hears of the batch.
            heard_by: None,
        };
        let thread = batch.thread_id.as_deref();
        if batch.place.kind == PlaceKind::Local {
            // A chat whose own copy of the project is gone leaves the project itself to run from.
            let thread =
                thread.filter(|thread| self.research_source(project, Some(thread)).is_ok());
            let (run, _) = match &job.resumes {
                Some(run) => {
                    self.resume_run_as(project, run, client, None, None, thread, asked)
                        .await?
                }
                None => {
                    self.start_run_as(project, &job.version_id, client, thread, asked)
                        .await?
                }
            };
            return Ok(run);
        }
        let configured = self.research_remote(project, None).await?;
        // Its worker may have been named anew meanwhile, as after an update of the app.
        let queued = batch.place.target.clone().unwrap_or(Value::Null);
        let same = |field: &str| queued[field] == configured["target"][field];
        if !queued.is_object() || !same("host") || !same("workdir") {
            return Err(CoreError::new(
                409,
                "The project's remote host is no longer the one this was queued for.",
            ));
        }
        let request = json!({
            "versionId": job.version_id,
            "clientId": client,
            "timeoutSeconds": batch.minutes * 60,
            "slurm": batch.place.allocation,
        });
        self.remote_start_as(project, &request, thread, asked).await
    }

    /// The chat that queued a batch was shown how it ended, before that was told.
    pub(super) async fn queue_was_shown(&self, batch: &str) {
        let mut held = self.queue_held().await;
        let known = held.batches.iter_mut().find(|known| known.id == batch);
        if let Some(known) = known.filter(|known| known.untold && !known.quiet) {
            known.quiet = true;
            self.queue_kept(&mut held).await;
        }
    }

    /// Whether a batch still wants its jobs run: it is there and was not stopped.
    pub(super) async fn queue_wants(&self, batch: &str) -> bool {
        let held = self.queue_held().await;
        let mut batches = held.batches.iter();
        batches.any(|known| known.id == batch && !known.stopped)
    }

    /// Tells those who wait for them of the batches that ended just before the app did.
    async fn tell_of_ended(self: &Arc<Self>) {
        let ended: Vec<Batch> = {
            let held = self.queue_held().await;
            let untold = held.batches.iter().filter(|batch| batch.untold);
            untold.cloned().collect()
        };
        for batch in ended {
            self.batch_ended(&batch).await;
        }
    }

    /// What follows once a batch has ended: a note of it in the project, notice to the person, and word to the chat that
    /// queued it.
    async fn batch_ended(self: &Arc<Self>, batch: &Batch) {
        let runs: Vec<Value> = batch
            .jobs
            .iter()
            .filter_map(|job| Some(json!([job.runs.last()?, job.status])))
            .collect();
        let version = batch.jobs.first().map_or("", |job| job.version_id.as_str());
        let body = json!({
            "mode": batch.place.kind,
            "title": batch.title,
            "minutes": batch.minutes,
            "parallel": batch.parallel,
            "allocation": batch.place.allocation,
            "jobs": batch.jobs.iter().map(|job| json!({ "version": job.version_id, "label": job.label, "status": job.status, "runs": job.runs, "reason": job.reason })).collect::<Vec<_>>(),
            "runs": &runs,
        });
        let note = json!({ "schema": "research-note/1", "type": "batch", "subject": version, "version": version, "body": body.to_string() });
        let _ = self
            .research_create(
                &batch.project_id,
                "studio",
                &json!({ "kind": "plan", "title": batch.title, "content": note.to_string() }),
            )
            .await;
        let about = json!({ "projectId": batch.project_id, "batchId": batch.id, "said": batch_said(batch) });
        self.notice("queue_ended", batch.standing(), &batch.title, about)
            .await;
        // The chat may have been handed on meanwhile, or been shown the end already.
        let hears = {
            let held = self.queue_held().await;
            let now = held.batches.iter().find(|known| known.id == batch.id);
            now.filter(|now| !now.quiet)
                .and_then(|now| now.thread_id.clone())
        };
        if let Some(thread) = hears {
            self.report_batch(&thread, batch, runs).await;
        }
        // Until now the chat was seen to wait for it.
        let mut held = self.queue_held().await;
        if let Some(known) = held.batches.iter_mut().find(|known| known.id == batch.id) {
            known.untold = false;
            self.queue_kept(&mut held).await;
        }
        drop(held);
        self.report_soon();
    }

    /// A project's batches, the newest last.
    pub async fn research_queue(&self, project: &str) -> Result<Value, CoreError> {
        self.workdir(project)?;
        let held = self.queue_held().await;
        let items: Vec<Value> = held
            .batches
            .iter()
            .filter(|batch| batch.project_id == project)
            .map(shown)
            .collect();
        Ok(json!({ "items": items }))
    }

    /// The batches of every project that still have something to do.
    pub(crate) async fn queue_going(&self) -> Vec<Value> {
        let held = self.queue_held().await;
        held.batches
            .iter()
            .filter(|batch| batch.is_going())
            .map(shown)
            .collect()
    }

    /// Whether a job that is still to end is of one of these versions.
    pub(super) async fn queue_holds(&self, versions: &[&str]) -> bool {
        let held = self.queue_held().await;
        let going = held.batches.iter().filter(|batch| batch.is_going());
        going.flat_map(|batch| &batch.jobs).any(|job| {
            matches!(job.status, JobStatus::Waiting | JobStatus::Running)
                && versions.contains(&job.version_id.as_str())
        })
    }

    /// The names of the batches this chat queued whose end it is still to hear of. One that waits for a host that
    /// is gone is none: nobody can say when that will be.
    pub(super) async fn queue_of(&self, chat: &str) -> Vec<String> {
        let mut theirs: Vec<Batch> = {
            let held = self.queue_held().await;
            let mine = held.batches.iter().filter(|batch| {
                (batch.is_going() || batch.untold)
                    && !batch.quiet
                    && batch.thread_id.as_deref() == Some(chat)
            });
            mine.cloned().collect()
        };
        let mut kept = Vec::new();
        for batch in theirs.drain(..) {
            let going = batch.jobs.iter();
            let going: Vec<_> = going
                .filter(|job| job.status == JobStatus::Running)
                .collect();
            let mut lost = batch.is_going() && (batch.stopped || !going.is_empty());
            for job in going {
                let run = match job.runs.last().filter(|_| !job.starting) {
                    Some(run) => self.research_run(&batch.project_id, run).await.ok(),
                    None => None,
                };
                lost &= run.is_some_and(|run| super::task_reports::is_lost(&run));
            }
            if !lost {
                kept.push(batch);
            }
        }
        let theirs = kept.iter();
        theirs.map(|batch| batch.title.clone()).collect()
    }

    /// How many jobs wait for their turn, or none when the queue is being changed just now.
    pub(crate) fn queue_waiting(&self) -> usize {
        self.research.queue.held.try_lock().map_or(0, |held| {
            held.iter()
                .flat_map(|held| &held.batches)
                .filter(|batch| batch.is_going() && !batch.paused)
                .flat_map(|batch| &batch.jobs)
                .filter(|job| job.status == JobStatus::Waiting)
                .count()
        })
    }

    /// The experiment runs that are going, here and on hosts, each with its project.
    pub(crate) async fn research_going(&self) -> Vec<(String, String)> {
        let mut going: Vec<(String, String)> = locked(&self.research.active)
            .iter()
            .map(|(id, run)| (run.project.clone(), id.clone()))
            .collect();
        going.extend(self.remote_going().await);
        going
    }

    /// Queues versions to run, or one version with each of several seeds. `thread` is the chat that asks, whose copy of the
    /// project they start from. Nothing is frozen from the project here: what runs is what the versions hold.
    pub async fn research_queue_add(
        self: &Arc<Self>,
        project: &str,
        request: &Value,
        thread: Option<&str>,
        by: Option<&str>,
    ) -> Result<Value, CoreError> {
        let refused = |message: String| CoreError::new(400, message);
        let plan = checked_plan(request).map_err(refused)?;
        let mut named: Vec<&str> = request["versions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        named.extend(request["version"].as_str());
        named.retain(|id| !id.is_empty());
        if named.is_empty() {
            return Err(refused("Name the version to run.".to_owned()));
        }
        if named.len() > MOST_JOBS {
            return Err(refused(format!("A batch holds {MOST_JOBS} jobs at most.")));
        }
        if !plan.seeds.is_empty() && named.len() != 1 {
            return Err(refused("Seeds are for one version at a time.".to_owned()));
        }
        let mut versions = Vec::new();
        for id in &named {
            let version = self.research_record(project, "versions", id).await?;
            runnable(&version)?;
            versions.push(version);
        }
        let place = self.queue_place(project, request).await?;
        if place.kind != PlaceKind::Local && !plan.devices.is_empty() {
            return Err(refused(
                "GPUs are named for jobs on this computer. On the host, its own settings or Slurm give each job one."
                    .to_owned(),
            ));
        }
        let first = &versions[0];
        let mut titles = Vec::with_capacity(versions.len());
        for version in &versions {
            let experiment = text(version, "experimentId");
            titles.push(self.version_title(project, experiment, version).await);
        }
        let called = titles[0].clone();
        // The interface knows these forms, to say them in its own language.
        let (jobs, usual) = if plan.seeds.is_empty() {
            let title = if versions.len() == 1 {
                called
            } else {
                format!("{} versions", versions.len())
            };
            let ids = versions
                .iter()
                .map(|version| text(version, "id").to_owned());
            (ids.zip(titles).collect::<Vec<_>>(), title)
        } else {
            let made = self.seed_versions(project, first, &plan.seeds).await?;
            let labels = made
                .iter()
                .zip(&plan.seeds)
                .map(|(version, seed)| (text(version, "id").to_owned(), format!("seed {seed}")));
            let title = format!("{called}, {} seeds", plan.seeds.len());
            (labels.collect(), title)
        };
        let title = Some(text(request, "title").trim())
            .filter(|title| !title.is_empty())
            .map_or(usual, |title| title.chars().take(120).collect());
        let batch = Batch {
            id: new_id("batch")?,
            project_id: project.to_owned(),
            title,
            created_at: iso_time(now_millis()),
            by: by.map(str::to_owned),
            thread_id: thread.map(str::to_owned),
            place,
            minutes: plan.minutes,
            parallel: plan.parallel,
            devices: plan.devices,
            retry: plan.retry,
            keep_going: plan.keep_going,
            paused: false,
            stopped: false,
            quiet: false,
            ended_at: None,
            untold: false,
            jobs: jobs
                .into_iter()
                .map(|(version, label)| Ok(Job::waiting(new_id("job")?, version, label)))
                .collect::<std::io::Result<_>>()?,
        };
        let view = shown(&batch);
        {
            let mut held = self.queue_held().await;
            let id = batch.id.clone();
            held.batches.push(batch);
            if let Err(error) = self.queue_save(&mut held).await {
                // Whoever asked is told that it was not queued, so it must not run.
                held.batches.retain(|known| known.id != id);
                return Err(error);
            }
        }
        self.research.queue.bell.notify_one();
        Ok(view)
    }

    /// Where a request sends its jobs. A host is the project's own as it is configured now, which has to be the one the
    /// person looked at when the request says which that was.
    async fn queue_place(&self, project: &str, request: &Value) -> Result<Place, CoreError> {
        let kind = match request["place"].as_str().unwrap_or("local") {
            "local" => PlaceKind::Local,
            "ssh" => PlaceKind::Ssh,
            "slurm" => PlaceKind::Slurm,
            _ => {
                return Err(CoreError::new(
                    400,
                    "Jobs run in place \"local\", \"ssh\" or \"slurm\".",
                ));
            }
        };
        if kind == PlaceKind::Local {
            return Ok(Place {
                kind,
                target: None,
                allocation: None,
            });
        }
        let target = self.research_remote(project, None).await?["target"].clone();
        if !target.is_object() {
            return Err(CoreError::new(
                409,
                "The project has no remote host. The person sets one in Environment.",
            ));
        }
        if request["target"].is_object() && request["target"] != target {
            return Err(CoreError::new(
                409,
                "The remote host is no longer the one you looked at. Look again before queueing.",
            ));
        }
        let allocation = (kind == PlaceKind::Slurm).then(|| request["slurm"].clone());
        if let Some(allocation) = &allocation {
            let minutes = request["minutes"].as_u64().unwrap_or(60);
            super::remote::allocation(allocation, minutes * 60)?;
        }
        Ok(Place {
            kind,
            target: Some(target),
            allocation,
        })
    }

    /// Gives a chat's batches to another chat, or to none: it hears how they end, and their jobs start from its folder.
    pub(super) async fn queue_hand_over(&self, from: &str, to: Option<&str>) {
        let mut held = self.queue_held().await;
        let mut moved = false;
        for batch in &mut held.batches {
            if batch.thread_id.as_deref() == Some(from) {
                batch.thread_id = to.map(str::to_owned);
                moved = true;
            }
        }
        if moved {
            self.queue_kept(&mut held).await;
        }
    }

    /// Lets go of a project's batches, as the project is being removed.
    pub(super) async fn queue_forget_project(&self, project: &str) {
        let mut held = self.queue_held().await;
        if held.batches.iter().any(|batch| batch.project_id == project) {
            held.batches.retain(|batch| batch.project_id != project);
            self.queue_kept(&mut held).await;
        }
    }

    /// Pauses a batch (nothing more is started), lets it go on, stops it with what it has running, or forgets one that has
    /// ended, or that was stopped and whose last job cannot come to an end, as on a host that is gone. `thread` is the chat
    /// that asks, which then knows of the stop.
    pub async fn research_queue_change(
        self: &Arc<Self>,
        project: &str,
        id: &str,
        action: &str,
        thread: Option<&str>,
    ) -> Result<Value, CoreError> {
        self.workdir(project)?;
        let mut ending = Vec::new();
        let mut starting = Vec::new();
        let (view, saved) = {
            let mut held = self.queue_held().await;
            let at = held
                .batches
                .iter()
                .position(|batch| batch.id == id && batch.project_id == project)
                .ok_or_else(|| CoreError::new(404, "No such batch in the queue"))?;
            let batch = &mut held.batches[at];
            match action {
                "pause" | "continue" if !batch.is_going() => {
                    return Err(CoreError::new(409, "This batch has ended."));
                }
                "pause" => batch.paused = true,
                "continue" => batch.paused = false,
                "stop" => {
                    stop(batch);
                    batch.quiet = thread.is_some() && batch.thread_id.as_deref() == thread;
                    let running = batch
                        .jobs
                        .iter()
                        .filter(|job| job.status == JobStatus::Running);
                    for job in running {
                        if job.starting {
                            starting.push(client_of(job));
                        } else {
                            ending.extend(job.runs.last().cloned());
                        }
                    }
                }
                "forget" if batch.is_going() && !batch.stopped => {
                    return Err(CoreError::new(409, "Stop this batch first."));
                }
                "forget" => {}
                _ => {
                    return Err(CoreError::new(
                        400,
                        "A batch can be paused, continued, stopped or forgotten.",
                    ));
                }
            }
            let view = shown(batch);
            if action == "forget" {
                held.batches.remove(at);
            }
            (view, self.queue_save(&mut held).await)
        };
        // One whose run is being made is told at once, and not when its data has been copied.
        if !starting.is_empty()
            && let Ok(records) = self.records_folder(project).await
        {
            for client in starting {
                if let Ok(Some(run)) = run_with_client(&records, &client).await {
                    ending.push(text(&run, "id").to_owned());
                }
            }
        }
        for run in ending {
            self.stop_anyway(project, &run).await;
        }
        self.research.queue.bell.notify_one();
        if action == "forget" {
            // A chat may have waited for nothing else.
            self.report_soon();
        }
        saved?;
        Ok(view)
    }
}
