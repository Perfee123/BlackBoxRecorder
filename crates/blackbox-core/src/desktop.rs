//! Read projections keep large Git baselines and payloads out of the shell.
use crate::store::Store;
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use sqlx::Row;
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Filters {
    start: i64,
    end: i64,
    step: i64,
    root: String,
    sid: String,
    client: String,
    server: String,
    tool: String,
}

pub async fn analytics(store: &Store, q: Filters) -> Result<Value> {
    ensure!(
        q.start >= 0 && q.end > q.start && q.step >= 60000 && (q.end - q.start) / q.step <= 1000,
        "Invalid date window or interval"
    );
    let mut tx = store.db.begin().await?;
    let scope = "WITH scope AS (SELECT s.* FROM sessions s JOIN projects p ON p.id=s.project_id WHERE (?1='' OR p.root=?1) AND (?2='' OR s.id=?2) AND (?3='' OR coalesce(s.client,'generic')=?3)) ";
    let totals = format!(
        "{scope}SELECT count(*),coalesce(sum(max(0,min(coalesce(ended_ms,?6),?5)-max(started_ms,?4))),0) FROM scope WHERE started_ms<?5 AND coalesce(ended_ms,?5)>?4"
    );
    let (sessions, duration) = sqlx::query_as::<_, (i64, i64)>(&totals)
        .bind(&q.root)
        .bind(&q.sid)
        .bind(&q.client)
        .bind(q.start)
        .bind(q.end)
        .bind(crate::store::now())
        .fetch_one(&mut *tx)
        .await?;
    let events=format!("{scope}SELECT (at_ms-?4)/?6,count(*),sum(kind IN ('file.modified','file.created','file.deleted','file.renamed')),sum(kind IN ('guardian.violation','guardian.decision')),
    sum(CASE WHEN kind='verification.finished' AND json_extract(metadata,'$.status')='passed' THEN 1 ELSE 0 END),
    sum(CASE WHEN kind='verification.finished' AND json_extract(metadata,'$.status') IN ('failed','spawn_failed','timeout','timed_out') THEN 1 ELSE 0 END),
    sum(kind='checkpoint.created'),sum(kind='recovery.applied'),sum(kind='mcp.tool_called')
    FROM events WHERE session_id IN (SELECT id FROM scope) AND at_ms>=?4 AND at_ms<?5 GROUP BY 1 ORDER BY 1");
    let series = sqlx::query_as::<_, (i64, i64, i64, i64, i64, i64, i64, i64, i64)>(&events)
        .bind(&q.root)
        .bind(&q.sid)
        .bind(&q.client)
        .bind(q.start)
        .bind(q.end)
        .bind(q.step)
        .fetch_all(&mut *tx)
        .await?;
    let per_session = format!(
        "{scope}SELECT s.id, count(e.id),coalesce(sum(e.kind IN ('file.modified','file.created','file.deleted','file.renamed')),0),coalesce(sum(e.kind IN ('guardian.violation','guardian.decision')),0),coalesce(sum(e.kind='verification.finished' AND json_extract(e.metadata,'$.status')='passed'),0) FROM scope s LEFT JOIN events e ON e.session_id=s.id AND e.at_ms>=?4 AND e.at_ms<?5 WHERE s.started_ms<?5 AND coalesce(s.ended_ms,?5)>?4 GROUP BY s.id ORDER BY s.started_ms DESC LIMIT 50"
    );
    let comparison: Vec<(String, i64, i64, i64, i64)> = sqlx::query_as(&per_session)
        .bind(&q.root)
        .bind(&q.sid)
        .bind(&q.client)
        .bind(q.start)
        .bind(q.end)
        .fetch_all(&mut *tx)
        .await?;
    let mut breakdown = json!({});
    let mut agent_rows = Vec::<(String, i64)>::new();
    let mut change_rows = Vec::<(String, i64)>::new();
    for (key, field, condition) in [
        (
            "frequent",
            "json_extract(metadata,'$.path')",
            "kind='file.modified' AND json_type(metadata,'$.path')='text'",
        ),
        ("agents", "source", "source GLOB '*_reported'"),
        (
            "changes",
            "kind",
            "kind IN ('file.created','file.modified','file.renamed','file.deleted')",
        ),
    ] {
        let sql = format!(
            "{scope}SELECT {field},count(*) FROM events WHERE session_id IN (SELECT id FROM scope) AND at_ms>=?4 AND at_ms<?5 AND {condition} GROUP BY 1 ORDER BY 2 DESC LIMIT 8"
        );
        let rows: Vec<(String, i64)> = sqlx::query_as(&sql)
            .bind(&q.root)
            .bind(&q.sid)
            .bind(&q.client)
            .bind(q.start)
            .bind(q.end)
            .fetch_all(&mut *tx)
            .await?;
        if key == "agents" {
            agent_rows = rows.clone();
        } else if key == "changes" {
            change_rows = rows.clone();
        }
        breakdown[key] = json!(rows);
    }
    let activity = format!(
        "{scope}SELECT strftime('%w-%H',at_ms/1000,'unixepoch','localtime'),count(*) FROM events WHERE session_id IN (SELECT id FROM scope) AND at_ms>=?4 AND at_ms<?5 GROUP BY 1"
    );
    let hours: Vec<(String, i64)> = sqlx::query_as(&activity)
        .bind(&q.root)
        .bind(&q.sid)
        .bind(&q.client)
        .bind(q.start)
        .bind(q.end)
        .fetch_all(&mut *tx)
        .await?;
    breakdown["hours"] = json!(hours);
    let files = format!(
        "{scope}SELECT json_extract(metadata,'$.path'),count(*) FROM events WHERE session_id IN (SELECT id FROM scope) AND at_ms>=?4 AND at_ms<?5 AND kind IN ('file.modified','file.created','file.deleted','file.renamed') AND json_type(metadata,'$.path')='text' GROUP BY 1"
    );
    // Bound the amount of path data held at once, even for a large store.
    let mut types = std::collections::BTreeMap::<String, i64>::new();
    let mut rows = sqlx::query_as::<_, (String, i64)>(&files)
        .bind(&q.root)
        .bind(&q.sid)
        .bind(&q.client)
        .bind(q.start)
        .bind(q.end)
        .fetch(&mut *tx);
    use futures_util::TryStreamExt;
    while let Some((path, n)) = rows.try_next().await? {
        let ext = std::path::Path::new(&path)
            .extension()
            .and_then(|x| x.to_str())
            .filter(|x| x.len() <= 16)
            .unwrap_or("no extension")
            .to_lowercase();
        let key = if types.len() >= 512 && !types.contains_key(&ext) {
            "other".into()
        } else {
            ext
        };
        *types.entry(key).or_default() += n;
    }
    drop(rows);
    let mut types = types.into_iter().collect::<Vec<_>>();
    types.sort_by_key(|x| std::cmp::Reverse(x.1));
    types.truncate(8);
    breakdown["types"] = json!(types);
    let tools = format!(
        "{scope}SELECT server,tool,count(*),avg(duration_ms),sum(status IN ('protocol_error','tool_error','timeout','transport_error')),sum(request_bytes),coalesce(sum(response_bytes),0) FROM mcp_requests WHERE session_id IN (SELECT id FROM scope) AND started_ms>=?4 AND started_ms<?5 AND (?6='' OR server=?6) AND (?7='' OR tool=?7) GROUP BY server,tool ORDER BY 3 DESC LIMIT 4097"
    );
    let rows = sqlx::query_as::<_, (String, String, i64, Option<f64>, i64, i64, i64)>(&tools)
        .bind(q.root)
        .bind(q.sid)
        .bind(q.client)
        .bind(q.start)
        .bind(q.end)
        .bind(q.server)
        .bind(q.tool)
        .fetch_all(&mut *tx)
        .await?;
    ensure!(rows.len() <= 4096, "Narrow the date or tool filter");
    let total_mcp_calls: i64 = rows.iter().map(|r| r.2).sum();
    let total_mcp_errors: i64 = rows.iter().map(|r| r.4).sum();
    let insights = crate::present::compute_analytics_insights(
        &series,
        &hours,
        &change_rows,
        &types,
        &agent_rows,
        total_mcp_calls,
        total_mcp_errors,
    );
    let tools = rows
        .iter()
        .map(|(server, tool, calls, mean, errors, sent, received)| {
            json!({
                "server": server,
                "tool": tool,
                "calls": calls,
                "mean_ms": mean,
                "errors": errors,
                "error_rate_pct": crate::present::tool_error_rate_pct(*calls, *errors),
                "request_bytes": sent,
                "response_bytes": received,
                "estimated_traffic_tokens": (sent + received + 3) / 4
            })
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"comparison":comparison,"breakdown":breakdown,"sessions":sessions,"duration":duration,"series":series,"tools":tools,"insights":insights}),
    )
}

