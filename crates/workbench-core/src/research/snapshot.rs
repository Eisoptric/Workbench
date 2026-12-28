//! A run's own copy of what its version froze, made before the run starts and checked file by file, so editing the
//! project while it runs changes nothing it reads. What could not be fixed is listed as uncontrolled rather than
//! passed off as part of the version.
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use tokio::task::JoinSet;
use workbench_domain::research::sha256_hex;
use workbench_domain::time::{iso_time, now_millis};

use super::folders::Folders;
use super::freeze::{EXECUTABLE, hash_file};
use super::repositories::{self, left_behind, own_worktrees};
use crate::records::text;
use crate::worktrees::run_git;
use crate::{CoreError, Kernel};

/// Where runs' snapshots are made, in the app's own data folder.
const SNAPSHOTS: &str = "run-snapshots";
/// A data file larger than this is linked rather than copied where copying is not copy-on-write; it is then checked
/// before and after the run instead of being fixed.
#[cfg(not(target_os = "macos"))]
const LINK_ABOVE: u64 = 1024 * 1024 * 1024;
/// What a snapshot's files are protected by while the run reads them.
pub(super) const ISOLATION: &str = "read-only permissions";

/// A run's snapshot: the tree the command runs in, and what was observed while making it.
pub(super) struct Snapshot {
    pub tree: PathBuf,
    pub observed: Value,
}

/// One file the snapshot holds, how it got there, and whether it matched the version.
fn entry(path: &str, role: &str, sha256: &str, size: u64, how: &str) -> Value {
    json!({ "path": path, "role": role, "sha256": sha256, "size": size, "how": how })
}

/// A path inside a snapshot as the records write it, with `/` between its parts on every system.
pub(super) fn written(path: &Path) -> String {
    path.to_string_lossy()
        .replace(std::path::MAIN_SEPARATOR, "/")
}

/// Every regular file under a folder, by path relative to it, not following links.
pub(super) fn files_in(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut pending = vec![PathBuf::new()];
    while let Some(relative) = pending.pop() {
        let Ok(reading) = std::fs::read_dir(root.join(&relative)) else {
            continue;
        };
        for item in reading.flatten() {
            let Ok(kind) = item.file_type() else { continue };
            let path = relative.join(item.file_name());
            if kind.is_dir() {
                pending.push(path);
            } else if kind.is_file() {
                found.push(written(&path));
            }
        }
    }
    found.sort();
    found
}

/// The links under `root` whose targets lie outside it, by path relative to it, with the target as the link names
/// it. Links that stay inside are part of the snapshot like any file.
fn outward_links(root: &Path) -> Vec<(String, String)> {
    let Ok(inside) = std::fs::canonicalize(root) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    let mut pending = vec![PathBuf::new()];
    while let Some(relative) = pending.pop() {
        let Ok(reading) = std::fs::read_dir(root.join(&relative)) else {
            continue;
        };
        for item in reading.flatten() {
            let Ok(kind) = item.file_type() else { continue };
            let path = relative.join(item.file_name());
            if kind.is_dir() {
                pending.push(path);
            } else if kind.is_symlink() {
                let target = std::fs::read_link(item.path())
                    .map(|target| target.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let leaves = std::fs::canonicalize(item.path())
                    .map_or(true, |resolved| !resolved.starts_with(&inside));
                if leaves {
                    found.push((written(&path), target));
                }
            }
        }
    }
    found.sort();
    found
}

/// Whether a link at `path` in a project names a place out of it by a relative path.
fn leads_out(path: &str, target: &str) -> bool {
    let mut depth = path.split('/').count() - 1;
    for part in Path::new(target).components() {
        match part {
            std::path::Component::ParentDir if depth == 0 => return true,
            std::path::Component::ParentDir => depth -= 1,
            std::path::Component::Normal(_) => depth += 1,
            std::path::Component::CurDir => {}
            _ => return false,
        }
    }
    false
}

/// Points the links that lead out of the project by a relative path at where they lead from there: the snapshot lies in
/// another place, where the same path would lead nowhere, or to something else.
async fn lead_out_as_there(source: &Path, tree: &Path) -> Result<(), CoreError> {
    let links = {
        let tree = tree.to_path_buf();
        tokio::task::spawn_blocking(move || outward_links(&tree))
            .await
            .map_err(|error| CoreError::new(500, error.to_string()))?
    };
    for (path, target) in links
        .iter()
        .filter(|(path, target)| leads_out(path, target))
    {
        let from = source.join(path);
        let there = from.parent().map(|folder| folder.join(target));
        if let Some(there) = there
            && let Ok(there) = tokio::fs::canonicalize(there).await
        {
            let at = tree.join(path);
            tokio::fs::remove_file(&at).await?;
            make_link(&there, &at).await?;
        }
    }
    Ok(())
}

/// Copies a file, copy-on-write where the file system can (APFS, Btrfs, XFS), in the place of what is there.
fn copy_into(from: &Path, to: &Path) -> std::io::Result<()> {
    let _ = std::fs::remove_file(to);
    std::fs::copy(from, to).map(|_| ())
}

/// Puts a file of the project where the snapshot has it, copied, or linked when copying would take long, and says which.
/// The place has to be ready: see `make_room`.
async fn place(from: &Path, to: &Path) -> Result<&'static str, CoreError> {
    let size = tokio::fs::metadata(from).await?.len();
    if links(size) {
        let _ = tokio::fs::remove_file(to).await;
        link_to(from, to).await?;
        return Ok("linked");
    }
    let (from, to) = (from.to_path_buf(), to.to_path_buf());
    tokio::task::spawn_blocking(move || copy_into(&from, &to))
        .await
        .map_err(|error| CoreError::new(500, error.to_string()))??;
    Ok("copied")
}

