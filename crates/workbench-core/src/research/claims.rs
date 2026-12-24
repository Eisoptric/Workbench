//! Checks the figures a text states, such as an answer or a report, against the project's records. No model takes part and
//! nothing leaves this computer. `workbench-domain/src/research/claims.rs` says what counts as a figure and as the same one.
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::sync::Arc;

use serde_json::{Value, json};
use workbench_domain::js;
use workbench_domain::research::claims::{
    Fact, Figure, Found, Is, MOST_FIGURES, MOST_NUMBERS, average_facts, difference_facts,
    is_whole_identifier, look_for, metric_facts, numbers_in, numbers_written, paired_facts,
    records_named, stated, summary_facts,
};
use workbench_domain::research::{is_paper_build, run_is_active};

use super::comparison::inputs_changed;
use super::freeze::SEED_OF;
use super::read_folder;
use super::runs::read_runs;
use crate::records::text;
use crate::{CoreError, Kernel};

/// The longest text that is checked at once.
pub(super) const LONGEST_TEXT: usize = 1024 * 1024;
/// How many runs are read whole: those a text names, or, when it names none, the newest.
const READ_WHOLE: usize = 12;
const NEWEST: usize = 6;
/// How many more of the runs a text names are looked at, by what their samples and metrics add up to, and how many that it
/// does not name.
const NAMED_MORE: usize = 60;
const LOOKED_AT: usize = 40;
/// Up to this many runs are each compared with every other. With more, each is compared with the oldest alone: among all
/// their differences, one that was made up would be found too.
const COMPARED_ALL: usize = 6;
/// How many files of a run are read, and how much of each file or log.
const FILES_READ: usize = 20;
const FILE_READ: u64 = 256 * 1024;
/// How many of a run's files are looked at to find those worth reading, and how many numbers are taken from the files of all
/// the runs together.
const FILES_LISTED: usize = 20_000;
const NUMBERS_KEPT: usize = 300_000;
/// How many runs a text that names none is taken to be about, at most: the newest, with the others of their experiments.
const ABOUT: usize = 36;
/// The most of a training curve that is read.
const CURVE_READ: u64 = 64 * 1024 * 1024;
/// How many numbers that were not looked for are told.
const PASSED_TOLD: usize = 40;
/// The most comparisons of two runs, sample by sample, made for one text.
const COMPARISONS: usize = 12;
/// Files that hold no written numbers, or only those of a drawing.
const NOT_WRITTEN: [&str; 28] = [
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "svg",
    "pdf",
    "html",
    "npz",
    "npy",
    "pt",
    "pth",
    "ckpt",
    "bin",
    "safetensors",
    "gguf",
    "onnx",
    "pkl",
    "pickle",
    "parquet",
    "arrow",
    "h5",
    "zip",
    "gz",
    "tar",
    "tgz",
    "zst",
    "mp4",
];

/// What of the records was not read, where a figure that is nowhere may still be.
#[derive(Default)]
struct Unread {
    /// Runs the text is about, or may be, of which only the sums were read, or nothing.
    runs: usize,
    /// Files of the runs it is about.
    files: usize,
    /// Comparisons of those runs, sample by sample.
    comparisons: usize,
    /// Runs it does not name.
    others: usize,
}

/// What keeps a run a text names from standing for its results.
fn problem_of(run: &Value) -> Option<&'static str> {
    let status = text(run, "status");
    if run_is_active(status) {
        Some("going")
    } else if status != "completed" {
        Some("not_completed")
    } else if run["sealIntact"] == false {
        Some("samples_changed")
    } else if !inputs_changed(run).is_empty() {
        Some("inputs_changed")
    } else {
        None
    }
}

/// The training curve's telling values, read line by line.
fn curve(run: &str, path: &Path) -> Vec<Fact> {
    let Ok(file) = super::open_record(path) else {
        return Vec::new();
    };
    let lines = BufReader::new(file.take(CURVE_READ)).lines();
    let events = lines
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str(&line).ok());
    metric_facts(run, events)
}

