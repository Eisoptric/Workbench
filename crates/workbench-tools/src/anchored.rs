//! Root-anchored workspace operations whose containment remains true while a path is being used.
use std::io;
use std::path::{Path, PathBuf};

use workbench_domain::skills::workspace::Workspace;

/// The stable error used when a symbolic link leaves the granted workspace.
pub const LEADS_OUT: &str = "Path is outside the workspace (a symbolic link leads out of it)";

/// The file kind needed by callers without exposing a reusable host pathname.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkspaceFileKind {
    File,
    Directory,
    Other,
}

/// One directory entry read through an anchored directory handle.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceDirectoryEntry {
    pub name: String,
    pub is_directory: bool,
}

/// A canonical path relative to a canonical root, plus the lexical parent used when removing a name.
#[derive(Clone, Debug)]
struct Resolved {
    root: PathBuf,
    relative: PathBuf,
    parent_relative: PathBuf,
    leaf: Option<std::ffi::OsString>,
}

impl Resolved {
    /// Resolves existing links once, then leaves every later component open to no-follow handle traversal.
    fn new(workspace: &Workspace, requested: &str) -> io::Result<Self> {
        let target = workspace
            .resolve(requested)
            .map_err(|message| io::Error::new(io::ErrorKind::PermissionDenied, message))?;
        let root = std::fs::canonicalize(workspace.root())?;
        let relative = confined_relative(&root, &target)?;
        let (parent_relative, leaf) = if target == workspace.root() {
            (PathBuf::new(), None)
        } else {
            match target.parent().zip(target.file_name()) {
                Some((parent, leaf)) => {
                    (confined_relative(&root, parent)?, Some(leaf.to_os_string()))
                }
                None => (PathBuf::new(), None),
            }
        };
        Ok(Self {
            root,
            relative,
            parent_relative,
            leaf,
        })
    }
}

/// Resolves the nearest existing ancestor and retains only its root-relative canonical name.
fn confined_relative(root: &Path, target: &Path) -> io::Result<PathBuf> {
    let mut current = target.to_path_buf();
    loop {
        match std::fs::canonicalize(&current) {
            Ok(real) => {
                let inside = real
                    .strip_prefix(root)
                    .map_err(|_| io::Error::new(io::ErrorKind::PermissionDenied, LEADS_OUT))?;
                let suffix = target.strip_prefix(&current).map_err(io::Error::other)?;
                return Ok(inside.join(suffix));
            }
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                ) =>
            {
                if std::fs::symlink_metadata(&current)
                    .is_ok_and(|info| info.file_type().is_symlink())
                {
                    return Err(io::Error::new(io::ErrorKind::PermissionDenied, LEADS_OUT));
                }
                if !current.pop() {
                    return Err(io::Error::new(io::ErrorKind::PermissionDenied, LEADS_OUT));
                }
            }
            Err(error) => return Err(error),
        }
    }
}

/// Runs blocking handle-relative filesystem work away from the async executor.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(io::Error::other)?
}

/// Reads a workspace file without reopening its attacker-controlled pathname.
pub async fn read_workspace(workspace: &Workspace, requested: &str) -> io::Result<Vec<u8>> {
    read_workspace_limited(workspace, requested, None).await
}

/// Reads at most one byte beyond a caller's limit through the same anchored file handle.
pub async fn read_workspace_limited(
    workspace: &Workspace,
    requested: &str,
    limit: Option<u64>,
) -> io::Result<Vec<u8>> {
    let workspace = workspace.clone();
    let requested = requested.to_owned();
    blocking(move || {
        let resolved = Resolved::new(&workspace, &requested)?;
        platform::read(&resolved, limit)
    })
    .await
}

