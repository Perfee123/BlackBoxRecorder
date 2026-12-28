//! Field protection for Windows stores. Every sensitive write reads the policy under the
//! same SQLite write lock as the data, including writers opened before migration.
use crate::{
    files::FILE_LIMIT,
    store::{self, Store},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sqlx::{Row, SqliteConnection};

fn dpapi(data: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    #[cfg(windows)]
    return crate::windows::protect(data, encrypt);
    #[cfg(not(windows))]
    {
        let _ = (data, encrypt);
        anyhow::bail!("DPAPI requires Windows")
    }
}
const HEADER: &[u8] = b"BBR-GCM1";
fn random<const N: usize>() -> Result<[u8; N]> {
    use ring::rand::{SecureRandom, SystemRandom};
    let mut b = [0; N];
    SystemRandom::new()
        .fill(&mut b)
        .map_err(|_| anyhow::anyhow!("secure random generation failed"))?;
    Ok(b)
}
pub(crate) fn crypt(key: &[u8], aad: &[u8], data: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use ring::aead::*;
    let key = LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, key)
            .map_err(|_| anyhow::anyhow!("expected a 32-byte key"))?,
    );
    if encrypt {
        let nonce = random::<12>()?;
        let mut v = data.to_vec();
        key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(aad), &mut v)
            .map_err(|_| anyhow::anyhow!("encryption failed"))?;
        Ok([nonce.as_slice(), &v].concat())
    } else {
        let (nonce, cipher) = data
            .split_at_checked(12)
            .context("truncated protected content")?;
        let mut v = cipher.to_vec();
        let plain = key
            .open_in_place(
                Nonce::try_assume_unique_for_key(nonce).unwrap(),
                Aad::from(aad),
                &mut v,
            )
            .map_err(|_| anyhow::anyhow!("wrong key or damaged protected content"))?;
        Ok(plain.to_vec())
    }
}
pub(crate) fn transform(data: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    if encrypt {
        let key = random::<32>()?;
        let wrapped = dpapi(&key, true)?;
        let len = u32::try_from(wrapped.len())?.to_le_bytes();
        let header = [HEADER, &len, &wrapped].concat();
        let sealed = crypt(&key, &header, data, true)?;
        Ok([header, sealed].concat())
    } else if let Some(rest) = data.strip_prefix(HEADER) {
        let (len, rest) = rest.split_at_checked(4).context("missing wrapped key")?;
        let (wrapped, cipher) = rest
            .split_at_checked(u32::from_le_bytes(len.try_into()?) as usize)
            .context("invalid wrapped key length")?;
        crypt(
            &dpapi(wrapped, false)?,
            &data[..data.len() - cipher.len()],
            cipher,
            false,
        )
    } else {
        dpapi(data, false)
    }
}
pub(crate) fn decode(data: Vec<u8>, protected: bool) -> Result<Vec<u8>> {
    if protected {
        transform(&data, false)
    } else {
        Ok(data)
    }
}
pub(crate) async fn enabled(db: &mut SqliteConnection) -> Result<bool> {
    Ok(
        sqlx::query_scalar("SELECT protected FROM storage_settings WHERE id=1")
            .fetch_one(db)
            .await?,
    )
}
pub(crate) async fn put(db: &mut SqliteConnection, key: &str, data: &[u8]) -> Result<()> {
    ensure!(
        data.len() <= FILE_LIMIT as usize && blake3::hash(data).to_hex().as_str() == key,
        "invalid blob length or content"
    );
    if let Some((bytes, protected)) = sqlx::query_as::<_, (Vec<u8>, bool)>(
        "SELECT data,protected FROM blobs WHERE hash=? AND length(data)<=?",
    )
    .bind(key)
    .bind(FILE_LIMIT as i64 + 4096)
    .fetch_optional(&mut *db)
    .await?
    {
        ensure!(
            decode(bytes, protected)? == data,
            "existing snapshot blob is damaged"
        );
        return Ok(());
    }
    let protected = enabled(db).await?;
    let cipher = protected.then(|| transform(data, true)).transpose()?;
    sqlx::query("INSERT INTO blobs(hash,data,protected) VALUES(?,?,?)")
        .bind(key)
        .bind(cipher.as_deref().unwrap_or(data))
        .bind(protected)
        .execute(db)
        .await?;
    Ok(())
}