/// The numbers of a file: a JSON one's by where they stand, another's as they are written.
fn file_facts(is: Is, run: &str, name: &str, content: &str) -> Vec<Fact> {
    match serde_json::from_str::<Value>(content) {
        Ok(value) if value.is_object() || value.is_array() => numbers_in(&value)
            .into_iter()
            .map(|(at, value)| Fact::new(is, run, name, value).part(&at))
            .collect(),
        _ => numbers_written(content)
            .into_iter()
            .map(|value| Fact::new(is, run, name, value))
            .collect(),
    }
}

/// The files a run wrote that are worth reading for numbers, those first that results are written to: small JSON, then
/// other text. With them comes how many more there are that are not on this computer.
fn worth_reading(files: &[Value]) -> (Vec<(&str, u64)>, usize) {
    let ending = |path: &str| {
        path.rsplit_once('.')
            .map(|(_, ending)| ending.to_ascii_lowercase())
            .unwrap_or_default()
    };
    let (here, away): (Vec<&Value>, Vec<&Value>) = files
        .iter()
        .filter(|file| file["link"] != true)
        .filter(|file| !NOT_WRITTEN.contains(&ending(text(file, "path")).as_str()))
        .partition(|file| file["here"] != false);
    let mut worth: Vec<(&str, u64)> = here
        .iter()
        .map(|file| (text(file, "path"), file["size"].as_u64().unwrap_or(0)))
        .collect();
    worth.sort_by_key(|(path, size)| {
        let json = ending(path) == "json";
        (if json && *size <= FILE_READ { 0 } else { 1 }, *path)
    });
    (worth, away.len())
}

/// The pairs of so many runs, newest first, that are compared, each as the older and the newer: with the oldest first,
/// which is what the others are most often held against.
fn pairs_of(count: usize) -> Vec<(usize, usize)> {
    let oldest = count.saturating_sub(1);
    let mut pairs: Vec<(usize, usize)> = (0..oldest).rev().map(|newer| (oldest, newer)).collect();
    if count <= COMPARED_ALL {
        for older in (0..oldest).rev() {
            pairs.extend((0..older).rev().map(|newer| (older, newer)));
        }
    }
    pairs
}

/// The runs that a text which names none is taken to be about, of these, the newest first: the newest few, and with them the
/// others of their experiments, as an average over seeds is of them all.
fn newest_experiments<'a>(runs: &[&'a Value]) -> HashSet<&'a str> {
    let newest = &runs[..runs.len().min(NEWEST)];
    let mut about: HashSet<&str> = newest.iter().map(|run| text(run, "id")).collect();
    let mut seen = HashSet::new();
    for experiment in newest.iter().map(|run| text(run, "experimentId")) {
        if !seen.insert(experiment) {
            continue;
        }
        let theirs = runs
            .iter()
            .filter(|run| text(run, "experimentId") == experiment && run["status"] == "completed")
            .map(|run| text(run, "id"));
        let all: HashSet<&str> = about.iter().copied().chain(theirs).collect();
        if all.len() <= ABOUT {
            about = all;
        }
    }
    about
}

/// The pairs that are compared for a text that names no run: all of the newest few, and each with the oldest.
fn pairs_unnamed(count: usize) -> Vec<(usize, usize)> {
    let mut pairs = pairs_of(count);
    for pair in pairs_of(count.min(NEWEST)) {
        if !pairs.contains(&pair) {
            pairs.push(pair);
        }
    }
    pairs
}

/// Whether a result of the text is not among these numbers, which are given back.
async fn some_missing(
    stated: &Arc<Vec<Figure>>,
    here: Vec<Fact>,
) -> Result<(Vec<Fact>, bool), CoreError> {
    let stated = Arc::clone(stated);
    tokio::task::spawn_blocking(move || {
        let missing = {
            let found = look_for(&stated, &here, &[]);
            let mut both = stated.iter().zip(found);
            both.any(|(figure, found)| figure.result && !matches!(found, Found::Here(_)))
        };
        (here, missing)
    })
    .await
    .map_err(|error| CoreError::new(500, error.to_string()))
}

