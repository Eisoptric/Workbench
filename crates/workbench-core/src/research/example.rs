//! The example study: a small finished study to look around in before one has any of one's own. `scripts/example-study.mjs`
//! made its evidence from real runs of the programs that come with it, so everything the app says of it is true of it.
use std::path::Path;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use workbench_domain::research::sha256_hex;

use super::pretty;
use crate::records::text;
use crate::{CoreError, Kernel};

const STUDY: &str = include_str!("example/study.json");
/// What its records say in Traditional Chinese, by each record's path in the study.
const IN_CHINESE: &str = include_str!("example/study.zh-Hant.json");
/// The study's own folder: its programs, their questions and what it is about.
const FILES: [(&str, &str); 5] = [
    ("README.md", include_str!("example/project/README.md")),
    ("names.py", include_str!("example/project/names.py")),
    ("figure.py", include_str!("example/project/figure.py")),
    (
        "data/questions.jsonl",
        include_str!("example/project/data/questions.jsonl"),
    ),
    (
        "data/easy.jsonl",
        include_str!("example/project/data/easy.jsonl"),
    ),
];
/// What it is about, for those who read Traditional Chinese.
const ABOUT_IN_CHINESE: &str = include_str!("example/project/README.zh-Hant.md");
/// The study while it is being imported.
const ARRIVING: &str = "example-study.json";

/// The study with its records in the reader's language.
fn study(language: &str) -> Result<Value, CoreError> {
    let read = |text: &str| -> Result<Value, CoreError> {
        serde_json::from_str(text).map_err(|error| CoreError::new(500, error.to_string()))
    };
    let mut study = read(STUDY)?;
    if language != "zh-Hant" {
        return Ok(study);
    }
    let words = read(IN_CHINESE)?;
    for file in study["files"].as_array_mut().into_iter().flatten() {
        let Some(said) = words.get(text(file, "path")).and_then(Value::as_object) else {
            continue;
        };
        let bytes = STANDARD
            .decode(text(file, "data"))
            .map_err(|error| CoreError::new(500, error.to_string()))?;
        let mut record: Value = serde_json::from_slice(&bytes)
            .map_err(|error| CoreError::new(500, error.to_string()))?;
        for (field, words) in said {
            record[field] = words.clone();
        }
        let bytes = pretty(&record)?;
        file["size"] = json!(bytes.len());
        file["sha256"] = json!(sha256_hex(&bytes));
        file["data"] = json!(STANDARD.encode(&bytes));
    }
    Ok(study)
}

impl Kernel {
    /// Opens the example study as a project of its own, in the app's data folder. The one that was opened before is opened
    /// again, with whatever has been done in it; after it was removed from the app, a new one is made beside it.
    pub async fn open_example_study(&self, language: &str) -> Result<Value, CoreError> {
        let mut number = 1;
        let folder = loop {
            let name = if number == 1 {
                "example-study".to_owned()
            } else {
                format!("example-study-{number}")
            };
            let folder = self.store.root().join(name);
            if !tokio::fs::try_exists(&folder).await? {
                break folder;
            }
            if let Some(project) = self.project_at(&folder).await {
                return self.create_project(&json!({ "path": project })).await;
            }
            number += 1;
        };
        let chinese = language == "zh-Hant";
        for (path, content) in FILES {
            let content = if chinese && path == "README.md" {
                ABOUT_IN_CHINESE
            } else {
                content
            };
            let file = folder.join(path);
            if let Some(parent) = file.parent() {
                tokio::fs::create_dir_all(parent).await?;
            }
            tokio::fs::write(file, content).await?;
        }
        let name = if chinese {
            "範例研究"
        } else {
            "Example study"
        };
        let project = self
            .create_project(
                &json!({ "path": folder.to_string_lossy(), "name": name, "grant": true }),
            )
            .await?;
        let id = text(&project, "id");
        let arriving = folder.join(ARRIVING);
        tokio::fs::write(&arriving, study(language)?.to_string()).await?;
        let imported = self
            .research_bundle_import(id, &json!({ "path": ARRIVING }), false)
            .await;
        let _ = tokio::fs::remove_file(&arriving).await;
        if let Err(error) = imported {
            // Half a study is worth nothing: the next try starts over.
            let _ = self.delete_example(id, &folder).await;
            return Err(error);
        }
        Ok(project)
    }

    /// The path of the project in this folder, as the app has it.
    async fn project_at(&self, folder: &Path) -> Option<String> {
        let real = tokio::fs::canonicalize(folder).await.ok()?;
        self.store.read(|state| {
            let mut paths = state.projects.iter().map(|project| text(project, "path"));
            let there = paths.find(|path| [real.as_path(), folder].contains(&Path::new(path)));
            there.map(str::to_owned)
        })
    }

    /// Takes away an example study that could not be made.
    async fn delete_example(&self, project: &str, folder: &Path) -> Result<(), CoreError> {
        let project = project.to_owned();
        self.store
            .update(|state| state.projects.retain(|item| text(item, "id") != project))
            .await?;
        tokio::fs::remove_dir_all(folder).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_study_is_the_same_in_both_languages_but_for_its_words() {
        let paths = |study: &Value| -> Vec<String> {
            let files = study["files"].as_array().expect("its files");
            files
                .iter()
                .map(|file| text(file, "path").to_owned())
                .collect()
        };
        let (english, chinese) = (study("en").unwrap(), study("zh-Hant").unwrap());
        assert_eq!(paths(&english), paths(&chinese));
        let changed = english["files"]
            .as_array()
            .unwrap()
            .iter()
            .zip(chinese["files"].as_array().unwrap());
        let changed: Vec<&str> = changed
            .filter(|(left, right)| left != right)
            .map(|(left, _)| text(left, "path"))
            .collect();
        let words: Value = serde_json::from_str(IN_CHINESE).unwrap();
        assert_eq!(
            changed.len(),
            words.as_object().unwrap().len(),
            "{changed:?}"
        );
        assert!(
            changed
                .iter()
                .all(|path| !path.starts_with("runs/") && !path.starts_with("versions/"))
        );
    }

    #[test]
    fn its_programs_are_those_its_versions_were_frozen_with() {
        let study = study("en").unwrap();
        let version = study["files"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|file| text(file, "path").starts_with("versions/"))
            .map(|file| STANDARD.decode(text(file, "data")).unwrap())
            .map(|bytes| serde_json::from_slice::<Value>(&bytes).unwrap());
        for version in version {
            for input in version["inputs"].as_array().unwrap() {
                let path = text(input, "path");
                if let Some((_, content)) = FILES.iter().find(|(name, _)| *name == path) {
                    assert_eq!(
                        text(input, "sha256"),
                        sha256_hex(content.as_bytes()),
                        "{path}: make the study again"
                    );
                }
            }
        }
    }
}
