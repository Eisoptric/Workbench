//! Other git repositories inside a project: a cloned benchmark, a submodule. A version names each by its commit and by
//! the files in it that differ from that, and a run reads them where they are. Such a folder may come from anyone, and
//! its own settings can name programs for git to run, so git is asked about it with those set aside.
use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use workbench_domain::research::sha256_hex;

use super::freeze::{hash_file, parse_status};
use super::snapshot::written;
use crate::records::text;

/// How long git gets to look at one repository.
pub(super) const PATIENCE: Duration = Duration::from_secs(120);
/// The most changed files of a repository that a version names one by one; more are told by one hash of them all.
const NAMED: usize = 200;
/// The most changed files that are told apart by their content; past them only their names and sizes count.
const READ: usize = 2_000;
/// A changed file larger than this is told by its size and by pieces from all over it.
const READ_WHOLE: u64 = 16 * 1024 * 1024;
/// How many pieces of a large file are read, and how long each is.
const PIECES: u64 = 64;
const PIECE: u64 = 64 * 1024;
/// What stands for changes that could not be looked at.
const NOT_LOOKED_AT: &str = "not looked at";
/// The settings git gets over a folder's own: nothing is run for a look, and nothing is fetched.
const SET_ASIDE: [&str; 3] = [
    "core.fsmonitor=false",
    "core.hooksPath=/dev/null",
    "protocol.allow=never",
];

/// The settings that turn one filter off.
const FILTER_OFF: [&str; 4] = ["clean=", "smudge=", "process=", "required=false"];

/// What `git lfs install --local` writes into a repository's own settings: Git LFS itself, found on the PATH.
const LFS: [&str; 6] = [
    "git-lfs clean -- %f",
    "git-lfs smudge -- %f",
    "git-lfs smudge --skip -- %f",
    "git-lfs filter-process",
    "git-lfs filter-process --skip",
    "true",
];

/// What programs leave in a folder they were only read from. It is no part of what anybody froze.
const LEFT_BEHIND: [&str; 7] = [
    "__pycache__",
    ".DS_Store",
    ".ipynb_checkpoints",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    "Thumbs.db",
];

/// Whether a path is, or is in, something a program left behind, git's own folder in a clone, or a Python package's own
/// notes of having been installed from here.
pub(super) fn left_behind(path: &str) -> bool {
    path.split('/')
        .any(|part| part == ".git" || part.ends_with(".egg-info") || LEFT_BEHIND.contains(&part))
}

/// A file of a repository that is not as in its commit.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Change {
    /// What tells its content from another's. None when it is gone.
    content: Option<String>,
    /// Whether git does not have it at all.
    untracked: bool,
}

/// Another repository inside the project, as it is now.
#[derive(Debug, Default)]
pub(super) struct Repository {
    /// The commit it is at. None before its first.
    pub commit: Option<String>,
    /// What in it is not as in that commit, by path.
    changes: BTreeMap<String, Change>,
    /// Whether git could not say what is.
    unread: bool,
}

impl Repository {
    /// Whether it has changes of its own.
    pub fn changed(&self) -> bool {
        self.unread || !self.changes.is_empty()
    }

    /// One hash for all its changes.
    fn whole(&self) -> String {
        if self.unread {
            return NOT_LOOKED_AT.to_owned();
        }
        let mut listing = String::new();
        for (path, change) in &self.changes {
            let content = change.content.as_deref().unwrap_or("gone");
            listing.push_str(&format!("{path}\0{content}\n"));
        }
        sha256_hex(listing.as_bytes())
    }

    /// How a version writes it down.
    pub fn entry(&self, path: &str) -> Value {
        let named = !self.unread && self.changes.len() <= NAMED;
        let list: Vec<Value> = self
            .changes
            .iter()
            .filter(|_| named)
            .map(|(path, change)| json!({ "path": path, "sha256": change.content }))
            .collect();
        let mut entry = json!({
            "path": path, "state": "repository", "sha256": null, "size": null, "saved": false,
            "commit": self.commit, "changes": list,
        });
        if !named {
            entry["changesSha256"] = json!(self.whole());
        }
        entry
    }

