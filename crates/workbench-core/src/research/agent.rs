//! What a research assistant can do with a project's records, on any backend. What stays with the person (verdicts, labels,
//! modes, lifting a lock, merging a task) has no tool here, and `docs/research-contract.md` says so.
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use workbench_domain::context::RESULT_CHARS;
use workbench_domain::js;
use workbench_domain::research::python::told_briefly;
use workbench_domain::research::{
    TASK_PREFIX, agent_change, agent_record, run_is_active, task_mode, task_refusal, task_title,
};
use workbench_domain::skill_files::{parse_skill, share_out};

use super::data::DataOverlapRequest;
use super::runs::Asked;
use super::skills::{bundled_skill, bundled_skills};
use crate::catalog::connection_of;
use crate::records::{strings, text};
use crate::skill_files::{list_skills, load_skill};
use crate::{CoreError, Kernel};

/// The longest answer handed to a model, in characters. Anything longer is paged or read in parts.
const LONGEST_ANSWER: usize = 60_000;
/// What the assistant is told with the figures of a text that were looked for in the records.
const NOT_FOUND: &str = "\"nowhere\" does not mean wrong: the figure may come from a paper, or be worked out from others, or be in what `unread` counts. Say where it comes from, or correct it. \"nearest\" may be what was meant. \"elsewhere\" is in a run the text does not name: name that run, or correct the figure. \"aside\" is only a setting, printed in a log, or one of very many numbers in a file, where a made-up figure would be found as well: say what it is, or measure it. \"here\" says the records hold the number, not that the sentence around it is right.";
/// How much an entry of the list of skills takes besides its words.
const LISTED_AROUND: usize = 45;
/// The most sample lines one read returns: a model reads a few closely, and the summary for the rest.
const SAMPLES_READ: u64 = 50;
/// The longest one wait holds a turn. A longer run is waited for again.
const LONGEST_WAIT: u64 = 600;
/// How often a wait looks at the run.
const WAIT_STEP: Duration = Duration::from_secs(2);
/// How long a run of notebook cells is waited for when the call does not say: long enough for most cells, short enough
/// to see that one is stuck.
const CELLS_WAIT: u64 = 120;
/// Resource readings an answer carries: the newest ones say where a run stands.
const READINGS_SHOWN: usize = 5;

/// The message of a runtime error, which is what the model is told.
fn said(error: CoreError) -> String {
    error.message
}

/// An answer short enough to hand to a model. A picture goes to it as a picture, so its size does not count.
fn fitted(mut answer: Value) -> Value {
    let picture = answer
        .as_object_mut()
        .and_then(|fields| fields.shift_remove("image"));
    let whole = answer.to_string();
    if js::length(&whole) > LONGEST_ANSWER {
        answer = json!({
            "clipped": true,
            "note": "This answer was too long and was cut. Read a smaller part: a cursor and limit, one record, or the summary.",
            "text": js::prefix(&whole, LONGEST_ANSWER),
        });
    }
    if let Some(picture) = picture {
        answer["image"] = picture;
    }
    answer
}

/// The queue as a model is sent it, whole on every one: what is going, then what has ended, the newest first, for as long
/// as there is room. `older` counts the rest.
fn queue_told(queue: &Value) -> Value {
    let batches = queue["items"].as_array().map_or(&[][..], Vec::as_slice);
    let mut items: Vec<Value> = Vec::new();
    let mut left = RESULT_CHARS - 200;
    let (going, ended): (Vec<&Value>, Vec<&Value>) = batches
        .iter()
        .rev()
        .partition(|batch| batch["endedAt"].is_null());
    for batch in going.iter().rev().chain(&ended) {
        let mut told = json!({});
        for field in [
            "id",
            "title",
            "standing",
            "said",
            "threadId",
            "minutes",
            "parallel",
            "paused",
            "stopped",
            "createdAt",
            "endedAt",
        ] {
            if batch
                .get(field)
                .is_some_and(|value| !value.is_null() && *value != false)
            {
                told[field] = batch[field].clone();
            }
        }
        told["place"] = batch["place"]["kind"].clone();
        let jobs = batch["jobs"].as_array().into_iter().flatten();
        told["jobs"] = jobs
            .map(|job| {
                let run = job["runs"].as_array().and_then(|runs| runs.last());
                json!([job["label"], job["status"], run, job["reason"]])
            })
            .collect();
        let mut length = js::length(&told.to_string());
        if length > left {
            // Its jobs are in the runs, and in `wait` for the batch.
            told["jobs"] = json!(format!(
                "{} jobs",
                batch["jobs"].as_array().map_or(0, Vec::len)
            ));
            length = js::length(&told.to_string());
        }
        if length > left {
            break;
        }
        left -= length + 1;
        items.push(told);
    }
    let older = batches.len() - items.len();
    json!({ "items": items, "older": older, "jobs": "each as label, status, newest run and why it did not complete" })
}

/// The newest of a run's resource readings.
fn newest_readings(mut resources: Value) -> Value {
    if let Some(points) = resources.get_mut("points").and_then(Value::as_array_mut) {
        let skipped = points.len().saturating_sub(READINGS_SHOWN);
        points.drain(..skipped);
    }
    resources
}

/// The chat a turn belongs to, whose copy of the project its files are.
fn chat_of(turn: &Value) -> Option<&str> {
    Some(text(turn, "threadId")).filter(|thread| !thread.is_empty())
}

/// A field a request must name.
fn needed<'a>(arguments: &'a Value, key: &str) -> Result<&'a str, String> {
    let value = text(arguments, key);
    if value.is_empty() {
        Err(format!("This needs \"{key}\"."))
    } else {
        Ok(value)
    }
}

