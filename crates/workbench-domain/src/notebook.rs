//! What a notebook's cells gave, gathered from its kernel's events: as the outputs a notebook's file stores, and as the
//! text a model reads. `desktop/src/domain/notebook.ts` does the first for a notebook open in the Workspace, by the same rules.
use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::{Value, json};

use crate::context::{clip_middle, shares};
use crate::js;

/// The largest picture handed to a model with an answer, as base64: a plot is a fraction of this.
const LARGEST_PICTURE: usize = 400_000;

/// The color codes and other escapes a terminal acts on.
static ESCAPES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\x1b\[[0-9;?]*[ -/]*[@-~]").expect("this pattern is valid"));

/// One run of a cell, as far as the events tell it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CellRun {
    /// The client's name for the cell.
    pub cell: String,
    /// The code that ran, once the kernel has begun it.
    pub code: Option<String>,
    /// Whether the kernel began it. One let go before that has given nothing, which is not the same as giving no output.
    pub started: bool,
    /// How it ended: `ok`, `error`, `aborted`, `skipped` or `dead`. None while it runs.
    pub status: Option<String>,
    /// The kernel's number for this run.
    pub count: Option<u64>,
    /// Its outputs, as a notebook stores them.
    pub outputs: Vec<Value>,
    /// Its outputs go when its next one comes.
    clearing: bool,
}

impl CellRun {
    /// A run of `cell` that nothing has been heard of yet.
    pub fn of(cell: &str) -> Self {
        Self {
            cell: cell.to_owned(),
            ..Self::default()
        }
    }

    /// Takes in one event about this run.
    pub fn hear(&mut self, event: &Value) {
        match event["type"].as_str().unwrap_or_default() {
            "started" => {
                *self = Self::of(&self.cell);
                self.started = true;
                self.code = event["code"].as_str().map(str::to_owned);
            }
            "output" => {
                if std::mem::take(&mut self.clearing) {
                    self.outputs.clear();
                }
                add_output(&mut self.outputs, &event["output"]);
            }
            "clear" if event["wait"] == true => self.clearing = true,
            "clear" => self.outputs.clear(),
            "finished" => {
                self.status = event["status"].as_str().map(str::to_owned);
                self.count = event["count"].as_u64();
                self.clearing = false;
            }
            _ => {}
        }
    }
}

/// Text stored either way a notebook may: one string, or a list of lines.
fn joined(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Array(lines) => lines.iter().map(Value::as_str).collect::<Option<String>>(),
        _ => None,
    }
}

/// A later stream's text joins the stream before it, as a notebook stores them; other outputs stand alone.
fn add_output(outputs: &mut Vec<Value>, output: &Value) {
    if output["output_type"] == "stream"
        && let Some(last) = outputs.last_mut()
        && last["output_type"] == "stream"
        && last["name"] == output["name"]
    {
        let added = joined(&output["text"]).unwrap_or_default();
        last["text"] = json!(joined(&last["text"]).unwrap_or_default() + &added);
        return;
    }
    outputs.push(output.clone());
}

/// What each cell last gave, in the order the cells last ran, from a kernel's events. A run that was asked for since and
/// never began is there too, after what the cell gave before it: it takes nothing from that.
pub fn cell_runs(events: &[Value]) -> Vec<CellRun> {
    let mut runs: Vec<(Option<u64>, CellRun)> = Vec::new();
    for event in events {
        let Some(cell) = event["cell"].as_str() else {
            continue;
        };
        let number = event["run"].as_u64();
        let known = runs.iter().rposition(|(known, run)| {
            run.cell == cell && (*known == number || known.is_none() || number.is_none())
        });
        let at = match known {
            // Without a number, a cell that begins, or is let go, is another run of it.
            Some(at)
                if number.is_some()
                    || !(event["type"] == "started"
                        || (event["status"] == "skipped" && runs[at].1.status.is_some())) =>
            {
                at
            }
            _ => {
                runs.push((number, CellRun::of(cell)));
                runs.len() - 1
            }
        };
        runs[at].1.hear(event);
    }
    let last_begun = |cell: &str| {
        runs.iter()
            .rposition(|(_, run)| run.started && run.cell == cell)
    };
    let last = |cell: &str| runs.iter().rposition(|(_, run)| run.cell == cell);
    let told = runs.iter().enumerate().filter(|(at, (_, run))| {
        last_begun(&run.cell) == Some(*at) || last(&run.cell) == Some(*at)
    });
    told.map(|(_, (_, run))| run.clone()).collect()
}