    /// What of it is no longer as a version wrote it down: itself when it is at another commit, or its files. A file that
    /// was added to it since is not among them: the version's run would not have looked for it.
    fn differs(&self, recorded: &Value) -> Vec<String> {
        let path = text(recorded, "path");
        let itself = || vec![path.to_owned()];
        if self.commit.as_deref() != recorded["commit"].as_str() {
            return itself();
        }
        if let Some(whole) = recorded["changesSha256"].as_str() {
            return if self.whole() == whole {
                Vec::new()
            } else {
                itself()
            };
        }
        if self.unread {
            return itself();
        }
        let list = recorded["changes"]
            .as_array()
            .map_or(&[][..], Vec::as_slice);
        let known: HashSet<&str> = list.iter().map(|change| text(change, "path")).collect();
        let frozen = list.iter().filter(|change| {
            let now = self.changes.get(text(change, "path"));
            now.is_none_or(|now| now.content.as_deref() != change["sha256"].as_str())
        });
        let since = self
            .changes
            .iter()
            .filter(|(path, change)| !change.untracked && !known.contains(path.as_str()));
        let mut differs: Vec<String> = frozen
            .map(|change| text(change, "path"))
            .chain(since.map(|(path, _)| path.as_str()))
            .map(|file| format!("{path}/{file}"))
            .collect();
        differs.sort();
        differs
    }
}

/// How a version writes down a submodule that was never fetched: its folder is empty, and stays so in the version's runs.
pub(super) fn not_fetched(path: &str) -> Value {
    json!({
        "path": path, "state": "repository", "sha256": null, "size": null, "saved": false, "commit": null,
        "fetched": false,
    })
}

/// Git in `folder`, with these settings over its own.
pub(super) fn git(folder: &Path, settings: &[String]) -> Command {
    let mut command = Command::new("git");
    workbench_tools::no_window(&mut command);
    for setting in settings {
        command.args(["-c", setting]);
    }
    command
        .current_dir(folder)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0");
    command
}

/// What a command answers when it is given `input`. Nothing when it fails.
pub(super) async fn answer(mut command: Command, input: &str) -> Option<String> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command.spawn().ok()?;
    let mut to = child.stdin.take()?;
    // Written while the answer is read: with much of both, each side would wait for the other.
    let given = async move {
        let _ = to.write_all(input.as_bytes()).await;
    };
    let both = async { tokio::join!(given, child.wait_with_output()).1 };
    let output = tokio::time::timeout(PATIENCE, both).await.ok()?.ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The settings that are set aside in every folder.
fn set_aside() -> Vec<String> {
    SET_ASIDE.map(str::to_owned).to_vec()
}

/// The settings to ask with where git reads or writes the project's files through filters. A filter that the repository's
/// own settings name is a program that came with the folder, so it is set aside; one the user set up for every repository,
/// and Git LFS, stay. Nothing when that cannot be told or done.
pub(super) async fn without_own_filters(source: &Path) -> Option<Vec<String>> {
    let mut settings = set_aside();
    // All settings together, as git reads them for its work: whether a file is included can depend on any of the others.
    let ask = async |scopes: bool| {
        let mut command = git(source, &set_aside());
        command.args(["config", "--null"]);
        if scopes {
            command.arg("--show-scope");
        }
        command
            .args(["--get-regexp", r"^filter\."])
            .stdin(Stdio::null())
            .kill_on_drop(true);
        let output = tokio::time::timeout(PATIENCE, command.output()).await;
        output.ok()?.ok()
    };
    let mut scopes = true;
    let mut output = ask(scopes).await?;
    // Git before 2.26 does not say where a setting is from; then every filter counts as the repository's own.
    if output.status.code() == Some(129) {
        scopes = false;
        output = ask(scopes).await?;
    }
    match output.status.code() {
        Some(0) => {}
        // There are none.
        Some(1) => return Some(settings),
        _ => return None,
    }
    let said = String::from_utf8_lossy(&output.stdout);
    // The scope when it is asked for, then a name and its value on two lines, over and over.
    let mut parts = said.split('\0');
    while let Some(part) = parts.next().filter(|part| !part.is_empty()) {
        let (scope, setting) = if scopes {
            (part, parts.next()?)
        } else {
            ("", part)
        };
        let (key, value) = setting.split_once('\n').unwrap_or((setting, ""));
        let users = matches!(scope, "system" | "global" | "command");
        if users || (key.starts_with("filter.lfs.") && LFS.contains(&value)) {
            continue;
        }
        let (filter, _) = key.rsplit_once('.')?;
        if !can_be_set(filter) {
            return None;
        }
        settings.extend(FILTER_OFF.map(|off| format!("{filter}.{off}")));
    }
    Some(settings)
}