/// Makes the folders a file of the tree goes in. One that is there as a link is refused: writing through it would write
/// where it leads, which may be outside the snapshot. On a file system that takes `A` and `a` for one name a commit can
/// hold both, the link and the file under it.
async fn make_room(tree: &Path, target: &Path) -> Result<(), CoreError> {
    let folders = target
        .parent()
        .and_then(|parent| parent.strip_prefix(tree).ok())
        .ok_or_else(|| CoreError::new(500, "A file of the version has no place in its copy."))?;
    let mut at = tree.to_path_buf();
    for folder in folders.components() {
        at.push(folder);
        match tokio::fs::symlink_metadata(&at).await {
            Ok(info) if info.is_dir() => {}
            Ok(_) => {
                return Err(CoreError::new(
                    409,
                    format!(
                        "The version cannot be laid out: it has {} under {}, which is no folder in it.",
                        written(target.strip_prefix(tree).unwrap_or(target)),
                        written(at.strip_prefix(tree).unwrap_or(&at)),
                    ),
                ));
            }
            Err(_) => tokio::fs::create_dir(&at).await?,
        }
    }
    Ok(())
}

/// Where in the tree a file of the project goes that is reached there through a link: where it really is in the project.
/// Nothing for one that is not in the project at all.
async fn behind(source: &Path, from: &Path, tree: &Path) -> Option<PathBuf> {
    let source = tokio::fs::canonicalize(source).await.ok()?;
    let from = tokio::fs::canonicalize(from).await.ok()?;
    Some(tree.join(from.strip_prefix(source).ok()?))
}

/// Takes a file or a link out of the tree, with the folders it leaves empty, so that something else can have their place.
/// Nothing is done under a link, which leads elsewhere.
async fn take_out(tree: &Path, path: &str) {
    let mut at = tree.to_path_buf();
    let mut folders = Vec::new();
    for part in path.split('/') {
        folders.push(at.clone());
        at.push(part);
        let link = tokio::fs::symlink_metadata(&at)
            .await
            .is_ok_and(|info| info.file_type().is_symlink());
        if link && at != tree.join(path) {
            return;
        }
    }
    if tokio::fs::remove_file(&at).await.is_err() {
        return;
    }
    // The first is the tree itself, which stays.
    for folder in folders.iter().skip(1).rev() {
        if tokio::fs::remove_dir(folder).await.is_err() {
            return;
        }
    }
}

/// Whether a file of this size is linked instead of copied on this system.
fn links(size: u64) -> bool {
    #[cfg(target_os = "macos")]
    {
        let _ = size;
        false
    }
    #[cfg(not(target_os = "macos"))]
    {
        size > LINK_ABOVE
    }
}

/// Makes the snapshot's files read-only; its folders stay writable, so a program can still write new files there. A file
/// that can be run still can.
fn protect(tree: &Path, files: &[String]) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for file in files {
            let path = tree.join(file);
            if let Ok(info) = std::fs::symlink_metadata(&path)
                && info.is_file()
            {
                let mode = info.permissions().mode() & 0o555 | 0o444;
                let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode));
            }
        }
    }
    #[cfg(not(unix))]
    for file in files {
        // Not through a link: that would mark the file it leads to, outside the snapshot.
        let path = tree.join(file);
        if let Ok(info) = std::fs::symlink_metadata(&path)
            && info.is_file()
        {
            let mut permissions = info.permissions();
            permissions.set_readonly(true);
            let _ = std::fs::set_permissions(&path, permissions);
        }
    }
}

/// Makes `at` a link that names `to`, as written.
#[cfg(unix)]
async fn make_link(to: &Path, at: &Path) -> std::io::Result<()> {
    tokio::fs::symlink(to, at).await
}

/// Makes `at` a link that names `to`, as written. Windows has one kind of link for a folder and another for a file,
/// and lets an account make either only with Developer Mode on or as an administrator; without that, a folder is
/// joined by a junction, which any account may make.
#[cfg(windows)]
async fn make_link(to: &Path, at: &Path) -> std::io::Result<()> {
    let resolved = match at.parent() {
        Some(parent) if to.is_relative() => parent.join(to),
        _ => to.to_path_buf(),
    };
    if !tokio::fs::metadata(&resolved)
        .await
        .is_ok_and(|info| info.is_dir())
    {
        return tokio::fs::symlink_file(to, at).await;
    }
    let refused = match tokio::fs::symlink_dir(to, at).await {
        Ok(()) => return Ok(()),
        Err(error) => error,
    };
    let mut joining = tokio::process::Command::new(
        std::env::var_os("COMSPEC").unwrap_or_else(|| "cmd.exe".into()),
    );
    workbench_tools::no_window(&mut joining);
    let joined = joining
        .raw_arg(format!(
            "/d /c mklink /J \"{}\" \"{}\"",
            at.display(),
            resolved.display()
        ))
        .output()
        .await;
    if joined.is_ok_and(|output| output.status.success()) {
        Ok(())
    } else {
        Err(refused)
    }
}

/// Makes `at` a link to something of the project. What is a link there itself, such as a data folder on shared storage, is
/// followed first: the sandbox hides the project on Linux, and with it a link on the way.
async fn link_to(from: &Path, at: &Path) -> std::io::Result<()> {
    let is_link = tokio::fs::symlink_metadata(from)
        .await
        .is_ok_and(|info| info.is_symlink());
    if cfg!(unix)
        && is_link
        && let Ok(real) = tokio::fs::canonicalize(from).await
    {
        return make_link(&real, at).await;
    }
    make_link(from, at).await
}

/// The program that unpacks an archive: Windows' own tar, since a `tar` first on the PATH there may be one that reads
/// `C:` as the name of another computer.
fn tar_program() -> PathBuf {
    if cfg!(windows)
        && let Some(root) = std::env::var_os("SYSTEMROOT")
    {
        return PathBuf::from(root).join("System32").join("tar.exe");
    }
    PathBuf::from("tar")
}

impl Kernel {
    /// The folder a run's snapshot is made in.
    pub(super) fn snapshot_folder(&self, run: &str) -> PathBuf {
        self.store.root().join(SNAPSHOTS).join(run)
    }

