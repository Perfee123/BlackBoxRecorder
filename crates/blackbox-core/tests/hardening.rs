use anyhow::Result;
use blackbox_core::{
    backend, capsule, checkpoint, client,
    contract::{self, Contract},
    guardian, memory, recovery,
    session::Recorder,
    storage,
    store::Store,
    verify,
};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};
use tempfile::TempDir;

async fn setup() -> Result<(TempDir, PathBuf, Store, Recorder)> {
    fixture(false).await
}
async fn fixture(plaintext: bool) -> Result<(TempDir, PathBuf, Store, Recorder)> {
    let tmp = tempfile::tempdir()?;
    let project = tmp.path().join("project");
    fs::create_dir(&project)?;
    let store =
        Store::open_with_privacy(&tmp.path().join("records"), Some(&project), plaintext).await?;
    let rec = Recorder::start(store.clone(), &project, None, vec![]).await?;
    Ok((tmp, project, store, rec))
}
#[cfg(windows)]
#[tokio::test]
async fn dpapi_migration_and_protected_writes_cover_every_copy() -> Result<()> {
    let (tmp, root, store, rec) = fixture(true).await?;
    let secret = "BBR_PRIVATE_99";
    fs::write(root.join("a"), secret)?;
    let cp = checkpoint::create(&store, &rec.id, true, 1, 1).await?;
    memory::save(&store, &rec.id, None, "lesson", secret).await?;
    store
        .record(
            &rec.id,
            "mcp_gateway",
            "mcp.tool_response",
            Some("r"),
            json!({"payload":{"content":[secret],"structuredContent":{"count":7,"key":secret}}}),
        )
        .await?;
    let argv = vec!["git".to_string(), secret.into()];
    verify::verify(&store, &rec.id, &argv, true, true, 10).await?;
    assert!(storage::encrypt(&store, true).await.is_err());
    store.end(&rec.id, "stopped").await?;
    assert!(storage::encrypt(&store, false).await.is_err());
    assert_eq!(storage::encrypt(&store, true).await?["protection"], "dpapi");
    let reopened = Store::open(&tmp.path().join("records"), None).await?;
    assert_eq!(
        verify::results(&reopened, &rec.id).await?[0]["command"]["arguments"][0],
        secret
    );
    assert_eq!(
        memory::list(&reopened, &rec.id, "private", 0).await?[0]["body"],
        secret
    );
    assert_eq!(
        recovery::preview(&reopened, cp["id"].as_str().unwrap(), "a", true).await?["snapshot"]["text"],
        secret
    );
    let mock = blackbox_core::mock::sanitized(&reopened, &rec.id, "r").await?;
    assert_eq!(mock["count"], 7);
    assert!(!mock.to_string().contains(secret));
    let next = Recorder::start(store.clone(), &root, None, vec![]).await?;
    fs::write(root.join("b"), format!("second {secret}"))?;
    memory::save(&store, &next.id, None, "lesson", secret).await?;
    checkpoint::create(&store, &next.id, true, 1, 1).await?;
    verify::verify(&store, &next.id, &argv, true, true, 10).await?;
    store
        .record(
            &next.id,
            "mcp_gateway",
            "mcp.tool_called",
            None,
            json!({"payload":{"key":secret}}),
        )
        .await?;
    for sql in [
        "SELECT count(*) FROM blobs WHERE protected=0 OR instr(data,cast(? AS BLOB))>0",
        "SELECT count(*) FROM events WHERE instr(metadata,?)>0",
        "SELECT count(*) FROM verification_results WHERE instr(command,?)>0 OR output IS NOT NULL OR sealed IS NULL",
        "SELECT count(*) FROM project_memory WHERE instr(body,?)>0 OR sealed IS NULL",
    ] {
        assert_eq!(
            sqlx::query_scalar::<_, i64>(sql)
                .bind(secret)
                .fetch_one(&store.db)
                .await?,
            0,
            "{sql}"
        );
    }
    let archive = tmp.path().join("sealed");
    let opts = capsule::Options {
        point: Some(cp["id"].as_str().unwrap().into()),
        paths: vec!["a".into()],
        encrypt: true,
        ..Default::default()
    };
    capsule::export_selected(&store, &rec.id, &archive, &opts).await?;
    assert_eq!(capsule::inspect(&archive)?["encrypted"], true);
    let mut bytes = fs::read(&archive)?;
    let i = bytes.len() / 2;
    bytes[i] ^= 1;
    fs::write(&archive, bytes)?;
    assert!(capsule::inspect(&archive).is_err());
    Ok(())
}