impl Kernel {
    /// Which of a text's figures the project's records hold: each with what it is and in which run, or with the number that
    /// comes nearest. A text that names runs is about those, and a figure found only in another run is said to be. One that
    /// names none is looked for in the newest. A figure that is not found is not wrong by that: it may come from a paper, or
    /// be worked out from others.
    pub async fn research_claims(&self, project: &str, said: &str) -> Result<Value, CoreError> {
        if said.len() > LONGEST_TEXT {
            return Err(CoreError::new(
                413,
                "A text is checked up to 1 MiB at a time. Check it in parts.",
            ));
        }
        let whole = said.to_owned();
        let (mut found, mut passed) = tokio::task::spawn_blocking(move || stated(&whole))
            .await
            .map_err(|error| CoreError::new(500, error.to_string()))?;
        let more = found.len().saturating_sub(MOST_FIGURES);
        found.truncate(MOST_FIGURES);
        let stated = Arc::new(found);

        let records = self.records_folder(project).await?;
        let (mut runs, unreadable) = read_runs(&records).await?;
        for run in &mut runs {
            if let Some(intact) = self.seal_intact(&records, run).await {
                run["sealIntact"] = json!(intact);
            }
        }
        let names = records_named(said);
        let versions = read_folder(&records.join("versions")).await;
        let versions = versions.map(|(versions, _)| versions).unwrap_or_default();
        // The version that each seed's was made from.
        let origins: HashMap<&str, &str> = versions
            .iter()
            .filter(|version| version[SEED_OF].is_string())
            .map(|version| (text(version, "id"), text(version, SEED_OF)))
            .collect();
        // A version or an experiment stands for its runs, and a version for those of its seeds.
        let is_named = |run: &Value| {
            let origin = origins.get(text(run, "versionId")).copied();
            ["id", "versionId", "experimentId"]
                .iter()
                .map(|field| text(run, field))
                .chain(origin)
                .any(|id| names.iter().any(|name| id.starts_with(name)))
        };
        // A run that compiled a paper measured nothing, and what it wrote is where the paper's lines are.
        let builds: HashSet<&str> = versions
            .iter()
            .filter(|version| is_paper_build(version))
            .map(|version| text(version, "id"))
            .collect();
        let measured = runs
            .iter()
            .rev()
            .filter(|run| !builds.contains(text(run, "versionId")) || is_named(run));
        let (named, others): (Vec<&Value>, Vec<&Value>) = measured.partition(|run| is_named(run));
        let unknown = names
            .iter()
            .filter(|name| name.starts_with("run_") && is_whole_identifier(name))
            .filter(|name| !named.iter().any(|run| text(run, "id") == **name))
            .map(|name| {
                let there = unreadable.iter().any(|run| run["id"] == **name);
                json!({ "run": name, "problem": if there { "unreadable" } else { "unknown" } })
            });
        let problems: Vec<Value> = named
            .iter()
            .filter_map(|run| Some(json!({ "run": run["id"], "problem": problem_of(run)? })))
            .chain(unknown)
            .collect();

        let mut unread = Unread::default();
        let unnamed = named.is_empty();
        let (about, rest): (Vec<&Value>, Vec<&Value>) = if unnamed {
            let about = newest_experiments(&others);
            others
                .iter()
                .partition(|run| about.contains(text(run, "id")))
        } else {
            let most = named.len().min(READ_WHOLE + NAMED_MORE);
            (named[..most].to_vec(), others)
        };
        let (about, rest) = (&about[..], &rest[..]);
        unread.runs = about.len().max(named.len()).saturating_sub(READ_WHOLE);
        let mut each = Vec::with_capacity(about.len());
        let mut room = NUMBERS_KEPT;
        for (at, run) in about.iter().enumerate() {
            each.push(if at < READ_WHOLE {
                let (facts, files) = self.whole_facts(project, &records, run, &mut room).await;
                unread.files += files;
                facts
            } else {
                self.summed_facts(project, &records, run).await
            });
        }
        let mut here: Vec<Fact> = each.iter().flatten().cloned().collect();
        // What moved is said from the older to the newer.
        let pairs = if unnamed {
            pairs_unnamed(about.len())
        } else {
            pairs_of(about.len())
        };
        for (older, newer) in pairs {
            here.extend(difference_facts(&each[older], &each[newer]));
        }
        // Over all runs of an experiment, over those of one version with its seeds, and over its seeds alone: a run made by
        // hand beside them, or an earlier version, is not always meant.
        let origin = |run: &Value| {
            let version = text(run, "versionId");
            origins.get(version).copied().unwrap_or(version).to_owned()
        };
        let mut known: Vec<Vec<Fact>> = Vec::new();
        for averages in [
            averages(about, &each, |run| {
                Some(text(run, "experimentId").to_owned())
            }),
            averages(about, &each, |run| Some(origin(run))),
            averages(about, &each, |run| {
                origins
                    .contains_key(text(run, "versionId"))
                    .then(|| origin(run))
            }),
        ] {
            if averages.iter().all(|facts| known.contains(facts)) {
                continue;
            }
            for (older, newer) in pairs_of(averages.len()) {
                here.extend(difference_facts(&averages[older], &averages[newer]));
            }
            here.extend(averages.iter().flatten().cloned());
            known.extend(averages);
        }
        here.extend(self.kept_analyses(project, &records, about, unnamed).await);
        let (mut here, mut missing) = some_missing(&stated, here).await?;
        // Comparing samples reads both runs whole, so it is done only for what is still to be found.
        if about.len() > 1 && missing {
            // Of a text that names none, the newest few.
            let compared = &about[..if unnamed {
                about.len().min(NEWEST)
            } else {
                about.len()
            }];
            let (facts, left) = self
                .compared_facts(project, compared, &each[..compared.len()])
                .await;
            here.extend(facts);
            unread.comparisons = left;
            (here, missing) = some_missing(&stated, here).await?;
        }
        let mut elsewhere = Vec::new();
        if missing {
            let looked = rest.len().min(LOOKED_AT);
            for run in &rest[..looked] {
                elsewhere.extend(self.summed_facts(project, &records, run).await);
            }
            unread.others = rest.len() - looked;
            // A text that names no run may be about these as well.
            unread.runs += if unnamed { looked } else { 0 };
        }

        let looked = Arc::clone(&stated);
        let (told, left_out) = tokio::task::spawn_blocking(move || {
            let found = look_for(&looked, &here, &elsewhere);
            let mut told: Vec<Value> = Vec::new();
            let mut left_out: Vec<String> = Vec::new();
            for (figure, found) in looked.iter().zip(&found) {
                match told_of(figure, found, unnamed) {
                    Some(figure) => told.push(figure),
                    // A ratio or a setting that the records do not have.
                    None => left_out.push(figure.text.clone()),
                }
            }
            (told, left_out)
        })
        .await
        .map_err(|error| CoreError::new(500, error.to_string()))?;
        passed.extend(left_out);
        passed.truncate(PASSED_TOLD);
        let count = |found: &str| {
            told.iter()
                .filter(|figure| figure["found"] == found)
                .count()
        };
        // A person knows a run by its experiment's title.
        let experiments = self.experiments_of(project, &runs, &told).await;
        Ok(json!({
            "named": named.iter().map(|run| run["id"].clone()).collect::<Vec<_>>(),
            "looked": about.len() + rest.len().min(LOOKED_AT),
            "problems": problems,
            "experiments": experiments,
            "counts": { "here": count("here"), "elsewhere": count("elsewhere"), "aside": count("aside"), "nowhere": count("nowhere") },
            "figures": told,
            "more": more,
            "passed": passed,
            "unread": { "runs": unread.runs, "files": unread.files, "comparisons": unread.comparisons, "others": unread.others },
        }))
    }

