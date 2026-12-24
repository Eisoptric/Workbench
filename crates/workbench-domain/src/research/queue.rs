//! The queue of experiment runs: what a request for one may ask, which job goes next, and what becomes of a job once its
//! run has ended. Only rules here; `workbench-core/src/research/queue.rs` keeps the queue and starts the runs.
use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::run_is_active;
use crate::time::parse_iso;

/// The most jobs one batch may hold.
pub const MOST_JOBS: usize = 64;
/// The most of a batch's jobs that go at once.
pub const MOST_AT_ONCE: usize = 16;
/// The longest a job may take: a week.
pub const LONGEST_MINUTES: u64 = 10_080;
/// How many runs one job may use up: its first, and the ones that take over when the app was closed. That says nothing of
/// the job, unless it is the job that takes the computer down with it each time.
const MOST_RUNS: usize = 20;

/// Where a batch's runs go.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub kind: PlaceKind,
    /// The host and folder the person or the assistant queued it for. A job does not go to another.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub target: Option<Value>,
    /// What each Slurm job asks for.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub allocation: Option<Value>,
}

/// This computer, the project's SSH host, or that host's Slurm.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaceKind {
    Local,
    Ssh,
    Slurm,
}

impl Place {
    /// What batches share when they would use the same machines: they take turns there.
    fn lane(&self) -> String {
        match (&self.target, self.kind) {
            (_, PlaceKind::Local) | (None, _) => "local".to_owned(),
            (Some(target), kind) => format!("{kind:?} {}", target["host"].as_str().unwrap_or("")),
        }
    }
}

/// How a job stands.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Waiting,
    /// Its run is being started or is going.
    Running,
    Completed,
    Failed,
    Stopped,
    /// It never ran: a job before it did not complete, or the queue was stopped.
    Skipped,
}

/// One version to run.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub version_id: String,
    /// What tells it apart in its batch, such as "seed 11".
    pub label: String,
    pub status: JobStatus,
    /// Its runs, the last one the one that counts.
    #[serde(default)]
    pub runs: Vec<String>,
    /// The run its next one takes over from.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub resumes: Option<String>,
    /// Whether its program starts over each time and does not skip the samples it is given, as one of its runs has shown.
    #[serde(default)]
    pub afresh: bool,
    /// Whether its next run is still to be started.
    #[serde(default)]
    pub starting: bool,
    /// Its place among the jobs going at once, which decides its GPU.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub slot: Option<usize>,
    /// Whether it was stopped for going past its time.
    #[serde(default)]
    pub over_time: bool,
    /// Why it did not complete.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub reason: Option<String>,
}

impl Job {
    /// A job that waits for its turn.
    pub fn waiting(id: String, version_id: String, label: String) -> Self {
        Self {
            id,
            version_id,
            label,
            status: JobStatus::Waiting,
            runs: Vec::new(),
            resumes: None,
            afresh: false,
            starting: false,
            slot: None,
            over_time: false,
            reason: None,
        }
    }
}

/// Jobs queued together, with what applies to each.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub created_at: String,
    /// "assistant" when the assistant queued it.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub by: Option<String>,
    /// The chat that queued it, whose folder its runs start from and which hears how it ended.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub thread_id: Option<String>,
    pub place: Place,
    /// The longest each job may take.
    pub minutes: u64,
    /// How many go at once.
    pub parallel: usize,
    /// The GPUs of this computer the jobs take turns on, one each, as CUDA_VISIBLE_DEVICES names them.
    #[serde(default)]
    pub devices: Vec<String>,
    /// Whether a job that failed before it wrote a sample is tried once more.
    #[serde(default)]
    pub retry: bool,
    /// Whether the rest go on when one does not complete.
    #[serde(default)]
    pub keep_going: bool,
    /// Whether nothing more is started for now.
    #[serde(default)]
    pub paused: bool,
    /// Whether it was stopped: nothing of it is started, or taken up again, any more.
    #[serde(default)]
    pub stopped: bool,
    /// Whether the chat that queued it stopped it too, and so need not hear how it ended.
    #[serde(default)]
    pub quiet: bool,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub ended_at: Option<String>,
    /// Whether its end is still to be told to those who wait for it.
    #[serde(skip_serializing_if = "std::ops::Not::not", default)]
    pub untold: bool,
    pub jobs: Vec<Job>,
}

impl Batch {
    /// Whether it still has something to do.
    pub fn is_going(&self) -> bool {
        self.ended_at.is_none()
    }

