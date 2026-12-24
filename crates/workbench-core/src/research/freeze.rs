//! Freezing an experiment: what a run would really compute, as a version that never changes.
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;
use workbench_domain::new_id;
use workbench_domain::research::{SCHEMA_VERSION, fingerprint, hex, sha256_hex};
use workbench_domain::skills::workspace::Workspace;
use workbench_domain::time::{iso_time, now_millis};
use workbench_tools::file::inside_workspace;

use super::repositories::{self, left_behind, own_worktrees, repository_at};
use super::{RECORDS, pretty, read_folder, read_record, write_whole};
use crate::records::text;
use crate::worktrees::run_git;
use crate::{CoreError, Kernel};

/// The largest file saved as a copy.
const COPY_LIMIT: u64 = 5 * 1024 * 1024;
/// How much one version saves as copies; files after that are kept by hash.
const COPIES_LIMIT: u64 = 200 * 1024 * 1024;
/// The most files a model folder may hold for its weights to be hashed; a larger folder stays unverified.
const WEIGHT_FILES: usize = 10_000;
/// On a saved copy, that the file can be run.
pub(super) const EXECUTABLE: &str = "executable";
/// The kinds of input an experiment declares, in the order a version lists them.
const INPUT_ROLES: [&str; 4] = ["code", "data", "scorer", "environment"];

/// An input a version cannot be made with.
fn unusable_input(message: impl Into<String>) -> CoreError {
    CoreError::new(422, message)
}

/// The SHA-256 and size of a file, without holding it in memory.
pub(crate) async fn hash_file(path: &Path) -> std::io::Result<(String, u64)> {
    let mut file = tokio::fs::File::open(path).await?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 64 * 1024];
    let mut size = 0;
    loop {
        let read = file.read(&mut buffer).await?;
        if read == 0 {
            return Ok((hex(&hash.finalize()), size));
        }
        hash.update(&buffer[..read]);
        size += read as u64;
    }
}

/// Whether a path, from a project's folder, is the records themselves or git's own.
pub(super) fn is_bookkeeping(relative: &str) -> bool {
    relative == ".git"
        || relative.starts_with(".git/")
        || relative == RECORDS
        || relative.starts_with(&format!("{RECORDS}/"))
}

/// The files at a path from `source`, without following links: itself, or everything under a folder, in order. What
/// programs left behind in a folder is no part of it.
pub(super) async fn files_under(source: &Path, relative: &str) -> std::io::Result<Vec<String>> {
    let mut found = Vec::new();
    let mut waiting = vec![relative.trim_end_matches('/').to_owned()];
    while let Some(next) = waiting.pop() {
        let path = source.join(&next);
        let info = tokio::fs::symlink_metadata(&path).await?;
        if !info.is_dir() {
            found.push(next);
            continue;
        }
        let mut entries = tokio::fs::read_dir(&path).await?;
        while let Some(entry) = entries.next_entry().await? {
            let name = entry.file_name().to_string_lossy().into_owned();
            if left_behind(&name) {
                continue;
            }
            let child = if next == "." {
                name
            } else {
                format!("{next}/{name}")
            };
            if !is_bookkeeping(&child) {
                waiting.push(child);
            }
        }
    }
    found.sort();
    Ok(found)
}

/// How a version writes down a file of its commit that the project no longer has.
fn deleted(path: &str) -> Value {
    json!({ "path": path, "state": "deleted", "sha256": null, "size": null, "saved": false })
}

/// Whether a folder on the way to a path in the project is a link. What is found there is not the project's own file,
/// which is gone, but one of the place the link leads to.
async fn behind_a_link(source: &Path, path: &str) -> bool {
    let mut at = source.to_path_buf();
    let mut folders: Vec<&str> = path.trim_end_matches('/').split('/').collect();
    folders.pop();
    for folder in folders {
        at.push(folder);
        let link = tokio::fs::symlink_metadata(&at)
            .await
            .is_ok_and(|info| info.file_type().is_symlink());
        if link {
            return true;
        }
    }
    false
}