impl Kernel {
    /// Runs one of the research tools for a turn in a project's chat.
    pub(crate) async fn research_agent_tool(
        self: &Arc<Self>,
        tool: &str,
        arguments: &Value,
        run: &Value,
        action: &str,
    ) -> Result<Value, String> {
        if tool == "research_skill" {
            return self.research_skill(arguments, run).await;
        }
        if tool == "research_template" {
            return super::templates::answer(text(arguments, "name")).map(fitted);
        }
        let project = self.thread_project(run).ok_or(
            "This chat is not in a project. Research records belong to a project: open the chat from one.",
        )?;
        // Each tool's work is on the heap: together on the stack they take the room of the largest at every call.
        let answer = match tool {
            "research_read" => Box::pin(self.research_read(&project, arguments, run)).await,
            "research_papers" => Box::pin(self.research_papers(arguments)).await,
            "research_wait" => Box::pin(self.research_wait(&project, arguments, run)).await,
            "research_write" if arguments["collection"] == "hypotheses" => {
                self.research_check_run(run, "before research_write").await;
                let saved = self.research_write(&project, arguments).await?;
                self.note_hypothesis_write(run, &saved).await;
                Ok(saved)
            }
            "research_write" => self.research_write(&project, arguments).await,
            "research_run" => Box::pin(self.research_run_action(&project, arguments, run)).await,
            "research_environment_action" => {
                Box::pin(self.research_environment_action(&project, arguments)).await
            }
            "research_inspect" => Box::pin(self.research_inspect(&project, arguments)).await,
            "research_evidence" => Box::pin(self.research_evidence(&project, arguments)).await,
            "research_remote" => {
                Box::pin(self.research_remote_action(&project, arguments, run)).await
            }
            "research_compute" => Box::pin(self.research_compute(&project, arguments))
                .await
                .map_err(said),
            "research_notebook" => {
                Box::pin(self.research_notebook_action(&project, arguments, run, action)).await
            }
            "research_task_start" => {
                Box::pin(self.research_task_start(&project, arguments, run)).await
            }
            "research_task_read" => {
                Box::pin(self.research_task_read(&project, arguments, run)).await
            }
            "research_task_delete" => {
                Box::pin(self.research_task_delete(&project, arguments, run)).await
            }
            _ => Err(format!("Unknown research tool: {tool}")),
        }?;
        self.note_runs_seen(tool, arguments, &answer, run).await;
        Ok(fitted(answer))
    }

    /// Follows what a call means for the chat's reports: a run or a batch whose end it was told, or that it stopped itself, is
    /// none any longer. What a sub-agent was told the chat does not know: it only gets the sub-agent's answer.
    async fn note_runs_seen(&self, tool: &str, arguments: &Value, answer: &Value, turn: &Value) {
        let Some(chat) = chat_of(turn).filter(|_| text(turn, "parentRunId").is_empty()) else {
            return;
        };
        if !matches!(tool, "research_run" | "research_wait" | "research_read") {
            return;
        }
        // A queue it was shown the end of, by waiting for it or by looking at the queue.
        let shown = answer
            .get("queue")
            .into_iter()
            .chain(answer["items"].as_array().into_iter().flatten());
        for batch in
            shown.filter(|batch| batch["endedAt"].is_string() && text(batch, "threadId") == chat)
        {
            self.batch_known(chat, text(batch, "id")).await;
        }
        let named = text(arguments, "run");
        if named.is_empty() || arguments["action"] == "resume" {
            return;
        }
        let project = self.thread_project(turn).unwrap_or_default();
        // One that it paused, or lets go on, has still to end.
        let stopped = tool == "research_run" && arguments["action"] == "stop";
        let over = stopped
            || self
                .research_run(&project, named)
                .await
                .is_ok_and(|run| !run_is_active(text(&run, "status")));
        if over {
            self.run_known(chat, named).await;
        }
    }

    /// The list of skills, or one skill's instructions. The user's own skill of a name comes first (and a plugin's), then
    /// The app's, then the project's: a folder cannot replace the guidance the app ships, such as research-autopilot, by
    /// bringing a skill of its name. Project skills take part only once the user allowed the project's instruction files.
    async fn research_skill(&self, arguments: &Value, run: &Value) -> Result<Value, String> {
        let workdir = self.workdir_of_run(run).map_err(said)?;
        let folder = self.skill_folder(run, workdir.as_deref()).await;
        let user_dir = self.store.root().join("skills");
        let plugins = self.enabled_plugin_folders();
        let name = js::trim(text(arguments, "name"));
        if !name.is_empty() {
            if let Some(found) = load_skill(None, &user_dir, &plugins, name).await {
                return Ok(found);
            }
            if let Some((file, _)) = bundled_skill(name) {
                let parsed = parse_skill(file, name);
                return Ok(
                    json!({ "name": parsed.name, "description": parsed.description, "instructions": parsed.body }),
                );
            }
            return load_skill(folder.as_deref(), &user_dir, &plugins, name)
                .await
                .ok_or_else(|| {
                    format!(
                        "No skill named \"{name}\". Call research_skill with no name to list them."
                    )
                });
        }
        // The person's own come first, then the app's, then the project's, each name once.
        let mut skills: Vec<[String; 3]> = Vec::new();
        let mut list = |name: String, description: String, source: &str| {
            if !skills
                .iter()
                .any(|[known, ..]| known.eq_ignore_ascii_case(&name))
            {
                skills.push([name, description, source.to_owned()]);
            }
        };
        for skill in list_skills(None, &user_dir, &plugins).await {
            list(skill.name, skill.description, skill.source);
        }
        for (skill, file) in bundled_skills() {
            let parsed = parse_skill(file, skill);
            list(parsed.name, parsed.description, "workbench");
        }
        for skill in list_skills(folder.as_deref(), &user_dir, &plugins).await {
            if skill.source == "project" {
                list(skill.name, skill.description, skill.source);
            }
        }
        // Past the most an answer takes, the descriptions give way and no name does.
        let around: usize = skills
            .iter()
            .map(|[name, _, source]| js::length(name) + js::length(source) + LISTED_AROUND)
            .sum();
        share_out(
            skills.iter_mut().map(|[_, description, _]| description),
            LONGEST_ANSWER.saturating_sub(around),
        );
        let skills: Vec<Value> = skills
            .into_iter()
            .map(|[name, description, source]| json!({ "name": name, "description": description, "source": source }))
            .collect();
        Ok(json!({ "skills": skills, "startWith": "research-autopilot" }))
    }

