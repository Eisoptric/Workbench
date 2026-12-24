//! The Python an experiment's command runs in: how to start the same one to ask what it has, and what differs between
//! what two runs had. A result can move because a library did, and only this record says so.
use serde_json::{Value, json};

/// Words that start another program without choosing its environment: the program is named further on.
const WRAPPERS: [&str; 12] = [
    "caffeinate",
    "command",
    "env",
    "exec",
    "nice",
    "nohup",
    "numactl",
    "srun",
    "stdbuf",
    "taskset",
    "time",
    "timeout",
];

/// Words of the shell that only say what follows is part of something.
const KEYWORDS: [&str; 9] = ["do", "then", "else", "if", "while", "until", "!", "{", "("];

/// Programs that choose the environment for the program they are given. Which one is not known without running them.
const LAUNCHERS: [&str; 12] = [
    "apptainer",
    "conda",
    "docker",
    "hatch",
    "mamba",
    "micromamba",
    "pdm",
    "pipenv",
    "pixi",
    "poetry",
    "rye",
    "singularity",
];

/// Commands that change what the shell finds afterwards, unlike a program, which cannot: a function of the shell's, or
/// a script read into it.
const CHANGERS: [&str; 17] = [
    ".",
    "alias",
    "conda",
    "deactivate",
    "eval",
    "hash",
    "mamba",
    "micromamba",
    "ml",
    "module",
    "mise",
    "asdf",
    "pyenv",
    "source",
    "spack",
    "unset",
    "workon",
];

/// The packages named first when two environments differ: those that most often move a score.
const FIRST: [&str; 20] = [
    "torch",
    "transformers",
    "tokenizers",
    "vllm",
    "numpy",
    "accelerate",
    "datasets",
    "trl",
    "peft",
    "bitsandbytes",
    "flash-attn",
    "jax",
    "jaxlib",
    "transformer-lens",
    "sae-lens",
    "nnsight",
    "lm-eval",
    "inspect-ai",
    "scipy",
    "scikit-learn",
];

/// The program a command starts, as the command writes it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartedProgram {
    /// What has to come before it in the same shell to find the same one: the folder to go to, the environment to turn
    /// on, the variables. Other commands that come first are left out, as asking a question must do nothing.
    pub before: String,
    /// The word that names it, with its quotes.
    pub word: String,
    /// Whether that word is a Python by its name. Otherwise it may still be a script of some environment.
    pub python: bool,
    /// Whether what comes before it changes which program a bare name is: an environment turned on, or a `PATH`.
    pub led: bool,
    /// What makes it uncertain which program that is: it chooses an environment itself, or a command before it changed
    /// what the shell finds, and could not be repeated.
    pub unknown: Option<String>,
}

/// A word without the quotes around it.
pub fn unquoted_word(word: &str) -> &str {
    ['"', '\'']
        .iter()
        .find_map(|quote| word.strip_prefix(*quote)?.strip_suffix(*quote))
        .unwrap_or(word)
}

/// The last part of a path, written with either kind of slash.
fn file_name(word: &str) -> &str {
    let word = unquoted_word(word);
    word.rsplit(['/', '\\']).next().unwrap_or(word)
}

/// Whether a word names a Python: `python`, `python3.12`, `C:\env\python.exe`.
fn names_python(word: &str) -> bool {
    let name = file_name(word).to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    name.strip_prefix("python").is_some_and(|version| {
        version
            .chars()
            .all(|character| character.is_ascii_digit() || character == '.')
    })
}

/// Whether a word sets a variable for the command it stands before.
fn assigns(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty()
            && !name.starts_with(|first: char| first.is_ascii_digit())
            && name
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || character == '_')
    })
}

/// Whether the shell would run something to work a word out. Asking a question must not, so such a word is not repeated.
fn runs_something(word: &str) -> bool {
    word.contains("$(") || word.contains('`')
}

