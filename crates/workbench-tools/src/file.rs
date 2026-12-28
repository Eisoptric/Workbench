//! The `files` tool: list, read, write and patch files in the workspace.
use std::future::Future;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use serde_json::{Value, json};
use workbench_domain::Arguments;
use workbench_domain::js;
use workbench_domain::skills::patch::{FileChange, apply_hunks, parse_patch, split_lines};
use workbench_domain::skills::workspace::Workspace;

use crate::{TEXT_LIMIT, ToolResult, clip, either, text};

const LEADS_OUT: &str = "Path is outside the workspace (a symbolic link leads out of it)";
const TOO_LARGE: &str = "File is too large";

/// Moves a regular file without ever replacing a destination created by another writer.
pub fn rename_without_replacing(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        rustix::fs::renameat_with(
            rustix::fs::CWD,
            from,
            rustix::fs::CWD,
            to,
            rustix::fs::RenameFlags::NOREPLACE,
        )?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        // A hard link reserves the new name exclusively, retaining bytes and permissions on Windows too.
        std::fs::hard_link(from, to)?;
        if let Err(error) = std::fs::remove_file(from) {
            let _ = std::fs::remove_file(to);
            return Err(error);
        }
        Ok(())
    }
}

/// Places a file beneath a folder without following links or replacing anything there, copying across file systems.
pub fn transfer_beneath_without_replacing(
    from: &Path,
    folder: &Path,
    path: &Path,
) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use rustix::fs::{
            AtFlags, Mode, OFlags, RenameFlags, openat, renameat_with, unlinkat,
        };
        use rustix::io::Errno;

        let (parent, name) = parent_beneath(folder, path, true)?;
        match renameat_with(rustix::fs::CWD, from, &parent, name, RenameFlags::NOREPLACE) {
            Ok(()) => return Ok(()),
            Err(Errno::XDEV) => {}
            Err(error) => return Err(error.into()),
        }
        let mut source = std::fs::File::open(from)?;
        let flags = OFlags::WRONLY
            | OFlags::CREATE
            | OFlags::EXCL
            | OFlags::CLOEXEC
            | OFlags::NOFOLLOW;
        let mut destination = std::fs::File::from(openat(
            &parent,
            name,
            flags,
            Mode::from_raw_mode(0o666),
        )?);
        let copied = std::io::copy(&mut source, &mut destination)
            .and_then(|_| destination.set_permissions(source.metadata()?.permissions()));
        if copied.is_err() {
            let _ = unlinkat(&parent, name, AtFlags::empty());
        }
        copied.map(|_| ())
    }
    #[cfg(not(unix))]
    {
        let destination = looked_at(folder, path, true)?;
        if rename_without_replacing(from, &destination).is_ok() {
            return Ok(());
        }
        let mut source = std::fs::File::open(from)?;
        let mut target = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&destination)?;
        let copied = std::io::copy(&mut source, &mut target)
            .and_then(|_| target.set_permissions(source.metadata()?.permissions()));
        if copied.is_err() {
            let _ = std::fs::remove_file(&destination);
        }
        copied.map(|_| ())
    }
}

/// What a checkpoint's capture returns.
pub type CaptureFuture<'a> = Pin<Box<dyn Future<Output = std::io::Result<()>> + Send + 'a>>;

/// Called around every write a tool makes to a project folder, with the absolute path: `before` keeps the original bytes
/// the first time a run touches a file, `after` records what the run left there.
pub trait FileCheckpoint: Send + Sync {
    /// Before the write.
    fn before<'a>(&'a self, target: &'a Path) -> CaptureFuture<'a>;
    /// After the write, whether it worked or not.
    fn after<'a>(&'a self, target: &'a Path) -> CaptureFuture<'a>;
}