    /// What can be read about a project's research.
    async fn research_read(
        &self,
        project: &str,
        arguments: &Value,
        turn: &Value,
    ) -> Result<Value, String> {
        let run = || needed(arguments, "run");
        match needed(arguments, "what")? {
            "status" => self.research_status(project).await,
            "list" => self
                .research_list(project, needed(arguments, "collection")?)
                .await
                .map_err(said),
            "record" => self
                .research_record(
                    project,
                    needed(arguments, "collection")?,
                    needed(arguments, "id")?,
                )
                .await
                .map_err(said),
            "runs" => self.research_runs(project).await.map_err(said),
            "run" => self.research_run(project, run()?).await.map_err(said),
            "summary" => self.research_summary(project, run()?).await.map_err(said),
            "evidence" => {
                // The snapshot's file list can run to thousands of entries; the model gets the count and the manifest
                // hash unless it asks for the files.
                let mut evidence = self
                    .research_run_evidence(project, run()?)
                    .await
                    .map_err(said)?;
                if arguments.get("files") != Some(&Value::Bool(true))
                    && let Some(files) = evidence
                        .pointer_mut("/observed/snapshot/files")
                        .and_then(Value::as_array_mut)
                {
                    let count = files.len();
                    files.clear();
                    evidence["observed"]["snapshot"]["fileCount"] = json!(count);
                    evidence["observed"]["snapshot"]["filesLeftOut"] =
                        json!("Pass files: true to list every file with its hash.");
                }
                // Hundreds of packages, too: the ones that most often matter, and how many there are.
                if arguments.get("packages") != Some(&Value::Bool(true))
                    && let Some(python) = evidence.pointer_mut("/observed/python")
                    && python["packages"].is_object()
                {
                    *python = told_briefly(python);
                    python["packagesLeftOut"] =
                        json!("Pass packages: true to list every package with its version.");
                }
                Ok(evidence)
            }
            "samples" => {
                let cursor = arguments.get("cursor").and_then(Value::as_u64).unwrap_or(0);
                let limit = arguments
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(10)
                    .clamp(1, SAMPLES_READ) as usize;
                let only = Some(text(arguments, "only")).filter(|only| !only.is_empty());
                self.research_samples(project, run()?, cursor, Some(limit), only)
                    .await
                    .map_err(said)
            }
            "log" => {
                let stream = match text(arguments, "stream") {
                    "" => "stdout",
                    stream => stream,
                };
                // The end of the log, 8 KiB unless asked for more: a log is read to find a failure, not whole.
                let tail = arguments
                    .get("bytes")
                    .and_then(Value::as_u64)
                    .unwrap_or(8 * 1024);
                self.research_run_log(project, run()?, stream, Some(tail))
                    .await
                    .map_err(said)
            }
            "resources" => self
                .research_resources(project, run()?)
                .await
                .map(newest_readings)
                .map_err(said),
            "labels" => self.research_labels(project, run()?).await.map_err(said),
            "agreement" => self
                .research_label_agreement(project, run()?)
                .await
                .map_err(said),
            "output" => {
                let path = Some(text(arguments, "path")).filter(|path| !path.is_empty());
                // 32 KiB of a file unless asked for more, up to the runtime's 256 KiB.
                let limit = arguments
                    .get("bytes")
                    .and_then(Value::as_u64)
                    .unwrap_or(32 * 1024);
                self.research_run_output(project, run()?, path, Some(limit))
                    .await
                    .map_err(said)
            }
            "compare" => self
                .research_compare(
                    project,
                    needed(arguments, "left")?,
                    needed(arguments, "right")?,
                )
                .await
                .map_err(said),
            "sample_across" => {
                let runs = strings(arguments, "runs");
                let runs: Vec<&str> = runs.iter().map(String::as_str).collect();
                self.research_sample_across(project, needed(arguments, "sample")?, &runs)
                    .await
                    .map_err(said)
            }
            "events" => self.research_events(project).await.map_err(said),
            "environment" => self.research_environment(project).await.map_err(said),
            "policy" => self.research_policy(project).await.map_err(said),
            "inside_list" => self
                .research_inside_list(project, run()?)
                .await
                .map_err(said),
            "inside" => {
                let request = json!({ "sampleId": text(arguments, "sample"), "modelId": arguments.get("model") });
                self.research_inside_saved(project, run()?, &request)
                    .await
                    .map_err(said)
            }
            "data_list" => self.research_data_list(project).await.map_err(said),
            "data_profile" => {
                let split = Some(text(arguments, "split")).filter(|split| !split.is_empty());
                self.research_data_profile(project, needed(arguments, "path")?, split)
                    .await
                    .map_err(said)
            }
            "data_overlap" => {
                let split_of = |key| Some(text(arguments, key)).filter(|split| !split.is_empty());
                let request = DataOverlapRequest {
                    left: needed(arguments, "left")?,
                    right: needed(arguments, "right")?,
                    columns: strings(arguments, "columns"),
                    left_split: split_of("leftSplit"),
                    right_split: split_of("rightSplit"),
                };
                self.research_data_overlap(project, &request)
                    .await
                    .map_err(said)
            }
            "data_preview" => {
                let cursor = arguments.get("cursor").and_then(Value::as_u64).unwrap_or(0);
                let limit = arguments
                    .get("limit")
                    .and_then(Value::as_u64)
                    .map(|limit| limit.clamp(1, SAMPLES_READ) as usize);
                let split = Some(text(arguments, "split")).filter(|split| !split.is_empty());
                self.research_data_preview(
                    project,
                    needed(arguments, "path")?,
                    cursor,
                    limit,
                    split,
                    Some(text(arguments, "run")).filter(|run| !run.is_empty()),
                )
                .await
                .map_err(said)
            }
            "metrics" => {
                let cursor = arguments.get("cursor").and_then(Value::as_u64).unwrap_or(0);
                self.research_metrics(project, run()?, cursor)
                    .await
                    .map_err(said)
            }
            "paired" => {
                // Reading a comparison keeps nothing: a counterexample set is saved through research_evidence.
                let mut request = arguments.clone();
                request["save"] = json!(false);
                self.research_paired_comparison(project, &request)
                    .await
                    .map_err(said)
            }
            "claims" => {
                let said_in = match text(arguments, "path") {
                    "" => needed(arguments, "text")?.to_owned(),
                    path => {
                        let (file, _) = self
                            .source_path(project, path, chat_of(turn))
                            .await
                            .map_err(said)?;
                        let size = tokio::fs::metadata(&file).await.map(|file| file.len());
                        if size.is_ok_and(|size| size > super::claims::LONGEST_TEXT as u64) {
                            return Err(format!(
                                "{path} is over 1 MiB, more than is checked at a time. Pass a part of it as `text`."
                            ));
                        }
                        tokio::fs::read_to_string(&file)
                            .await
                            .map_err(|error| format!("{path}: {error}"))?
                    }
                };
                let checked = self
                    .research_claims(project, &said_in)
                    .await
                    .map_err(said)?;
                let room = RESULT_CHARS - NOT_FOUND.len() - 100;
                let mut checked = super::claims::for_a_model(&checked, room);
                checked["note"] = json!(NOT_FOUND);
                Ok(checked)
            }
            "remote" => self.research_remote(project, None).await.map_err(said),
            "queue" => self
                .research_queue(project)
                .await
                .map(|queue| queue_told(&queue))
                .map_err(said),
            "session_inside" => self
                .research_inside_list(project, needed(arguments, "session")?)
                .await
                .map_err(said),
            "artifact" => self
                .research_artifact_content(project, needed(arguments, "id")?)
                .await
                .map_err(said),
            "notebook" => self
                .notebook_look(project, needed(arguments, "path")?, chat_of(turn))
                .await
                .map(|look| self.as_seen_by(turn, look))
                .map_err(said),
            "import_preview" => self
                .research_import(project, arguments, true)
                .await
                .map_err(said),
            "bundle_preview" => self
                .research_bundle_import(project, arguments, true)
                .await
                .map_err(said),
            other => Err(format!("Nothing to read called \"{other}\".")),
        }
    }

