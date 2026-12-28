//! Journaled, per-file recovery. Never replay an interrupted operation automatically.
use crate::{
    files::{self, FILE_LIMIT, Policy},
    session,
    store::{self, Store},
};
use anyhow::{Context, Result, ensure};
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{ErrorKind, Read};
#[cfg(windows)]
use std::io::{Seek, Write};

pub async fn list(store: &Store, sid: &str) -> Result<Value> {
    list_points(store, sid, false).await
}

/// Distinguish safety copies in the workspace while preserving the CLI point types.
pub async fn list_points(store: &Store, sid: &str, distinguish_safety: bool) -> Result<Value> {
    let rows=sqlx::query_scalar::<_,String>("SELECT json_object('id',id,'at_ms',at_ms,'type',kind,'path',path,'files',n)
        FROM (SELECT c.id,c.at_ms,'snapshot' kind,NULL path,count(*) n FROM checkpoints c
          JOIN checkpoint_files f ON c.id=f.checkpoint_id WHERE c.session_id=? AND c.snapshot AND f.blob_hash IS NOT NULL GROUP BY c.id
          UNION ALL SELECT p.id,p.at_ms,CASE WHEN ? AND j.id IS NOT NULL THEN 'safety' ELSE 'single_file' END,p.path,1 FROM recovery_points p LEFT JOIN recovery_journal j ON j.id=p.id WHERE p.session_id=? AND p.blob_hash IS NOT NULL)
        ORDER BY at_ms DESC LIMIT 1001").bind(sid).bind(distinguish_safety).bind(sid).fetch_all(&store.db).await?;
    let points: Vec<Value> = rows
        .iter()
        .take(1000)
        .map(|s| serde_json::from_str(s))
        .collect::<Result<_, _>>()?;
    Ok(json!({"points":points,"truncated":rows.len()>1000}))
}

fn safe_component(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.contains(['\\', ':', '*', '?', '"', '<', '>', '|'])
        && !name.chars().any(char::is_control)
        && !matches!(
            base.as_str(),
            "AUX" | "NUL" | "PRN" | "CON" | "CONIN$" | "CONOUT$"
        )
        && !["LPT", "COM"].iter().any(|p| {
            base.strip_prefix(p)
                .is_some_and(|s| s.chars().count() == 1 && s.chars().all(char::is_numeric))
        })
}
fn regular(meta: &cap_std::fs::Metadata) -> Result<()> {
    ensure!(!meta.is_symlink(), "refusing a link");
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        ensure!(
            meta.file_attributes() & 0x400 == 0,
            "refusing a reparse point"
        );
    }
    Ok(())
}
pub(crate) fn validate_path(path: &str, policy: &Policy) -> Result<()> {
    ensure!(
        path.len() <= 4096
            && path.split('/').count() <= 129
            && path
                .split('/')
                .all(|s| safe_component(s) && !policy.excluded(s) && !s.contains('~')),
        "use an eligible relative path with / separators (no device or short names)"
    );
    Ok(())
}
fn parent(root: Dir, path: &str, create: bool) -> Result<Option<Vec<Dir>>> {
    let mut chain = vec![root];
    let mut parts = path.split('/');
    parts.next_back();
    for part in parts {
        let dir = chain.last().unwrap();
        match dir.symlink_metadata(part) {
            Ok(meta) => {
                regular(&meta)?;
                ensure!(meta.is_dir(), "expected directory");
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if !create {
                    return Ok(None);
                }
                dir.create_dir(part)?;
            }
            Err(e) => return Err(e.into()),
        }
        let child = dir.open_dir_nofollow(part)?;
        regular(&child.dir_metadata()?)?;
        chain.push(child);
    }
    Ok(Some(chain))
}
fn current(dir: &Dir, name: &str, apply: bool) -> Result<Option<(File, Vec<u8>)>> {
    match dir.symlink_metadata(name) {
        Ok(meta) => {
            regular(&meta)?;
            ensure!(meta.is_file(), "expected an ordinary file");
        }
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    let mut opt = OpenOptions::new();
    opt.read(true).write(apply).follow(FollowSymlinks::No);
    #[cfg(windows)]
    {
        use cap_std::fs::OpenOptionsExt;
        // Deny concurrent writers. Atomic NTFS replacement requires delete sharing.
        opt.share_mode(if apply { 1 | 4 } else { 1 });
    }
    let mut file = dir
        .open_with(name, &opt)
        .context("close other writers and check file permissions")?;
    let meta = file.metadata()?;
    regular(&meta)?;
    ensure!(
        meta.is_file() && meta.nlink() == 1 && meta.len() <= FILE_LIMIT,
        "unsafe, linked or oversized file"
    );
    let mut data = vec![];
    (&mut file).take(FILE_LIMIT + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() as u64 == meta.len() && file.metadata()?.modified()? == meta.modified()?,
        "file changed during read"
    );
    Ok(Some((file, data)))
}
fn hash(data: &[u8]) -> String {
    blake3::hash(data).to_hex().to_string()
}
fn sample(data: &[u8]) -> Value {
    let text = std::str::from_utf8(data)
        .ok()
        .filter(|s| !s.contains('\0'))
        .map(|s| s.chars().take(4096).collect::<String>());
    json!({"bytes":data.len(),"truncated":text.as_ref().is_some_and(|s|s.len()<data.len()),"text":text})
}

/// Inspect recorded bytes without opening the current project or preparing a restore.
pub async fn snapshot_sample(store: &Store, point: &str, path: &str) -> Result<Value> {
    ensure!(
        point.len() <= 128 && path.len() <= 4096,
        "Invalid snapshot reference"
    );
    let (_, hash, data) = content(store, point, path).await?;
    let mut view = sample(&data);
    view["hash"] = json!(hash);
    Ok(view)
}

pub(crate) async fn content(
    store: &Store,
    point: &str,
    path: &str,
) -> Result<(String, String, Vec<u8>)> {
    let (sid,expected,data,protected):(String,String,Vec<u8>,bool)=sqlx::query_as(
        "SELECT c.session_id,f.hash,b.data,b.protected FROM checkpoints c JOIN checkpoint_files f ON c.id=f.checkpoint_id
        JOIN blobs b ON b.hash=f.blob_hash WHERE c.id=? AND c.snapshot AND f.path=? AND length(b.data)<=?
        UNION ALL SELECT p.session_id,p.blob_hash,b.data,b.protected FROM recovery_points p JOIN blobs b ON p.blob_hash=b.hash
        WHERE p.id=? AND p.path=? AND length(b.data)<=?")
        .bind(point).bind(path).bind(FILE_LIMIT as i64+4096).bind(point).bind(path).bind(FILE_LIMIT as i64+4096)
        .fetch_optional(&store.db).await?.context("no stored content for that point and path")?;
    let bytes = crate::storage::decode(data, protected)?;
    ensure!(
        bytes.len() <= FILE_LIMIT as usize && hash(&bytes) == expected,
        "stored content failed hash check"
    );
    Ok((sid, expected, bytes))
}
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Selection {
    pub point: String,
    pub path: String,
}
#[derive(Serialize, Deserialize, Debug)]
pub struct Plan {
    pub session: String,
    pub token: String,
    pub files: Vec<Value>,
}
impl Selection {
    fn new(point: &str, path: &str) -> Self {
        Self {
            point: point.into(),
            path: path.into(),
        }
    }
}
pub async fn plan(store: &Store, items: &[Selection], show: bool) -> Result<Plan> {
    ensure!((1..=64).contains(&items.len()), "select 1..64 files");
    let mut keys = std::collections::BTreeSet::new();
    let mut session = String::new();
    let mut files = vec![];
    for item in items {
        ensure!(
            keys.insert(item.path.to_lowercase()),
            "duplicate destination"
        );
        let (sid, expected, bytes) = content(store, &item.point, &item.path).await?;
        ensure!(
            session.is_empty() || session == sid,
            "batch must use one recording"
        );
        session = sid;
        let (root, policy, dir) = session::project(store, &session).await?;
        validate_path(&item.path, &policy)?;
        let identity = files::identity(&dir)?;
        ensure!(
            store.session(&session).await?["root_identity"] == identity,
            "need recorded directory identity"
        );
        store::separate(&root, &store.dir)?;
        let chain = parent(dir, &item.path, false)?;
        let name = item.path.rsplit('/').next().unwrap();
        let parent_id = chain
            .as_ref()
            .and_then(|dirs| dirs.last())
            .map(files::identity)
            .transpose()?;
        let existing = if let Some(chain) = &chain {
            files::check_anchor(&root, &chain[0])?;
            current(chain.last().unwrap(), name, false)?
        } else {
            None
        };
        let before = existing.as_ref().map(|(_, data)| data.as_slice());
        let same = before == Some(bytes.as_slice());
        let old_id = existing
            .as_ref()
            .map(|(file, _)| file.metadata().map(|m| format!("{}:{}", m.dev(), m.ino())))
            .transpose()?;
        let mut summary = json!({"point":item.point,"path":item.path,"current_hash":before.map(hash),"snapshot_hash":expected,
            "identity":identity,"parent_id":parent_id,"file_id":old_id,"needs_parents":chain.is_none(),"conflict":!same&&before.is_some(),
            "action":if same{"unchanged"}else if before.is_some(){"replace"}else{"create"},"applied":false});
        if show {
            summary["current"] = json!(before.map(sample));
            summary["snapshot"] = sample(&bytes);
        }
        files.push(summary);
    }
    let mut bound = files.clone();
    for item in &mut bound {
        item.as_object_mut().unwrap().remove("current");
        item.as_object_mut().unwrap().remove("snapshot");
    }
    let token = hash(&serde_json::to_vec(&(&session, bound))?);
    Ok(Plan {
        session,
        files,
        token,
    })
}
pub async fn preview(store: &Store, point: &str, path: &str, show: bool) -> Result<Value> {
    let mut p = plan(store, &[Selection::new(point, path)], show).await?;
    let mut v = p.files.pop().unwrap();
    v["token"] = json!(p.token);
    Ok(v)
}
pub async fn apply(
    store: &Store,
    point: &str,
    path: &str,
    token: &str,
    confirm: bool,
) -> Result<Value> {
    apply_one(store, point, path, token, confirm, false).await
}
pub async fn apply_one(
    store: &Store,
    point: &str,
    path: &str,
    token: &str,
    confirm: bool,
    parents: bool,
) -> Result<Value> {
    let v = apply_batch(
        store,
        &[Selection::new(point, path)],
        token,
        confirm,
        parents,
    )
    .await?;
    let mut item = v["files"][0].clone();
    item["batch"] = v["batch"].clone();
    Ok(item)
}
pub async fn apply_batch(
    store: &Store,
    items: &[Selection],
    token: &str,
    confirm: bool,
    parents: bool,
) -> Result<Value> {
    ensure!(confirm, "review the preview and pass --confirm");
    ensure!(cfg!(windows), "atomic apply requires Windows");
    let mut p = plan(store, items, false).await?;
    ensure!(p.token == token, "conflict: preview changed, review again");
    ensure!(
        parents || !p.files.iter().any(|v| v["needs_parents"] == true),
        "preview shows missing directories, use --parents to authorize creation"
    );
    let batch = store::id();
    let _lease = store.acquire_lease(&batch)?;
    sqlx::query("INSERT INTO recovery_batches VALUES(?,?,?,'running',?)")
        .bind(&batch)
        .bind(&p.session)
        .bind(store::now())
        .bind(serde_json::to_string(&p.files)?)
        .execute(&store.db)
        .await?;
    for (index, item) in items.iter().enumerate() {
        if p.files[index]["action"] == "unchanged" {
            continue;
        }
        #[cfg(windows)]
        if let Err(e) = restore(
            store,
            &p.session,
            &batch,
            index,
            item,
            &mut p.files[index],
            parents,
        )
        .await
        {
            sqlx::query("UPDATE recovery_batches SET state='review' WHERE id=?")
                .bind(&batch)
                .execute(&store.db)
                .await?;
            return Err(e).with_context(|| {
                format!(
                    "batch {batch} stopped at {}. Check recover journal {}",
                    item.path, p.session
                )
            });
        }
        #[cfg(not(windows))]
        let _ = (item, &mut p);
    }
    sqlx::query("UPDATE recovery_batches SET state='complete' WHERE id=?")
        .bind(&batch)
        .execute(&store.db)
        .await?;
    Ok(json!({"batch":batch,"files":p.files}))
}
#[cfg(windows)]
fn verify_stage(file: &mut File, expected: &str) -> Result<()> {
    file.rewind()?;
    let mut bytes = vec![];
    file.take(FILE_LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!(hash(&bytes) == expected, "recovery hash mismatch");
    Ok(())
}
#[cfg(windows)]
async fn restore(
    store: &Store,
    sid: &str,
    batch: &str,
    index: usize,
    item: &Selection,
    summary: &mut Value,
    parents: bool,
) -> Result<()> {
    use crate::windows;
    let (source, expected, bytes) = content(store, &item.point, &item.path).await?;
    ensure!(
        source == sid && summary["snapshot_hash"] == expected,
        "snapshot changed"
    );
    let (root, policy, dir) = session::project(store, sid).await?;
    ensure!(
        summary["identity"] == files::identity(&dir)?,
        "root changed"
    );
    validate_path(&item.path, &policy)?;
    let chain = parent(dir, &item.path, parents)?.context("parent disappeared")?;
    let dir = chain.last().unwrap();
    let parent_id = files::identity(dir)?;
    ensure!(
        summary["needs_parents"] == true || summary["parent_id"] == parent_id,
        "parent directory was replaced"
    );
    let name = item.path.rsplit('/').next().unwrap();
    let old = current(dir, name, true)?;
    let before = old.as_ref().map(|(_, data)| hash(data));
    ensure!(
        summary["current_hash"] == json!(before),
        "destination changed"
    );
    if let Some((file, _)) = &old {
        let m = file.metadata()?;
        ensure!(
            summary["file_id"] == format!("{}:{}", m.dev(), m.ino()),
            "destination was replaced"
        );
    }
    let id = store::id();
    let stage = format!(".bbr-stage-{id}");
    let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
    if let Some((_, data)) = &old {
        crate::storage::put(&mut tx, before.as_deref().unwrap(), data).await?;
        let used: i64 = sqlx::query_scalar("SELECT coalesce(sum(length(data)),0) FROM blobs")
            .fetch_one(&mut *tx)
            .await?;
        ensure!(used <= 256 << 20, "safety copy exceeds 256 MiB budget");
    }
    sqlx::query("INSERT INTO recovery_points VALUES(?,?,?,?,?)")
        .bind(&id)
        .bind(sid)
        .bind(&item.path)
        .bind(&before)
        .bind(store::now())
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO recovery_journal VALUES(?,?,?,?,?,?,'prepared',?)")
        .bind(&id)
        .bind(batch)
        .bind(index as i64)
        .bind(&item.point)
        .bind(&expected)
        .bind(&stage)
        .bind(store::now())
        .execute(&mut *tx)
        .await?;
    store::event(
        &mut tx,
        sid,
        "recovery",
        "recovery.prepared",
        Some(&id),
        json!({"path":item.path,"point":item.point,"batch":batch,"had_content":before.is_some()}),
    )
    .await?;
    tx.commit().await?;
    let mut published = false;
    let mut staged = None;
    let outcome: Result<()> = async {
        files::check_anchor(&root, &chain[0])?;
        let file = staged.insert(windows::stage(dir, &stage)?);
        if let Some((dest, _)) = &old {
            windows::copy_access(dest, file)?;
        }
        #[cfg(test)]
        fault("write")?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        verify_stage(file, &expected)?;
        sqlx::query("UPDATE recovery_journal SET state='staged',updated_ms=? WHERE id=?")
            .bind(store::now())
            .bind(&id)
            .execute(&store.db)
            .await?;
        #[cfg(test)]
        fault("staged")?;
        files::check_anchor(&root, &chain[0])?;
        ensure!(file.metadata()?.nlink() == 1, "linked stage");
        let reopened = parent(chain[0].try_clone()?, &item.path, false)?
            .context("parent moved before publication")?;
        ensure!(
            files::identity(reopened.last().unwrap())? == parent_id,
            "parent changed before publication"
        );
        if let Some((dest, _)) = &old {
            // Hash before the final name lookup to minimize the rename race.
            verify_stage(&mut dest.try_clone()?, before.as_deref().unwrap())?;
            let mut opts = OpenOptions::new();
            opts.read(true).follow(FollowSymlinks::No);
            let check = dir.open_with(name, &opts)?;
            let m = check.metadata()?;
            regular(&m)?;
            let saved = dest.metadata()?;
            ensure!(
                m.dev() == saved.dev() && m.ino() == saved.ino() && m.nlink() == 1,
                "destination changed before rename"
            );
        }
        windows::publish(file, dir, name, old.is_some())?;
        published = true;
        #[cfg(test)]
        fault("published")?;
        if let Some((dest, _)) = &old {
            ensure!(
                dest.metadata()?.nlink() == 0,
                "concurrent rename detected. Review the recovery journal"
            );
        }
        verify_stage(file, &expected)?;
        Ok(())
    }
    .await;
    let state = if outcome.is_ok() {
        "applied"
    } else if published
        || staged
            .as_ref()
            .is_some_and(|file| windows::discard(file).is_err())
    {
        "review"
    } else {
        "failed"
    };
    let mut tx = store.db.begin().await?;
    sqlx::query("UPDATE recovery_journal SET state=?,updated_ms=? WHERE id=?")
        .bind(state)
        .bind(store::now())
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    store::event(
        &mut tx,
        sid,
        "recovery",
        &format!("recovery.{state}"),
        Some(&id),
        json!({"path":item.path,"point":item.point,"batch":batch}),
    )
    .await?;
    tx.commit().await?;
    outcome?;
    summary["applied"] = json!(true);
    summary["safety_point"] = json!(id);
    Ok(())
}
#[cfg(test)]
fn fault(phase: &str) -> Result<()> {
    if std::env::var("BBR_UNIT_FAULT").as_deref() == Ok(phase) {
        if phase == "write" {
            return Err(std::io::Error::from_raw_os_error(112).into());
        }
        std::process::exit(76)
    }
    Ok(())
}
pub(crate) async fn reconcile(store: &Store) -> Result<()> {
    let ids: Vec<String> =
        sqlx::query_scalar("SELECT id FROM recovery_batches WHERE state='running'")
            .fetch_all(&store.db)
            .await?;
    for id in ids {
        let Ok(_lease) = store.acquire_lease(&id) else {
            continue;
        };
        let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(
            "UPDATE recovery_batches SET state='interrupted' WHERE id=? AND state='running'",
        )
        .bind(&id)
        .execute(&mut *tx)
        .await?;
        sqlx::query("UPDATE recovery_journal SET state='interrupted' WHERE batch=? AND state IN ('prepared','staged')").bind(&id).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    Ok(())
}
pub async fn journal(store: &Store, sid: &str) -> Result<Value> {
    use sqlx::Row;
    reconcile(store).await?;
    let rows=sqlx::query("SELECT * FROM recovery_batches WHERE session_id=? ORDER BY started_ms DESC,rowid DESC LIMIT 50").bind(sid).fetch_all(&store.db).await?;
    let mut batches = vec![];
    for row in rows {
        let batch: &str = row.get("id");
        let mut files = store::parse(&row, "plan")?;
        let entries = sqlx::query("SELECT * FROM recovery_journal WHERE batch=? ORDER BY ordinal")
            .bind(batch)
            .fetch_all(&store.db)
            .await?;
        for file in files.as_array_mut().context("invalid journal plan")? {
            file["state"] = json!(if file["action"] == "unchanged" {
                "unchanged"
            } else if row.get::<&str, _>("state") == "running" {
                "pending"
            } else {
                "not_attempted"
            });
        }
        for entry in entries {
            let file = files
                .get_mut(usize::try_from(entry.try_get::<i64, _>("ordinal")?)?)
                .context("invalid journal entry position")?;
            file["state"] = json!(entry.get::<String, _>("state"));
            file["applied"] = json!(file["state"] == "applied");
            if file["state"] == "interrupted" || file["state"] == "review" {
                file["applied"] = Value::Null;
            }
            file["safety_point"] = json!(entry.get::<String, _>("id"));
            if file["state"] == "interrupted" || file["state"] == "review" {
                file["stage_name"] = json!(entry.get::<String, _>("stage"));
                if let Ok(now) = preview(
                    store,
                    entry.get("point"),
                    file["path"].as_str().context("invalid journal path")?,
                    false,
                )
                .await
                {
                    file["observed"] = json!(if now["current_hash"] == file["snapshot_hash"] {
                        "target"
                    } else if now["current_hash"] == file["current_hash"] {
                        "original"
                    } else {
                        "conflict"
                    });
                } else {
                    file["observed"] = json!("unavailable")
                }
            }
        }
        batches.push(json!({"id":batch,"started_ms":row.get::<i64,_>("started_ms"),"state":row.get::<String,_>("state"),"files":files}));
    }
    Ok(json!(batches))
}

#[cfg(all(windows, test))]
mod crash_tests {
    use super::*;
    use crate::{checkpoint, session::Recorder};
    use std::{fs, path::PathBuf, process::Command};

    async fn recovery_child(root: std::ffi::OsString) -> Result<()> {
        let store = Store::open(&PathBuf::from(root).join("db"), None).await?;
        let point = std::env::var("BBR_UNIT_POINT")?;
        let items = [Selection::new(&point, "one"), Selection::new(&point, "two")];
        let token = plan(&store, &items, false).await?.token;
        let result = apply_batch(&store, &items, &token, true, false).await;
        assert!(format!("{:#}", result.unwrap_err()).contains("112"));
        Ok(())
    }

    #[tokio::test]
    async fn disk_full_and_hard_exit_around_publication() -> Result<()> {
        if let Some(root) = std::env::var_os("BBR_UNIT_DIRECTORY") {
            return recovery_child(root).await;
        }
        for phase in ["write", "staged", "published"] {
            let tmp = tempfile::tempdir()?;
            let root = tmp.path().join("fixture");
            fs::create_dir(&root)?;
            let data = tmp.path().join("db");
            let store = Store::open(&data, Some(&root)).await?;
            for path in ["one", "two"] {
                fs::write(root.join(path), "snapshot")?;
            }
            let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
            let point = checkpoint::create(&store, &rec.id, true, 1, 1).await?;
            for path in ["one", "two"] {
                fs::write(root.join(path), "recent")?;
            }
            let output = Command::new(std::env::current_exe()?)
                .args([
                    "--exact",
                    "recovery::crash_tests::disk_full_and_hard_exit_around_publication",
                    "--nocapture",
                ])
                .env("BBR_UNIT_DIRECTORY", tmp.path())
                .env("BBR_UNIT_POINT", point["id"].as_str().unwrap())
                .env("BBR_UNIT_FAULT", phase)
                .output()?;
            assert_eq!(
                output.status.code(),
                Some(if phase == "write" { 0 } else { 76 }),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let reopened = Store::open(&data, None).await?;
            let journal = journal(&reopened, &rec.id).await?;
            let first = &journal[0]["files"][0];
            assert_eq!(journal[0]["files"][1]["state"], "not_attempted");
            assert_eq!(fs::read_to_string(root.join("two"))?, "recent");
            assert_eq!(
                fs::read_to_string(root.join("one"))?,
                if phase == "published" {
                    "snapshot"
                } else {
                    "recent"
                }
            );
            if phase == "write" {
                assert_eq!(first["state"], "failed");
            } else {
                assert_eq!(first["state"], "interrupted");
                assert_eq!(
                    first["observed"],
                    if phase == "published" {
                        "target"
                    } else {
                        "original"
                    }
                );
            }
            let undo = first["safety_point"].as_str().unwrap();
            let p = preview(&reopened, undo, "one", true).await?;
            assert_eq!(p["snapshot"]["text"], "recent");
            apply(&reopened, undo, "one", p["token"].as_str().unwrap(), true).await?;
            assert_eq!(fs::read(root.join("one"))?, b"recent");
        }
        Ok(())
    }
}