/// A path as `Workspace::resolve` gives it, refused when a symbolic link takes it out of the workspace: a cloned repository
/// can bring one that leads to the user's other files. A path that does not exist yet is judged by the folder it would be
/// created in, and a link to nothing is refused, since writing to it would create its target.
pub async fn inside_workspace(workspace: &Workspace, requested: &str) -> Result<PathBuf, String> {
    let target = workspace.resolve(requested)?;
    let root = tokio::fs::canonicalize(workspace.root())
        .await
        .map_err(|error| error.to_string())?;
    let mut current = target.clone();
    loop {
        match tokio::fs::canonicalize(&current).await {
            Ok(real) if real.starts_with(&root) => return Ok(target),
            Ok(_) => return Err(LEADS_OUT.to_owned()),
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                let link = tokio::fs::symlink_metadata(&current).await;
                if link.is_ok_and(|info| info.file_type().is_symlink()) {
                    return Err(LEADS_OUT.to_owned());
                }
                match current.parent() {
                    Some(parent) => current = parent.to_path_buf(),
                    None => return Err(LEADS_OUT.to_owned()),
                }
            }
            Err(error) => return Err(failure(&error, requested)),
        }
    }
}

/// Why a file is not opened that is one only by way of a link, or is no regular file.
fn no_plain_file(path: &Path) -> std::io::Error {
    std::io::Error::new(
        ErrorKind::PermissionDenied,
        format!(
            "{} is a link, lies behind one or is no regular file, and is not used here.",
            path.display()
        ),
    )
}

/// Whether an error is this refusal, not the system's own about a file's permissions.
pub fn is_no_plain_file(error: &std::io::Error) -> bool {
    error.kind() == ErrorKind::PermissionDenied && error.raw_os_error().is_none()
}

/// The folder that a path under `folder` lies in, opened through no link on the way there from `folder`, with the path's
/// last name. Each part is opened from the one before, never looked up again by its path. Folders that are missing are
/// made when `make` says so.
#[cfg(unix)]
fn parent_beneath<'a>(
    folder: &Path,
    path: &'a Path,
    make: bool,
) -> std::io::Result<(rustix::fd::OwnedFd, &'a std::ffi::OsStr)> {
    use rustix::fs::{Mode, OFlags, mkdirat, open, openat};
    use rustix::io::Errno;
    use std::path::Component;
    let folders = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC;
    let mut names = Vec::new();
    for part in path.components() {
        match part {
            Component::Normal(name) => names.push(name),
            Component::CurDir => {}
            _ => return Err(no_plain_file(path)),
        }
    }
    let last = names.pop().ok_or_else(|| no_plain_file(path))?;
    let mut at = open(folder, folders, Mode::empty())?;
    for name in names {
        if make {
            match mkdirat(&at, name, Mode::from_raw_mode(0o777)) {
                Ok(()) | Err(Errno::EXIST) => {}
                Err(error) => return Err(error.into()),
            }
        }
        at = match openat(&at, name, folders | OFlags::NOFOLLOW, Mode::empty()) {
            Ok(next) => next,
            Err(Errno::LOOP | Errno::NOTDIR) => return Err(no_plain_file(path)),
            Err(error) => return Err(error.into()),
        };
    }
    Ok((at, last))
}

/// Opens a regular file under `folder` with these flags, through no link.
#[cfg(unix)]
fn plain_beneath(
    folder: &Path,
    path: &Path,
    flags: rustix::fs::OFlags,
) -> std::io::Result<std::fs::File> {
    use rustix::fs::{Mode, OFlags, openat};
    use rustix::io::Errno;
    let (parent, name) = parent_beneath(folder, path, false)?;
    // A pipe is opened without waiting for whoever is at its other end, and then refused.
    let flags = flags | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let file = match openat(&parent, name, flags, Mode::from_raw_mode(0o666)) {
        Ok(file) => std::fs::File::from(file),
        Err(Errno::LOOP | Errno::NOTDIR | Errno::ISDIR | Errno::NXIO) => {
            return Err(no_plain_file(path));
        }
        Err(error) => return Err(error.into()),
    };
    if file.metadata()?.is_file() {
        Ok(file)
    } else {
        Err(no_plain_file(path))
    }
}