pub async fn recent_calls(store: &Store, sid: &str) -> Result<Vec<Value>> {
    let rows=sqlx::query("SELECT id,server,tool,client,status,started_ms,duration_ms,request_bytes,response_bytes FROM mcp_requests WHERE session_id=? ORDER BY started_ms DESC LIMIT 128").bind(sid).fetch_all(&store.db).await?;
    Ok(rows.iter().map(|r|json!({"id":r.get::<String,_>("id"),"server":r.get::<String,_>("server"),"tool":r.get::<String,_>("tool"),"client":r.get::<Option<String>,_>("client"),"status":r.get::<String,_>("status"),"at":r.get::<i64,_>("started_ms"),"ms":r.get::<Option<i64>,_>("duration_ms"),"sent":r.get::<i64,_>("request_bytes"),"received":r.get::<Option<i64>,_>("response_bytes")})).collect())
}
pub async fn cursor(store: &Store, sid: &str) -> Result<i64> {
    Ok(
        sqlx::query_scalar("SELECT coalesce(max(id),0) FROM events WHERE session_id=?")
            .bind(sid)
            .fetch_one(&store.db)
            .await?,
    )
}
pub async fn policy(store: &Store, sid: &str) -> Result<Value> {
    let mut db = store.db.acquire().await?;
    let rules = crate::contract::bound(&mut db, sid).await?;
    Ok(json!({"bound":rules.is_some(),"rules":rules.unwrap_or_default()}))
}

