//! The Python a run is about to use and every package in it, for its evidence: a library that changed between two runs can
//! move a score by itself. It is asked in the run's own sandbox, just before the run starts, and nothing about it stops
//! the run: what could not be learned is recorded with why.
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use workbench_domain::research::python::{
    StartedProgram, UvEnvironment, started_program, unquoted_word, uv_environment,
};
use workbench_domain::research::sha256_hex;
use workbench_tools::in_own_group;

use super::isolation::{self, Placement};
use super::manage::quoted;

/// The question, as a script for the interpreter's standard input.
const ASK: &str = include_str!("packages.py");
/// How long the interpreter gets to answer. One that takes longer is most likely waiting for something.
const PATIENCE: Duration = Duration::from_secs(20);
/// How much of a script's first line is read to find its interpreter.
const FIRST_LINE: usize = 512;
/// How much of a script is read to see whether it lists the packages it needs.
const SCRIPT_HEAD: usize = 16 * 1024;

/// How to start the Python a command uses: the line for the same shell, which Python that is, and how it was found.
struct Asking {
    line: String,
    asked: String,
    by: &'static str,
    /// The program the answer has to be about: one the same shell finds beside this Python.
    beside: Option<String>,
}

/// Why the Python a command uses is not asked, when that could only be guessed at. `working` is where it runs.
fn not_known(command: &str, program: &StartedProgram, working: &Path) -> Option<String> {
    let name = program_name(program);
    if matches!(name.as_str(), "uv" | "uvx") {
        let (environment, script) = uv_environment(command);
        // A script that lists its own packages gets an environment of its own.
        let lists_its_own = script
            .and_then(|script| first_of(&working.join(unquoted_word(&script)), SCRIPT_HEAD))
            .is_some_and(|text| text.contains("# /// script"));
        return match environment {
            UvEnvironment::Projects if !lists_its_own => None,
            UvEnvironment::Named => Some(
                "The command names another environment for uv, so none was asked. Name its own Python in the command to have its packages recorded."
                    .to_owned(),
            ),
            _ => Some(
                "uv makes an environment for this command alone, so none was asked. Add the packages to the project's environment and use \"uv run\" to have them recorded."
                    .to_owned(),
            ),
        };
    }
    let what = program.unknown.as_deref()?;
    Some(if program.python {
        format!(
            "\"{what}\" may change which Python this is, so none was asked. Name the environment's own Python in the command, with its folder, to have its packages recorded."
        )
    } else {
        format!(
            "{what} chooses the environment itself, so none was asked. Name that environment's own Python in the command to have its packages recorded."
        )
    })
}

/// The start of a file, as text.
fn first_of(file: &Path, bytes: usize) -> Option<String> {
    let mut first = Vec::new();
    let opened = std::fs::File::open(file).ok()?;
    std::io::Read::read_to_end(&mut std::io::Read::take(opened, bytes as u64), &mut first).ok()?;
    Some(String::from_utf8_lossy(&first).into_owned())
}