    /// The experiments of the runs that figures were found in, each with its title, by run.
    async fn experiments_of(&self, project: &str, runs: &[Value], told: &[Value]) -> Value {
        let listed = self.research_list(project, "experiments").await;
        let listed = listed.unwrap_or(Value::Null);
        let mut experiments = json!({});
        for fact in told
            .iter()
            .flat_map(|figure| [&figure["as"], &figure["nearest"]])
        {
            for id in [&fact["run"], &fact["other"]]
                .into_iter()
                .filter_map(Value::as_str)
            {
                let run = runs.iter().find(|run| run["id"] == *id);
                let experiment = listed["items"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|item| run.is_some_and(|run| run["experimentId"] == item["id"]));
                if let Some(experiment) = experiment {
                    experiments[id] =
                        json!({ "id": experiment["id"], "title": experiment["title"] });
                }
            }
        }
        experiments
    }

    /// What a run's samples and training metrics add up to, and its planned estimate.
    async fn summed_facts(&self, project: &str, records: &Path, run: &Value) -> Vec<Fact> {
        let id = text(run, "id").to_owned();
        let mut facts = self
            .research_summary(project, &id)
            .await
            .map(|summary| summary_facts(&id, &summary))
            .unwrap_or_default();
        let estimate = &run["analysisCheck"];
        let score = text(&estimate["spec"], "score");
        for (part, value) in [
            ("mean", &estimate["mean"]),
            ("low", &estimate["ci"][0]),
            ("high", &estimate["ci"][1]),
        ] {
            facts.extend(
                value
                    .as_f64()
                    .map(|value| Fact::new(Is::Estimate, &id, score, value).part(part)),
            );
        }
        let path = records.join("runs").join(&id).join("metrics.jsonl");
        let read = tokio::task::spawn_blocking(move || curve(&id, &path)).await;
        facts.extend(read.unwrap_or_default());
        facts
    }

