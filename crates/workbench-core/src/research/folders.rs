//! Where a version's files are read that are neither in its commit nor saved with it: in the folder it is frozen or started
//! from, and, when that is a chat's own copy of a project, in the project. Git made the copy, so it has nothing of what
//! git ignores, which is where data, weights and environments usually are.
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::freeze::{files_under, hash_file, is_bookkeeping};
use super::repositories::{left_behind, quietly, submodules};
use crate::Kernel;
use crate::records::text;

/// The folders of one freeze or start.
#[derive(Clone, Copy)]
pub(super) struct Folders<'a> {
    /// The folder the version is frozen or started from.
    pub own: &'a Path,
    /// The project that folder is a chat's own copy of.
    pub project: Option<&'a Path>,
}

impl<'a> Folders<'a> {
    /// A folder that is no copy of another.
    pub fn only(own: &'a Path) -> Self {
        Self { own, project: None }
    }

    /// The folder that has something at this path: its own, or else the project. Whatever is found is still checked by
    /// what the version says of it.
    pub async fn with(&self, path: &str) -> &'a Path {
        let Some(project) = self.project else {
            return self.own;
        };
        // Git leaves an empty folder where a submodule would be.
        let missing = is_empty_or_gone(&self.own.join(path)).await;
        if missing
            && tokio::fs::symlink_metadata(project.join(path))
                .await
                .is_ok()
        {
            project
        } else {
            self.own
        }
    }

    /// The folder whose file at this path has this hash, or else the one that has something there. The copy may have a file
    /// as its commit has it, which the version was frozen beside with a change.
    pub async fn holding(&self, path: &str, sha256: &str) -> &'a Path {
        let found = self.with(path).await;
        let Some(project) = self.project.filter(|_| found == self.own) else {
            return found;
        };
        let has = async |folder: &Path| {
            let hash = hash_file(&folder.join(path)).await;
            hash.is_ok_and(|(now, _)| now == sha256)
        };
        if !has(self.own).await && has(project).await {
            project
        } else {
            self.own
        }
    }

    /// Where the project itself lies, which its links to places outside it are relative to.
    pub fn place(&self) -> &'a Path {
        self.project.unwrap_or(self.own)
    }

    /// The files under a path that the project has and that git left out when it made the copy: what it ignores, for `data`
    /// also what was never committed, and what is in its submodules. What the chat has made for itself there is its own,
    /// whatever it left out, so nothing of the project's is added to it; what is there from git alone does not count.
    pub async fn left_out_under(&self, path: &str, data: bool) -> Vec<String> {
        let Some(project) = self.project else {
            return Vec::new();
        };
        let mut args = vec!["ls-files", "-z", "--others", "--directory"];
        if !data {
            args.extend(["--ignored", "--exclude-standard"]);
        }
        let listed = quietly(project, &args).await.unwrap_or_default();
        let mut entries: Vec<String> = listed
            .split('\0')
            .map(|entry| entry.trim_end_matches('/').to_owned())
            .collect();
        if data {
            // Files that git is told of and has no commit with yet.
            let added = [
                "diff",
                "--cached",
                "--relative",
                "--name-only",
                "--diff-filter=A",
                "-z",
            ];
            let added = quietly(project, &added).await.unwrap_or_default();
            entries.extend(added.split('\0').map(str::to_owned));
        }
        let own_there = data && {
            let theirs = ["ls-files", "-z", "--others", "--", path];
            let theirs = quietly(self.own, &theirs).await.unwrap_or_default();
            let mut names = theirs.split('\0').filter(|name| !name.is_empty());
            names.any(|name| !left_behind(name) && !is_bookkeeping(name))
        };
        entries.extend(submodules(self.own).await);
        let within = |inner: &str, outer: &str| {
            outer == "."
                || inner == outer
                || inner
                    .strip_prefix(outer)
                    .is_some_and(|rest| rest.starts_with('/'))
        };
        let mut found = Vec::new();
        for entry in entries {
            if entry.is_empty() || left_behind(&entry) || is_bookkeeping(&entry) {
                continue;
            }
            let asked = if within(&entry, path) {
                entry.as_str()
            } else if within(path, &entry) {
                path
            } else {
                continue;
            };
            if own_there && within(&entry, path) {
                continue;
            }
            if is_empty_or_gone(&self.own.join(asked)).await {
                found.extend(files_under(project, asked).await.unwrap_or_default());
            }
        }
        found.sort();
        found.dedup();
        found
    }

    /// The names at the top of the project that git ignores as a whole, such as `.venv` and `data`. Never git's own folder,
    /// the app's, or what an interpreter left.
    pub async fn ignored_at_top(&self) -> HashSet<String> {
        let Some(project) = self.project else {
            return HashSet::new();
        };
        let args = [
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
        ];
        let listed = quietly(project, &args).await.unwrap_or_default();
        listed
            .split('\0')
            .map(|path| path.trim_end_matches('/'))
            .filter(|path| !path.is_empty() && !path.contains('/') && !left_behind(path))
            .filter(|path| ![".git", ".workbench", "__pycache__"].contains(path))
            .map(str::to_owned)
            .collect()
    }
}