    /// Where a project's research stands, in one answer: what is open and what has happened.
    async fn research_status(&self, project: &str) -> Result<Value, String> {
        let items = async |collection: &str| -> Result<Vec<Value>, String> {
            let list = self
                .research_list(project, collection)
                .await
                .map_err(said)?;
            Ok(list
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default())
        };
        let brief = |item: &Value, keys: &[&str]| {
            let mut kept = json!({ "id": text(item, "id") });
            for key in keys {
                if let Some(value) = item.get(*key) {
                    kept[*key] = value.clone();
                }
            }
            kept
        };
        let list = |records: Vec<Value>, keys: &[&str]| -> Vec<Value> {
            records.iter().map(|item| brief(item, keys)).collect()
        };
        let runs = self.research_runs(project).await.map_err(said)?;
        let runs: Vec<Value> = runs
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let events = self.research_events(project).await.map_err(said)?;
        Ok(json!({
            "questions": list(items("questions").await?, &["title", "revision"]),
            "hypotheses": list(items("hypotheses").await?, &["title", "verdict", "questionId"]),
            "experiments": list(items("experiments").await?, &["title", "command", "hypothesisId", "revision"]),
            "versions": list(items("versions").await?, &["experimentId", "number"]),
            "models": list(items("models").await?, &["name", "source", "weightsRevision", "floating", "parentId"]),
            "runs": list(runs, &["versionId", "experimentId", "status", "samples", "error", "warnings", "inputsChanged","analysisCheck"]),
            // A finding's text is cut at 240 characters here; the record has it whole.
            "findings": list(items("findings").await?, &["kind", "text", "runIds"]).into_iter().map(|mut item| {
                if let Some(whole) = item.get("text").and_then(Value::as_str)
                    && whole.chars().count() > 240
                {
                    let cut: String = whole.chars().take(240).collect();
                    item["text"] = json!(format!("{cut}…"));
                }
                item
            }).collect::<Vec<_>>(),
            "events": events.get("items").and_then(Value::as_array).map_or(0, Vec::len),
        }))
    }

    /// Whether a turn has ended, so that nothing waits on its behalf any longer.
    fn turn_over(&self, turn: &str) -> bool {
        self.find_run(turn).is_none_or(|current| {
            matches!(
                text(&current, "status"),
                "cancelled" | "failed" | "completed"
            )
        })
    }

    /// Holds the turn until a run ends, or for as long as it was told, or until the turn is stopped.
    async fn research_wait(
        &self,
        project: &str,
        arguments: &Value,
        turn: &Value,
    ) -> Result<Value, String> {
        if text(arguments, "run").is_empty() && !text(arguments, "queue").is_empty() {
            return self.wait_for_queue(project, arguments, turn).await;
        }
        let id = needed(arguments, "run")?;
        let seconds = arguments
            .get("seconds")
            .and_then(Value::as_u64)
            .unwrap_or(LONGEST_WAIT)
            .clamp(1, LONGEST_WAIT);
        let deadline = Instant::now() + Duration::from_secs(seconds);
        let run = loop {
            let run = self.research_run(project, id).await.map_err(said)?;
            // A paused run does not move until someone continues it, so waiting longer would only use the turn.
            let paused = run["status"] == "paused";
            if !run_is_active(text(&run, "status"))
                || paused
                || self.turn_over(text(turn, "id"))
                || Instant::now() >= deadline
            {
                break run;
            }
            tokio::time::sleep(WAIT_STEP).await;
        };
        let ended = !run_is_active(text(&run, "status"));
        let mut answer = json!({ "run": run, "ended": ended });
        if run["status"] == "paused" {
            answer["paused"] = json!(true);
        }
        if ended {
            answer["summary"] = self
                .research_summary(project, id)
                .await
                .unwrap_or(Value::Null);
        } else {
            answer["resources"] = self
                .research_resources(project, id)
                .await
                .map(newest_readings)
                .unwrap_or(Value::Null);
        }
        Ok(answer)
    }

