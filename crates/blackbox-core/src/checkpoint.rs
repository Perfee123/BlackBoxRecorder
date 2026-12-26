use crate::{
    files, session,
    store::{self, Store, event, parse},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::{BTreeMap, BTreeSet};

pub async fn create(
    store: &Store,
    sid: &str,
    snapshot: bool,
    capture_mib: u32,
    store_mib: u32,
) -> Result<Value> {
    store.running(sid).await?;
    ensure!(
        (1..=256).contains(&capture_mib) && (1..=1024).contains(&store_mib),
        "capture budget must be 1..256 MiB and blob budget 1..1024 MiB"
    );
    let (root, policy, handle) = session::project(store, sid).await?;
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
    let mut tx = store.begin_active(sid).await?;
    sqlx::query("INSERT INTO checkpoints VALUES(?,?,?,?,?)")
        .bind(&id)
        .bind(sid)
        .bind(store::now())
        .bind(snapshot)
        .bind(serde_json::to_string(&scan.issues)?)
        .execute(&mut *tx)
        .await?;
    for (hash, data) in scan.contents {
        sqlx::query("INSERT OR IGNORE INTO blobs VALUES(?,?)")
            .bind(hash)
            .bind(data)
            .execute(&mut *tx)
            .await?;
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
    let summary = json!({"id":id,"files":scan.files.len(),"snapshot":snapshot,"unavailable":scan.issues.len()});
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
    let keys: BTreeSet<_> = [&a, &b]
        .into_iter()
        .flat_map(|v| {
            v["files"]
                .as_object()
                .unwrap()
                .keys()
                .chain(v["issues"].as_object().unwrap().keys())
        })
        .collect();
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
