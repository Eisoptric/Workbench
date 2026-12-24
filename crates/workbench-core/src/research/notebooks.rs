//! Kernels for a project's notebooks. The person runs a cell from the Workspace the way they run a terminal command, and
//! the assistant runs one with `research_notebook` and reads what it gave. Either way this records no run and is no
//! research record. A small helper in the project's own Python holds the kernel and speaks JSON lines;
//! `docs/research-contract.md` says the routes and the events.
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::sync::{Mutex as AsyncMutex, mpsc, watch};
use tokio::task::JoinSet;
use workbench_domain::new_id;
use workbench_domain::notebook::{
    CellRun, cell_runs, code_cells, language_of, newest_picture, told, with_outputs,
};
use workbench_domain::research::{BY_ASSISTANT, sha256_hex};
use workbench_tools::{force, in_own_group, terminate};

use super::source::NOTEBOOK_OPEN_LIMIT;
use crate::records::text;
use crate::{CoreError, Kernel, locked};

/// The helper that holds a kernel. It goes to the interpreter with `-c`, as its standard input carries commands.
const HELPER: &str = include_str!("notebook.py");
/// How much output one run of one cell keeps, as stored JSON. Past it, a note says what happened.
const MAX_CELL_OUTPUT: usize = 2 * 1024 * 1024;
/// The longest line read from the helper. Anything longer is left out like output past the limit.
const MAX_LINE: u64 = 8 * 1024 * 1024;
/// How many bytes of events are kept for a client reconnecting.
const KEPT_EVENTS: usize = 16 * 1024 * 1024;
/// How much of the helper's standard error is kept, to say why it ended.
const KEPT_ERRORS: usize = 4 * 1024;
/// How long the helper gets to end its kernel when asked, and then how long a signal gets before force.
const STOP_GRACE: Duration = Duration::from_secs(4);
const SIGNAL_GRACE: Duration = Duration::from_secs(1);
/// How many characters of what cells gave one answer to the assistant takes: under what a model is sent of one tool's
/// result, so that nothing is cut from it a second time.
const ANSWER_CHARS: usize = 6_000;
/// How much of the code that ran is quoted when the file has other code for its cell.
const CODE_SHOWN: usize = 200;
/// How often a wait for cells looks whether the turn was stopped.
const WAIT_STEP: Duration = Duration::from_secs(1);
/// What the assistant is told of cells that go on after its wait for them.
const GOING_ON: &str = "Not all of them have ended, and they go on. research_read what=notebook shows what has come since, and action=interrupt stops the running one.";
/// How often the outputs are written again when the notebook's file changed in between.
const KEEP_TRIES: usize = 3;

/// A notebook a request names.
#[derive(Clone, Debug)]
struct Place {
    file: PathBuf,
    /// Its path in the folder the request works in, as clients name it.
    relative: String,
    /// The folder it is run for: the project's, or a chat's own copy of it.
    source: PathBuf,
    /// What its kernel is held under.
    key: (String, String),
}

/// A cell to run: the client's name for it, and its code.
type Cell = (String, String);

/// One run of a cell, from when it is asked for until it has ended. A cell may be asked for again before that, so its name
/// does not tell its runs apart.
#[derive(Debug)]
struct CellAsked {
    number: u64,
    cell: String,
    code: String,
    /// Whether the assistant asked for it. What such a run gives is the runtime's to keep in the notebook's file. The editor
    /// that asked for one of the person's keeps what it gives.
    by_assistant: bool,
}

impl CellAsked {
    /// An event about this run.
    fn event(&self, kind: &str) -> Value {
        let mut event = json!({ "type": kind, "cell": self.cell, "run": self.number });
        if self.by_assistant {
            event["by"] = json!(BY_ASSISTANT);
        }
        event
    }
}

/// The kernels this runtime holds, by project and the notebook's path in it. A notebook in a chat's own copy of the
/// project goes by its whole path, as it is another file.
#[derive(Debug, Default)]
pub(super) struct Notebooks {
    open: Mutex<HashMap<(String, String), Arc<Held>>>,
}

/// One helper and what is known of its kernel.
#[derive(Debug)]
struct Held {
    id: String,
    pid: Option<u32>,
    /// The notebook it is for, which may be renamed while it runs.
    place: Mutex<Place>,
    /// Whether the person ran something in it, and whether they have closed the notebook since: then it ends with the last
    /// cell that the assistant waits for.
    used: AtomicBool,
    closing: AtomicBool,
    input: AsyncMutex<Option<ChildStdin>>,
    log: Mutex<Log>,
    /// Moves on when the log does.
    moved: watch::Sender<u64>,
}

/// The kernel's state, and its events still kept for a client reconnecting.
#[derive(Debug)]
struct Log {
    state: &'static str,
    python: String,
    message: Option<String>,
    missing: Vec<String>,
    running: Option<CellAsked>,
    /// The number of the event the running cell began with, for a client to follow it from there.
    running_from: Option<u64>,
    /// The event that each cell last began with, by its name, and whether the assistant ran it: an editor that was away tells
    /// by it whose outputs of a cell are the newer.
    ran: BTreeMap<String, (u64, bool)>,
    queued: Vec<CellAsked>,
    /// How many runs have been asked for, which is the number of the newest.
    asked: u64,
    /// What each of the assistant's runs has given, until it is collected. The events may be let go before that.
    gathered: BTreeMap<u64, CellRun>,
    events: VecDeque<(u64, String)>,
    size: usize,
    next: u64,
    /// What the running cell's output has used of its limit, and whether it went past it.
    spent: usize,
    over: bool,
    /// The helper has ended, so nothing more will come.
    ended: bool,
}