pub async fn register_project(store: &Store, root: &std::path::Path) -> Result<()> {
    let canonical = crate::store::project_root(root)?;
    ensure!(
        canonical == root,
        "Project directory changed. Select it again."
    );
    crate::store::separate(&canonical, &store.dir)?;
    sqlx::query("INSERT OR IGNORE INTO projects(root) VALUES(?)")
        .bind(
            canonical
                .to_str()
                .ok_or_else(|| anyhow::anyhow!("Invalid project name"))?,
        )
        .execute(&store.db)
        .await?;
    Ok(())
}
pub async fn projects(store: &Store) -> Result<Vec<String>> {
    Ok(
        sqlx::query_scalar("SELECT root FROM projects ORDER BY id DESC")
            .fetch_all(&store.db)
            .await?,
    )
}
pub async fn project_stats(store: &Store, root: &str) -> Result<Value> {
    let pid: Option<i64> = sqlx::query_scalar("SELECT id FROM projects WHERE root=?")
        .bind(root)
        .fetch_optional(&store.db)
        .await?;
    let Some(pid) = pid else {
        return Ok(json!({
            "sessions": 0, "events": 0, "checkpoints": 0,
            "recovery_points": 0, "memory_notes": 0, "running": 0
        }));
    };
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions WHERE project_id=?")
        .bind(pid).fetch_one(&store.db).await?;
    let running: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM sessions WHERE project_id=? AND status IN ('running','stopping')",
    ).bind(pid).fetch_one(&store.db).await?;
    let events: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM events WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
    ).bind(pid).fetch_one(&store.db).await?;
    let checkpoints: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM checkpoints WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
    ).bind(pid).fetch_one(&store.db).await?;
    let recovery_points: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM recovery_points WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
    ).bind(pid).fetch_one(&store.db).await?;
    let memory_notes: i64 = sqlx::query_scalar("SELECT count(*) FROM project_memory WHERE project_id=?")
        .bind(pid).fetch_one(&store.db).await?;
    let storage_bytes: i64 = sqlx::query_scalar(
        "SELECT coalesce(sum(length(data)),0) FROM blobs WHERE hash IN (
            SELECT blob_hash FROM checkpoint_files WHERE blob_hash IS NOT NULL AND checkpoint_id IN (
                SELECT id FROM checkpoints WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)
            )
            UNION
            SELECT blob_hash FROM recovery_points WHERE blob_hash IS NOT NULL AND session_id IN (
                SELECT id FROM sessions WHERE project_id=?
            )
        )",
    )
    .bind(pid)
    .bind(pid)
    .fetch_one(&store.db)
    .await?;
    let last_ms: Option<i64> = sqlx::query_scalar(
        "SELECT max(coalesce(ended_ms, started_ms)) FROM sessions WHERE project_id=?",
    )
    .bind(pid)
    .fetch_optional(&store.db)
    .await?
    .flatten();
    let exists = std::path::Path::new(root).exists();
    Ok(json!({
        "sessions": sessions,
        "events": events,
        "checkpoints": checkpoints,
        "recovery_points": recovery_points,
        "memory_notes": memory_notes,
        "running": running,
        "storage_bytes": storage_bytes,
        "last_ms": last_ms,
        "exists": exists,
    }))
}
pub async fn delete_project(store: &Store, root: &str, confirm: bool) -> Result<Value> {
    ensure!(confirm, "Confirmation required to permanently delete project recordings");
    let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
    let pid: Option<i64> = sqlx::query_scalar("SELECT id FROM projects WHERE root=?")
        .bind(root)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(pid) = pid else {
        return Ok(json!({"deleted": false, "sessions": 0}));
    };
    let running: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM sessions WHERE project_id=? AND status IN ('running','stopping')",
    )
    .bind(pid)
    .fetch_one(&mut *tx)
    .await?;
    ensure!(running == 0, "Stop active recordings for this project before deleting it");
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions WHERE project_id=?")
        .bind(pid)
        .fetch_one(&mut *tx)
        .await?;
    for sql in [
        "DELETE FROM recovery_journal WHERE batch IN (SELECT id FROM recovery_batches WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?))",
        "DELETE FROM recovery_journal WHERE id IN (SELECT id FROM recovery_points WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?))",
        "DELETE FROM recovery_points WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
        "DELETE FROM recovery_batches WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
        "DELETE FROM checkpoint_files WHERE checkpoint_id IN (SELECT id FROM checkpoints WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?))",
        "DELETE FROM checkpoints WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
        "DELETE FROM verification_results WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
        "DELETE FROM mcp_requests WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
        "DELETE FROM session_policy WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
        "DELETE FROM events WHERE session_id IN (SELECT id FROM sessions WHERE project_id=?)",
        "DELETE FROM project_memory WHERE project_id=?",
        "DELETE FROM sessions WHERE project_id=?",
        "DELETE FROM projects WHERE id=?",
    ] {
        sqlx::query(sql).bind(pid).execute(&mut *tx).await?;
    }
    sqlx::query(
        "DELETE FROM blobs WHERE hash NOT IN (SELECT blob_hash FROM checkpoint_files WHERE blob_hash IS NOT NULL UNION SELECT blob_hash FROM recovery_points WHERE blob_hash IS NOT NULL)",
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(json!({"deleted": true, "sessions": sessions}))
}
pub async fn sessions(store: &Store) -> Result<Vec<Value>> {
    let rows=sqlx::query("SELECT s.id,p.root,s.client,s.started_ms,s.ended_ms,s.status,s.git_baseline FROM sessions s JOIN projects p ON p.id=s.project_id ORDER BY started_ms DESC,s.id").fetch_all(&store.db).await?;
    Ok(rows
        .iter()
        .map(|r| {
            let root = r.get::<String, _>("root");
            let baseline = r
                .get::<String, _>("git_baseline")
                .parse::<Value>()
                .ok();
            let branch = baseline
                .as_ref()
                .and_then(|v| v.get("branch"))
                .and_then(Value::as_str)
                .map(str::to_owned);
            let head = baseline
                .as_ref()
                .and_then(|v| v.get("head"))
                .and_then(Value::as_str)
                .map(str::to_owned);
            json!({
                "id": r.get::<String, _>("id"),
                "root": root,
                "client": r.get::<Option<String>, _>("client"),
                "started_ms": r.get::<i64, _>("started_ms"),
                "ended_ms": r.get::<Option<i64>, _>("ended_ms"),
                "status": r.get::<String, _>("status"),
                "branch": branch,
                "head": head,
            })
        })
        .collect())
}

