use anyhow::Result;
use blackbox_core::{
    capsule, checkpoint, contract, desktop, guardian, recovery, registry,
    session::Recorder,
    storage,
    store::{Store, now},
};
use serde_json::json;
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn selected_directories_register_once_and_cannot_overlap_storage() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let source = temp.path().join("Project Ω");
    std::fs::create_dir(&source)?;
    let root = blackbox_core::store::project_root(&source)?;
    let store = Store::open(&temp.path().join("records"), None).await?;
    desktop::register_project(&store, &root).await?;
    desktop::register_project(&store, &root).await?;
    assert!(desktop::register_project(&store, &store.dir).await.is_err());
    assert!(
        desktop::register_project(&store, temp.path())
            .await
            .is_err()
    );
    assert_eq!(
        desktop::projects(&store).await?,
        vec![root.to_string_lossy()]
    );
    assert!(desktop::sessions(&store).await?.is_empty());
    Ok(())
}

#[tokio::test]
async fn closed_recording_keeps_verified_content_without_the_project() -> Result<()> {
    for plaintext in [true, false] {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("Sample Ω");
        let directory = tmp.path().join("recordings");
        std::fs::create_dir(&root)?;
        for (name, body) in [
            ("edit.txt", "before\n"),
            ("delete", "removed"),
            ("old", "renamed"),
            ("keep", "unrelated"),
        ] {
            std::fs::write(root.join(name), body)?;
        }
        let store = Store::open_with_privacy(&directory, None, plaintext).await?;
        let recorder = Recorder::start(store.clone(), &root, None, vec![]).await?;
        let sid = recorder.id.clone();
        let task = tokio::spawn(recorder.run(CancellationToken::new()));
        let hash_only = checkpoint::create(&store, &sid, false, 1, 1).await?;
        let first = checkpoint::create(&store, &sid, true, 1, 1).await?;
        std::fs::write(root.join("edit.txt"), "after\n")?;
        std::fs::write(root.join("new"), "created")?;
        std::fs::remove_file(root.join("delete"))?;
        std::fs::rename(root.join("old"), root.join("renamed"))?;
        let last = checkpoint::create(&store, &sid, true, 1, 1).await?;
        store.stop(&sid).await?;
        task.await??;
        store.db.close().await;
        let store = Store::open(&directory, None).await?;
        let first = first["id"].as_str().unwrap();
        let last = last["id"].as_str().unwrap();
        let moved = tmp.path().join("offline");
        std::fs::rename(&root, &moved)?;
        assert_eq!(desktop::sessions(&store).await?[0]["status"], "stopped");
        assert_eq!(checkpoint::list(&store, &sid).await?.len(), 3);
        let versions = desktop::file_history(&store, &sid, "edit.txt", now()).await?;
        let versions = versions.as_array().unwrap();
        assert_eq!(versions.len(), 2);
        for id in [first, last] {
            assert!(versions.iter().any(|v| v[0] == id));
        }
        assert_eq!(
            recovery::snapshot_sample(&store, first, "edit.txt").await?["text"],
            "before\n"
        );
        assert_eq!(
            recovery::snapshot_sample(&store, last, "edit.txt").await?["text"],
            "after\n"
        );
        assert!(
            recovery::snapshot_sample(&store, hash_only["id"].as_str().unwrap(), "edit.txt")
                .await
                .is_err()
        );
        let changes = checkpoint::diff(&store, first, last).await?;
        assert_eq!(changes.as_array().unwrap().len(), 5);
        std::fs::rename(&moved, &root)?;
        let selected = [recovery::Selection {
            point: first.into(),
            path: "edit.txt".into(),
        }];
        let plan = recovery::plan(&store, &selected, true).await?;
        assert_eq!(plan.files[0]["conflict"], true);
        recovery::apply_batch(&store, &selected, &plan.token, true, false).await?;
        assert_eq!(std::fs::read(root.join("edit.txt"))?, b"before\n");
        assert_eq!(std::fs::read(root.join("keep"))?, b"unrelated");
        let journal = recovery::journal(&store, &sid).await?;
        let safety = journal[0]["files"][0]["safety_point"].as_str().unwrap();
        for (workspace, kind) in [(false, "single_file"), (true, "safety")] {
            let history = recovery::list_points(&store, &sid, workspace).await?;
            let points = history["points"].as_array().unwrap();
            assert!(
                points
                    .iter()
                    .any(|p| p["id"] == safety && p["type"] == kind)
            );
        }
        let undo = [recovery::Selection {
            point: safety.into(),
            path: "edit.txt".into(),
        }];
        let plan = recovery::plan(&store, &undo, true).await?;
        recovery::apply_batch(&store, &undo, &plan.token, true, false).await?;
        assert_eq!(std::fs::read(root.join("edit.txt"))?, b"after\n");
        let digest = blake3::hash(b"before\n").to_hex().to_string();
        sqlx::query("UPDATE blobs SET data=X'0000' WHERE hash=?")
            .bind(digest)
            .execute(&store.db)
            .await?;
        assert!(
            recovery::snapshot_sample(&store, first, "edit.txt")
                .await
                .is_err()
        );
    }
    Ok(())
}