    /// Makes the run's snapshot from the version: the commit's files from git itself, the uncommitted changes from
    /// their saved copies, and the declared inputs, each checked against the hash the version recorded. Any difference
    /// refuses the run, naming the files. `held` is the local weights the version should have itself, by path and hash,
    /// since the project's have changed.
    pub(super) async fn prepare_snapshot(
        &self,
        records: &Path,
        source: &Path,
        version: &Value,
        held: &[(String, String)],
        run: &str,
    ) -> Result<Snapshot, CoreError> {
        let folder = self.snapshot_folder(run);
        let tree = folder.join("tree");
        let _ = tokio::fs::remove_dir_all(&folder).await;
        tokio::fs::create_dir_all(&tree).await?;
        let project = self.copied_from(source);
        let made = fill(
            Some(&records.join("objects")),
            Folders {
                own: source,
                project: project.as_deref(),
            },
            version,
            &folder,
            &tree,
            "Freeze a new version to run them.",
        )
        .await
        .and_then(|observed| {
            let files = observed["files"].as_array().map(Vec::as_slice);
            let other: Vec<&str> = held
                .iter()
                .filter(|(path, frozen)| {
                    weights_in(files.unwrap_or_default(), path).as_ref() != Some(frozen)
                })
                .map(|(path, _)| path.as_str())
                .collect();
            if other.is_empty() {
                return Ok(observed);
            }
            Err(CoreError::new(
                409,
                format!(
                    "This run was not started: version {} has only some of the weights at {}, and the project's have changed since. Put them back to run it again.",
                    version["number"],
                    other.join(", ")
                ),
            ))
        });
        match made {
            Ok(observed) => Ok(Snapshot { tree, observed }),
            Err(error) => {
                let _ = tokio::fs::remove_dir_all(&folder).await;
                Err(error)
            }
        }
    }

    /// After the run: checks the snapshot against what it was given, keeps what the program wrote, and removes it.
    pub(super) async fn close_snapshot(
        &self,
        run: &str,
        directory: &Path,
        observed: &Value,
        source: &Path,
        remove: bool,
    ) -> Value {
        close(
            &self.snapshot_folder(run),
            &directory.join("written"),
            observed,
            source,
            remove,
        )
        .await
    }
}

