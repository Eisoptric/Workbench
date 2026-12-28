//! One git worktree per isolated chat: the agent works on its own branch in its own checkout, so several agents can change the
//! same project at once without stepping on each other or on the user's working copy. Finishing a chat merges its branch into
//! the base, keeps it for a pull request, or throws it away.
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::process::Command;
use workbench_domain::js;

use crate::records::{by_id, by_id_mut, remove, text};
use crate::{CoreError, Kernel, log};

/// Isolated chats open at once per project, so a busy afternoon does not fill the disk with checkouts.
const MAX_WORKTREES: usize = 6;
const GIT_TIMEOUT: Duration = Duration::from_secs(120);

/// Runs git, giving its trimmed output or the last line of what it complained about.
pub(crate) async fn run_git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new("git");
    workbench_tools::no_window(&mut command);
    command
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(GIT_TIMEOUT, command.output())
        .await
        .map_err(|_| "timed out".to_owned())?
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        return Ok(js::trim(&String::from_utf8_lossy(&output.stdout)).to_owned());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(js::trim(&stderr).lines().last().unwrap_or("").to_owned())
}

/// The output, or nothing when git failed.
pub(crate) async fn git_or_empty(cwd: &Path, args: &[&str]) -> String {
    run_git(cwd, args).await.unwrap_or_default()
}

/// The name in a line of `git status --porcelain`, after its state. The state is two columns, the first a space for a
/// file that is only edited, and `run_git` trims that space off the first line: so the line is split after the state,
/// not at a column.
fn porcelain_path(line: &str) -> Option<&str> {
    let (_, file) = line.trim_start().split_once(' ')?;
    Some(js::trim(file)).filter(|file| !file.is_empty())
}

/// Whether a missing project path has only real folders, never links, on its way from the project.
fn data_place_available(root: &Path, path: &str) -> bool {
    let mut at = root.to_path_buf();
    let mut parts = Path::new(path).components().peekable();
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return false;
        };
        at.push(name);
        match std::fs::symlink_metadata(&at) {
            Ok(info) if parts.peek().is_some() && info.is_dir() => {}
            Ok(_) => return false,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return false,
        }
    }
    at != root
}

/// The output; a failure is refused with what git said.
async fn git_checked(cwd: &Path, args: &[&str]) -> Result<String, CoreError> {
    run_git(cwd, args).await.map_err(|message| {
        CoreError::new(
            409,
            format!("git {} failed: {message}", args.first().unwrap_or(&"")),
        )
    })
}

impl Kernel {
    pub(crate) fn worktrees_dir(&self) -> PathBuf {
        self.store.root().join("worktrees")
    }

    /// The thread's worktree folder, once it has one: a checkout of the whole repository.
    pub fn worktree_path(&self, thread: &Value) -> Option<PathBuf> {
        thread.get("worktree").filter(|tree| !tree.is_null())?;
        Some(self.worktrees_dir().join(text(thread, "id")))
    }

    /// Where the project is in the thread's worktree: the worktree itself, or a folder in it when the project is one of a larger
    /// repository. The chat works there as others do in the project, so that a path means the same in both.
    pub fn worktree_folder(&self, thread: &Value) -> Option<PathBuf> {
        let folder = text(&thread["worktree"], "folder").to_owned();
        self.worktree_path(thread).map(|path| {
            if folder.is_empty() {
                path
            } else {
                path.join(folder)
            }
        })
    }

    /// The folder of a project in its repository, without the slashes around it. Nothing when it is the repository's own.
    async fn folder_in_repository(root: &Path) -> String {
        let prefix = git_or_empty(root, &["rev-parse", "--show-prefix"]).await;
        prefix.trim_matches('/').to_owned()
    }

    /// Notes for the worktrees of an older version of the app where in them the project is. Chats worked at their top, whatever
    /// the project was, and found nothing where the project has it.
    async fn place_worktrees(&self) {
        let unplaced: Vec<(String, String)> = self.store.read(|state| {
            let open = state.threads.iter().filter(|thread| {
                thread["worktree"].is_object() && !thread["worktree"]["folder"].is_string()
            });
            open.map(|thread| {
                (
                    text(thread, "id").to_owned(),
                    text(thread, "projectId").to_owned(),
                )
            })
            .collect()
        });
        for (id, project) in unplaced {
            let Ok(root) = self.workdir(&project) else {
                continue;
            };
            if !root.is_dir() {
                continue;
            }
            let folder = Self::folder_in_repository(&root).await;
            // One whose project is not in its commit goes on where it was.
            if folder.is_empty() || !self.worktrees_dir().join(&id).join(&folder).is_dir() {
                continue;
            }
            let _ = self
                .store
                .update(|state| {
                    if let Some(thread) = by_id_mut(&mut state.threads, &id)
                        && thread["worktree"].is_object()
                    {
                        thread["worktree"]["folder"] = json!(folder);
                    }
                })
                .await;
        }
    }