/// A command line's simple commands, each as its words with their quotes. What the shell would work out first, such as a
/// substitution, stays inside its word.
fn simple_commands(command: &str) -> Vec<Vec<String>> {
    let mut commands = vec![Vec::new()];
    let mut word = String::new();
    let mut quote = None;
    let mut characters = command.chars().peekable();
    while let Some(character) = characters.next() {
        if let Some(open) = quote {
            word.push(character);
            if character == '\\' && open == '"' && !cfg!(windows) {
                word.extend(characters.next());
            } else if character == open {
                quote = None;
            }
            continue;
        }
        let ends_command = matches!(character, ';' | '|' | '&' | '\n');
        if ends_command || character.is_whitespace() {
            if !word.is_empty() {
                commands
                    .last_mut()
                    .expect("there is always one")
                    .push(std::mem::take(&mut word));
            }
            if ends_command {
                commands.push(Vec::new());
            }
            continue;
        }
        match character {
            '"' | '\'' | '`' => {
                quote = Some(character);
                word.push(character);
            }
            // What the shell would run to work the word out, to where it closes.
            '$' if characters.peek() == Some(&'(') => {
                word.push(character);
                let mut open = 0;
                for inside in characters.by_ref() {
                    word.push(inside);
                    match inside {
                        '(' => open += 1,
                        ')' => open -= 1,
                        _ => {}
                    }
                    if open == 0 {
                        break;
                    }
                }
            }
            // A line carried on: the shell reads it as one.
            '\\' if characters.peek() == Some(&'\n') => {
                characters.next();
            }
            '\\' if !cfg!(windows) => {
                word.push(character);
                word.extend(characters.next());
            }
            _ => word.push(character),
        }
    }
    if !word.is_empty() {
        commands.last_mut().expect("there is always one").push(word);
    }
    commands.retain(|words| !words.is_empty());
    commands
}

/// Whether a word says where its program is, rather than leaving it to the shell to find.
fn says_where(word: &str) -> bool {
    unquoted_word(word).contains(['/', '\\'])
}

/// Whether words set where the shell looks for programs, or turn on an environment, which does the same.
fn leads(words: &[String]) -> bool {
    words.iter().any(|word| {
        word.starts_with("PATH=") || file_name(word).to_ascii_lowercase().starts_with("activate")
    })
}

/// The program that does a command's work: the first Python it starts, or else the first program that is not only
/// finding its way.
pub fn started_program(command: &str) -> Option<StartedProgram> {
    let mut before = String::new();
    let mut led = false;
    let mut other = None;
    // The command that may have changed which program a bare name is.
    let mut changed: Option<String> = None;
    for mut words in simple_commands(command) {
        let inside = words
            .iter()
            .take_while(|word| KEYWORDS.contains(&word.as_str()))
            .count();
        words.drain(..inside);
        if words.is_empty() {
            continue;
        }
        if let Some(word) = words[0].strip_prefix('(').map(str::to_owned) {
            words[0] = word;
        }
        let named = words.iter().position(|word| !assigns(word));
        let Some(first) = named else {
            // Variables alone last for what follows.
            led |= leads(&words);
            for word in words.iter().filter(|word| !runs_something(word)) {
                before.push_str(&format!("{word}; "));
            }
            continue;
        };
        let name = file_name(&words[first]);
        let finds_its_way = matches!(name, "cd" | "export" | "set" | "pushd")
            || (matches!(words[first].as_str(), "." | "source" | "call")
                && words.get(first + 1).is_some_and(|script| {
                    file_name(script)
                        .to_ascii_lowercase()
                        .starts_with("activate")
                }));
        if finds_its_way {
            led |= leads(&words);
            if !words.iter().any(|word| runs_something(word)) {
                // Stops where the command itself would, so that nothing is asked in the wrong folder.
                before.push_str(&format!("{} && ", words.join(" ")));
            } else if name != "export" {
                // Where it goes is not known without running something, so neither is what comes after.
                return other;
            } else if words.iter().any(|word| word.starts_with("PATH=")) {
                changed = Some("export PATH".to_owned());
            }
            continue;
        }
        if CHANGERS.contains(&name)
            && !(LAUNCHERS.contains(&name)
                && words.get(first + 1).is_some_and(|word| word == "run"))
        {
            changed = Some(
                words[first..]
                    .iter()
                    .take(3)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(" "),
            );
            continue;
        }
        let mut within = None;
        let program = if WRAPPERS.contains(&name) {
            // The program a wrapper starts: the first word after it that is one, past its options and their values.
            let at = words[first + 1..].iter().position(|word| {
                names_python(word)
                    || LAUNCHERS.contains(&file_name(word))
                    || matches!(file_name(word), "uv" | "uvx")
            });
            // What a wrapper sets is not repeated, so with a `PATH` of its own it is not known what it finds.
            within = at
                .filter(|at| leads(&words[first + 1..first + 1 + at]))
                .map(|_| format!("{name} PATH"));
            at.map(|at| &words[first + 1 + at])
        } else {
            Some(&words[first])
        };
        let Some(program) = program else { continue };
        let program_name = file_name(program);
        let unknown = if LAUNCHERS.contains(&program_name) {
            Some(program_name.to_owned())
        } else if says_where(program) {
            None
        } else {
            within.or_else(|| changed.clone())
        };
        let found = StartedProgram {
            before: words[..first]
                .iter()
                .filter(|word| !runs_something(word))
                .fold(before.clone(), |line, set| format!("{line}{set} ")),
            word: program.clone(),
            python: names_python(program),
            led: led || leads(&words[..first]),
            unknown,
        };
        if found.python {
            return Some(found);
        }
        other.get_or_insert(found);
    }
    other
}