/// A program's name, without its folder or ending.
fn program_name(program: &StartedProgram) -> String {
    Path::new(unquoted_word(&program.word))
        .file_stem()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// The first of `folder` and the folders above it, up to `root`, that has an environment named `.venv`: its Python.
fn environment_beside(folder: &Path, root: &Path) -> Option<PathBuf> {
    let python = if cfg!(windows) {
        ".venv/Scripts/python.exe"
    } else {
        ".venv/bin/python"
    };
    folder
        .ancestors()
        .take_while(|folder| folder.starts_with(root))
        .map(|folder| folder.join(python))
        .find(|python| python.is_file())
}

/// The line that starts the Python a script is run with, when the word names a script of an environment: what its first
/// line names, or the Python beside it in a virtual environment.
fn interpreter_of(word: &str, working: &Path) -> Option<String> {
    let given = Path::new(unquoted_word(word));
    let file = if given.components().count() > 1 {
        working.join(given)
    } else {
        super::manage::on_path(unquoted_word(word))?
    };
    let first = first_of(&file, FIRST_LINE)?;
    if let Some(named) = first
        .strip_prefix("#!")
        .and_then(|line| line.lines().next())
        .map(str::trim)
        .filter(|named| named.contains("python"))
    {
        return Some(if Path::new(named).is_file() {
            quoted(named)
        } else {
            named.to_owned()
        });
    }
    let folder = file.parent()?;
    let python = folder.join(if cfg!(windows) {
        "python.exe"
    } else {
        "python"
    });
    (folder.parent()?.join("pyvenv.cfg").is_file() && python.is_file())
        .then(|| quoted(&python.to_string_lossy()))
}

/// How to ask the Python that `command` uses in `working`, inside the snapshot `tree`. `chosen` is the project's Python,
/// asked when the command does not name one: a shell script, say, may well use it.
fn asking(command: &str, working: &Path, tree: &Path, chosen: Option<&str>) -> Option<Asking> {
    if let Some(program) = started_program(command) {
        if program.python {
            return Some(Asking {
                line: format!("{}{} -", program.before, program.word),
                asked: unquoted_word(&program.word).to_owned(),
                by: "command",
                beside: None,
            });
        }
        if program_name(&program) == "uv" {
            let python = environment_beside(working, tree)?;
            return Some(Asking {
                line: format!("{} -", quoted(&python.to_string_lossy())),
                asked: ".venv".to_owned(),
                by: "uv",
                beside: None,
            });
        }
        if program.led && !unquoted_word(&program.word).contains(['/', '\\']) {
            // The shell finds it by what came before, and beside it the Python it was installed with.
            let name = unquoted_word(&program.word).to_owned();
            return Some(Asking {
                line: format!("{}python - {}", program.before, program.word),
                asked: name.clone(),
                by: "script",
                beside: Some(name),
            });
        }
        if let Some(interpreter) = interpreter_of(&program.word, working) {
            return Some(Asking {
                line: format!("{}{interpreter} -", program.before),
                asked: unquoted_word(&program.word).to_owned(),
                by: "script",
                beside: None,
            });
        }
    }
    let chosen = chosen?;
    let named = Path::new(chosen);
    let word = if named.is_relative() && named.components().count() > 1 {
        tree.join(named).to_string_lossy().into_owned()
    } else {
        chosen.to_owned()
    };
    Some(Asking {
        line: format!("{} -", quoted(&word)),
        asked: chosen.to_owned(),
        by: "project",
        beside: None,
    })
}

/// The Python that `command` is about to use in `working`, with its version and packages: `asked` is how it was named and
/// `by` how it was found, and `reason` says why nothing more is known. Null when the command has no Python to ask.
pub(super) async fn observed(
    version: &Value,
    placement: &Placement,
    data: &[PathBuf],
    working: &Path,
    command: &str,
    chosen: Option<&str>,
) -> Value {
    if let Some(program) = started_program(command)
        && let Some(reason) = not_known(command, &program, working)
    {
        return json!({ "asked": unquoted_word(&program.word), "by": "command", "reason": reason });
    }
    let Some(asking) = asking(command, working, &placement.tree, chosen) else {
        return Value::Null;
    };
    let mut answer = json!({ "asked": asking.asked, "by": asking.by });
    match ask(version, placement, data, working, &asking.line).await {
        Ok(said) if asking.beside.is_some() && said["beside"] != true => {
            let name = asking.beside.unwrap_or_default();
            answer["reason"] = json!(format!(
                "{name} is not of the Python that the command turns on before it, so its packages are not known. Name it with its folder to have them recorded."
            ));
        }
        Ok(said) => {
            // One short name for the whole of it, so that two runs' environments are told apart at a glance.
            let whole = json!([said["version"], said["packages"], said["from"]]);
            for field in [
                "executable",
                "implementation",
                "version",
                "packages",
                "from",
            ] {
                answer[field] = said[field].clone();
            }
            answer["sha256"] = json!(sha256_hex(whole.to_string().as_bytes()));
        }
        Err(reason) => answer["reason"] = json!(reason),
    }
    answer
}

/// Runs the question and reads the answer, or says why there is none.
async fn ask(
    version: &Value,
    placement: &Placement,
    data: &[PathBuf],
    working: &Path,
    line: &str,
) -> Result<Value, String> {
    let (mut command, sandbox) = isolation::command(version, placement, data, working, line)
        .await
        .map_err(|error| error.to_string())?;
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    in_own_group(&mut command);
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let pid = child.id().unwrap_or(0);
    if let Some(mut input) = child.stdin.take() {
        // One that ends without reading says why on its way out.
        let _ = input.write_all(ASK.as_bytes()).await;
    }
    let output = tokio::time::timeout(PATIENCE, child.wait_with_output()).await;
    if output.is_err() {
        super::runs::end_group(pid).await;
    }
    // On Windows each sandboxed program has a container registered for it; this one is done with.
    if let Some(container) = sandbox["container"].as_str() {
        workbench_tools::appcontainer::forget(container);
    }
    let output = output
        .map_err(|_| format!("It did not answer in {} seconds.", PATIENCE.as_secs()))?
        .map_err(|error| error.to_string())?;
    let said = String::from_utf8_lossy(&output.stdout);
    said.lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .and_then(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|answer| answer["packages"].is_object())
        .ok_or_else(|| {
            let errors = String::from_utf8_lossy(&output.stderr);
            let last = errors.lines().rev().find(|line| !line.trim().is_empty());
            last.unwrap_or("It gave no answer.")
                .chars()
                .take(300)
                .collect()
        })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn asked(command: &str, tree: &Path, chosen: Option<&str>) -> Option<(String, &'static str)> {
        asking(command, tree, tree, chosen).map(|asking| (asking.line, asking.by))
    }

    #[test]
    fn a_commands_python_is_its_own_then_its_scripts_then_the_projects() {
        let folder = tempfile::tempdir().unwrap();
        let tree = folder.path();
        let bin = tree.join(".venv/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(tree.join(".venv/pyvenv.cfg"), "").unwrap();
        for (name, content) in [
            ("python", "binary"),
            ("accelerate", "#!/opt/lab/bin/python3\nimport sys\n"),
            ("torchrun", "#!/bin/sh\n"),
        ] {
            std::fs::write(bin.join(name), content).unwrap();
        }
        let beside = format!("'{}' -", bin.join("python").display());
        for (command, line, by) in [
            (
                "A=1 .venv/bin/python x.py",
                "A=1 .venv/bin/python -",
                "command",
            ),
            (
                ".venv/bin/accelerate launch x.py",
                "/opt/lab/bin/python3 -",
                "script",
            ),
            (".venv/bin/torchrun x.py", beside.as_str(), "script"),
            ("uv run python x.py", beside.as_str(), "uv"),
            ("sh run.sh", beside.as_str(), "project"),
        ] {
            let found = asked(command, tree, Some(".venv/bin/python"));
            assert_eq!(found, Some((line.to_owned(), by)), "{command}");
        }
        assert_eq!(asked("sh run.sh", tree, None), None);
        assert_eq!(
            asked(". .venv/bin/activate && accelerate launch x.py", tree, None),
            Some((
                ". .venv/bin/activate && python - accelerate".to_owned(),
                "script"
            ))
        );
        std::fs::write(
            tree.join("listed.py"),
            "#!/usr/bin/env -S uv run\n# /// script\n# dependencies = [\"torch\"]\n# ///\n",
        )
        .unwrap();
        assert_eq!(asked("uv run x.py", &tree.join("elsewhere"), None), None);
        for (command, known) in [
            ("uvx ruff check", false),
            ("uv tool run ruff", false),
            ("uv run --with torch x.py", false),
            ("conda run -n lab python x.py", false),
            ("module load cuda && python x.py", false),
            ("uv run x.py", true),
            ("uv run x.py --with-cot -p 0.9", true),
            ("uv run listed.py", false),
            ("uv run --project ../other x.py", false),
            ("python x.py", true),
        ] {
            let program = started_program(command).unwrap();
            let reason = not_known(command, &program, tree);
            assert_eq!(reason.is_none(), known, "{command}: {reason:?}");
        }
    }
}