/// Reads a regular file or reports that its anchored name does not exist.
pub async fn read_workspace_optional(
    workspace: &Workspace,
    requested: &str,
) -> io::Result<Option<Vec<u8>>> {
    match read_workspace(workspace, requested).await {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Returns metadata from an already-opened workspace object.
pub async fn workspace_file_kind(
    workspace: &Workspace,
    requested: &str,
) -> io::Result<WorkspaceFileKind> {
    let workspace = workspace.clone();
    let requested = requested.to_owned();
    blocking(move || {
        let resolved = Resolved::new(&workspace, &requested)?;
        platform::kind(&resolved)
    })
    .await
}

/// Lists a directory through the exact directory handle validated under the workspace root.
pub async fn read_workspace_directory(
    workspace: &Workspace,
    requested: &str,
) -> io::Result<Vec<WorkspaceDirectoryEntry>> {
    let workspace = workspace.clone();
    let requested = requested.to_owned();
    blocking(move || {
        let resolved = Resolved::new(&workspace, &requested)?;
        platform::list(&resolved)
    })
    .await
}

/// Writes bytes through no-follow parent handles, creating missing directories inside the root.
pub async fn write_workspace(
    workspace: &Workspace,
    requested: &str,
    bytes: &[u8],
) -> io::Result<()> {
    write_workspace_inner(workspace, requested, bytes, false).await
}

/// Creates a new file without permitting another writer's existing name to be replaced.
pub async fn create_workspace_file(
    workspace: &Workspace,
    requested: &str,
    bytes: &[u8],
) -> io::Result<()> {
    write_workspace_inner(workspace, requested, bytes, true).await
}

/// Performs one anchored create or overwrite operation.
async fn write_workspace_inner(
    workspace: &Workspace,
    requested: &str,
    bytes: &[u8],
    create_new: bool,
) -> io::Result<()> {
    let workspace = workspace.clone();
    let requested = requested.to_owned();
    let bytes = bytes.to_vec();
    blocking(move || {
        let resolved = Resolved::new(&workspace, &requested)?;
        platform::write(&resolved, &bytes, create_new)
    })
    .await
}

/// Removes a workspace name through its anchored parent, never through a swapped directory path.
pub async fn remove_workspace_file(workspace: &Workspace, requested: &str) -> io::Result<()> {
    let workspace = workspace.clone();
    let requested = requested.to_owned();
    blocking(move || {
        let resolved = Resolved::new(&workspace, &requested)?;
        platform::remove(&resolved)
    })
    .await
}

#[cfg(unix)]
mod platform {
    use std::ffi::OsStr;
    use std::fs::File;
    use std::io::{self, Read, Write};
    use std::os::fd::OwnedFd;
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Component, Path};

    use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags};

    use super::{Resolved, WorkspaceDirectoryEntry, WorkspaceFileKind};

    /// The flags shared by every directory component opened during traversal.
    fn directory_flags() -> OFlags {
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC
    }

    /// Converts rustix's portable errno into the error type used by the public filesystem API.
    fn ordinary<T>(result: rustix::io::Result<T>) -> io::Result<T> {
        result.map_err(io::Error::from)
    }

    /// Opens the canonical root and each relative directory component without following a replacement link.
    fn directory(root: &Path, relative: &Path, create: bool) -> io::Result<OwnedFd> {
        let mut current = ordinary(rustix::fs::open(root, directory_flags(), Mode::empty()))?;
        for component in relative.components() {
            let Component::Normal(part) = component else {
                if matches!(component, Component::CurDir) {
                    continue;
                }
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    super::LEADS_OUT,
                ));
            };
            let opened = rustix::fs::openat(&current, part, directory_flags(), Mode::empty());
            current = match opened {
                Ok(next) => next,
                Err(error) if create && error == rustix::io::Errno::NOENT => {
                    match rustix::fs::mkdirat(&current, part, Mode::from_bits_retain(0o777)) {
                        Ok(()) => {}
                        Err(error) if error == rustix::io::Errno::EXIST => {}
                        Err(error) => return Err(io::Error::from(error)),
                    }
                    ordinary(rustix::fs::openat(
                        &current,
                        part,
                        directory_flags(),
                        Mode::empty(),
                    ))?
                }
                Err(error) => return Err(io::Error::from(error)),
            };
        }
        Ok(current)
    }

    /// Splits a canonical relative file name and opens its parent securely.
    fn parent(resolved: &Resolved, create: bool) -> io::Result<(OwnedFd, &OsStr)> {
        let parent = resolved.relative.parent().unwrap_or(Path::new(""));
        let name = resolved.relative.file_name().unwrap_or(OsStr::new("."));
        Ok((directory(&resolved.root, parent, create)?, name))
    }

    /// Opens one regular object relative to its already-opened parent.
    fn file(resolved: &Resolved, flags: OFlags, create_parent: bool) -> io::Result<File> {
        let (parent, name) = parent(resolved, create_parent)?;
        let descriptor = ordinary(rustix::fs::openat(
            &parent,
            name,
            flags.union(OFlags::NOFOLLOW).union(OFlags::CLOEXEC),
            Mode::from_bits_retain(0o666),
        ))?;
        Ok(File::from(descriptor))
    }

    pub(super) fn read(resolved: &Resolved, limit: Option<u64>) -> io::Result<Vec<u8>> {
        let opened = file(resolved, OFlags::RDONLY, false)?;
        let mut bytes = Vec::new();
        match limit {
            Some(limit) => opened
                .take(limit.saturating_add(1))
                .read_to_end(&mut bytes)?,
            None => opened.take(u64::MAX).read_to_end(&mut bytes)?,
        };
        Ok(bytes)
    }

    pub(super) fn kind(resolved: &Resolved) -> io::Result<WorkspaceFileKind> {
        let info = file(resolved, OFlags::RDONLY, false)?.metadata()?;
        Ok(if info.is_file() {
            WorkspaceFileKind::File
        } else if info.is_dir() {
            WorkspaceFileKind::Directory
        } else {
            WorkspaceFileKind::Other
        })
    }

    pub(super) fn list(resolved: &Resolved) -> io::Result<Vec<WorkspaceDirectoryEntry>> {
        let descriptor = directory(&resolved.root, &resolved.relative, false)?;
        let mut directory = ordinary(Dir::read_from(descriptor))?;
        let mut entries = Vec::new();
        for entry in &mut directory {
            let entry = ordinary(entry)?;
            let name = entry.file_name().to_bytes();
            if name == b"." || name == b".." {
                continue;
            }
            entries.push(WorkspaceDirectoryEntry {
                name: OsStr::from_bytes(name).to_string_lossy().into_owned(),
                is_directory: entry.file_type() == FileType::Directory,
            });
        }
        Ok(entries)
    }

    pub(super) fn write(resolved: &Resolved, bytes: &[u8], create_new: bool) -> io::Result<()> {
        let flags = OFlags::WRONLY
            | OFlags::CREATE
            | if create_new {
                OFlags::EXCL
            } else {
                OFlags::TRUNC
            };
        let mut opened = file(resolved, flags, true)?;
        let written = opened.write_all(bytes);
        if written.is_err() && create_new {
            drop(opened);
            let _ = remove(resolved);
        }
        written
    }

    pub(super) fn remove(resolved: &Resolved) -> io::Result<()> {
        let leaf = resolved.leaf.as_deref().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                "The workspace root is not a file",
            )
        })?;
        let parent = directory(&resolved.root, &resolved.parent_relative, false)?;
        ordinary(rustix::fs::unlinkat(&parent, leaf, AtFlags::empty()))
    }
}