/// How a version's changed files are saved as copies.
struct Copies {
    objects: PathBuf,
    used: u64,
}

impl Copies {
    /// Describes a file that differs from its commit, keeping a copy when it is small enough.
    async fn entry(
        &mut self,
        source: &Path,
        relative: &str,
        state: &str,
    ) -> Result<Value, CoreError> {
        let path = source.join(relative);
        let Ok(info) = tokio::fs::symlink_metadata(&path).await else {
            return Ok(deleted(relative));
        };
        if info.file_type().is_symlink() {
            // A link's target is its content: what it points at may be outside the project.
            let target = tokio::fs::read_link(&path).await?;
            let target = target.to_string_lossy();
            return Ok(json!({
                "path": relative, "state": "link", "sha256": sha256_hex(target.as_bytes()),
                "size": target.len(), "saved": false,
            }));
        }
        if info.is_dir() {
            let relative = relative.trim_end_matches('/');
            // Another repository: git names it, and not its files, which its own commit has. A plain folder has taken the
            // place of a file or a link, and what is in it is listed on its own.
            return Ok(match repository_at(&path).await {
                Some(at) => at.entry(relative),
                None => deleted(relative),
            });
        }
        let size = info.len();
        if size > COPY_LIMIT || self.used + size > COPIES_LIMIT {
            let (sha256, size) = hash_file(&path).await?;
            return Ok(json!({
                "path": relative, "state": state, "sha256": sha256, "size": size, "saved": false,
            }));
        }
        let bytes = tokio::fs::read(&path).await?;
        let sha256 = sha256_hex(&bytes);
        tokio::fs::create_dir_all(&self.objects).await?;
        let object = self.objects.join(&sha256);
        if !tokio::fs::try_exists(&object).await? {
            write_whole(&object, &bytes).await?;
        }
        self.used += bytes.len() as u64;
        let mut entry = json!({
            "path": relative, "state": state, "sha256": sha256, "size": bytes.len(), "saved": true,
        });
        // The copy goes by its content alone, and a command may start the file by its name.
        #[cfg(unix)]
        if std::os::unix::fs::PermissionsExt::mode(&info.permissions()) & 0o111 != 0 {
            entry[EXECUTABLE] = json!(true);
        }
        Ok(entry)
    }
}

/// The paths in `git status` output that are inside this folder, each with its state.
pub(super) fn parse_status(output: &str, prefix: &str) -> Vec<(String, &'static str)> {
    let mut found = Vec::new();
    let mut parts = output.split('\0').filter(|part| !part.is_empty());
    while let Some(part) = parts.next() {
        let (kind, path) = match part.as_bytes().first() {
            Some(b'?') => ("untracked", part.get(2..)),
            Some(b'1') => ("modified", part.splitn(9, ' ').nth(8)),
            Some(b'2') => {
                // A rename: the original follows it, and is gone from where it was.
                if let Some(original) = parts.next() {
                    found.push((original.to_owned(), "modified"));
                }
                ("modified", part.splitn(10, ' ').nth(9))
            }
            Some(b'u') => ("modified", part.splitn(11, ' ').nth(10)),
            _ => continue,
        };
        if let Some(path) = path {
            found.push((path.to_owned(), kind));
        }
    }
    found
        .into_iter()
        .filter_map(|(path, kind)| {
            path.strip_prefix(prefix)
                .map(|relative| (relative.to_owned(), kind))
        })
        .collect()
}

/// The fields of a version's record that are about the record, not about what was frozen.
const VERSION_FIELDS: [&str; 11] = [
    "schemaVersion",
    "id",
    "revision",
    "experimentId",
    "number",
    "fingerprint",
    "createdAt",
    "updatedAt",
    "archived",
    "imported",
    SEED_OF,
];
/// On a version made to run another one with a seed of its own: the version it was made from. The experiment has not moved
/// on to it, so it is not the experiment's newest.
pub(super) const SEED_OF: &str = "seedOf";