    fn thread_or_missing(&self, thread_id: &str) -> Result<Value, CoreError> {
        self.find_thread(thread_id)
            .ok_or_else(|| CoreError::new(404, "Chat not found"))
    }

    /// The repository folder that holds a worktree's git data (its common .git), which sandboxed commits must reach.
    pub(crate) async fn git_common_dir(folder: &Path) -> Option<String> {
        Some(
            git_or_empty(
                folder,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            )
            .await,
        )
        .filter(|dir| !dir.is_empty())
    }

    /// Gives the thread its own worktree and branch, cut from the project's current branch.
    pub async fn create_worktree(&self, thread_id: &str) -> Result<Value, CoreError> {
        let thread = self.thread_or_missing(thread_id)?;
        if thread.get("worktree").is_some_and(|tree| !tree.is_null()) {
            return self.worktree_status(thread_id).await;
        }
        let project = text(&thread, "projectId");
        if project.is_empty() {
            return Err(CoreError::new(
                409,
                "Only a chat in a project can work in its own worktree",
            ));
        }
        let root = self.workdir(project)?;
        if git_or_empty(&root, &["rev-parse", "--is-inside-work-tree"]).await != "true" {
            let name = root
                .file_name()
                .map_or_else(String::new, |name| name.to_string_lossy().into_owned());
            return Err(CoreError::new(
                409,
                format!(
                    "{name} is not a git repository, so a chat cannot work on its own branch there"
                ),
            ));
        }
        let open = self.store.read(|state| {
            state
                .threads
                .iter()
                .filter(|item| {
                    text(item, "projectId") == project
                        && item.get("worktree").is_some_and(|tree| !tree.is_null())
                })
                .count()
        });
        if open >= MAX_WORKTREES {
            return Err(CoreError::new(
                409,
                format!(
                    "{open} chats already work in their own worktrees of this project; finish one first"
                ),
            ));
        }
        let mut base = git_or_empty(&root, &["symbolic-ref", "--short", "HEAD"]).await;
        if base.is_empty() {
            base = git_checked(&root, &["rev-parse", "--short", "HEAD"]).await?;
        }
        let branch = format!(
            "workbench/{}",
            thread_id.strip_prefix("thread_").unwrap_or(thread_id)
        );
        let target = self.worktrees_dir().join(thread_id);
        tokio::fs::create_dir_all(self.worktrees_dir()).await?;
        git_checked(
            &root,
            &[
                "worktree",
                "add",
                "-b",
                &branch,
                &target.to_string_lossy(),
                "HEAD",
            ],
        )
        .await?;
        let (saved_branch, saved_base) = (branch.clone(), base);
        let folder = Self::folder_in_repository(&root).await;
        if !target.join(&folder).is_dir() {
            let _ = run_git(
                &root,
                &["worktree", "remove", "--force", &target.to_string_lossy()],
            )
            .await;
            let _ = run_git(&root, &["branch", "-D", &branch]).await;
            return Err(CoreError::new(
                409,
                format!(
                    "{folder} is a folder of a larger git repository, and nothing in it is committed, so a chat's own copy would be empty. Commit the project first."
                ),
            ));
        }
        self.store
            .update(|state| {
                if let Some(current) = by_id_mut(&mut state.threads, thread_id) {
                    current["worktree"] = json!({ "branch": saved_branch, "base": saved_base });
                    if !folder.is_empty() {
                        current["worktree"]["folder"] = json!(folder);
                    }
                }
            })
            .await?;
        log(
            "worktrees",
            "info",
            &format!("Chat {thread_id} works on {branch} in its own worktree"),
        );
        self.worktree_status(thread_id).await
    }

    /// Where a chat's worktree stands against its base.
    /// Commits whatever the chat's worktree has pending (as the app) and pushes its branch to origin. Gives whether anything was
    /// committed, and the head. The pull request flow and the CI follow-up both push through here.
    pub(crate) async fn push_worktree(
        &self,
        thread_id: &str,
        message: &str,
    ) -> Result<(bool, String), CoreError> {
        let thread = self.thread_or_missing(thread_id)?;
        let worktree = thread
            .get("worktree")
            .filter(|worktree| worktree.is_object());
        let (Some(worktree), Some(folder)) = (worktree, self.worktree_path(&thread)) else {
            return Err(CoreError::new(
                404,
                "This chat has no worktree branch to push",
            ));
        };
        let dirty = git_or_empty(&folder, &["status", "--porcelain"]).await;
        if !dirty.is_empty() {
            git_checked(&folder, &["add", "-A"]).await?;
            git_checked(
                &folder,
                &[
                    "-c",
                    "user.name=Workbench",
                    "-c",
                    "user.email=workbench@localhost",
                    "commit",
                    "-q",
                    "-m",
                    message,
                ],
            )
            .await?;
        }
        git_checked(&folder, &["push", "-u", "origin", text(worktree, "branch")]).await?;
        let head = git_checked(&folder, &["rev-parse", "HEAD"]).await?;
        Ok((!dirty.is_empty(), head))
    }