/// Whether a setting over a filter of this name can be written: not with a `=` in it, nor when it is no plain text.
fn can_be_set(filter: &str) -> bool {
    !filter.contains(['=', char::REPLACEMENT_CHARACTER])
}

/// Git's answer about the project's own folder, given without running what its settings name. Nothing when it fails.
pub(super) async fn quietly(source: &Path, args: &[&str]) -> Option<String> {
    let mut command = git(source, &set_aside());
    command.args(args);
    answer(command, "").await
}

/// What has changed in the project's own folder since its commit, as `git status` lists it. What has changed inside a
/// submodule is left for `repository_at`.
pub(super) async fn status(source: &Path) -> Option<String> {
    let args = [
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
        "--no-renames",
        "--ignore-submodules=dirty",
        "--",
        ".",
    ];
    let mut command = git(source, &without_own_filters(source).await?);
    command.args(args);
    answer(command, "").await
}

/// Another repository and the settings to ask about it with.
struct Asked<'a> {
    folder: &'a Path,
    settings: Vec<String>,
}

impl Asked<'_> {
    /// Git's answer about this repository, never about one around it.
    async fn ask(&self, args: &[&str], input: &str) -> Option<String> {
        let mut command = git(self.folder, &self.settings);
        command
            .args(args)
            // The folder is the working tree, whatever its settings say, and an unusable `.git` is not looked past.
            .env("GIT_WORK_TREE", self.folder)
            .env("GIT_CEILING_DIRECTORIES", self.folder.parent()?);
        answer(command, input).await
    }

    /// Turns off the repository's filters, which are programs that git runs on a file to compare it. Says whether it could.
    async fn without_filters(&mut self) -> bool {
        let names = [
            "config",
            "--null",
            "--name-only",
            "--get-regexp",
            r"^filter\.",
        ];
        let names = self.ask(&names, "").await.unwrap_or_default();
        for key in names.split('\0').filter(|key| !key.is_empty()) {
            let Some((filter, _)) = key.rsplit_once('.') else {
                continue;
            };
            if !can_be_set(filter) {
                return false;
            }
            for off in FILTER_OFF {
                let setting = format!("{filter}.{off}");
                if !self.settings.contains(&setting) {
                    self.settings.push(setting);
                }
            }
        }
        true
    }

    /// The files in it that are not as in its commit.
    async fn changes(&self) -> Option<BTreeMap<String, Change>> {
        let status = [
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--no-renames",
            "--ignore-submodules=all",
        ];
        let status = self.ask(&status, "").await?;
        let mut found = parse_status(&status, "");
        found.retain(|(path, _)| !left_behind(path));
        found.sort();
        let noted = self.noted(&found).await;
        let mut changes = BTreeMap::new();
        for (at, (path, state)) in found.into_iter().enumerate() {
            let file = self.folder.join(&path);
            let noted = noted.get(&path);
            let content = match noted {
                Some(_) => hash_file(&file).await.ok().map(|(sha256, _)| sha256),
                None => content_of(&file, at < READ).await,
            };
            if noted.is_none() || noted != content.as_ref() {
                let untracked = state == "untracked";
                changes.insert(path, Change { content, untracked });
            }
        }
        Some(changes)
    }

    /// Of files git takes for changed, those it keeps only a note of, as Git LFS does with large ones, each with the hash
    /// its note has. Without the filter that made the note, git cannot tell that such a file is the same.
    async fn noted(&self, found: &[(String, &str)]) -> BTreeMap<String, String> {
        let mut noted = BTreeMap::new();
        let known = found.iter().filter(|(_, state)| *state != "untracked");
        let asked: String = known.map(|(path, _)| format!("{path}\0")).collect();
        if asked.is_empty() {
            return noted;
        }
        let said = self
            .ask(&["check-attr", "-z", "--stdin", "filter"], &asked)
            .await
            .unwrap_or_default();
        // A path, the attribute asked for and what it is, over and over.
        let parts: Vec<&str> = said.split('\0').collect();
        for [path, _, filter] in parts.as_chunks().0 {
            if *filter != "lfs" {
                continue;
            }
            let note = self
                .ask(&["cat-file", "blob", &format!(":{path}")], "")
                .await
                .unwrap_or_default();
            if let Some(hash) = note
                .lines()
                .find_map(|line| line.strip_prefix("oid sha256:"))
            {
                noted.insert((*path).to_owned(), hash.to_owned());
            }
        }
        noted
    }
}