/// Whether the project still is what a version froze: whether freezing it now gives the same content. What older versions
/// recorded in another way is no difference: they did not say which copies can be run, listed what programs had left in a
/// declared folder, and before that knew less of their models.
pub(super) fn is_as_frozen(version: &Value, content: &Value) -> bool {
    let mut plain = content.clone();
    for file in plain["changedFiles"].as_array_mut().into_iter().flatten() {
        if let Some(fields) = file.as_object_mut() {
            fields.remove(EXECUTABLE);
        }
    }
    let forms: Vec<String> = [content, &plain]
        .iter()
        .flat_map(|content| {
            [
                fingerprint(content),
                fingerprint(&before_model_identity(content)),
            ]
        })
        .collect();
    if forms
        .iter()
        .any(|form| form == text(version, "fingerprint"))
    {
        return true;
    }
    let left = |input: &Value| left_behind(text(input, "path"));
    if !version["inputs"]
        .as_array()
        .is_some_and(|inputs| inputs.iter().any(left))
    {
        return false;
    }
    let mut frozen = version.clone();
    if let Some(fields) = frozen.as_object_mut() {
        fields.retain(|field, _| !VERSION_FIELDS.contains(&field.as_str()));
    }
    if let Some(inputs) = frozen["inputs"].as_array_mut() {
        inputs.retain(|input| !left(input));
    }
    forms.contains(&fingerprint(&frozen))
}

/// A version's content as it was fingerprinted before models had a revision kind and a weights hash, so a version
/// frozen then still starts when nothing it held has changed. Its models are not pinned by those fields.
pub(super) fn before_model_identity(content: &Value) -> Value {
    let mut old = content.clone();
    for model in old["models"].as_array_mut().into_iter().flatten() {
        if let Some(fields) = model.as_object_mut() {
            fields.remove("revisionKind");
            fields.remove("weightsSha256");
            let named = fields
                .get("weightsRevision")
                .and_then(Value::as_str)
                .is_some_and(|revision| !revision.is_empty());
            fields.insert("floating".to_owned(), json!(!named));
        }
    }
    old
}

/// Saves frozen content as an experiment's next version, given the ones it has.
async fn save_version(
    folder: &Path,
    experiment: &str,
    own: &[Value],
    content: Value,
    seed_of: Option<&str>,
) -> Result<Value, CoreError> {
    let number = own
        .iter()
        .filter_map(|version| version.get("number").and_then(Value::as_u64))
        .max()
        .unwrap_or(0)
        + 1;
    let now = iso_time(now_millis());
    let id = new_id("version")?;
    let mut version = json!({
        "schemaVersion": SCHEMA_VERSION,
        "id": id,
        "revision": 1,
        "experimentId": experiment,
        "number": number,
        "fingerprint": fingerprint(&content),
        "createdAt": now,
        "updatedAt": now,
    });
    if let (Some(fields), Value::Object(frozen)) = (version.as_object_mut(), content) {
        fields.extend(frozen);
    }
    if let Some(origin) = seed_of {
        version[SEED_OF] = json!(origin);
    }
    tokio::fs::create_dir_all(folder).await?;
    write_whole(&folder.join(format!("{id}.json")), &pretty(&version)?).await?;
    Ok(version)
}

impl Kernel {
    /// Where a request's code is: the project's folder, or the worktree of a chat in that project.
    pub(crate) fn research_source(
        &self,
        project: &str,
        thread: Option<&str>,
    ) -> Result<PathBuf, CoreError> {
        let Some(id) = thread else {
            return self.workdir(project);
        };
        let thread = self
            .find_thread(id)
            .ok_or_else(|| CoreError::new(404, "No such chat"))?;
        if text(&thread, "projectId") != project {
            return Err(CoreError::new(403, "This chat belongs to another project"));
        }
        self.workdir_for(Some(&thread))?
            .ok_or_else(|| CoreError::new(404, "This chat has no folder"))
    }