/// Opens a file under `folder` for reading, through no link in its place or on the way there from `folder`, whatever a
/// program does to the folder meanwhile.
#[cfg(unix)]
pub fn open_beneath(folder: &Path, path: &Path) -> std::io::Result<std::fs::File> {
    plain_beneath(folder, path, rustix::fs::OFlags::RDONLY)
}

/// Opens a file under `folder` for writing in the same way, and makes it when it is missing. What it holds stays.
#[cfg(unix)]
pub fn open_beneath_to_write(folder: &Path, path: &Path) -> std::io::Result<std::fs::File> {
    use rustix::fs::OFlags;
    plain_beneath(folder, path, OFlags::WRONLY | OFlags::CREATE)
}

/// Gives a file under `folder` this content, all of it or none, through no link on the way there; one in the file's own
/// place is replaced, not followed. Folders that are missing are made. `temporary` is a name nothing in the file's folder
/// has, which the content is written under first.
#[cfg(unix)]
pub fn write_beneath(
    folder: &Path,
    path: &Path,
    temporary: &str,
    bytes: &[u8],
) -> std::io::Result<()> {
    use rustix::fs::{AtFlags, Mode, OFlags, openat, renameat, unlinkat};
    use std::io::Write;
    let (parent, name) = parent_beneath(folder, path, true)?;
    let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC | OFlags::NOFOLLOW;
    let file = openat(&parent, temporary, flags, Mode::from_raw_mode(0o666))?;
    let mut file = std::fs::File::from(file);
    let written = file
        .write_all(bytes)
        .and_then(|()| file.sync_all())
        .and_then(|()| Ok(renameat(&parent, temporary, &parent, name)?));
    if written.is_err() {
        let _ = unlinkat(&parent, temporary, AtFlags::empty());
    }
    written
}

/// Looks at every part of a path under `folder` first, on Windows, where a program needs a right of its own to make a
/// link. A part that is missing is no link; folders are made when `make` says so.
#[cfg(not(unix))]
fn looked_at(folder: &Path, path: &Path, make: bool) -> std::io::Result<PathBuf> {
    let mut at = folder.to_path_buf();
    let mut parts = path.components().peekable();
    while let Some(part) = parts.next() {
        match part {
            std::path::Component::Normal(name) => at.push(name),
            std::path::Component::CurDir => continue,
            _ => return Err(no_plain_file(path)),
        }
        match std::fs::symlink_metadata(&at) {
            // A file that is written whole replaces a link in its own place, as elsewhere.
            Ok(info) if info.file_type().is_symlink() && !(make && parts.peek().is_none()) => {
                return Err(no_plain_file(path));
            }
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {
                if make && parts.peek().is_some() {
                    std::fs::create_dir(&at)?;
                }
            }
            Err(error) => return Err(error),
        }
    }
    Ok(at)
}

/// The same on Windows.
#[cfg(not(unix))]
pub fn open_beneath_to_write(folder: &Path, path: &Path) -> std::io::Result<std::fs::File> {
    let at = looked_at(folder, path, false)?;
    if std::fs::symlink_metadata(&at).is_ok_and(|info| !info.is_file()) {
        return Err(no_plain_file(path));
    }
    std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(&at)
}

/// The same on Windows.
#[cfg(not(unix))]
pub fn write_beneath(
    folder: &Path,
    path: &Path,
    temporary: &str,
    bytes: &[u8],
) -> std::io::Result<()> {
    let at = looked_at(folder, path, true)?;
    let beside = at.with_file_name(temporary);
    let written = std::fs::write(&beside, bytes).and_then(|()| std::fs::rename(&beside, &at));
    if written.is_err() {
        let _ = std::fs::remove_file(&beside);
    }
    written
}