/// Whether there is nothing at a path, or a folder with nothing in it.
async fn is_empty_or_gone(path: &Path) -> bool {
    match tokio::fs::symlink_metadata(path).await {
        Ok(info) if info.is_dir() => super::snapshot::is_empty(path).await,
        Ok(_) => false,
        Err(_) => true,
    }
}

impl Kernel {
    /// The files in a chat's own copy of a project that versions were frozen on and that nobody else has: git ignores them, so
    /// a merge leaves them behind, and the project has none like them. By their paths from the project's folder.
    pub(crate) async fn data_only_here(&self, project: &str, chat: &Value) -> Vec<String> {
        let (Some(own), Ok(root), Ok(records)) = (
            self.worktree_folder(chat),
            self.workdir(project),
            self.records_folder(project).await,
        ) else {
            return Vec::new();
        };
        let ignored = [
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
        ];
        let ignored = quietly(&own, &ignored).await.unwrap_or_default();
        let ignored: HashSet<&str> = ignored
            .split('\0')
            .filter(|path| !path.is_empty())
            .collect();
        if ignored.is_empty() {
            return Vec::new();
        }
        let versions = super::read_folder(&records.join("versions")).await;
        let mut found = Vec::new();
        for version in versions.map(|(versions, _)| versions).unwrap_or_default() {
            for input in version["inputs"].as_array().into_iter().flatten() {
                let (path, frozen) = (text(input, "path"), text(input, "sha256"));
                if !ignored.contains(path) || found.iter().any(|known| known == path) {
                    continue;
                }
                let has = async |folder: &Path| {
                    let hash = hash_file(&folder.join(path)).await;
                    hash.is_ok_and(|(now, _)| now == frozen)
                };
                if has(&own).await && !has(&root).await {
                    found.push(path.to_owned());
                }
            }
            // A model's weights are a file, or every file under a folder.
            for model in version["models"].as_array().into_iter().flatten() {
                let from = text(model, "source").trim_start_matches("./");
                let from = from.trim_end_matches('/');
                if from.is_empty() || !model["weightsSha256"].is_string() {
                    continue;
                }
                for path in &ignored {
                    let inside = *path == from
                        || path
                            .strip_prefix(from)
                            .is_some_and(|rest| rest.starts_with('/'));
                    if inside
                        && !left_behind(path)
                        && !found.iter().any(|known| known == path)
                        && tokio::fs::symlink_metadata(root.join(path)).await.is_err()
                    {
                        found.push((*path).to_owned());
                    }
                }
            }
        }
        found.sort();
        found
    }

    /// The project a folder is a chat's own copy of.
    pub(super) fn copied_from(&self, folder: &Path) -> Option<PathBuf> {
        let inside = folder.strip_prefix(self.worktrees_dir()).ok()?;
        let chat = inside.components().next()?;
        let chat = self.find_thread(&chat.as_os_str().to_string_lossy())?;
        self.workdir(text(&chat, "projectId")).ok()
    }
}