    /// The same for a batch of the queue: how each of its jobs stands once it has ended, or when the wait is over.
    async fn wait_for_queue(
        &self,
        project: &str,
        arguments: &Value,
        turn: &Value,
    ) -> Result<Value, String> {
        let id = needed(arguments, "queue")?;
        let seconds = arguments
            .get("seconds")
            .and_then(Value::as_u64)
            .unwrap_or(LONGEST_WAIT)
            .clamp(1, LONGEST_WAIT);
        let deadline = Instant::now() + Duration::from_secs(seconds);
        loop {
            let queue = self.research_queue(project).await.map_err(said)?;
            let batch = queue["items"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|batch| text(batch, "id") == id)
                .cloned()
                .ok_or_else(|| format!("The queue has no \"{id}\"."))?;
            let ended = batch["endedAt"].is_string();
            if ended || Instant::now() >= deadline || self.turn_over(text(turn, "id")) {
                return Ok(json!({ "queue": batch, "ended": ended }));
            }
            tokio::time::sleep(WAIT_STEP).await;
        }
    }

    /// Makes or changes a record, under the rules for what an agent may write.
    async fn research_write(&self, project: &str, arguments: &Value) -> Result<Value, String> {
        let collection = needed(arguments, "collection")?;
        if collection == "labels" {
            return self.research_agent_label(project, arguments).await;
        }
        if arguments.get("delete").and_then(Value::as_bool) == Some(true) {
            if collection != "experiments" {
                return Err("Only an experiment can be deleted.".to_owned());
            }
            let expected = arguments
                .get("expectedRevision")
                .and_then(Value::as_u64)
                .ok_or("Deleting needs the \"expectedRevision\" of the experiment you read.")?;
            return self
                .research_delete_experiment(project, needed(arguments, "id")?, Some(expected), true)
                .await
                .map_err(said);
        }
        let fields = arguments
            .get("fields")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let id = text(arguments, "id");
        if id.is_empty() {
            let mut record = agent_record(collection, &fields)?;
            // Omission must not silently turn networking back on for an offline project.
            if collection == "experiments" && !self.project_sandbox(project).network {
                record["sandbox"] = json!({"isolated":true,"network":false});
            }
            return self
                .research_create(project, collection, &record)
                .await
                .map_err(said);
        }
        let current = self
            .research_record(project, collection, id)
            .await
            .map_err(said)?;
        let mut changes = agent_change(collection, &current, &fields)?;
        changes["expectedRevision"] = arguments
            .get("expectedRevision")
            .cloned()
            .ok_or("A change needs the \"expectedRevision\" of the record you read.")?;
        self.research_update(project, collection, id, &changes)
            .await
            .map_err(said)
    }

    /// Labels one sample of a run with one of its experiment's label names, recorded as the assistant's label.
    async fn research_agent_label(
        &self,
        project: &str,
        arguments: &Value,
    ) -> Result<Value, String> {
        let fields = arguments
            .get("fields")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let run_id = needed(&fields, "runId")?;
        let run = self.research_run(project, run_id).await.map_err(said)?;
        let experiment = self
            .research_record(project, "experiments", text(&run, "experimentId"))
            .await
            .ok();
        let names = label_names(experiment.as_ref());
        let label = text(&fields, "label");
        if !names.iter().any(|name| name == label) {
            return Err(format!(
                "\"label\" must be one of this experiment's labels: {}.",
                names.join(", ")
            ));
        }
        self.research_set_label(
            project,
            run_id,
            &fields,
            workbench_domain::research::BY_ASSISTANT,
        )
        .await
        .map_err(said)
    }

    /// Freezes an experiment, or starts or stops a run, from the folder the chat works in.
    async fn research_run_action(
        self: &Arc<Self>,
        project: &str,
        arguments: &Value,
        turn: &Value,
    ) -> Result<Value, String> {
        let thread = chat_of(turn);
        match needed(arguments, "action")? {
            "freeze" => {
                let (version, new) = self
                    .research_freeze(project, needed(arguments, "experiment")?, thread)
                    .await
                    .map_err(said)?;
                // Freezing ends lifted locks, which changes the policy: that is this call, not something unexplained.
                self.research_forget_baseline(turn);
                Ok(json!({ "version": version, "new": new }))
            }
            "start" => {
                let version = needed(arguments, "version")?;
                // The same attempt of the same version in one turn starts once, however often the call is repeated.
                let attempt = arguments
                    .get("attempt")
                    .and_then(Value::as_u64)
                    .unwrap_or(1);
                let client = format!("assistant-{}-{version}-{attempt}", text(turn, "id"));
                let (run, new) = self
                    .start_run_as(
                        project,
                        version,
                        &client,
                        thread,
                        Asked::by_assistant(thread),
                    )
                    .await
                    .map_err(said)?;
                Ok(json!({ "run": run, "new": new }))
            }
            "stop" => self
                .research_stop_run(project, needed(arguments, "run")?)
                .await
                .map_err(said),
            "pause" => self
                .research_pause_run(project, needed(arguments, "run")?)
                .await
                .map_err(said),
            "continue" => self
                .research_continue_run(project, needed(arguments, "run")?)
                .await
                .map_err(said),
            "resume" => {
                let resumed = needed(arguments, "run")?;
                let attempt = arguments
                    .get("attempt")
                    .and_then(Value::as_u64)
                    .unwrap_or(1);
                // The same resume of the same run in one turn starts once, however often the call is repeated.
                let client = format!("assistant-{}-resume-{resumed}-{attempt}", text(turn, "id"));
                let (run, new) = self
                    .resume_run_as(
                        project,
                        resumed,
                        &client,
                        arguments.get("checkpoint").and_then(Value::as_str),
                        arguments.get("step").and_then(Value::as_u64),
                        thread,
                        Asked::by_assistant(thread),
                    )
                    .await
                    .map_err(said)?;
                Ok(json!({ "run": run, "new": new }))
            }
            "queue" => {
                let queued = self
                    .research_queue_add(
                        project,
                        arguments,
                        thread,
                        Some(workbench_domain::research::BY_ASSISTANT),
                    )
                    .await
                    .map_err(said)?;
                Ok(json!({ "queue": queued }))
            }
            "stop_queue" => self
                .research_queue_change(project, needed(arguments, "queue")?, "stop", chat_of(turn))
                .await
                .map(|queue| json!({ "queue": queue }))
                .map_err(said),
            other => Err(format!("research_run has no action \"{other}\".")),
        }
    }