    /// The commit, and what differs from it, as a version records them.
    async fn source_state(
        &self,
        source: &Path,
        copies: &mut Copies,
        code_inputs: &[String],
    ) -> Result<(Value, Vec<Value>), CoreError> {
        let mut changed = Vec::new();
        let in_git = run_git(source, &["rev-parse", "--is-inside-work-tree"])
            .await
            .is_ok();
        if !in_git {
            let mut paths = Vec::new();
            for input in code_inputs {
                paths.extend(files_under(source, input).await?);
            }
            paths.sort();
            paths.dedup();
            for path in paths {
                changed.push(copies.entry(source, &path, "untracked").await?);
            }
            return Ok((json!({ "commit": null }), changed));
        }
        let commit = run_git(source, &["rev-parse", "--verify", "-q", "HEAD"])
            .await
            .ok();
        let prefix = run_git(source, &["rev-parse", "--show-prefix"])
            .await
            .unwrap_or_default();
        let status = repositories::status(source).await.ok_or_else(|| {
            CoreError::new(
                409,
                "git could not say what has changed in the project's folder.",
            )
        })?;
        let mut paths = parse_status(&status, &prefix);
        let own = own_worktrees(source).await;
        paths
            .retain(|(path, _)| !is_bookkeeping(path) && !own.contains(path.trim_end_matches('/')));
        paths.sort();
        paths.dedup();
        for (path, state) in paths {
            changed.push(if behind_a_link(source, &path).await {
                deleted(&path)
            } else {
                copies.entry(source, &path, state).await?
            });
        }
        // Git named the submodules that are at another commit. The others may have changes of their own, or never have been
        // fetched.
        for path in repositories::submodules(source).await {
            let folder = source.join(&path);
            if changed.iter().any(|known| known["path"] == path) {
                continue;
            }
            match repository_at(&folder).await {
                Some(at) if at.changed() => changed.push(at.entry(&path)),
                Some(_) => {}
                None if super::snapshot::is_empty(&folder).await => {
                    changed.push(repositories::not_fetched(&path));
                }
                None => {}
            }
        }
        Ok((json!({ "commit": commit }), changed))
    }

    /// Every declared input's size and hash, or which one cannot be used.
    async fn input_hashes(
        source: &Path,
        declared: &Value,
    ) -> Result<(Vec<Value>, Vec<String>), CoreError> {
        let workspace = Workspace::new(source);
        let mut hashes = Vec::new();
        let mut code = Vec::new();
        for role in INPUT_ROLES {
            for path in crate::records::strings(declared, role) {
                let target = inside_workspace(&workspace, &path).await.map_err(|error| {
                    unusable_input(format!("The {role} input {path} cannot be used: {error}"))
                })?;
                let relative = workspace.relative(&target);
                if is_bookkeeping(&relative) {
                    return Err(unusable_input(format!(
                        "The {role} input {path} is inside the app's records or git's own folder."
                    )));
                }
                let files = files_under(source, &relative).await.map_err(|error| {
                    unusable_input(format!("The {role} input {path} cannot be read: {error}"))
                })?;
                for file in files {
                    let (sha256, size) = hash_file(&source.join(&file)).await.map_err(|error| {
                        unusable_input(format!("The {role} input {file} cannot be read: {error}"))
                    })?;
                    hashes.push(
                        json!({ "role": role, "path": file, "sha256": sha256, "size": size }),
                    );
                }
                if role == "code" {
                    code.push(relative);
                }
            }
        }
        Ok((hashes, code))
    }

    /// The hash of a model's weights when its source is a file or folder on this computer: one file's SHA-256, or for
    /// a folder the SHA-256 of each file's path and hash in order. Each file's hash is kept by its size and
    /// modification time, so an unchanged checkpoint is not read again. Nothing for a source that is not a path here.
    /// With `all`, what programs left in the folder counts too, as it did in versions frozen before it was left out.
    async fn local_weights(&self, project: &Path, model_source: &str, all: bool) -> Option<String> {
        if model_source.is_empty() || model_source.contains("://") {
            return None;
        }
        let candidate = Path::new(model_source);
        let path = if candidate.is_absolute() {
            candidate.to_path_buf()
        } else if model_source.starts_with('.')
            || tokio::fs::try_exists(project.join(candidate))
                .await
                .unwrap_or(false)
        {
            project.join(candidate)
        } else {
            return None;
        };
        let info = tokio::fs::metadata(&path).await.ok()?;
        if info.is_file() {
            return self.cached_hash(&path).await;
        }
        let mut files = {
            let root = path.clone();
            tokio::task::spawn_blocking(move || super::snapshot::files_in(&root))
                .await
                .ok()?
        };
        files.retain(|file| all || !left_behind(file));
        if files.is_empty() || files.len() > WEIGHT_FILES {
            return None;
        }
        let mut listing = String::new();
        for file in files {
            let hash = self.cached_hash(&path.join(&file)).await?;
            listing.push_str(&format!("{file}\0{hash}\n"));
        }
        Some(sha256_hex(listing.as_bytes()))
    }

