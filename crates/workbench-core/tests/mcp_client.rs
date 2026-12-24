//! The client against fake servers on a temporary data folder: OAuth 2.1 PKCE sign-in, token refresh, and transport errors.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Value, json};
use tempfile::TempDir;
use workbench_core::mcp::{McpClient, McpError, OpenBrowser, Target};
use workbench_store::key_store::{KeyStoreName, key_store};
use workbench_store::{FileStore, SecretsFile};

async fn store() -> (Arc<FileStore>, TempDir) {
    let data = tempfile::tempdir().expect("a folder");
    let root = data.path().to_path_buf();
    let secrets = SecretsFile::with_preferred(
        data.path(),
        Box::new(move || key_store(KeyStoreName::File, &root)),
    );
    (
        Arc::new(
            FileStore::load_with(data.path(), secrets)
                .await
                .expect("a store"),
        ),
        data,
    )
}

async fn listen(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("a free port");
    let address = listener.local_addr().expect("an address");
    tokio::spawn(async move { axum::serve(listener, app).await });
    format!("http://{address}")
}

fn answer(message: &Value) -> Value {
    let result = match message["method"].as_str() {
        Some("initialize") => {
            json!({ "protocolVersion": message["params"]["protocolVersion"], "capabilities": { "tools": {} }, "serverInfo": { "name": "fake", "version": "1" } })
        }
        Some("tools/list") => {
            json!({ "tools": [{ "name": "lookup", "description": "d", "inputSchema": { "type": "object" } }] })
        }
        _ => json!({ "content": [{ "type": "text", "text": "called" }] }),
    };
    json!({ "jsonrpc": "2.0", "id": message["id"], "result": result })
}

/// A signed server and its authorization server.
#[derive(Clone, Default)]
struct Auth {
    base: Arc<Mutex<String>>,
    forms: Arc<Mutex<Vec<String>>>,
    registered: Arc<Mutex<Vec<Value>>>,
    valid_token: Arc<Mutex<String>>,
}

async fn signed_server(State(state): State<Auth>, headers: HeaderMap, body: String) -> Response {
    let wanted = format!("Bearer {}", state.valid_token.lock().expect("not poisoned"));
    if headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        != Some(&wanted)
    {
        let base = state.base.lock().expect("not poisoned").clone();
        let challenge = format!(
            "Bearer resource_metadata=\"{base}/.well-known/oauth-protected-resource/mcp\", scope=\"read write\""
        );
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, challenge)],
        )
            .into_response();
    }
    let message: Value = serde_json::from_str(&body).expect("JSON");
    if message.get("id").is_none() {
        return StatusCode::ACCEPTED.into_response();
    }
    (
        [(header::CONTENT_TYPE, "application/json")],
        answer(&message).to_string(),
    )
        .into_response()
}

async fn resource_metadata(State(state): State<Auth>) -> String {
    let base = state.base.lock().expect("not poisoned").clone();
    json!({ "resource": format!("{base}/mcp"), "authorization_servers": [base] }).to_string()
}

async fn server_metadata(State(state): State<Auth>) -> String {
    let base = state.base.lock().expect("not poisoned").clone();
    json!({ "issuer": base, "authorization_endpoint": format!("{base}/authorize"), "token_endpoint": format!("{base}/token"), "registration_endpoint": format!("{base}/register") }).to_string()
}

async fn register(State(state): State<Auth>, body: String) -> (StatusCode, String) {
    state
        .registered
        .lock()
        .expect("not poisoned")
        .push(serde_json::from_str(&body).expect("JSON"));
    (
        StatusCode::CREATED,
        json!({ "client_id": "registered-client" }).to_string(),
    )
}

async fn token(State(state): State<Auth>, body: String) -> String {
    state.forms.lock().expect("not poisoned").push(body.clone());
    let refreshed = body.contains("grant_type=refresh_token");
    let access = if refreshed {
        "second-token"
    } else {
        "first-token"
    };
    *state.valid_token.lock().expect("not poisoned") = access.to_owned();
    if refreshed {
        json!({ "access_token": access }).to_string()
    } else {
        json!({ "access_token": access, "refresh_token": "refresh-value" }).to_string()
    }
}

async fn unused(Query(_): Query<Value>) -> StatusCode {
    StatusCode::NOT_FOUND
}