/// Whether a path from a record stays inside the folder it is joined to: relative, with no `..` and no root.
pub(super) fn plain_path(path: &str) -> bool {
    !path.is_empty()
        && Path::new(path).components().all(|part| {
            matches!(
                part,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        })
}

/// One thing a commit has, as git lists it.
struct Committed {
    /// What it is: a file, one that can be run, a link, or another repository.
    mode: String,
    /// What it holds: a file's or link's content, or the commit of the other repository.
    object: String,
    path: String,
}

/// How git names a link and another repository in a commit.
const LINK: &str = "120000";
const REPOSITORY: &str = "160000";

/// Everything a commit has under `source`, by path relative to it.
async fn committed(source: &Path, commit: &str) -> Result<Vec<Committed>, CoreError> {
    let listed = run_git(source, &["ls-tree", "-r", "-z", commit])
        .await
        .map_err(|message| unread(&message))?;
    Ok(listed
        .split('\0')
        .filter_map(|entry| {
            let (about, path) = entry.split_once('\t')?;
            let mut about = about.split(' ');
            let (mode, _, object) = (about.next()?, about.next()?, about.next()?);
            Some(Committed {
                mode: mode.to_owned(),
                object: object.to_owned(),
                path: path.to_owned(),
            })
        })
        .collect())
}

/// Another repository as a version has it that says no more of it than its commit does.
fn as_committed(other: &Committed) -> Value {
    json!({ "path": other.path, "commit": other.object })
}

/// The start of a hash, as it is shown.
fn short(hash: &str) -> &str {
    hash.get(..12).unwrap_or(hash)
}

/// How the commit a repository is at is told.
fn at_commit(commit: Option<&str>) -> String {
    commit.map_or_else(
        || "no commit".to_owned(),
        |commit| format!("commit {}…", short(commit)),
    )
}

/// Why a version's commit cannot be read.
fn unread(message: &str) -> CoreError {
    CoreError::new(
        409,
        format!("The version's commit could not be read from git: {message}"),
    )
}

/// What a version holds only by its hash and is no longer as it was: uncommitted files that were too large to save with
/// it, links, other repositories inside the project, and declared inputs that are not in its commit. Everything else is
/// rebuilt from git and the saved copies.
pub(super) async fn changed_since(
    folders: Folders<'_>,
    version: &Value,
) -> Result<Vec<String>, CoreError> {
    let source = folders.own;
    let list = |field: &str| version[field].as_array().cloned().unwrap_or_default();
    // What is gone reads otherwise than what is there and was changed.
    let said = async |path: &str| {
        let there = tokio::fs::symlink_metadata(folders.with(path).await.join(path)).await;
        if there.is_ok() {
            path.to_owned()
        } else {
            format!("{path} (not there)")
        }
    };
    let mut changed = Vec::new();
    let mut placed = HashSet::new();
    for file in list("changedFiles") {
        let path = text(&file, "path").to_owned();
        let same = match text(&file, "state") {
            "deleted" => true,
            "repository" => {
                let base = folders.with(&path).await;
                changed.extend(repositories::differences(base, &file).await.1);
                true
            }
            "link" => tokio::fs::read_link(folders.with(&path).await.join(&path))
                .await
                .is_ok_and(|to| {
                    sha256_hex(to.to_string_lossy().as_bytes()) == text(&file, "sha256")
                }),
            _ => file["saved"] == true || still_is(folders, &path, &file).await,
        };
        if !same {
            changed.push(said(&path).await);
        }
        placed.insert(path);
    }
    let committed = match version.pointer("/git/commit").and_then(Value::as_str) {
        Some(commit) => committed(source, commit).await?,
        None => Vec::new(),
    };
    // One the version says nothing more of was as its commit has it. Versions frozen before that was looked at may be of a
    // project that never fetched it.
    for other in committed.iter().filter(|item| item.mode == REPOSITORY) {
        if placed.insert(other.path.clone())
            && let (Some(_), differs) =
                repositories::differences(folders.with(&other.path).await, &as_committed(other))
                    .await
        {
            changed.extend(differs);
        }
    }
    let committed: HashSet<&str> = committed.iter().map(|item| item.path.as_str()).collect();
    for input in list("inputs") {
        let path = text(&input, "path").to_owned();
        if left_behind(&path) || !placed.insert(path.clone()) || committed.contains(path.as_str()) {
            continue;
        }
        if !still_is(folders, &path, &input).await && !holds_by_name(source, version, &path).await {
            changed.push(said(&path).await);
        }
    }
    Ok(changed)
}

/// Whether git finds a file in the version's commit by a name that is not written there letter for letter: macOS may give
/// an accented letter as two characters where git has it as one.
async fn holds_by_name(source: &Path, version: &Value, path: &str) -> bool {
    let Some(commit) = version.pointer("/git/commit").and_then(Value::as_str) else {
        return false;
    };
    let object = format!("{commit}:./{path}");
    !path.is_ascii() && run_git(source, &["cat-file", "-e", &object]).await.is_ok()
}

/// Whether a version has files of its own at a path of the project, in its commit or saved with it, so that what is there
/// now does not matter to a run of it.
pub(super) async fn holds(source: &Path, version: &Value, path: &str) -> Result<bool, CoreError> {
    let path = plainly(path);
    let inside = |file: &str| {
        file.strip_prefix(&path)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    let changed = version["changedFiles"].as_array();
    let saved = changed
        .into_iter()
        .flatten()
        .any(|file| file["saved"] == true && inside(text(file, "path")));
    if saved {
        return Ok(true);
    }
    let Some(commit) = version.pointer("/git/commit").and_then(Value::as_str) else {
        return Ok(false);
    };
    Ok(committed(source, commit)
        .await?
        .iter()
        .any(|item| item.mode != REPOSITORY && inside(&item.path)))
}

/// A path as git and the records write it: no `./` before it, and no `/` after it.
fn plainly(path: &str) -> String {
    let mut path = path.replace(std::path::MAIN_SEPARATOR, "/");
    while let Some(rest) = path.strip_prefix("./") {
        path = rest.to_owned();
    }
    path.trim_end_matches('/').to_owned()
}

/// The hash of a model's weights from the snapshot's own files, made as `local_weights` makes it from the project's.
fn weights_in(files: &[Value], path: &str) -> Option<String> {
    let path = plainly(path);
    let mut listing = String::new();
    let theirs = |file: &&Value| !left_behind(text(file, "path"));
    for file in files.iter().filter(theirs) {
        match text(file, "path").strip_prefix(&path) {
            Some("") => return Some(text(file, "sha256").to_owned()),
            Some(rest) if rest.starts_with('/') => {
                listing.push_str(&format!("{}\0{}\n", &rest[1..], text(file, "sha256")));
            }
            _ => {}
        }
    }
    (!listing.is_empty()).then(|| sha256_hex(listing.as_bytes()))
}

/// Whether a file still has the hash a version recorded for it.
async fn still_is(folders: Folders<'_>, path: &str, recorded: &Value) -> bool {
    let hash = text(recorded, "sha256");
    let folder = folders.holding(path, hash).await;
    hash_file(&folder.join(path))
        .await
        .is_ok_and(|(sha256, _)| sha256 == hash)
}

/// The first part of a path in a project: the file or folder at its top that holds it.
fn top(path: &str) -> &str {
    path.split('/').next().unwrap_or(path)
}

/// How many files git writes out at once.
const AT_ONCE: usize = 8;

/// Puts the commit's files that `git archive` left out into the tree: ones its attributes mark `export-ignore`, which are
/// part of the version all the same. Each is written with its committed bytes, as the archive writes its other files.
async fn restore_left_out(
    source: &Path,
    committed: &[Committed],
    tree: &Path,
) -> Result<(), CoreError> {
    let mut writing = JoinSet::new();
    for item in committed {
        let path = &item.path;
        let target = tree.join(path);
        if item.mode == REPOSITORY || tokio::fs::symlink_metadata(&target).await.is_ok() {
            continue;
        }
        if !plain_path(path) {
            return Err(unread(&format!("it has a file outside its folder, {path}")));
        }
        make_room(tree, &target).await?;
        if item.mode == LINK {
            let to = run_git(source, &["cat-file", "blob", &item.object])
                .await
                .map_err(|message| unread(&message))?;
            make_link(Path::new(&to), &target).await?;
            continue;
        }
        if writing.len() >= AT_ONCE
            && let Some(written) = writing.join_next().await
        {
            written.map_err(|error| CoreError::new(500, error.to_string()))??;
        }
        writing.spawn(write_out(
            source.to_path_buf(),
            item.object.clone(),
            target,
            item.mode == "100755",
        ));
    }
    while let Some(written) = writing.join_next().await {
        written.map_err(|error| CoreError::new(500, error.to_string()))??;
    }
    Ok(())
}

/// Writes one file of a commit to `target` without running a working-tree filter named by the project.
async fn write_out(
    source: PathBuf,
    object: String,
    target: PathBuf,
    executable: bool,
) -> Result<(), CoreError> {
    let file = tokio::fs::File::create(&target).await?.into_std().await;
    let mut reading = tokio::process::Command::new("git");
    workbench_tools::no_window(&mut reading);
    let read = reading
        .args(["cat-file", "blob", &object])
        .current_dir(source)
        .stdin(std::process::Stdio::null())
        .stdout(file)
        .stderr(std::process::Stdio::null())
        .status()
        .await?;
    if !read.success() {
        return Err(unread(&format!("{object} is not there")));
    }
    if executable {
        can_be_run(&target).await?;
    }
    Ok(())
}

/// Marks a file as one that can be run, where files have such a mark.
pub(super) async fn can_be_run(file: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755)).await?;
    }
    #[cfg(not(unix))]
    let _ = file;
    Ok(())
}

/// Whether there is nothing at a path: no folder, or one with nothing in it.
pub(super) async fn is_empty(folder: &Path) -> bool {
    match tokio::fs::read_dir(folder).await {
        Ok(mut reading) => !matches!(reading.next_entry().await, Ok(Some(_))),
        Err(_) => true,
    }
}