/// The repository in `folder`. Nothing for a folder that is none.
pub(super) async fn repository_at(folder: &Path) -> Option<Repository> {
    tokio::fs::symlink_metadata(folder.join(".git"))
        .await
        .ok()?;
    let settings = set_aside();
    let mut asked = Asked { folder, settings };
    let commit = asked
        .ask(&["rev-parse", "--verify", "-q", "HEAD"], "")
        .await
        .map(|commit| commit.trim().to_owned());
    let changes = if asked.without_filters().await {
        asked.changes().await
    } else {
        None
    };
    Some(Repository {
        commit,
        unread: changes.is_none(),
        changes: changes.unwrap_or_default(),
    })
}

/// What tells a file's content from another's, by its name and size alone when not `read`. Nothing for a file that is gone.
async fn content_of(path: &Path, read: bool) -> Option<String> {
    let info = tokio::fs::symlink_metadata(path).await.ok()?;
    if info.file_type().is_symlink() {
        let to = tokio::fs::read_link(path).await.unwrap_or_default();
        return Some(sha256_hex(to.to_string_lossy().as_bytes()));
    }
    let size = info.len();
    if !info.is_file() || !read {
        return Some(format!("{size} bytes"));
    }
    if size <= READ_WHOLE {
        return Some(match hash_file(path).await {
            Ok((sha256, _)) => sha256,
            Err(_) => "unread".to_owned(),
        });
    }
    let path = path.to_path_buf();
    let sampled = tokio::task::spawn_blocking(move || sampled(&path, size)).await;
    Some(match sampled {
        Ok(Ok(sha256)) => format!("{size} bytes, {sha256}"),
        _ => "unread".to_owned(),
    })
}

/// The hash of pieces from all over a large file.
fn sampled(path: &Path, size: u64) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut pieces = Vec::new();
    for piece in 0..PIECES {
        file.seek(SeekFrom::Start((size - PIECE) * piece / (PIECES - 1)))?;
        (&mut file).take(PIECE).read_to_end(&mut pieces)?;
    }
    Ok(sha256_hex(&pieces))
}

/// A repository in the project as it is now, and what of it is no longer as a version wrote it down.
pub(super) async fn differences(
    source: &Path,
    recorded: &Value,
) -> (Option<Repository>, Vec<String>) {
    let path = text(recorded, "path");
    if recorded["fetched"] == false {
        // A run of the version has its folder empty, whatever is in it now.
        return (None, Vec::new());
    }
    match repository_at(&source.join(path)).await {
        Some(now) => {
            let differs = now.differs(recorded);
            (Some(now), differs)
        }
        None => (None, vec![path.to_owned()]),
    }
}