    pub async fn worktree_status(&self, thread_id: &str) -> Result<Value, CoreError> {
        let thread = self.thread_or_missing(thread_id)?;
        let folder = self
            .worktree_path(&thread)
            .ok_or_else(|| CoreError::new(404, "This chat has no worktree"))?;
        let tree = &thread["worktree"];
        let base = text(tree, "base");
        let ahead: u64 = git_or_empty(&folder, &["rev-list", "--count", &format!("{base}..HEAD")])
            .await
            .parse()
            .unwrap_or(0);
        let porcelain = git_or_empty(&folder, &["status", "--porcelain"]).await;
        // As the chat and the project name them, which are in this folder of the repository.
        let place = text(tree, "folder");
        let named = |path: &str| -> String {
            let inside = path.strip_prefix(place).filter(|_| !place.is_empty());
            let inside = inside.and_then(|path| path.strip_prefix('/'));
            match inside {
                Some(inside) => inside.to_owned(),
                None if place.is_empty() => path.to_owned(),
                None => format!("{}{path}", "../".repeat(place.split('/').count())),
            }
        };
        let changed: Vec<String> = porcelain
            .split('\n')
            .filter_map(porcelain_path)
            .map(named)
            .collect();
        let mut files: Vec<String> = Vec::new();
        if ahead > 0 {
            let committed =
                git_or_empty(&folder, &["diff", "--name-only", &format!("{base}...HEAD")]).await;
            files.extend(
                committed
                    .split('\n')
                    .filter(|file| !file.is_empty())
                    .map(named),
            );
        }
        for file in &changed {
            if !files.contains(file) {
                files.push(file.clone());
            }
        }
        let mut status = json!({
            "threadId": thread_id,
            "path": folder.to_string_lossy(),
            "branch": text(tree, "branch"),
            "base": base,
            "ahead": ahead,
            "dirty": changed.len(),
            "changedFiles": files,
        });
        // It is not done yet: it goes on when runs it started have ended.
        if let Some(rest) = self.goes_on(&thread).await {
            status["goesOn"] = rest;
        }
        Ok(status)
    }

