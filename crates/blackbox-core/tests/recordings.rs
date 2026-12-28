use anyhow::Result;
use blackbox_core::{checkpoint, codex, files, session::Recorder, store::Store, verify};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tempfile::{TempDir, tempdir};
use tokio_util::sync::CancellationToken;

async fn setup() -> Result<(TempDir, PathBuf, Store)> {
    let temp = tempdir()?;
    let root = temp.path().join("project");
    fs::create_dir(&root)?;
    let store = Store::open(&temp.path().join("records"), Some(&root)).await?;
    Ok((temp, root, store))
}

#[tokio::test]
async fn migrations_preserve_version_one_recordings() -> Result<()> {
    use sqlx::{SqlitePool, migrate::Migrator, sqlite::SqliteConnectOptions};
    let temp = tempdir()?;
    let dir = temp.path().join("records");
    let migrations = temp.path().join("v1");
    fs::create_dir(&dir)?;
    fs::create_dir(&migrations)?;
    fs::write(
        migrations.join("0001_recordings.sql"),
        include_bytes!("../migrations/0001_recordings.sql"),
    )?;
    let old = SqlitePool::connect_with(
        SqliteConnectOptions::new()
            .filename(dir.join("blackbox.sqlite3"))
            .create_if_missing(true),
    )
    .await?;
    Migrator::new(migrations.as_path()).await?.run(&old).await?;
    sqlx::query("INSERT INTO projects VALUES(1,'old-project')")
        .execute(&old)
        .await?;
    sqlx::query("INSERT INTO sessions VALUES('old-session',1,NULL,10,20,'stopped','[]','{}')")
        .execute(&old)
        .await?;
    old.close().await;
    let store = Store::open(&dir, None).await?;
    let row = store.session("old-session").await?;
    assert_eq!(store.schema_version().await?, 4);
    assert_eq!(row["started_ms"], 10);
    assert!(row["root_identity"].is_null());
    assert_eq!(store.diagnostics().await?["sqlite_quick_check"], "ok");
    Ok(())
}

#[tokio::test]
async fn storage_rejects_linked_database_without_touching_source() -> Result<()> {
    let temp = tempdir()?;
    let original = temp.path().join("user-file");
    fs::write(&original, "preserve this")?;
    let store = temp.path().join("records");
    fs::create_dir(&store)?;
    fs::hard_link(&original, store.join("blackbox.sqlite3"))?;
    let error = Store::open(&store, None)
        .await
        .err()
        .expect("linked database accepted");
    assert!(error.to_string().contains("hard links"));
    assert_eq!(fs::read(&original)?, b"preserve this");
    Ok(())
}