#[tokio::test]
async fn desktop_and_cli_share_live_sessions_and_bounded_history() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("record me");
    std::fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("db"), Some(&root)).await?;
    let rec = Recorder::start(store.clone(), &root, Some("generic"), vec![]).await?;
    let sid = rec.id.clone();
    let task = tokio::spawn(rec.run(CancellationToken::new()));
    let cli = Store::open(&store.dir, None).await?;
    assert_eq!(desktop::sessions(&cli).await?[0]["status"], "running");
    for i in 0..130 {
        cli.record(
            &sid,
            "generic_reported",
            "agent.tool",
            None,
            json!({"tool":format!("get-{i}")}),
        )
        .await?;
    }
    let page = desktop::timeline(&store, &sid, 0, "", "agent").await?;
    assert_eq!(page.len(), 128);
    let first = desktop::event_page(&store, &sid, 0, "", "agent", 50, 0).await?;
    assert_eq!((first.rows.len(), first.total), (50, 130));
    let id = first.rows[30]["id"].as_i64().unwrap();
    let exact = desktop::event_page(&store, &sid, 0, &format!("#{id}"), "", 25, 0).await?;
    assert_eq!(exact.total, 1);
    assert_eq!(exact.rows[0]["id"], id);
    let at = page[0]["at_ms"].as_i64().unwrap();
    let window =
        desktop::windowed_events(&store, &sid, (0, 2, 0), "", "agent", Some((at, at))).await?;
    assert!(!window.rows.is_empty() && window.rows.len() <= 2);
    assert!(window.rows.iter().all(|row| row["at_ms"] == at));
    let matches = desktop::search(&store, "get-129").await?;
    assert_eq!(matches["events"].as_array().unwrap().len(), 1);
    let older = desktop::event_page(
        &store,
        &sid,
        first.rows[49]["id"].as_i64().unwrap(),
        "",
        "agent",
        50,
        first.anchor,
    )
    .await?;
    assert_eq!(older.rows[0], page[50]);
    assert_eq!(older.total, 130);
    assert!(
        desktop::event_page(&store, &sid, 0, "", "", 201, 0)
            .await
            .is_err()
    );
    let end = page.last().unwrap()["id"].as_i64().unwrap();
    assert_eq!(
        desktop::timeline(&store, &sid, end, "", "agent")
            .await?
            .len(),
        2
    );
    assert_eq!(
        desktop::timeline(&store, &sid, 0, "get-129", "agent")
            .await?
            .len(),
        1
    );
    assert_eq!(
        desktop::cursor(&store, &sid).await?,
        page[0]["id"].as_i64().unwrap()
    );
    cli.stop(&sid).await?;
    task.await??;
    assert_eq!(desktop::sessions(&store).await?[0]["status"], "stopped");
    let stats = desktop::summary(&store, &sid).await?;
    assert!(stats["total"].as_i64().unwrap() >= 131);
    let end = now() + 100;
    let filters = serde_json::from_value(
        json!({"start":end-86400000,"end":end,"step":3600000,"root":"","sid":sid,"client":"generic","server":"","tool":""}),
    )?;
    let report = desktop::analytics(&store, filters).await?;
    assert_eq!(report["sessions"], 1);
    assert_eq!(report["comparison"][0][0], sid);
    assert_eq!(report["breakdown"]["agents"][0][1], 130);
    let hours = report["breakdown"]["hours"].as_array().unwrap();
    assert_eq!(
        hours.iter().map(|h| h[1].as_i64().unwrap()).sum::<i64>(),
        stats["total"]
    );
    assert_eq!(report["series"][0][1], stats["total"]);
    Ok(())
}

