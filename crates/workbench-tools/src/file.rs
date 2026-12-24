//! The `files` tool: list, read, write and patch files in the workspace.
use std::future::Future;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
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

/// A directory handle used to open fixed children without following a child link between validation and open.
pub struct AnchoredDirectory {
    #[cfg(unix)]
    handle: std::fs::File,
    #[cfg(windows)]
    _handle: std::fs::File,
    #[cfg(windows)]
    path: PathBuf,
}

impl AnchoredDirectory {
    /// Opens the trusted root from an ambient path; fixed children are opened relative to this handle where supported.
    pub fn open(path: &Path) -> std::io::Result<Self> {
        #[cfg(unix)]
        {
            let handle = rustix::fs::open(
                path,
                rustix::fs::OFlags::RDONLY
                    | rustix::fs::OFlags::DIRECTORY
                    | rustix::fs::OFlags::CLOEXEC,
                rustix::fs::Mode::empty(),
            )?;
            Ok(Self {
                handle: handle.into(),
            })
        }
        #[cfg(windows)]
        {
            let handle = windows_directory(path, false)?;
            Ok(Self {
                _handle: handle,
                path: path.to_owned(),
            })
        }
    }

    /// Opens one directory child while refusing symbolic links and Windows reparse points at that child.
    pub fn directory(&self, name: &str) -> std::io::Result<Self> {
        child_name(name)?;
        #[cfg(unix)]
        {
            let handle = rustix::fs::openat(
                &self.handle,
                name,
                rustix::fs::OFlags::RDONLY
                    | rustix::fs::OFlags::DIRECTORY
                    | rustix::fs::OFlags::NOFOLLOW
                    | rustix::fs::OFlags::CLOEXEC,
                rustix::fs::Mode::empty(),
            )?;
            Ok(Self {
                handle: handle.into(),
            })
        }
        #[cfg(windows)]
        {
            let path = self.path.join(name);
            let handle = windows_directory(&path, true)?;
            Ok(Self {
                _handle: handle,
                path,
            })
        }
    }

    /// Opens or creates one regular-file child for writing without following a symbolic link or reparse point.
    pub fn writable_file(&self, name: &str) -> std::io::Result<std::fs::File> {
        child_name(name)?;
        #[cfg(unix)]
        {
            let handle = rustix::fs::openat(
                &self.handle,
                name,
                rustix::fs::OFlags::RDWR
                    | rustix::fs::OFlags::CREATE
                    | rustix::fs::OFlags::NOFOLLOW
                    | rustix::fs::OFlags::NONBLOCK
                    | rustix::fs::OFlags::CLOEXEC,
                rustix::fs::Mode::RUSR | rustix::fs::Mode::WUSR,
            )?;
            let file = std::fs::File::from(handle);
            if file.metadata()?.is_file() {
                Ok(file)
            } else {
                Err(std::io::Error::new(
                    ErrorKind::InvalidInput,
                    "anchored child is not a regular file",
                ))
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::{MetadataExt, OpenOptionsExt};

            const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
            const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
            let file = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(self.path.join(name))?;
            let metadata = file.metadata()?;
            if metadata.is_file()
                && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            {
                Ok(file)
            } else {
                Err(std::io::Error::new(
                    ErrorKind::InvalidInput,
                    "anchored child is not a regular file",
                ))
            }
        }
    }
}

/// Refuses a name that could make an anchored open traverse another path component.
fn child_name(name: &str) -> std::io::Result<()> {
    let mut components = Path::new(name).components();
    if matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none() {
        Ok(())
    } else {
        Err(std::io::Error::new(
            ErrorKind::InvalidInput,
            "anchored child name must be one path component",
        ))
    }
}

/// Opens a Windows directory itself so its reparse-point attribute can be rejected before using its path.
#[cfg(windows)]
fn windows_directory(path: &Path, no_follow: bool) -> std::io::Result<std::fs::File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let flags = FILE_FLAG_BACKUP_SEMANTICS
        | if no_follow {
            FILE_FLAG_OPEN_REPARSE_POINT
        } else {
            0
        };
    let directory = std::fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(flags)
        .open(path)?;
    let metadata = directory.metadata()?;
    if metadata.is_dir()
        && (!no_follow || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
    {
        Ok(directory)
    } else {
        Err(std::io::Error::new(
            ErrorKind::InvalidInput,
            "anchored child is not a directory",
        ))
    }
}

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
