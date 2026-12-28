use anyhow::Result;
use blackbox_core::{
    capsule, checkpoint, client, contract::Contract, guardian, memory, recovery, session::Recorder,
    store::Store, verify,
};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};
use tempfile::TempDir;

async fn setup() -> Result<(TempDir, PathBuf, Store, Recorder)> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("project");
    fs::create_dir(&root)?;
    let store = Store::open(&temp.path().join("private"), Some(&root)).await?;
    let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
    Ok((temp, root, store, rec))
}
fn contains(list: &Value, field: &str, key: &str) -> bool {
    list.as_array().unwrap().iter().any(|v| v[field] == key)
}

#[tokio::test]
async fn scope_rename_dependency_git_and_deduplication() -> Result<()> {
    let (tmp, _, store, rec) = setup().await?;
    let sid = &rec.id;
    let path = tmp.path().join("contract.json");
    Contract::create(&path)?;
    assert!(Contract::create(&path).is_err());
    fs::write(&path, r#"{"allowed":["../escape"]}"#)?;
    assert!(Contract::load(&path).is_err());
    let c: Contract = serde_json::from_value(
        json!({"allowed":["src"],"restricted":["src/private"],"protected":["src/private/Cargo.toml"],"max_files":1,"allow_create":false,"allow_delete":false,"allow_dependencies":false,"forbidden_git":["push"]}),
    )?;
    store
        .record(
            sid,
            "filesystem",
            "file.renamed",
            None,
            json!({"path":"src/private/Cargo.toml","from":"src2/main"}),
        )
        .await?;
    client::import(
        &store,
        sid,
        "generic",
        &br#"{"type":"command","command":"git push","exit_code":1}"#[..],
    )
    .await?;
    let preview = guardian::report(&store, sid, &c, false).await?;
    assert_eq!(preview["newly_recorded"], 0);
    for code in [
        "outside_scope",
        "restricted",
        "protected",
        "dependency",
        "creation",
        "deletion",
        "max_files",
        "git_reported",
    ] {
        assert!(contains(&preview["violations"], "code", code), "{code}");
    }
    assert_eq!(
        guardian::report(&store, sid, &c, true).await?["newly_recorded"],
        8
    );
    let again = guardian::report(&store, sid, &c, true).await?;
    assert_eq!(again["newly_recorded"], 0);
    assert_eq!(again["prior_violations"].as_array().unwrap().len(), 8);
    Ok(())
}

#[tokio::test]
async fn independent_checks_regression_and_stale_evidence() -> Result<()> {
    let (_temp, root, store, rec) = setup().await?;
    let sid = &rec.id;
    let argv = vec![
        "git".into(),
        "diff".into(),
        "--no-index".into(),
        "--exit-code".into(),
        "a".into(),
        "b".into(),
    ];
    let c = Contract {
        required: vec![argv.clone(), vec!["git".into(), "status".into()]],
        repeats: 2,
        ..Contract::default()
    };
    fs::write(root.join("a"), "same")?;
    fs::write(root.join("b"), "same")?;
    client::import(
        &store,
        sid,
        "generic",
        &br#"{"type":"verification","command":"git status","exit_code":0}"#[..],
    )
    .await?;
    assert_eq!(
        verify::verify(&store, sid, &argv, false, false, 10).await?["status"],
        "passed"
    );
    let pass = guardian::report(&store, sid, &c, false).await?;
    assert_eq!(pass["required"][0]["state"], "passed");
    assert_eq!(pass["required"][1]["state"], "missing");
    fs::write(root.join("b"), "different")?;
    store
        .record(
            sid,
            "filesystem",
            "file.modified",
            None,
            json!({"path":"b"}),
        )
        .await?;
    let cp = checkpoint::create(&store, sid, false, 2, 2).await?;
    assert_eq!(
        guardian::report(&store, sid, &c, false).await?["required"][0]["state"],
        "stale"
    );
    for _ in 0..2 {
        assert_eq!(
            verify::verify(&store, sid, &argv, false, false, 10).await?["exit_code"],
            1
        );
    }
    let report = guardian::report(&store, sid, &c, false).await?;
    assert_eq!(report["signals"][0]["kind"], "pass_to_fail");
    assert_eq!(report["signals"][0]["checkpoint"], cp["id"]);
    assert!(contains(
        &report["possible_loops"],
        "kind",
        "failed_verification"
    ));
    assert_eq!(report["required"][0]["state"], "not_passed");
    Ok(())
}

#[tokio::test]
async fn loop_thresholds_time_window_and_progress() -> Result<()> {
    let (_temp, _, store, rec) = setup().await?;
    let c = Contract {
        repeats: 2,
        tool_limit: 3,
        window_seconds: 5,
        ..Contract::default()
    };
    let sid = &rec.id;
    let call = || {
        store.record(
            sid,
            "mcp_gateway",
            "mcp.tool_called",
            None,
            json!({"server":"lab","tool":"echo","arguments_hash":"one"}),
        )
    };
    call().await?;
    sqlx::query("UPDATE events SET at_ms=1 WHERE kind='mcp.tool_called'")
        .execute(&store.db)
        .await?;
    call().await?;
    assert_eq!(
        guardian::report(&store, sid, &c, false).await?["possible_loops"],
        json!([])
    );
    for _ in 0..2 {
        store
            .record(
                sid,
                "filesystem",
                "file.modified",
                None,
                json!({"path":"a"}),
            )
            .await?;
        call().await?;
    }
    assert!(!contains(
        &guardian::report(&store, sid, &c, false).await?["possible_loops"],
        "kind",
        "identical_mcp"
    ));
    for _ in 0..2 {
        call().await?;
        client::import(
            &store,
            sid,
            "generic",
            &br#"{"type":"command","command":"test","exit_code":1}"#[..],
        )
        .await?;
    }
    let report = guardian::report(&store, sid, &c, false).await?;
    for kind in [
        "repeated_edits",
        "identical_mcp",
        "tool_volume",
        "failed_command",
        "failures_without_progress",
    ] {
        assert!(contains(&report["possible_loops"], "kind", kind), "{kind}");
    }
    Ok(())
}
#[tokio::test]
async fn adapters_minimize_data_and_capsule_omits_private_fields() -> Result<()> {
    let (tmp, root, store, rec) = setup().await?;
    assert_eq!(client::capabilities().as_array().unwrap().len(), 7);
    for (agent, v) in [
        (
            "antigravity",
            json!({"hookEventName":"PostToolUse","toolCall":{"name":"run_command","args":{"CommandLine":"private-marker"}},"error":"private-marker"}),
        ),
        (
            "copilot",
            json!({"hook_event_name":"PostToolUseFailure","tool_name":"Bash","tool_input":{"command":"private-marker"}}),
        ),
        (
            "windsurf",
            json!({"agent_action_name":"post_run_command","tool_info":{"command_line":"private-marker"}}),
        ),
        (
            "cursor",
            json!({"hook_event_name":"afterShellExecution","command":"private-marker"}),
        ),
        (
            "claude",
            json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"private-marker"}}]}}),
        ),
        (
            "codex",
            json!({"type":"turn.completed","usage":{"input_tokens":14,"unknown":"private-marker"}}),
        ),
        (
            "generic",
            json!({"type":"error","message":"private-marker"}),
        ),
    ] {
        assert_eq!(
            client::import(&store, &rec.id, agent, v.to_string().as_bytes()).await?["recorded"],
            1
        );
    }
    let text = json!(store.events(&rec.id, 0, 20).await?).to_string();
    assert!(!text.contains("private-marker"));
    assert!(text.contains("input_tokens"));
    fs::write(root.join("private-marker"), "private-marker")?;
    checkpoint::create(&store, &rec.id, true, 2, 2).await?;
    store
        .record(
            &rec.id,
            "filesystem",
            "file.created",
            None,
            json!({"path":"private-marker"}),
        )
        .await?;
    verify::verify(
        &store,
        &rec.id,
        &["git".into(), "private-marker".into()],
        true,
        true,
        10,
    )
    .await?;
    guardian::report(
        &store,
        &rec.id,
        &Contract {
            allow_create: false,
            ..Contract::default()
        },
        true,
    )
    .await?;
    let file = tmp.path().join("index.json");
    capsule::export(&store, &rec.id, &file).await?;
    assert!(capsule::export(&store, &rec.id, &file).await.is_err());
    let v = capsule::inspect(&file)?;
    assert!(!v.to_string().contains("private-marker"));
    assert_eq!(v["violations"][0]["code"], "creation");
    assert_eq!(v["verification"][0]["runs"][0]["status"], "failed");
    fs::write(&file, r#"{"format":"blackbox-recovery","version":23}"#)?;
    assert!(capsule::inspect(&file).is_err());
    Ok(())
}