/// The same on Windows, where a program needs a right of its own to make a link: every part is looked at first.
#[cfg(not(unix))]
pub fn open_beneath(folder: &Path, path: &Path) -> std::io::Result<std::fs::File> {
    let mut at = folder.to_path_buf();
    for part in path.components() {
        match part {
            std::path::Component::Normal(name) => at.push(name),
            std::path::Component::CurDir => continue,
            _ => return Err(no_plain_file(path)),
        }
        if std::fs::symlink_metadata(&at)?.file_type().is_symlink() {
            return Err(no_plain_file(path));
        }
    }
    if !std::fs::symlink_metadata(&at)?.is_file() {
        return Err(no_plain_file(path));
    }
    std::fs::File::open(&at)
}

/// A file error with the path the agent knows.
fn failure(error: &std::io::Error, path: &str) -> String {
    format!("{error}: {path}")
}

/// The `files` tool for one workspace.
#[derive(Clone)]
pub struct FileSkill {
    workspace: Workspace,
    /// Keeps originals so the user can review and revert the edits (project folders only).
    checkpoint: Option<Arc<dyn FileCheckpoint>>,
}

impl FileSkill {
    /// The tool for this workspace.
    pub fn new(workspace: Workspace, checkpoint: Option<Arc<dyn FileCheckpoint>>) -> Self {
        Self {
            workspace,
            checkpoint,
        }
    }

    /// Runs one write between the checkpoint's before and after captures of the files it touches.
    async fn tracked<F: Future<Output = std::io::Result<()>>>(
        &self,
        targets: &[&Path],
        write: F,
    ) -> Result<(), String> {
        let shown = |target: &Path| self.workspace.relative(target);
        if let Some(checkpoint) = &self.checkpoint {
            for target in targets {
                checkpoint
                    .before(target)
                    .await
                    .map_err(|error| failure(&error, &shown(target)))?;
            }
        }
        let written = write.await;
        if let Some(checkpoint) = &self.checkpoint {
            for target in targets {
                checkpoint
                    .after(target)
                    .await
                    .map_err(|error| failure(&error, &shown(target)))?;
            }
        }
        written.map_err(|error| failure(&error, &shown(targets[0])))
    }