    fn count(&self, status: JobStatus) -> usize {
        self.jobs.iter().filter(|job| job.status == status).count()
    }

    /// How it stands, in a word: `going`, `paused`, `completed` or, when a job did not complete, `incomplete`.
    pub fn standing(&self) -> &'static str {
        if self.is_going() {
            if self.paused { "paused" } else { "going" }
        } else if self.count(JobStatus::Completed) == self.jobs.len() {
            "completed"
        } else {
            "incomplete"
        }
    }
}

/// What a request for a batch asks, once it is found to make sense.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    pub seeds: Vec<u32>,
    pub minutes: u64,
    pub parallel: usize,
    pub devices: Vec<String>,
    pub retry: bool,
    pub keep_going: bool,
}

/// Reads a request for a batch, or says what is wrong with it.
pub fn checked_plan(request: &Value) -> Result<Plan, String> {
    let mut seeds = Vec::new();
    for seed in request["seeds"].as_array().into_iter().flatten() {
        let seed = seed
            .as_u64()
            .and_then(|seed| u32::try_from(seed).ok())
            .ok_or("A seed is a whole number from 0 to 4294967295.")?;
        if seeds.contains(&seed) {
            return Err(format!("The seed {seed} is there twice."));
        }
        seeds.push(seed);
    }
    if seeds.len() > MOST_JOBS {
        return Err(format!("A batch holds {MOST_JOBS} jobs at most."));
    }
    let minutes = match &request["minutes"] {
        Value::Null => 60,
        given => given
            .as_u64()
            .filter(|minutes| (1..=LONGEST_MINUTES).contains(minutes))
            .ok_or("A job's limit is from 1 minute to 7 days (10080).")?,
    };
    let devices: Vec<String> = request["devices"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|device| {
            let device = device
                .as_str()
                .map_or_else(|| device.to_string(), str::to_owned);
            let plain = !device.is_empty()
                && device.len() <= 64
                && device.chars().all(|character| {
                    character.is_ascii_alphanumeric() || "-/:".contains(character)
                });
            plain
                .then_some(device)
                .ok_or("A GPU is a number, or the name nvidia-smi gives it.")
        })
        .collect::<Result<_, _>>()?;
    if devices.iter().collect::<HashSet<_>>().len() != devices.len() {
        return Err("A GPU is named twice.".to_owned());
    }
    let parallel = match &request["parallel"] {
        Value::Null => devices.len().max(1),
        given => given
            .as_u64()
            .and_then(|count| usize::try_from(count).ok())
            .filter(|count| (1..=MOST_AT_ONCE).contains(count))
            .ok_or_else(|| format!("From 1 to {MOST_AT_ONCE} jobs go at once."))?,
    };
    if !devices.is_empty() && parallel > devices.len() {
        return Err(format!(
            "{parallel} jobs at once need as many GPUs, and {} are named. Name one for each, or none to leave the choice to the program.",
            devices.len()
        ));
    }
    Ok(Plan {
        seeds,
        minutes,
        parallel,
        devices,
        retry: request["retry"] == true,
        keep_going: request["keepGoing"] == true,
    })
}

/// Marks the jobs whose turn it is as running, to be started. Batches for the same machine take turns in the order they
/// were queued, and one that is paused lets the next go. One whose turn it is waits until the others have nothing running
/// there. `here` is how many other runs this computer has going, each of which takes the place of a job.
pub fn take_turns(batches: &mut [Batch], here: usize) {
    let at_work: Vec<(String, String)> = batches
        .iter()
        .filter(|batch| batch.is_going() && batch.count(JobStatus::Running) > 0)
        .map(|batch| (batch.place.lane(), batch.id.clone()))
        .collect();
    let mut taken = HashSet::new();
    for batch in batches.iter_mut().filter(|batch| batch.is_going()) {
        let lane = batch.place.lane();
        if batch.paused || batch.stopped || !taken.insert(lane.clone()) {
            continue;
        }
        if at_work
            .iter()
            .any(|(theirs, id)| *theirs == lane && *id != batch.id)
        {
            continue;
        }
        let running = batch.count(JobStatus::Running);
        let others = if batch.place.kind == PlaceKind::Local {
            here
        } else {
            0
        };
        let mut free: Vec<usize> = (0..batch.parallel)
            .filter(|slot| {
                !batch
                    .jobs
                    .iter()
                    .any(|job| job.status == JobStatus::Running && job.slot == Some(*slot))
            })
            .collect();
        free.truncate(batch.parallel.saturating_sub(running + others));
        let mut free = free.into_iter();
        for job in &mut batch.jobs {
            if job.status != JobStatus::Waiting {
                continue;
            }
            let Some(slot) = free.next() else { break };
            job.status = JobStatus::Running;
            job.starting = true;
            job.slot = Some(slot);
        }
    }
}