/// The project's submodules, by path from its folder.
pub(super) async fn submodules(source: &Path) -> Vec<String> {
    let listed = quietly(source, &["ls-files", "--stage", "-z"])
        .await
        .unwrap_or_default();
    listed
        .split('\0')
        .filter_map(|entry| entry.strip_prefix("160000 "))
        .filter_map(|entry| Some(entry.split_once('\t')?.1.to_owned()))
        .collect()
}

/// The commit that a submodule is to be at, as the commit of the folder around it says.
pub(super) async fn submodule_commit(source: &Path, path: &str) -> Option<String> {
    let listed = quietly(source, &["ls-files", "--stage", "-z", "--", path]).await?;
    let entry = listed
        .split('\0')
        .find_map(|entry| entry.strip_prefix("160000 "))?;
    Some(entry.split(' ').next()?.to_owned())
}

/// The project's own other worktrees that lie in its folder, by path from there. They are other states of the same
/// project, and no part of this one.
pub(super) async fn own_worktrees(source: &Path) -> HashSet<String> {
    let Ok(here) = tokio::fs::canonicalize(source).await else {
        return HashSet::new();
    };
    let listed = quietly(source, &["worktree", "list", "--porcelain"])
        .await
        .unwrap_or_default();
    let mut inside = HashSet::new();
    for place in listed
        .lines()
        .filter_map(|line| line.strip_prefix("worktree "))
    {
        if let Ok(place) = tokio::fs::canonicalize(place).await
            && let Ok(relative) = place.strip_prefix(&here)
            && !relative.as_os_str().is_empty()
        {
            inside.insert(written(relative));
        }
    }
    inside
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_programs_leave_behind_is_told_from_what_people_put_there() {
        for left in [
            ".DS_Store",
            "utils/__pycache__/a.pyc",
            "models/gpt2/.git/index",
            "src/bench.egg-info/PKG-INFO",
        ] {
            assert!(left_behind(left), "{left}");
        }
        for kept in ["data/set.jsonl", ".gitignore", "egg-info", "cache/a"] {
            assert!(!left_behind(kept), "{kept}");
        }
    }

    fn repository(changes: &[(&str, Option<&str>, bool)]) -> Repository {
        Repository {
            commit: Some("abc".to_owned()),
            changes: changes
                .iter()
                .map(|(path, content, untracked)| {
                    let content = content.map(str::to_owned);
                    let untracked = *untracked;
                    ((*path).to_owned(), Change { content, untracked })
                })
                .collect(),
            unread: false,
        }
    }

    #[test]
    fn a_repository_differs_from_a_version_by_what_the_versions_run_would_read() {
        let then = repository(&[("a.py", Some("1"), false), ("mine.py", Some("2"), true)]);
        let recorded = then.entry("vendor/bench");
        assert_eq!(then.differs(&recorded), Vec::<String>::new());
        for (now, expected) in [
            // Something was added to it since.
            (
                repository(&[
                    ("a.py", Some("1"), false),
                    ("mine.py", Some("2"), true),
                    ("results/x.json", Some("3"), true),
                ]),
                vec![],
            ),
            (
                repository(&[("a.py", Some("9"), false), ("b.py", None, false)]),
                vec![
                    "vendor/bench/a.py",
                    "vendor/bench/b.py",
                    "vendor/bench/mine.py",
                ],
            ),
        ] {
            assert_eq!(now.differs(&recorded), expected);
        }
        let mut moved = repository(&[]);
        moved.commit = Some("def".to_owned());
        assert_eq!(moved.differs(&recorded), ["vendor/bench"]);
    }

    #[test]
    fn a_repository_with_very_many_changes_is_told_by_one_hash() {
        let paths: Vec<String> = (0..=NAMED).map(|at| format!("images/{at}.png")).collect();
        let changes: Vec<(&str, Option<&str>, bool)> = paths
            .iter()
            .map(|path| (path.as_str(), Some("1"), true))
            .collect();
        let mut now = repository(&changes);
        let recorded = now.entry("vendor/bench");
        assert_eq!(recorded["changes"], json!([]));
        assert!(now.differs(&recorded).is_empty());
        now.changes.remove("images/7.png");
        assert_eq!(now.differs(&recorded), ["vendor/bench"]);
    }

    #[test]
    fn a_large_file_is_told_by_pieces_from_all_over_it() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("weights.bin");
        let size = READ_WHOLE + 4_321;
        let mut content = vec![7_u8; usize::try_from(size).unwrap()];
        std::fs::write(&path, &content).unwrap();
        let before = sampled(&path, size).unwrap();
        assert_eq!(sampled(&path, size).unwrap(), before);
        *content.last_mut().unwrap() = 8;
        std::fs::write(&path, &content).unwrap();
        assert_ne!(sampled(&path, size).unwrap(), before);
    }

    #[tokio::test]
    async fn filters_of_the_repositorys_own_settings_are_set_aside_but_git_lfs() {
        let folder = tempfile::tempdir().expect("a folder");
        let git = |args: &[&str]| {
            let done = std::process::Command::new("git")
                .args(args)
                .current_dir(folder.path())
                .status()
                .expect("git runs");
            assert!(done.success(), "git {args:?}");
        };
        git(&["init", "-q"]);
        let settings = async || without_own_filters(folder.path()).await;
        assert_eq!(settings().await, Some(set_aside()));

        git(&["config", "filter.lfs.process", "git-lfs filter-process"]);
        git(&["config", "filter.lfs.smudge", "git-lfs smudge -- %f"]);
        git(&["config", "filter.lfs.required", "true"]);
        assert_eq!(settings().await, Some(set_aside()));

        // One that an included file names is the repository's own too.
        std::fs::write(
            folder.path().join(".git/more"),
            "[filter \"x\"]\n\tsmudge = program\n",
        )
        .expect("more settings");
        git(&["config", "include.path", "more"]);
        let found = settings().await.expect("settings");
        assert!(found.contains(&"filter.x.smudge=".to_owned()), "{found:?}");
        assert!(!found.iter().any(|setting| setting.contains("lfs")));

        git(&["config", "filter.lfs.process", "program"]);
        let found = settings().await.expect("settings");
        assert!(found.contains(&"filter.lfs.process=".to_owned()));

        git(&["config", "extensions.worktreeConfig", "true"]);
        git(&["config", "--worktree", "filter.w.clean", "program"]);
        let found = settings().await.expect("settings");
        assert!(found.contains(&"filter.w.clean=".to_owned()));

        // Git includes a file of the worktree's settings by a remote that the repository's name.
        git(&["config", "remote.origin.url", "https://example.invalid/a"]);
        std::fs::write(
            folder.path().join(".git/by-remote"),
            "[filter \"r\"]\n\tclean = program\n",
        )
        .expect("more settings");
        let when = "includeIf.hasconfig:remote.*.url:https://example.invalid/a.path";
        git(&["config", "--worktree", when, "by-remote"]);
        let found = settings().await.expect("settings");
        assert!(found.contains(&"filter.r.clean=".to_owned()), "{found:?}");

        // A name that is no UTF-8 cannot be written over.
        let config = folder.path().join(".git/config");
        let before = std::fs::read(&config).expect("the settings");
        let odd = [&before[..], b"[filter \"x\xff\"]\n\tclean = program\n"].concat();
        std::fs::write(&config, odd).expect("an odd name");
        assert_eq!(settings().await, None, "it cannot be turned off");
        std::fs::write(&config, before).expect("the settings again");

        git(&["config", "filter.a=b.smudge", "program"]);
        assert_eq!(settings().await, None, "it cannot be turned off");
    }
}
