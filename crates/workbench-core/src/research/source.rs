//! What the research workbench reads and writes: a project's source files, with a revision so a save cannot overwrite a
//! change it has not seen, and a run's samples and logs a page at a time.
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};

use std::path::{Path, PathBuf};
use tokio::io::AsyncReadExt;

use base64::{Engine, engine::general_purpose::STANDARD};

use serde_json::{Value, json};
use workbench_domain::research::{
    MAX_SAMPLE_LINE, is_id, labels_agree, sample_identity, sha256_hex,
};
use workbench_domain::skills::workspace::Workspace;
use workbench_tools::file::inside_workspace;

use super::freeze::is_bookkeeping;
use super::write_whole;
use crate::records::text;
use crate::{CoreError, Kernel};

/// The largest file the editor opens.
const OPEN_LIMIT: u64 = 2 * 1024 * 1024;
/// The largest notebook the editor opens: its stored images are most of it, and it still fits a save's request.
pub(super) const NOTEBOOK_OPEN_LIMIT: u64 = 8 * 1024 * 1024;
/// The largest paper or figure the Workspace shows.
const DOCUMENT_LIMIT: u64 = 32 * 1024 * 1024;

/// The documents the Workspace shows rather than edits, by extension: papers and figures.
fn document_type(relative: &str) -> Option<&'static str> {
    let extension = relative.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match extension.as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}
/// How much of a run's log is returned: its end.
const LOG_TAIL: u64 = 64 * 1024;
const DEFAULT_PAGE: usize = 50;
const LARGEST_PAGE: usize = 200;