    /// The same with every other number its records hold: in the files it wrote, its log, and what its version was given.
    /// With them comes how many of its files were not read, or only in part.
    /// `room` is how many more numbers are taken from files, for all the runs.
    async fn whole_facts(
        &self,
        project: &str,
        records: &Path,
        run: &Value,
        room: &mut usize,
    ) -> (Vec<Fact>, usize) {
        let id = text(run, "id");
        let mut facts = self.summed_facts(project, records, run).await;
        let mut unread = 0;
        if let Ok((written, truncated)) = self.run_files(project, id, FILES_LISTED).await {
            let (files, away) = worth_reading(&written);
            unread = away + usize::from(truncated);
            for (at, (path, size)) in files.into_iter().enumerate() {
                if at >= FILES_READ || *room == 0 {
                    unread += 1;
                    continue;
                }
                let read = self
                    .research_run_output(project, id, Some(path), Some(FILE_READ))
                    .await;
                let mut found = match read.ok().as_ref().and_then(|file| file["text"].as_str()) {
                    Some(content) => file_facts(Is::Output, id, path, content),
                    None => Vec::new(),
                };
                // Read in part: the rest of a large file, or of very many numbers.
                let cut = found.len() >= MOST_NUMBERS || found.len() > *room;
                unread += usize::from(size > FILE_READ || cut);
                found.truncate(*room);
                *room -= found.len();
                facts.extend(found);
            }
        }
        if let Ok(version) = self
            .research_record(project, "versions", text(run, "versionId"))
            .await
        {
            let given = json!({ "evaluation": version["evaluation"], "seeds": version["seeds"], "command": numbers_written(text(&version, "command")) });
            facts.extend(setting_facts(id, &given));
        }
        if let Ok(evidence) = self.research_run_evidence(project, id).await {
            facts.extend(setting_facts(id, &evidence["reported"]["config"]));
        }
        if let Ok(log) = self
            .research_run_log(project, id, "stdout", Some(FILE_READ))
            .await
        {
            let printed = numbers_written(text(&log, "text"));
            facts.extend(
                printed
                    .into_iter()
                    .map(|value| Fact::new(Is::Log, id, "stdout", value)),
            );
        }
        (facts, unread)
    }

    /// The numbers of the JSON analyses kept with these runs, and with none when the text names none either.
    async fn kept_analyses(
        &self,
        project: &str,
        records: &Path,
        runs: &[&Value],
        unnamed: bool,
    ) -> Vec<Fact> {
        let Ok(kept) = self.research_list(project, "artifacts").await else {
            return Vec::new();
        };
        let mut facts = Vec::new();
        let analyses = kept["items"].as_array().into_iter().flatten().rev();
        for artifact in analyses
            .filter(|artifact| artifact["kind"] == "json" && artifact["packaged"] == true)
            .filter(|artifact| match artifact["runId"].as_str() {
                Some(id) => runs.iter().any(|run| run["id"] == *id),
                None => unnamed,
            })
            .take(FILES_READ)
        {
            let path = records.join("artifact_data").join(text(artifact, "sha256"));
            let small = tokio::fs::metadata(&path)
                .await
                .is_ok_and(|file| file.len() <= FILE_READ);
            if small && let Ok(content) = tokio::fs::read_to_string(&path).await {
                let run = text(artifact, "runId");
                facts.extend(file_facts(
                    Is::Output,
                    run,
                    text(artifact, "title"),
                    &content,
                ));
            }
        }
        facts
    }