pub(crate) fn public_command(command: &Value) -> Value {
    let mut cmd = command.clone();
    if let Some(args) = cmd["arguments"].as_array() {
        if cmd["argv_hash"].is_null()
            && let Some(program) = cmd["program"].as_str()
        {
            let mut argv = vec![program.to_string()];
            argv.extend(args.iter().filter_map(Value::as_str).map(str::to_owned));
            cmd["argv_hash"] = json!(crate::verify::fingerprint(&argv));
        }
        cmd["arguments"] = Value::Null;
    }
    cmd
}
pub(crate) async fn event_fields(
    db: &mut SqliteConnection,
    mut m: Value,
) -> Result<(String, Option<Vec<u8>>)> {
    let raw = serde_json::to_string(&m)?;
    ensure!(raw.len() <= 65536, store::RecordingError::EventTooLarge);
    let sensitive = !m["payload"].is_null() || m["command"]["arguments"].is_array();
    if !sensitive || !enabled(db).await? {
        return Ok((raw, None));
    }
    if !m["payload"].is_null() {
        m["payload"] = Value::Null;
    }
    if m["command"].is_object() {
        m["command"] = public_command(&m["command"]);
    }
    Ok((m.to_string(), Some(transform(raw.as_bytes(), true)?)))
}
pub(crate) fn event_metadata(row: &sqlx::sqlite::SqliteRow) -> Result<Value> {
    match row.try_get::<Option<&[u8]>, _>("sealed")? {
        Some(data) => Ok(serde_json::from_slice(&transform(data, false)?)?),
        None => store::parse(row, "metadata"),
    }
}
pub(crate) fn details(command: &Value, output: &Value) -> Result<Vec<u8>> {
    transform(
        &serde_json::to_vec(&json!({"command":command,"output":output}))?,
        true,
    )
}
pub async fn protected(store: &Store) -> Result<bool> {
    let mut db = store.db.acquire().await?;
    enabled(&mut db).await
}
pub async fn usage(store: &Store) -> Result<Value> {
    let r=sqlx::query("SELECT protected,keep_days,(SELECT coalesce(sum(length(data)),0) FROM blobs) AS blob_bytes,
      (SELECT count(*) FROM sessions) AS sessions,(SELECT page_count FROM pragma_page_count)*(SELECT page_size FROM pragma_page_size) AS allocated,
      (SELECT freelist_count FROM pragma_freelist_count)*(SELECT page_size FROM pragma_page_size) AS reusable FROM storage_settings WHERE id=1")
      .fetch_one(&store.db).await?;
    Ok(
        json!({"protection":if r.get::<bool,_>("protected"){"dpapi"}else{"plaintext"},"keep_days":r.get::<Option<i64>,_>("keep_days"),
        "blob_bytes":r.get::<i64,_>("blob_bytes"),"database_bytes":r.get::<i64,_>("allocated"),"reusable_bytes":r.get::<i64,_>("reusable"),
        "sessions":r.get::<i64,_>("sessions"),"wal_bytes":store.dir.join("blackbox.sqlite3-wal").metadata().map(|m|m.len()).unwrap_or(0)}),
    )
}

pub async fn encrypt(store: &Store, confirm: bool) -> Result<Value> {
    ensure!(
        confirm,
        "back up the store, close active sessions, then use --confirm"
    );
    let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
    let db = &mut *tx;
    ensure!(!enabled(db).await?, "store is already protected");
    let busy: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE status IN ('running','stopping'))
     OR EXISTS(SELECT 1 FROM verification_results WHERE status='running')
     OR EXISTS(SELECT 1 FROM mcp_requests WHERE status='pending')
     OR EXISTS(SELECT 1 FROM recovery_batches WHERE state='running')
     OR EXISTS(SELECT 1 FROM recovery_journal WHERE state IN ('prepared','staged'))",
    )
    .fetch_one(&mut *db)
    .await?;
    ensure!(
        !busy,
        "stop sessions and finish any pending operations first"
    );
    let probe = transform(b"BlackBoxRecorder", true)?;
    ensure!(
        transform(&probe, false)? == b"BlackBoxRecorder",
        "DPAPI round trip failed"
    );
    sqlx::query("UPDATE storage_settings SET protected=1,probe=? WHERE id=1")
        .bind(probe)
        .execute(&mut *db)
        .await?;
    let mut cursor = 0i64;
    while let Some((row, config)) = sqlx::query_as::<_, (i64, String)>(
        "SELECT rowid,config FROM mcp_servers WHERE rowid>? ORDER BY rowid LIMIT 1",
    )
    .bind(cursor)
    .fetch_optional(&mut *db)
    .await?
    {
        sqlx::query("UPDATE mcp_servers SET config=? WHERE rowid=?")
            .bind(crate::registry::seal_config(&config)?)
            .bind(row)
            .execute(&mut *db)
            .await?;
        cursor = row;
    }
    // Keyset pagination keeps the working set bounded, even during conversion.
    let mut last = 0i64;
    while let Some((n, key, data)) = sqlx::query_as::<_, (i64, String, Vec<u8>)>(
        "SELECT rowid,hash,data FROM blobs WHERE rowid>? ORDER BY rowid LIMIT 1",
    )
    .bind(last)
    .fetch_optional(&mut *db)
    .await?
    {
        ensure!(
            data.len() <= FILE_LIMIT as usize && blake3::hash(&data).to_hex().as_str() == key,
            "damaged snapshot. Migration cancelled"
        );
        let encrypted = transform(&data, true)?;
        ensure!(
            transform(&encrypted, false)? == data,
            "DPAPI snapshot verification failed"
        );
        sqlx::query("UPDATE blobs SET data=?,protected=1 WHERE rowid=?")
            .bind(encrypted)
            .bind(n)
            .execute(&mut *db)
            .await?;
        last = n;
    }
    last = 0;
    while let Some((n, body)) = sqlx::query_as::<_, (i64, String)>(
        "SELECT rowid,body FROM project_memory WHERE rowid>? ORDER BY rowid LIMIT 1",
    )
    .bind(last)
    .fetch_optional(&mut *db)
    .await?
    {
        sqlx::query("UPDATE project_memory SET body='[protected]',sealed=? WHERE rowid=?")
            .bind(transform(body.as_bytes(), true)?)
            .bind(n)
            .execute(&mut *db)
            .await?;
        last = n;
    }
    last = 0;
    while let Some((n,command,output))=sqlx::query_as::<_,(i64,String,Option<String>)>("SELECT rowid,command,output FROM verification_results WHERE rowid>? ORDER BY rowid LIMIT 1")
        .bind(last).fetch_optional(&mut *db).await?{
        let cmd=serde_json::from_str(&command)?;
        let out=serde_json::from_str(output.as_deref().unwrap_or("null"))?;
        sqlx::query("UPDATE verification_results SET command=?,output=NULL,sealed=? WHERE rowid=?")
            .bind(public_command(&cmd).to_string()).bind(details(&cmd,&out)?).bind(n).execute(&mut *db).await?;
        last=n;
    }
    last = 0;
    while let Some((n,m))=sqlx::query_as::<_,(i64,String)>("SELECT id,metadata FROM events WHERE id>? AND
        (json_type(metadata,'$.payload') IS NOT NULL OR json_type(metadata,'$.command.arguments')='array') ORDER BY id LIMIT 1")
        .bind(last).fetch_optional(&mut *db).await?{
        let (redacted,sealed)=event_fields(db,serde_json::from_str(&m)?).await?;
        sqlx::query("UPDATE events SET metadata=?,sealed=? WHERE id=?").bind(redacted).bind(sealed).bind(n).execute(&mut *db).await?;
        last=n;
    }
    for table in ["events", "verification_results", "project_memory"] {
        let mut cursor = 0i64;
        let query = format!(
            "SELECT rowid,sealed FROM {table} WHERE rowid>? AND sealed IS NOT NULL ORDER BY rowid LIMIT 1"
        );
        while let Some((row, sealed)) = sqlx::query_as::<_, (i64, Vec<u8>)>(&query)
            .bind(cursor)
            .fetch_optional(&mut *db)
            .await?
        {
            transform(&sealed, false).context("migration verification failed")?;
            cursor = row;
        }
    }
    tx.commit().await?;
    let mut status = usage(store).await?;
    let checkpoint = sqlx::query_as::<_, (i64, i64, i64)>("PRAGMA wal_checkpoint(TRUNCATE)")
        .fetch_one(&store.db)
        .await;
    status["wal_truncated"] = json!(matches!(checkpoint, Ok((0, _, _))));
    Ok(status)
}