/// What a running job needs next, from its run as it stands.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Need {
    Nothing,
    /// Its run went past the limit and is to be stopped.
    Stop,
}

/// The longest time between two looks at a run that counts as work. They are seconds apart, so what is longer is time the
/// computer slept.
const LONGEST_GAP: i64 = 15_000;

/// How long each run that is going has worked, as the looks at it add up: without the time it was paused, or the computer
/// slept.
#[derive(Debug, Default)]
pub struct Worked {
    /// By run: when it was looked at last, and how much work there was by then, both in milliseconds.
    runs: HashMap<String, (i64, i64)>,
}

impl Worked {
    /// Notes a look at a run and says how long it has worked, in milliseconds.
    pub fn look(&mut self, id: &str, run: &Value, now: i64) -> i64 {
        let started = run["startedAt"].as_str().and_then(parse_iso);
        let (last, worked) = self
            .runs
            .entry(id.to_owned())
            .or_insert((started.unwrap_or(now), 0));
        if started.is_some() && run["status"] != "paused" {
            *worked += (now - *last).clamp(0, LONGEST_GAP);
        }
        *last = now;
        *worked
    }

    /// Lets go of every run but these.
    pub fn keep(&mut self, going: &[&str]) {
        self.runs.retain(|id, _| going.contains(&id.as_str()));
    }
}

/// Brings a running job up to date with its run: still going, done, to be tried again, or not completed and why. `worked` is
/// how long the run has worked, in milliseconds. A job that does not complete ends the batch unless it was asked to go on.
pub fn look_at(batch: &mut Batch, at: usize, run: &Value, worked: i64) -> Need {
    let local = batch.place.kind == PlaceKind::Local;
    let (minutes, retry, over) = (batch.minutes, batch.retry, batch.stopped);
    let status = run["status"].as_str().unwrap_or_default();
    let job = &mut batch.jobs[at];
    if run_is_active(status) {
        // A host keeps the limit of its own jobs, so it holds with this app closed.
        if local && worked > i64::try_from(minutes).unwrap_or(i64::MAX) * 60_000 {
            job.over_time = true;
            // Asked again until it is heard: the first time may not have reached the record.
            if status != "stopping" {
                return Need::Stop;
            }
        }
        return Need::Nothing;
    }
    let changed = run["inputsChanged"]
        .as_array()
        .is_some_and(|inputs| !inputs.is_empty());
    let mut ended = |status: JobStatus, reason: Option<String>| {
        job.status = status;
        job.reason = reason;
        job.slot = None;
    };
    match status {
        "completed" if run["sealIntact"] == false => ended(
            JobStatus::Failed,
            Some("Its samples changed after it ended.".to_owned()),
        ),
        "completed" if changed => ended(
            JobStatus::Failed,
            Some("Its inputs changed while it ran.".to_owned()),
        ),
        "completed" => ended(JobStatus::Completed, None),
        "stopped" | "interrupted" if job.over_time || run["remoteStatus"] == "timed_out" => ended(
            JobStatus::Failed,
            Some(format!("It was stopped at its limit of {minutes} minutes.")),
        ),
        "interrupted" if over => ended(JobStatus::Stopped, Some("It was stopped.".to_owned())),
        // The app was closed: the job goes on from the samples and the checkpoint it has, or starts over when its program
        // does so anyway.
        "interrupted" if local && job.runs.len() < MOST_RUNS => {
            job.resumes = job.runs.last().cloned().filter(|_| !job.afresh);
            job.starting = true;
        }
        // It was handed the samples of the run before and wrote them again, so they are there twice. Nobody asked it to go
        // on from them but the queue: it is run once more from the start.
        "protocol_error"
            if local
                && !over
                && !job.afresh
                && run["carried"]["samples"].as_u64().unwrap_or(0) > 0
                && job.runs.len() < MOST_RUNS =>
        {
            job.afresh = true;
            job.resumes = None;
            job.starting = true;
        }
        "failed"
            if retry
                && !over
                && job.runs.len() < 2
                && run["refused"] != true
                && run["samples"].as_u64().unwrap_or(0) == 0 =>
        {
            job.starting = true;
        }
        "stopped" => ended(JobStatus::Stopped, Some("It was stopped.".to_owned())),
        other => {
            let said = ["error", "remoteError"]
                .iter()
                .find_map(|field| run[*field].as_str())
                .map_or_else(
                    || match run["exitCode"].as_i64() {
                        Some(code) if code != 0 => format!("It ended with exit code {code}."),
                        _ => format!("It ended as {}.", other.replace('_', " ")),
                    },
                    |said| said.chars().take(400).collect(),
                );
            ended(JobStatus::Failed, Some(said));
        }
    }
    after(batch, at);
    Need::Nothing
}