impl Log {
    /// The log of a helper just started with `python`.
    fn new(python: String) -> Self {
        Self {
            state: "starting",
            python,
            message: None,
            missing: Vec::new(),
            running: None,
            running_from: None,
            ran: BTreeMap::new(),
            queued: Vec::new(),
            asked: 0,
            gathered: BTreeMap::new(),
            events: VecDeque::new(),
            size: 0,
            next: 0,
            spent: 0,
            over: false,
            ended: false,
        }
    }

    /// Whether this helper can still take a cell. One that said a package is missing or failed is about to end.
    fn takes_cells(&self) -> bool {
        !self.ended && !matches!(self.state, "missing" | "failed")
    }

    /// Keeps an event, letting the oldest go past the limit: a client that missed them is told.
    fn push(&mut self, mut event: Value) {
        let run = event["run"].as_u64();
        if let Some(run) = run.and_then(|run| self.gathered.get_mut(&run)) {
            run.hear(&event);
        }
        event["seq"] = json!(self.next);
        let line = event.to_string();
        self.size += line.len();
        self.events.push_back((self.next, line));
        self.next += 1;
        while self.size > KEPT_EVENTS && self.events.len() > 1 {
            if let Some((_, oldest)) = self.events.pop_front() {
                self.size -= oldest.len();
            }
        }
    }

    /// The kernel's state as clients see it.
    fn view(&self, id: &str) -> Value {
        json!({
            "kernel": id,
            "state": self.state,
            "python": self.python,
            "message": self.message,
            "missing": self.missing,
            "running": self.running.as_ref().map(|run| &run.cell),
            "runningFrom": self.running_from,
            "queued": self.queued.iter().map(|run| &run.cell).collect::<Vec<_>>(),
            "seq": self.next,
        })
    }

    /// Tells clients the state moved.
    fn push_state(&mut self, id: &str) {
        let mut event = self.view(id);
        event["type"] = json!("state");
        self.push(event);
    }

