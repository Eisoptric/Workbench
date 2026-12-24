//! What ended, or needs the person, while nobody may be looking: an experiment run, a batch of the queue, a chat's turn.
//! Kept by the runtime, so that the window can show a notification for each and whoever asks later still finds them.
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

use serde_json::{Value, json};
use tokio::sync::{Mutex as AsyncMutex, watch};
use workbench_domain::new_id;
use workbench_domain::time::{iso_time, now_millis};

use crate::records::{by_id, text};
use crate::research::write_whole;
use crate::{CoreError, Kernel};

/// The notices' file in the app's data folder.
const FILE: &str = "notices.json";
/// How many are kept.
const KEPT: usize = 200;

/// The notices, oldest first, and how many there have ever been, for whoever waits for the next one.
#[derive(Debug)]
pub struct Notices {
    kept: AsyncMutex<Option<VecDeque<Value>>>,
    given: watch::Sender<u64>,
}

impl Default for Notices {
    fn default() -> Self {
        Self {
            kept: AsyncMutex::default(),
            given: watch::channel(0).0,
        }
    }
}

/// How deep sub-agents of sub-agents are looked for.
const MOST_DEEP: usize = 8;

/// The turn of a chat that a sub-agent's turn is part of, or the turn itself.
fn first_of<'a>(turns: &'a [Value], turn: &'a Value) -> &'a str {
    let mut at = turn;
    for _ in 0..MOST_DEEP {
        let parent = text(at, "parentRunId");
        match by_id(turns, parent).filter(|_| !parent.is_empty()) {
            Some(above) => at = above,
            None => break,
        }
    }
    text(at, "id")
}

/// What waits for the person in the turns that are going, by the chat's turn it holds up: its own steps, and those of the
/// sub-agents it asked something.
fn approvals(turns: &[Value]) -> HashMap<&str, Vec<Value>> {
    let mut found: HashMap<&str, Vec<Value>> = HashMap::new();
    for turn in turns.iter().filter(|turn| crate::records::active(turn)) {
        let actions = turn["actions"].as_array().into_iter().flatten();
        let waiting = actions.filter(|action| action["status"] == "waiting_approval");
        for action in waiting {
            found.entry(first_of(turns, turn)).or_default().push(json!({
                "id": text(action, "id"),
                "turnId": text(turn, "id"),
                "tool": text(action, "toolId"),
                "arguments": action["arguments"],
                "reason": action["reason"],
            }));
        }
    }
    found
}

impl Kernel {
    /// Gives notice of something. `kind` says of what (`run_ended`, `queue_ended`, `turn_ended`, `turn_waiting`), `status`
    /// how it went, and `about` where it is found: the project, and the run, batch or chat.
    pub(crate) async fn notice(&self, kind: &str, status: &str, title: &str, about: Value) {
        let mut notice = json!({
            "id": new_id("notice").unwrap_or_default(),
            "at": iso_time(now_millis()),
            "kind": kind,
            "status": status,
            "title": title,
        });
        if let (Some(fields), Value::Object(about)) = (notice.as_object_mut(), about) {
            fields.extend(about);
        }
        let mut kept = self.notices.kept.lock().await;
        let notices = match kept.take() {
            Some(notices) => kept.insert(notices),
            None => kept.insert(self.read_notices().await),
        };
        notices.push_back(notice);
        while notices.len() > KEPT {
            notices.pop_front();
        }
        let saved = json!({ "schemaVersion": 1, "notices": notices }).to_string();
        if let Err(error) = write_whole(&self.store.root().join(FILE), saved.as_bytes()).await {
            crate::log(
                "runtime",
                "warning",
                &format!("A notice could not be kept: {error}"),
            );
        }
        drop(kept);
        self.notices.given.send_modify(|count| *count += 1);
    }