/// The environment a `uv` command runs its program in.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UvEnvironment {
    /// The project's own.
    Projects,
    /// One that uv makes for this command alone.
    Own,
    /// One the command names in another way, such as another project's.
    Named,
}

/// Options of `uv` that are followed by a value, which is not the program.
const UV_WITH_VALUE: [&str; 30] = [
    "--allow-insecure-host",
    "--cache-dir",
    "--color",
    "--config-file",
    "--config-setting",
    "--default-index",
    "--directory",
    "--env-file",
    "--exclude-newer",
    "--extra",
    "--extra-index-url",
    "--find-links",
    "--group",
    "--index",
    "--index-url",
    "--link-mode",
    "--no-extra",
    "--no-group",
    "--only-group",
    "--package",
    "--prerelease",
    "--project",
    "--python",
    "--refresh-package",
    "--resolution",
    "--upgrade-package",
    "--with",
    "--with-editable",
    "--with-requirements",
    "-p",
];

/// Which environment a command's `uv` uses, and the program it runs there, as the command writes it. Only uv's own words
/// count, not those of the program after them.
pub fn uv_environment(command: &str) -> (UvEnvironment, Option<String>) {
    let commands = simple_commands(command);
    let found = commands.iter().find_map(|words| {
        let at = words
            .iter()
            .position(|word| matches!(file_name(word), "uv" | "uv.exe" | "uvx" | "uvx.exe"))?;
        Some((words, at))
    });
    let Some((words, at)) = found else {
        return (UvEnvironment::Own, None);
    };
    if file_name(&words[at]).starts_with("uvx") {
        return (UvEnvironment::Own, None);
    }
    let named =
        |word: &String| word.starts_with("UV_PROJECT") || word.starts_with("UV_WORKING_DIR");
    let mut environment = if words[..at].iter().any(named) {
        UvEnvironment::Named
    } else {
        UvEnvironment::Projects
    };
    let mut asked = false;
    let mut rest = words[at + 1..].iter();
    while let Some(word) = rest.next() {
        if !word.starts_with('-') {
            if asked {
                return (environment, Some(word.clone()));
            }
            if word != "run" {
                return (UvEnvironment::Own, None);
            }
            asked = true;
            continue;
        }
        let (option, value) = word.split_once('=').unwrap_or((word, ""));
        match option {
            "--project" | "--directory" | "--active" => environment = UvEnvironment::Named,
            "--with"
            | "--with-editable"
            | "--with-requirements"
            | "--isolated"
            | "--no-project"
            | "--script"
            | "-s"
            | "--python"
            | "-p" => {
                return (UvEnvironment::Own, None);
            }
            _ => {}
        }
        if value.is_empty() && UV_WITH_VALUE.contains(&option) {
            rest.next();
        }
    }
    (environment, None)
}