    /// A file's SHA-256, remembered by its size and modification time.
    async fn cached_hash(&self, path: &Path) -> Option<String> {
        let info = tokio::fs::metadata(path).await.ok()?;
        let modified = info.modified().ok()?;
        if let Some((size, time, hash)) = crate::locked(&self.research.weights).get(path)
            && *size == info.len()
            && *time == modified
        {
            return Some(hash.clone());
        }
        let (hash, _) = hash_file(path).await.ok()?;
        crate::locked(&self.research.weights)
            .insert(path.to_path_buf(), (info.len(), modified, hash.clone()));
        Some(hash)
    }

    /// The models of a version the project has moved on from, once everything the version holds only by its hash is found
    /// to be what it was: declared files that are neither in its commit nor saved with it, and local weights. Otherwise
    /// nothing starts, and the answer names what changed. Also the weights that changed here and that the version has
    /// itself, by path and hash: those are checked in the run's own copy.
    pub(super) async fn still_there(
        &self,
        source: &Path,
        version: &Value,
    ) -> Result<(Value, Vec<(String, String)>), CoreError> {
        let mut changed = super::snapshot::changed_since(source, version).await?;
        let mut held = Vec::new();
        for model in version["models"].as_array().into_iter().flatten() {
            let Some(frozen) = model.get("weightsSha256").and_then(Value::as_str) else {
                continue;
            };
            let from = text(model, "source");
            if self.local_weights(source, from, false).await.as_deref() == Some(frozen)
                || self.local_weights(source, from, true).await.as_deref() == Some(frozen)
            {
                continue;
            }
            if !Path::new(from).is_absolute()
                && super::snapshot::holds(source, version, from).await?
            {
                held.push((from.to_owned(), frozen.to_owned()));
            } else {
                changed.push(format!("the weights at {from}"));
            }
        }
        if changed.is_empty() {
            return Ok((version["models"].clone(), held));
        }
        Err(CoreError::new(
            409,
            format!(
                "Version {} cannot run as it was frozen. It keeps only the hash of these, and they changed since: {}. Put them back to run it again. Freeze a new version to run what is there now.",
                version["number"],
                changed.join(", ")
            ),
        ))
    }