/// Check the live stream lease. An old open event is insufficient after a crash.
pub async fn integration(store: &Store, sid: &str, adapter: &str) -> Result<Value> {
    let source = format!("{adapter}_reported");
    let running = store.session(sid).await?["status"] == "running";
    let streams:Vec<String>=sqlx::query_scalar("SELECT correlation FROM events e WHERE session_id=? AND source=? AND kind='client.stream_opened' AND NOT EXISTS(SELECT 1 FROM events f WHERE f.correlation=e.correlation AND f.kind='client.stream_closed')").bind(sid).bind(&source).fetch_all(&store.db).await?;
    let connected = running
        && streams.iter().any(|id| {
            store
                .lock_file(id)
                .is_ok_and(|file| matches!(file.try_lock(), Err(std::fs::TryLockError::WouldBlock)))
        });
    let (last,hook,stream,error):(Option<i64>,Option<i64>,Option<i64>,Option<i64>)=sqlx::query_as("SELECT max(at_ms),max(CASE WHEN json_extract(metadata,'$.native_hook') THEN at_ms END),max(CASE WHEN json_extract(metadata,'$.transport')='stream' THEN at_ms END),max(CASE WHEN kind='client.integration_error' OR (kind='client.stream_closed' AND json_extract(metadata,'$.status')='failed') THEN at_ms END) FROM events WHERE session_id=? AND source=? AND kind!='client.stream_opened'").bind(sid).bind(source).fetch_one(&store.db).await?;
    let mcp: Option<i64> = sqlx::query_scalar(
        "SELECT max(started_ms) FROM mcp_requests WHERE session_id=? AND lower(client)=?",
    )
    .bind(sid)
    .bind(adapter)
    .fetch_one(&store.db)
    .await?;
    Ok(
        json!({"connected":connected,"last":last.max(mcp),"hook":hook,"stream":stream,"mcp":mcp,"error":error,"interrupted":running&&!connected&&!streams.is_empty()}),
    )
}