#[tokio::test]
async fn a_whole_sign_in_registers_uses_pkce_and_refreshes() {
    let state = Auth::default();
    *state.valid_token.lock().expect("not poisoned") = "nothing yet".to_owned();
    let base = listen(
        Router::new()
            .route("/mcp", post(signed_server))
            .route(
                "/.well-known/oauth-protected-resource/mcp",
                get(resource_metadata),
            )
            .route(
                "/.well-known/oauth-authorization-server",
                get(server_metadata),
            )
            .route("/register", post(register))
            .route("/token", post(token))
            .route("/authorize", get(unused))
            .with_state(state.clone()),
    )
    .await;
    *state.base.lock().expect("not poisoned") = base.clone();
    let (store, _data) = store().await;
    let opened = Arc::new(Mutex::new(Vec::new()));
    let recording = Arc::clone(&opened);
    let browser: OpenBrowser = Arc::new(move |address: &str| {
        recording
            .lock()
            .expect("not poisoned")
            .push(address.to_owned())
    });
    let client = McpClient::new(
        Arc::clone(&store),
        "http://127.0.0.1:4791/oauth/callback".to_owned(),
        browser,
    )
    .expect("a client");
    let target = Target {
        id: "signed".to_owned(),
        url: format!("{base}/mcp"),
        auth: "oauth".to_owned(),
        command: None,
    };

    let Err(McpError::SignIn(address)) = client.connect(&target).await else {
        panic!("a sign-in was needed");
    };
    assert_eq!(
        opened.lock().expect("not poisoned").as_slice(),
        std::slice::from_ref(&address),
        "the browser went there"
    );
    let page = url::Url::parse(&address).expect("an address");
    let query: std::collections::HashMap<String, String> =
        page.query_pairs().into_owned().collect();
    assert!(address.starts_with(&format!("{base}/authorize?")));
    assert_eq!(query["client_id"], "registered-client");
    assert_eq!(query["code_challenge_method"], "S256");
    assert_eq!(query["scope"], "read write");
    assert_eq!(query["resource"], format!("{base}/mcp"));
    assert_eq!(
        state.registered.lock().expect("not poisoned")[0]["redirect_uris"][0],
        "http://127.0.0.1:4791/oauth/callback"
    );

    assert!(
        client
            .finish_sign_in("not-the-state", "code")
            .await
            .is_err(),
        "a state the app did not start"
    );
    let finished = client
        .finish_sign_in(&query["state"], "the-code")
        .await
        .expect("signed in");
    assert_eq!(finished.id, "signed");
    let form = state.forms.lock().expect("not poisoned")[0].clone();
    assert!(
        form.contains("grant_type=authorization_code")
            && form.contains("code=the-code")
            && form.contains("code_verifier="),
        "{form}"
    );
    assert!(
        client
            .finish_sign_in(&query["state"], "the-code")
            .await
            .is_err(),
        "only once"
    );
    assert_eq!(
        client.list_tools(&target).await.expect("tools")[0]["toolId"],
        "lookup"
    );

    // The token expires: the refresh token gets another without asking the user.
    *state.valid_token.lock().expect("not poisoned") = "expired".to_owned();
    client.close(&target.id);
    tokio::time::sleep(Duration::from_millis(1)).await;
    assert_eq!(
        client
            .list_tools(&target)
            .await
            .expect("tools after a refresh")[0]["toolId"],
        "lookup"
    );
    assert!(state.forms.lock().expect("not poisoned")[1].contains("refresh_token=refresh-value"));
    let saved: Value =
        serde_json::from_str(&store.secret("mcp:signed:tokens").expect("saved")).expect("JSON");
    assert_eq!(saved["access_token"], "second-token");
    assert_eq!(
        saved["refresh_token"], "refresh-value",
        "a refresh with no new one keeps the old"
    );

    client.forget(&target.id).await.expect("forgotten");
    assert!(store.secret("mcp:signed:tokens").is_none());
    assert!(store.secret("mcp:signed:client").is_none());
}

#[tokio::test]
async fn a_sign_in_page_that_is_not_a_web_address_is_never_opened() {
    let state = Auth::default();
    async fn bad_metadata() -> String {
        json!({ "authorization_endpoint": "file:///etc/passwd", "token_endpoint": "https://x.example/token" }).to_string()
    }
    let base = listen(
        Router::new()
            .route("/mcp", post(signed_server))
            .route("/.well-known/oauth-authorization-server", get(bad_metadata))
            .route("/.well-known/oauth-protected-resource", get(unused))
            .with_state(state.clone()),
    )
    .await;
    *state.base.lock().expect("not poisoned") = base.clone();
    *state.valid_token.lock().expect("not poisoned") = "nothing".to_owned();
    let (store, _data) = store().await;
    let opened = Arc::new(Mutex::new(0));
    let counting = Arc::clone(&opened);
    let browser: OpenBrowser =
        Arc::new(move |_: &str| *counting.lock().expect("not poisoned") += 1);
    let client =
        McpClient::new(store, "http://127.0.0.1:1/cb".to_owned(), browser).expect("a client");
    let target = Target {
        id: "bad".to_owned(),
        url: format!("{base}/mcp"),
        auth: "oauth".to_owned(),
        command: None,
    };
    let error = client.connect(&target).await.expect_err("refused");
    assert!(
        matches!(&error, McpError::Failed(message) if message.contains("must use https")),
        "{error}"
    );
    assert_eq!(*opened.lock().expect("not poisoned"), 0);
}