/// Ends a job that could not be started, or was not to be any more.
pub fn could_not_start(batch: &mut Batch, at: usize, reason: &str) {
    let stopped = batch.stopped;
    let job = &mut batch.jobs[at];
    job.status = if stopped {
        JobStatus::Skipped
    } else {
        JobStatus::Failed
    };
    job.starting = false;
    job.slot = None;
    job.reason = Some(if stopped { STOPPED } else { reason }.to_owned());
    after(batch, at);
}

/// Said of a job that never ran because its batch was stopped.
const STOPPED: &str = "The queue was stopped.";

/// Stops a batch: the jobs still waiting are let go. Those whose run is going, or being started, end with their run.
pub fn stop(batch: &mut Batch) {
    batch.stopped = true;
    for job in &mut batch.jobs {
        if job.status == JobStatus::Waiting {
            job.status = JobStatus::Skipped;
            job.reason = Some(STOPPED.to_owned());
        }
    }
}

/// What follows from a job that has ended: the rest are let go when it did not complete, unless they are to go on.
fn after(batch: &mut Batch, at: usize) {
    let job = &batch.jobs[at];
    if matches!(job.status, JobStatus::Failed | JobStatus::Stopped) && !batch.keep_going {
        let reason = format!("Not run: {} did not complete.", job.label);
        for job in batch
            .jobs
            .iter_mut()
            .filter(|job| job.status == JobStatus::Waiting)
        {
            job.status = JobStatus::Skipped;
            job.reason = Some(reason.clone());
        }
    }
}

/// Whether a batch has nothing left to do, though it does not say so yet.
pub fn has_ended(batch: &Batch) -> bool {
    batch.is_going() && batch.count(JobStatus::Waiting) + batch.count(JobStatus::Running) == 0
}