    /// The notices on disk, from before this runtime started.
    async fn read_notices(&self) -> VecDeque<Value> {
        let Ok(bytes) = tokio::fs::read(self.store.root().join(FILE)).await else {
            return VecDeque::new();
        };
        serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|saved| saved["notices"].as_array().cloned())
            .map(VecDeque::from)
            .unwrap_or_default()
    }

    /// The notices after the one named, or all that are kept, oldest first. One that is no longer kept gives them all.
    pub async fn notices(&self, after: Option<&str>) -> Result<Value, CoreError> {
        let mut kept = self.notices.kept.lock().await;
        let notices = match kept.take() {
            Some(notices) => kept.insert(notices),
            None => kept.insert(self.read_notices().await),
        };
        let from = after
            .and_then(|id| notices.iter().position(|notice| notice["id"] == id))
            .map_or(0, |at| at + 1);
        let items: Vec<&Value> = notices.iter().skip(from).collect();
        Ok(json!({ "items": items }))
    }

    /// Moves on with each notice given, for the interface's event stream.
    pub fn notices_given(&self) -> watch::Receiver<u64> {
        self.notices.given.subscribe()
    }

    /// Gives notice of each chat's turn that ends or waits for the person, for as long as the runtime runs. A sub-agent's
    /// turn is part of the one that started it, so its end is no news, but the whole chat stands still while it waits. A turn
    /// the person stopped is no news to them.
    pub fn follow_turns(self: &Arc<Self>) {
        let kernel = Arc::clone(self);
        tokio::spawn(async move {
            let mut changes = kernel.store.changes();
            let mut known = kernel.turn_states();
            while changes.changed().await.is_ok() {
                changes.borrow_and_update();
                let now = kernel.turn_states();
                let mut news = Vec::new();
                for (id, status) in &now {
                    let before = known.get(id).map(String::as_str);
                    // A turn this runtime never saw going is not news: it ended before.
                    if before != Some(status.as_str())
                        && (before.is_some() || status == "waiting_approval")
                    {
                        news.push((id.clone(), status.clone()));
                    }
                }
                known = now;
                for (id, status) in news {
                    kernel.turn_news(&id, &status).await;
                }
            }
        });
    }

    /// How each chat's turns stand: all that are going, and those that ended. A sub-agent's is there while it waits.
    fn turn_states(&self) -> HashMap<String, String> {
        self.store.read(|state| {
            state
                .runs
                .iter()
                .filter(|run| {
                    text(run, "parentRunId").is_empty() || text(run, "status") == "waiting_approval"
                })
                .map(|run| (text(run, "id").to_owned(), text(run, "status").to_owned()))
                .collect()
        })
    }

    /// The notice for a turn that now has this status, when it is worth one.
    async fn turn_news(&self, id: &str, status: &str) {
        let Some(run) = self.find_run(id) else { return };
        let thread = self.find_thread(text(&run, "threadId"));
        let title = thread
            .as_ref()
            .map(|thread| text(thread, "title").to_owned())
            .unwrap_or_default();
        let kind = match status {
            "waiting_approval" => "turn_waiting",
            "completed" | "failed" => "turn_ended",
            _ => return,
        };
        // One that waits for runs it started has not finished with what it was asked.
        let rest = match &thread {
            Some(thread) if status == "completed" => self.goes_on(thread).await,
            _ => None,
        };
        let mut about = json!({
            "projectId": thread.map(|thread| text(&thread, "projectId").to_owned()).filter(|id| !id.is_empty()),
            "threadId": text(&run, "threadId"),
            "agentId": text(&run, "agentId"),
            "turnId": id,
        });
        if let Some(rest) = rest {
            about["goesOn"] = rest;
        }
        if run["cutShort"].is_string() {
            about["cutShort"] = run["cutShort"].clone();
        }
        self.notice(kind, status, &title, about).await;
    }

    /// What a chat's turn waits for the person for, in its own steps or in those of a sub-agent it asked something.
    pub(crate) fn waiting_for_the_person(&self, turn: &Value) -> Vec<Value> {
        self.store.read(|state| {
            let mut waiting = approvals(&state.runs);
            waiting.remove(text(turn, "id")).unwrap_or_default()
        })
    }

    /// Everything that is going on, in every project, in one answer: the experiment runs and how far each is, the queue, the
    /// chats' turns, and what waits for the person. For a screen that only follows the work, wherever it is.
    pub async fn progress(&self) -> Result<Value, CoreError> {
        let mut runs = Vec::new();
        for (project, run) in self.research_going().await {
            if let Some(shown) = self.run_shown(&project, &run).await {
                runs.push(shown);
            }
        }
        runs.sort_by(|left, right| text(left, "startedAt").cmp(text(right, "startedAt")));
        let turns: Vec<Value> = self.store.read(|state| {
            let mut waiting = approvals(&state.runs);
            let going = state
                .runs
                .iter()
                .filter(|run| text(run, "parentRunId").is_empty() && crate::records::active(run));
            going
                .map(|run| {
                    let chat = by_id(&state.threads, text(run, "threadId"));
                    json!({
                        "id": text(run, "id"),
                        "threadId": text(run, "threadId"),
                        "agentId": text(run, "agentId"),
                        "projectId": chat.map(|chat| chat["projectId"].clone()),
                        "title": chat.map(|chat| text(chat, "title")),
                        "status": text(run, "status"),
                        "waitingFor": waiting.remove(text(run, "id")).unwrap_or_default(),
                    })
                })
                .collect()
        });
        Ok(json!({ "runs": runs, "queue": self.queue_going().await, "turns": turns }))
    }

    /// An experiment run as a list of what is going on shows it, with the name and version it ran and its newest reading.
    async fn run_shown(&self, project: &str, id: &str) -> Option<Value> {
        let run = self.research_run(project, id).await.ok()?;
        let resources = self.research_resources(project, id).await.ok();
        let newest = resources
            .as_ref()
            .and_then(|resources| resources["points"].as_array()?.last().cloned());
        let mut shown = json!({
            "id": id,
            "projectId": project,
            "title": self.run_title(project, &run).await,
            "experimentId": run["experimentId"],
            "versionId": run["versionId"],
            "status": run["status"],
            "startedAt": run["startedAt"],
            "newest": newest,
        });
        for field in ["batch", "device", "by"] {
            if let Some(value) = run.get(field) {
                shown[field] = value.clone();
            }
        }
        if run["remote"].is_object() {
            shown["host"] = run["remote"]["host"].clone();
        }
        Some(shown)
    }

    /// What a run is called: its experiment and the version it ran.
    async fn run_title(&self, project: &str, run: &Value) -> String {
        let version = self
            .research_record(project, "versions", text(run, "versionId"))
            .await
            .unwrap_or(Value::Null);
        self.version_title(project, text(run, "experimentId"), &version)
            .await
    }

    /// What a version is called: its experiment's title and its number.
    pub(crate) async fn version_title(
        &self,
        project: &str,
        experiment: &str,
        version: &Value,
    ) -> String {
        let experiment = self
            .research_record(project, "experiments", experiment)
            .await
            .unwrap_or(Value::Null);
        format!("{} v{}", text(&experiment, "title"), version["number"])
    }

    /// Gives notice that an experiment run has ended. One the person or the assistant stopped is no news, but one that its
    /// host stopped at the time limit is. The jobs of a batch are told together, when the batch ends. Whoever compiles a
    /// paper has the screen before them that shows it.
    pub(crate) async fn run_news(&self, project: &str, run: &Value) {
        let status = match text(run, "status") {
            "stopped" if run["remoteStatus"] == "timed_out" => "timed_out",
            status => status,
        };
        if run.get("batch").is_some()
            || run["build"] == "paper"
            || !matches!(
                status,
                "completed" | "failed" | "protocol_error" | "interrupted" | "timed_out"
            )
            // Its project was removed from the app meanwhile: there is nothing left to open.
            || self.workdir(project).is_err()
        {
            return;
        }
        let title = self.run_title(project, run).await;
        let about = json!({
            "projectId": project,
            "runId": run["id"],
            "experimentId": run["experimentId"],
            "samples": run["samples"],
        });
        self.notice("run_ended", status, &title, about).await;
    }
}
