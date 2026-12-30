use anyhow::Result;
use blackbox_core::{
    checkpoint::{self, RecordingOptions},
    client, desktop,
    session::Recorder,
    store::Store,
};
use serde_json::{Value, json};
use std::fs;
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn routes_only_unambiguous_hooks_and_protects_previews() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("data"), Some(&root)).await?;
    let opts = RecordingOptions {
        output_bytes: 64,
        ..Default::default()
    };
    let rec = Recorder::configured(store.clone(), &root, Some("codex"), vec![], opts).await?;
    let mut input = json!({"workspacePaths":[root],"conversationId":"t","hookEventName":"PreToolUse","toolCall":{"name":"run_command","args":{"CommandLine":"python -B -m unittest","Cwd":root},"id":"c"}});
    client::import_hook(&store, "auto", "antigravity", input.to_string().as_bytes()).await?;
    input["hookEventName"] = json!("PostToolUse");
    input["result"] =
        json!("Command exited with code 1.\n\nCommand output:\nAPI_KEY=secret-marker");
    for _ in 0..2 {
        client::import_hook(&store, "auto", "antigravity", input.to_string().as_bytes()).await?;
    }
    let events = store.events(&rec.id, 0, 30).await?;
    assert_eq!(events.len(), 3);
    let m = &events[2]["metadata"];
    assert_eq!(events[2]["source"], "antigravity_reported");
    assert_eq!(m["exit_code"], 1);
    assert_eq!(m["status"], "failed");
    assert_eq!(m["verification"], true);
    assert_eq!(m["payload"]["response"], "[redacted]");
    assert_eq!(m["payload"]["command"], "python -B -m unittest");
    assert!(m["observed_ms"].is_number());
    assert!(!json!(events).to_string().contains("secret-marker"));
    let raw: String = sqlx::query_scalar(
        "SELECT metadata FROM events WHERE session_id=? ORDER BY id DESC LIMIT 1",
    )
    .bind(&rec.id)
    .fetch_one(&store.db)
    .await?;
    assert!(!raw.contains("unittest"));
    assert!(desktop::integration(&store, &rec.id, "antigravity").await?["hook"].is_number());
    assert!(desktop::integration(&store, &rec.id, "codex").await?["last"].is_null());
    let _other = Recorder::start(store.clone(), &root, None, vec![]).await?;
    assert!(
        client::import_hook(&store, "auto", "antigravity", input.to_string().as_bytes())
            .await
            .is_err()
    );
    input["workspacePaths"] = json!([tmp.path()]);
    assert!(
        client::import_hook(&store, &rec.id, "antigravity", input.to_string().as_bytes())
            .await
            .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn streams_keep_public_tools_only_and_pair_claude_results() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("data"), Some(&root)).await?;
    let rec = Recorder::configured(
        store.clone(),
        &root,
        None,
        vec!["skip*".into()],
        RecordingOptions {
            output_bytes: 32,
            ..Default::default()
        },
    )
    .await?;
    let items=[
        json!({"type":"thread.started","thread_id":"t"}),
        json!({"type":"item.started","item":{"type":"tool_call","tool":"exec","id":"z"}}),
        json!({"type":"item.completed","item":{"type":"file_change","id":"x","changes":[{"kind":"add","path":"a.py"},{"kind":"update","path":"skip.txt"}]}}),
        json!({"type":"item.completed","item":{"type":"reasoning","text":"hidden-marker"}}),
        json!({"type":"item.updated","item":{"type":"todo_list","items":[{"completed":true,"text":"not stored"}]}}),
        json!({"type":"turn.completed","usage":{"reasoning_output_tokens":23,"cached_input_tokens":12}})
    ].map(|v|v.to_string()).join("\n");
    let result = client::import(&store, &rec.id, "codex", items.as_bytes()).await?;
    assert_eq!(result["recorded"], 6);
    let claude=[
        json!({"type":"system","subtype":"init","model":"claude-test","session_id":"cc"}),
        json!({"type":"assistant","message":{"content":[{"type":"thinking","thinking":"hidden-marker"},{"type":"tool_use","name":"Bash","id":"c","input":{"command":"pytest"}}]}}),
        json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"c","is_error":true,"content":"failed".repeat(30)}]}})
    ].map(|v|v.to_string()).join("\n");
    client::import(&store, &rec.id, "claude", claude.as_bytes()).await?;
    let events = store.events(&rec.id, 0, 30).await?;
    let last = events.last().unwrap();
    assert_eq!(last["kind"], "client.command");
    assert_eq!(last["metadata"]["model"], "claude-test");
    assert_eq!(last["metadata"]["truncated"], true);
    assert_eq!(last["metadata"]["payload"]["command"], "pytest");
    assert_eq!(last["metadata"]["status"], "failed");
    assert_eq!(events[3]["metadata"]["path"], "a.py");
    assert_eq!(events[5]["metadata"]["completed"], 1);
    assert_eq!(
        events[6]["metadata"]["usage"]["reasoning_output_tokens"],
        23
    );
    for secret in ["skip.txt", "hidden-marker", "not stored"] {
        assert!(!json!(events).to_string().contains(secret));
    }
    Ok(())
}