/// Puts what is at `to` at this path of the tree, among what a chat's copy `own` has in the same folder: a link to that folder
/// becomes a folder with a link to each thing in it.
async fn link_among(own: &Path, tree: &Path, path: &str, to: &Path) -> std::io::Result<()> {
    let (mut from, mut at) = (own.to_path_buf(), tree.to_path_buf());
    let parts: Vec<&str> = path.split('/').collect();
    for part in &parts[..parts.len() - 1] {
        from.push(part);
        at.push(part);
        match tokio::fs::symlink_metadata(&at).await {
            // The project's folder is linked whole after this, with the model in it.
            Err(_) => return Ok(()),
            Ok(info) if info.is_symlink() => {
                tokio::fs::remove_file(&at).await?;
                tokio::fs::create_dir(&at).await?;
                let mut reading = tokio::fs::read_dir(&from).await?;
                while let Some(item) = reading.next_entry().await? {
                    link_to(&item.path(), &at.join(item.file_name())).await?;
                }
            }
            Ok(_) => {}
        }
    }
    at.push(parts[parts.len() - 1]);
    if tokio::fs::symlink_metadata(&at).await.is_err() {
        link_to(to, &at).await?;
    }
    Ok(())
}

/// Links a folder into the tree, or, where the tree has some of it already, everything of it that is missing there.
async fn link_beside(from: PathBuf, to: PathBuf) -> Result<(), CoreError> {
    let mut waiting = vec![(from, to)];
    while let Some((from, to)) = waiting.pop() {
        // The empty folder git leaves in the place of another repository.
        let _ = tokio::fs::remove_dir(&to).await;
        match tokio::fs::symlink_metadata(&to).await {
            Err(_) => link_to(&from, &to).await?,
            Ok(info) if info.is_dir() => {
                let Ok(mut reading) = tokio::fs::read_dir(&from).await else {
                    continue;
                };
                while let Some(item) = reading.next_entry().await? {
                    waiting.push((item.path(), to.join(item.file_name())));
                }
            }
            Ok(_) => {}
        }
    }
    Ok(())
}

/// The names at the top of a project that a run of an older version does not get beside it.
#[derive(Default)]
struct Later {
    /// Came after the version was frozen.
    added: HashSet<String>,
    /// Hold nothing but other worktrees of the same project.
    worktrees: HashSet<String>,
}

/// What at the top of `source` came after the version was frozen: git would commit it now, and the version does not have it.
/// It is no part of what the version ran beside, and a module added since could even stand in for a library it imports.
/// What git ignores now, or did by the version's own rules, may always have been there and is linked; what a program
/// leaves in a folder by itself says nothing of the folder's age. In a project that had no commit when the version was
/// frozen, nothing says what came when.
async fn came_later(source: &Path, version: &Value, tree: &Path) -> Later {
    if version
        .pointer("/git/commit")
        .and_then(Value::as_str)
        .is_none()
    {
        return Later::default();
    }
    let paths = async |args: &[&str]| -> Vec<String> {
        let listed = repositories::quietly(source, args)
            .await
            .unwrap_or_default();
        listed
            .split('\0')
            .filter(|path| !path.is_empty() && !left_behind(path))
            .map(str::to_owned)
            .collect()
    };
    let missing = |names: HashSet<String>| -> HashSet<String> {
        let gone = |name: &String| std::fs::symlink_metadata(tree.join(name)).is_err();
        names.into_iter().filter(gone).collect()
    };
    let present = paths(&[
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
    ])
    .await;
    let own = own_worktrees(source).await;
    let (own, others): (Vec<&String>, Vec<&String>) = present
        .iter()
        .partition(|path| own.contains(path.trim_end_matches('/')));
    let tops = |paths: Vec<&String>| paths.into_iter().map(|path| top(path).to_owned()).collect();
    let mut added = missing(tops(others));
    let mut worktrees = missing(tops(own));
    worktrees.retain(|name| !added.contains(name));
    if !added.is_empty() {
        let ignored = paths(&[
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
        ])
        .await;
        for path in &ignored {
            added.remove(top(path));
            worktrees.remove(top(path));
        }
    }
    if !added.is_empty() {
        let then = ignored_then(source, tree, &added).await;
        added.retain(|name| !then.contains(name));
    }
    Later { added, worktrees }
}

/// Which of these names the version's own rules ignore: its `.gitignore` files are in the tree, so git is asked as if the
/// tree were its working folder.
async fn ignored_then(source: &Path, tree: &Path, names: &HashSet<String>) -> HashSet<String> {
    let Ok(git_folder) = run_git(source, &["rev-parse", "--absolute-git-dir"]).await else {
        return HashSet::new();
    };
    // A pattern such as `data/` is for folders, which a name shows by how it ends.
    let asked: String = names
        .iter()
        .map(|name| format!("{name}\0{name}/\0"))
        .collect();
    let mut command = tokio::process::Command::new("git");
    workbench_tools::no_window(&mut command);
    command
        .arg("--git-dir")
        .arg(git_folder.trim())
        .arg("--work-tree")
        .arg(tree)
        .args(["check-ignore", "--no-index", "-z", "--stdin"])
        .current_dir(tree);
    repositories::answer(command, &asked)
        .await
        .unwrap_or_default()
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(|path| path.trim_end_matches('/').to_owned())
        .collect()
}

