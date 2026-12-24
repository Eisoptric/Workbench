//! Downloading a program the app does not ship, on the network log like every request the runtime sends: a dropped
//! connection is taken up from the bytes that are here, and what arrived stays for the next try.
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::AsyncWriteExt;
use workbench_programs::Progress;
use workbench_telemetry::network::{SendNoted, client_builder};

use crate::locked;

/// How many times a download is tried before it is left to the person to press Download again.
const ATTEMPTS: u32 = 5;
/// A connection that sends nothing for this long is taken for dropped.
const STALL: Duration = Duration::from_secs(60);

/// Downloads `url` into `archive`, resuming after dropped connections, and shows how far it is in `progress`.
pub(crate) async fn download(
    url: &str,
    expected_size: u64,
    archive: &Path,
    progress: &Arc<Mutex<Progress>>,
    mut interrupted: impl FnMut(&str),
) -> Result<(), String> {
    let client = client_builder()
        .read_timeout(STALL)
        .build()
        .map_err(|error| error.to_string())?;
    let mut last = String::new();
    for attempt in 1..=ATTEMPTS {
        let have = tokio::fs::metadata(archive)
            .await
            .map_or(0, |info| info.len());
        if expected_size > 0 && have >= expected_size {
            return Ok(());
        }
        match rest_of(&client, url, expected_size, archive, progress, have).await {
            Ok(true) => return Ok(()),
            Ok(false) => last = "the connection closed early".to_owned(),
            Err(error) => last = error,
        }
        if attempt < ATTEMPTS {
            interrupted(&last);
            tokio::time::sleep(Duration::from_secs(2 * u64::from(attempt))).await;
        }
    }
    Err(format!(
        "the download kept failing ({last}). What arrived is kept: press Download again to resume."
    ))
}

/// One request for what is not here yet, past the first `have` bytes. Whether the whole file is here after it.
async fn rest_of(
    client: &reqwest::Client,
    url: &str,
    expected_size: u64,
    archive: &Path,
    progress: &Arc<Mutex<Progress>>,
    have: u64,
) -> Result<bool, String> {
    let describe = |error: std::io::Error| error.to_string();
    let mut request = client.get(url);
    if have > 0 {
        request = request.header("range", format!("bytes={have}-"));
    }
    let mut response = request
        .send_noted()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status().as_u16();
    if status == 416 {
        // More is here than the server has: what was kept is of something else.
        let _ = tokio::fs::remove_file(archive).await;
        return Ok(false);
    }
    if !response.status().is_success() {
        return Err(format!("the registry answered {status}"));
    }
    let resuming = have > 0 && status == 206;
    let start = if resuming { have } else { 0 };
    let total = match response.content_length() {
        Some(length) if length > 0 => start + length,
        _ => expected_size,
    };
    {
        let mut shown = locked(progress);
        shown.total = total;
        shown.received = start;
    }
    let mut options = tokio::fs::OpenOptions::new();
    options
        .create(true)
        .write(true)
        .append(resuming)
        .truncate(!resuming);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(archive).await.map_err(describe)?;
    let mut received = start;
    let dropped = loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                file.write_all(&chunk).await.map_err(describe)?;
                received += chunk.len() as u64;
                locked(progress).received = received;
            }
            Ok(None) => break None,
            Err(error) => break Some(error.to_string()),
        }
    };
    file.flush().await.map_err(describe)?;
    match dropped {
        Some(error) => Err(error),
        None => Ok(total == 0 || received >= total),
    }
}