#[tokio::test]
async fn auto_retention_preserves_manual_and_end_capture_while_stopping() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    fs::create_dir(&root)?;
    fs::write(root.join("file"), "one")?;
    fs::write(root.join(".env.local"), "nothing")?;
    fs::write(root.join("private.txt"), "-----BEGIN RSA PRIVATE KEY-----")?;
    let store = Store::open(&tmp.path().join("data"), Some(&root)).await?;
    let options = RecordingOptions {
        snapshot: true,
        keep: 1,
        triggers: vec!["start".into(), "end".into(), "before_edit".into()],
        ..Default::default()
    };
    let rec = Recorder::configured(store.clone(), &root, None, vec![], options.clone()).await?;
    let sid = rec.id.clone();
    let manual = checkpoint::create(&store, &sid, false, 1, 1).await?;
    options.trigger(&store, &sid, "before_edit").await?;
    assert_eq!(checkpoint::list(&store, &sid).await?.len(), 2);
    fs::write(root.join("file"), "two")?;
    store.stop(&sid).await?;
    rec.run(CancellationToken::new()).await?;
    let points = checkpoint::list(&store, &sid).await?;
    assert_eq!(points.len(), 2);
    assert!(points.iter().any(|x| x["id"] == manual["id"]));
    let id = points.iter().find(|x| x["snapshot"] == true).unwrap()["id"]
        .as_str()
        .unwrap();
    let manifest = checkpoint::inspect(&store, id).await?;
    assert_eq!(
        manifest["files"]["file"]["hash"],
        blake3::hash(b"two").to_hex().as_str()
    );
    assert!(manifest["files"]["private.txt"].is_null());
    assert!(manifest["issues"]["private.txt"].is_string());
    assert!(manifest["files"][".env.local"].is_null());
    let events = store.events(&sid, 0, 50).await?;
    assert!(events.iter().any(|e| e["kind"] == "checkpoint.reused"));
    assert!(events.iter().any(|e| e["kind"] == "checkpoint.expired"));
    assert_eq!(events.last().unwrap()["kind"], "session.ended");
    Ok(())
}

#[tokio::test]
async fn transient_lifetime_survives_a_single_scan_interval() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("data"), Some(&root)).await?;
    let rec = Recorder::start(store.clone(), &root, Some("antigravity"), vec![]).await?;
    let sid = rec.id.clone();
    for name in ["capture_ui.py", ".env.local"] {
        fs::write(root.join(name), "test")?;
        fs::remove_file(root.join(name))?;
    }
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    store.stop(&sid).await?;
    rec.run(CancellationToken::new()).await?;
    let events: Vec<Value> = store.events(&sid, 0, 100).await?;
    let fs: Vec<_> = events
        .iter()
        .filter(|e| e["source"] == "filesystem")
        .collect();
    assert_eq!(fs.len(), 2);
    assert_eq!(fs[0]["kind"], "file.created");
    assert_eq!(fs[1]["kind"], "file.deleted");
    assert_eq!(fs[1]["metadata"]["path"], "capture_ui.py");
    Ok(())
}