pub async fn summary(store: &Store, sid: &str) -> Result<Value> {
    let row=sqlx::query("SELECT count(*) total,
    count(distinct case when kind in ('file.created','file.modified','file.renamed','file.deleted') then json_extract(metadata,'$.path') end) files,
    count(case when kind in ('guardian.violation','guardian.decision') then 1 end) warnings,
    (SELECT count(*) FROM mcp_requests WHERE session_id=?1) calls,
    (SELECT count(*) FROM verification_results WHERE session_id=?1 AND status='passed') passed,
    (SELECT count(*) FROM verification_results WHERE session_id=?1 AND status IN ('failed','timeout','timed_out','spawn_failed')) failed
    FROM events WHERE session_id=?1").bind(sid).fetch_one(&store.db).await?;
    let mut value = json!({});
    for key in ["total", "files", "warnings", "calls", "passed", "failed"] {
        value[key] = json!(row.try_get::<i64, _>(key)?);
    }
    let (start,end)=sqlx::query_as::<_,(i64,i64)>("SELECT started_ms,max(coalesce(ended_ms,?2),coalesce((SELECT max(at_ms) FROM events WHERE session_id=?1),0)) FROM sessions WHERE id=?1").bind(sid).bind(crate::store::now()).fetch_one(&store.db).await?;
    let step = ((end - start + 60) / 60).clamp(1, 60000);
    let rows=sqlx::query_as::<_,(i64,i64)>("SELECT (?2-at_ms)/?3,count(*) FROM events WHERE session_id=?1 AND at_ms>?2-60*?3 GROUP BY 1").bind(sid).bind(end).bind(step).fetch_all(&store.db).await?;
    value["end"] = json!(end);
    value["step"] = json!(step);
    value["minutes"] = json!(rows);
    let change_types: Vec<(String,i64)> = sqlx::query_as(
        "SELECT kind,count(*) FROM events WHERE session_id=? AND kind IN ('file.created','file.modified','file.deleted','file.renamed') GROUP BY kind"
    ).bind(sid).fetch_all(&store.db).await?;
    value["change_types"] = json!(change_types);
    let frequent: Vec<(String,i64)> = sqlx::query_as(
        "SELECT json_extract(metadata,'$.path') AS path,count(*) FROM events WHERE session_id=? AND kind='file.modified' AND json_type(metadata,'$.path')='text' GROUP BY path ORDER BY count(*) DESC,path LIMIT 8"
    ).bind(sid).fetch_all(&store.db).await?;
    value["frequent"] = json!(frequent);
    let highlights:Vec<(i64,i64,String,String)>=sqlx::query_as("SELECT id,at_ms,kind,source FROM events WHERE session_id=? AND (kind LIKE 'guardian.%' OR kind LIKE 'verification.%' OR kind LIKE 'mcp.%' OR kind LIKE 'recovery.%' OR source GLOB '*_reported') ORDER BY id DESC LIMIT 5").bind(sid).fetch_all(&store.db).await?;
    value["highlights"] = json!(highlights);
    value["agents"] = json!(crate::backend::agents(store, sid).await?);
    Ok(value)
}

// Match only visible metadata. Decrypt just the selected result page.
pub async fn timeline(
    store: &Store,
    sid: &str,
    before: i64,
    search: &str,
    category: &str,
) -> Result<Vec<Value>> {
    Ok(event_page(store, sid, before, search, category, 128, 0)
        .await?
        .rows)
}

#[derive(serde::Serialize)]
pub struct EventPage {
    pub rows: Vec<Value>,
    pub total: i64,
    pub anchor: i64,
}

pub async fn event_page(
    store: &Store,
    sid: &str,
    before: i64,
    search: &str,
    category: &str,
    limit: i64,
    anchor: i64,
) -> Result<EventPage> {
    windowed_events(store, sid, (before, limit, anchor), search, category, None).await
}
pub async fn file_history(store: &Store, sid: &str, path: &str, at: i64) -> Result<Value> {
    let rows:Vec<(String,i64)>=sqlx::query_as("SELECT c.id,c.at_ms FROM checkpoints c JOIN checkpoint_files f ON f.checkpoint_id=c.id WHERE c.session_id=?1 AND f.path=?2 AND f.blob_hash IS NOT NULL ORDER BY abs(c.at_ms-?3) LIMIT 16").bind(sid).bind(path).bind(at).fetch_all(&store.db).await?;
    Ok(json!(rows))
}
#[derive(serde::Deserialize, Default)]
#[serde(default)]
pub struct EventFilters {
    pub categories: Vec<String>,
    pub sources: Vec<String>,
    pub statuses: Vec<String>,
    pub severities: Vec<String>,
    pub path: String,
    pub failures_only: bool,
    pub has_snapshot: bool,
    pub offset: i64,
    pub sort: String,
}

pub async fn windowed_events(
    store: &Store,
    sid: &str,
    (before, limit, anchor): (i64, i64, i64),
    search: &str,
    category: &str,
    range: Option<(i64, i64)>,
) -> Result<EventPage> {
    windowed_events_filtered(
        store,
        sid,
        (before, limit, anchor),
        search,
        category,
        range,
        EventFilters::default(),
    )
    .await
}

pub async fn windowed_events_filtered(
    store: &Store,
    sid: &str,
    (before, limit, anchor): (i64, i64, i64),
    search: &str,
    category: &str,
    range: Option<(i64, i64)>,
    filters: EventFilters,
) -> Result<EventPage> {
    let (start, end) = range.unwrap_or((0, i64::MAX));
    ensure!(
        before >= 0
            && anchor >= 0
            && filters.offset >= 0
            && (1..=200).contains(&limit)
            && search.len() <= 512
            && category.len() <= 80,
        "Invalid timeline filter"
    );
    let mut clauses = vec![
        "session_id=?".to_string(),
        "id<=?".to_string(),
        "at_ms BETWEEN ? AND ?".to_string(),
    ];
    let mut binds: Vec<BindVal> = vec![
        BindVal::Text(sid.to_owned()),
        BindVal::Int(0), // placeholder for anchor
        BindVal::Int(start),
        BindVal::Int(end),
    ];

    if !search.is_empty() {
        if let Some(rest) = search.strip_prefix('#')
            && !rest.is_empty()
            && rest.bytes().all(|b| b.is_ascii_digit())
            && let Ok(id_val) = rest.parse::<i64>()
        {
            clauses.push("id=?".into());
            binds.push(BindVal::Int(id_val));
        } else {
            clauses.push("instr(lower(kind||' '||replace(kind,'.',' ')||' '||source||' '||id||' '||session_id||' '||metadata||' '||coalesce(correlation,'')),lower(?))>0".into());
            binds.push(BindVal::Text(search.to_owned()));
        }
    }

    if !category.is_empty() {
        clauses.push("(source=? OR substr(kind,1,length(?)+1)=?||'.' OR (?='agent' AND source GLOB '*_reported') OR (?='failure' AND (kind LIKE '%error%' OR kind LIKE '%fail%' OR json_extract(metadata,'$.status') IN ('failed','timeout','timed_out','spawn_failed','protocol_error','transport_error','tool_error'))))".into());
        binds.push(BindVal::Text(category.to_owned()));
        binds.push(BindVal::Text(category.to_owned()));
        binds.push(BindVal::Text(category.to_owned()));
        binds.push(BindVal::Text(category.to_owned()));
        binds.push(BindVal::Text(category.to_owned()));
    }

    if !filters.categories.is_empty() {
        let mut sub: Vec<&'static str> = vec![];
        for c in &filters.categories {
            if c == "agent" {
                sub.push("source GLOB '*_reported'");
            } else if c == "failure" {
                sub.push("(kind LIKE '%error%' OR kind LIKE '%fail%' OR json_extract(metadata,'$.status') IN ('failed','timeout','timed_out','spawn_failed','protocol_error','transport_error','tool_error'))");
            } else {
                sub.push("substr(kind,1,length(?)+1)=?||'.'");
                binds.push(BindVal::Text(c.clone()));
                binds.push(BindVal::Text(c.clone()));
            }
        }
        clauses.push(format!("({})", sub.join(" OR ")));
    }

    if !filters.sources.is_empty() {
        let qs = vec!["?"; filters.sources.len()].join(",");
        clauses.push(format!("source IN ({qs})"));
        for s in &filters.sources {
            binds.push(BindVal::Text(s.clone()));
        }
    }

    if !filters.statuses.is_empty() {
        let qs = vec!["?"; filters.statuses.len()].join(",");
        clauses.push(format!("json_extract(metadata,'$.status') IN ({qs})"));
        for s in &filters.statuses {
            binds.push(BindVal::Text(s.clone()));
        }
    }

    if !filters.severities.is_empty() {
        let qs = vec!["?"; filters.severities.len()].join(",");
        clauses.push(format!("json_extract(metadata,'$.severity') IN ({qs})"));
        for s in &filters.severities {
            binds.push(BindVal::Text(s.clone()));
        }
    }

    if !filters.path.trim().is_empty() {
        clauses.push("instr(lower(coalesce(json_extract(metadata,'$.path'),'')||' '||coalesce(json_extract(metadata,'$.from'),'')),lower(?))>0".into());
        binds.push(BindVal::Text(filters.path.trim().to_owned()));
    }

    if filters.failures_only {
        clauses.push("(kind LIKE '%error%' OR kind LIKE '%fail%' OR kind='guardian.violation' OR json_extract(metadata,'$.status') IN ('failed','timeout','timed_out','spawn_failed','protocol_error','transport_error','tool_error','denied'))".into());
    }

    if filters.has_snapshot {
        clauses.push("((kind='checkpoint.created' AND json_extract(metadata,'$.snapshot')=1) OR (json_type(metadata,'$.path')='text' AND EXISTS (SELECT 1 FROM checkpoint_files cf JOIN checkpoints cp ON cp.id=cf.checkpoint_id WHERE cp.session_id=? AND cf.path=json_extract(metadata,'$.path') AND cf.blob_hash IS NOT NULL)))".into());
        binds.push(BindVal::Text(sid.to_owned()));
    }

    let where_sql = clauses.join(" AND ");
    let mut tx = store.db.begin().await?;
    let anchor = if anchor == 0 {
        sqlx::query_scalar("SELECT coalesce(max(id),0) FROM events WHERE session_id=?")
            .bind(sid)
            .fetch_one(&mut *tx)
            .await?
    } else {
        anchor
    };
    binds[1] = BindVal::Int(anchor);

    let count_sql = format!("SELECT count(*) FROM events WHERE {where_sql}");
    let mut count_q = sqlx::query_scalar(&count_sql);
    for b in &binds {
        count_q = match b {
            BindVal::Text(s) => count_q.bind(s),
            BindVal::Int(n) => count_q.bind(n),
        };
    }
    let total: i64 = count_q.fetch_one(&mut *tx).await?;

    let order = if filters.sort.eq_ignore_ascii_case("asc") {
        "ASC"
    } else {
        "DESC"
    };
    let page_sql = if before > 0 {
        format!("SELECT * FROM events WHERE {where_sql} AND id<? ORDER BY id {order} LIMIT ?")
    } else {
        format!("SELECT * FROM events WHERE {where_sql} ORDER BY id {order} LIMIT ? OFFSET ?")
    };
    let mut page_q = sqlx::query(&page_sql);
    for b in &binds {
        page_q = match b {
            BindVal::Text(s) => page_q.bind(s),
            BindVal::Int(n) => page_q.bind(n),
        };
    }
    if before > 0 {
        page_q = page_q.bind(before).bind(limit);
    } else {
        page_q = page_q.bind(limit).bind(filters.offset);
    }
    let rows = page_q.fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let rows = rows
        .iter()
        .map(|r| {
            let kind = r.get::<String, _>("kind");
            let source = r.get::<String, _>("source");
            let metadata = crate::storage::event_metadata(r)?;
            let display = crate::present::present_event(&kind, &source, &metadata);
            Ok(json!({
                "id": r.get::<i64, _>("id"),
                "version": r.get::<i64, _>("version"),
                "at_ms": r.get::<i64, _>("at_ms"),
                "session_id": sid,
                "kind": kind,
                "source": source,
                "request_id": r.get::<Option<String>, _>("correlation"),
                "metadata": metadata,
                "display": display,
            }))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(EventPage {
        rows,
        total,
        anchor,
    })
}

enum BindVal {
    Text(String),
    Int(i64),
}
pub async fn search(store: &Store, term: &str) -> Result<Value> {
    ensure!(
        !term.trim().is_empty() && term.len() <= 512,
        "Enter a shorter query"
    );
    let rows:Vec<(String,i64,i64,String)>=sqlx::query_as("SELECT session_id,id,at_ms,kind FROM events WHERE instr(lower(kind||' '||replace(kind,'.',' ')||' '||source||' #'||id||' '||metadata),lower(?))>0 ORDER BY id DESC LIMIT 10").bind(term).fetch_all(&store.db).await?;
    let points:Vec<(String,String,i64,bool)>=sqlx::query_as("SELECT session_id,id,at_ms,snapshot FROM checkpoints WHERE instr(lower(id||' '||session_id||' checkpoint '||CASE WHEN snapshot THEN 'snapshot' ELSE 'hashes only' END),lower(?))>0 ORDER BY at_ms DESC LIMIT 8").bind(term).fetch_all(&store.db).await?;
    Ok(json!({"events":rows,"points":points}))
}
