use anyhow::{Context, Result};
use blackbox_core::{
    gateway::{self, Capture, GatewayConfig},
    registry::{self, Server, Transport},
    session::Recorder,
    store::Store,
};
use rmcp::{
    Peer, RoleClient, ServiceError, ServiceExt,
    model::*,
    transport::{
        StreamableHttpClientTransport, streamable_http_client::StreamableHttpClientTransportConfig,
    },
};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{net::TcpListener, process::Command};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

fn lab() -> PathBuf {
    Path::new(env!("CARGO_BIN_EXE_bbr"))
        .parent()
        .unwrap()
        .join("examples")
        .join(format!("lab{}", std::env::consts::EXE_SUFFIX))
}
fn call(name: &str, args: Value) -> CallToolRequestParams {
    CallToolRequestParams::new(name.to_owned()).with_arguments(args.as_object().unwrap().clone())
}

#[tokio::test]
async fn stopping_recorder_closes_gateway_with_open_client_stdin() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    std::fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("data"), Some(&root)).await?;
    let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
    registry::add(
        &store,
        Server {
            id: "lab".into(),
            display_name: "Fixture".into(),
            timeout_ms: 5000,
            transport: Transport::Stdio {
                executable: lab(),
                args: vec![],
                cwd: root,
                env: vec![],
            },
        },
    )
    .await?;
    let mut child = Command::new(env!("CARGO_BIN_EXE_bbr"))
        .arg("--data-dir")
        .arg(&store.dir)
        .args(["mcp", "start", &rec.id, "--server", "lab"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let peer = ().serve((child.stdout.take().unwrap(), child.stdin.take().unwrap())).await?;
    assert!(!peer.list_all_tools().await?.is_empty());
    store.stop(&rec.id).await?;
    assert!(
        tokio::time::timeout(Duration::from_secs(10), child.wait())
            .await??
            .success()
    );
    peer.waiting().await?;
    let history = store.events(&rec.id, 0, 50).await?;
    assert!(history.iter().any(|e| e["kind"] == "mcp.process_exited"));
    Ok(())
}
async fn seen(store: &Store, sid: &str, kind: &str) -> Result<Value> {
    Ok(tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(e) = store
                .events(sid, 0, 500)
                .await
                .unwrap()
                .into_iter()
                .find(|v| v["kind"] == kind)
            {
                break e;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await?)
}
async fn instance(peer: &Peer<RoleClient>) -> Result<Value> {
    peer.call_tool(call("lab__instance", json!({})))
        .await?
        .structured_content
        .context("missing instance")
}
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn transports_routing_isolation_privacy_and_shutdown() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(60), exercise()).await??;
    Ok(())
}
async fn exercise() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    std::fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("records"), Some(&root)).await?;
    let recorder = Recorder::start(store.clone(), &root, None, vec![]).await?;
    let sid = &recorder.id;
    let server = Server {
        id: "lab".into(),
        display_name: "Fixture".into(),
        // This deadline also covers a cold native process launch on Windows.
        timeout_ms: 5000,
        transport: Transport::Stdio {
            executable: lab(),
            args: vec![],
            cwd: root,
            env: vec![],
        },
    };
    registry::add(&store, server.clone()).await?;
    registry::enable(&store, "lab", false).await?;
    assert!(registry::selected(&store, &["lab".into()]).await.is_err());
    registry::enable(&store, "lab", true).await?;
    let cfg = GatewayConfig {
        store: store.clone(),
        session: sid.clone(),
        servers: vec![server],
        capture: Capture::default(),
    };
    let stop = CancellationToken::new();
    let tasks = TaskTracker::new();
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/mcp", listener.local_addr()?);
    let token = "a-disposable-local-test-credential-123456789";
    let http = tokio::spawn(gateway::serve_http(
        cfg,
        listener,
        token.into(),
        stop.clone(),
        tasks.clone(),
    ));
    let client = reqwest::Client::builder().no_proxy().build()?;
    assert_eq!(client.post(&url).send().await?.status(), 401);
    assert_eq!(
        client
            .post(&url)
            .bearer_auth(token)
            .header("Origin", "http://invalid.example")
            .send()
            .await?
            .status(),
        403
    );
    let transport = || {
        StreamableHttpClientTransport::with_client(
            client.clone(),
            StreamableHttpClientTransportConfig::with_uri(url.clone()).auth_header(token),
        )
    };
    let (first, second) = tokio::try_join!(async { ().serve(transport()).await }, async {
        ().serve(transport()).await
    })?;
    assert!(first.peer_info().unwrap().capabilities.tools.is_some());
    let tools = first.list_all_tools().await?;
    assert!(tools.iter().any(|t| t.name == "lab__echo"));
    let (a, b) = tokio::try_join!(instance(first.peer()), instance(second.peer()))?;
    assert_ne!(a["pid"], b["pid"]);
    let args = json!({"text":"private_test_marker"});
    let (one, two) = tokio::try_join!(
        first.call_tool(call("lab__echo", args.clone())),
        first.call_tool(call("lab__wait", json!({"ms":50})))
    )?;
    assert_eq!(one.structured_content, Some(args));
    assert_eq!(two.structured_content.unwrap()["ms"], 50);
    assert_eq!(
        first
            .call_tool(call("lab__failure", json!({})))
            .await?
            .is_error,
        Some(true)
    );
    assert!(
        matches!(first.call_tool(call("lab__invalid",json!({}))).await,Err(ServiceError::McpError(e)) if e.code==ErrorCode::INVALID_PARAMS)
    );
    assert!(
        first
            .call_tool(call("lab__wait", json!({"ms":15000})))
            .await
            .is_err()
    );
    seen(&store, sid, "mcp.request_timed_out").await?;
    let before = instance(first.peer()).await?["cancelled"].as_u64().unwrap();
    let wait_count = store
        .events(sid, 0, 200)
        .await?
        .iter()
        .filter(|e| e["kind"] == "mcp.tool_called" && e["metadata"]["tool"] == "wait")
        .count();
    let peer = first.peer().clone();
    let pending =
        tokio::spawn(async move { peer.call_tool(call("lab__wait", json!({"ms":15000}))).await });
    loop {
        if store
            .events(sid, 0, 200)
            .await?
            .iter()
            .filter(|e| e["kind"] == "mcp.tool_called" && e["metadata"]["tool"] == "wait")
            .count()
            > wait_count
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    registry::limits(&store, "lab", 1, 0).await?;
    assert!(
        first
            .call_tool(call("lab__echo", json!({"text":"busy"})))
            .await
            .is_err()
    );
    registry::limits(&store, "lab", 16, 0).await?;
    pending.abort();
    let _ = pending.await;
    seen(&store, sid, "mcp.request_cancelled").await?;
    tokio::time::timeout(Duration::from_secs(6), async {
        loop {
            if instance(first.peer()).await.unwrap()["cancelled"]
                .as_u64()
                .unwrap()
                > before
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await
        }
    })
    .await?;

    // A real CLI process serves stdio downstream and uses HTTP upstream.
    registry::add(
        &store,
        Server {
            id: "bridge".into(),
            display_name: "HTTP upstream".into(),
            timeout_ms: 5000,
            transport: Transport::Http {
                url: url.clone(),
                bearer_env: Some("BLACKBOX_FIXTURE_TOKEN".into()),
            },
        },
    )
    .await?;
    let mut child = Command::new(env!("CARGO_BIN_EXE_bbr"))
        .arg("--data-dir")
        .arg(&store.dir)
        .args([
            "mcp",
            "start",
            sid,
            "--server",
            "bridge",
            "--record-payloads",
            "--redact-key",
            "ticket",
        ])
        .env("BLACKBOX_FIXTURE_TOKEN", token)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()?;
    let stdio = ().serve((child.stdout.take().unwrap(), child.stdin.take().unwrap())).await?;
    assert!(
        stdio
            .list_all_tools()
            .await?
            .iter()
            .any(|t| t.name == "bridge__lab__echo")
    );
    let args = json!({"ticket":"private_ticket","password":"private_password","text":"public"});
    // Echo returns the original payload to its authorized caller.
    assert_eq!(
        stdio
            .call_tool(call("bridge__lab__echo", args.clone()))
            .await?
            .structured_content,
        Some(args)
    );
    stdio.cancel().await?;
    assert!(
        tokio::time::timeout(Duration::from_secs(8), child.wait())
            .await??
            .success()
    );
    assert!(
        first
            .call_tool(call("lab__disconnect", json!({})))
            .await
            .is_err()
    );
    seen(&store, sid, "mcp.process_exited").await?;
    second.cancel().await?;
    first.cancel().await?;
    stop.cancel();
    http.await??;
    tasks.close();
    tasks.wait().await;
    let events = store.events(sid, 0, 500).await?;
    let text = json!(events).to_string();
    assert!(!text.contains("private_test_marker") && !text.contains(token));
    assert!(!text.contains("private_ticket") && !text.contains("private_password"));
    assert!(events.iter().any(|e| e["kind"] == "mcp.tool_called"
        && e["metadata"]["payload"]["arguments"]["ticket"] == "[redacted]"));
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "mcp.process_exited" && e["metadata"]["exit_code"] == 17)
    );
    for event in events.iter().filter(|e| e["kind"] == "mcp.tool_called") {
        assert!(
            events
                .iter()
                .any(|e| e["request_id"] == event["request_id"] && e["id"] != event["id"]),
            "missing correlated outcome"
        );
    }
    Ok(())
}