#[tokio::test]
async fn notes_follow_project_identity() -> Result<()> {
    let (_tmp, root, store, rec) = setup().await?;
    let other = Recorder::start(store.clone(), &root, None, vec![]).await?;
    let v = memory::save(&store, &rec.id, None, "error", "Unicode Ø").await?;
    let key = v["id"].as_str().unwrap();
    memory::save(&store, &other.id, Some(key), "fix", "Fixed Ø").await?;
    assert_eq!(
        memory::list(&store, &rec.id, "fixed", 0).await?[0]["body"],
        "Fixed Ø"
    );
    sqlx::query("UPDATE sessions SET root_identity='different' WHERE id=?")
        .bind(&other.id)
        .execute(&store.db)
        .await?;
    assert!(memory::delete(&store, &other.id, key).await.is_err());
    assert_eq!(memory::list(&store, &other.id, "", 0).await?, json!([]));
    memory::delete(&store, &rec.id, key).await?;
    assert_eq!(memory::list(&store, &rec.id, "", 0).await?, json!([]));
    Ok(())
}

#[tokio::test]
async fn recovery_rejects_links_hash_only_traversal_and_replaced_roots() -> Result<()> {
    let (tmp, root, store, rec) = setup().await?;
    let path = "nested/doc.txt";
    let file = root.join(path);
    fs::create_dir(root.join("nested"))?;
    fs::write(&file, "old")?;
    let h = checkpoint::create(&store, &rec.id, false, 2, 2).await?;
    assert!(
        recovery::preview(&store, h["id"].as_str().unwrap(), path, true)
            .await
            .is_err()
    );
    let point = checkpoint::create(&store, &rec.id, true, 2, 2).await?;
    let p = point["id"].as_str().unwrap();
    assert_eq!(
        recovery::list(&store, &rec.id).await?["points"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    for bad in [
        "../doc.txt",
        "C:/doc.txt",
        "a\\doc.txt",
        "file:stream",
        ".git/config",
        "CON",
        "file.",
    ] {
        sqlx::query("INSERT INTO checkpoint_files SELECT checkpoint_id,?,hash,size,blob_hash FROM checkpoint_files WHERE checkpoint_id=? AND path=?").bind(bad).bind(p).bind(path).execute(&store.db).await?;
        assert!(recovery::preview(&store, p, bad, false).await.is_err());
    }
    let outside = tmp.path().join("outside");
    fs::create_dir(&outside)?;
    fs::hard_link(&file, outside.join("doc.txt"))?;
    assert!(recovery::preview(&store, p, path, true).await.is_err());
    fs::remove_file(&file)?;
    fs::remove_dir(root.join("nested"))?;
    #[cfg(windows)]
    assert!(std::process::Command::new("powershell.exe").args(["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:BB_LINK -Target $env:BB_OUTSIDE | Out-Null"]).env("BB_LINK",root.join("nested")).env("BB_OUTSIDE",&outside).status()?.success());
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, root.join("nested"))?;
    assert!(recovery::preview(&store, p, path, true).await.is_err());
    assert_eq!(fs::read(outside.join("doc.txt"))?, b"old");
    sqlx::query("UPDATE sessions SET root_identity=NULL")
        .execute(&store.db)
        .await?;
    assert!(recovery::preview(&store, p, path, true).await.is_err());
    Ok(())
}
#[cfg(windows)]
#[tokio::test]
async fn recovery_confirm_conflict_safety_copy_and_deleted_unicode() -> Result<()> {
    let (_tmp, root, store, rec) = setup().await?;
    let name = "é文.txt";
    let file = root.join(name);
    fs::write(&file, "old")?;
    let cp = checkpoint::create(&store, &rec.id, true, 2, 2).await?;
    let point = cp["id"].as_str().unwrap();
    store.end(&rec.id, "stopped").await?;
    fs::write(&file, "longer user work")?;
    let preview = recovery::preview(&store, point, name, true).await?;
    assert_eq!(preview["conflict"], true);
    assert_eq!(preview["current"]["text"], "longer user work");
    let token = preview["token"].as_str().unwrap();
    assert!(
        recovery::apply(&store, point, name, token, false)
            .await
            .is_err()
    );
    fs::write(&file, "newer work")?;
    assert!(
        recovery::apply(&store, point, name, token, true)
            .await
            .is_err()
    );
    assert_eq!(fs::read(&file)?, b"newer work");
    let preview = recovery::preview(&store, point, name, false).await?;
    let token = preview["token"].as_str().unwrap();
    let writer = fs::OpenOptions::new().write(true).open(&file)?;
    assert!(
        recovery::apply(&store, point, name, token, true)
            .await
            .is_err()
    );
    drop(writer);
    let applied = recovery::apply(&store, point, name, token, true).await?;
    assert_eq!(fs::read(&file)?, b"old");
    let undo = applied["safety_point"].as_str().unwrap();
    let preview = recovery::preview(&store, undo, name, true).await?;
    assert_eq!(preview["snapshot"]["text"], "newer work");
    recovery::apply(&store, undo, name, preview["token"].as_str().unwrap(), true).await?;
    assert_eq!(fs::read(&file)?, b"newer work");
    fs::remove_file(&file)?;
    let preview = recovery::preview(&store, point, name, false).await?;
    assert_eq!(preview["action"], "create");
    recovery::apply(
        &store,
        point,
        name,
        preview["token"].as_str().unwrap(),
        true,
    )
    .await?;
    assert_eq!(fs::read(&file)?, b"old");
    Ok(())
}

#[tokio::test]
async fn migration_from_schema_two_keeps_ambiguous_results_unconfirmed() -> Result<()> {
    use sqlx::{SqlitePool, migrate::Migrator, sqlite::SqliteConnectOptions};
    let temp = tempfile::tempdir()?;
    let dir = temp.path().join("records");
    let scripts = temp.path().join("legacy");
    fs::create_dir(&dir)?;
    fs::create_dir(&scripts)?;
    fs::write(
        scripts.join("0001_recordings.sql"),
        include_bytes!("../migrations/0001_recordings.sql"),
    )?;
    fs::write(
        scripts.join("0002_session_root_identity.sql"),
        include_bytes!("../migrations/0002_session_root_identity.sql"),
    )?;
    let pool = SqlitePool::connect_with(
        SqliteConnectOptions::new()
            .filename(dir.join("blackbox.sqlite3"))
            .create_if_missing(true),
    )
    .await?;
    Migrator::new(scripts.as_path()).await?.run(&pool).await?;
    sqlx::query("INSERT INTO projects VALUES(1,'old')")
        .execute(&pool)
        .await?;
    sqlx::query("INSERT INTO sessions VALUES('s',1,NULL,10,20,'stopped','[]','{}','1:2')")
        .execute(&pool)
        .await?;
    for (id, args) in [("v1", Value::Null), ("v2", json!(["test"]))] {
        let data = json!({"command":{"program":"cargo","arguments":args,"argument_count":1},"status":"passed","exit_code":0});
        sqlx::query("INSERT INTO events(session_id,at_ms,source,kind,correlation,metadata) VALUES('s',15,'verification','verification.finished',?,?)").bind(id).bind(data.to_string()).execute(&pool).await?;
    }
    pool.close().await;
    let store = Store::open(&dir, None).await?;
    assert_eq!(store.schema_version().await?, 4);
    let c = Contract {
        required: vec![
            vec!["cargo".into(), "build".into()],
            vec!["cargo".into(), "test".into()],
        ],
        ..Default::default()
    };
    let r = guardian::report(&store, "s", &c, false).await?;
    assert_eq!(r["required"][0]["state"], "missing");
    assert_eq!(r["required"][1]["state"], "passed");
    assert_eq!(r["independent_verification"].as_array().unwrap().len(), 2);
    Ok(())
}

#[tokio::test]
async fn manifest_only_evidence_and_unknown_verification_do_not_pass() -> Result<()> {
    let (_tmp, root, store, rec) = setup().await?;
    let sid = &rec.id;
    let command = json!({"program":"git","argument_count":1,"arguments":["--version"]});
    checkpoint::create(&store, sid, false, 1, 1).await?;
    fs::write(root.join("Cargo.toml"), "example")?;
    checkpoint::create(&store, sid, false, 1, 1).await?;
    let c = Contract {
        allow_dependencies: false,
        allow_git_ref_change: false,
        required: vec![vec!["git".into(), "--version".into()]],
        ..Default::default()
    };
    store
        .record(
            sid,
            "git",
            "git.final_refs",
            None,
            json!({"available":true,"head_changed":true}),
        )
        .await?;
    verify::verify(&store, sid, &c.required[0], false, false, 10).await?;
    store
        .record(
            sid,
            "verification",
            "verification.started",
            Some("late"),
            json!({"command":command}),
        )
        .await?;
    let pending = guardian::report(&store, sid, &c, false).await?;
    assert_eq!(pending["required"][0]["state"], "not_passed");
    store
        .record(
            sid,
            "recorder",
            "verification.outcome_unknown",
            Some("late"),
            json!({}),
        )
        .await?;
    let r = guardian::report(&store, sid, &c, false).await?;
    assert_eq!(r["independent_verification"][0]["last"], "outcome_unknown");
    assert!(contains(&r["violations"], "code", "git_refs"));
    assert!(contains(&r["violations"], "code", "dependency"));
    assert_eq!(r["files"][0]["source"], "checkpoint");
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn new_file_after_preview_and_damaged_snapshot_are_never_overwritten() -> Result<()> {
    let (_tmp, root, store, rec) = setup().await?;
    let path = root.join("note");
    fs::write(&path, b"original")?;
    let cp = checkpoint::create(&store, &rec.id, true, 1, 1).await?;
    let point = cp["id"].as_str().unwrap();
    fs::remove_file(&path)?;
    let preview = recovery::preview(&store, point, "note", false).await?;
    fs::write(&path, b"user work")?;
    assert!(
        recovery::apply(
            &store,
            point,
            "note",
            preview["token"].as_str().unwrap(),
            true
        )
        .await
        .is_err()
    );
    let latest = recovery::preview(&store, point, "note", false).await?;
    sqlx::query("UPDATE blobs SET data=x'00'")
        .execute(&store.db)
        .await?;
    assert!(
        recovery::apply(
            &store,
            point,
            "note",
            latest["token"].as_str().unwrap(),
            true
        )
        .await
        .is_err()
    );
    assert_eq!(fs::read(path)?, b"user work");
    Ok(())
}
#[tokio::test]
async fn multiline_native_hook_and_claude_stream_separate_tool_errors_from_usage() -> Result<()> {
    let (_tmp, _root, store, rec) = setup().await?;
    let hook = json!({"hookEventName":"PostToolUse","toolCall":{"name":"write_file","args":{"data":"private-test"}},"result":"private-test"});
    assert_eq!(
        client::import_hook(
            &store,
            &rec.id,
            "antigravity",
            serde_json::to_string_pretty(&hook)?.as_bytes()
        )
        .await?,
        json!({})
    );
    let stream=[
        json!({"type":"system","subtype":"init"}),
        json!({"type":"assistant","message":{"content":[{"type":"text","text":"private-test"},{"type":"tool_use","name":"Bash","input":{"command":"private-test"},"id":"tool-1"}]}}),
        json!({"type":"user","message":{"content":[{"type":"tool_result","is_error":true,"content":"private-test","tool_use_id":"tool-1"}]}}),
        json!({"type":"result","is_error":false,"usage":{"input_tokens":145,"output_tokens":21},"result":"private-test"})
    ].map(|v|v.to_string()).join("\n");
    assert_eq!(
        client::import(&store, &rec.id, "claude", stream.as_bytes()).await?["recorded"],
        4
    );
    let r = guardian::report(&store, &rec.id, &Contract::default(), false).await?;
    assert_eq!(r["errors"][0]["source"], "claude_reported");
    assert_eq!(
        r["agent_reported"][4]["metadata"]["usage"]["output_tokens"],
        21
    );
    assert_eq!(r["independent_verification"], json!([]));
    assert!(!r.to_string().contains("private-test"));
    Ok(())
}
