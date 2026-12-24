//! A local MCP server run over stdio through the official `rmcp` client SDK.
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rmcp::ServiceExt;
use rmcp::service::{RoleClient, RunningService};
use rmcp::transport::TokioChildProcess;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::task::JoinHandle;
use workbench_tools::shell::Invocation;

use super::{HANDSHAKE, LocalCommand, McpError, locked};

/// Bytes of a server's stderr that are kept.
const STDERR_LIMIT: usize = 4000;
/// Of the runtime's own variables, the only ones a local server gets, so API keys in its environment never reach it.
#[cfg(unix)]
const INHERITED: [&str; 6] = ["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"];
#[cfg(windows)]
const INHERITED: [&str; 13] = [
    "APPDATA",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "PATH",
    "PROCESSOR_ARCHITECTURE",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "USERNAME",
    "USERPROFILE",
    "PROGRAMFILES",
    "COMSPEC",
];

pub(crate) async fn connect_local(
    command: &LocalCommand,
) -> Result<(RunningService<RoleClient, ()>, JoinHandle<()>), McpError> {
    tokio::fs::create_dir_all(&command.cwd)
        .await
        .map_err(|error| McpError::failed(error.to_string()))?;
    let failed = |reason: &str, stderr: &str| {
        let detail: String = stderr
            .trim()
            .lines()
            .rev()
            .take(6)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        let more = if detail.is_empty() {
            String::new()
        } else {
            format!("\n{detail}")
        };
        McpError::failed(format!(
            "Could not start {}: {reason}{more}",
            command.program
        ))
    };
    // The sandbox is resolved immediately before every spawn. Failure never falls back to running repository bytes as the user.
    let invocation = crate::research::required_sandboxed_invocation(
        &command.data_root,
        Invocation {
            file: command.program.clone(),
            args: command.args.clone(),
            verbatim: false,
        },
        &command.cwd,
        &command.readable,
    )
    .map_err(|reason| failed(&format!("its required sandbox is unavailable ({reason})"), ""))?;
    let mut prepared = Command::new(&invocation.file);
    #[cfg(windows)]
    if invocation.verbatim {
        for argument in &invocation.args {
            prepared.raw_arg(argument);
        }
    } else {
        prepared.args(&invocation.args);
    }
    #[cfg(not(windows))]
    prepared.args(&invocation.args);
    prepared.env_clear();
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        prepared.creation_flags(CREATE_NO_WINDOW);
    }
    for name in INHERITED {
        if let Some(value) = std::env::var_os(name) {
            prepared.env(name, value);
        }
    }
    prepared.envs(&command.env);
    prepared.current_dir(&command.cwd);
    let (transport, stderr) = TokioChildProcess::builder(prepared)
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| failed(&error.to_string(), ""))?;
    let kept = Arc::new(Mutex::new(Vec::new()));
    let written = Arc::clone(&kept);
    let errors = tokio::spawn(async move {
        let Some(mut stderr) = stderr else { return };
        let mut chunk = [0_u8; 1024];
        while let Ok(read) = stderr.read(&mut chunk).await {
            if read == 0 {
                break;
            }
            let mut bytes = locked(&written);
            bytes.extend_from_slice(&chunk[..read]);
            let extra = bytes.len().saturating_sub(STDERR_LIMIT);
            bytes.drain(..extra);
        }
    });
    match tokio::time::timeout(HANDSHAKE * 4, ().serve(transport)).await {
        Ok(Ok(service)) => Ok((service, errors)),
        Ok(Err(error)) => {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let stderr = String::from_utf8_lossy(&locked(&kept)).into_owned();
            Err(failed(&error.to_string(), &stderr))
        }
        Err(_) => {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let stderr = String::from_utf8_lossy(&locked(&kept)).into_owned();
            Err(failed("it did not finish the handshake in time", &stderr))
        }
    }
}