impl Kernel {
    /// A path inside the source folder, as a path and how the client names it.
    pub(super) async fn source_path(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<(std::path::PathBuf, String), CoreError> {
        let source = self.research_source(project, thread)?;
        let workspace = Workspace::new(&source);
        let target = inside_workspace(&workspace, requested)
            .await
            .map_err(|message| CoreError::new(403, message))?;
        let relative = workspace.relative(&target);
        if is_bookkeeping(&relative) {
            return Err(CoreError::new(
                403,
                "The app's records and git's own folder are not edited here.",
            ));
        }
        Ok((target, relative))
    }

    /// A folder's entries, or a text file with the revision to save it against.
    pub async fn research_source_read(
        &self,
        project: &str,
        requested: &str,
        thread: Option<&str>,
    ) -> Result<Value, CoreError> {
        let (target, relative) = self.source_path(project, requested, thread).await?;
        let info = tokio::fs::metadata(&target)
            .await
            .map_err(|_| CoreError::new(404, "No such file or folder"))?;
        if info.is_dir() {
            return read_folder_entries(&target, &relative).await;
        }
        // A paper or a figure is shown as it is, never edited: its bytes, base64, with its type.
        if let Some(mime) = document_type(&relative) {
            if info.len() > DOCUMENT_LIMIT {
                return Err(CoreError::new(413, "This file is too large to show here."));
            }
            let bytes = tokio::fs::read(&target).await?;
            return Ok(
                json!({ "kind": "document", "path": relative, "mime": mime, "size": bytes.len(), "revision": sha256_hex(&bytes), "data": STANDARD.encode(&bytes) }),
            );
        }
        let limit = if relative.to_ascii_lowercase().ends_with(".ipynb") {
            NOTEBOOK_OPEN_LIMIT
        } else {
            OPEN_LIMIT
        };
        if info.len() > limit {
            return Err(CoreError::new(413, "This file is too large to open here."));
        }
        let bytes = tokio::fs::read(&target).await?;
        let revision = sha256_hex(&bytes);
        let content = String::from_utf8(bytes).map_err(|_| {
            CoreError::new(415, "This file is not text, so it cannot be opened here.")
        })?;
        Ok(json!({ "kind": "file", "path": relative, "content": content, "revision": revision }))
    }

    /// Saves a text file if it is still as the client last saw it: `expected` is its revision, or none for a new file.
    pub async fn research_source_write(
        &self,
        project: &str,
        requested: &str,
        content: &str,
        expected: Option<&str>,
        thread: Option<&str>,
    ) -> Result<Value, CoreError> {
        let (target, relative) = self.source_path(project, requested, thread).await?;
        let source = self.research_source(project, thread)?;
        let revision = self
            .source_write_at(&source, &target, content, expected)
            .await?;
        Ok(json!({ "path": relative, "revision": revision }))
    }

    /// The same for a file already found, in the folder `source`. Answers with the file's new revision.
    pub(super) async fn source_write_at(
        &self,
        source: &Path,
        target: &Path,
        content: &str,
        expected: Option<&str>,
    ) -> Result<String, CoreError> {
        let lock = self.records_lock(source);
        let _writing = lock.lock().await;
        let link = tokio::fs::symlink_metadata(target).await;
        if link
            .as_ref()
            .is_ok_and(|info| info.file_type().is_symlink())
        {
            return Err(CoreError::new(
                403,
                "This is a symbolic link, which is not saved through.",
            ));
        }
        let current = match tokio::fs::read(target).await {
            Ok(bytes) => Some(sha256_hex(&bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        if current.as_deref() != expected {
            return Err(CoreError::new(
                409,
                "This file changed since it was opened. Reload it, or save again to keep your version.",
            ));
        }
        if let Some(parent) = target.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let permissions = link.ok().map(|info| info.permissions());
        write_whole(target, content.as_bytes()).await?;
        if let Some(permissions) = permissions {
            tokio::fs::set_permissions(target, permissions).await?;
        }
        Ok(sha256_hex(content.as_bytes()))
    }

    /// Renames one regular source file without overwriting a destination; an open editor supplies its last revision.
    pub async fn research_source_rename(
        &self,
        project: &str,
        requested: &str,
        new_path: &str,
        expected: Option<&str>,
    ) -> Result<Value, CoreError> {
        if requested.trim().is_empty() || new_path.trim().is_empty() {
            return Err(CoreError::new(
                400,
                "Name the source file and its new path.",
            ));
        }
        let source = self.research_source(project, None)?;
        let lock = self.records_lock(&source);
        let _writing = lock.lock().await;
        let (from, previous) = self.source_path(project, requested, None).await?;
        let (to, relative) = self.source_path(project, new_path, None).await?;
        // A directory alias could otherwise disguise git metadata or research records as an ordinary file.
        for path in [&from, &to] {
            let mut checked = source.clone();
            for part in path
                .strip_prefix(&source)
                .map_err(|_| CoreError::new(403, "This path is outside the project."))?
                .components()
            {
                checked.push(part);
                if super::is_link(&checked).await {
                    return Err(CoreError::new(
                        403,
                        "Symbolic links are not renamed or replaced here.",
                    ));
                }
            }
        }
        let info = tokio::fs::symlink_metadata(&from)
            .await
            .map_err(|_| CoreError::new(404, "No such file"))?;
        if info.file_type().is_symlink()
            || tokio::fs::symlink_metadata(&to)
                .await
                .is_ok_and(|info| info.file_type().is_symlink())
        {
            return Err(CoreError::new(
                403,
                "Symbolic links are not renamed or replaced here.",
            ));
        }
        if !info.is_file() {
            return Err(CoreError::new(
                400,
                "Choose a file to rename, not a folder.",
            ));
        }
        if let Some(expected) = expected {
            let (current, _) = super::freeze::hash_file(&from).await?;
            if current != expected {
                return Err(CoreError::new(
                    409,
                    "This file changed since it was opened. Reload it before renaming.",
                ));
            }
        }
        if from != to {
            if let Some(parent) = to.parent() {
                tokio::fs::create_dir_all(parent).await?;
            }
            let (old, new) = (from.clone(), to.clone());
            tokio::task::spawn_blocking(move || {
                workbench_tools::file::rename_without_replacing(&from, &to)
            })
            .await
            .map_err(|error| CoreError::new(500, error.to_string()))?
            .map_err(|error| {
                if error.kind() == std::io::ErrorKind::AlreadyExists {
                    CoreError::new(
                        409,
                        "A file or folder already has that name. Choose another name.",
                    )
                } else {
                    CoreError::from(error)
                }
            })?;
            self.notebook_moved(&old, &new, &relative);
        }
        self.collection_changed("source");
        Ok(json!({ "path": relative, "previousPath": previous, "revision": expected }))
    }

    /// A page of a run's samples from a byte offset. An ended run's page stops at what its seal counted; a running
    /// run's stops before an unfinished line.
    pub async fn research_samples(
        &self,
        project: &str,
        id: &str,
        cursor: u64,
        limit: Option<usize>,
        only: Option<&str>,
    ) -> Result<Value, CoreError> {
        let only = only.unwrap_or("all");
        if !matches!(only, "all" | "disputed" | "errors") {
            return Err(CoreError::new(400, "only must be all, disputed or errors."));
        }
        let run = self.research_run(project, id).await?;
        let records = self.records_folder(project).await?;
        let (labels, aliases) = if only == "disputed" {
            (
                super::labels::read_labels(&records, id).await?["labels"].clone(),
                self.research_label_aliases(project, &run).await?,
            )
        } else {
            (Value::Null, Value::Null)
        };
        let only = only.to_owned();
        let path = records.join("runs").join(id).join("samples.jsonl");
        let end = run.get("samplesSize").and_then(Value::as_u64);
        let limit = limit.unwrap_or(DEFAULT_PAGE).clamp(1, LARGEST_PAGE);
        let intact = run.get("sealIntact").cloned();
        let mut page = tokio::task::spawn_blocking(move || {
            read_page(&path, cursor, end, limit, &only, &labels, &aliases)
        })
        .await
        .map_err(|error| CoreError::new(500, error.to_string()))??;
        if let Some(intact) = intact {
            page["sealIntact"] = intact;
        }
        Ok(page)
    }

    /// The end of a run's log: the last 64 KiB, or fewer bytes when `tail` says so (the assistant asks for less).
    pub async fn research_run_log(
        &self,
        project: &str,
        id: &str,
        stream: &str,
        tail: Option<u64>,
    ) -> Result<Value, CoreError> {
        let tail = tail.map_or(LOG_TAIL, |asked| asked.clamp(1024, LOG_TAIL));
        if !is_id(id) || !matches!(stream, "stdout" | "stderr") {
            return Err(CoreError::new(404, "No such log"));
        }
        self.research_run(project, id).await?;
        let records = self.records_folder(project).await?;
        let path = records.join("runs").join(id).join(format!("{stream}.log"));
        let bytes = tokio::task::spawn_blocking(move || -> std::io::Result<Vec<u8>> {
            let mut file = match super::open_record(&path) {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(error) => return Err(error),
            };
            let size = file.metadata()?.len();
            file.seek(SeekFrom::Start(size.saturating_sub(tail)))?;
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes)?;
            Ok(bytes)
        })
        .await
        .map_err(|error| CoreError::new(500, error.to_string()))??;
        Ok(json!({ "text": String::from_utf8_lossy(&bytes) }))
    }
}

/// The most of a file a run wrote that is handed back at once.
const OUTPUT_READ: u64 = 256 * 1024;
/// The most entries of a run's output folder listed at once.
const OUTPUT_ENTRIES: usize = 500;
/// The largest file that is brought from a host when it is needed here.
const OPENED: u64 = 16 * 1024 * 1024;

impl Kernel {
    /// What a run's program wrote to `WORKBENCH_RUN_OUTPUT`: with no path, the files in its `written/` folder; with one,
    /// that file's text, up to 256 KiB. Reading stays inside the folder, through no link, and runs nothing. Files it wrote
    /// that are not here are listed with `here: false`: on the host it ran on, from where one is brought when it is asked
    /// for, or left behind when the project was moved here.
    pub async fn research_run_output(
        &self,
        project: &str,
        id: &str,
        requested: Option<&str>,
        limit: Option<u64>,
    ) -> Result<Value, CoreError> {
        let limit = limit.map_or(OUTPUT_READ, |asked| asked.clamp(1024, OUTPUT_READ));
        let Some(requested) = requested.filter(|path| !path.trim().is_empty() && *path != ".")
        else {
            let (files, truncated) = self.run_files(project, id, OUTPUT_ENTRIES).await?;
            return Ok(json!({ "runId": id, "files": files, "truncated": truncated }));
        };
        let (_, relative, size) = self.output_file(project, id, requested).await?;
        let mut bytes = Vec::new();
        tokio::fs::File::from_std(self.open_run_output(project, id, &relative).await?)
            .take(limit)
            .read_to_end(&mut bytes)
            .await?;
        let binary = bytes.contains(&0);
        Ok(json!({
            "runId": id,
            "path": relative,
            "size": size,
            "truncated": size > limit,
            "binary": binary,
            "text": if binary { Value::Null } else { json!(String::from_utf8_lossy(&bytes)) },
        }))
    }

    /// The files a run wrote, by name, `most` of them at most, and whether there are more. Those that are elsewhere are never
    /// left out for the others: nobody would find them by looking in the folder.
    pub(super) async fn run_files(
        &self,
        project: &str,
        id: &str,
        most: usize,
    ) -> Result<(Vec<Value>, bool), CoreError> {
        let written = self.output_folder(project, id).await?;
        let directory = written.parent().unwrap_or(&written).to_path_buf();
        let mut files = Vec::new();
        if tokio::fs::try_exists(&written).await? {
            list_written(&written, most, &mut files).await?;
        }
        let (mut away, more) = not_here(&directory, &files).await;
        // Of very many only the first are listed, and the others are here all the same.
        let named = away.len();
        away.retain(|file| std::fs::symlink_metadata(written.join(text(file, "path"))).is_err());
        let more = more || away.len() < named;
        let truncated = more || files.len() + away.len() > most;
        files.truncate(most.saturating_sub(away.len()));
        files.extend(away.into_iter().take(most));
        files.sort_by(|left, right| text(left, "path").cmp(text(right, "path")));
        Ok((files, truncated))
    }

    /// One whole file of a run's output, base64, with its type: a picture or a paper to show, or any file to save.
    pub async fn research_run_document(
        &self,
        project: &str,
        id: &str,
        requested: &str,
    ) -> Result<Value, CoreError> {
        let (path, relative, size) = self.output_file(project, id, requested).await?;
        if size > DOCUMENT_LIMIT {
            return Err(CoreError::new(
                413,
                format!(
                    "{relative} is too large to hand over here. It is in the run's folder, at {}.",
                    path.display()
                ),
            ));
        }
        let mut bytes = Vec::new();
        tokio::fs::File::from_std(self.open_run_output(project, id, &relative).await?)
            .read_to_end(&mut bytes)
            .await?;
        let mime = document_type(&relative).unwrap_or("application/octet-stream");
        Ok(
            json!({ "runId": id, "path": relative, "size": bytes.len(), "mime": mime, "data": STANDARD.encode(&bytes) }),
        )
    }

    /// A file of a run's output folder, opened for reading through no link.
    async fn open_run_output(
        &self,
        project: &str,
        id: &str,
        relative: &str,
    ) -> Result<std::fs::File, CoreError> {
        let records = self.records_folder(project).await?;
        Ok(super::open_output(
            &records.join("runs").join(id),
            relative,
        )?)
    }

    /// The folder a run wrote its files to.
    pub(super) async fn output_folder(
        &self,
        project: &str,
        id: &str,
    ) -> Result<PathBuf, CoreError> {
        if !is_id(id) {
            return Err(CoreError::new(404, "No such run"));
        }
        self.research_run(project, id).await?;
        let records = self.records_folder(project).await?;
        let written = records.join("runs").join(id).join(super::isolation::OUTPUT);
        if super::is_link(&written).await {
            return Err(CoreError::new(
                403,
                "The run's output folder is a symbolic link, which the app does not follow.",
            ));
        }
        Ok(written)
    }

    /// A file a run wrote, by its path from the output folder: where it is here, brought from the run's host first if it is
    /// there, with its path as the app names it and its size.
    pub(super) async fn output_file(
        &self,
        project: &str,
        id: &str,
        requested: &str,
    ) -> Result<(PathBuf, String, u64), CoreError> {
        let written = self.output_folder(project, id).await?;
        let directory = written.parent().unwrap_or(&written).to_path_buf();
        let workspace = Workspace::new(&written);
        // Nothing of what the run wrote may be here yet, and then there is no folder and no link in it.
        let path = if tokio::fs::try_exists(&written).await? {
            inside_workspace(&workspace, requested).await
        } else {
            workspace.resolve(requested)
        };
        let path = path.map_err(|message| CoreError::new(403, message))?;
        if super::is_link(&path).await {
            return Err(CoreError::new(
                403,
                "The app does not follow a link in a run's output.",
            ));
        }
        let relative = workspace.relative(&path);
        if tokio::fs::metadata(&path).await.is_err() {
            let (away, more) = not_here(&directory, &[]).await;
            let named = away.iter().find(|file| text(file, "path") == relative);
            let run = self.research_run(project, id).await?;
            if named.is_some() || more && run["remote"].is_object() {
                self.output_from_host(project, &run, &written, &relative, named)
                    .await?;
            }
        }
        let info = tokio::fs::metadata(&path).await.map_err(|_| {
            CoreError::new(404, format!("The run wrote no file called {requested}."))
        })?;
        same_name(&directory, &path, &relative).await?;
        if !info.is_file() {
            return Err(CoreError::new(
                400,
                format!("{requested} is a folder; name a file in it."),
            ));
        }
        Ok((path, relative, info.len()))
    }
}

impl Kernel {
    /// Brings the files of these runs that are still on their hosts, as far as the app brings files, for an experiment that is
    /// about to be frozen and reads them. What cannot be brought stays away, and the version says so.
    pub(super) async fn bring_absent(&self, project: &str, records: &Path, runs: &[String]) {
        for id in runs
            .iter()
            .filter(|id| workbench_domain::research::is_id(id))
        {
            let Ok(run) = self.research_run(project, id).await else {
                continue;
            };
            if run["remote"].is_object() {
                self.bring_absent_of(project, &records.join("runs").join(id), &run)
                    .await;
            }
        }
    }

    /// The same for one of them.
    async fn bring_absent_of(&self, project: &str, directory: &Path, run: &Value) {
        let here = {
            let directory = directory.to_path_buf();
            tokio::task::spawn_blocking(move || super::output_files(&directory))
        };
        let here: Vec<Value> = here
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|path| json!({ "path": path }))
            .collect();
        let (away, _) = not_here(directory, &here).await;
        let written = directory.join(super::isolation::OUTPUT);
        for file in away {
            let path = text(&file, "path");
            if file["size"].as_u64().is_none_or(|size| size > OPENED) {
                continue;
            }
            let brought = self.output_from_host(project, run, &written, path, Some(&file));
            // A host that does not answer is not asked for each of the others too.
            if brought.await.is_err_and(|error| error.status != 409) {
                return;
            }
        }
    }

    /// Brings a file that a run wrote on its host into the run's output folder here. `named` is what the run's evidence says
    /// of it, if it does: a run that wrote very many files has them not all named.
    async fn output_from_host(
        &self,
        project: &str,
        run: &Value,
        written: &Path,
        path: &str,
        named: Option<&Value>,
    ) -> Result<(), CoreError> {
        if !run["remote"].is_object() || run["archived"] == true {
            return Err(CoreError::new(
                404,
                format!(
                    "{path} is not here. The run wrote it where it ran, and it did not come along with its record."
                ),
            ));
        }
        let there = format!("{}/{path}", super::isolation::OUTPUT);
        let bytes = self.remote_file(project, run, &there).await?;
        let then = named.and_then(|file| file["size"].as_u64());
        if then.is_some_and(|size| size != bytes.len() as u64) {
            return Err(CoreError::new(
                409,
                format!(
                    "{path} has changed on the host since the run ended: it had {} bytes then and has {} now. It is no longer what the run wrote, and is not brought here.",
                    then.unwrap_or_default(),
                    bytes.len()
                ),
            ));
        }
        super::remote::keep_output(written, path, &bytes).await
    }
}

/// Refuses a file that is here under another name than was asked for, differing in capitals alone: the host tells the two
/// apart, and this computer does not.
async fn same_name(directory: &Path, path: &Path, relative: &str) -> Result<(), CoreError> {
    let written = directory.join(super::isolation::OUTPUT);
    let (Ok(root), Ok(real)) = (
        tokio::fs::canonicalize(written).await,
        tokio::fs::canonicalize(path).await,
    ) else {
        return Ok(());
    };
    let here = real.strip_prefix(&root).map(super::snapshot::written);
    let Some(here) = here
        .ok()
        .filter(|here| here.as_str() != relative && here.to_lowercase() == relative.to_lowercase())
    else {
        return Ok(());
    };
    let (named, _) = not_here(directory, &[]).await;
    if named.iter().any(|file| text(file, "path") == relative) {
        return Err(CoreError::new(
            409,
            format!(
                "The run wrote both {relative} and {here}. This computer takes them for one name and has only {here}; get the other from where the run ran."
            ),
        ));
    }
    Err(CoreError::new(
        404,
        format!("The run wrote no file called {relative}. There is {here}."),
    ))
}

/// The files a run's evidence names that are not among those `here`, and whether it wrote more than those and these.
pub(super) async fn not_here(directory: &Path, here: &[Value]) -> (Vec<Value>, bool) {
    let evidence = super::read_record(&directory.join(super::evidence::EVIDENCE)).await;
    let evidence = evidence.ok().flatten().unwrap_or(Value::Null);
    let written = &evidence["outputs"]["written"];
    // Before a run's files were named, those it had left in its working folder were.
    let earlier = evidence["observed"]["afterRun"]["written"].as_array();
    let named: Vec<Value> = match written["files"].as_array() {
        Some(files) => files
            .iter()
            .filter(|file| file["path"].is_string())
            .cloned()
            .collect(),
        None => earlier
            .into_iter()
            .flatten()
            .map(|path| json!({ "path": path }))
            .collect(),
    };
    let known: std::collections::HashSet<&str> =
        here.iter().map(|file| text(file, "path")).collect();
    let names = named.len();
    let away = named
        .into_iter()
        .filter(|file| !known.contains(text(file, "path")))
        .map(|mut file| {
            file["here"] = json!(false);
            file
        })
        .collect();
    let all = names + written["more"].as_u64().unwrap_or(0) as usize;
    let away: Vec<Value> = away;
    let more = all > here.len() + away.len();
    (away, more)
}

/// Every file under a run's output folder, by its path from that folder, with its size. Links are listed, not followed.
async fn list_written(root: &Path, most: usize, files: &mut Vec<Value>) -> Result<(), CoreError> {
    let mut pending = vec![root.to_path_buf()];
    while let Some(folder) = pending.pop() {
        let mut reading = tokio::fs::read_dir(&folder).await?;
        while let Some(entry) = reading.next_entry().await? {
            let kind = entry.file_type().await?;
            let path = entry.path();
            let relative = super::snapshot::written(path.strip_prefix(root).unwrap_or(&path));
            if kind.is_dir() {
                pending.push(path);
            } else {
                let size = entry.metadata().await.map(|info| info.len()).unwrap_or(0);
                files.push(json!({ "path": relative, "size": size, "link": kind.is_symlink() }));
            }
            if files.len() > most {
                return Ok(());
            }
        }
    }
    files.sort_by(|left, right| text(left, "path").cmp(text(right, "path")));
    Ok(())
}

/// A folder's entries, folders first, without the records and git's folder.
async fn read_folder_entries(target: &Path, relative: &str) -> Result<Value, CoreError> {
    let mut entries = Vec::new();
    let mut reading = tokio::fs::read_dir(target).await?;
    while let Some(entry) = reading.next_entry().await? {
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = if relative == "." {
            name.clone()
        } else {
            format!("{relative}/{name}")
        };
        if is_bookkeeping(&path) {
            continue;
        }
        let kind = if entry.file_type().await?.is_dir() {
            "directory"
        } else {
            "file"
        };
        entries.push(json!({ "name": name, "path": path, "kind": kind }));
    }
    entries.sort_by_key(|entry| {
        (
            text(entry, "kind") != "directory",
            text(entry, "name").to_owned(),
        )
    });
    Ok(json!({ "kind": "directory", "path": relative, "entries": entries }))
}

/// Reads lines from `cursor`, up to `end` if the run was sealed. Never reads the file from its start.
fn read_page(
    path: &Path,
    cursor: u64,
    end: Option<u64>,
    limit: usize,
    only: &str,
    labels: &Value,
    aliases: &Value,
) -> Result<Value, CoreError> {
    let mut file = match super::open_record(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if cursor != 0 {
                return Err(CoreError::new(400, "This position is not in the samples."));
            }
            return Ok(json!({ "items": [], "next": null }));
        }
        Err(error) => return Err(error.into()),
    };
    let end = end.unwrap_or(file.metadata()?.len());
    if cursor > end {
        return Err(CoreError::new(400, "This position is not in the samples."));
    }
    if cursor > 0 {
        file.seek(SeekFrom::Start(cursor - 1))?;
        let mut before = [0];
        file.read_exact(&mut before)?;
        if before[0] != b'\n' {
            return Err(CoreError::new(
                400,
                "This position is not the start of a sample.",
            ));
        }
    }
    let mut reader = BufReader::new(file);
    let mut offset = cursor;
    let mut items = Vec::new();
    let mut line = Vec::new();
    while items.len() < limit && offset < end {
        line.clear();
        let room = (end - offset).min(MAX_SAMPLE_LINE + 1);
        let read = (&mut reader).take(room).read_until(b'\n', &mut line)? as u64;
        if read == 0 || line.last() != Some(&b'\n') {
            // A running run's unfinished line, or a sealed run's last one, which is on record as a problem.
            return Ok(json!({ "items": items, "next": null }));
        }
        let parsed = serde_json::from_slice::<Value>(&line)
            .map_err(|error| format!("It is not JSON: {error}."))
            .and_then(|value| sample_identity(&value).map(|_| value));
        let matches = match (&parsed, only) {
            (_, "all") => true,
            (Ok(value), "errors") => value.get("error").is_some_and(Value::is_object),
            (Ok(value), "disputed") => sample_identity(value)
                .ok()
                .and_then(|identity| labels.get(identity))
                .and_then(|label| {
                    value
                        .get("scorerLabel")
                        .and_then(Value::as_str)
                        .filter(|scored| !scored.trim().is_empty())
                        .map(|scored| !labels_agree(text(label, "label"), scored, aliases))
                })
                .unwrap_or(false),
            _ => false,
        };
        if !matches {
            offset += read;
            continue;
        }
        items.push(match parsed {
            Ok(sample) => json!({ "offset": offset, "sample": sample }),
            Err(problem) => json!({
                "offset": offset,
                "problem": problem,
                "raw": String::from_utf8_lossy(&line[..line.len().min(4096)]),
            }),
        });
        offset += read;
    }
    Ok(json!({ "items": items, "next": (offset < end).then_some(offset) }))
}
