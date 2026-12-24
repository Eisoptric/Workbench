//! System notifications from the interface: an agent finished, failed, or needs an approval; an experiment run or a queue
//! ended.
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    title: Option<String>,
    body: Option<String>,
    silent: Option<bool>,
    agent_id: Option<String>,
    thread_id: Option<String>,
    project_id: Option<String>,
    experiment_id: Option<String>,
}

/// The script that tells the interface what to open: a chat, or an experiment of a project. It is JSON, so nothing in an
/// id can become code.
fn open_thread_script(options: &Options) -> Option<String> {
    if options.thread_id.is_none() && options.project_id.is_none() {
        return None;
    }
    let payload = serde_json::json!({
        "agentId": options.agent_id,
        "threadId": options.thread_id,
        "projectId": options.project_id,
        "experimentId": options.experiment_id,
    });
    Some(format!("window.__workbenchOpenThread({payload})"))
}

/// What a click does: brings the window forward and opens what the notification is about.
fn clicked(app: &AppHandle, options: &Options) {
    let handle = app.clone();
    let script = open_thread_script(options);
    let _ = app.run_on_main_thread(move || {
        crate::show_main_window(&handle);
        if let (Some(window), Some(script)) =
            (handle.get_webview_window(crate::MAIN_WINDOW), script)
        {
            let _ = window.eval(script);
        }
    });
}

/// Whether the system shows the app's notifications.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Access {
    Allowed,
    Refused,
    /// macOS has not asked the person yet.
    Unasked,
}

/// Whether macOS shows the app's notifications. With `ask` it asks the person the first time, and this waits for the answer.
#[cfg(target_os = "macos")]
pub async fn access(ask: bool) -> Access {
    use mac_usernotifications::{
        AuthorizationStatus, NotificationSettingStatus, get_notification_settings, request_auth,
    };
    // Outside an app bundle, as under `tauri dev`, macOS has nobody to allow it to, and asking ends the program.
    if !std::env::current_exe().is_ok_and(|program| in_a_bundle(&program)) {
        return Access::Refused;
    }
    if ask {
        // Says no at once when the person has said so before.
        let _ = request_auth().await;
    }
    match get_notification_settings().await {
        Ok(settings) => match settings.authorization_status {
            AuthorizationStatus::NotDetermined => Access::Unasked,
            AuthorizationStatus::Denied => Access::Refused,
            _ if settings.alert_enabled == NotificationSettingStatus::Disabled => Access::Refused,
            _ => Access::Allowed,
        },
        Err(_) => Access::Refused,
    }
}

/// Whether a program is the one of an app bundle.
#[cfg(target_os = "macos")]
fn in_a_bundle(program: &std::path::Path) -> bool {
    program
        .parent()
        .is_some_and(|folder| folder.ends_with("Contents/MacOS"))
}

/// Other systems show them without being asked.
#[cfg(not(target_os = "macos"))]
pub async fn access(_ask: bool) -> Access {
    Access::Allowed
}

/// Shows it without holding up the app, which goes on while this waits for the click.
pub fn show(app: AppHandle, options: Options) {
    tauri::async_runtime::spawn(async move {
        if let Err(error) = deliver(&app, &options).await {
            eprintln!("Could not show a notification: {error}");
        }
    });
}

/// How long a notification can be clicked; after that it is taken away.
#[cfg(target_os = "macos")]
const CLICKABLE: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

#[cfg(target_os = "macos")]
async fn deliver(app: &AppHandle, options: &Options) -> Result<(), String> {
    if access(true).await != Access::Allowed {
        return Err("macOS does not show the app's notifications.".to_owned());
    }
    // With a time limit the click is heard from macOS. Without one, the crate also looks every half second whether the
    // notification is gone, which it is once clicked, and may take the click for a dismissal.
    let mut notification = mac_usernotifications::Notification::new()
        .title(options.title.as_deref().unwrap_or("Workbench"))
        .message(options.body.as_deref().unwrap_or(""))
        .timeout(CLICKABLE);
    if options.silent != Some(true) {
        notification = notification.default_sound();
    }
    let shown = notification
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let response = shown.response().await.map_err(|error| error.to_string())?;
    if response.is_default_action() {
        clicked(app, options);
    }
    Ok(())
}

#[cfg(windows)]
async fn deliver(app: &AppHandle, options: &Options) -> Result<(), String> {
    use tauri_winrt_notification::{Sound, Toast};
    let handle = app.clone();
    let chosen = options.clone();
    Toast::new(&app.config().identifier)
        .title(options.title.as_deref().unwrap_or("Workbench"))
        .text1(options.body.as_deref().unwrap_or(""))
        .sound(if options.silent == Some(true) {
            None
        } else {
            Some(Sound::Default)
        })
        .on_activated(move |_| {
            clicked(&handle, &chosen);
            Ok(())
        })
        .show()
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// The app ships for macOS and Windows; other builds have no notifications yet.
#[cfg(not(any(target_os = "macos", windows)))]
async fn deliver(_app: &AppHandle, _options: &Options) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn only_a_bundled_program_asks_for_notifications() {
        use std::path::Path;
        assert!(in_a_bundle(Path::new(
            "/Applications/Eisoptric Workbench.app/Contents/MacOS/workbench-desktop"
        )));
        assert!(!in_a_bundle(Path::new(
            "/code/target/debug/workbench-desktop"
        )));
        // This very test would end if it asked.
        let answer = tauri::async_runtime::block_on(access(true));
        assert_eq!(answer, Access::Refused);
        assert_eq!(serde_json::json!(answer), "refused");
    }

    #[test]
    fn a_chat_id_cannot_become_code() {
        let options = Options {
            thread_id: Some("\");alert(1);(\"".to_owned()),
            ..Options::default()
        };
        let script = open_thread_script(&options).expect("a thread id gives a script");
        assert_eq!(
            script,
            r#"window.__workbenchOpenThread({"agentId":null,"experimentId":null,"projectId":null,"threadId":"\");alert(1);(\""})"#
        );
        assert_eq!(open_thread_script(&Options::default()), None);
    }

    #[test]
    fn a_runs_end_opens_its_experiment() {
        // As the interface sends it.
        let options: Options = serde_json::from_str(
            r#"{ "title": "An experiment run completed", "body": "Probe v3", "projectId": "proj_1", "experimentId": "experiment_1" }"#,
        )
        .expect("the interface's options are read");
        assert_eq!(
            open_thread_script(&options).expect("a project gives a script"),
            r#"window.__workbenchOpenThread({"agentId":null,"experimentId":"experiment_1","projectId":"proj_1","threadId":null})"#
        );
    }
}
