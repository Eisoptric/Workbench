//! System notifications from the interface: an agent finished, failed, or needs an approval; an experiment run or a queue
//! ended.
use serde::Deserialize;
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

/// Shows it from its own thread: waiting for the click blocks there, not the app.
pub fn show(app: AppHandle, options: Options) {
    std::thread::spawn(move || {
        if let Err(error) = deliver(&app, &options) {
            eprintln!("Could not show a notification: {error}");
        }
    });
}

#[cfg(target_os = "macos")]
fn deliver(app: &AppHandle, options: &Options) -> Result<(), Box<dyn std::error::Error>> {
    use mac_notification_sys::{Notification, NotificationResponse, set_application};
    // Already set after the first notification; the library only allows it once.
    let _ = set_application(&app.config().identifier);
    let title = options.title.as_deref().unwrap_or("Workbench");
    let body = options.body.as_deref().unwrap_or("");
    let mut notification = Notification::new();
    notification.title(title).message(body).wait_for_click(true);
    if options.silent != Some(true) {
        notification.default_sound();
    }
    if matches!(notification.send()?, NotificationResponse::Click) {
        clicked(app, options);
    }
    Ok(())
}

#[cfg(windows)]
fn deliver(app: &AppHandle, options: &Options) -> Result<(), Box<dyn std::error::Error>> {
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
        .show()?;
    Ok(())
}

/// The app ships for macOS and Windows; other builds have no notifications yet.
#[cfg(not(any(target_os = "macos", windows)))]
fn deliver(_app: &AppHandle, _options: &Options) -> Result<(), Box<dyn std::error::Error>> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