#[cfg(windows)]
mod platform {
    use std::fs::{File, OpenOptions};
    use std::io::{self, Read, Write};
    use std::os::windows::fs::OpenOptionsExt;
    use std::path::{Component, Path, PathBuf};

    use super::{Resolved, WorkspaceDirectoryEntry, WorkspaceFileKind};

    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const FILE_SHARE_WRITE: u32 = 0x0000_0002;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

    /// Opens a directory reparse point itself and denies rename or deletion while its child is used.
    fn open_directory(path: &Path) -> io::Result<File> {
        let opened = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let kind = opened.metadata()?.file_type();
        if !kind.is_dir() || kind.is_symlink() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                super::LEADS_OUT,
            ));
        }
        Ok(opened)
    }

    /// Locks every parent against replacement before an absolute Windows pathname is reopened.
    fn directories(root: &Path, relative: &Path, create: bool) -> io::Result<Vec<File>> {
        let mut path = root.to_path_buf();
        let mut held = vec![open_directory(&path)?];
        for component in relative.components() {
            let Component::Normal(part) = component else {
                if matches!(component, Component::CurDir) {
                    continue;
                }
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    super::LEADS_OUT,
                ));
            };
            path.push(part);
            match open_directory(&path) {
                Ok(opened) => held.push(opened),
                Err(error) if create && error.kind() == io::ErrorKind::NotFound => {
                    match std::fs::create_dir(&path) {
                        Ok(()) => {}
                        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                        Err(error) => return Err(error),
                    }
                    held.push(open_directory(&path)?);
                }
                Err(error) => return Err(error),
            }
        }
        Ok(held)
    }

    /// Opens a final file reparse point without mutating it, while all parent names are locked.
    fn open_file(
        resolved: &Resolved,
        write: bool,
        create_new: bool,
    ) -> io::Result<(Vec<File>, File)> {
        let parent = resolved.relative.parent().unwrap_or(Path::new(""));
        let held = directories(&resolved.root, parent, write)?;
        let path = resolved.root.join(&resolved.relative);
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(write)
            .create(write && !create_new)
            .create_new(create_new)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        let opened = options.open(path)?;
        if opened.metadata()?.file_type().is_symlink() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                super::LEADS_OUT,
            ));
        }
        Ok((held, opened))
    }

    pub(super) fn read(resolved: &Resolved, limit: Option<u64>) -> io::Result<Vec<u8>> {
        let (_held, opened) = open_file(resolved, false, false)?;
        let mut bytes = Vec::new();
        match limit {
            Some(limit) => opened
                .take(limit.saturating_add(1))
                .read_to_end(&mut bytes)?,
            None => opened.take(u64::MAX).read_to_end(&mut bytes)?,
        };
        Ok(bytes)
    }

    pub(super) fn kind(resolved: &Resolved) -> io::Result<WorkspaceFileKind> {
        let parent = resolved.relative.parent().unwrap_or(Path::new(""));
        let _held = directories(&resolved.root, parent, false)?;
        let opened = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(resolved.root.join(&resolved.relative))?;
        let kind = opened.metadata()?.file_type();
        if kind.is_symlink() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                super::LEADS_OUT,
            ));
        }
        Ok(if kind.is_file() {
            WorkspaceFileKind::File
        } else if kind.is_dir() {
            WorkspaceFileKind::Directory
        } else {
            WorkspaceFileKind::Other
        })
    }

    pub(super) fn list(resolved: &Resolved) -> io::Result<Vec<WorkspaceDirectoryEntry>> {
        let _held = directories(&resolved.root, &resolved.relative, false)?;
        std::fs::read_dir(resolved.root.join(&resolved.relative))?
            .map(|entry| {
                let entry = entry?;
                Ok(WorkspaceDirectoryEntry {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    is_directory: entry.file_type().is_ok_and(|kind| kind.is_dir()),
                })
            })
            .collect()
    }

    pub(super) fn write(resolved: &Resolved, bytes: &[u8], create_new: bool) -> io::Result<()> {
        let (_held, mut opened) = open_file(resolved, true, create_new)?;
        let written = opened.set_len(0).and_then(|()| opened.write_all(bytes));
        if written.is_err() && create_new {
            drop(opened);
            let _ = remove(resolved);
        }
        written
    }

    pub(super) fn remove(resolved: &Resolved) -> io::Result<()> {
        let leaf = resolved.leaf.as_deref().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                "The workspace root is not a file",
            )
        })?;
        let _held = directories(&resolved.root, &resolved.parent_relative, false)?;
        std::fs::remove_file(
            resolved
                .root
                .join(&resolved.parent_relative)
                .join(PathBuf::from(leaf)),
        )
    }
}