/// How a batch went, in a sentence.
pub fn batch_said(batch: &Batch) -> String {
    let mut said = format!(
        "{} of {} completed",
        batch.count(JobStatus::Completed),
        batch.jobs.len()
    );
    for (status, words) in [
        (JobStatus::Failed, "failed"),
        (JobStatus::Stopped, "stopped"),
        (JobStatus::Skipped, "not run"),
    ] {
        let count = batch.count(status);
        if count > 0 {
            said.push_str(&format!(", {count} {words}"));
        }
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn batch(id: &str, jobs: usize, parallel: usize) -> Batch {
        Batch {
            id: id.to_owned(),
            project_id: "p".to_owned(),
            title: id.to_owned(),
            created_at: String::new(),
            by: None,
            thread_id: None,
            place: Place {
                kind: PlaceKind::Local,
                target: None,
                allocation: None,
            },
            minutes: 10,
            parallel,
            devices: Vec::new(),
            retry: false,
            keep_going: false,
            paused: false,
            stopped: false,
            quiet: false,
            ended_at: None,
            untold: false,
            jobs: (0..jobs)
                .map(|index| {
                    Job::waiting(
                        format!("{id}{index}"),
                        "v".to_owned(),
                        format!("seed {index}"),
                    )
                })
                .collect(),
        }
    }

    fn statuses(batch: &Batch) -> Vec<JobStatus> {
        batch.jobs.iter().map(|job| job.status).collect()
    }

    /// Starts what is marked, as the runtime would.
    fn started(batch: &mut Batch) {
        for job in batch.jobs.iter_mut().filter(|job| job.starting) {
            job.starting = false;
            job.runs.push(format!("{}-{}", job.id, job.runs.len() + 1));
        }
    }

    #[test]
    fn a_request_is_checked_before_anything_runs() {
        let plan =
            checked_plan(&json!({ "seeds": [11, 23], "minutes": 5, "devices": [0, "1"] })).unwrap();
        assert_eq!(
            (plan.seeds, plan.minutes, plan.parallel, plan.devices),
            (vec![11, 23], 5, 2, vec!["0".to_owned(), "1".to_owned()])
        );
        assert_eq!(checked_plan(&json!({})).unwrap().parallel, 1);
        for wrong in [
            json!({ "seeds": [1, 1] }),
            json!({ "seeds": [-1] }),
            json!({ "seeds": [4_294_967_296_u64] }),
            json!({ "minutes": 0 }),
            json!({ "minutes": 10_081 }),
            json!({ "parallel": 0 }),
            json!({ "parallel": 2, "devices": ["0"] }),
            json!({ "devices": ["0", 0] }),
            json!({ "devices": ["0; rm"] }),
        ] {
            assert!(checked_plan(&wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn batches_take_turns_on_a_machine_and_each_job_has_a_place_of_its_own() {
        use JobStatus::{Running, Waiting};
        let mut queue = [batch("a", 3, 2), batch("b", 1, 1), batch("c", 1, 1)];
        queue[2].place = Place {
            kind: PlaceKind::Ssh,
            target: Some(json!({ "host": "gpu" })),
            allocation: None,
        };
        take_turns(&mut queue, 0);
        assert_eq!(statuses(&queue[0]), [Running, Running, Waiting]);
        assert_eq!(
            queue[0].jobs.iter().map(|job| job.slot).collect::<Vec<_>>(),
            [Some(0), Some(1), None]
        );
        assert_eq!(statuses(&queue[1]), [Waiting], "the same computer is taken");
        assert_eq!(statuses(&queue[2]), [Running], "another machine is not");
        // The first of two ends: the place it had is the next one's.
        started(&mut queue[0]);
        look_at(&mut queue[0], 0, &json!({ "status": "completed" }), 0);
        take_turns(&mut queue, 1);
        assert_eq!(
            statuses(&queue[0])[2],
            Waiting,
            "a run started by hand holds it"
        );
        take_turns(&mut queue, 0);
        assert_eq!(
            (queue[0].jobs[2].status, queue[0].jobs[2].slot),
            (Running, Some(0))
        );
        // A paused batch lets the next go once its own have ended.
        let mut paused = [batch("a", 1, 1), batch("b", 1, 1)];
        paused[0].paused = true;
        take_turns(&mut paused, 0);
        assert_eq!(
            (paused[0].jobs[0].status, paused[1].jobs[0].status),
            (Waiting, Running)
        );
        // Continued, it has its turn once the other's job is done, and that one starts nothing more meanwhile.
        let mut continued = [batch("a", 1, 1), batch("b", 2, 1)];
        continued[0].paused = true;
        take_turns(&mut continued, 0);
        started(&mut continued[1]);
        continued[0].paused = false;
        take_turns(&mut continued, 0);
        assert_eq!(statuses(&continued[0]), [Waiting]);
        look_at(&mut continued[1], 0, &json!({ "status": "completed" }), 0);
        take_turns(&mut continued, 0);
        assert_eq!(
            (statuses(&continued[0])[0], statuses(&continued[1])[1]),
            (Running, Waiting)
        );
    }

    #[test]
    fn a_stopped_batch_is_not_taken_up_again() {
        use JobStatus::{Skipped, Stopped};
        for status in ["interrupted", "stopped", "failed"] {
            let mut one = batch("a", 2, 1);
            one.retry = true;
            take_turns(std::slice::from_mut(&mut one), 0);
            started(&mut one);
            stop(&mut one);
            look_at(&mut one, 0, &json!({ "status": status }), 0);
            assert!(!one.jobs[0].starting, "{status}");
            assert!(has_ended(&one), "{status}");
            assert_eq!(statuses(&one)[1], Skipped);
            if status != "failed" {
                assert_eq!(statuses(&one)[0], Stopped);
            }
        }
    }

    #[test]
    fn a_job_that_does_not_complete_ends_the_batch_unless_it_is_to_go_on() {
        use JobStatus::{Failed, Skipped, Waiting};
        for (keep_going, rest) in [(false, Skipped), (true, Waiting)] {
            let mut one = batch("a", 2, 1);
            one.keep_going = keep_going;
            take_turns(std::slice::from_mut(&mut one), 0);
            started(&mut one);
            look_at(
                &mut one,
                0,
                &json!({ "status": "failed", "exitCode": 3 }),
                0,
            );
            assert_eq!(statuses(&one), [Failed, rest]);
            assert_eq!(
                one.jobs[0].reason.as_deref(),
                Some("It ended with exit code 3.")
            );
            assert_eq!(has_ended(&one), !keep_going);
        }
    }

    #[test]
    fn a_failure_that_wrote_nothing_is_tried_once_more_and_an_interrupted_job_goes_on_from_its_run()
    {
        let mut one = batch("a", 1, 1);
        one.retry = true;
        take_turns(std::slice::from_mut(&mut one), 0);
        started(&mut one);
        let failed = json!({ "status": "failed", "error": "no such file" });
        look_at(&mut one, 0, &failed, 0);
        assert!(one.jobs[0].starting && one.jobs[0].resumes.is_none());
        started(&mut one);
        look_at(&mut one, 0, &failed, 0);
        assert_eq!(one.jobs[0].status, JobStatus::Failed);
        assert_eq!(one.jobs[0].reason.as_deref(), Some("no such file"));
        // One that wrote samples is never run from the start again.
        let mut partial = batch("b", 1, 1);
        partial.retry = true;
        take_turns(std::slice::from_mut(&mut partial), 0);
        started(&mut partial);
        look_at(
            &mut partial,
            0,
            &json!({ "status": "failed", "samples": 3 }),
            0,
        );
        assert_eq!(partial.jobs[0].status, JobStatus::Failed);

        let mut closed = batch("c", 1, 1);
        take_turns(std::slice::from_mut(&mut closed), 0);
        started(&mut closed);
        look_at(
            &mut closed,
            0,
            &json!({ "status": "interrupted", "samples": 9 }),
            0,
        );
        assert_eq!(closed.jobs[0].resumes.as_deref(), Some("c0-1"));
        assert!(closed.jobs[0].starting);
        // Its program wrote again what it had been given: it starts over, now and whenever the app is closed.
        started(&mut closed);
        let twice =
            json!({ "status": "protocol_error", "samples": 9, "carried": { "samples": 9 } });
        look_at(&mut closed, 0, &twice, 0);
        assert!(closed.jobs[0].starting && closed.jobs[0].resumes.is_none());
        started(&mut closed);
        look_at(&mut closed, 0, &json!({ "status": "interrupted" }), 0);
        assert!(closed.jobs[0].starting && closed.jobs[0].resumes.is_none());
        started(&mut closed);
        // A mistake that has nothing to do with the samples it was given is one.
        look_at(&mut closed, 0, &json!({ "status": "protocol_error" }), 0);
        assert_eq!(closed.jobs[0].status, JobStatus::Failed);
    }

    #[test]
    fn a_job_is_stopped_at_its_limit_however_often_that_takes() {
        let mut one = batch("a", 1, 1);
        take_turns(std::slice::from_mut(&mut one), 0);
        started(&mut one);
        let minute = 60_000;
        let mut look =
            |status: &str, worked: i64| look_at(&mut one, 0, &json!({ "status": status }), worked);
        assert_eq!(look("running", 10 * minute), Need::Nothing);
        assert_eq!(look("running", 10 * minute + 1), Need::Stop);
        assert_eq!(
            look("running", 11 * minute),
            Need::Stop,
            "until it is heard"
        );
        assert_eq!(look("stopping", 12 * minute), Need::Nothing);
        look("stopped", 12 * minute);
        assert_eq!(
            one.jobs[0].reason.as_deref(),
            Some("It was stopped at its limit of 10 minutes.")
        );
        assert_eq!(batch_said(&one), "0 of 1 completed, 1 failed");
    }

    #[test]
    fn time_a_run_was_paused_or_the_computer_slept_is_no_work() {
        let began = parse_iso("2026-12-23T00:00:00.000Z").unwrap();
        let run =
            |status: &str| json!({ "status": status, "startedAt": "2026-12-23T00:00:00.000Z" });
        let mut worked = Worked::default();
        assert_eq!(worked.look("a", &run("running"), began + 1_000), 1_000);
        assert_eq!(worked.look("a", &run("running"), began + 3_000), 3_000);
        assert_eq!(worked.look("a", &run("paused"), began + 5_000), 3_000);
        assert_eq!(worked.look("a", &run("paused"), began + 900_000), 3_000);
        assert_eq!(worked.look("a", &run("running"), began + 902_000), 5_000);
        // Eight hours with the lid closed.
        let woken = began + 902_000 + 8 * 3_600_000;
        assert_eq!(
            worked.look("a", &run("running"), woken),
            5_000 + LONGEST_GAP
        );
        assert_eq!(worked.look("b", &json!({ "status": "starting" }), woken), 0);
        worked.keep(&["b"]);
        assert_eq!(worked.look("a", &run("running"), began + 1_000), 1_000);
    }
}