    /// Ends the chat's isolation. "merge": commits what is uncommitted, merges the branch into the base in the main checkout
    /// (--no-ff), and removes the worktree and branch. "keep": commits and removes the worktree but keeps the branch, for a pull
    /// request. "discard": removes everything.
    pub async fn finish_worktree(
        &self,
        thread_id: &str,
        how: &str,
        message: Option<&str>,
    ) -> Result<Value, CoreError> {
        let thread = self.thread_or_missing(thread_id)?;
        self.refuse_if_running_experiment(thread_id)?;
        let project = text(&thread, "projectId");
        let folder = self
            .worktree_path(&thread)
            .filter(|_| !project.is_empty())
            .ok_or_else(|| CoreError::new(404, "This chat has no worktree"))?;
        let root = self.workdir(project)?;
        let tree = &thread["worktree"];
        let (branch, base, title) = (
            text(tree, "branch"),
            text(tree, "base"),
            text(&thread, "title"),
        );
        let mut merged = false;
        // What its runs were measured on goes to the project, or else the only copy of it goes with this one.
        let data = if how == "discard" {
            Vec::new()
        } else {
            self.data_only_here(project, &thread).await
        };
        if let Some(path) = data
            .iter()
            .find(|path| !data_place_available(&root, path))
        {
            return Err(CoreError::new(
                409,
                format!(
                    "Runs of this chat were measured on its own {path}, which git ignores, and the project has another file there. Give the project's file another name, then finish this chat again: its data would be lost otherwise."
                ),
            ));
        }
        if how != "discard"
            && !git_or_empty(&folder, &["status", "--porcelain"])
                .await
                .is_empty()
        {
            git_checked(&folder, &["add", "-A"]).await?;
            let chosen = js::trim(message.unwrap_or(""));
            let subject = if chosen.is_empty() {
                title.to_string()
            } else {
                chosen.to_owned()
            };
            git_checked(
                &folder,
                &[
                    "-c",
                    "user.name=Workbench",
                    "-c",
                    "user.email=workbench@localhost",
                    "commit",
                    "-q",
                    "-m",
                    &subject,
                ],
            )
            .await?;
        }
        if how == "merge" {
            if !git_or_empty(&root, &["status", "--porcelain", "--untracked-files=no"])
                .await
                .is_empty()
            {
                return Err(CoreError::new(
                    409,
                    "The project has uncommitted changes; commit or stash them before merging a chat's branch into it",
                ));
            }
            // The merge commit is the user's when git knows who they are; otherwise it is the app's, like the branch's commit.
            let known = !git_or_empty(&root, &["config", "user.email"])
                .await
                .is_empty();
            let subject = format!("Merge {branch}: {title}");
            let mut args: Vec<&str> = if known {
                Vec::new()
            } else {
                vec![
                    "-c",
                    "user.name=Workbench",
                    "-c",
                    "user.email=workbench@localhost",
                ]
            };
            args.extend(["merge", "--no-ff", "-m", &subject, branch]);
            if let Err(failure) = run_git(&root, &args).await {
                let conflicts =
                    git_or_empty(&root, &["diff", "--name-only", "--diff-filter=U"]).await;
                let _ = run_git(&root, &["merge", "--abort"]).await;
                if conflicts.is_empty() {
                    return Err(CoreError::new(
                        409,
                        format!("Could not merge {branch} into {base}: {failure}"),
                    ));
                }
                let listed = conflicts.split('\n').collect::<Vec<_>>().join(", ");
                return Err(CoreError::new(
                    409,
                    format!(
                        "Merging {branch} into {base} conflicts in {listed}. Keep the branch and merge it by hand, or discard it."
                    ),
                ));
            }
            merged = true;
        }
        if let Some(own) = self.worktree_folder(&thread) {
            for path in &data {
                // The earlier check gives a useful conflict; the descriptor-relative transfer also closes a later swap.
                let (from, root, path) =
                    (own.join(path), root.clone(), PathBuf::from(path));
                tokio::task::spawn_blocking(move || {
                    workbench_tools::file::transfer_beneath_without_replacing(
                        &from, &root, &path,
                    )
                })
                .await
                .map_err(std::io::Error::other)??;
            }
        }
        // A notebook's kernel in this copy would go on without it, and nothing in the app could name it any more.
        if let Ok(source) = self.research_source(project, Some(thread_id)) {
            self.research_notebooks_stop_in(&source).await;
        }
        let _ = run_git(
            &root,
            &["worktree", "remove", "--force", &folder.to_string_lossy()],
        )
        .await;
        let _ = tokio::fs::remove_dir_all(&folder).await;
        if how != "keep" {
            let _ = run_git(&root, &["branch", "-D", branch]).await;
        }
        let rest = self.goes_on(&thread).await;
        let newest = self.newest_turn(thread_id).filter(|_| rest.is_some());
        self.store
            .update(|state| {
                if let Some(current) = by_id_mut(&mut state.threads, thread_id) {
                    remove(current, "worktree");
                    if let Some(newest) = newest {
                        current["copyClosedAfter"] = newest["id"].clone();
                    }
                }
            })
            .await?;
        self.hand_over_reports(thread_id).await;
        log(
            "worktrees",
            "info",
            &format!("Chat {thread_id}: {how} {branch}"),
        );
        let mut answer = json!({ "how": how, "branch": branch });
        if !data.is_empty() {
            answer["broughtData"] = json!(data);
        }
        if how == "merge" {
            answer["merged"] = merged.into();
        }
        Ok(answer)
    }

    /// Worktrees of chats that no longer exist (a crash between steps), removed at startup.
    pub async fn sweep_worktrees(&self) {
        self.place_worktrees().await;
        let Ok(mut entries) = tokio::fs::read_dir(self.worktrees_dir()).await else {
            return;
        };
        while let Ok(Some(entry)) = entries.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            let live = self.store.read(|state| {
                by_id(&state.threads, &name).is_some_and(|thread| {
                    thread.get("worktree").is_some_and(|tree| !tree.is_null())
                })
            });
            if live || !entry.file_type().await.is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            let folder = entry.path();
            let common = git_or_empty(&folder, &["rev-parse", "--git-common-dir"]).await;
            let root = common.strip_suffix("/.git").unwrap_or(&common);
            if !root.is_empty() {
                let _ = run_git(
                    Path::new(root),
                    &["worktree", "remove", "--force", &folder.to_string_lossy()],
                )
                .await;
            }
            match tokio::fs::remove_dir_all(&folder).await {
                Ok(()) => log(
                    "worktrees",
                    "info",
                    &format!("Removed the stale worktree of {name}"),
                ),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => log(
                    "worktrees",
                    "warning",
                    &format!(
                        "Could not remove the stale worktree {}: {error}",
                        folder.display()
                    ),
                ),
            }
        }
    }
}