#[tokio::test]
async fn standalone_transfer_import_never_writes_files() -> Result<()> {
    let (tmp, root, store, rec) = setup().await?;
    fs::create_dir(root.join("src"))?;
    fs::write(root.join("src/保存.txt"), "hello")?;
    let cp = checkpoint::create(&store, &rec.id, true, 1, 1).await?;
    let archive = tmp.path().join("capsule");
    let opts = capsule::Options {
        point: Some(cp["id"].as_str().unwrap().into()),
        paths: vec!["src/保存.txt".into()],
        ..Default::default()
    };
    capsule::export_selected(&store, &rec.id, &archive, &opts).await?;
    let (_tmp, dest, other, rec2) = setup().await?;
    let index = capsule::inspect(&archive)?;
    let token = index["token"].as_str().unwrap();
    for (t, confirm) in [(token, false), ("wrong", true)] {
        assert!(
            capsule::import(&other, &rec2.id, &archive, 8, t, confirm)
                .await
                .is_err()
        );
    }
    let import = capsule::import(&other, &rec2.id, &archive, 8, token, true).await?;
    assert!(!dest.join("src").exists());
    let id = import["imported"][0]["point"].as_str().unwrap();
    let preview = recovery::preview(&other, id, "src/保存.txt", true).await?;
    assert_eq!(preview["needs_parents"], true);
    assert_eq!(preview["snapshot"]["text"], "hello");
    #[cfg(windows)]
    {
        let token = preview["token"].as_str().unwrap();
        assert!(
            recovery::apply(&other, id, "src/保存.txt", token, true)
                .await
                .is_err()
        );
        assert!(!dest.join("src").exists());
        recovery::apply_one(&other, id, "src/保存.txt", token, true, true).await?;
        assert_eq!(fs::read(dest.join("src/保存.txt"))?, b"hello");
    }
    let original: Value = serde_json::from_slice(&fs::read(&archive)?)?;
    for bad in [
        "../escape",
        "C:/bad",
        "CON",
        ".git/config",
        "file:ads",
        "NUL.txt",
        "a\\b",
    ] {
        let mut value = original.clone();
        value["files"][0]["path"] = json!(bad);
        // Recompute the manifest hash to exercise path validation independently.
        let manifest = json!([
            value["format"],
            2,
            value["point"],
            value["evidence"],
            value["files"]
        ]);
        value["digest"] = json!(
            blake3::hash(&serde_json::to_vec(&manifest)?)
                .to_hex()
                .to_string()
        );
        fs::write(&archive, value.to_string())?;
        assert!(capsule::inspect(&archive).is_err());
    }
    fs::File::create(&archive)?.set_len(1_048_577)?;
    assert!(capsule::inspect_with_limit(&archive, 1).is_err());
    Ok(())
}