#[tokio::test]
async fn comparisons_account_for_changed_exclusions_and_project_identity() -> Result<()> {
    let (_temp, root, store) = setup().await?;
    fs::write(root.join("draft.txt"), "existing user edit")?;
    let first = Recorder::start(store.clone(), &root, None, vec![]).await?;
    let a = checkpoint::create(&store, &first.id, false, 2, 2).await?;
    let second = Recorder::start(store.clone(), &root, None, vec!["draft*".into()]).await?;
    let b = checkpoint::create(&store, &second.id, false, 2, 2).await?;
    let diff =
        checkpoint::diff(&store, a["id"].as_str().unwrap(), b["id"].as_str().unwrap()).await?;
    assert_eq!(diff[0]["kind"], "unknown");
    // Represent a persisted session for a former directory at the same path.
    sqlx::query("UPDATE sessions SET root_identity='former-directory' WHERE id=?")
        .bind(&first.id)
        .execute(&store.db)
        .await?;
    assert!(
        checkpoint::create(&store, &first.id, true, 2, 2)
            .await
            .is_err()
    );
    assert!(
        checkpoint::diff(&store, a["id"].as_str().unwrap(), b["id"].as_str().unwrap())
            .await
            .is_err()
    );
    Ok(())
}
async fn wait_event(store: &Store, sid: &str, kind: &str, path: &str) -> Result<Value> {
    Ok(tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(v) = store
                .events(sid, 0, 200)
                .await
                .unwrap()
                .into_iter()
                .find(|e| e["kind"] == kind && e["metadata"]["path"] == path)
            {
                break v;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    })
    .await?)
}
#[tokio::test]
async fn recorder_observes_real_files_and_preserves_baseline() -> Result<()> {
    let (temp, root, store) = setup().await?;
    assert!(
        Command::new("git")
            .args(["init", "--quiet"])
            .current_dir(&root)
            .status()?
            .success()
    );
    fs::write(root.join("existing.txt"), "user change")?;
    fs::write(root.join(".env.local"), "SENSITIVE")?;
    let rec = Recorder::start(store.clone(), &root, Some("test"), vec!["private-*".into()]).await?;
    let sid = rec.id.clone();
    let task = tokio::spawn(rec.run(CancellationToken::new()));
    let row = store.session(&sid).await?;
    assert_eq!(
        row["git_baseline"]["changes"],
        json!([{"index":"?","worktree":"?","path":"existing.txt"}])
    );
    assert!(!root.join(".git/index").exists());
    fs::write(root.join("created.txt"), "first")?;
    wait_event(&store, &sid, "file.created", "created.txt").await?;
    fs::write(root.join("created.txt"), "second")?;
    let e = wait_event(&store, &sid, "file.modified", "created.txt").await?;
    assert_eq!(
        e["metadata"]["after"]["hash"],
        blake3::hash(b"second").to_hex().as_str()
    );
    fs::rename(root.join("created.txt"), root.join("moved.txt"))?;
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            if store
                .events(&sid, 0, 200)
                .await
                .unwrap()
                .iter()
                .any(|v| v["metadata"]["path"] == "moved.txt")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await
        }
    })
    .await?;
    fs::remove_file(root.join("moved.txt"))?;
    wait_event(&store, &sid, "file.deleted", "moved.txt").await?;
    store.stop(&sid).await?;
    task.await??;
    let reopened = Store::open(&temp.path().join("records"), None).await?;
    assert_eq!(reopened.session(&sid).await?["status"], "stopped");
    let events = reopened.events(&sid, 0, 200).await?;
    assert_eq!(events.last().unwrap()["kind"], "session.ended");
    assert_eq!(
        events
            .iter()
            .filter(|e| e["kind"] == "file.modified")
            .count(),
        1
    );
    assert!(!json!(events).to_string().contains(".env"));
    Ok(())
}
#[tokio::test]
async fn migrations_leases_and_store_boundaries() -> Result<()> {
    let (temp, root, store) = setup().await?;
    let nested = root.join("new/records");
    assert!(Store::open(&nested, Some(&root)).await.is_err());
    assert!(!nested.exists());
    let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
    let sid = rec.id.clone();
    let other = Store::open(&temp.path().join("records"), None).await?;
    assert_eq!(other.session(&sid).await?["status"], "running");
    drop(rec);
    let reopened = Store::open(&temp.path().join("records"), None).await?;
    assert_eq!(reopened.session(&sid).await?["status"], "interrupted");
    assert_eq!(reopened.events(&sid, 0, 10).await?.len(), 2);
    Ok(())
}
#[tokio::test]
async fn snapshots_are_deduplicated_bounded_and_comparable() -> Result<()> {
    let (_temp, root, store) = setup().await?;
    fs::write(root.join("a"), "one")?;
    fs::write(root.join("b"), "one")?;
    fs::write(root.join("private-user"), "NO")?;
    let rec = Recorder::start(store.clone(), &root, None, vec!["private-*".into()]).await?;
    let a = checkpoint::create(&store, &rec.id, true, 2, 2).await?;
    let bytes: Vec<u8> = sqlx::query_scalar("SELECT data FROM blobs")
        .fetch_one(&store.db)
        .await?;
    assert_ne!(&bytes, b"one");
    assert_eq!(
        blackbox_core::recovery::preview(&store, a["id"].as_str().unwrap(), "a", true).await?["snapshot"]
            ["text"],
        "one"
    );
    fs::write(root.join("b"), "two")?;
    fs::write(root.join("c"), "three")?;
    let b = checkpoint::create(&store, &rec.id, false, 2, 2).await?;
    let diff =
        checkpoint::diff(&store, a["id"].as_str().unwrap(), b["id"].as_str().unwrap()).await?;
    assert_eq!(diff[0]["kind"], "modified");
    assert_eq!(diff[1]["kind"], "added");
    fs::write(root.join("large"), vec![0; 1100000])?;
    assert!(
        checkpoint::create(&store, &rec.id, true, 2, 1)
            .await
            .is_err()
    );
    assert_eq!(checkpoint::list(&store, &rec.id).await?.len(), 2);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM blobs")
            .fetch_one(&store.db)
            .await?,
        1
    );
    assert_eq!(fs::read(root.join("private-user"))?, b"NO");
    Ok(())
}
#[test]
fn exclusions_links_and_large_file_issues() -> Result<()> {
    let temp = tempdir()?;
    let root = temp.path().join("project");
    fs::create_dir(&root)?;
    let outside = temp.path().join("outside");
    fs::create_dir(&outside)?;
    fs::write(outside.join("external"), "private")?;
    #[cfg(windows)]
    {
        let created=Command::new("powershell.exe").args(["-NoProfile","-NonInteractive","-Command",
            "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:BB_TEST_LINK -Target $env:BB_TEST_OUTSIDE | Out-Null"])
            .env("BB_TEST_LINK",root.join("linked")).env("BB_TEST_OUTSIDE",&outside).output()?;
        assert!(
            created.status.success(),
            "{}",
            String::from_utf8_lossy(&created.stderr)
        );
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, root.join("linked"))?;
    for name in [".ENV.production", "tokens.PEM", "credentials.json"] {
        fs::write(root.join(name), "private")?;
    }
    fs::File::create(root.join("large"))?.set_len(files::FILE_LIMIT + 1)?;
    fs::write(root.join("safe"), "yes")?;
    let scan = files::scan(
        &files::anchor(&blackbox_core::store::project_root(&root)?)?,
        &files::Policy::default(),
        Some(100),
    )?;
    assert_eq!(scan.files.keys().collect::<Vec<_>>(), ["safe"]);
    assert!(scan.issues.contains_key("large"));
    Ok(())
}
#[tokio::test]
async fn verification_and_client_reports_have_distinct_provenance() -> Result<()> {
    let (_temp, root, store) = setup().await?;
    let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
    let res = verify::verify(
        &store,
        &rec.id,
        &["git".into(), "--version".into()],
        true,
        true,
        5,
    )
    .await?;
    assert_eq!(res["exit_code"], 0);
    assert_eq!(
        Path::new(res["cwd"].as_str().unwrap()),
        blackbox_core::store::project_root(&root)?
    );
    let failed = verify::verify(
        &store,
        &rec.id,
        &["blackbox-no-such-executable".into()],
        false,
        false,
        3,
    )
    .await?;
    assert_eq!(failed["status"], "spawn_failed");
    let records = verify::results(&store, &rec.id).await?;
    assert!(
        records[0]["output"]["stdout"]["text"]
            .as_str()
            .unwrap()
            .contains("git version")
    );
    let stream=b"{\"type\":\"thread.started\",\"thread_id\":\"t-1\"}\n{\"type\":\"item.completed\",\"item\":{\"id\":\"i-1\",\"type\":\"command_execution\",\"command\":\"secret CLI\",\"aggregated_output\":\"private text\",\"exit_code\":3}}\n{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"private text\"}}\n";
    assert_eq!(
        codex::import(&store, &rec.id, &stream[..]).await?["recorded"],
        2
    );
    let events = store.events(&rec.id, 0, 100).await?;
    assert!(
        events
            .iter()
            .any(|e| e["source"] == "codex_reported" && e["metadata"]["exit_code"] == 3)
    );
    let text = json!(events).to_string();
    assert!(!text.contains("secret CLI") && !text.contains("private text"));
    Ok(())
}