    /// This project's tasks of this agent, newest first.
    fn tasks_of(&self, project: &str, agent: &str) -> Vec<Value> {
        self.store.read(|state| {
            let mut tasks: Vec<Value> = state
                .threads
                .iter()
                .filter(|thread| {
                    text(thread, "agentId") == agent
                        && text(thread, "projectId") == project
                        && text(thread, "title").starts_with(TASK_PREFIX)
                })
                .cloned()
                .collect();
            tasks.sort_by(|left, right| text(right, "createdAt").cmp(text(left, "createdAt")));
            tasks
        })
    }

    /// The newest turn of a chat. Turns are kept newest first, and carry no time of their own; a sub-agent's is not the
    /// chat's.
    pub(crate) fn newest_turn(&self, thread: &str) -> Option<Value> {
        self.store.read(|state| {
            state
                .runs
                .iter()
                .find(|run| text(run, "threadId") == thread && text(run, "parentRunId").is_empty())
                .cloned()
        })
    }

    /// Starts another agent on its own in a separate worktree, and returns at once.
    async fn research_task_start(
        self: &Arc<Self>,
        project: &str,
        arguments: &Value,
        turn: &Value,
    ) -> Result<Value, String> {
        let prompt = js::trim(needed(arguments, "prompt")?).to_owned();
        let agent = text(turn, "agentId");
        let from = self
            .find_thread(text(turn, "threadId"))
            .ok_or("This chat is gone.")?;
        let going = self
            .tasks_of(project, agent)
            .iter()
            .filter(|task| {
                self.newest_turn(text(task, "id"))
                    .is_some_and(|run| crate::records::active(&run))
            })
            .count();
        if let Some(reason) = task_refusal(text(&from, "title"), going) {
            return Err(reason);
        }
        let title = task_title(&prompt);
        let thread = self
            .create_thread(agent, Some(&title), Some(project))
            .await
            .map_err(said)?;
        let id = text(&thread, "id").to_owned();
        let begun = async {
            self.mark_task_of(&id, text(&from, "id")).await?;
            self.set_chat_mode(&id, task_mode(self.chat_mode_of(turn).as_deref()))
                .await?;
            let worktree = self.create_worktree(&id).await?;
            let run = Box::pin(self.start_run(
                agent,
                &prompt,
                Some(&id),
                None,
                crate::runs::StartOptions::default(),
            ))
            .await?;
            Ok::<_, CoreError>((worktree, run))
        }
        .await;
        match begun {
            Ok((worktree, run)) => Ok(json!({
                "task": id,
                "run": text(&run, "id"),
                "branch": worktree.get("branch"),
                "status": text(&run, "status"),
                "note": "It runs on its own. When it ends or waits for the person, this chat hears of it in a turn of its own, so you need not wait; research_task_read follows it sooner. The person merges it or discards it, and answers anything it asks.",
            })),
            Err(error) => {
                // A chat that never began leaves nothing behind on the person's Tasks screen.
                let _ = self.delete_thread(&id).await;
                Err(format!("The task could not start: {}", error.message))
            }
        }
    }

    /// How a task stands: its status, its answer, what it waits for and what it changed.
    pub(super) async fn task_report(&self, task: &Value) -> Value {
        let id = text(task, "id");
        let run = self.newest_turn(id);
        let waiting: Vec<Value> = run
            .iter()
            .flat_map(|run| self.waiting_for_the_person(run))
            .map(|action| json!({ "tool": action["tool"], "reason": action["reason"] }))
            .collect();
        let changes = self.worktree_status(id).await.ok();
        let rest = changes.as_ref().and_then(|status| status.get("goesOn"));
        let status = match run
            .as_ref()
            .map_or("not started", |run| text(run, "status"))
        {
            // What it did is being checked, and it mends what the check finds.
            "completed" if self.is_looked_at(id) => "checking",
            // It ended its turn and goes on when they have ended.
            "completed" if rest.is_some() => "waiting_for_runs",
            "running" if !waiting.is_empty() => "waiting_approval",
            status => status,
        };
        json!({
            "task": id,
            "title": js::prefix(text(task, "title"), 120),
            "mode": task.get("chatMode"),
            "status": status,
            // Its answer was cut off there, so it is not all of it.
            "cutShort": run.as_ref().and_then(|run| run.get("cutShort")),
            "waitsFor": rest,
            "answer": run.as_ref().map(|run| js::prefix(text(run, "output"), 8000).to_owned()),
            "error": run.as_ref().and_then(|run| run.get("error")),
            "waitingForThePerson": waiting,
            "branch": changes.as_ref().and_then(|status| status.get("branch")),
            "changedFiles": changes.as_ref().and_then(|status| status.get("changedFiles")),
        })
    }