#[tokio::test]
async fn desktop_policy_and_protected_server_changes() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    std::fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("db"), Some(&root)).await?;
    let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
    let sid = &rec.id;
    assert!(storage::protected(&store).await?);
    assert_eq!(desktop::policy(&store, sid).await?["bound"], false);
    let rules =
        serde_json::from_value(json!({"protected":["a.txt"],"required":[["cargo","test"]]}))?;
    contract::bind(&store, sid, rules).await?;
    let policy = desktop::policy(&store, sid).await?;
    assert_eq!(policy["rules"]["protected"][0], "a.txt");
    assert_eq!(policy["rules"]["required"], json!([]));
    let rule = serde_json::from_value(policy["rules"].clone())?;
    guardian::report(&store, sid, &rule, false).await?;
    let server = serde_json::from_value(
        json!({"id":"local","display_name":"Loopback","transport":{"type":"http","url":"http://127.0.0.1:9001/mcp"}}),
    )?;
    registry::add(&store, server).await?;
    registry::permission(&store, "local", "*", false).await?;
    assert!(registry::configure(&store, "local", 1, 1, 0).await.is_err());
    registry::configure(&store, "local", 9500, 2, 1).await?;
    assert_eq!(registry::list(&store).await?[0]["timeout_ms"], 9500);
    assert!(!registry::permissions(&store, "local").await?["*"]);
    Ok(())
}

#[tokio::test]
async fn capsule_review_never_writes_and_restore_requires_fresh_confirmation() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    std::fs::create_dir(&root)?;
    let file = root.join("note.txt");
    std::fs::write(&file, "first")?;
    let store = Store::open(&tmp.path().join("db"), Some(&root)).await?;
    let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
    let sid = &rec.id;
    let point = checkpoint::create(&store, sid, true, 64, 256).await?["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let archive = tmp.path().join("fixture.bbr");
    let options = capsule::Options {
        point: Some(point.clone()),
        paths: vec!["note.txt".into()],
        ..Default::default()
    };
    let key = [17; 32];
    capsule::export_keyed(&store, sid, &archive, &options, Some(&key)).await?;
    std::fs::write(&file, "other")?;
    let destination = Store::open(&tmp.path().join("independent-store"), None).await?;
    let recipient = Recorder::start(destination.clone(), &root, None, vec![]).await?;
    assert!(capsule::inspect_keyed(&archive, 8, Some(&[99; 32])).is_err());
    let review = capsule::inspect_keyed(&archive, 8, Some(&key))?;
    capsule::import_keyed(
        &destination,
        &recipient.id,
        &archive,
        8,
        review["token"].as_str().unwrap(),
        true,
        Some(&key),
    )
    .await?;
    let imported = recovery::list(&destination, &recipient.id).await?;
    let imported_point = imported["points"][0]["id"].as_str().unwrap();
    assert_eq!(
        recovery::snapshot_sample(&destination, imported_point, "note.txt").await?["text"],
        "first"
    );
    assert_eq!(std::fs::read_to_string(&file)?, "other");
    let items = [recovery::Selection {
        point,
        path: "note.txt".into(),
    }];
    let plan = recovery::plan(&store, &items, true).await?;
    assert_eq!(plan.files[0]["conflict"], true);
    assert!(
        recovery::apply_batch(&store, &items, &plan.token, false, false)
            .await
            .is_err()
    );
    std::fs::write(&file, "newer")?;
    assert!(
        recovery::apply_batch(&store, &items, &plan.token, true, false)
            .await
            .is_err()
    );
    assert_eq!(std::fs::read_to_string(&file)?, "newer");
    Ok(())
}

#[tokio::test]
async fn selected_cleanup_preserves_shared_snapshots_and_requires_preview() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("shared");
    std::fs::create_dir(&root)?;
    std::fs::write(root.join("note"), "shared bytes")?;
    let store = Store::open(&tmp.path().join("recordings"), None).await?;
    let mut sessions = vec![];
    for _ in 0..2 {
        let recorder = Recorder::start(store.clone(), &root, None, vec![]).await?;
        let sid = recorder.id.clone();
        assert!(
            storage::cleanup_selection(&store, Some(&sid), None, false)
                .await
                .is_err()
        );
        let point = checkpoint::create(&store, &sid, true, 1, 1).await?;
        store.stop(&sid).await?;
        recorder.run(CancellationToken::new()).await?;
        sessions.push((sid, point));
    }
    let remove = Some(sessions[0].0.as_str());
    let preview = storage::cleanup_selection(&store, remove, None, false).await?;
    assert!(
        storage::cleanup_selection(&store, remove, Some("obsolete"), true)
            .await
            .is_err()
    );
    storage::cleanup_selection(&store, remove, preview["token"].as_str(), true).await?;
    assert_eq!(desktop::sessions(&store).await?.len(), 1);
    let content =
        recovery::snapshot_sample(&store, sessions[1].1["id"].as_str().unwrap(), "note").await?;
    assert_eq!(content["text"], "shared bytes");
    Ok(())
}