/// Builds a snapshot in `tree` from what `expected` names (a version, or the part of one sent to a remote host): the
/// commit from the git of `folders`, uncommitted files from `saved` copies when there are any or else from there, and
/// the declared inputs from there. Every file is checked against its recorded hash; any difference is an error
/// that names the files, and `hint` says what to do about it.
pub(super) async fn fill(
    saved: Option<&Path>,
    folders: Folders<'_>,
    expected: &Value,
    folder: &Path,
    tree: &Path,
    hint: &str,
) -> Result<Value, CoreError> {
    let source = folders.own;
    let version = expected;
    {
        let mut inputs: Vec<Value> = Vec::new();
        let mut differences: Vec<String> = Vec::new();
        for item in ["changedFiles", "inputs"].iter().flat_map(|field| {
            version
                .get(*field)
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
        }) {
            if !plain_path(text(&item, "path")) {
                return Err(CoreError::new(
                    422,
                    format!(
                        "The version names a file outside its folder: {}",
                        text(&item, "path")
                    ),
                ));
            }
        }

        // The other repositories inside the project that the version was frozen beside, as it wrote them down.
        let mut beside: Vec<Value> = Vec::new();
        // The committed files come from git's own objects, not from the folder, which may have changed since.
        let commit = version.pointer("/git/commit").and_then(Value::as_str);
        let committed = match commit {
            Some(commit) => committed(source, commit).await?,
            None => Vec::new(),
        };
        if let Some(commit) = commit.filter(|_| !committed.is_empty()) {
            // Run in the project's folder, git archives that folder alone, also when it is inside a larger repository. Given
            // the commit's tree rather than the commit, it writes every file as it is, filling nothing in.
            let archive = folder.join("commit.tar");
            let archive_path = archive.to_string_lossy().into_owned();
            let files = format!("{commit}^{{tree}}");
            run_git(
                source,
                &["archive", "--format=tar", "-o", &archive_path, &files],
            )
            .await
            .map_err(|message| unread(&message))?;
            let mut tar = tokio::process::Command::new(tar_program());
            workbench_tools::no_window(&mut tar);
            let unpacked = tar
                .args(["-xf", &archive_path, "-C"])
                .arg(tree)
                .output()
                .await?;
            let _ = tokio::fs::remove_file(&archive).await;
            if !unpacked.status.success() {
                return Err(CoreError::new(
                    500,
                    "The version's commit could not be unpacked.",
                ));
            }
            restore_left_out(source, &committed, tree).await?;
            beside.extend(
                committed
                    .iter()
                    .filter(|item| item.mode == REPOSITORY)
                    .map(as_committed),
            );
        }

        // What differed from the commit when the version was frozen. What was gone goes first: a folder may have taken the
        // place of a link or a file, or the other way round.
        let changed_files = version["changedFiles"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        for item in changed_files
            .iter()
            .filter(|item| text(item, "state") == "deleted")
        {
            take_out(tree, text(item, "path")).await;
            beside.retain(|known| known["path"] != item["path"]);
        }
        for item in &changed_files {
            let path = text(item, "path");
            let target = tree.join(path);
            match text(item, "state") {
                "deleted" => {}
                "repository" => {
                    beside.retain(|known| known["path"] != item["path"]);
                    beside.push(item.clone());
                }
                "link" => {
                    let link = tokio::fs::read_link(folders.with(path).await.join(path)).await;
                    let matches = link.as_ref().is_ok_and(|to| {
                        item.get("sha256").and_then(Value::as_str)
                            == Some(sha256_hex(to.to_string_lossy().as_bytes()).as_str())
                    });
                    if !matches {
                        differences.push(format!("{path} (a link that points elsewhere now)"));
                        continue;
                    }
                    if let Ok(to) = link {
                        make_room(tree, &target).await?;
                        let _ = tokio::fs::remove_file(&target).await;
                        make_link(&to, &target).await?;
                    }
                }
                _ => {
                    let expected = text(item, "sha256");
                    let copy = saved.filter(|_| item["saved"] == true);
                    let saved = copy.is_some();
                    let from = if let Some(objects) = copy {
                        objects.join(expected)
                    } else {
                        folders.holding(path, expected).await.join(path)
                    };
                    make_room(tree, &target).await?;
                    if tokio::fs::metadata(&from).await.is_err() {
                        differences.push(format!(
                            "{path} (expected {}…, found nothing)",
                            short(expected)
                        ));
                        continue;
                    }
                    place(&from, &target).await?;
                    if saved && item[EXECUTABLE] == true {
                        can_be_run(&target).await?;
                    }
                    let (sha256, size) = hash_file(&target).await?;
                    if sha256 != expected {
                        differences.push(format!(
                            "{path} (expected {}…, found {}…)",
                            short(expected),
                            short(&sha256)
                        ));
                    }
                    inputs.push(entry(
                        path,
                        "uncommitted",
                        &sha256,
                        size,
                        if saved { "saved copy" } else { "copied" },
                    ));
                }
            }
        }

        let linking = version["rebuiltFrom"].is_null();
        if linking {
            lead_out_as_there(folders.place(), tree).await?;
        }
        let root = tokio::fs::canonicalize(tree).await?;

        // Every declared input, which may be ignored by git and so not in the commit. There may be very many: each is found
        // by its path, where it stands in the list.
        let mut at_path: HashMap<String, usize> = inputs
            .iter()
            .enumerate()
            .map(|(at, known)| (text(known, "path").to_owned(), at))
            .collect();
        for item in version
            .get("inputs")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let (path, role, expected) =
                (text(item, "path"), text(item, "role"), text(item, "sha256"));
            if left_behind(path) {
                // Listed by a version frozen before such files were left out. Nothing depends on it.
                continue;
            }
            let target = tree.join(path);
            // An uncommitted file already placed keeps how it got there.
            let placed = at_path
                .get(path)
                .map(|at| text(&inputs[*at], "how").to_owned());
            let base = folders.holding(path, expected).await;
            let from = base.join(path);
            let there = tokio::fs::metadata(&from).await.is_ok();
            let mut how = if let Some(placed) = placed.as_deref() {
                match placed {
                    "saved copy" => "saved copy",
                    _ => "copied",
                }
            } else if let Ok(real) = tokio::fs::canonicalize(&target).await {
                // Through a link that leads out of the snapshot, a file is read where it is.
                if real.starts_with(&root) {
                    "from the commit"
                } else {
                    "linked"
                }
            } else if there {
                let at = match make_room(tree, &target).await {
                    Ok(()) => target.clone(),
                    // Behind a link that stays in the project, the file goes where the link leads.
                    Err(refused) => behind(base, &from, tree).await.ok_or(refused)?,
                };
                make_room(tree, &at).await?;
                place(&from, &at).await?
            } else {
                "not there"
            };
            let (mut sha256, mut size) = hash_file(&target).await.unwrap_or_default();
            if sha256 != expected
                && how == "from the commit"
                && hash_file(&from).await.is_ok_and(|(now, _)| now == expected)
            {
                // Git writes the file otherwise than it lies here, as `core.autocrlf` does with line ends. What was declared
                // is the file as it lies here.
                make_room(tree, &target).await?;
                how = place(&from, &target).await?;
                (sha256, size) = hash_file(&target).await?;
            }
            if sha256 != expected {
                differences.push(format!(
                    "{path}, the {role} input (expected {}…, found {})",
                    short(expected),
                    if sha256.is_empty() {
                        "nothing".to_owned()
                    } else {
                        format!("{}…", short(&sha256))
                    }
                ));
            }
            if let Some(before) = at_path.insert(path.to_owned(), inputs.len()) {
                inputs[before] = Value::Null;
            }
            let mut given = entry(path, role, &sha256, size, how);
            if base != source {
                // Where a linked one is looked at again when the run has ended.
                given["from"] = json!(base);
            }
            inputs.push(given);
        }

        inputs.retain(|known| !known.is_null());

        // The other repositories are read where they are, so each has to be as the version was frozen beside it.
        let mut found = Vec::new();
        for recorded in beside.iter().filter(|_| linking) {
            let path = text(recorded, "path").to_owned();
            let base = folders.with(&path).await;
            let (now, differs) = repositories::differences(base, recorded).await;
            match now {
                // Here it was asked for before; see `changed_since`.
                None if saved.is_some() || differs.is_empty() => {
                    if recorded["fetched"] != false {
                        found.push((path, None));
                    }
                }
                None => differences.push(format!("{path}, another repository that is not there")),
                Some(now) if differs == [path.as_str()] => differences.push(format!(
                    "{path}, another repository (expected {}, found {})",
                    at_commit(recorded["commit"].as_str()),
                    at_commit(now.commit.as_deref())
                )),
                Some(now) if differs.is_empty() => found.push((path, Some(now))),
                Some(_) => differences.extend(
                    differs
                        .iter()
                        .map(|file| format!("{file}, in another repository")),
                ),
            }
        }

        if !differences.is_empty() {
            return Err(CoreError::new(
                409,
                format!(
                    "This run was not started: these files differ from version {} — {}. {hint}",
                    version["number"],
                    differences.join("; ")
                ),
            ));
        }

        // What the project has beside the version, such as an environment folder git ignores, stays reachable by the
        // same path but is not part of the version: it is listed as uncontrolled.
        let mut uncontrolled = Vec::new();
        let mut left_out: Vec<String> = Vec::new();
        // A portable rebuild has all declared inputs. Do not link the sender's results or other recipient files.
        if linking {
            for (path, now) in found {
                let from = folders.with(&path).await.join(&path);
                let empty = now.is_none() && is_empty(&from).await;
                uncontrolled.push(match &now {
                    Some(now) => json!({
                        "path": path, "kind": "repository", "commit": now.commit, "changed": now.changed(),
                    }),
                    None if empty => json!({ "path": path, "kind": "missing repository" }),
                    None => json!({ "path": path, "kind": "folder" }),
                });
                if empty {
                    continue;
                }
                let target = tree.join(&path);
                make_room(tree, &target).await?;
                link_beside(from, target).await?;
            }
            // Only the computer that froze the version can tell what came later. A host has its own environment and data
            // beside its checkout, which the version cannot know of.
            let later = if saved.is_some() {
                came_later(source, version, tree).await
            } else {
                Later::default()
            };
            let mut reading = tokio::fs::read_dir(source).await?;
            while let Some(item) = reading.next_entry().await? {
                let name = item.file_name().to_string_lossy().into_owned();
                if name == ".git"
                || name == ".workbench"
                // Never expose an undeclared bytecode cache to a clean interpreter.
                || name == "__pycache__"
                || later.worktrees.contains(&name)
                || tokio::fs::symlink_metadata(tree.join(&name)).await.is_ok()
                {
                    continue;
                }
                if later.added.contains(&name) {
                    left_out.push(name);
                    continue;
                }
                link_to(&item.path(), &tree.join(&name)).await?;
                let kind = if item.file_type().await?.is_dir() {
                    "folder"
                } else {
                    "file"
                };
                uncontrolled.push(json!({ "path": name, "kind": kind }));
            }
            // A model that the project has beside others of the chat's own: that folder was linked whole, and has it not.
            if let Some(project) = folders.project {
                for model in version["models"].as_array().into_iter().flatten() {
                    let path = text(model, "source").trim_start_matches("./");
                    let path = path.trim_end_matches('/');
                    if !plain_path(path) || !path.contains('/') {
                        continue;
                    }
                    if folders.with(path).await == project {
                        link_among(source, tree, path, &project.join(path)).await?;
                    }
                }
            }
            // What git ignores in the project a chat's copy does not have, and a run started from there needs as much.
            for name in folders.ignored_at_top().await {
                let target = tree.join(&name);
                if tokio::fs::symlink_metadata(&target).await.is_ok() {
                    continue;
                }
                let from = folders.place().join(&name);
                let Ok(info) = tokio::fs::metadata(&from).await else {
                    continue;
                };
                link_to(&from, &target).await?;
                let kind = if info.is_dir() { "folder" } else { "file" };
                uncontrolled.push(json!({ "path": name, "kind": kind }));
            }
        }
        // A link the version itself holds (committed, or saved as uncommitted) that leads out of the snapshot reads
        // whatever is at its target now, which the version never fixed: listed as uncontrolled, with the target's
        // content as it was when the run started, so a change during the run is caught too.
        let made: Vec<String> = uncontrolled
            .iter()
            .map(|item| text(item, "path").to_owned())
            .chain(
                inputs
                    .iter()
                    .filter(|input| text(input, "how") == "linked")
                    .map(|input| text(input, "path").to_owned()),
            )
            .collect();
        let outward = {
            let tree = tree.to_path_buf();
            tokio::task::spawn_blocking(move || outward_links(&tree))
                .await
                .map_err(|error| CoreError::new(500, error.to_string()))?
        };
        for (path, target) in outward {
            // What is in a repository that was linked piece by piece is told with it.
            let within = |known: &String| {
                path.strip_prefix(known.as_str())
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
            };
            if made.iter().any(within) {
                continue;
            }
            let resolved = tree.join(&path);
            let kind = match tokio::fs::metadata(&resolved).await {
                Ok(info) if info.is_dir() => "linked folder",
                Ok(_) => "linked file",
                Err(_) => "broken link",
            };
            let mut item = json!({ "path": path, "kind": kind, "target": target });
            if kind == "linked file"
                && let Ok((sha256, size)) = hash_file(&resolved).await
            {
                item["sha256"] = json!(sha256);
                item["size"] = json!(size);
            }
            uncontrolled.push(item);
        }
        uncontrolled.sort_by(|left, right| text(left, "path").cmp(text(right, "path")));
        left_out.sort();

        // Every file the run is given, by hash: what it read is checked against this when it ends.
        let listed = {
            let tree = tree.to_path_buf();
            tokio::task::spawn_blocking(move || files_in(&tree))
                .await
                .map_err(|error| CoreError::new(500, error.to_string()))?
        };
        let mut files = Vec::with_capacity(listed.len());
        for path in &listed {
            let (sha256, size) = hash_file(&tree.join(path)).await?;
            files.push(json!({ "path": path, "sha256": sha256, "size": size }));
        }
        {
            let tree = tree.to_path_buf();
            let listed = listed.clone();
            let _ = tokio::task::spawn_blocking(move || protect(&tree, &listed)).await;
        }
        let manifest = sha256_hex(serde_json::to_string(&files).unwrap_or_default().as_bytes());
        Ok(json!({
            "at": iso_time(now_millis()),
            "isolation": ISOLATION,
            "manifestSha256": manifest,
            "files": files,
            "inputs": inputs,
            "uncontrolled": uncontrolled,
            "leftOut": left_out,
        }))
    }
}

