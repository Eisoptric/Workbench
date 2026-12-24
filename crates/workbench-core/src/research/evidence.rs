//! A run's evidence, in `runs/<id>/evidence.json`, kept apart from its status in `run.json`: what the version
//! expected, what the app observed while running it, and what the program reported about itself. Nothing reported is
//! filled in from what was expected, and each of the three verdicts says how far it goes.
use std::path::Path;

use serde_json::{Map, Value, json};
use workbench_domain::time::{iso_time, now_millis};

use super::{pretty, write_whole};
use crate::records::text;

/// The evidence file in a run's folder.
pub(super) const EVIDENCE: &str = "evidence.json";
/// What a run's program may write about itself, one JSON object per line.
pub(super) const REPORT: &str = "report.jsonl";
/// The longest report the app reads; a longer one is read up to here and marked cut short.
const REPORT_LIMIT: u64 = 1024 * 1024;
/// What every evidence file says about what hashes can and cannot show.
pub(super) const LIMITS: &str = "A hash confirms which content a file had. It does not show that the program used that content, or that the scorer or the conclusion is right.";

/// What the version expected, in brief.
fn expected(version: &Value) -> Value {
    let pick = |field: &str| version.get(field).cloned().unwrap_or(Value::Null);
    json!({
        "versionId": pick("id"),
        "fingerprint": pick("fingerprint"),
        "command": pick("command"),
        "cwd": pick("cwd"),
        "commit": version.pointer("/git/commit").cloned().unwrap_or(Value::Null),
        "inputs": pick("inputs"),
        "models": pick("models"),
        "seeds": pick("seeds"),
        "resumeFrom": pick("resumeFrom"),
    })
}

/// The evidence a run starts with: expected and observed, and nothing reported yet.
pub(super) fn starting(
    version: &Value,
    snapshot: &Value,
    seeds: &[String],
    models: &Value,
) -> Value {
    json!({
        "schemaVersion": 1,
        "limits": LIMITS,
        "expected": expected(version),
        "observed": {
            "executor": "local",
            "platform": format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
            "command": text(version, "command"),
            "cwd": text(version, "cwd"),
            "seedsPassed": seeds,
            "snapshot": snapshot,
            // The models as checked at the start: a local checkpoint by its content, others by their revision only.
            "models": models,
            "startedAt": iso_time(now_millis()),
        },
        "reported": unreported(),
        "outputs": Value::Null,
        "verdicts": {
            "execution": "running",
            "inputs": inputs_verdict(snapshot, None),
            "outputs": "pending",
        },
    })
}

/// Evidence for a run refused before it started, with why.
pub(super) fn refused(version: &Value, reason: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "limits": LIMITS,
        "expected": expected(version),
        "observed": { "executor": "local", "refusedAt": iso_time(now_millis()), "refused": reason },
        "reported": unreported(),
        "outputs": Value::Null,
        "verdicts": { "execution": "not started", "inputs": "changed", "outputs": "none" },
    })
}

/// Nothing the program has said: every field unknown.
fn unreported() -> Value {
    json!({ "seed": null, "models": [], "config": null, "resume": null, "lines": 0, "problems": [] })
}

/// What the program reported in its report file. A line it did not write stays unknown.
pub(super) async fn read_report(directory: &Path) -> Value {
    use tokio::io::AsyncReadExt;
    let mut reported = unreported();
    let Ok(file) = super::open_record(&directory.join(REPORT)) else {
        return reported;
    };
    let mut bytes = Vec::new();
    let mut reader = tokio::fs::File::from_std(file).take(REPORT_LIMIT + 1);
    let read = reader.read_to_end(&mut bytes).await.is_ok();
    let longer = bytes.len() as u64 > REPORT_LIMIT;
    if longer {
        // The cut may be in the middle of a letter.
        let whole = bytes.iter().rposition(|byte| *byte == b'\n');
        bytes.truncate(whole.map_or(0, |end| end + 1));
    }
    let Some(content) = String::from_utf8(bytes).ok().filter(|_| read) else {
        reported["problems"] = json!(["The report is not UTF-8 text."]);
        return reported;
    };
    let mut problems = Vec::new();
    if longer {
        problems.push("The report is longer than 1 MiB; only its start was read.".to_owned());
    }
    let mut models = Vec::new();
    let mut lines = 0;
    for (number, line) in content.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(Value::Object(item)) = serde_json::from_str::<Value>(line) else {
            problems.push(format!("Line {} is not a JSON object.", number + 1));
            continue;
        };
        lines += 1;
        let mut item: Map<String, Value> = item;
        let kind = item
            .remove("kind")
            .and_then(|kind| kind.as_str().map(str::to_owned))
            .unwrap_or_default();
        match kind.as_str() {
            "seed" => reported["seed"] = Value::Object(item),
            "model" => models.push(Value::Object(item)),
            "config" => reported["config"] = Value::Object(item),
            "resume" => reported["resume"] = Value::Object(item),
            other => problems.push(format!(
                "Line {} has an unknown kind \"{other}\".",
                number + 1
            )),
        }
    }
    reported["models"] = json!(models);
    reported["lines"] = json!(lines);
    reported["problems"] = json!(problems);
    reported
}