/// A package's version as it is told apart: with the commit it was installed from, since a development version keeps its
/// number while its code moves on, and whether it is a folder being edited, which no version pins.
fn version_said(environment: &Value, package: &str) -> Option<String> {
    let version = environment["packages"][package].as_str()?;
    let from = &environment["from"][package];
    Some(if let Some(commit) = from["commit"].as_str() {
        format!("{version} at {}", commit.get(..10).unwrap_or(commit))
    } else if from["editable"] == true {
        format!("{version}, editable")
    } else {
        version.to_owned()
    })
}

/// What differs between the Pythons two runs had: `python` as the two versions when they are not the same, and `packages`
/// as each one that was changed, added or taken away, the ones that matter most first. Nothing when either is not known, or
/// is only a guess.
pub fn environment_changes(before: &Value, after: &Value) -> Option<Value> {
    // Only the project's Python, asked because the command names none, which the program may never have started.
    if [before, after]
        .iter()
        .any(|environment| environment["by"] == "project")
    {
        return None;
    }
    let names = |environment: &Value| -> Option<Vec<String>> {
        Some(
            environment["packages"]
                .as_object()?
                .keys()
                .cloned()
                .collect(),
        )
    };
    let mut all = names(before)?;
    all.extend(names(after)?);
    all.sort_by_key(|name| {
        let place = FIRST.iter().position(|first| first == name);
        (place.unwrap_or(FIRST.len()), name.clone())
    });
    all.dedup();
    let packages: Vec<Value> = all
        .into_iter()
        .filter_map(|name| {
            let (was, is) = (version_said(before, &name), version_said(after, &name));
            (was != is).then(|| json!({ "name": name, "before": was, "after": is }))
        })
        .collect();
    let python = (before["version"] != after["version"])
        .then(|| json!({ "before": before["version"], "after": after["version"] }));
    Some(json!({ "python": python, "packages": packages }))
}

/// An environment as a model is told of it: how many packages it has and the ones that most often matter, with the commit or
/// the folder one came from. The whole list is in the middle of a long answer, where it would be cut.
pub fn told_briefly(environment: &Value) -> Value {
    let mut told = environment.clone();
    let Some(packages) = environment["packages"].as_object() else {
        return told;
    };
    let shown: serde_json::Map<String, Value> = FIRST
        .iter()
        .filter_map(|name| Some(((*name).to_owned(), json!(version_said(environment, name)?))))
        .collect();
    told["packages"] = Value::Object(shown);
    told["count"] = json!(packages.len());
    if let Some(fields) = told.as_object_mut() {
        fields.shift_remove("from");
    }
    told
}

/// Whether two runs had the same Python and packages, by what `environment_changes` found.
pub fn environments_agree(changes: &Value) -> bool {
    changes["python"].is_null() && changes["packages"].as_array().is_none_or(Vec::is_empty)
}