    /// What comparing these runs sample by sample gives, two at a time, for each score both have, with how many such
    /// comparisons were not made.
    async fn compared_facts(
        &self,
        project: &str,
        runs: &[&Value],
        each: &[Vec<Fact>],
    ) -> (Vec<Fact>, usize) {
        let means = |facts: &[Fact]| -> Vec<(Option<String>, String)> {
            let means = facts.iter().filter(|fact| fact.is == Is::Mean);
            means
                .map(|fact| (fact.model.clone(), fact.name.clone()))
                .collect()
        };
        let mut facts = Vec::new();
        let mut asked = 0;
        for (older, newer) in pairs_of(runs.len()) {
            let (left, right) = (means(&each[older]), means(&each[newer]));
            let (older, newer) = (runs[older], runs[newer]);
            for (model, scorer) in left.iter().filter(|mean| right.contains(mean)) {
                asked += 1;
                if asked > COMPARISONS {
                    continue;
                }
                let side = |run: &Value| json!({ "runId": run["id"], "modelId": model });
                let request = json!({ "left": side(older), "right": side(newer), "scorer": scorer, "only": "regressed" });
                if let Ok(compared) = self.research_paired_comparison(project, &request).await {
                    let two = (text(older, "id"), text(newer, "id"));
                    let model = model.as_deref();
                    facts.extend(paired_facts(two, model, scorer, &compared["summary"]));
                }
            }
        }
        (facts, asked.saturating_sub(COMPARISONS))
    }
}

/// The averages of each group that has several of these runs, the newest group first. `group` says which one a run is in, if
/// any.
fn averages(
    runs: &[&Value],
    each: &[Vec<Fact>],
    group: impl Fn(&Value) -> Option<String>,
) -> Vec<Vec<Fact>> {
    let mut experiments: Vec<(String, Vec<&[Fact]>)> = Vec::new();
    for (run, facts) in runs.iter().zip(each) {
        // One that did not come to an end has only some of its samples.
        if text(run, "status") != "completed" {
            continue;
        }
        let Some(experiment) = group(run) else {
            continue;
        };
        match experiments
            .iter_mut()
            .find(|(known, _)| *known == experiment)
        {
            Some((_, theirs)) => theirs.push(facts),
            None => experiments.push((experiment, vec![facts])),
        }
    }
    let averages = experiments.iter().map(|(_, runs)| average_facts(runs));
    averages.filter(|facts| !facts.is_empty()).collect()
}

/// The numbers a run was given, by where they stand.
fn setting_facts(run: &str, given: &Value) -> Vec<Fact> {
    numbers_in(given)
        .into_iter()
        .map(|(at, value)| Fact::new(Is::Setting, run, &at, value))
        .collect()
}

/// One figure with what the records say of it. One that is no result is left out unless they have it.
fn told_of(figure: &Figure, found: &Found, unnamed: bool) -> Option<Value> {
    let mut told = json!({ "text": figure.text, "context": figure.context });
    match found {
        Found::Nowhere(_) | Found::Aside(_) if !figure.result => return None,
        Found::Aside(fact) => {
            told["found"] = json!("aside");
            told["as"] = fact.told();
        }
        Found::Here(fact) => {
            told["found"] = json!("here");
            told["as"] = fact.told();
        }
        Found::Elsewhere(fact) => {
            // A text that names no run is about any of them.
            told["found"] = json!(if unnamed { "here" } else { "elsewhere" });
            told["as"] = fact.told();
        }
        Found::Nowhere(nearest) => {
            told["found"] = json!("nowhere");
            if let Some(fact) = nearest {
                told["nearest"] = fact.told();
            }
        }
    }
    Some(told)
}