/// How far the inputs were verified: all controlled and unchanged, some uncontrolled, changed, or not checked.
pub(super) fn inputs_verdict(snapshot: &Value, closed: Option<&Value>) -> &'static str {
    if snapshot.get("files").is_none() {
        return "unverified";
    }
    if let Some(closed) = closed {
        if closed["checked"] != true {
            return "unverified";
        }
        if closed["changed"]
            .as_array()
            .is_some_and(|changed| !changed.is_empty())
        {
            return "changed";
        }
    }
    let uncontrolled = snapshot["uncontrolled"]
        .as_array()
        .is_some_and(|items| !items.is_empty());
    let linked = snapshot["inputs"]
        .as_array()
        .is_some_and(|items| items.iter().any(|item| item["how"] == "linked"));
    if uncontrolled || linked {
        "partial"
    } else {
        "verified"
    }
}

/// Whether the outputs are whole and sealed, for a run with this status.
fn outputs_verdict(status: &str, run: &Value) -> &'static str {
    if run.get("samplesSha256").is_none() {
        return "none";
    }
    if status == "completed" {
        "sealed"
    } else {
        "incomplete"
    }
}

/// How many of the files a run wrote its evidence names.
pub(super) const WRITTEN_NAMED: usize = 500;

/// The files in a run's output folder when it ended, each with its size, and how many more there were. When not all can be
/// named, those are that a host keeps for being large, and then the first ones.
pub(super) async fn written_files(directory: &Path) -> Value {
    let directory = directory.to_path_buf();
    let listed = tokio::task::spawn_blocking(move || {
        let folder = directory.join(super::isolation::OUTPUT);
        let sized = |path: String| {
            let size = std::fs::symlink_metadata(folder.join(&path)).map_or(0, |info| info.len());
            (path, size)
        };
        let mut files: Vec<(String, u64)> = super::output_files(&directory)
            .into_iter()
            .map(sized)
            .collect();
        let more = files.len().saturating_sub(WRITTEN_NAMED);
        if more > 0 {
            files.sort_by_key(|(_, size)| *size <= super::remote::BROUGHT_ONE);
            files.truncate(WRITTEN_NAMED);
            files.sort();
        }
        let named: Vec<Value> = files
            .into_iter()
            .map(|(path, size)| json!({ "path": path, "size": size }))
            .collect();
        json!({ "files": named, "more": more })
    });
    listed.await.unwrap_or(Value::Null)
}

/// Completes the evidence when the run has ended, however it ended.
pub(super) async fn finish(directory: &Path, run: &Value, closed: Option<&Value>) {
    let file = directory.join(EVIDENCE);
    let Ok(Some(mut evidence)) = super::read_record(&file).await else {
        return;
    };
    let status = text(run, "status").to_owned();
    if let Some(closed) = closed {
        evidence["observed"]["afterRun"] = closed.clone();
    }
    evidence["observed"]["endedAt"] = json!(iso_time(now_millis()));
    evidence["observed"]["exitCode"] = run.get("exitCode").cloned().unwrap_or(Value::Null);
    evidence["reported"] = read_report(directory).await;
    evidence["outputs"] = json!({
        "samplesSha256": run.get("samplesSha256").cloned().unwrap_or(Value::Null),
        "samplesSize": run.get("samplesSize").cloned().unwrap_or(Value::Null),
        "samples": run.get("samples").cloned().unwrap_or(Value::Null),
        "written": written_files(directory).await,
    });
    let inputs = inputs_verdict(&evidence["observed"]["snapshot"], closed);
    evidence["verdicts"] = json!({
        "execution": status,
        "inputs": inputs,
        "outputs": outputs_verdict(&status, run),
    });
    if let Ok(text) = pretty(&evidence) {
        let _ = write_whole(&file, &text).await;
    }
}