    /// The state of a kernel that can run: busy with what it has been given, or idle.
    fn working_state(&self) -> &'static str {
        if self.running.is_some() || !self.queued.is_empty() {
            "busy"
        } else {
            "idle"
        }
    }

    /// Takes a cell that is asked for: it waits its turn, or is let go at once when no cell can run any more. Answers with
    /// the number of its run.
    fn ask(&mut self, id: &str, cell: &str, code: &str, by_assistant: bool) -> u64 {
        self.asked += 1;
        let number = self.asked;
        if by_assistant {
            self.gathered.insert(number, CellRun::of(cell));
        }
        self.queued.push(CellAsked {
            number,
            cell: cell.to_owned(),
            code: code.to_owned(),
            by_assistant,
        });
        if !self.takes_cells() {
            self.let_go();
        } else if self.state == "idle" {
            self.state = "busy";
        }
        self.push_state(id);
        number
    }

    /// Takes out the run the helper means by a cell's name. It works through cells in order, so among those waiting it is the
    /// one asked for first.
    fn next_of(&mut self, cell: &str) -> CellAsked {
        match self.queued.iter().position(|run| run.cell == cell) {
            Some(at) => self.queued.remove(at),
            None => CellAsked {
                number: 0,
                cell: cell.to_owned(),
                code: String::new(),
                by_assistant: false,
            },
        }
    }

    /// Whether a cell that the assistant asked for is running, or waits for its turn.
    fn assistant_waits(&self) -> bool {
        self.running
            .iter()
            .chain(&self.queued)
            .any(|run| run.by_assistant)
    }

    /// Keeps an output of the running cell.
    fn push_output(&mut self, output: Value) {
        if let Some(run) = &self.running {
            let mut event = run.event("output");
            event["output"] = output;
            self.push(event);
        }
    }

    /// Output past the limit is dropped, with one note saying so where the output would have been.
    fn note_cut(&mut self) {
        self.over = true;
        let limit = MAX_CELL_OUTPUT / (1024 * 1024);
        let note = format!(
            "The app kept the first {limit} MB of this cell's output and left out the rest. The cell itself went on. To keep more, write it to a file."
        );
        self.push_output(json!({
            "output_type": "display_data",
            "data": { "text/plain": note },
            "metadata": { "workbench": { "truncated": true } },
        }));
    }

    /// One output of the running cell, cut to what its limit leaves.
    fn keep_output(&mut self, mut output: Value) {
        if self.over {
            return;
        }
        let size = output.to_string().len();
        let room = MAX_CELL_OUTPUT.saturating_sub(self.spent);
        if size <= room {
            self.spent += size;
            self.push_output(output);
            return;
        }
        // Text can keep its start. An image or a table is left out whole.
        if text(&output, "output_type") == "stream" {
            let whole = text(&output, "text");
            let mut end = room.min(whole.len());
            while !whole.is_char_boundary(end) {
                end -= 1;
            }
            if end > 0 {
                output["text"] = json!(whole[..end]);
                self.push_output(output);
            }
        }
        self.note_cut();
    }

    /// One line from the helper. A line that is not an event is not the helper's, and is ignored.
    fn hear(&mut self, id: &str, line: &[u8]) {
        let Ok(message) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let cell = text(&message, "cell").to_owned();
        match text(&message, "event") {
            "ready" => {
                self.python = text(&message, "python").to_owned();
                self.state = self.working_state();
                self.push_state(id);
            }
            "missing" => {
                self.missing = message
                    .get("packages")
                    .and_then(Value::as_array)
                    .map(|names| {
                        names
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_owned)
                            .collect()
                    })
                    .unwrap_or_default();
                self.state = "missing";
                self.message = Some(format!(
                    "{} does not have {}, so cells cannot run. The notebook still opens, edits and saves. Install the Notebooks kit under Environment, then run again.",
                    self.python,
                    self.missing.join(" or ")
                ));
                // Nothing will run, so what waited is let go now, in the same step: the state never says missing
                // while cells still look queued.
                self.let_go();
                self.push_state(id);
            }
            "failed" => {
                self.state = "failed";
                self.message = Some(text(&message, "message").to_owned());
                self.let_go();
                self.push_state(id);
            }
            "started" => {
                let run = self.next_of(&cell);
                let mut event = run.event("started");
                // Whoever shows the cell can tell whether this is what it has.
                event["code"] = json!(run.code);
                self.ran
                    .insert(run.cell.clone(), (self.next, run.by_assistant));
                self.running = Some(run);
                self.running_from = Some(self.next);
                self.spent = 0;
                self.over = false;
                self.state = "busy";
                self.push(event);
                self.push_state(id);
            }
            "output" => {
                let output = message.get("output").cloned().unwrap_or(Value::Null);
                self.keep_output(output);
            }
            "clear" => {
                self.spent = 0;
                self.over = false;
                if let Some(run) = &self.running {
                    let mut event = run.event("clear");
                    event["wait"] = message["wait"].clone();
                    self.push(event);
                }
            }
            "finished" => {
                let run = match self.running.take_if(|run| run.cell == cell) {
                    Some(run) => {
                        self.running_from = None;
                        run
                    }
                    None => self.next_of(&cell),
                };
                if self.state == "busy" {
                    self.state = self.working_state();
                }
                let mut event = run.event("finished");
                event["status"] = message["status"].clone();
                event["count"] = message["count"].clone();
                self.push(event);
                self.push_state(id);
            }
            "restarted" => {
                self.state = self.working_state();
                self.message = None;
                self.push_state(id);
            }
            "dead" => {
                self.state = "dead";
                self.running = None;
                self.running_from = None;
                self.message = Some(
                    "The kernel stopped by itself, and what it held in memory is gone. Restart it to run cells again."
                        .to_owned(),
                );
                self.push_state(id);
            }
            _ => {}
        }
    }

    /// Cells that were waiting when the helper ended do not run. Whoever watches is told, so none stays waiting.
    fn let_go(&mut self) {
        self.running_from = None;
        let going = self.running.take().map(|run| (run, "aborted"));
        let waiting = std::mem::take(&mut self.queued);
        for (run, status) in going
            .into_iter()
            .chain(waiting.into_iter().map(|run| (run, "skipped")))
        {
            let mut event = run.event("finished");
            event["status"] = json!(status);
            event["count"] = Value::Null;
            self.push(event);
        }
    }

    /// The helper has ended. Unless it said why, what it wrote last says.
    fn end(&mut self, id: &str, errors: &[u8]) {
        self.let_go();
        if !matches!(self.state, "missing" | "failed") {
            if !matches!(self.state, "stopping") {
                let said = String::from_utf8_lossy(errors);
                let said = said.trim();
                self.message = Some(if said.is_empty() {
                    "The kernel's helper ended.".to_owned()
                } else {
                    format!("The kernel's helper ended:\n{said}")
                });
            }
            self.state = "stopped";
        } else if self.state == "failed" && !errors.is_empty() {
            let said = String::from_utf8_lossy(errors);
            let reason = self.message.take().unwrap_or_default();
            self.message = Some(format!("{reason}\n{}", said.trim()));
        }
        self.ended = true;
        self.push_state(id);
        self.push(json!({ "type": "ended" }));
    }
}

impl Held {
    /// Runs `change` on the log and tells whoever watches.
    fn with_log<T>(&self, change: impl FnOnce(&mut Log) -> T) -> T {
        let answer = change(&mut locked(&self.log));
        self.moved.send_modify(|count| *count += 1);
        answer
    }

    /// The kernel's state as clients see it.
    fn view(&self) -> Value {
        locked(&self.log).view(&self.id)
    }

    /// Whether this helper can still take a cell.
    fn usable(&self) -> bool {
        locked(&self.log).takes_cells()
    }

    /// The notebook it is for, where that is now.
    fn place(&self) -> Place {
        locked(&self.place).clone()
    }

    /// Sends one command. A helper that has gone cannot take it, and its end says so to whoever watches.
    async fn tell(&self, command: &Value) {
        send(&mut *self.input.lock().await, command).await;
    }

    /// Waits for the helper to end, for up to `time`, and says whether it did.
    async fn ended_within(&self, time: Duration) -> bool {
        let mut moved = self.moved.subscribe();
        tokio::time::timeout(time, async {
            while !locked(&self.log).ended {
                if moved.changed().await.is_err() {
                    return;
                }
            }
        })
        .await
        .is_ok()
    }

    /// Ends the helper and with it the kernel: asked, then signalled, then by force.
    async fn end(&self) {
        self.with_log(|log| {
            if log.takes_cells() {
                log.state = "stopping";
            }
        });
        self.tell(&json!({ "op": "stop" })).await;
        if self.ended_within(STOP_GRACE).await {
            return;
        }
        let Some(pid) = self.pid else { return };
        terminate(pid);
        if !self.ended_within(SIGNAL_GRACE).await {
            force(pid);
            self.ended_within(SIGNAL_GRACE).await;
        }
    }

