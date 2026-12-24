//! Machines rented on GPUtw for remote runs, with the person's own API key. The key stays in the app's secret store: it
//! goes only to GPUtw's API, in the Authorization header, and is never returned, logged or shown to the assistant.
//! Renting asks the person in every mode (`spends_money`), every machine has GPUtw's own auto-stop timer, and the
//! assistant can look at, stop, delete or connect to only the machines the app rented for the project, as
//! `compute.json` in its records lists them.
use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};
use workbench_domain::time::{iso_time, now_millis};
use workbench_telemetry::network::{SendNoted, client_builder};

use super::remote::read_target;
use super::workers::VERSION;
use super::{pretty, write_whole};
use crate::records::text;
use crate::{CoreError, Kernel, log};

/// Where the person's GPUtw key is kept among the app's secrets.
const SECRET: &str = "compute:gputw:key";
/// GPUtw's API. Tests point `WORKBENCH_GPUTW_API_BASE` at a local fake; anything else must be HTTPS.
const API_BASE: &str = "https://api.gputw.ai/api";
/// Every instance is reached through GPUtw's SSH gateway, as `pod-<instance id>`, on this port.
const SSH_GATEWAY: &str = "ssh.gputw.ai";
const SSH_PORT: u16 = 2222;
/// The auto-stop timer every rented machine gets: GPUtw asks for at least 10 minutes, and the app allows a day at most,
/// so a machine nobody remembers stops on its own. The assistant can ask for longer only by renting again.
const AUTO_STOP_MIN_HOURS: f64 = 0.25;
const AUTO_STOP_MAX_HOURS: f64 = 24.0;
/// The most entries of a catalog or machine list handed back, so an answer stays readable.
const LISTED: usize = 40;

/// The ledger of machines the app rented for a project.
const LEDGER: &str = "compute.json";

/// The API's address: GPUtw's own, or a local one for tests.
fn api_base() -> Result<String, CoreError> {
    let base = std::env::var("WORKBENCH_GPUTW_API_BASE").unwrap_or_else(|_| API_BASE.to_owned());
    let base = base.trim_end_matches('/').to_owned();
    // An http base redirects, and the key would be dropped on the way or sent in the clear: only HTTPS, or a test
    // server on this computer.
    if base.starts_with("https://") || base.starts_with("http://127.0.0.1:") {
        Ok(base)
    } else {
        Err(CoreError::new(500, "The GPUtw API address must use HTTPS."))
    }
}

/// An instance id as GPUtw gives them: letters, digits and dashes, which also go into an SSH user name and a URL path.
fn instance_id(arguments: &Value) -> Result<String, CoreError> {
    let id = text(arguments, "instanceId").trim();
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err(CoreError::new(400, "Name the machine by its instanceId."));
    }
    Ok(id.to_owned())
}

/// What GPUtw answered, unwrapped from its `{ success, data, error }` envelope. Its error message is passed on, since
/// it says what to do (a balance too low, a machine sold out); nothing in it is the key.
async fn answer_of(reply: reqwest::Response) -> Result<Value, CoreError> {
    let status = reply.status().as_u16();
    let body: Value = reply.json().await.unwrap_or(Value::Null);
    if (200..300).contains(&status) && body["success"] != json!(false) {
        return Ok(body.get("data").cloned().unwrap_or(body));
    }
    let said = body["error"].as_str().unwrap_or("no message");
    let hint = match status {
        401 => " The GPUtw key was refused: add a new one in Environment.",
        402 => " The GPUtw balance is too low for this machine.",
        403 => {
            " The GPUtw key lacks a scope this needs (instances:create, instances:manage, instances:read or catalog:read)."
        }
        _ => "",
    };
    Err(CoreError::new(
        if (400..600).contains(&status) {
            status
        } else {
            502
        },
        format!("GPUtw answered {status}: {said}.{hint}"),
    ))
}