    /// Makes the folder a file goes in.
    async fn make_parent(&self, target: &Path) -> Result<(), String> {
        if let Some(parent) = target.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|error| failure(&error, &self.workspace.relative(parent)))?;
        }
        Ok(())
    }

    /// Runs one `files` call.
    pub async fn run(&self, arguments: &Arguments) -> ToolResult {
        tokio::fs::create_dir_all(self.workspace.root())
            .await
            .map_err(|error| error.to_string())?;
        let action = match text(arguments, "action") {
            action if js::truthy(arguments.get("action")) => action,
            _ => "list".to_owned(),
        };
        if action == "patch" {
            return self
                .apply_patch(&either(arguments, "patch", "content"))
                .await;
        }
        let path = match text(arguments, "path") {
            path if js::truthy(arguments.get("path")) => path,
            _ => ".".to_owned(),
        };
        let target = inside_workspace(&self.workspace, &path).await?;
        let shown = self.workspace.relative(&target);
        match action.as_str() {
            "list" => {
                let mut folder = tokio::fs::read_dir(&target)
                    .await
                    .map_err(|error| failure(&error, &shown))?;
                let mut entries = Vec::new();
                while let Some(entry) = folder
                    .next_entry()
                    .await
                    .map_err(|error| failure(&error, &shown))?
                {
                    let is_folder = entry.file_type().await.is_ok_and(|kind| kind.is_dir());
                    entries.push(json!({
                        "name": entry.file_name().to_string_lossy(),
                        "kind": if is_folder { "directory" } else { "file" },
                    }));
                }
                Ok(json!({ "path": shown, "entries": entries }))
            }
            "read" => {
                let bytes = tokio::fs::read(&target)
                    .await
                    .map_err(|error| failure(&error, &shown))?;
                let lines = split_lines(&String::from_utf8_lossy(&bytes));
                let count = lines.len();
                let offset = js::integer(arguments.get("offset"), 1).max(1);
                let limit = match arguments.get("limit") {
                    None | Some(Value::Null) => usize::MAX,
                    limit => {
                        let whole = i64::try_from(count).unwrap_or(i64::MAX);
                        usize::try_from(js::integer(limit, whole).max(1)).unwrap_or(usize::MAX)
                    }
                };
                let skip = usize::try_from(offset - 1).unwrap_or(usize::MAX);
                let slice: Vec<&str> = lines
                    .iter()
                    .skip(skip)
                    .take(limit)
                    .map(String::as_str)
                    .collect();
                Ok(json!({
                    "path": shown,
                    "offset": offset,
                    "lines": count,
                    "content": clip(&slice.join("\n")),
                }))
            }
            "write" => {
                let content = text(arguments, "content");
                if js::length(&content) > TEXT_LIMIT {
                    return Err(TOO_LARGE.to_owned());
                }
                self.make_parent(&target).await?;
                self.tracked(&[&target], tokio::fs::write(&target, &content))
                    .await?;
                Ok(json!({ "path": shown, "bytes": content.len() }))
            }
            _ => Err("Use list, read, write, or patch".to_owned()),
        }
    }

    async fn apply_patch(&self, patch: &str) -> ToolResult {
        let changes = parse_patch(patch)?;
        if changes.is_empty() {
            return Err("Patch has no file operations".to_owned());
        }
        let mut applied = Vec::with_capacity(changes.len());
        for change in &changes {
            applied.push(match change {
                FileChange::Add { path, lines } => {
                    let target = inside_workspace(&self.workspace, path).await?;
                    if tokio::fs::metadata(&target).await.is_ok() {
                        return Err(format!("{path} already exists"));
                    }
                    self.make_parent(&target).await?;
                    let mut content = lines.join("\n");
                    if !lines.is_empty() {
                        content.push('\n');
                    }
                    if js::length(&content) > TEXT_LIMIT {
                        return Err(TOO_LARGE.to_owned());
                    }
                    self.tracked(&[&target], tokio::fs::write(&target, &content))
                        .await?;
                    json!({ "path": self.workspace.relative(&target), "action": "add" })
                }
                FileChange::Delete { path } => {
                    let target = inside_workspace(&self.workspace, path).await?;
                    self.tracked(&[&target], tokio::fs::remove_file(&target))
                        .await?;
                    json!({ "path": self.workspace.relative(&target), "action": "delete" })
                }
                FileChange::Update {
                    path,
                    move_to,
                    hunks,
                } => {
                    let target = inside_workspace(&self.workspace, path).await?;
                    let bytes = tokio::fs::read(&target)
                        .await
                        .map_err(|error| failure(&error, path))?;
                    let next = apply_hunks(&String::from_utf8_lossy(&bytes), hunks)?;
                    if js::length(&next) > TEXT_LIMIT {
                        return Err(TOO_LARGE.to_owned());
                    }
                    let destination = match move_to {
                        Some(moved) => inside_workspace(&self.workspace, moved).await?,
                        None => target.clone(),
                    };
                    if destination == target {
                        self.tracked(&[&target], tokio::fs::write(&target, &next))
                            .await?;
                    } else {
                        self.make_parent(&destination).await?;
                        let write = async {
                            tokio::fs::write(&destination, &next).await?;
                            tokio::fs::remove_file(&target).await
                        };
                        self.tracked(&[&target, &destination], write).await?;
                    }
                    json!({
                        "path": self.workspace.relative(&destination),
                        "action": if move_to.is_some() { "move" } else { "update" },
                    })
                }
            });
        }
        Ok(json!({ "applied": applied }))
    }
}