    /// The events from `cursor`, where to read next, whether some were let go first, and whether the helper has ended.
    fn events_from(&self, cursor: u64) -> (Vec<String>, u64, bool, bool) {
        let log = locked(&self.log);
        let first = log.events.front().map_or(log.next, |(seq, _)| *seq);
        let lines = log
            .events
            .iter()
            .filter(|(seq, _)| *seq >= cursor)
            .map(|(_, line)| line.clone())
            .collect();
        (lines, log.next, cursor < first, log.ended)
    }

    /// Queues cells to run in order, for the assistant or for the person, and answers with the number of each one's run.
    async fn queue(&self, cells: &[Cell], by_assistant: bool) -> Vec<u64> {
        let mut numbers = Vec::with_capacity(cells.len());
        {
            // Held for all of them: the helper takes cells in the order in which they are numbered, and somebody else may
            // be asking for the same cell just now.
            let mut input = self.input.lock().await;
            for (cell, code) in cells {
                numbers.push(self.with_log(|log| log.ask(&self.id, cell, code, by_assistant)));
                let command = json!({ "op": "run", "cell": cell, "code": code });
                send(&mut input, &command).await;
            }
        }
        // A helper that ended meanwhile cannot take them, and nothing else would say so.
        self.with_log(|log| {
            if log.ended {
                log.let_go();
                log.push_state(&self.id);
            }
        });
        numbers
    }

    /// What these runs of the assistant's have given so far, in the order they were asked for. None once they are collected.
    fn so_far(&self, numbers: &[u64]) -> Vec<CellRun> {
        let log = locked(&self.log);
        let given = numbers.iter().filter_map(|number| log.gathered.get(number));
        given.cloned().collect()
    }

    /// Waits until each of these runs has ended, and collects what they gave.
    async fn until_done(&self, numbers: &[u64]) -> Vec<CellRun> {
        let mut moved = self.moved.subscribe();
        loop {
            moved.borrow_and_update();
            {
                let mut log = locked(&self.log);
                let going = numbers
                    .iter()
                    .filter_map(|number| log.gathered.get(number))
                    .any(|run| run.status.is_none());
                if !going {
                    let collected = numbers
                        .iter()
                        .filter_map(|number| log.gathered.remove(number));
                    return collected.collect();
                }
            }
            // The log is never dropped while this holds it, so it always moves on: a helper that ends lets go of every run.
            let _ = moved.changed().await;
        }
    }
}

/// Writes one command to a helper, letting go of the pipe of one that has gone.
async fn send(input: &mut Option<ChildStdin>, command: &Value) {
    if let Some(pipe) = input.as_mut() {
        let line = format!("{command}\n");
        if pipe.write_all(line.as_bytes()).await.is_err() || pipe.flush().await.is_err() {
            input.take();
        }
    }
}

/// What a cell that ran with other code than the file has for it says of that, for the assistant: it has the file to go by,
/// and the person may have run what they have not saved.
fn note_other_code(cells: &mut [Value], runs: &[CellRun], content: &str) {
    let Ok(written) = code_cells(content) else {
        return;
    };
    for (told, run) in cells.iter_mut().zip(runs) {
        let Some(ran) = &run.code else { continue };
        let there = written.iter().find(|(name, _)| *name == run.cell);
        if there.is_some_and(|(_, code)| code == ran) {
            continue;
        }
        let shown: String = ran.trim().chars().take(CODE_SHOWN).collect();
        told["ran"] = json!(shown);
        told["note"] = json!(if there.is_some() {
            "The file has other code for this cell: it was changed after this run, or was run without being saved. The output is of what `ran` begins with."
        } else {
            "The file has no such code cell now. The output is of what `ran` begins with."
        });
    }
}

/// The cells of an assistant's request. One without code runs what the file has for it, and a request that names none
/// runs every code cell of the file in order.
async fn cells_asked(place: &Place, cells: Option<&Value>) -> Result<Vec<Cell>, CoreError> {
    let refused = |message: String| CoreError::new(400, message);
    let asked = match cells {
        None => None,
        Some(cells) => Some(
            cells
                .as_array()
                .filter(|cells| !cells.is_empty())
                .ok_or_else(|| {
                    refused(
                        "\"cells\" is a list of the cells to run. Leave it out to run them all."
                            .to_owned(),
                    )
                })?,
        ),
    };
    if let Some(cells) = asked
        && cells.iter().all(|cell| cell["code"].is_string())
    {
        return named_cells(cells);
    }
    let written = tokio::fs::read_to_string(&place.file).await?;
    let written = code_cells(&written).map_err(refused)?;
    let Some(asked) = asked else {
        if written.is_empty() {
            return Err(refused(
                "This notebook has no code cells with something to run.".to_owned(),
            ));
        }
        return Ok(written);
    };
    let mut cells = Vec::new();
    for cell in asked {
        let name = text(cell, "cell");
        let code = match cell["code"].as_str() {
            Some(code) => code.to_owned(),
            None => written
                .iter()
                .find(|(known, _)| known == name)
                .map(|(_, code)| code.clone())
                .ok_or_else(|| {
                    let known: Vec<&str> = written.iter().map(|(name, _)| name.as_str()).collect();
                    refused(format!(
                        "The notebook has no code cell \"{name}\". Its cells: {}.",
                        known.join(", ")
                    ))
                })?,
        };
        cells.push(json!({ "cell": name, "code": code }));
    }
    named_cells(&cells)
}

