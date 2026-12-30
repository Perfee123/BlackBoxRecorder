use crate::{
    files, session,
    store::{self, Store, event, parse},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::{BTreeMap, BTreeSet};

/// Saved with session.started, so hooks and the recorder share one immutable policy.
#[derive(Default, Clone, serde::Serialize, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct RecordingOptions {
    pub triggers: Vec<String>,
    pub interval_seconds: u64,
    pub snapshot: bool,
    pub keep: usize,
    pub output_bytes: usize,
}
impl RecordingOptions {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.output_bytes <= 8192
                && self.keep <= 200
                && (self.interval_seconds == 0 || (10..=86400).contains(&self.interval_seconds))
                && self.triggers.len() <= 6
                && self.triggers.iter().all(|s| matches!(
                    s.as_str(),
                    "start" | "end" | "before_edit" | "changes" | "before_verify" | "passed"
                )),
            "Invalid recording options. Use 0..8192 output bytes, 0..200 retained checkpoints and 0 or 10..86400 seconds."
        );
        Ok(())
    }
    pub async fn load(store: &Store, sid: &str) -> Result<Self> {
        let s:Option<String>=sqlx::query_scalar("SELECT json_extract(metadata,'$.recording') FROM events WHERE session_id=? AND kind='session.started' ORDER BY id LIMIT 1").bind(sid).fetch_one(&store.db).await?;
        let options: Self = serde_json::from_str(s.as_deref().unwrap_or("{}"))?;
        options.validate()?;
        Ok(options)
    }
    pub async fn trigger(&self, store: &Store, sid: &str, reason: &str) -> Result<()> {
        if !self.triggers.iter().any(|v| v == reason)
            && !(reason == "interval" && self.interval_seconds > 0)
        {
            return Ok(());
        }
        if let Err(e) = capture(
            store,
            sid,
            self.snapshot,
            64,
            256,
            Some((reason, self.keep)),
        )
        .await
        {
            store
                .record(
                    sid,
                    "checkpoint",
                    "checkpoint.failed",
                    None,
                    json!({"trigger":reason,"error":e.to_string(),"status":"failed"}),
                )
                .await?;
        }
        Ok(())
    }
}