#[tokio::test]
async fn tool_allowlist_blocks_direct_calls_and_counts_only_admitted_requests() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    std::fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("private"), Some(&root)).await?;
    let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
    registry::add(
        &store,
        Server {
            id: "lab".into(),
            display_name: "lab".into(),
            timeout_ms: 5000,
            transport: Transport::Stdio {
                executable: lab(),
                args: vec![],
                cwd: root,
                env: vec![],
            },
        },
    )
    .await?;
    registry::permission(&store, "lab", "*", false).await?;
    registry::permission(&store, "lab", "echo", true).await?;
    let mut child = Command::new(env!("CARGO_BIN_EXE_bbr"))
        .arg("--data-dir")
        .arg(&store.dir)
        .args(["mcp", "start", &rec.id, "--server", "lab"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let peer = ().serve((child.stdout.take().unwrap(), child.stdin.take().unwrap())).await?;
    let tools = peer.list_all_tools().await?;
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].name, "lab__echo");
    assert!(
        peer.call_tool(call("lab__disconnect", json!({})))
            .await
            .is_err()
    );
    for text in ["first", "second", "first"] {
        peer.call_tool(call("lab__echo", json!({"text":text})))
            .await?;
    }
    registry::client_permission(&store, "lab", "*", "echo", false).await?;
    assert!(
        peer.call_tool(call("lab__echo", json!({"text":"revoked"})))
            .await
            .is_err()
    );
    registry::client_permission(&store, "lab", "*", "echo", true).await?;
    blackbox_core::contract::bind(
        &store,
        &rec.id,
        blackbox_core::contract::Contract {
            mode: blackbox_core::contract::Mode::Enforce,
            blocked_tools: vec!["lab__echo".into()],
            ..Default::default()
        },
    )
    .await?;
    assert!(
        peer.call_tool(call("lab__echo", json!({"text":"blocked"})))
            .await
            .is_err()
    );
    peer.cancel().await?;
    assert!(
        tokio::time::timeout(Duration::from_secs(10), child.wait())
            .await??
            .success()
    );
    let stats = registry::stats(&store, &rec.id).await?;
    let tool = &stats["tools"][0];
    assert_eq!(tool["calls"], 3);
    assert_eq!(tool["errors"], 0);
    assert!(tool["estimated_traffic_tokens"].as_i64().unwrap() > 0);
    let policy = blackbox_core::contract::Contract {
        repeats: 2,
        ..Default::default()
    };
    let r = blackbox_core::guardian::report(&store, &rec.id, &policy, false).await?;
    assert_eq!(r["possible_loops"][0]["kind"], "identical_mcp");
    assert_eq!(
        r["possible_loops"][0]["events"].as_array().unwrap().len(),
        2
    );
    Ok(())
}
#[tokio::test]
async fn memory_mcp_only_exposes_explicit_ids() -> Result<()> {
    use blackbox_core::memory;
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    std::fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("private"), Some(&root)).await?;
    let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
    memory::save(&store, &rec.id, None, "lesson", "private").await?;
    let note = memory::save(&store, &rec.id, None, "fix", "selected").await?;
    let id = note["id"].as_str().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_bbr"))
        .arg("--data-dir")
        .arg(&store.dir)
        .args(["memory", "serve", &rec.id, "--id", id])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let peer = ().serve((child.stdout.take().unwrap(), child.stdin.take().unwrap())).await?;
    assert_eq!(peer.list_all_tools().await?.len(), 1);
    let response = peer
        .call_tool(call("read_notes", json!({})))
        .await?
        .structured_content
        .unwrap();
    assert_eq!(response["notes"][0]["body"], "selected");
    assert!(!response.to_string().contains("private"));
    assert!(
        peer.call_tool(call("read_notes", json!({"all":true})))
            .await
            .is_err()
    );
    memory::delete(&store, &rec.id, id).await?;
    assert!(peer.call_tool(call("read_notes", json!({}))).await.is_err());
    peer.cancel().await?;
    assert!(
        tokio::time::timeout(Duration::from_secs(10), child.wait())
            .await??
            .success()
    );
    Ok(())
}