/// Cells given with their name and code, each of which has to have a name.
fn named_cells(cells: &[Value]) -> Result<Vec<Cell>, CoreError> {
    let named: Vec<Cell> = cells
        .iter()
        .map(|item| (text(item, "cell").to_owned(), text(item, "code").to_owned()))
        .collect();
    if named.is_empty() || named.iter().any(|(cell, _)| cell.is_empty()) {
        return Err(CoreError::new(
            400,
            "Name the cells to run, each with \"cell\" and \"code\".",
        ));
    }
    Ok(named)
}

/// An answer for the assistant: the kernel's state, what the cells gave as text, and the newest picture among it, which
/// goes to the model as a picture.
fn answer_of(held: &Held, runs: &[CellRun]) -> Value {
    let mut answer = held.view();
    answer["cells"] = json!(told(runs, ANSWER_CHARS));
    if let Some(picture) = newest_picture(runs) {
        answer["image"] = json!(picture);
    }
    answer
}

/// The rest of a line too long to take, up to and including its end.
async fn skip_line(reader: &mut BufReader<ChildStdout>) {
    loop {
        let Ok(chunk) = reader.fill_buf().await else {
            return;
        };
        if chunk.is_empty() {
            return;
        }
        let (used, found) = match chunk.iter().position(|byte| *byte == b'\n') {
            Some(at) => (at + 1, true),
            None => (chunk.len(), false),
        };
        reader.consume(used);
        if found {
            return;
        }
    }
}

/// Keeps the end of what a stream writes, for as long as it stays open. A kernel's own stderr ends up here too.
async fn keep_tail(mut stream: impl AsyncRead + Unpin, tail: Arc<Mutex<Vec<u8>>>) {
    let mut chunk = [0_u8; 4096];
    while let Ok(read) = stream.read(&mut chunk).await {
        if read == 0 {
            return;
        }
        let mut kept = locked(&tail);
        kept.extend_from_slice(&chunk[..read]);
        let extra = kept.len().saturating_sub(KEPT_ERRORS);
        kept.drain(..extra);
    }
}

/// Reads the helper's events until it ends, and then reaps it.
async fn follow(held: Arc<Held>, mut child: Child, stdout: ChildStdout, tail: Arc<Mutex<Vec<u8>>>) {
    let mut reader = BufReader::new(stdout);
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = (&mut reader)
            .take(MAX_LINE)
            .read_until(b'\n', &mut line)
            .await;
        match read {
            Ok(0) | Err(_) => break,
            Ok(_) if line.last() == Some(&b'\n') => {
                held.with_log(|log| log.hear(&held.id, &line));
            }
            Ok(_) => {
                skip_line(&mut reader).await;
                held.with_log(|log| {
                    if !log.over {
                        log.note_cut();
                    }
                });
            }
        }
    }
    held.input.lock().await.take();
    if tokio::time::timeout(SIGNAL_GRACE, child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
    let errors = locked(&tail).clone();
    held.with_log(|log| log.end(&held.id, &errors));
}