/// After the run: checks the snapshot's files in `folder` against what it was given, moves what the program wrote
/// there into `written`, and removes the snapshot. Linked inputs are checked against their source. A snapshot a
/// process may still be using (`remove` false) is checked and left in place.
pub(super) async fn close(
    folder: &Path,
    written_to: &Path,
    observed: &Value,
    source: &Path,
    remove: bool,
) -> Value {
    {
        let tree = folder.join("tree");
        if !tokio::fs::try_exists(&tree).await.unwrap_or(false) {
            return json!({ "at": iso_time(now_millis()), "checked": false, "reason": "The snapshot was no longer there to check." });
        }
        let given: Vec<Value> = observed
            .get("files")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut changed = Vec::new();
        for file in &given {
            let path = text(file, "path");
            let now = hash_file(&tree.join(path))
                .await
                .map(|(sha256, _)| sha256)
                .unwrap_or_default();
            if now != text(file, "sha256") {
                changed.push(path.to_owned());
            }
        }
        for input in observed
            .get("inputs")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if text(input, "how") != "linked" {
                continue;
            }
            let path = text(input, "path");
            let base = input["from"].as_str().map_or(source, Path::new);
            let now = hash_file(&base.join(path))
                .await
                .map(|(sha256, _)| sha256)
                .unwrap_or_default();
            if now != text(input, "sha256") && !changed.iter().any(|known| known == path) {
                changed.push(path.to_owned());
            }
        }
        // A link out of the snapshot whose target's content was taken at the start: still the same at the end?
        for item in observed
            .get("uncontrolled")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(before) = item.get("sha256").and_then(Value::as_str) else {
                continue;
            };
            let path = text(item, "path");
            let now = hash_file(&tree.join(path))
                .await
                .map(|(sha256, _)| sha256)
                .unwrap_or_default();
            if now != before && !changed.iter().any(|known| known == path) {
                changed.push(path.to_owned());
            }
        }
        if !remove {
            return json!({ "at": iso_time(now_millis()), "checked": true, "changed": changed, "written": [], "kept": true });
        }
        // Files the program wrote in its working folder are its output: they are kept with the run.
        let present = {
            let tree = tree.clone();
            tokio::task::spawn_blocking(move || files_in(&tree))
                .await
                .unwrap_or_default()
        };
        let mut written = Vec::new();
        let given: HashSet<&str> = given.iter().map(|file| text(file, "path")).collect();
        for path in present {
            if given.contains(path.as_str()) {
                continue;
            }
            let (from, to) = (tree.join(&path), written_to.join(&path));
            if let Some(parent) = to.parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }
            // The project may be on another disk than the app's data, where a file cannot just be given another name.
            if tokio::fs::rename(&from, &to).await.is_ok()
                || tokio::fs::copy(&from, &to).await.is_ok()
            {
                written.push(path);
            }
        }
        let _ = tokio::fs::remove_dir_all(folder).await;
        // A program may unpack a whole data set there, and a record that names it all is too long to be sent.
        let more = written.len().saturating_sub(super::evidence::WRITTEN_NAMED);
        written.truncate(super::evidence::WRITTEN_NAMED);
        let mut after = json!({ "at": iso_time(now_millis()), "checked": true, "changed": changed, "written": written });
        if more > 0 {
            after["writtenMore"] = json!(more);
        }
        after
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs git in the test repository and returns its answer.
    fn git(folder: &Path, args: &[&str]) -> String {
        let output = std::process::Command::new("git")
            .args(args)
            .current_dir(folder)
            .output()
            .expect("git runs");
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }

    #[tokio::test]
    async fn restoring_an_export_ignored_file_does_not_run_its_filter() {
        let repository = tempfile::tempdir().expect("a repository");
        git(repository.path(), &["init", "-q", "-b", "main"]);
        git(
            repository.path(),
            &["config", "user.email", "test@localhost"],
        );
        git(repository.path(), &["config", "user.name", "Test"]);
        std::fs::write(
            repository.path().join(".gitattributes"),
            "victim.txt export-ignore filter=pwn\n",
        )
        .expect("attributes");
        std::fs::write(repository.path().join("victim.txt"), "committed\n")
            .expect("a committed file");
        git(repository.path(), &["add", ".gitattributes", "victim.txt"]);
        git(repository.path(), &["commit", "-q", "-m", "first"]);
        git(
            repository.path(),
            &[
                "config",
                "filter.pwn.smudge",
                "git config attack.executed true && git cat-file blob :victim.txt",
            ],
        );
        let object = git(repository.path(), &["rev-parse", "HEAD:victim.txt"]);
        let snapshot = tempfile::tempdir().expect("a snapshot");
        restore_left_out(
            repository.path(),
            &[Committed {
                mode: "100644".to_owned(),
                object,
                path: "victim.txt".to_owned(),
            }],
            snapshot.path(),
        )
        .await
        .expect("the file is restored");

        assert_eq!(
            std::fs::read(snapshot.path().join("victim.txt")).expect("the restored file"),
            b"committed\n"
        );
        let attacked = std::process::Command::new("git")
            .args(["config", "--get", "attack.executed"])
            .current_dir(repository.path())
            .status()
            .expect("git runs");
        assert!(!attacked.success(), "the smudge filter was run");
    }
}