#[cfg(not(any(unix, windows)))]
mod platform {
    use std::io;

    use super::{Resolved, WorkspaceDirectoryEntry, WorkspaceFileKind};

    fn unsupported<T>() -> io::Result<T> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Root-anchored workspace operations are unavailable on this platform",
        ))
    }

    pub(super) fn read(_: &Resolved, _: Option<u64>) -> io::Result<Vec<u8>> {
        unsupported()
    }
    pub(super) fn kind(_: &Resolved) -> io::Result<WorkspaceFileKind> {
        unsupported()
    }
    pub(super) fn list(_: &Resolved) -> io::Result<Vec<WorkspaceDirectoryEntry>> {
        unsupported()
    }
    pub(super) fn write(_: &Resolved, _: &[u8], _: bool) -> io::Result<()> {
        unsupported()
    }
    pub(super) fn remove(_: &Resolved) -> io::Result<()> {
        unsupported()
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::symlink;

    use workbench_domain::skills::workspace::Workspace;

    use super::{Resolved, platform};

    #[test]
    fn validated_directory_swaps_cannot_redirect_operations() {
        let base = tempfile::tempdir().expect("a temporary folder");
        let root = base.path().join("root");
        let outside = base.path().join("outside");
        std::fs::create_dir_all(root.join("changing")).expect("workspace directory");
        std::fs::create_dir_all(&outside).expect("outside directory");
        std::fs::write(root.join("changing/victim.txt"), "inside").expect("inside file");
        std::fs::write(outside.join("victim.txt"), "outside").expect("outside file");
        let workspace = Workspace::new(&root);
        let victim = Resolved::new(&workspace, "changing/victim.txt").expect("validated");
        let created = Resolved::new(&workspace, "changing/new.txt").expect("validated");

        std::fs::rename(root.join("changing"), root.join("kept")).expect("moved directory");
        symlink(&outside, root.join("changing")).expect("swapped link");

        assert!(platform::read(&victim, None).is_err());
        assert!(platform::kind(&victim).is_err());
        assert!(platform::list(&victim).is_err());
        assert!(platform::write(&victim, b"changed", false).is_err());
        assert!(platform::write(&created, b"created", true).is_err());
        assert!(platform::remove(&victim).is_err());
        assert_eq!(
            std::fs::read_to_string(outside.join("victim.txt")).expect("outside file"),
            "outside"
        );
        assert!(!outside.join("new.txt").exists());
    }
}