/// The answer as a model is sent it, in at most `room` characters: what it has to look at first, and what was found with
/// little more than its name.
pub(super) fn for_a_model(checked: &Value, room: usize) -> Value {
    let figures = checked["figures"].as_array().map_or(&[][..], Vec::as_slice);
    let mut open: Vec<Value> = Vec::new();
    for found in ["nowhere", "elsewhere", "aside"] {
        open.extend(
            figures
                .iter()
                .filter(|figure| figure["found"] == found)
                .cloned(),
        );
    }
    let mut there: Vec<Value> = figures
        .iter()
        .filter(|figure| figure["found"] == "here")
        .map(|figure| json!({ "text": figure["text"], "found": "here", "as": figure["as"] }))
        .collect();
    let mut brief = json!({
        "counts": checked["counts"], "problems": checked["problems"], "more": checked["more"], "unread": checked["unread"],
    });
    let named = checked["named"].as_array().map_or(0, Vec::len);
    brief["named"] = if named <= READ_WHOLE {
        checked["named"].clone()
    } else {
        json!(format!("{named} runs"))
    };
    let length = |value: &Value| js::length(&value.to_string()) + 1;
    let mut left = room.saturating_sub(length(&brief) + 120);
    let mut fit = |figures: &mut Vec<Value>| {
        let mut kept = 0;
        while kept < figures.len() && length(&figures[kept]) <= left {
            left -= length(&figures[kept]);
            kept += 1;
        }
        let cut = figures.len() - kept;
        figures.truncate(kept);
        cut
    };
    let (open_cut, there_cut) = (fit(&mut open), fit(&mut there));
    open.append(&mut there);
    brief["figures"] = json!(open);
    if open_cut > 0 {
        brief["notShown"] = json!(open_cut);
    }
    if there_cut > 0 {
        brief["foundNotShown"] = json!(there_cut);
    }
    brief
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_with_results_are_read_before_the_others_and_pictures_not_at_all() {
        let files = json!([
            { "path": "a.png", "size": 10 }, { "path": "b.txt", "size": 10 }, { "path": "layers/0.npz", "size": 10 },
            { "path": "huge.json", "size": FILE_READ + 1 }, { "path": "summary.json", "size": 10 }, { "path": "l.json", "size": 1, "link": true },
            { "path": "on-the-host.json", "size": 10, "here": false }, { "path": "on-the-host.png", "size": 10, "here": false },
        ]);
        let (worth, away) = worth_reading(files.as_array().expect("a list"));
        let paths: Vec<&str> = worth.iter().map(|(path, _)| *path).collect();
        assert_eq!(paths, ["summary.json", "b.txt", "huge.json"]);
        assert_eq!(away, 1, "a figure may be in a file that is not here");
    }

    #[test]
    fn every_run_is_compared_with_the_oldest_first() {
        assert_eq!(pairs_of(3), [(2, 1), (2, 0), (1, 0)]);
        assert_eq!(pairs_of(1), []);
        let many = pairs_of(8);
        assert_eq!(many.len(), 7);
        assert!(many.iter().all(|(older, _)| *older == 7));
    }

    #[test]
    fn a_model_is_sent_what_is_missing_whatever_else_there_is() {
        let figure = |at: usize, found: &str| json!({ "text": format!("0.{at:04}"), "context": "word ".repeat(16), "found": found, "as": { "is": "mean", "name": "correct", "run": "run_0123456789abcdef", "value": 0.5 } });
        let mut figures: Vec<Value> = (0..200).map(|at| figure(at, "here")).collect();
        figures.push(figure(777, "nowhere"));
        let checked = json!({ "named": ["run_0123456789abcdef"], "counts": { "here": 200, "nowhere": 1 }, "problems": [], "more": 0, "unread": {}, "figures": figures });
        let brief = for_a_model(&checked, 7_000);
        assert!(js::length(&brief.to_string()) <= 7_000);
        assert_eq!(brief["figures"][0]["text"], "0.0777");
        let shown = brief["figures"].as_array().unwrap().len();
        assert_eq!(brief["foundNotShown"], 201 - shown);
    }
}