    /// Whether a task goes on without the person: its turn does and nothing in it waits for them, what its turn did is being
    /// checked, or it ended its turn and goes on when the runs it started have ended.
    async fn task_is_at_work(&self, task: &Value) -> bool {
        let id = text(task, "id");
        let Some(turn) = self.newest_turn(id) else {
            return false;
        };
        if crate::records::active(&turn) {
            return self.waiting_for_the_person(&turn).is_empty();
        }
        match self.find_thread(id) {
            Some(chat) if text(&turn, "status") == "completed" => {
                self.is_looked_at(id) || self.goes_on(&chat).await.is_some()
            }
            _ => false,
        }
    }

    /// How a project's tasks stand, without looking at their folders: for a list of them that is looked at often.
    pub async fn research_tasks(&self, project: &str) -> Result<Value, CoreError> {
        self.workdir(project)?;
        let tasks: Vec<Value> = self.store.read(|state| {
            let of = |thread: &&Value| {
                text(thread, "projectId") == project && thread["worktree"].is_object()
            };
            state.threads.iter().filter(of).cloned().collect()
        });
        let mut items = Vec::new();
        for task in tasks {
            let turn = self.newest_turn(text(&task, "id"));
            let waiting = turn
                .as_ref()
                .map_or(0, |turn| self.waiting_for_the_person(turn).len());
            let turn = turn.unwrap_or(Value::Null);
            let status = text(&turn, "status").to_owned();
            let mut item = json!({ "task": task["id"], "status": status, "waitingFor": waiting });
            if turn["cutShort"].is_string() {
                item["cutShort"] = turn["cutShort"].clone();
            }
            if status == "completed" && self.is_looked_at(text(&task, "id")) {
                item["checking"] = json!(true);
            }
            if status == "completed"
                && let Some(rest) = self.goes_on(&task).await
            {
                item["goesOn"] = rest;
            }
            items.push(item);
        }
        Ok(json!({ "items": items }))
    }

    /// Lists tasks, reports on one, or holds the turn until one ends or needs the person.
    async fn research_task_read(
        &self,
        project: &str,
        arguments: &Value,
        turn: &Value,
    ) -> Result<Value, String> {
        let agent = text(turn, "agentId");
        let what = needed(arguments, "what")?;
        if what == "list" {
            let mut items = Vec::new();
            for task in self.tasks_of(project, agent) {
                let mut report = self.task_report(&task).await;
                if let Some(fields) = report.as_object_mut() {
                    fields.remove("answer");
                }
                items.push(report);
            }
            return Ok(json!({ "tasks": items }));
        }
        let wanted = needed(arguments, "task")?;
        let task = self
            .tasks_of(project, agent)
            .into_iter()
            .find(|task| text(task, "id") == wanted)
            .ok_or_else(|| format!("No task {wanted} in this project."))?;
        match what {
            "status" => Ok(self.task_report(&task).await),
            "wait" => {
                let seconds = arguments
                    .get("seconds")
                    .and_then(Value::as_u64)
                    .unwrap_or(LONGEST_WAIT)
                    .clamp(1, LONGEST_WAIT);
                let deadline = Instant::now() + Duration::from_secs(seconds);
                let turn_id = text(turn, "id");
                while Instant::now() < deadline
                    && self
                        .find_run(turn_id)
                        .is_some_and(|current| crate::records::active(&current))
                    && self.task_is_at_work(&task).await
                {
                    tokio::time::sleep(WAIT_STEP).await;
                }
                Ok(self.task_report(&task).await)
            }
            other => Err(format!("Nothing to read called \"{other}\".")),
        }
    }

    /// Deletes a task of this project that has ended and whose worktree the person has already merged or discarded:
    /// its conversation goes, and nothing of its code is lost. A task still going, or one with an open worktree, is
    /// the person's to stop, merge or discard first.
    async fn research_task_delete(
        &self,
        project: &str,
        arguments: &Value,
        turn: &Value,
    ) -> Result<Value, String> {
        let wanted = needed(arguments, "task")?;
        let task = self
            .tasks_of(project, text(turn, "agentId"))
            .into_iter()
            .find(|task| text(task, "id") == wanted)
            .ok_or_else(|| format!("No task {wanted} in this project."))?;
        if self
            .newest_turn(wanted)
            .is_some_and(|run| crate::records::active(&run))
        {
            return Err(
                "This task is still going. Wait for it to end, or ask the person to stop it."
                    .to_owned(),
            );
        }
        if task.get("worktree").is_some_and(|tree| !tree.is_null()) {
            return Err("This task's worktree is still open. Merging or discarding it is the person's, in Tasks; once they have, the task can be deleted.".to_owned());
        }
        self.delete_thread(wanted).await.map_err(said)?;
        Ok(json!({ "deleted": wanted, "title": task["title"] }))
    }

    /// Sets up the project's Python.
    async fn research_environment_action(
        self: &Arc<Self>,
        project: &str,
        arguments: &Value,
    ) -> Result<Value, String> {
        match needed(arguments, "action")? {
            "set" => self.research_set_environment(project, arguments).await,
            "check" => self.check_for_study(project).await,
            "create" => self.research_create_environment(project, arguments).await,
            "install" => self.research_install_packages(project, arguments).await,
            "stop" => self.research_stop_environment_job(project).await,
            other => {
                return Err(format!(
                    "research_environment_action has no action \"{other}\"."
                ));
            }
        }
        .map_err(said)
    }

