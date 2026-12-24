//! What the interface saves as a file: a figure, a run's output, an export. The web view drops every download of a page
//! whose app does not take it.
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use tauri::webview::DownloadEvent;
use tauri::{Manager, Webview};

/// Where each download that is going is being saved, by its address: macOS does not say it again when one ends.
static SAVING: Mutex<Vec<(String, PathBuf)>> = Mutex::new(Vec::new());

/// A place for a file of this name in `folder`: `chart.png`, or `chart (2).png` beside one that is there.
fn free_place(folder: &Path, name: &Path) -> PathBuf {
    let stem = name.file_stem().unwrap_or_default().to_string_lossy();
    let ending = name
        .extension()
        .map(|ending| format!(".{}", ending.to_string_lossy()))
        .unwrap_or_default();
    std::iter::once(folder.join(name))
        .chain((2..).map(|number| folder.join(format!("{stem} ({number}){ending}"))))
        .find(|place| !place.exists())
        .unwrap_or_else(|| folder.join(name))
}

/// The script that tells the interface how a download ended; JSON, so nothing in a name can become code.
fn ended_script(place: &Path, saved: bool) -> String {
    let name = place.file_name().unwrap_or_default().to_string_lossy();
    let payload = serde_json::json!({ "name": name, "saved": saved });
    format!("window.__workbenchDownloaded({payload})")
}

/// Saves a download in the Downloads folder, never over another file, and tells the interface when it is there.
pub fn handle(webview: &Webview, event: DownloadEvent<'_>) -> bool {
    let mut saving = SAVING.lock().unwrap_or_else(PoisonError::into_inner);
    match event {
        DownloadEvent::Requested { url, destination } => {
            // The web view proposes the name the interface gave; only that is taken from it.
            let Some(name) = destination.file_name().map(PathBuf::from) else {
                return false;
            };
            let Ok(folder) = webview.path().download_dir() else {
                return false;
            };
            *destination = free_place(&folder, &name);
            saving.push((url.to_string(), destination.clone()));
        }
        DownloadEvent::Finished { url, success, .. } => {
            let address = url.to_string();
            if let Some(at) = saving.iter().position(|(going, _)| *going == address) {
                let (_, place) = saving.remove(at);
                let _ = webview.eval(ended_script(&place, success));
            }
        }
        _ => {}
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_never_takes_the_place_of_a_file_that_is_there() {
        let folder =
            std::env::temp_dir().join(format!("workbench-downloads-{}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("a temporary folder");
        let place = |name: &str| {
            let place = free_place(&folder, Path::new(name));
            std::fs::write(&place, "").expect("a file");
            place.file_name().unwrap().to_string_lossy().into_owned()
        };
        let names = ["chart.png", "chart.png", "chart.png", "notes", "notes"].map(place);
        std::fs::remove_dir_all(&folder).expect("the folder goes");
        assert_eq!(
            names,
            [
                "chart.png",
                "chart (2).png",
                "chart (3).png",
                "notes",
                "notes (2)"
            ]
        );
    }

    #[test]
    fn a_files_name_cannot_become_code() {
        let script = ended_script(Path::new("/tmp/\");alert(1);(\".png"), true);
        assert_eq!(
            script,
            r#"window.__workbenchDownloaded({"name":"\");alert(1);(\".png","saved":true})"#
        );
    }
}