/// Text as a terminal would leave it: no color codes, and a line a carriage return overwrote keeps only its last write.
pub fn plain_text(text: &str) -> String {
    ESCAPES
        .replace_all(text, "")
        .split('\n')
        .map(|line| {
            let line = line.strip_suffix('\r').unwrap_or(line);
            line.rsplit('\r').next().unwrap_or(line)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// One output as text: what a stream wrote, a value as Python prints it, an error with its traceback. A picture, or
/// another form that has no text, is named.
fn output_text(output: &Value) -> String {
    match output["output_type"].as_str() {
        Some("stream") => {
            let text = plain_text(&joined(&output["text"]).unwrap_or_default());
            if output["name"] == "stderr" {
                format!("[stderr]\n{text}")
            } else {
                text
            }
        }
        Some("error") => {
            let name = output["ename"].as_str().unwrap_or("Error");
            let value = plain_text(output["evalue"].as_str().unwrap_or_default());
            let said = if value.is_empty() {
                name.to_owned()
            } else {
                format!("{name}: {value}")
            };
            let traceback = output["traceback"].as_array().map(|lines| {
                let lines: Vec<&str> = lines.iter().filter_map(Value::as_str).collect();
                plain_text(&lines.join("\n"))
            });
            match traceback.filter(|traceback| !traceback.trim().is_empty()) {
                // The last line of a traceback is the error itself, which is what a cut must not lose.
                Some(traceback) if traceback.trim_end().ends_with(&said) => traceback,
                Some(traceback) => format!("{traceback}\n{said}"),
                None => said,
            }
        }
        _ => {
            let Some(data) = output["data"].as_object() else {
                return "[an output of a kind the app does not know]".to_owned();
            };
            let mut parts: Vec<String> = data
                .keys()
                .filter(|kind| kind.starts_with("image/"))
                .map(|kind| format!("[a picture, {kind}]"))
                .collect();
            if let Some(plain) = data.get("text/plain").and_then(joined) {
                parts.push(plain_text(&plain));
            } else if parts.is_empty() {
                // Whatever other text it has, unrendered; and what it is when it has none.
                let text = data.iter().find_map(|(kind, value)| {
                    joined(value).or_else(|| kind.ends_with("json").then(|| value.to_string()))
                });
                let kinds: Vec<&str> = data.keys().map(String::as_str).collect();
                parts.push(text.unwrap_or_else(|| format!("[an output as {}]", kinds.join(", "))));
            }
            parts.join("\n")
        }
    }
}

/// A run's outputs as one text.
fn run_text(run: &CellRun) -> String {
    let mut text = String::new();
    for output in &run.outputs {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&output_text(output));
    }
    text.trim_end().to_owned()
}

/// What cells gave, as a model is told: how each ended and its output as text, in at most `limit` characters of JSON. What
/// failed, and why, comes before the rest: cells that failed share out up to two thirds of the room, and the others what is
/// left, each an even share with what a short one leaves going to the longer ones, cut in its middle.
pub fn told(runs: &[CellRun], limit: usize) -> Vec<Value> {
    let mut said: Vec<Value> = runs
        .iter()
        .map(|run| {
            let going = if run.started { "running" } else { "queued" };
            let status = run.status.as_deref().unwrap_or(going);
            let mut said = json!({ "cell": run.cell, "status": status });
            if let Some(count) = run.count {
                said["count"] = json!(count);
            }
            said
        })
        .collect();
    let written = |value: &Value| js::length(&value.to_string());
    let mut room = limit.saturating_sub(written(&json!(said)));
    let failed =
        |run: &CellRun| matches!(run.status.as_deref(), Some("error" | "dead" | "aborted"));
    for (which, most) in [(true, room * 2 / 3), (false, usize::MAX)] {
        let texts: Vec<(usize, String)> = runs
            .iter()
            .enumerate()
            .filter(|(_, run)| failed(run) == which)
            .map(|(at, run)| (at, run_text(run)))
            .filter(|(_, text)| !text.is_empty())
            .collect();
        // What the field itself takes, and the quotation marks and line ends that take two characters each.
        let lengths: Vec<usize> = texts
            .iter()
            .map(|(_, text)| written(&json!(text)) + r#","output":"#.len())
            .collect();
        for ((at, text), share) in texts.iter().zip(shares(&lengths, room.min(most))) {
            let whole = written(&json!(text)) + r#","output":"#.len();
            let shown = if whole <= share {
                text.clone()
            } else {
                // The note of what was cut takes some forty characters itself.
                let kept = share.saturating_sub(64) * js::length(text) / whole;
                if kept < 40 {
                    continue;
                }
                clip_middle(text, kept)
            };
            room = room.saturating_sub(written(&json!(shown)) + r#","output":"#.len());
            said[*at]["output"] = json!(shown);
        }
    }
    said
}

/// The newest PNG the cells drew, as a data URL, for a model that can look at it. One too large to hand over is left out.
pub fn newest_picture(runs: &[CellRun]) -> Option<String> {
    let png = runs
        .iter()
        .rev()
        .flat_map(|run| run.outputs.iter().rev())
        .find_map(|output| joined(&output["data"]["image/png"]))?;
    let png: String = png.split_whitespace().collect();
    (png.len() <= LARGEST_PICTURE).then(|| format!("data:image/png;base64,{png}"))
}

/// The parts of a notebook's file this reads, each cell as the very text the file has for it.
#[derive(Deserialize)]
struct File<'a> {
    nbformat: Value,
    #[serde(borrow)]
    cells: Vec<&'a RawValue>,
}

/// One cell of a notebook's file: its name, what it holds, and where its text stands.
struct FileCell {
    name: String,
    fields: Value,
    start: usize,
    end: usize,
}

/// A notebook's cells. What is not nbformat 4 is refused with why. A cell goes by its id when it has one of its own, else
/// by `cell-` and a number, as in the Workspace.
fn file_cells(text: &str) -> Result<Vec<FileCell>, String> {
    let file: File = serde_json::from_str(text)
        .map_err(|error| format!("This file is not a notebook the app can read: {error}."))?;
    if file.nbformat.as_f64() != Some(4.0) {
        return Err(format!(
            "This notebook is nbformat {}, and the app reads nbformat 4.",
            file.nbformat
        ));
    }
    let read: Vec<(&RawValue, Value)> = file
        .cells
        .into_iter()
        .map(|raw| Ok((raw, serde_json::from_str(raw.get())?)))
        .collect::<Result<_, serde_json::Error>>()
        .map_err(|error| error.to_string())?;
    // A number never makes a name that is another cell's id.
    let ids: HashSet<String> = read
        .iter()
        .filter_map(|(_, fields)| fields["id"].as_str().map(str::to_owned))
        .collect();
    let mut seen = HashSet::new();
    let mut names = (1_u64..)
        .map(|number| format!("cell-{number}"))
        .filter(|name| !ids.contains(name));
    let mut cells = Vec::new();
    for (raw, fields) in read {
        let id = fields["id"].as_str().unwrap_or_default();
        let name = if id.is_empty() || seen.contains(id) {
            names.next().unwrap_or_default()
        } else {
            id.to_owned()
        };
        seen.insert(name.clone());
        // The cell is a slice of the file, so where it starts is how far it stands from the file's own start.
        let start = raw.get().as_ptr() as usize - text.as_ptr() as usize;
        cells.push(FileCell {
            name,
            fields,
            start,
            end: start + raw.get().len(),
        });
    }
    Ok(cells)
}

/// The code cells of a notebook's file that have something to run, in order: each one's name and code.
pub fn code_cells(text: &str) -> Result<Vec<(String, String)>, String> {
    Ok(file_cells(text)?
        .into_iter()
        .filter(|cell| cell.fields["cell_type"] == "code")
        .filter_map(|cell| Some((cell.name, joined(&cell.fields["source"])?)))
        .filter(|(_, code)| !code.trim().is_empty())
        .collect())
}

/// The language a notebook says its cells are written in, in lower case, or python when it does not say.
pub fn language_of(text: &str) -> String {
    let file: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let metadata = &file["metadata"];
    [
        &metadata["kernelspec"]["language"],
        &metadata["language_info"]["name"],
    ]
    .into_iter()
    .filter_map(Value::as_str)
    .find(|name| !name.is_empty())
    .unwrap_or("python")
    .to_lowercase()
}

/// One level of a file's indentation: the space before its first key, or a single space when that does not show.
fn indent_of(text: &str) -> &str {
    let after = text.trim_start().strip_prefix('{').unwrap_or_default();
    let line = after
        .trim_start_matches('\r')
        .strip_prefix('\n')
        .unwrap_or_default();
    let space = &line[..line.len() - line.trim_start_matches([' ', '\t']).len()];
    if space.is_empty() { " " } else { space }
}

/// A cell's text for the file, laid out as the file is: on one line, or indented from `depth`.
fn cell_text(fields: &Value, depth: Option<&str>, indent: &str) -> Result<String, String> {
    let Some(depth) = depth else {
        return Ok(fields.to_string());
    };
    let mut written = Vec::new();
    let layout = serde_json::ser::PrettyFormatter::with_indent(indent.as_bytes());
    let mut writer = serde_json::Serializer::with_formatter(&mut written, layout);
    fields
        .serialize(&mut writer)
        .map_err(|error| error.to_string())?;
    let text = String::from_utf8(written).map_err(|error| error.to_string())?;
    // A line's end inside a string is written `\n`, so these are only the layout's.
    Ok(text.replace('\n', &format!("\n{depth}")))
}

/// A notebook's file with what its cells gave, and which cells took it. `ran` is runs in the order they were asked for, each
/// with the code that ran. A cell takes what the last run of the source it has in the file gave, and keeps the outputs it
/// has when there is none, or when it never began. Everything else in the file stays as it was, to the byte.
pub fn with_outputs(
    text: &str,
    ran: &[(CellRun, String)],
) -> Result<(String, Vec<String>), String> {
    let indent = indent_of(text);
    let mut written = String::with_capacity(text.len());
    let mut kept = Vec::new();
    let mut from = 0;
    for cell in file_cells(text)? {
        if cell.fields["cell_type"] != "code" {
            continue;
        }
        let source = joined(&cell.fields["source"]);
        let last = ran.iter().rev().find(|(run, code)| {
            run.cell == cell.name
                && run.started
                && run.status.is_some()
                && source.as_deref() == Some(code.as_str())
        });
        let Some((run, _)) = last else { continue };
        let mut fields = cell.fields;
        fields["execution_count"] = json!(run.count);
        fields["outputs"] = json!(run.outputs);
        let before = &text[..cell.start];
        let depth = before
            .rfind('\n')
            .map(|at| &before[at + 1..])
            .filter(|space| space.trim().is_empty());
        written.push_str(&text[from..cell.start]);
        written.push_str(&cell_text(&fields, depth, indent)?);
        from = cell.end;
        kept.push(cell.name);
    }
    written.push_str(&text[from..]);
    Ok((written, kept))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stream(cell: &str, name: &str, text: &str) -> Value {
        json!({ "type": "output", "cell": cell, "output": { "output_type": "stream", "name": name, "text": text } })
    }

    fn finished(cell: &str, status: &str, count: Option<u64>) -> Value {
        json!({ "type": "finished", "cell": cell, "status": status, "count": count })
    }

    #[test]
    fn events_become_what_each_cell_last_gave() {
        let runs = cell_runs(&[
            json!({ "type": "started", "cell": "a" }),
            stream("a", "stdout", "old"),
            finished("a", "ok", Some(1)),
            json!({ "type": "state", "state": "idle" }),
            json!({ "type": "started", "cell": "b" }),
            stream("b", "stdout", "10%"),
            json!({ "type": "clear", "cell": "b", "wait": true }),
            stream("b", "stdout", "20%"),
            stream("b", "stdout", " done"),
            stream("b", "stderr", "warned"),
            finished("b", "ok", Some(2)),
            json!({ "type": "started", "cell": "a" }),
            stream("a", "stdout", "new"),
            json!({ "type": "clear", "cell": "a", "wait": false }),
        ]);
        let names: Vec<&str> = runs.iter().map(|run| run.cell.as_str()).collect();
        assert_eq!(names, ["b", "a"]);
        assert_eq!(
            runs[0].outputs,
            [
                json!({ "output_type": "stream", "name": "stdout", "text": "20% done" }),
                json!({ "output_type": "stream", "name": "stderr", "text": "warned" }),
            ]
        );
        assert_eq!(
            (runs[0].status.as_deref(), runs[0].count),
            (Some("ok"), Some(2))
        );
        assert_eq!(
            (runs[1].status.as_deref(), runs[1].outputs.len()),
            (None, 0)
        );
    }

    #[test]
    fn a_skipped_cell_does_not_answer_with_what_it_gave_before() {
        let runs = cell_runs(&[
            json!({ "type": "started", "cell": "a" }),
            stream("a", "stdout", "earlier"),
            finished("a", "ok", Some(1)),
            finished("a", "skipped", None),
        ]);
        assert_eq!(
            told(&runs, 1_000),
            [
                json!({ "cell": "a", "status": "ok", "count": 1, "output": "earlier" }),
                json!({ "cell": "a", "status": "skipped" })
            ]
        );
    }

    #[test]
    fn a_run_is_told_from_another_of_its_cell_by_its_number() {
        let event = |kind: &str, run: u64, more: Value| {
            let mut event = json!({ "type": kind, "cell": "train", "run": run });
            for (field, value) in more.as_object().unwrap() {
                event[field] = value.clone();
            }
            event
        };
        let runs = cell_runs(&[
            event("started", 1, json!({ "code": "fit(1)" })),
            event(
                "output",
                1,
                json!({ "output": { "output_type": "stream", "name": "stdout", "text": "0.93" } }),
            ),
            event("finished", 1, json!({ "status": "ok", "count": 1 })),
            event("started", 2, json!({ "code": "fit(2)" })),
            event("finished", 2, json!({ "status": "error", "count": 2 })),
            // Asked for again, in a kernel that is gone.
            event("finished", 3, json!({ "status": "dead" })),
        ]);
        let told: Vec<(Option<&str>, Option<&str>)> = runs
            .iter()
            .map(|run| (run.code.as_deref(), run.status.as_deref()))
            .collect();
        assert_eq!(
            told,
            [(Some("fit(2)"), Some("error")), (None, Some("dead"))]
        );
    }

    #[test]
    fn of_very_many_cells_the_one_that_failed_says_why() {
        let mut events = Vec::new();
        for at in 0..64 {
            let cell = format!("{at:08}-0000-4000-8000-000000000000");
            events.push(json!({ "type": "started", "cell": cell }));
            if at == 40 {
                let traceback =
                    format!("{}\nValueError: \"shape\" mismatch", "frame\n".repeat(400));
                events.push(json!({ "type": "output", "cell": cell, "output": { "output_type": "error", "ename": "ValueError", "evalue": "\"shape\" mismatch", "traceback": [traceback] } }));
                events.push(finished(&cell, "error", Some(at)));
            } else {
                events.push(stream(&cell, "stdout", &"\"quoted\"\n".repeat(80)));
                events.push(finished(&cell, "ok", Some(at)));
            }
        }
        let said = told(&cell_runs(&events), 7_000);
        assert!(js::length(&json!(said).to_string()) <= 7_000);
        assert_eq!(said.len(), 64);
        let why = said[40]["output"].as_str().unwrap();
        assert!(why.ends_with("ValueError: \"shape\" mismatch"), "{why}");
    }

    #[test]
    fn a_model_reads_text_values_errors_and_that_there_is_a_picture() {
        let output = |output: Value| json!({ "type": "output", "cell": "a", "output": output });
        let runs = cell_runs(&[
            json!({ "type": "started", "cell": "a" }),
            stream(
                "a",
                "stdout",
                "\u{1b}[31mred\u{1b}[0m\nstep 1\rstep 2\r\nend\n",
            ),
            output(
                json!({ "output_type": "execute_result", "data": { "text/html": "<b>3</b>", "text/plain": ["3", ""] } }),
            ),
            output(
                json!({ "output_type": "display_data", "data": { "image/png": "QUJD\nREVG", "text/plain": "<Figure size 640x480>" } }),
            ),
            output(
                json!({ "output_type": "error", "ename": "ValueError", "evalue": "no", "traceback": ["Traceback", "\u{1b}[31mValueError\u{1b}[0m: no"] }),
            ),
        ]);
        assert_eq!(
            told(&runs, 1000)[0]["output"],
            "red\nstep 2\nend\n3\n[a picture, image/png]\n<Figure size 640x480>\nTraceback\nValueError: no"
        );
        assert_eq!(
            newest_picture(&runs).as_deref(),
            Some("data:image/png;base64,QUJDREVG")
        );
        assert_eq!(newest_picture(&runs[..0]), None);
    }

    #[test]
    fn one_answer_is_shared_out_and_a_long_output_keeps_its_end() {
        let long = format!("{}the error itself", "x".repeat(5_000));
        let runs = cell_runs(&[
            json!({ "type": "started", "cell": "short" }),
            stream("short", "stdout", "ok"),
            json!({ "type": "started", "cell": "long" }),
            stream("long", "stdout", &long),
        ]);
        let said = told(&runs, 1_000);
        assert_eq!(said[0]["output"], "ok");
        let output = said[1]["output"].as_str().unwrap();
        assert!(output.ends_with("the error itself"));
        assert!((700..1_000).contains(&output.len()), "{}", output.len());
    }

    const NOTEBOOK: &str = r#"{
 "cells": [
  {
   "cell_type": "markdown",
   "id": "words",
   "metadata": {"odd":  1.0},
   "source": ["Hi"]
  },
  {
   "cell_type": "code",
   "execution_count": 7,
   "id": "one",
   "metadata": {},
   "outputs": [],
   "source": ["x = 1\n", "x"]
  },
  {
   "cell_type": "code",
   "execution_count": null,
   "metadata": {},
   "outputs": [],
   "source": "y"
  },
  {
   "cell_type": "code",
   "execution_count": null,
   "id": "empty",
   "metadata": {},
   "outputs": [],
   "source": []
  }
 ],
 "metadata": {},
 "nbformat": 4,
 "nbformat_minor": 5
}
"#;

    #[test]
    fn a_files_code_cells_are_named_as_in_the_workspace() {
        let cells = code_cells(NOTEBOOK).unwrap();
        assert_eq!(
            cells,
            [
                ("one".to_owned(), "x = 1\nx".to_owned()),
                ("cell-1".to_owned(), "y".to_owned()),
            ]
        );
        assert!(
            code_cells("not json")
                .unwrap_err()
                .contains("not a notebook")
        );
        let old = code_cells(r#"{"nbformat":3,"cells":[]}"#).unwrap_err();
        assert!(old.contains("nbformat 3"), "{old}");
    }

    #[test]
    fn a_number_never_names_a_cell_as_another_cells_id_does() {
        let text = r#"{"nbformat":4,"cells":[
            {"cell_type":"code","source":"a"},
            {"cell_type":"code","id":"cell-2","source":"b"},
            {"cell_type":"code","source":"c"}]}"#;
        let names: Vec<String> = code_cells(text)
            .unwrap()
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(names, ["cell-1", "cell-2", "cell-3"]);
    }

    #[test]
    fn a_cell_keeps_its_outputs_when_the_run_never_began() {
        let compact = r#"{"cells":[{"cell_type":"code","id":"one","source":"1","outputs":["kept"],"execution_count":2}],"nbformat":4}"#;
        for status in ["dead", "skipped"] {
            let runs = cell_runs(&[finished("one", status, None)]);
            assert!(!runs[0].started);
            let kept = with_outputs(compact, &[(runs[0].clone(), "1".to_owned())]).unwrap();
            assert_eq!(kept, (compact.to_owned(), vec![]), "{status}");
        }
        assert_eq!(
            told(&[CellRun::of("one")], 100),
            [json!({ "cell": "one", "status": "queued" })]
        );
    }

    #[test]
    fn a_cell_run_twice_keeps_what_the_code_it_has_gave() {
        let compact =
            r#"{"cells":[{"cell_type":"code","id":"one","source":"1","outputs":[]}],"nbformat":4}"#;
        let ran = |code: &str, says: &str| {
            let mut run = CellRun::of("one");
            run.hear(&json!({ "type": "started" }));
            run.hear(&stream("one", "stdout", says));
            run.hear(&finished("one", "ok", Some(1)));
            (run, code.to_owned())
        };
        let (text, _) = with_outputs(
            compact,
            &[ran("1", "first"), ran("1", "last"), ran("2", "other")],
        )
        .unwrap();
        assert!(text.contains("last") && !text.contains("other"), "{text}");
    }

    #[test]
    fn outputs_go_into_the_file_only_beside_the_code_that_gave_them() {
        let ran = |cell: &str, code: &str| {
            let runs = cell_runs(&[
                json!({ "type": "started", "cell": cell }),
                stream(cell, "stdout", "1\n"),
                finished(cell, "ok", Some(3)),
            ]);
            (runs[0].clone(), code.to_owned())
        };
        let (text, kept) =
            with_outputs(NOTEBOOK, &[ran("one", "x = 1\nx"), ran("cell-1", "z")]).unwrap();
        assert_eq!(kept, ["one"]);
        let expected = NOTEBOOK.replacen(
            r#"   "execution_count": 7,
   "id": "one",
   "metadata": {},
   "outputs": [],
   "source": ["x = 1\n", "x"]"#,
            r#"   "execution_count": 3,
   "id": "one",
   "metadata": {},
   "outputs": [
    {
     "output_type": "stream",
     "name": "stdout",
     "text": "1\n"
    }
   ],
   "source": [
    "x = 1\n",
    "x"
   ]"#,
            1,
        );
        assert_eq!(text, expected);
        // A file on one line stays on one line, and nothing to keep changes nothing.
        let compact =
            r#"{"cells":[{"cell_type":"code","id":"one","source":"1","outputs":[]}],"nbformat":4}"#;
        let (text, _) = with_outputs(compact, &[ran("one", "1")]).unwrap();
        assert!(
            !text.contains('\n') && text.contains(r#""execution_count":3"#),
            "{text}"
        );
        assert_eq!(
            with_outputs(NOTEBOOK, &[]).unwrap(),
            (NOTEBOOK.to_owned(), vec![])
        );
    }
}