/// What `environment_changes` found, in words: the first `most` of them, and how many more there are.
pub fn changes_said(changes: &Value, most: usize) -> String {
    let mut said = Vec::new();
    if let Some(python) = changes.get("python").filter(|python| !python.is_null()) {
        said.push(format!(
            "Python {} → {}",
            python["before"].as_str().unwrap_or("?"),
            python["after"].as_str().unwrap_or("?")
        ));
    }
    for package in changes["packages"].as_array().into_iter().flatten() {
        let name = package["name"].as_str().unwrap_or_default();
        said.push(
            match (package["before"].as_str(), package["after"].as_str()) {
                (Some(before), Some(after)) => format!("{name} {before} → {after}"),
                (Some(before), None) => format!("{name} {before} → gone"),
                (_, after) => format!("{name} {} added", after.unwrap_or_default()),
            },
        );
    }
    let more = said.len().saturating_sub(most);
    said.truncate(most);
    if more > 0 {
        said.push(format!("and {more} more"));
    }
    said.join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn started(command: &str) -> (String, String, bool) {
        let found = started_program(command).unwrap_or_else(|| panic!("nothing in {command}"));
        assert_eq!(found.unknown, None, "{command}");
        (found.before, found.word, found.python)
    }

    #[test]
    fn a_python_the_shell_is_led_to_by_something_that_cannot_be_repeated_is_not_known() {
        for (command, word, unknown) in [
            ("conda run -n lab python x.py", "conda", "conda"),
            ("env A=1 poetry run python x.py", "poetry", "poetry"),
            (
                ". conda.sh && conda activate lab && python x.py",
                "python",
                "conda activate lab",
            ),
            (
                "module load cuda python/3.12 && python x.py",
                "python",
                "module load cuda",
            ),
            (
                "eval \"$(pyenv init -)\"; python x.py",
                "python",
                "eval \"$(pyenv init -)\"",
            ),
            (
                "export PATH=$(./where):$PATH && python x.py",
                "python",
                "export PATH",
            ),
            (
                "env PATH=.venv/bin:$PATH python3 x.py",
                "python3",
                "env PATH",
            ),
        ] {
            let found = started_program(command).unwrap();
            assert_eq!(found.word, word, "{command}");
            assert_eq!(found.unknown.as_deref(), Some(unknown), "{command}");
        }
        // One named by where it is does not depend on what the shell would find.
        assert_eq!(
            started("module load cuda && .venv/bin/python x.py"),
            (String::new(), ".venv/bin/python".to_owned(), true)
        );
    }

    #[test]
    fn a_commands_python_is_found_with_what_leads_to_it_and_nothing_else() {
        for (command, before, word) in [
            (".venv/bin/python eval.py --n 5", "", ".venv/bin/python"),
            ("python3.12 -m probe", "", "python3.12"),
            (
                "SEED=1 CUDA_VISIBLE_DEVICES=0 python x.py",
                "SEED=1 CUDA_VISIBLE_DEVICES=0 ",
                "python",
            ),
            (
                "cd sub && ../.venv/bin/python x.py",
                "cd sub && ",
                "../.venv/bin/python",
            ),
            (
                ". .venv/bin/activate && python x.py",
                ". .venv/bin/activate && ",
                "python",
            ),
            (
                "source env/bin/activate; python x.py | tee log",
                "source env/bin/activate && ",
                "python",
            ),
            ("mkdir -p out && rm -rf out/* && python x.py", "", "python"),
            ("export A=1\npython x.py", "export A=1 && ", "python"),
            ("nice -n 5 python x.py", "", "python"),
            ("'my env/bin/python' x.py", "", "'my env/bin/python'"),
            ("bash prepare.sh && python x.py", "", "python"),
            (
                "for s in 1 2; do .venv/bin/python x.py --seed $s; done",
                "",
                ".venv/bin/python",
            ),
            ("if [ -f a ]; then python x.py; fi", "", "python"),
            ("(cd sub && python x.py)", "cd sub && ", "python"),
        ] {
            assert_eq!(
                started(command),
                (before.to_owned(), word.to_owned(), true),
                "{command}"
            );
        }
    }

    #[test]
    fn a_program_that_chooses_the_environment_is_not_taken_for_the_python_after_it() {
        for (command, word) in [
            ("uv run python x.py", "uv"),
            ("env A=1 uv run python x.py", "uv"),
            (
                ".venv/bin/accelerate launch train.py",
                ".venv/bin/accelerate",
            ),
            ("node run.mjs --python python3", "node"),
            ("pythonic x", "pythonic"),
        ] {
            assert_eq!(
                started(command),
                (String::new(), word.to_owned(), false),
                "{command}"
            );
        }
        // Nothing that the shell would have to run is repeated to ask a question.
        assert_eq!(
            started("export ID=$(./next-id --of (a b)) && SEED=`date +%s` B=1 python x.py"),
            ("B=1 ".to_owned(), "python".to_owned(), true)
        );
        assert_eq!(started_program("cd $(./where) && python x.py"), None);
        assert_eq!(started_program("  "), None);
        assert_eq!(started_program("cd somewhere"), None);
    }

    #[test]
    fn what_differs_is_said_with_what_matters_most_first() {
        let before = json!({ "version": "3.11.9", "packages": { "attrs": "1", "numpy": "1.26.4", "torch": "2.5.1", "trl": "0.9.0.dev0" }, "from": { "trl": { "commit": "aaaaaaaaaaaaaaaa" } } });
        let after = json!({ "version": "3.12.4", "packages": { "attrs": "2", "einops": "0.8", "numpy": "1.26.4", "torch": "2.6.0", "trl": "0.9.0.dev0" }, "from": { "trl": { "commit": "bbbbbbbbbbbbbbbb" } } });
        let changes = environment_changes(&before, &after).unwrap();
        assert_eq!(
            changes_said(&changes, 4),
            "Python 3.11.9 → 3.12.4, torch 2.5.1 → 2.6.0, trl 0.9.0.dev0 at aaaaaaaaaa → 0.9.0.dev0 at bbbbbbbbbb, attrs 1 → 2, and 1 more"
        );
        assert!(!environments_agree(&changes));
        assert!(environments_agree(
            &environment_changes(&before, &before).unwrap()
        ));
        // Neither a guess nor an environment that could not be read says that anything changed, or that nothing did.
        let mut guessed = before.clone();
        guessed["by"] = json!("project");
        assert_eq!(environment_changes(&guessed, &after), None);
        assert_eq!(
            environment_changes(&json!({ "reason": "not there" }), &after),
            None
        );
        let gone =
            environment_changes(&after, &json!({ "version": "3.12.4", "packages": {} })).unwrap();
        assert!(changes_said(&gone, 1).starts_with("torch 2.6.0 → gone"));
    }

    #[test]
    fn a_model_is_told_the_packages_that_matter_and_how_many_there_are() {
        let environment = json!({ "by": "command", "version": "3.12.4", "sha256": "ab", "packages": { "attrs": "1", "torch": "2.5.1", "trl": "0.9.0.dev0", "zipp": "3" }, "from": { "trl": { "commit": "aaaaaaaaaaaaaaaa" } } });
        assert_eq!(
            told_briefly(&environment),
            json!({ "by": "command", "version": "3.12.4", "sha256": "ab", "packages": { "torch": "2.5.1", "trl": "0.9.0.dev0 at aaaaaaaaaa" }, "count": 4 })
        );
        let unread = json!({ "asked": "python", "reason": "gone" });
        assert_eq!(told_briefly(&unread), unread);
    }

    #[test]
    fn a_program_is_led_to_by_what_turns_on_an_environment_before_it() {
        for (command, led) in [
            (". .venv/bin/activate && accelerate launch x.py", true),
            ("export PATH=/opt/lab/bin:$PATH; torchrun x.py", true),
            ("PATH=/opt/lab/bin:$PATH torchrun x.py", true),
            ("cd sub && A=1 torchrun x.py", false),
        ] {
            assert_eq!(started_program(command).unwrap().led, led, "{command}");
        }
    }

    #[test]
    fn uvs_environment_is_told_by_its_own_words_and_not_by_the_programs() {
        use UvEnvironment::{Named, Own, Projects};
        for (command, environment, program) in [
            (
                "uv run train.py --with-cot -p 0.9",
                Projects,
                Some("train.py"),
            ),
            (
                "A=1 uv run --extra gpu --quiet python x.py",
                Projects,
                Some("python"),
            ),
            ("cd sub && uv run -m pkg.train", Projects, Some("pkg.train")),
            ("uv run --with torch x.py", Own, None),
            ("uv run -p 3.12 x.py", Own, None),
            ("uvx ruff check", Own, None),
            ("uv tool run ruff", Own, None),
            ("uv run --project ../other x.py", Named, Some("x.py")),
            ("uv --directory ../other run x.py", Named, Some("x.py")),
            (
                "UV_PROJECT_ENVIRONMENT=/opt/env uv run x.py",
                Named,
                Some("x.py"),
            ),
        ] {
            let expected = (environment, program.map(str::to_owned));
            assert_eq!(uv_environment(command), expected, "{command}");
        }
    }
}