/// The ledger's machines, oldest first.
async fn ledger(records: &Path) -> Vec<Value> {
    match tokio::fs::read(records.join(LEDGER)).await {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|value| value["machines"].as_array().cloned())
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

/// Saves the ledger whole.
async fn save_ledger(records: &Path, machines: &[Value]) -> Result<(), CoreError> {
    write_whole(
        &records.join(LEDGER),
        &pretty(&json!({ "provider": "gputw", "machines": machines }))?,
    )
    .await
}

/// GPUtw's SSH gateway and its port. Tests point `WORKBENCH_GPUTW_SSH_GATEWAY` (`host:port`) at this computer.
fn gateway() -> (String, u16) {
    std::env::var("WORKBENCH_GPUTW_SSH_GATEWAY")
        .ok()
        .and_then(|value| {
            let (host, port) = value.rsplit_once(':')?;
            Some((host.to_owned(), port.parse().ok()?))
        })
        .unwrap_or_else(|| (SSH_GATEWAY.to_owned(), SSH_PORT))
}

/// The SSH destination of a GPUtw instance, as the remote target takes it.
pub(super) fn ssh_host(instance: &str) -> String {
    let (host, port) = gateway();
    format!("ssh://pod-{instance}@{host}:{port}")
}

/// The command the person runs once, so the gateway is in their known_hosts.
fn ssh_command(instance: &str) -> String {
    let (host, port) = gateway();
    format!("ssh -p {port} pod-{instance}@{host}")
}

impl Kernel {
    /// Whether the person added a GPUtw key. Never the key.
    pub fn compute_settings(&self) -> Value {
        json!({ "provider": "gputw", "configured": self.store.secret(SECRET).is_some_and(|key| !key.is_empty()) })
    }

    /// Saves the GPUtw key the person pasted, or removes it with an empty one.
    pub async fn set_compute_key(&self, key: &str) -> Result<Value, CoreError> {
        let key = key.trim();
        if key.is_empty() {
            self.store
                .delete_secret(SECRET)
                .await
                .map_err(|error| CoreError::new(500, error.to_string()))?;
            log("runtime", "info", "GPUtw key removed");
        } else {
            if !key.starts_with("gputw_live_")
                || key.len() > 256
                || key.chars().any(char::is_whitespace)
            {
                return Err(CoreError::new(
                    400,
                    "A GPUtw API key starts with gputw_live_.",
                ));
            }
            self.store
                .put_secret(SECRET, key)
                .await
                .map_err(|error| CoreError::new(500, error.to_string()))?;
            log("runtime", "info", "GPUtw key saved");
        }
        Ok(self.compute_settings())
    }

    /// One call to GPUtw's API. `keyed` calls carry the person's key; the public catalog does not need it.
    async fn gputw(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<&Value>,
        keyed: bool,
    ) -> Result<Value, CoreError> {
        let client = client_builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| CoreError::new(500, "Could not set up the connection to GPUtw."))?;
        let mut request = client
            .request(method, format!("{}{path}", api_base()?))
            .header("User-Agent", format!("Eisoptric-Workbench/{VERSION}"));
        if keyed {
            let key = self.store.secret(SECRET).filter(|key| !key.is_empty()).ok_or_else(|| {
                CoreError::new(
                    409,
                    "No GPUtw key yet. Ask the person to add one in Environment → Remote execution → GPUtw; never ask for the key in chat.",
                )
            })?;
            request = request.bearer_auth(key);
        }
        if let Some(body) = body {
            request = request.json(body);
        }
        let reply = request
            .send_noted()
            .await
            .map_err(|_| CoreError::new(502, "GPUtw did not answer. Try again later."))?;
        answer_of(reply).await
    }

    /// The assistant's `research_compute` tool: the catalog, renting, and the machines the app rented for the project.
    pub async fn research_compute(
        &self,
        project: &str,
        arguments: &Value,
    ) -> Result<Value, CoreError> {
        match text(arguments, "action") {
            "offers" => self.compute_offers(arguments).await,
            "templates" => {
                let templates = self
                    .gputw(reqwest::Method::GET, "/templates", None, false)
                    .await?;
                let listed: Vec<Value> = templates
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(LISTED)
                    .map(|template| {
                        json!({
                            "templateId": template["id"], "name": template["name"], "dockerImage": template["dockerImage"],
                            "category": template["category"], "architectures": template["architectures"],
                        })
                    })
                    .collect();
                Ok(json!({ "templates": listed }))
            }
            "create" => self.compute_create(project, arguments).await,
            "list" => self.compute_list(project).await,
            "status" => {
                let id = self.rented(project, arguments).await?;
                let status = self
                    .gputw(
                        reqwest::Method::GET,
                        &format!("/instances/{id}/status"),
                        None,
                        true,
                    )
                    .await?;
                Ok(json!({ "instanceId": id, "status": status }))
            }
            action @ ("stop" | "delete") => self.compute_end(project, arguments, action).await,
            "connect" => self.compute_connect(project, arguments).await,
            other => Err(CoreError::new(
                400,
                format!("research_compute has no action \"{other}\"."),
            )),
        }
    }

    /// GPU models and their hourly prices, or, for one model, the machines that can be rented now.
    async fn compute_offers(&self, arguments: &Value) -> Result<Value, CoreError> {
        let catalog = text(arguments, "catalogId").trim();
        if !catalog.is_empty() {
            if !catalog
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            {
                return Err(CoreError::new(
                    400,
                    "A catalogId is the id research_compute offers gives.",
                ));
            }
            let nodes = self
                .gputw(
                    reqwest::Method::GET,
                    &format!("/nodes/available?catalogId={catalog}"),
                    None,
                    true,
                )
                .await?;
            let listed: Vec<Value> = nodes
                .as_array()
                .into_iter()
                .flatten()
                .take(LISTED)
                .cloned()
                .collect();
            return Ok(
                json!({ "catalogId": catalog, "nodes": listed, "note": "Rent one with action=create and its id as nodeId." }),
            );
        }
        let gpus = self
            .gputw(reqwest::Method::GET, "/gpus/active", None, false)
            .await?;
        let listed: Vec<Value> = gpus
            .as_array()
            .into_iter()
            .flatten()
            .take(LISTED)
            .map(|gpu| {
                json!({
                    "catalogId": gpu["id"], "name": gpu["name"], "vramGb": gpu["vramGb"], "architecture": gpu["architecture"],
                    "hourlyPrice": gpu["liveRentablePrice"], "availableGpus": gpu["availableGpus"], "offers": gpu["offers"],
                })
            })
            .collect();
        Ok(
            json!({ "gpus": listed, "currency": "as GPUtw bills the account", "note": "Prices are per hour. Pass a catalogId to see the machines free now." }),
        )
    }

    /// Rents one machine with SSH and an auto-stop timer, and notes it in the project's ledger.
    async fn compute_create(&self, project: &str, arguments: &Value) -> Result<Value, CoreError> {
        let records = self.records_for_writing(project).await?;
        let node = text(arguments, "nodeId").trim();
        if node.is_empty()
            || !node
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            return Err(CoreError::new(
                400,
                "Name the machine to rent by the nodeId research_compute offers gives.",
            ));
        }
        let hours = arguments["autoStopHours"].as_f64().ok_or_else(|| {
            CoreError::new(
                400,
                "Give autoStopHours: how long the machine may run before GPUtw stops it.",
            )
        })?;
        if !(AUTO_STOP_MIN_HOURS..=AUTO_STOP_MAX_HOURS).contains(&hours) {
            return Err(CoreError::new(
                400,
                format!("autoStopHours is from {AUTO_STOP_MIN_HOURS} to {AUTO_STOP_MAX_HOURS}."),
            ));
        }
        let mut body = json!({ "nodeId": node, "autoStopHours": hours });
        match (
            text(arguments, "templateId").trim(),
            text(arguments, "template").trim(),
        ) {
            (id, "") if !id.is_empty() => body["templateId"] = json!(id),
            ("", image) if !image.is_empty() => body["template"] = json!(image),
            _ => {
                return Err(CoreError::new(
                    400,
                    "Give one of templateId or template (a template's dockerImage).",
                ));
            }
        }
        let name = text(arguments, "name").trim();
        if !name.is_empty() {
            body["name"] = json!(name.chars().take(40).collect::<String>());
        }
        let instance = self
            .gputw(
                reqwest::Method::POST,
                "/instances/create",
                Some(&body),
                true,
            )
            .await?;
        let id = text(&instance, "id").to_owned();
        if id.is_empty() {
            return Err(CoreError::new(
                502,
                "GPUtw rented nothing it named. Check the GPUtw dashboard before trying again.",
            ));
        }
        let entry = json!({
            "instanceId": id, "name": instance["name"], "nodeId": node, "hourlyRate": instance["hourlyRate"],
            "gpuCount": instance["gpuCount"], "template": instance["template"], "autoStopHours": hours,
            "createdAt": iso_time(now_millis()), "state": "rented", "ssh": ssh_host(&id),
        });
        self.change_ledger(&records, |machines| machines.push(entry.clone()))
            .await?;
        log(
            "runtime",
            "info",
            &format!("GPUtw machine {id} rented for project {project}"),
        );
        Ok(json!({
            "machine": entry,
            "status": instance["status"],
            "next": "Poll action=status until status is RUNNING, then action=connect. GPUtw stops it when the timer ends, and /workspace is lost then: keep results in the run's outputs.",
        }))
    }

    /// Changes the ledger, one change at a time: of two chats that rent at once, neither may lose the other's machine, which
    /// would go on being billed with nothing in the app to stop it.
    async fn change_ledger(
        &self,
        records: &Path,
        change: impl FnOnce(&mut Vec<Value>),
    ) -> Result<(), CoreError> {
        let lock = self.records_lock(records);
        let _writing = lock.lock().await;
        let mut machines = ledger(records).await;
        change(&mut machines);
        save_ledger(records, &machines).await
    }

    /// The machine an action names, if the app rented it for this project.
    async fn rented(&self, project: &str, arguments: &Value) -> Result<String, CoreError> {
        let id = instance_id(arguments)?;
        let records = self.records_folder(project).await?;
        if ledger(&records)
            .await
            .iter()
            .any(|machine| text(machine, "instanceId") == id)
        {
            Ok(id)
        } else {
            Err(CoreError::new(
                404,
                "The app did not rent that machine for this project; the person's other machines are theirs to manage.",
            ))
        }
    }

    /// The machines the app rented for the project, with their state on GPUtw for those not ended.
    async fn compute_list(&self, project: &str) -> Result<Value, CoreError> {
        let records = self.records_folder(project).await?;
        let mut machines = ledger(&records).await;
        for machine in machines
            .iter_mut()
            .filter(|machine| text(machine, "state") == "rented")
        {
            let id = text(machine, "instanceId").to_owned();
            if let Ok(status) = self
                .gputw(
                    reqwest::Method::GET,
                    &format!("/instances/{id}/status"),
                    None,
                    true,
                )
                .await
            {
                machine["status"] = status["status"].clone();
            }
        }
        Ok(json!({ "configured": self.compute_settings()["configured"], "machines": machines }))
    }

    /// Stops a rented machine, which ends its billing and clears its /workspace, or deletes it.
    async fn compute_end(
        &self,
        project: &str,
        arguments: &Value,
        action: &str,
    ) -> Result<Value, CoreError> {
        let id = self.rented(project, arguments).await?;
        let records = self.records_for_writing(project).await?;
        let answer = self
            .gputw(
                reqwest::Method::POST,
                &format!("/instances/{action}"),
                Some(&json!({ "instanceId": id })),
                true,
            )
            .await?;
        self.change_ledger(&records, |machines| {
            for machine in machines
                .iter_mut()
                .filter(|machine| text(machine, "instanceId") == id)
            {
                machine["state"] = json!(if action == "stop" {
                    "stopped"
                } else {
                    "deleted"
                });
                machine["endedAt"] = json!(iso_time(now_millis()));
            }
        })
        .await?;
        log(
            "runtime",
            "info",
            &format!("GPUtw machine {id} of project {project}: {action}"),
        );
        Ok(
            json!({ "instanceId": id, "state": if action == "stop" { "stopped" } else { "deleted" }, "answer": answer }),
        )
    }

    /// Makes a rented, running machine the project's remote host, marked as the app's, and looks for the app's worker
    /// there. The machine must first be in the person's known_hosts through GPUtw's gateway (one `ssh` in a terminal).
    async fn compute_connect(&self, project: &str, arguments: &Value) -> Result<Value, CoreError> {
        let id = self.rented(project, arguments).await?;
        let workdir = match text(arguments, "workdir").trim() {
            "" => "/workspace/project".to_owned(),
            folder => folder.to_owned(),
        };
        if !workdir.starts_with('/') || workdir.contains(['\n', '\r', '\0']) {
            return Err(CoreError::new(
                400,
                "workdir is an absolute folder on the machine, such as /workspace/project.",
            ));
        }
        let records = self.records_for_writing(project).await?;
        let earlier = read_target(&records).await?;
        let host = ssh_host(&id);
        let program = earlier
            .as_ref()
            .filter(|earlier| text(earlier, "host") == host)
            .map(|earlier| text(earlier, "program").to_owned())
            .filter(|program| !program.is_empty())
            .unwrap_or_else(|| "workbench-server".to_owned());
        let target = json!({
            "host": host, "workdir": workdir, "program": program,
            "provisioned": { "provider": "gputw", "instanceId": id },
        });
        super::remote::check_target(&target)?;
        write_whole(&records.join("remote.json"), &pretty(&target)?).await?;
        let paired = match self.research_remote_pair(project, true).await {
            Ok(paired) => paired,
            Err(error) => json!({ "state": "unreachable", "reason": error.to_string() }),
        };
        Ok(json!({
            "target": { "host": host, "workdir": workdir },
            "worker": paired,
            "next": "When the worker is missing, research_remote action=install puts it there, since the app rented this machine. Unreachable: the person runs the ssh command once in a terminal so the gateway is in known_hosts, with their SSH key added in the GPUtw dashboard.",
            "ssh": ssh_command(&id),
        }))
    }

    /// Whether the project's remote host is a machine the app rented, so the assistant may install the worker on it.
    pub(super) async fn remote_is_rented(&self, project: &str) -> bool {
        let Ok(records) = self.records_folder(project).await else {
            return false;
        };
        let Ok(Some(target)) = read_target(&records).await else {
            return false;
        };
        let id = text(&target["provisioned"], "instanceId");
        !id.is_empty()
            && text(&target, "host") == ssh_host(id)
            && ledger(&records).await.iter().any(|machine| {
                text(machine, "instanceId") == id && text(machine, "state") == "rented"
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rented_machine_is_reached_through_the_gateway_as_its_pod() {
        let host = ssh_host("abc-123");
        assert_eq!(host, "ssh://pod-abc-123@ssh.gputw.ai:2222");
        assert!(super::super::remote::destination_ok(&host));
    }

    #[test]
    fn an_instance_id_is_letters_digits_and_dashes() {
        assert!(instance_id(&json!({ "instanceId": "3f2a-11" })).is_ok());
        for bad in ["", "../x", "a b", "a;rm", "a/b"] {
            assert!(instance_id(&json!({ "instanceId": bad })).is_err(), "{bad}");
        }
    }
}
