//! The cases in `contract/cases`, recorded from the TypeScript runtime before it was removed.
use std::ffi::OsString;
use std::path::PathBuf;

use serde_json::{Map, Value, json};
use workbench_tools::public_address::{is_private_host, parse_public_address};
use workbench_tools::sandbox::{
    Platform, SandboxMode, SandboxSettings, sandbox_hint, seatbelt_profile,
};
use workbench_tools::shell::{Env, command_env, shell_invocation};
use workbench_tools::{TEXT_LIMIT, clip};

fn platform_of(value: &Value) -> Platform {
    match value.as_str().expect("a platform") {
        "darwin" => Platform::Mac,
        "win32" => Platform::Windows,
        _ => Platform::Linux,
    }
}

fn env_of(value: &Value) -> Env {
    value
        .as_object()
        .expect("an environment")
        .iter()
        .map(|(key, value)| {
            (
                OsString::from(key),
                OsString::from(value.as_str().expect("a variable")),
            )
        })
        .collect()
}

/// An answer the way the cases write it: `{ ok }` or `{ error }`.
fn answer<T: serde::Serialize>(result: Result<T, String>) -> Value {
    match result {
        Ok(value) => json!({ "ok": value }),
        Err(message) => json!({ "error": message }),
    }
}

fn mode_of(value: &Value) -> SandboxMode {
    SandboxMode::from_value(Some(value)).expect("a mode")
}

#[test]
fn answers_the_tool_cases() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../contract/cases/tools.json"))
            .expect("the cases are JSON");
    let mut answered = 0;
    for case in &cases {
        match case["check"].as_str().expect("every case names its check") {
            "pageText" => {
                let (title, text) =
                    workbench_tools::web::page_text(case["html"].as_str().expect("a page"));
                assert_eq!(
                    json!({ "title": title, "text": text }),
                    case["expect"],
                    "{case}"
                );
            }
            "isPrivateHost" => assert_eq!(
                is_private_host(case["host"].as_str().expect("a host")),
                case["expect"] == true,
                "{case}"
            ),
            "publicAddress" => assert_eq!(
                answer(
                    parse_public_address(case["url"].as_str().expect("a url"))
                        .map(|url| url.to_string())
                ),
                case["expect"],
                "{case}"
            ),
            "clip" => {
                let piece = case["text"].as_str().expect("text");
                let times = usize::try_from(case["times"].as_u64().expect("a count"))
                    .expect("a small count");
                let whole = piece.repeat(times);
                let clipped = clip(&whole);
                let kept = workbench_domain::js::prefix(&clipped, TEXT_LIMIT);
                assert!(whole.starts_with(kept), "{case}");
                assert_eq!(&clipped[kept.len()..], case["rest"], "{case}");
            }
            "seatbelt" => {
                let writable: Vec<String> =
                    serde_json::from_value(case["writable"].clone()).expect("folders");
                assert_eq!(
                    seatbelt_profile(mode_of(&case["mode"]), &writable, case["network"] == true),
                    case["expect"],
                    "{case}"
                );
            }
            "sandboxHint" => {
                let settings = SandboxSettings {
                    mode: mode_of(&case["mode"]),
                    network: case["network"] == true,
                };
                assert_eq!(
                    json!(sandbox_hint(
                        case["stderr"].as_str().expect("text"),
                        settings
                    )),
                    case["expect"],
                    "{case}"
                );
            }
            "shell" => {
                let invocation = shell_invocation(
                    case["command"].as_str().expect("a command"),
                    case["posix"].as_str().expect("a shell"),
                    platform_of(&case["platform"]),
                    &env_of(&case["env"]),
                );
                assert_eq!(
                    json!({
                        "file": invocation.file,
                        "args": invocation.args,
                        "windowsVerbatimArguments": invocation.verbatim,
                    }),
                    case["expect"],
                    "{case}"
                );
            }
            "commandEnv" => {
                let chosen: Map<String, Value> =
                    command_env(platform_of(&case["platform"]), &env_of(&case["env"]))
                        .into_iter()
                        .map(|(key, value)| {
                            (
                                key.to_string_lossy().into_owned(),
                                json!(value.to_string_lossy()),
                            )
                        })
                        .collect();
                let expected = case["expect"].as_object().expect("an environment");
                assert_eq!(chosen.len(), expected.len(), "{case}");
                assert!(
                    chosen
                        .iter()
                        .all(|(key, value)| expected.get(key) == Some(value)),
                    "{case}"
                );
            }
            "sandboxMode" => {
                let named = SandboxMode::from_value(Some(&case["value"]));
                assert_eq!(json!(named), case["expect"], "{case}");
            }
            _ => continue,
        }
        answered += 1;
    }
    assert!(answered > 150);
}

#[test]
fn a_long_path_spelling_becomes_the_plain_one_and_nothing_else_changes() {
    let plain = |text: &str| {
        workbench_tools::plain_path(PathBuf::from(text))
            .to_string_lossy()
            .into_owned()
    };
    assert_eq!(
        plain(r"\\?\C:\Users\someone\study"),
        r"C:\Users\someone\study"
    );
    assert_eq!(
        plain(r"\\?\UNC\server\share\study"),
        r"\\server\share\study"
    );
    assert_eq!(plain(r"\\?\Volume{1234}\study"), r"\\?\Volume{1234}\study");
    assert_eq!(plain(r"C:\Users\someone"), r"C:\Users\someone");
    assert_eq!(plain("/home/someone/study"), "/home/someone/study");
}
