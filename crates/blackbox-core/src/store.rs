use anyhow::{Context, Result, ensure};
use cap_fs_ext::{FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use serde_json::{Value, json};
use sqlx::{
    Row, Sqlite, SqlitePool, Transaction,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteRow},
};
use std::{
    fs::File,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[derive(Debug, thiserror::Error)]
pub enum RecordingError {
    #[error("the recording store and project must be separate directory trees")]
    OverlappingDirectories,
    #[error("session is missing or no longer running")]
    InactiveSession,
    #[error("event exceeds the 64 KiB metadata limit")]
    EventTooLarge,
}

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn project_root(path: &Path) -> Result<PathBuf> {
    let root = dunce::canonicalize(path).context("open the selected project directory")?;
    ensure!(
        root.is_dir() && root.parent().is_some(),
        "select a project directory below the filesystem root"
    );
    Ok(root)
}

pub fn separate(a: &Path, b: &Path) -> Result<()> {
    ensure!(
        !a.starts_with(b) && !b.starts_with(a),
        RecordingError::OverlappingDirectories
    );
    Ok(())
}

// Resolve an existing ancestor before creating any part of a new data directory.
fn destination(path: &Path) -> Result<PathBuf> {
    let path = std::path::absolute(path)?;
    ensure!(
        !path
            .components()
            .any(|c| c == std::path::Component::ParentDir),
        "use a data path without '..'"
    );
    let mut missing = vec![];
    let mut parent = path.as_path();
    while !parent.try_exists()? {
        missing.push(
            parent
                .file_name()
                .context("missing data directory ancestor")?,
        );
        parent = parent.parent().context("invalid data directory")?;
    }
    let mut resolved = dunce::canonicalize(parent)?;
    for part in missing.into_iter().rev() {
        resolved.push(part);
    }
    Ok(resolved)
}

#[derive(Clone)]
pub struct Store {
    pub db: SqlitePool,
    pub dir: PathBuf,
}

impl Store {
    pub async fn schema_version(&self) -> Result<i64> {
        Ok(
            sqlx::query_scalar("SELECT max(version) FROM _sqlx_migrations WHERE success")
                .fetch_one(&self.db)
                .await?,
        )
    }

    pub(crate) async fn begin_active(&self, sid: &str) -> Result<Transaction<'_, Sqlite>> {
        let mut tx = self.db.begin_with("BEGIN IMMEDIATE").await?;
        let active: Option<bool> =
            sqlx::query_scalar("SELECT status='running' FROM sessions WHERE id=?")
                .bind(sid)
                .fetch_optional(&mut *tx)
                .await?;
        ensure!(active == Some(true), RecordingError::InactiveSession);
        Ok(tx)
    }
    pub async fn status(&self) -> Result<Value> {
        let mut counts = serde_json::Map::new();
        for r in sqlx::query("SELECT status,count(*) AS n FROM sessions GROUP BY status")
            .fetch_all(&self.db)
            .await?
        {
            counts.insert(r.get("status"), json!(r.get::<i64, _>("n")));
        }
        Ok(json!({"directory":self.dir,"sessions":counts}))
    }
    pub async fn diagnostics(&self) -> Result<Value> {
        let integrity: String = sqlx::query_scalar("PRAGMA quick_check")
            .fetch_one(&self.db)
            .await?;
        ensure!(integrity == "ok", "SQLite quick_check failed");
        let mut program = tokio::process::Command::new("git");
        #[cfg(windows)]
        program.creation_flags(0x08000000);
        let git = program
            .arg("--version")
            .output()
            .await
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned());
        Ok(json!({"directory":self.dir,"sqlite_quick_check":integrity,"git":git}))
    }
    pub async fn connections(&self, sid: &str) -> Result<Value> {
        let rows=sqlx::query("SELECT kind,at_ms,metadata FROM (SELECT *,row_number() OVER (PARTITION BY correlation,json_extract(metadata,'$.server') ORDER BY id DESC) AS n FROM events WHERE session_id=? AND kind IN ('mcp.connected','mcp.disconnected','mcp.connection_failed')) WHERE n=1 ORDER BY at_ms").bind(sid).fetch_all(&self.db).await?;
        let rows:Result<Vec<_>>=rows.iter().map(|r|Ok(json!({"last_observation":r.get::<String,_>("kind"),"at_ms":r.get::<i64,_>("at_ms"),"metadata":parse(r,"metadata")?}))).collect();
        Ok(json!(rows?))
    }
    pub async fn open(path: &Path, selected_root: Option<&Path>) -> Result<Self> {
        Self::open_with_privacy(path, selected_root, false).await
    }
    pub async fn open_with_privacy(
        path: &Path,
        selected_root: Option<&Path>,
        plaintext: bool,
    ) -> Result<Self> {
        let dir = destination(path)?;
        if let Some(root) = selected_root {
            separate(&project_root(root)?, &dir)?;
        }
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&dir)?;
        let data = cap_std::fs::Dir::open_ambient_dir(&dir, cap_std::ambient_authority())?;
        for name in [
            "blackbox.sqlite3",
            "blackbox.sqlite3-wal",
            "blackbox.sqlite3-shm",
            "blackbox.sqlite3-journal",
        ] {
            let file = dir.join(name);
            match std::fs::symlink_metadata(&file) {
                Ok(meta) => {
                    ensure!(
                        meta.is_file() && !meta.is_symlink(),
                        "recording database files must be ordinary local files"
                    );
                    #[cfg(windows)]
                    {
                        use std::os::windows::fs::MetadataExt;
                        ensure!(
                            meta.file_attributes() & 0x400 == 0,
                            "recording database files cannot be reparse points"
                        );
                    }
                    let mut options = cap_std::fs::OpenOptions::new();
                    options.read(true).follow(FollowSymlinks::No);
                    match data.open_with(name, &options) {
                        Ok(file) => ensure!(
                            file.metadata()?.nlink() == 1,
                            "recording database files cannot have hard links"
                        ),
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                        Err(e) => return Err(e.into()),
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.into()),
            }
        }
        let options = SqliteConnectOptions::new()
            .filename(dir.join("blackbox.sqlite3"))
            .create_if_missing(true)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(10))
            .journal_mode(SqliteJournalMode::Wal)
            .pragma("secure_delete", "ON")
            .pragma("temp_store", "MEMORY")
            .pragma("synchronous", "FULL")
            .pragma("max_page_count", "262144");
        let db = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await?;
        sqlx::migrate!("./migrations").run(&db).await?;
        let store = Self { db, dir };
        // Decide once, before exposing a writable handle. Existing histories
        // require explicit conversion. Empty probes mark opted-in plaintext.
        let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
        let undecided: bool = sqlx::query_scalar(
            "SELECT protected=0 AND probe IS NULL FROM storage_settings WHERE id=1",
        )
        .fetch_one(&mut *tx)
        .await?;
        if undecided {
            let history:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM sessions) OR EXISTS(SELECT 1 FROM projects) OR EXISTS(SELECT 1 FROM blobs) OR EXISTS(SELECT 1 FROM mcp_servers)").fetch_one(&mut *tx).await?;
            if history || plaintext {
                sqlx::query("UPDATE storage_settings SET probe=zeroblob(0)")
                    .execute(&mut *tx)
                    .await?;
            } else {
                let probe = crate::storage::transform(b"BlackBoxRecorder", true)?;
                ensure!(
                    crate::storage::transform(&probe, false)? == b"BlackBoxRecorder",
                    "protection check failed"
                );
                sqlx::query("UPDATE storage_settings SET protected=1,probe=?")
                    .bind(probe)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
        let probe: Option<Vec<u8>> =
            sqlx::query_scalar("SELECT CASE WHEN protected=1 THEN coalesce(probe,zeroblob(0)) END FROM storage_settings WHERE id=1")
                .fetch_one(&store.db)
                .await?;
        if let Some(probe) = probe {
            ensure!(!plaintext, "cannot downgrade an existing protected store");
            ensure!(
                crate::storage::transform(&probe, false)? == b"BlackBoxRecorder",
                "cannot unlock this store"
            );
        }
        store.recover().await?;
        crate::recovery::reconcile(&store).await?;
        Ok(store)
    }

    pub(crate) fn lock_file(&self, sid: &str) -> Result<File> {
        uuid::Uuid::parse_str(sid)?;
        let data = cap_std::fs::Dir::open_ambient_dir(&self.dir, cap_std::ambient_authority())?;
        let mut options = cap_std::fs::OpenOptions::new();
        options
            .create(true)
            .read(true)
            .write(true)
            .follow(FollowSymlinks::No);
        let file = data.open_with(format!("{sid}.lock"), &options)?;
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.nlink() == 1,
            "invalid recording lease file"
        );
        Ok(file.into_std())
    }

    pub(crate) fn acquire_lease(&self, id: &str) -> Result<File> {
        let lease = self.lock_file(id)?;
        lease.try_lock()?;
        Ok(lease)
    }

    async fn recover(&self) -> Result<()> {
        let ids: Vec<String> =
            sqlx::query_scalar("SELECT id FROM sessions WHERE status IN ('running','stopping')")
                .fetch_all(&self.db)
                .await?;
        for sid in ids {
            let lease = self.lock_file(&sid)?;
            match lease.try_lock() {
                Ok(()) => self.end(&sid, "interrupted").await?,
                Err(std::fs::TryLockError::WouldBlock) => (),
                Err(e) => return Err(e.into()),
            }
        }
        // An unobserved completion never establishes whether an operation took effect.
        let pending=sqlx::query("SELECT id,session_id,gateway_id AS owner,'mcp' AS source FROM mcp_requests WHERE status='pending' UNION ALL SELECT id,session_id,id AS owner,'verification' AS source FROM verification_results WHERE status='running'").fetch_all(&self.db).await?;
        for row in pending {
            let lease = self.lock_file(row.get("owner"))?;
            match lease.try_lock() {
                Err(std::fs::TryLockError::WouldBlock) => continue,
                Err(e) => return Err(e.into()),
                Ok(()) => (),
            }
            let id: &str = row.get("id");
            let source: &str = row.get("source");
            let (update, kind) = if source == "mcp" {
                (
                    "UPDATE mcp_requests SET status='outcome_unknown' WHERE id=? AND status='pending'",
                    "mcp.outcome_unknown",
                )
            } else {
                (
                    "UPDATE verification_results SET status='outcome_unknown' WHERE id=? AND status='running'",
                    "verification.outcome_unknown",
                )
            };
            let mut tx = self.db.begin().await?;
            if sqlx::query(update)
                .bind(id)
                .execute(&mut *tx)
                .await?
                .rows_affected()
                == 1
            {
                event(
                    &mut tx,
                    row.get("session_id"),
                    "recorder",
                    kind,
                    Some(id),
                    json!({"reason":"operation owner exited before persisting an outcome"}),
                )
                .await?;
            }
            tx.commit().await?;
        }
        Ok(())
    }

    pub async fn end(&self, sid: &str, state: &str) -> Result<()> {
        let mut tx = self.db.begin().await?;
        let changed = sqlx::query("UPDATE sessions SET status=?,ended_ms=? WHERE id=? AND status IN ('running','stopping')")
            .bind(state).bind(now()).bind(sid).execute(&mut *tx).await?.rows_affected();
        if changed > 0 {
            event(
                &mut tx,
                sid,
                "recorder",
                "session.ended",
                None,
                json!({"status": state}),
            )
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn stop(&self, sid: &str) -> Result<Value> {
        sqlx::query("UPDATE sessions SET status='stopping' WHERE id=? AND status='running'")
            .bind(sid)
            .execute(&self.db)
            .await?;
        self.session(sid).await
    }
    pub async fn running(&self, sid: &str) -> Result<()> {
        let status: Option<String> = sqlx::query_scalar("SELECT status FROM sessions WHERE id=?")
            .bind(sid)
            .fetch_optional(&self.db)
            .await?;
        ensure!(
            status.as_deref() == Some("running"),
            RecordingError::InactiveSession
        );
        Ok(())
    }
    pub async fn session(&self, sid: &str) -> Result<Value> {
        let row = sqlx::query(
            "SELECT s.*,p.root FROM sessions s JOIN projects p ON p.id=s.project_id WHERE s.id=?",
        )
        .bind(sid)
        .fetch_optional(&self.db)
        .await?
        .context("unknown session ID")?;
        session_json(&row)
    }
    pub async fn sessions(&self) -> Result<Vec<Value>> {
        let rows=sqlx::query("SELECT s.*,p.root FROM sessions s JOIN projects p ON p.id=s.project_id ORDER BY started_ms DESC,id").fetch_all(&self.db).await?;
        rows.iter().map(session_json).collect()
    }
    pub async fn record(
        &self,
        sid: &str,
        source: &str,
        kind: &str,
        correlation: Option<&str>,
        data: Value,
    ) -> Result<()> {
        let mut tx = self.db.begin_with("BEGIN IMMEDIATE").await?;
        event(&mut tx, sid, source, kind, correlation, data).await?;
        tx.commit().await?;
        Ok(())
    }
    pub async fn events(&self, sid: &str, after: i64, limit: u32) -> Result<Vec<Value>> {
        ensure!((1..=5000).contains(&limit), "limit must be 1..5000");
        let rows =
            sqlx::query("SELECT * FROM events WHERE session_id=? AND id>? ORDER BY id LIMIT ?")
                .bind(sid)
                .bind(after)
                .bind(limit)
                .fetch_all(&self.db)
                .await?;
        rows.iter().map(|r|Ok(json!({"id":r.get::<i64,_>("id"),"version":r.get::<i64,_>("version"),"at_ms":r.get::<i64,_>("at_ms"),"session_id":sid,
            "kind":r.get::<String,_>("kind"),"source":r.get::<String,_>("source"),"request_id":r.get::<Option<String>,_>("correlation"),"metadata":crate::storage::event_metadata(r)?}))).collect()
    }
}
pub(crate) fn parse(row: &SqliteRow, key: &str) -> Result<Value> {
    Ok(serde_json::from_str(row.try_get::<&str, _>(key)?)?)
}
fn session_json(r: &SqliteRow) -> Result<Value> {
    Ok(
        json!({"id":r.get::<String,_>("id"),"project_id":r.get::<i64,_>("project_id"),"root":r.get::<String,_>("root"),
        "root_identity":r.get::<Option<String>,_>("root_identity"),"status":r.get::<String,_>("status"),"client":r.get::<Option<String>,_>("client"),"started_ms":r.get::<i64,_>("started_ms"),
        "ended_ms":r.get::<Option<i64>,_>("ended_ms"),"exclusions":parse(r,"exclusions")?,"git_baseline":parse(r,"git_baseline")?}),
    )
}
pub(crate) async fn event(
    tx: &mut Transaction<'_, Sqlite>,
    sid: &str,
    source: &str,
    kind: &str,
    correlation: Option<&str>,
    data: Value,
) -> Result<()> {
    let (encoded, sealed) = crate::storage::event_fields(tx, data).await?;
    sqlx::query(
        "INSERT INTO events(session_id,at_ms,source,kind,correlation,metadata,sealed) VALUES(?,?,?,?,?,?,?)",
    )
    .bind(sid)
    .bind(now())
    .bind(source)
    .bind(kind)
    .bind(correlation)
    .bind(encoded).bind(sealed)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