#[tokio::test]
async fn oauth_challenge_cannot_fetch_metadata_from_another_private_origin() {
    let hits = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&hits);
    let private = listen(Router::new().route(
        "/metadata",
        get(move || {
            counted.fetch_add(1, Ordering::SeqCst);
            async { "{}" }
        }),
    ))
    .await;
    let challenge = format!("Bearer resource_metadata=\"{private}/metadata\"");
    let target_base = listen(Router::new().route(
        "/mcp",
        post(move || {
            let challenge = challenge.clone();
            async move {
                (
                    StatusCode::UNAUTHORIZED,
                    [(header::WWW_AUTHENTICATE, challenge)],
                )
            }
        }),
    ))
    .await;
    let (store, _data) = store().await;
    let opened = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&opened);
    let client = McpClient::new(
        store,
        "http://127.0.0.1:1/cb".to_owned(),
        Arc::new(move |_: &str| {
            counted.fetch_add(1, Ordering::SeqCst);
        }),
    )
    .expect("a client");
    let target = Target {
        id: "private-metadata".to_owned(),
        url: format!("{target_base}/mcp"),
        auth: "oauth".to_owned(),
        command: None,
    };

    let error = client.connect(&target).await.expect_err("refused");
    assert!(
        matches!(&error, McpError::Failed(message) if message.contains("MCP server's origin")),
        "{error}"
    );
    assert_eq!(hits.load(Ordering::SeqCst), 0, "metadata was not fetched");
    assert_eq!(opened.load(Ordering::SeqCst), 0, "no page was opened");
}

#[tokio::test]
async fn oauth_metadata_redirect_does_not_reach_another_private_origin() {
    let hits = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&hits);
    let private = listen(Router::new().route(
        "/metadata",
        get(move || {
            counted.fetch_add(1, Ordering::SeqCst);
            async { "{}" }
        }),
    ))
    .await;
    let state = Auth::default();
    *state.valid_token.lock().expect("not poisoned") = "nothing".to_owned();
    let location = format!("{private}/metadata");
    let target_base = listen(
        Router::new()
            .route("/mcp", post(signed_server))
            .route(
                "/.well-known/oauth-protected-resource/mcp",
                get(move || {
                    let location = location.clone();
                    async move { (StatusCode::FOUND, [(header::LOCATION, location)]) }
                }),
            )
            .with_state(state.clone()),
    )
    .await;
    *state.base.lock().expect("not poisoned") = target_base.clone();
    let (store, _data) = store().await;
    let opened = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&opened);
    let client = McpClient::new(
        store,
        "http://127.0.0.1:1/cb".to_owned(),
        Arc::new(move |_: &str| {
            counted.fetch_add(1, Ordering::SeqCst);
        }),
    )
    .expect("a client");
    let target = Target {
        id: "redirected-metadata".to_owned(),
        url: format!("{target_base}/mcp"),
        auth: "oauth".to_owned(),
        command: None,
    };

    assert!(
        client.connect(&target).await.is_err(),
        "sign-in did not start"
    );
    assert_eq!(hits.load(Ordering::SeqCst), 0, "redirect was not followed");
    assert_eq!(opened.load(Ordering::SeqCst), 0, "no page was opened");
}

/// A server that cannot be reached says which host, and why, without its full address.
#[tokio::test]
async fn an_unreachable_server_says_which_host_and_why() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("a port");
    let port = listener.local_addr().expect("an address").port();
    drop(listener);
    let (store, _data) = store().await;
    let client = McpClient::new(
        store,
        "http://127.0.0.1:1/oauth/callback".to_owned(),
        Arc::new(|_: &str| {}),
    )
    .expect("a client");
    let target = Target {
        id: "gone".to_owned(),
        url: format!("http://127.0.0.1:{port}/secret-path?token=abc"),
        auth: String::new(),
        command: None,
    };
    let message = client
        .call(&target, "tool", &json!({}), &[])
        .await
        .expect_err("nothing listens there")
        .to_string();
    assert!(message.contains(&format!("127.0.0.1:{port}")), "{message}");
    assert!(message.to_lowercase().contains("refused"), "{message}");
    assert!(
        !message.contains("secret-path") && !message.contains("token=abc"),
        "{message}"
    );
}