pub async fn retention(store: &Store, days: u32) -> Result<Value> {
    ensure!(days <= 36500, "use 1..36500 days or 0 to disable cleanup");
    sqlx::query("UPDATE storage_settings SET keep_days=? WHERE id=1")
        .bind((days > 0).then_some(days))
        .execute(&store.db)
        .await?;
    usage(store).await
}
pub async fn cleanup(store: &Store, token: Option<&str>, confirm: bool) -> Result<Value> {
    cleanup_selection(store, None, token, confirm).await
}

/// A selected session uses the same transaction and reference checks as retention cleanup.
pub async fn cleanup_selection(
    store: &Store,
    selected: Option<&str>,
    token: Option<&str>,
    confirm: bool,
) -> Result<Value> {
    let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
    let days: Option<i64> = sqlx::query_scalar("SELECT keep_days FROM storage_settings WHERE id=1")
        .fetch_one(&mut *tx)
        .await?;
    let cutoff = if selected.is_some() {
        i64::MAX
    } else {
        store::now() - days.context("set a retention period first")? * 86_400_000
    };
    let ids:Vec<String>=sqlx::query_scalar("SELECT id FROM sessions s WHERE status IN ('stopped','interrupted') AND ended_ms<?1 AND (?2 IS NULL OR s.id=?2)
        AND NOT EXISTS(SELECT 1 FROM recovery_batches WHERE session_id=s.id)
        AND NOT EXISTS(SELECT 1 FROM recovery_points WHERE session_id=s.id)
        AND NOT EXISTS(SELECT 1 FROM mcp_requests WHERE session_id=s.id AND status='pending')
        AND NOT EXISTS(SELECT 1 FROM verification_results WHERE session_id=s.id AND status='running')
        ORDER BY ended_ms,id LIMIT 100").bind(cutoff).bind(selected).fetch_all(&mut *tx).await?;
    ensure!(
        selected.is_none() || ids.len() == 1,
        "Select a closed session without recovery journals, safety points or pending operations"
    );
    let key = blake3::hash(&serde_json::to_vec(&(&store.dir, days, &ids))?)
        .to_hex()
        .to_string();
    if confirm {
        ensure!(
            token == Some(&key),
            "cleanup selection changed. Preview again"
        );
        for id in &ids {
            for sql in [
                "DELETE FROM checkpoint_files WHERE checkpoint_id IN (SELECT id FROM checkpoints WHERE session_id=?)",
                "DELETE FROM checkpoints WHERE session_id=?",
                "DELETE FROM verification_results WHERE session_id=?",
                "DELETE FROM mcp_requests WHERE session_id=?",
                "DELETE FROM events WHERE session_id=?",
                "DELETE FROM sessions WHERE id=?",
            ] {
                sqlx::query(sql).bind(id).execute(&mut *tx).await?;
            }
        }
        if !ids.is_empty() {
            sqlx::query("DELETE FROM blobs WHERE hash NOT IN (SELECT blob_hash FROM checkpoint_files WHERE blob_hash IS NOT NULL UNION SELECT blob_hash FROM recovery_points WHERE blob_hash IS NOT NULL)").execute(&mut *tx).await?;
        }
    } else {
        ensure!(token.is_none(), "use --confirm with the reviewed token")
    }
    tx.commit().await?;
    Ok(json!({"sessions":ids,"token":key,"applied":confirm,"keep_days":days}))
}
