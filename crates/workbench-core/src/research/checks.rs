//! What a run is checked for when it ends, wherever it ran: whether it measured as much as the last completed run its
//! version compares with, since a stated evaluation can go stale while the program changes, whether it ran with the same
//! packages as the one before it, and whether its reported interval follows from its samples.
use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{Value, json};
use workbench_domain::research::compare_versions;
use workbench_domain::research::python::{changes_said, environment_changes, environments_agree};

use super::labels::each_sample;
use crate::Kernel;
use crate::records::text;

/// How many differences between two environments a warning names.
const CHANGES_NAMED: usize = 5;

/// What the checks of a run that has ended found, to be kept on its record.
#[derive(Debug, Default)]
pub(super) struct Checked {
    /// The most samples any one model got.
    pub per_model: u64,
    pub warnings: Vec<String>,
    /// The version's planned analysis, worked out again from the sealed samples, when it has one.
    pub analysis: Option<Value>,
}

impl Checked {
    /// Writes what was found on the run's record. Only a whole run is compared with others or stands for its analysis:
    /// a partial one would warn about its own stopping.
    pub fn record(&self, run: &mut Value) {
        run["samplesPerModel"] = json!(self.per_model);
        let whole = text(run, "status") == "completed";
        run["warnings"] = if whole {
            json!(self.warnings)
        } else {
            json!([])
        };
        if whole && let Some(analysis) = &self.analysis {
            run["analysisCheck"] = analysis.clone();
        }
    }
}

/// What is told of a run that read others of which not all files were on this computer.
fn absent_said(version: &Value) -> Option<String> {
    let absent = version[super::freeze::RUNS_WITHOUT].as_array()?;
    let named: Vec<String> = absent
        .iter()
        .take(CHANGES_NAMED)
        .map(|file| match file["path"].as_str() {
            Some(path) => format!("{path} of {}", text(file, "run")),
            None => format!("more files of {}", text(file, "run")),
        })
        .collect();
    let more = absent.len().saturating_sub(CHANGES_NAMED);
    let rest = if more > 0 {
        format!(" and {more} more")
    } else {
        String::new()
    };
    (!named.is_empty()).then(|| {
        format!(
            "Not all files of the runs it reads were on this computer, so it may rest on a part of them: {}{rest}.",
            named.join(", ")
        )
    })
}

impl Kernel {
    /// Checks a run whose outputs are all in `directory`, sealed as `seal` says.
    pub(super) async fn check_ended(
        &self,
        project: &str,
        run: &str,
        version: &Value,
        directory: &Path,
        seal: &Value,
    ) -> Checked {
        let (per_model, mut warnings) = self.drift_check(project, version, directory).await;
        warnings.extend(self.packages_check(project, run, version, directory).await);
        warnings.extend(absent_said(version));
        Checked {
            per_model,
            warnings,
            analysis: super::audit::check(directory, version, seal).await,
        }
    }

    /// A warning when the run's Python or packages are not those of the experiment's last completed run: a score that
    /// moved between them may have moved for that alone. Nothing when either is not known.
    async fn packages_check(
        &self,
        project: &str,
        run: &str,
        version: &Value,
        directory: &Path,
    ) -> Option<String> {
        let now = super::evidence::python_of(directory).await;
        now["packages"].as_object()?;
        let records = self.records_folder(project).await.ok()?;
        let (runs, _) = super::runs::read_runs(&records).await.ok()?;
        for earlier in runs.iter().rev() {
            let id = text(earlier, "id");
            if id == run
                || text(earlier, "experimentId") != text(version, "experimentId")
                || text(earlier, "status") != "completed"
            {
                continue;
            }
            let before = super::evidence::python_of(&records.join("runs").join(id)).await;
            let Some(changes) = environment_changes(&before, &now) else {
                continue;
            };
            return (!environments_agree(&changes)).then(|| {
                format!(
                    "Its packages are not the ones {id}, the experiment's last completed run, had: {}. A score that moved between them may have moved for that.",
                    changes_said(&changes, CHANGES_NAMED)
                )
            });
        }
        None
    }

    /// The most samples any one model got in a run's file, and a warning when the last completed comparable run of the
    /// same experiment got a different number: two whole runs that "measured the same way" should measure as much. A run
    /// that failed or was stopped says nothing about how much the evaluation holds.
    async fn drift_check(
        &self,
        project: &str,
        version: &Value,
        directory: &Path,
    ) -> (u64, Vec<String>) {
        let path = directory.join("samples.jsonl");
        let per_model = tokio::task::spawn_blocking(move || {
            let mut counts: BTreeMap<String, u64> = BTreeMap::new();
            let _ = each_sample(&path, None, |value, _| {
                *counts.entry(text(value, "modelId").to_owned()).or_default() += 1;
            });
            counts.values().copied().max().unwrap_or(0)
        })
        .await
        .unwrap_or(0);
        let mut warnings = Vec::new();
        if per_model == 0 {
            return (per_model, warnings);
        }
        let runs = self
            .research_runs(project)
            .await
            .ok()
            .and_then(|list| list.get("items").cloned())
            .and_then(|items| items.as_array().cloned())
            .unwrap_or_default();
        let experiment = text(version, "experimentId");
        let mut earlier = Vec::new();
        for run in runs.iter().rev() {
            if text(run, "experimentId") != experiment || text(run, "status") != "completed" {
                continue;
            }
            let Some(before) = run.get("samplesPerModel").and_then(Value::as_u64) else {
                continue;
            };
            if before == 0 {
                continue;
            }
            let other = if text(run, "versionId") == text(version, "id") {
                Some(version.clone())
            } else {
                self.research_record(project, "versions", text(run, "versionId"))
                    .await
                    .ok()
            };
            let Some(other) = other else { continue };
            let comparison = compare_versions(&other, version);
            if text(&comparison, "result") == "comparable" {
                earlier.push((text(run, "id").to_owned(), before));
                break;
            }
        }
        if let Some((run_id, before)) = earlier.first()
            && *before != per_model
        {
            warnings.push(format!(
                "Measured {per_model} samples per model where {run_id}, whose version compares as the same evaluation, measured {before}. Say what changed in the evaluation (its sample set, for one) before comparing them."
            ));
        }
        (per_model, warnings)
    }
}