    /// An experiment's models as a version names them, each with its source and revision.
    async fn bound_models(
        &self,
        records: &Path,
        source: &Path,
        draft: &Value,
    ) -> Result<Vec<Value>, CoreError> {
        let mut bound = Vec::new();
        for binding in draft
            .get("models")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let id = text(binding, "modelId");
            let model = if workbench_domain::research::is_id(id) {
                read_record(&records.join("models").join(format!("{id}.json")))
                    .await
                    .ok()
                    .flatten()
            } else {
                None
            };
            let model =
                model.ok_or_else(|| unusable_input(format!("The model {id} does not exist.")))?;
            let revision =
                Some(text(&model, "weightsRevision")).filter(|revision| !revision.is_empty());
            let mut entry = json!({
                "modelId": id,
                "role": text(binding, "role"),
                "source": text(&model, "source"),
                "weightsRevision": revision,
                // A name such as `main` can move to other weights: only a full commit or hash pins them.
                "floating": !revision.is_some_and(workbench_domain::research::revision_pins),
                "revisionKind": workbench_domain::research::revision_kind(revision.unwrap_or("")),
            });
            // Weights on this computer are identified by their content, whatever the revision says.
            if let Some(weights) = self
                .local_weights(source, text(&model, "source"), false)
                .await
            {
                entry["weightsSha256"] = json!(weights);
            }
            bound.push(entry);
        }
        Ok(bound)
    }

    /// What a version made from these fields would hold, as things are now. `draft` is an experiment, or a version.
    pub(super) async fn frozen_content(
        &self,
        records: &Path,
        source: &Path,
        draft: &Value,
    ) -> Result<Value, CoreError> {
        let command = text(draft, "command");
        if command.trim().is_empty() {
            return Err(unusable_input(
                "An experiment needs a command before it can be frozen.",
            ));
        }
        let working_folder = match draft.get("cwd").and_then(Value::as_str) {
            Some(cwd) if !cwd.is_empty() => {
                let workspace = Workspace::new(source);
                let target = inside_workspace(&workspace, cwd).await.map_err(|error| {
                    unusable_input(format!("The working folder {cwd} cannot be used: {error}"))
                })?;
                workspace.relative(&target)
            }
            _ => ".".to_owned(),
        };
        let declared = draft
            .get("declaredInputs")
            .or_else(|| draft.get("inputs"))
            .cloned()
            .unwrap_or_else(|| json!({}));
        let (inputs, code) = Self::input_hashes(source, &declared).await?;
        let models = self.bound_models(records, source, draft).await?;
        let mut copies = Copies {
            objects: records.join("objects"),
            used: 0,
        };
        let (git, changed_files) = self.source_state(source, &mut copies, &code).await?;
        let mut content = json!({
            "command": command,
            "cwd": working_folder,
            "seeds": draft.get("seeds").cloned().unwrap_or_else(|| json!([])),
            "envNames": draft.get("envNames").cloned().unwrap_or_else(|| json!([])),
            "evaluation": draft.get("evaluation").cloned().unwrap_or(Value::Null),
            "models": models,
            "git": git,
            "changedFiles": changed_files,
            "inputs": inputs,
            "declaredInputs": declared,
        });
        for key in [
            "questionId",
            "hypothesisId",
            "rebuiltFrom",
            "parentVersionId",
        ] {
            if let Some(value) = draft.get(key).filter(|x| x.is_string()) {
                content[key] = value.clone();
            }
        }
        if let Some(kind) = draft.get("kind") {
            content["kind"] = kind.clone();
        }
        // Only when the experiment says, so a version frozen before there was a choice keeps its fingerprint.
        if let Some(sandbox) = draft.get("sandbox").filter(|sandbox| sandbox.is_object()) {
            content["sandbox"] = sandbox.clone();
        }
        Ok(content)
    }

    /// The version with each of these seeds as its first, made from what the version holds and not from the project, which
    /// may have moved on since. One that was made before is used again.
    pub(super) async fn seed_versions(
        &self,
        project: &str,
        version: &Value,
        seeds: &[u32],
    ) -> Result<Vec<Value>, CoreError> {
        let records = self.records_for_writing(project).await?;
        let lock = self.records_lock(&records);
        let _writing = lock.lock().await;
        let folder = Self::collection_folder(&records, "versions").await?;
        let (versions, _) = read_folder(&folder).await?;
        let mut known: Vec<Value> = versions
            .into_iter()
            .filter(|known| known["experimentId"] == version["experimentId"])
            .collect();
        let mut made = Vec::new();
        for seed in seeds {
            let mut own = version["seeds"].as_array().cloned().unwrap_or_default();
            if own.first() == Some(&json!(seed)) {
                made.push(version.clone());
                continue;
            }
            own.splice(..own.len().min(1), [json!(seed)]);
            let mut content = version.clone();
            if let Some(fields) = content.as_object_mut() {
                fields.retain(|field, _| !VERSION_FIELDS.contains(&field.as_str()));
            }
            content["seeds"] = json!(own);
            content["parentVersionId"] = version["id"].clone();
            let content_id = fingerprint(&content);
            let existing = known.iter().find(|known| {
                known["archived"] != true && text(known, "fingerprint") == content_id
            });
            if let Some(existing) = existing {
                made.push(existing.clone());
                continue;
            }
            let origin = version[SEED_OF].as_str().unwrap_or(text(version, "id"));
            let experiment = text(version, "experimentId");
            let frozen = save_version(&folder, experiment, &known, content, Some(origin)).await?;
            known.push(frozen.clone());
            made.push(frozen);
        }
        self.collection_changed("versions");
        Ok(made)
    }

    /// The version holding an experiment's content now, made if it is new, and whether it was.
    pub async fn research_freeze(
        &self,
        project: &str,
        experiment: &str,
        thread: Option<&str>,
    ) -> Result<(Value, bool), CoreError> {
        let draft = self
            .research_record(project, "experiments", experiment)
            .await?;
        let source = self.research_source(project, thread)?;
        let records = self.records_for_writing(project).await?;
        let content = self.frozen_content(&records, &source, &draft).await?;
        let content_id = fingerprint(&content);

        let lock = self.records_lock(&records);
        let _writing = lock.lock().await;
        let folder = Self::collection_folder(&records, "versions").await?;
        let (versions, _) = read_folder(&folder).await?;
        let own: Vec<&Value> = versions
            .iter()
            .filter(|version| text(version, "experimentId") == experiment)
            .collect();
        if let Some(existing) = own.iter().find(|version| {
            version["archived"] != true && text(version, "fingerprint") == content_id
        }) {
            let mut existing = (*existing).clone();
            if existing[SEED_OF].is_string() {
                // Made for a seed before, it is what the experiment holds now.
                crate::records::remove(&mut existing, SEED_OF);
                let file = folder.join(format!("{}.json", text(&existing, "id")));
                write_whole(&file, &pretty(&existing)?).await?;
                self.research_clear_released(&records).await?;
                self.collection_changed("versions");
            }
            return Ok((existing, false));
        }
        let own: Vec<Value> = own.into_iter().cloned().collect();
        let version = save_version(&folder, experiment, &own, content, None).await?;
        self.research_clear_released(&records).await?;
        self.collection_changed("versions");
        Ok((version, true))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_frozen_before_model_identity_is_read_as_it_was_fingerprinted() {
        let now = json!({ "command": "run", "models": [
            { "modelId": "model_a", "weightsRevision": "main", "floating": true, "revisionKind": "name" },
            { "modelId": "model_b", "weightsRevision": null, "floating": true, "revisionKind": "none", "weightsSha256": "ff" },
        ] });
        let old = before_model_identity(&now);
        assert_eq!(
            old["models"],
            json!([
                { "modelId": "model_a", "weightsRevision": "main", "floating": false },
                { "modelId": "model_b", "weightsRevision": null, "floating": true },
            ])
        );
        assert_eq!(old["command"], "run");
    }

    #[test]
    fn what_older_versions_recorded_in_another_way_is_no_difference() {
        let now = json!({
            "command": "run", "models": [],
            "changedFiles": [{ "path": "run.sh", "sha256": "ab", "saved": true, "executable": true }],
            "inputs": [{ "role": "data", "path": "data/a", "sha256": "cd" }],
        });
        let frozen = |content: &Value| {
            let mut version = content.clone();
            version["fingerprint"] = json!(fingerprint(content));
            version["id"] = json!("version_1");
            version["number"] = json!(1);
            version
        };
        assert!(is_as_frozen(&frozen(&now), &now));
        let mut older = now.clone();
        older["changedFiles"][0] = json!({ "path": "run.sh", "sha256": "ab", "saved": true });
        assert!(is_as_frozen(&frozen(&older), &now));
        older["inputs"] = json!([
            { "role": "data", "path": "data/.DS_Store", "sha256": "ee" },
            { "role": "data", "path": "data/a", "sha256": "cd" },
        ]);
        assert!(is_as_frozen(&frozen(&older), &now));
        older["inputs"][1]["sha256"] = json!("changed");
        assert!(!is_as_frozen(&frozen(&older), &now));
    }
}