    /// Reads a model's activations on a sample, patches a layer in from another model, or sweeps the layers.
    async fn research_inspect(&self, project: &str, arguments: &Value) -> Result<Value, String> {
        let action = needed(arguments, "action")?;
        if action == "session" {
            return self
                .research_inspection_session(project, arguments)
                .await
                .map_err(said);
        }
        // A session explores without a scored run; its readings are kept with the session instead.
        let session = text(arguments, "sessionId");
        if !session.is_empty() && matches!(action, "compare" | "prompts" | "features") {
            return self
                .research_inspection(project, session, arguments)
                .await
                .map_err(said);
        }
        let run = needed(arguments, "runId")?;
        match action {
            "activations" => self.research_look_inside(project, run, arguments).await,
            "patch" => {
                if arguments.get("layer").and_then(Value::as_u64).is_none() {
                    return Err("A patch names a \"layer\".".to_owned());
                }
                self.research_look_inside(project, run, arguments).await
            }
            "sweep" => self.research_sweep(project, arguments).await,
            "compare" | "prompts" | "features" => {
                self.research_inspection(project, run, arguments).await
            }
            other => return Err(format!("research_inspect has no action \"{other}\".")),
        }
        .map_err(said)
    }

    /// Brings evidence in and takes it out: imported results, project bundles, kept outputs and counterexample sets.
    async fn research_evidence(&self, project: &str, arguments: &Value) -> Result<Value, String> {
        match needed(arguments, "action")? {
            "import" => self.research_import(project, arguments, false).await,
            "bundle_export" => self.research_bundle_export(project, arguments).await,
            "bundle_import" => self.research_bundle_import(project, arguments, false).await,
            "artifact_register" => self.research_artifact_register(project, arguments).await,
            "artifacts_from_run" => {
                self.research_artifact_manifest(project, needed(arguments, "runId")?)
                    .await
            }
            "save_counterexamples" => {
                let mut request = arguments.clone();
                request["save"] = json!(true);
                self.research_paired_comparison(project, &request).await
            }
            other => return Err(format!("research_evidence has no action \"{other}\".")),
        }
        .map_err(said)
    }

    /// Checks the SSH host the person configured, or starts a frozen version there. The host itself is the person's to set.
    async fn research_remote_action(
        self: &Arc<Self>,
        project: &str,
        arguments: &Value,
        turn: &Value,
    ) -> Result<Value, String> {
        match needed(arguments, "action")? {
            "check" => self.research_remote_check(project).await,
            // A look only: pairing saves nothing for the assistant, and installing is the person's, in Environment.
            "pair" => self.research_remote_pair(project, false).await,
            // Installing is the person's on their own host; on a machine the app rented for this project it is the
            // assistant's, since nobody else set that machine up.
            "install" => {
                if !self.remote_is_rented(project).await {
                    return Err("Installing the worker on the person's own host is theirs, from Environment. On a machine rented with research_compute, connect to it first.".to_owned());
                }
                self.research_remote_install(project).await
            }
            "start" => {
                let version = needed(arguments, "version")?;
                let attempt = arguments
                    .get("attempt")
                    .and_then(Value::as_u64)
                    .unwrap_or(1);
                let mut request = json!({
                    "versionId": version,
                    "clientId": format!("assistant-remote-{}-{version}-{attempt}", text(turn, "id")),
                });
                if let Some(seconds) = arguments.get("timeoutSeconds") {
                    request["timeoutSeconds"] = seconds.clone();
                }
                let chat = chat_of(turn);
                self.remote_start_as(project, &request, chat, Asked::by_assistant(chat))
                    .await
            }
            other => return Err(format!("research_remote has no action \"{other}\".")),
        }
        .map_err(said)
    }

    /// A notebook's answer without its picture when the turn's model may not take one: sent a picture, a model that reads
    /// only text refuses the whole request. The text says that there was one.
    fn as_seen_by(&self, turn: &Value, mut answer: Value) -> Value {
        let sees = self
            .get_agent(text(turn, "agentId"))
            .ok()
            .and_then(|agent| self.model_of(&agent))
            .is_some_and(|model| {
                let known = match text(&model, "provider") {
                    "claude" | "gemini" | "claude-code" | "codex" => true,
                    "openai" => ["gpt-5", "gpt-6"]
                        .iter()
                        .any(|family| text(&model, "model").starts_with(family)),
                    _ => false,
                };
                // A server of the person's own may run any model under any name.
                known && self.broker.hosted(&connection_of(&model))
            });
        if !sees && let Some(fields) = answer.as_object_mut() {
            fields.shift_remove("image");
        }
        answer
    }

    /// Runs a notebook's cells in its kernel and reads what they give, or interrupts, restarts or stops the kernel. The
    /// notebook is the one in the folder the chat works in.
    async fn research_notebook_action(
        self: &Arc<Self>,
        project: &str,
        arguments: &Value,
        turn: &Value,
        action: &str,
    ) -> Result<Value, String> {
        let path = needed(arguments, "path")?;
        let chat = chat_of(turn);
        match needed(arguments, "action")? {
            "start" => self.research_notebook_start(project, path, chat).await,
            "run" => {
                let seconds = arguments
                    .get("seconds")
                    .and_then(Value::as_u64)
                    .unwrap_or(CELLS_WAIT)
                    .clamp(1, LONGEST_WAIT);
                self.notebook_run_and_read(
                    project,
                    (path, chat),
                    arguments.get("cells").filter(|cells| !cells.is_null()),
                    Duration::from_secs(seconds),
                    (text(turn, "id"), action),
                    || self.turn_over(text(turn, "id")),
                )
                .await
                .map(|answer| self.as_seen_by(turn, answer))
            }
            "interrupt" => self.research_notebook_interrupt(project, path, chat).await,
            "restart" => self.research_notebook_restart(project, path, chat).await,
            "stop" => self.research_notebook_stop(project, path, chat).await,
            other => return Err(format!("research_notebook has no action \"{other}\".")),
        }
        .map_err(said)
    }
}

/// The labels an experiment's samples take: its own, or the plain set.
fn label_names(experiment: Option<&Value>) -> Vec<String> {
    let own: Vec<String> = experiment
        .and_then(|experiment| experiment["labels"].as_array())
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect();
    if own.is_empty() {
        ["Correct", "Wrong", "Invalid", "Unsure"]
            .map(str::to_owned)
            .to_vec()
    } else {
        own
    }
}