pub async fn create(
    store: &Store,
    sid: &str,
    snapshot: bool,
    capture_mib: u32,
    store_mib: u32,
) -> Result<Value> {
    capture(store, sid, snapshot, capture_mib, store_mib, None).await
}
async fn capture(
    store: &Store,
    sid: &str,
    snapshot: bool,
    capture_mib: u32,
    store_mib: u32,
    automatic: Option<(&str, usize)>,
) -> Result<Value> {
    if !matches!(automatic, Some(("end", _))) {
        store.running(sid).await?;
    }
    ensure!(
        (1..=256).contains(&capture_mib) && (1..=1024).contains(&store_mib),
        "capture budget must be 1..256 MiB and blob budget 1..1024 MiB"
    );
    let (root, policy, handle) = session::project(store, sid).await?;
    let filter_secrets = automatic.is_some() && snapshot;
    let scan = tokio::task::spawn_blocking(move || -> Result<_> {
        let mut first = files::scan(
            &handle,
            &policy,
            snapshot.then_some((capture_mib as usize) << 20),
        )?;
        let checked = files::scan(&handle, &policy, None)?;
        files::check_anchor(&root, &handle)?;
        for path in first
            .files
            .keys()
            .chain(checked.files.keys())
            .collect::<BTreeSet<_>>()
        {
            if first.files.get(path) != checked.files.get(path) {
                first
                    .issues
                    .insert(path.clone(), "file changed between capture passes".into());
            }
        }
        first.issues.extend(checked.issues);
        if filter_secrets {
            // Do not snapshot obvious key material under an innocuous filename.
            let sensitive: BTreeSet<_> = first
                .contents
                .iter()
                .filter_map(|(hash, bytes)| {
                    let text = String::from_utf8_lossy(bytes);
                    let secret = text.contains("PRIVATE KEY-----")
                        || text.lines().any(|line| {
                            let line = line.trim_start();
                            if let Some((key, value)) = line.split_once(['=', ':']) {
                                let key = key.trim().trim_matches(['"', '\'']).to_ascii_lowercase();
                                !value.trim().is_empty()
                                    && [
                                        "password",
                                        "passwd",
                                        "api_key",
                                        "apikey",
                                        "api-key",
                                        "access_key",
                                        "token",
                                        "secret",
                                        "private_key",
                                    ]
                                    .iter()
                                    .any(|tag| key.ends_with(tag))
                            } else {
                                false
                            }
                        });
                    secret.then_some(hash.clone())
                })
                .collect();
            for (path, file) in &first.files {
                if sensitive.contains(&file.hash) {
                    first.issues.insert(
                        path.clone(),
                        "potential credential omitted from automatic snapshot".into(),
                    );
                }
            }
        }
        let invalid: Vec<_> = first
            .files
            .keys()
            .filter(|p| first.uncertain(p))
            .cloned()
            .collect();
        for path in invalid {
            first.files.remove(&path);
        }
        let retained: BTreeSet<_> = first.files.values().map(|f| &f.hash).collect();
        first.contents.retain(|hash, _| retained.contains(hash));
        Ok(first)
    })
    .await??;
    let id = store::id();
    let mut tx = if matches!(automatic, Some(("end", _))) {
        let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
        let active: bool =
            sqlx::query_scalar("SELECT status IN ('running','stopping') FROM sessions WHERE id=?")
                .bind(sid)
                .fetch_one(&mut *tx)
                .await?;
        ensure!(active, "session closed");
        tx
    } else {
        store.begin_active(sid).await?
    };
    let mut digest = blake3::Hasher::new();
    if automatic.is_some() {
        for (path, file) in &scan.files {
            digest
                .update(path.as_bytes())
                .update(&[0])
                .update(file.hash.as_bytes());
        }
        digest.update(&serde_json::to_vec(&scan.issues)?);
    }
    let fingerprint = automatic.map(|_| digest.finalize().to_hex().to_string());
    if let Some((reason, _)) = automatic {
        let last:Option<String>=sqlx::query_scalar("SELECT json_extract(metadata,'$.id') FROM events WHERE session_id=? AND kind='checkpoint.created' AND json_extract(metadata,'$.digest')=? AND json_extract(metadata,'$.snapshot')=? AND EXISTS(SELECT 1 FROM checkpoints WHERE checkpoints.id=json_extract(events.metadata,'$.id')) ORDER BY id DESC LIMIT 1")
          .bind(sid).bind(&fingerprint).bind(snapshot).fetch_optional(&mut *tx).await?;
        if let Some(id) = last {
            // A deduplication hit must never mask damage to an existing protected blob.
            for (hash, bytes) in &scan.contents {
                crate::storage::put(&mut tx, hash, bytes).await?;
            }
            let info = json!({"id":id,"snapshot":snapshot,"trigger":reason});
            if reason != "interval" {
                event(
                    &mut tx,
                    sid,
                    "checkpoint",
                    "checkpoint.reused",
                    None,
                    info.clone(),
                )
                .await?;
            }
            tx.commit().await?;
            return Ok(info);
        }
    }
    sqlx::query("INSERT INTO checkpoints VALUES(?,?,?,?,?)")
        .bind(&id)
        .bind(sid)
        .bind(store::now())
        .bind(snapshot)
        .bind(serde_json::to_string(&scan.issues)?)
        .execute(&mut *tx)
        .await?;
    for (hash, data) in scan.contents {
        crate::storage::put(&mut tx, &hash, &data).await?;
    }
    for (path, file) in &scan.files {
        sqlx::query("INSERT INTO checkpoint_files VALUES(?,?,?,?,?)")
            .bind(&id)
            .bind(path)
            .bind(&file.hash)
            .bind(file.size as i64)
            .bind(snapshot.then_some(&file.hash))
            .execute(&mut *tx)
            .await?;
    }
    if let Some((_, keep)) = automatic {
        let limit = if keep == 0 { 20 } else { keep };
        let old:Vec<String>=sqlx::query_scalar("SELECT c.id FROM events e JOIN checkpoints c ON c.id=json_extract(e.metadata,'$.id') AND c.session_id=e.session_id WHERE e.session_id=? AND e.kind='checkpoint.created' AND json_extract(e.metadata,'$.trigger') IS NOT NULL ORDER BY e.id DESC LIMIT -1 OFFSET ?")
          .bind(sid).bind(limit as i64-1).fetch_all(&mut *tx).await?;
        for expired in old {
            sqlx::query("DELETE FROM checkpoint_files WHERE checkpoint_id=?")
                .bind(&expired)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM checkpoints WHERE id=?")
                .bind(&expired)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM blobs WHERE hash NOT IN (SELECT blob_hash FROM checkpoint_files WHERE blob_hash IS NOT NULL UNION SELECT blob_hash FROM recovery_points WHERE blob_hash IS NOT NULL)").execute(&mut *tx).await?;
            event(
                &mut tx,
                sid,
                "checkpoint",
                "checkpoint.expired",
                None,
                json!({"id":expired}),
            )
            .await?;
        }
    }
    if snapshot {
        let used: i64 = sqlx::query_scalar("SELECT coalesce(sum(length(data)),0) FROM blobs")
            .fetch_one(&mut *tx)
            .await?;
        ensure!(
            used <= i64::from(store_mib) << 20,
            "store blob limit exceeded; checkpoint rolled back"
        );
    }
    let summary = json!({"id":id,"trigger":automatic.map(|a|a.0),"digest":fingerprint,"files":scan.files.len(),"snapshot":snapshot,"unavailable":scan.issues.len()});
    event(
        &mut tx,
        sid,
        "checkpoint",
        "checkpoint.created",
        None,
        summary.clone(),
    )
    .await?;
    tx.commit().await?;
    Ok(summary)
}
pub async fn list(store: &Store, sid: &str) -> Result<Vec<Value>> {
    Ok(sqlx::query("SELECT id,at_ms,snapshot FROM checkpoints WHERE session_id=? ORDER BY at_ms,id").bind(sid).fetch_all(&store.db).await?.iter()
        .map(|r|json!({"id":r.get::<String,_>("id"),"at_ms":r.get::<i64,_>("at_ms"),"snapshot":r.get::<bool,_>("snapshot")})).collect())
}
pub async fn inspect(store: &Store, id: &str) -> Result<Value> {
    let header=sqlx::query("SELECT c.*,s.project_id,s.exclusions,s.root_identity FROM checkpoints c JOIN sessions s ON c.session_id=s.id WHERE c.id=?")
        .bind(id).fetch_optional(&store.db).await?.context("unknown checkpoint ID")?;
    let mut files = BTreeMap::new();
    for r in sqlx::query("SELECT path,hash,size,blob_hash IS NOT NULL AS stored FROM checkpoint_files WHERE checkpoint_id=?").bind(id).fetch_all(&store.db).await? {
        files.insert(r.get::<String,_>("path"),json!({"hash":r.get::<String,_>("hash"),"size":r.get::<i64,_>("size"),"stored":r.get::<bool,_>("stored")}));
    }
    Ok(
        json!({"id":id,"session_id":header.get::<String,_>("session_id"),"project_id":header.get::<i64,_>("project_id"),
        "exclusions":parse(&header,"exclusions")?,"root_identity":header.get::<Option<String>,_>("root_identity"),
        "at_ms":header.get::<i64,_>("at_ms"),"issues":parse(&header,"issues")?,"files":files}),
    )
}
pub async fn diff(store: &Store, a: &str, b: &str) -> Result<Value> {
    let (a, b) = tokio::try_join!(inspect(store, a), inspect(store, b))?;
    ensure!(
        a["project_id"] == b["project_id"],
        "checkpoints belong to different projects"
    );
    let mut changes = vec![];
    ensure!(
        a["root_identity"].is_null()
            || b["root_identity"].is_null()
            || a["root_identity"] == b["root_identity"],
        "checkpoints refer to different directories at the same path"
    );
    let policies = [
        files::Policy::new(serde_json::from_value(a["exclusions"].clone())?)?,
        files::Policy::new(serde_json::from_value(b["exclusions"].clone())?)?,
    ];
    let mut keys = BTreeSet::new();
    for manifest in [&a, &b] {
        for field in ["files", "issues"] {
            keys.extend(
                manifest[field]
                    .as_object()
                    .context("invalid checkpoint manifest")?
                    .keys(),
            );
        }
    }
    for key in keys {
        let x = &a["files"][key];
        let y = &b["files"][key];
        let unavailable = [&a, &b].iter().any(|v| {
            std::path::Path::new(key).ancestors().any(|p| {
                v["issues"]
                    .get(p.to_string_lossy().replace('\\', "/"))
                    .is_some()
            })
        });
        let excluded = key
            .split('/')
            .any(|name| policies.iter().any(|p| p.excluded(name)));
        let kind = if unavailable || excluded {
            "unknown"
        } else if x.is_null() {
            "added"
        } else if y.is_null() {
            "deleted"
        } else if x["hash"] != y["hash"] {
            "modified"
        } else {
            continue;
        };
        changes.push(json!({"path":key,"kind":kind,"before":x["hash"],"after":y["hash"]}));
    }
    Ok(json!(changes))
}