impl Kernel {
    /// Where the path a request names is, whether or not a notebook is there. Paths that lead out of the project or into
    /// its records are refused as they are for the editor. `thread` is the chat whose copy of the project is meant.
    async fn notebook_place(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<Place, CoreError> {
        let (file, relative) = self.source_path(project, requested, thread).await?;
        let source = self.research_source(project, thread)?;
        let own = source == self.research_source(project, None)?;
        let name = if own {
            relative.clone()
        } else {
            file.to_string_lossy().into_owned()
        };
        Ok(Place {
            file,
            relative,
            source,
            key: (project.to_owned(), name),
        })
    }

    /// The notebook a request names, which has to be one and to be there.
    async fn notebook_file(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<Place, CoreError> {
        let place = self.notebook_place(project, requested, thread).await?;
        if !place.relative.to_ascii_lowercase().ends_with(".ipynb") {
            return Err(CoreError::new(400, "This is not a notebook."));
        }
        if !tokio::fs::metadata(&place.file)
            .await
            .is_ok_and(|info| info.is_file())
        {
            return Err(CoreError::new(404, "No such notebook."));
        }
        Ok(place)
    }

    /// The kernel held for a notebook, whatever state it is in.
    fn notebook_held(&self, place: &Place) -> Option<Arc<Held>> {
        locked(&self.research.notebooks.open)
            .get(&place.key)
            .cloned()
    }

    /// The kernel held for a notebook that is open in the app, as `state` and the rest, or a state of "none".
    pub async fn research_notebook_status(
        &self,
        project: &str,
        requested: &str,
    ) -> Result<Value, CoreError> {
        let place = self.notebook_file(project, requested, None).await?;
        Ok(self.notebook_held(&place).map_or_else(no_kernel, |held| {
            // It is open again.
            held.closing.store(false, Ordering::SeqCst);
            let mut view = held.view();
            let ran = locked(&held.log).ran.clone();
            let ran = ran.into_iter().map(|(cell, (from, by_assistant))| {
                let mut run = json!({ "from": from });
                if by_assistant {
                    run["by"] = json!(BY_ASSISTANT);
                }
                (cell, run)
            });
            view["ran"] = Value::Object(ran.collect());
            view
        }))
    }

    /// The same for the assistant, with what each cell that ran in this kernel last gave.
    pub(super) async fn notebook_look(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<Value, CoreError> {
        let place = self.notebook_file(project, requested, thread).await?;
        let content = tokio::fs::read_to_string(&place.file).await;
        let content = content.unwrap_or_default();
        Ok(self.notebook_held(&place).map_or_else(no_kernel, |held| {
            let (lines, _, gone, _) = held.events_from(0);
            let events: Vec<Value> = lines
                .iter()
                .filter_map(|line| serde_json::from_str(line).ok())
                .collect();
            let runs = cell_runs(&events);
            let mut answer = answer_of(&held, &runs);
            if let Some(cells) = answer["cells"].as_array_mut() {
                note_other_code(cells, &runs, &content);
            }
            if gone {
                answer["note"] = json!(
                    "This kernel has given more than the app holds, so cells that ran early may be missing here. The notebook's file has what was saved of them."
                );
            }
            answer
        }))
    }

    /// Starts a kernel for a notebook if it has none that can take a cell. A helper that said a package is missing is
    /// replaced, so that installing the package and running again is enough.
    pub async fn research_notebook_start(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<Value, CoreError> {
        let place = self.notebook_file(project, requested, thread).await?;
        Ok(self.notebook_kernel(project, &place).await?.view())
    }

    /// The kernel that takes a notebook's cells, started when needed.
    async fn notebook_kernel(&self, project: &str, place: &Place) -> Result<Arc<Held>, CoreError> {
        if let Some(held) = self.notebook_held(place)
            && held.usable()
        {
            return Ok(held);
        }
        let source = &place.source;
        let mut python = self.research_python(project).await?;
        // An environment in the project's folder is named from there, and a chat's own copy of the project has none.
        let home = self.research_source(project, None)?;
        if *source != home && Path::new(&python).components().count() > 1 {
            python = home.join(&python).to_string_lossy().into_owned();
        }
        let folder = place.file.parent().map_or(source.clone(), PathBuf::from);
        let mut command = self.interpreter_command(
            project,
            &python,
            &[
                "-u".to_owned(),
                "-c".to_owned(),
                HELPER.to_owned(),
                folder.to_string_lossy().into_owned(),
            ],
            source,
            source,
        )?;
        command
            .current_dir(source)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        in_own_group(&mut command);

        // One start at a time for a notebook: the check and the insert are one step.
        let mut open = locked(&self.research.notebooks.open);
        if let Some(held) = open.get(&place.key)
            && held.usable()
        {
            return Ok(Arc::clone(held));
        }
        let mut child = command.spawn().map_err(|error| {
            CoreError::new(
                422,
                format!("{python} could not start: {error}. Choose the project's Python under Environment."),
            )
        })?;
        let held = Arc::new(Held {
            id: new_id("kernel")?,
            pid: child.id(),
            place: Mutex::new(place.clone()),
            used: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            input: AsyncMutex::new(child.stdin.take()),
            log: Mutex::new(Log::new(python)),
            moved: watch::channel(0).0,
        });
        let tail = Arc::new(Mutex::new(Vec::new()));
        if let Some(errors) = child.stderr.take() {
            tokio::spawn(keep_tail(errors, Arc::clone(&tail)));
        }
        if let Some(stdout) = child.stdout.take() {
            tokio::spawn(follow(Arc::clone(&held), child, stdout, tail));
        }
        open.insert(place.key.clone(), Arc::clone(&held));
        drop(open);
        // The notebook may be open in the app, which can follow the kernel once it knows there is one.
        self.collection_changed("kernels");
        Ok(held)
    }

    /// Queues cells to run in order, starting the kernel when needed. Each names its `cell` and `code`.
    pub async fn research_notebook_run(
        &self,
        project: &str,
        requested: &str,
        cells: &Value,
    ) -> Result<Value, CoreError> {
        let place = self.notebook_file(project, requested, None).await?;
        let cells = named_cells(cells.as_array().map_or(&[], Vec::as_slice))?;
        let held = self.notebook_kernel(project, &place).await?;
        held.used.store(true, Ordering::SeqCst);
        held.closing.store(false, Ordering::SeqCst);
        held.queue(&cells, false).await;
        Ok(held.view())
    }

    /// Runs cells for the assistant and waits for them, to answer with how each ended and what it gave. See `cells_asked`
    /// for which. After `wait`, or once `stopped` says the turn was, the answer is what has come so far; the cells go on,
    /// and what they give is still kept in the file. `step` is the turn and the action that ask, whose change of the file
    /// that is.
    pub(super) async fn notebook_run_and_read(
        self: &Arc<Self>,
        project: &str,
        (requested, thread): (&str, Option<&str>),
        cells: Option<&Value>,
        wait: Duration,
        step: (&str, &str),
        stopped: impl Fn() -> bool,
    ) -> Result<Value, CoreError> {
        let place = self.notebook_file(project, requested, thread).await?;
        let language = language_of(&tokio::fs::read_to_string(&place.file).await?);
        if language != "python" {
            return Err(CoreError::new(
                409,
                format!(
                    "This notebook is written for {language}. Notebooks run in the project's Python here, so its cells cannot run, and its outputs stay as they are."
                ),
            ));
        }
        let cells = cells_asked(&place, cells).await?;
        let held = self.notebook_kernel(project, &place).await?;
        let numbers = held.queue(&cells, true).await;

        let (kernel, following) = (Arc::clone(self), Arc::clone(&held));
        let owner = project.to_owned();
        let step = (step.0.to_owned(), step.1.to_owned());
        let asked = numbers.clone();
        let mut keeping = tokio::spawn(async move {
            let runs = following.until_done(&asked).await;
            // Where the notebook is by now, and not where the chat works: the chat may be gone, or have a copy of its own.
            let place = following.place();
            let note = kernel
                .notebook_keep(&owner, &place, (&step.0, &step.1), &runs, &cells)
                .await;
            (runs, note)
        });
        let deadline = tokio::time::Instant::now() + wait;
        let (runs, note, ended) = loop {
            tokio::select! {
                kept = &mut keeping => {
                    let (runs, note) = kept.map_err(|error| CoreError::new(500, error.to_string()))?;
                    break (runs, note, true);
                }
                () = tokio::time::sleep(WAIT_STEP) => {
                    if !stopped() && tokio::time::Instant::now() < deadline {
                        continue;
                    }
                    let runs = held.so_far(&numbers);
                    // There are none once all have ended: they are being saved, which takes a moment.
                    if !runs.is_empty() {
                        break (runs, GOING_ON.to_owned(), false);
                    }
                }
            }
        };
        let mut answer = answer_of(&held, &runs);
        answer["ended"] = json!(ended);
        answer["note"] = json!(note);
        Ok(answer)
    }

    /// Keeps what the assistant's cells gave in the notebook's file, as Jupyter would, and says what became of it. `runs`
    /// goes with `cells`, one by one.
    async fn notebook_keep(
        &self,
        project: &str,
        place: &Place,
        (turn, action): (&str, &str),
        runs: &[CellRun],
        cells: &[Cell],
    ) -> String {
        let ran: Vec<(CellRun, String)> = runs
            .iter()
            .zip(cells)
            .filter(|(run, _)| run.started)
            .map(|(run, (_, code))| (run.clone(), code.clone()))
            .collect();
        if ran.is_empty() {
            return "No cell ran, so the notebook's file is as it was.".to_owned();
        }
        let unsaved =
            |reason: &str| format!("These outputs are not in the notebook's file: {reason}");
        match self.research_is_locked(project, &place.relative).await {
            Ok(false) => {}
            Ok(true) => {
                return unsaved(
                    "it is locked for this experiment, and changing it needs the person.",
                );
            }
            Err(error) => return unsaved(&error.message),
        }
        for _ in 0..KEEP_TRIES {
            let content = match tokio::fs::read_to_string(&place.file).await {
                Ok(content) => content,
                Err(error) => return unsaved(&error.to_string()),
            };
            let (written, kept) = match with_outputs(&content, &ran) {
                Ok(written) => written,
                Err(reason) => return unsaved(&reason),
            };
            if written.len() as u64 > NOTEBOOK_OPEN_LIMIT {
                return unsaved("with them it would be larger than the app opens.");
            }
            let left: Vec<&str> = ran
                .iter()
                .map(|(run, _)| run.cell.as_str())
                .filter(|cell| !kept.iter().any(|name| name == cell))
                .collect();
            if !kept.is_empty() {
                let expected = sha256_hex(content.as_bytes());
                // A change of the turn's like any other: it can be looked at and taken back.
                let root = self.root_run_id(turn);
                let (folder, file) = (&place.source, &place.relative);
                // The turn may be long over, and the person have saved the notebook since. What they wrote is not the turn's to
                // take back: the file stays marked as changed after it.
                let theirs = self.changed_since(&root, folder, file).await;
                if !theirs
                    && let Err(error) = self.capture_before(&root, folder, file, action).await
                {
                    return unsaved(&error.message);
                }
                let saved = self
                    .source_write_at(&place.source, &place.file, &written, Some(&expected))
                    .await;
                match saved {
                    // Someone saved the file in between: what they wrote is read, and the outputs go into that.
                    Err(error) if error.status == 409 => continue,
                    Err(error) => return unsaved(&error.message),
                    Ok(_) => {
                        if !theirs {
                            let _ = self.capture_after(&root, folder, file).await;
                        }
                        self.collection_changed("source");
                    }
                }
            }
            return if left.is_empty() {
                "The outputs are saved in the notebook's file.".to_owned()
            } else {
                format!(
                    "Not saved in the notebook's file for {}: the code that ran is not what the file has for it. Put the code in the cell, then run it again.",
                    left.join(", ")
                )
            };
        }
        unsaved("the file kept changing.")
    }

    /// The kernel a command is for, which has to be there.
    async fn notebook_running(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<Arc<Held>, CoreError> {
        let place = self.notebook_file(project, requested, thread).await?;
        self.notebook_held(&place)
            .filter(|held| held.usable())
            .ok_or_else(|| CoreError::new(409, "No kernel is running for this notebook."))
    }

    /// Interrupts the running cell. Cells waiting after it do not run.
    pub async fn research_notebook_interrupt(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<Value, CoreError> {
        let held = self.notebook_running(project, requested, thread).await?;
        held.tell(&json!({ "op": "interrupt" })).await;
        Ok(held.view())
    }

    /// Restarts the kernel in the same Python. What it held in memory goes, and what was running or waiting stops.
    pub async fn research_notebook_restart(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<Value, CoreError> {
        let held = self.notebook_running(project, requested, thread).await?;
        held.with_log(|log| {
            log.state = "restarting";
            log.push_state(&held.id);
        });
        held.tell(&json!({ "op": "restart" })).await;
        Ok(held.view())
    }

    /// The person has closed a notebook. The kernel they ran cells in goes with it, once no cell in it is one that the
    /// assistant waits for. One that only the assistant used stays.
    pub async fn research_notebook_close(
        self: &Arc<Self>,
        project: &str,
        requested: &str,
    ) -> Result<Value, CoreError> {
        let place = self.notebook_place(project, requested, None).await?;
        let Some(held) = self
            .notebook_held(&place)
            .filter(|held| held.used.load(Ordering::SeqCst))
        else {
            return Ok(json!({ "stopped": false }));
        };
        if !locked(&held.log).assistant_waits() {
            return self.research_notebook_stop(project, requested, None).await;
        }
        held.closing.store(true, Ordering::SeqCst);
        let kernel = Arc::clone(self);
        tokio::spawn(async move {
            let mut moved = held.moved.subscribe();
            loop {
                moved.borrow_and_update();
                let (waits, ended) = {
                    let log = locked(&held.log);
                    (log.assistant_waits(), log.ended)
                };
                if ended || !held.closing.load(Ordering::SeqCst) {
                    return;
                }
                if !waits {
                    break;
                }
                if moved.changed().await.is_err() {
                    return;
                }
            }
            let same = |other: &Arc<Held>| Arc::ptr_eq(other, &held);
            locked(&kernel.research.notebooks.open).retain(|_, other| !same(other));
            held.end().await;
        });
        Ok(json!({ "stopped": false }))
    }

    /// A notebook was renamed: its kernel goes on under the new name, and what runs in it is kept in the file there.
    pub(super) fn notebook_moved(&self, from: &Path, to: &Path, relative: &str) {
        let mut open = locked(&self.research.notebooks.open);
        let Some(key) = open
            .iter()
            .find(|(_, held)| locked(&held.place).file == from)
            .map(|(key, _)| key.clone())
        else {
            return;
        };
        if let Some(held) = open.remove(&key) {
            let mut place = locked(&held.place);
            place.file = to.to_path_buf();
            place.relative = relative.to_owned();
            place.key.1 = relative.to_owned();
            let key = place.key.clone();
            drop(place);
            open.insert(key, held);
        }
    }

    /// Stops a notebook's kernel, if it has one.
    pub async fn research_notebook_stop(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<Value, CoreError> {
        let place = self.notebook_place(project, requested, thread).await?;
        let held = locked(&self.research.notebooks.open).remove(&place.key);
        if let Some(held) = &held {
            held.end().await;
        }
        Ok(json!({ "stopped": held.is_some() }))
    }

    /// A notebook's events from `after`, or from now, as lines of JSON, ending when its kernel does. A client that was
    /// away too long first hears `gap`.
    pub async fn research_notebook_events(
        &self,
        project: &str,
        requested: &str,
        kernel: Option<&str>,
        after: Option<u64>,
    ) -> Result<mpsc::Receiver<String>, CoreError> {
        let place = self.notebook_file(project, requested, None).await?;
        let held = self
            .notebook_held(&place)
            .filter(|held| kernel.is_none_or(|id| id == held.id))
            .ok_or_else(|| CoreError::new(404, "This notebook's kernel has ended."))?;
        let mut cursor = after.unwrap_or_else(|| locked(&held.log).next);
        let (sender, receiver) = mpsc::channel(32);
        let mut moved = held.moved.subscribe();
        tokio::spawn(async move {
            loop {
                moved.borrow_and_update();
                let (lines, next, gap, ended) = held.events_from(cursor);
                cursor = next;
                if gap
                    && sender
                        .send(json!({ "type": "gap" }).to_string())
                        .await
                        .is_err()
                {
                    return;
                }
                for line in lines {
                    if sender.send(line).await.is_err() {
                        return;
                    }
                }
                if ended {
                    return;
                }
                tokio::select! {
                    () = sender.closed() => return,
                    changed = moved.changed() => if changed.is_err() { return; },
                }
            }
        });
        Ok(receiver)
    }

    /// Stops every kernel of a project: it is going, or the app lost access to it.
    pub(crate) async fn research_notebooks_stop_project(&self, project: &str) {
        self.stop_notebooks(|owner, _| owner == project).await;
    }

    /// Stops the kernels that run for one folder: a chat's own copy of a project, which is about to go.
    pub(crate) async fn research_notebooks_stop_in(&self, source: &Path) {
        self.stop_notebooks(|_, held| locked(&held.place).source == source)
            .await;
    }

    /// Stops the kernels `which` picks, by the project they belong to and what is held.
    async fn stop_notebooks(&self, which: impl Fn(&str, &Held) -> bool) {
        let going: Vec<Arc<Held>> = {
            let mut open = locked(&self.research.notebooks.open);
            let keys: Vec<(String, String)> = open
                .iter()
                .filter(|((owner, _), held)| which(owner, held))
                .map(|(key, _)| key.clone())
                .collect();
            keys.iter().filter_map(|key| open.remove(key)).collect()
        };
        end_all(going).await;
    }

    /// Stops every kernel: the runtime is stopping.
    pub async fn research_notebooks_stop_all(&self) {
        let going: Vec<Arc<Held>> = locked(&self.research.notebooks.open)
            .drain()
            .map(|(_, held)| held)
            .collect();
        end_all(going).await;
    }
}

/// The state of a notebook that has no kernel.
fn no_kernel() -> Value {
    json!({ "kernel": null, "state": "none", "missing": [], "queued": [], "seq": 0 })
}

/// Ends several helpers at once, so one that will not stop does not hold up the rest.
async fn end_all(going: Vec<Arc<Held>>) {
    let mut ending = JoinSet::new();
    for held in going {
        ending.spawn(async move { held.end().await });
    }
    while ending.join_next().await.is_some() {}
}