impl crate::Kernel {
    /// A run's evidence, with whether its sealed samples still match. A run from before evidence was kept has none.
    pub async fn research_run_evidence(
        &self,
        project: &str,
        id: &str,
    ) -> Result<Value, crate::CoreError> {
        let run = self.research_run(project, id).await?;
        let records = self.records_folder(project).await?;
        let file = records.join("runs").join(id).join(EVIDENCE);
        let Some(mut evidence) = super::read_record(&file)
            .await
            .map_err(|reason| super::cannot_use(id, &reason))?
        else {
            return Ok(json!({ "recorded": false, "limits": LIMITS }));
        };
        evidence["recorded"] = json!(true);
        if run["sealIntact"] == false {
            evidence["verdicts"]["outputs"] = json!("changed");
        }
        Ok(evidence)
    }
}

/// The evidence of a remote run that has ended, from what its host recorded: its snapshot, what changed, and why it
/// was refused if it was. The host observed it; the app here only received it.
pub(super) async fn remote_finished(directory: &Path, version: &Value, state: &Value, run: &Value) {
    let mut snapshot: Value = match tokio::fs::read(directory.join("snapshot.json")).await {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        Err(_) => Value::Null,
    };
    // The host asked the Python there what it has as it made the snapshot, and sent both back as one.
    let python = snapshot
        .as_object_mut()
        .and_then(|fields| fields.remove("python"))
        .unwrap_or(Value::Null);
    let after = state.get("afterRun").filter(|after| after.is_object());
    let refused = text(state, "status") == "refused";
    let status = text(run, "status");
    let evidence = json!({
        "schemaVersion": 1,
        "limits": LIMITS,
        "expected": expected(version),
        "observed": {
            "executor": "ssh",
            "host": run["remote"]["host"],
            "workdir": run["remote"]["workdir"],
            "command": text(version, "command"),
            "cwd": text(version, "cwd"),
            "seedsPassed": state.get("seedsPassed").cloned().unwrap_or(json!([])),
            "snapshot": snapshot,
            "source": state.get("source").cloned().unwrap_or(Value::Null),
            "system": state.get("system").cloned().unwrap_or(Value::Null),
            "python": python,
            "refused": if refused { state["error"].clone() } else { Value::Null },
            "sandbox": state.get("sandbox").cloned().unwrap_or(Value::Null),
            "afterRun": after.cloned().unwrap_or(Value::Null),
            "startedAt": state.get("startedAt").cloned().unwrap_or(Value::Null),
            "endedAt": state.get("endedAt").cloned().unwrap_or(Value::Null),
            "exitCode": state.get("exitCode").cloned().unwrap_or(Value::Null),
        },
        "reported": read_report(directory).await,
        "outputs": {
            "samplesSha256": run.get("samplesSha256").cloned().unwrap_or(Value::Null),
            "samplesSize": run.get("samplesSize").cloned().unwrap_or(Value::Null),
            "samples": run.get("samples").cloned().unwrap_or(Value::Null),
            "written": state.get("written").cloned().unwrap_or(Value::Null),
        },
        "verdicts": {
            "execution": if refused { "not started" } else { status },
            "inputs": if refused { "changed" } else { inputs_verdict(&snapshot, after) },
            "outputs": if refused { "none" } else { outputs_verdict(status, run) },
        },
    });
    let _ = write(directory, &evidence).await;
}

/// Records the sandbox a run's program was started in, beside its snapshot.
pub(super) async fn sandboxed(directory: &Path, sandbox: &Value) {
    let file = directory.join(EVIDENCE);
    let Ok(Some(mut evidence)) = super::read_record(&file).await else {
        return;
    };
    evidence["observed"]["sandbox"] = sandbox.clone();
    if sandbox["isolation"] == "sandbox" {
        evidence["observed"]["snapshot"]["isolation"] = json!("sandbox");
    }
    if let Ok(text) = pretty(&evidence) {
        let _ = write_whole(&file, &text).await;
    }
}

/// The Python and packages a run's evidence recorded for it, or null.
pub(super) async fn python_of(directory: &Path) -> Value {
    let evidence = super::read_record(&directory.join(EVIDENCE)).await;
    evidence.ok().flatten().map_or(Value::Null, |evidence| {
        evidence["observed"]["python"].clone()
    })
}

/// Writes a run's evidence file.
pub(super) async fn write(directory: &Path, evidence: &Value) -> Result<(), crate::CoreError> {
    write_whole(&directory.join(EVIDENCE), &pretty(evidence)?).await
}