#[tokio::test]
async fn observe_enforce_approve_and_attribution() -> Result<()> {
    let (_tmp, _root, store, rec) = setup().await?;
    let sid = &rec.id;
    let rules = json!({"protected":["config"],"forbidden_git":["commit","push"],"allow_delete":false,"allow_dependencies":false,"block_destructive":true});
    let agy = json!({"hookEventName":"PreToolUse","conversationId":"reported-1","toolCall":{"name":"write_file","args":{"Path":"config/data","Content":"private"}}});
    contract::bind(&store, sid, serde_json::from_value(rules.clone())?).await?;
    let observed =
        client::handle_hook(&store, sid, "antigravity", agy.to_string().as_bytes()).await?;
    assert!(observed.warning.is_some());
    assert_eq!(observed.output, json!({}));
    let mut policy: Contract = serde_json::from_value(rules)?;
    policy.mode = contract::Mode::Enforce;
    contract::bind(&store, sid, policy.clone()).await?;
    assert_eq!(
        client::import_hook(&store, sid, "antigravity", agy.to_string().as_bytes()).await?["decision"],
        "deny"
    );
    for cmd in ["git commit -m x", "git push", "rm file", "npm install"] {
        let request =
            json!({"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":cmd}});
        assert_eq!(
            client::import_hook(&store, sid, "codex", request.to_string().as_bytes()).await?["hookSpecificOutput"]
                ["permissionDecision"],
            "deny"
        );
    }
    policy.response = contract::Response::RequireApproval;
    contract::bind(&store, sid, policy).await?;
    let edit = json!({"hook_event_name":"PreToolUse","tool_name":"Edit","tool_input":{"file_path":"config/data"}});
    assert_eq!(
        client::import_hook(&store, sid, "claude", edit.to_string().as_bytes()).await?["hookSpecificOutput"]
            ["permissionDecision"],
        "ask"
    );
    assert_eq!(
        client::import_hook(&store, sid, "copilot", edit.to_string().as_bytes()).await?["permissionDecision"],
        "ask"
    );
    let wind =
        json!({"agent_action_name":"pre_run_command","tool_info":{"command_line":"git push"}});
    assert_eq!(
        client::handle_hook(&store, sid, "windsurf", wind.to_string().as_bytes())
            .await?
            .exit_code,
        2
    );
    let cursor = json!({"hook_event_name":"beforeShellExecution","command":"git push"});
    assert_eq!(
        client::handle_hook(&store, sid, "cursor", cursor.to_string().as_bytes())
            .await?
            .exit_code,
        2
    );
    let mut denied = agy.clone();
    denied["toolCall"]["args"]["Path"] = json!("config/denied");
    client::import_hook(&store, sid, "antigravity", denied.to_string().as_bytes()).await?;
    let mut done = agy;
    done["hookEventName"] = json!("PostToolUse");
    client::import_hook(&store, sid, "antigravity", done.to_string().as_bytes()).await?;
    for path in ["config/data", "config/denied"] {
        store
            .record(
                sid,
                "filesystem",
                "file.modified",
                None,
                json!({"path":path}),
            )
            .await?;
    }
    let report = guardian::report(&store, sid, &Contract::default(), false).await?;
    assert_eq!(report["files"][0]["attribution"], "correlated");
    assert_eq!(report["files"][1]["attribution"], "unknown");
    assert!(!report.to_string().contains("private"));
    assert!(!backend::agents(&store, sid).await?.is_empty());
    Ok(())
}
#[tokio::test]
async fn expiry_preserves_live_data_and_rejects_stale_selection() -> Result<()> {
    let (_tmp, root, store, rec) = setup().await?;
    fs::write(root.join("a"), "shared")?;
    checkpoint::create(&store, &rec.id, true, 1, 1).await?;
    store.end(&rec.id, "stopped").await?;
    sqlx::query("UPDATE sessions SET ended_ms=1")
        .execute(&store.db)
        .await?;
    let live = Recorder::start(store.clone(), &root, None, vec![]).await?;
    let cp = checkpoint::create(&store, &live.id, true, 1, 1).await?;
    storage::retention(&store, 7).await?;
    let preview = storage::cleanup(&store, None, false).await?;
    assert_eq!(preview["sessions"], json!([rec.id]));
    assert!(storage::cleanup(&store, Some("stale"), true).await.is_err());
    assert!(store.session(&rec.id).await.is_ok());
    storage::cleanup(&store, preview["token"].as_str(), true).await?;
    assert!(store.session(&rec.id).await.is_err());
    assert_eq!(
        recovery::preview(&store, cp["id"].as_str().unwrap(), "a", true).await?["snapshot"]["text"],
        "shared"
    );
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn readonly_destination_survives_replacement_attempt() -> Result<()> {
    let (_tmp, root, store, rec) = setup().await?;
    let target = root.join("readonly");
    fs::write(&target, "old")?;
    let cp = checkpoint::create(&store, &rec.id, true, 1, 1).await?;
    fs::write(&target, "recent")?;
    let point = cp["id"].as_str().unwrap();
    let p = recovery::preview(&store, point, "readonly", false).await?;
    let original = fs::metadata(&target)?.permissions();
    let mut permissions = original.clone();
    permissions.set_readonly(true);
    fs::set_permissions(&target, permissions)?;
    let result = recovery::apply(
        &store,
        point,
        "readonly",
        p["token"].as_str().unwrap(),
        true,
    )
    .await;
    assert!(result.is_err());
    assert!(fs::metadata(&target)?.permissions().readonly());
    fs::set_permissions(&target, original)?;
    assert_eq!(fs::read(target)?, b"recent");
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
#[ignore = "requires Windows symbolic-link privilege or Developer Mode"]
async fn reject_symlink_swap() -> Result<()> {
    let (tmp, root, store, rec) = setup().await?;
    let target = root.join("file");
    fs::write(&target, "old")?;
    let cp = checkpoint::create(&store, &rec.id, true, 1, 1).await?;
    fs::write(&target, "recent")?;
    let point = cp["id"].as_str().unwrap();
    let p = recovery::preview(&store, point, "file", false).await?;
    let outside = tmp.path().join("outside");
    fs::rename(&target, &outside)?;
    std::os::windows::fs::symlink_file(&outside, &target)?;
    assert!(
        recovery::apply(&store, point, "file", p["token"].as_str().unwrap(), true)
            .await
            .is_err()
    );
    assert_eq!(fs::read(outside)?, b"recent");
    Ok(())
}

#[tokio::test]
async fn compare_contexts_cooldown_and_paged_stream() -> Result<()> {
    let (_tmp, _root, store, rec) = setup().await?;
    let sid = &rec.id;
    let stop = tokio_util::sync::CancellationToken::new();
    let mut stream = backend::subscribe(store.clone(), sid.clone(), 0, 1, stop.clone()).await?;
    for (id, ctx, status) in [
        ("1", "tool-a", "passed"),
        ("2", "tool-b", "failed"),
        ("3", "tool-a", "failed"),
    ] {
        let data =
            json!({"cwd":"root","command":{"argv_hash":"same","context_hash":ctx},"status":status});
        for kind in ["verification.started", "verification.finished"] {
            store
                .record(sid, "verification", kind, Some(id), data.clone())
                .await?;
        }
    }
    for i in 0..8 {
        store.record(sid,"filesystem","file.modified",None,json!({"path":"file","before":{"hash":(i%2).to_string()},"after":{"hash":((i+1)%2).to_string()}})).await?;
    }
    let mut cursor = 0;
    for _ in 0..10 {
        let page = tokio::time::timeout(std::time::Duration::from_secs(5), stream.recv())
            .await?
            .unwrap()?;
        assert_eq!(page.events.len(), 1);
        assert!(page.after > cursor);
        cursor = page.after;
    }
    stop.cancel();
    let r = guardian::report(
        &store,
        sid,
        &Contract {
            repeats: 2,
            ..Default::default()
        },
        false,
    )
    .await?;
    let signals: Vec<_> = r["signals"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|s| s["kind"] == "pass_to_fail")
        .collect();
    assert_eq!(signals.len(), 1);
    assert_eq!(r["independent_verification"].as_array().unwrap().len(), 2);
    let alerts: Vec<_> = r["possible_loops"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|s| s["kind"] == "oscillation")
        .collect();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0]["confidence"], "high");
    Ok(())
}
#[tokio::test]
async fn fresh_store_disk_and_portable_authenticated_transfer() -> Result<()> {
    let (tmp, root, store, rec) = setup().await?;
    let secret = "confidential_fixture_marker_338b36";
    fs::write(root.join("entry"), secret)?;
    let cp = checkpoint::create(&store, &rec.id, true, 1, 1).await?;
    let id = cp["id"].as_str().unwrap();
    memory::save(&store, &rec.id, None, "lesson", secret).await?;
    store
        .record(
            &rec.id,
            "mcp_gateway",
            "mcp.tool_called",
            None,
            json!({"payload":{"data":secret}}),
        )
        .await?;
    verify::verify(
        &store,
        &rec.id,
        &["git".into(), secret.into()],
        true,
        true,
        10,
    )
    .await?;
    // Windows locks the SHM coordination region. Inspect the two content files.
    for file in ["blackbox.sqlite3", "blackbox.sqlite3-wal"] {
        let path = store.dir.join(file);
        {
            assert!(
                !fs::read(&path)?
                    .windows(secret.len())
                    .any(|w| w == secret.as_bytes()),
                "leak in {}",
                path.display()
            );
        }
    }
    let key = [42; 32];
    let archive = tmp.path().join("archive");
    let opts = capsule::Options {
        point: Some(id.into()),
        paths: vec!["entry".into()],
        ..Default::default()
    };
    capsule::export_keyed(&store, &rec.id, &archive, &opts, Some(&key)).await?;
    assert!(capsule::inspect(&archive).is_err());
    assert!(capsule::inspect_keyed(&archive, 8, Some(&[13; 32])).is_err());
    let preview = capsule::inspect_keyed(&archive, 8, Some(&key))?;
    let (_tmp, dest, other, target) = setup().await?;
    let result = capsule::import_keyed(
        &other,
        &target.id,
        &archive,
        8,
        preview["token"].as_str().unwrap(),
        true,
        Some(&key),
    )
    .await?;
    assert!(!dest.join("entry").exists());
    assert_eq!(
        recovery::preview(
            &other,
            result["imported"][0]["point"].as_str().unwrap(),
            "entry",
            true
        )
        .await?["snapshot"]["text"],
        secret
    );
    let mut bytes = fs::read(&archive)?;
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&archive, bytes)?;
    assert!(capsule::inspect_keyed(&archive, 8, Some(&key)).is_err());
    let mut b: Vec<u8> = sqlx::query_scalar("SELECT data FROM blobs")
        .fetch_one(&store.db)
        .await?;
    *b.last_mut().unwrap() ^= 1;
    sqlx::query("UPDATE blobs SET data=?")
        .bind(b)
        .execute(&store.db)
        .await?;
    assert!(recovery::preview(&store, id, "entry", true).await.is_err());
    for sql in [
        "UPDATE storage_settings SET probe=x'1234'",
        "UPDATE storage_settings SET probe=NULL",
    ] {
        sqlx::query(sql).execute(&store.db).await?;
        assert!(Store::open(&store.dir, None).await.is_err());
    }
    Ok(())
}
#[tokio::test]
async fn interrupted_conversion_rolls_back_every_table() -> Result<()> {
    let (_tmp, root, store, rec) = fixture(true).await?;
    fs::write(root.join("a"), "preserve")?;
    checkpoint::create(&store, &rec.id, true, 1, 1).await?;
    memory::save(&store, &rec.id, None, "lesson", "private").await?;
    store.end(&rec.id, "stopped").await?;
    sqlx::query("CREATE TRIGGER abort_conversion BEFORE UPDATE ON project_memory BEGIN SELECT RAISE(ABORT,'injected failure'); END").execute(&store.db).await?;
    assert!(storage::encrypt(&store, true).await.is_err());
    let reopened = Store::open(&store.dir, None).await?;
    assert_eq!(storage::usage(&reopened).await?["protection"], "plaintext");
    let b: Vec<u8> = sqlx::query_scalar("SELECT data FROM blobs WHERE protected=0")
        .fetch_one(&reopened.db)
        .await?;
    assert_eq!(b, b"preserve");
    Ok(())
}
#[cfg(windows)]
#[tokio::test]
async fn swapped_name_and_replaced_empty_parent_invalidate_preview() -> Result<()> {
    let (_tmp, root, store, rec) = setup().await?;
    let dir = root.join("src");
    fs::create_dir(&dir)?;
    let path = dir.join("file");
    fs::write(&path, "snapshot")?;
    let cp = checkpoint::create(&store, &rec.id, true, 1, 1).await?;
    let point = cp["id"].as_str().unwrap();
    fs::write(&path, "user")?;
    let p = recovery::preview(&store, point, "src/file", false).await?;
    fs::rename(&path, root.join("older"))?;
    fs::write(&path, "user")?;
    assert!(
        recovery::apply(
            &store,
            point,
            "src/file",
            p["token"].as_str().unwrap(),
            true
        )
        .await
        .is_err()
    );
    assert_eq!(fs::read(&path)?, b"user");
    fs::rename(&path, root.join("newer"))?;
    let p = recovery::preview(&store, point, "src/file", false).await?;
    fs::rename(&dir, root.join("relocated"))?;
    fs::create_dir(&dir)?;
    assert!(
        recovery::apply(
            &store,
            point,
            "src/file",
            p["token"].as_str().unwrap(),
            true
        )
        .await
        .is_err()
    );
    assert!(!path.exists());
    Ok(())
}
