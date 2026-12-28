use crate::store::Store;
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::Row;
use std::{net::IpAddr, path::PathBuf};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Server {
    pub id: String,
    pub display_name: String,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
    pub transport: Transport,
}
fn default_timeout() -> u64 {
    30000
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Transport {
    Stdio {
        executable: PathBuf,
        #[serde(default)]
        args: Vec<String>,
        cwd: PathBuf,
        #[serde(default)]
        env: Vec<String>,
    },
    Http {
        url: String,
        bearer_env: Option<String>,
    },
}
fn env_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
impl Server {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.id.is_empty()
                && self.id.len() <= 24
                && self
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
            "server ID must use 1..24 lowercase letters, digits or hyphens"
        );
        ensure!(
            self.display_name.len() <= 128 && !self.display_name.is_empty(),
            "supply a display name up to 128 bytes"
        );
        ensure!(
            (50..=300000).contains(&self.timeout_ms),
            "timeout_ms must be 50..300000"
        );
        match &self.transport {
            Transport::Stdio {
                executable,
                args,
                cwd,
                env,
            } => {
                ensure!(
                    executable.is_absolute()
                        && executable.is_file()
                        && cwd.is_absolute()
                        && cwd.is_dir(),
                    "stdio requires an existing absolute executable and working directory"
                );
                #[cfg(windows)]
                ensure!(
                    executable
                        .extension()
                        .is_some_and(|e| e.eq_ignore_ascii_case("exe")),
                    "select a native .exe and pass arguments separately"
                );
                ensure!(
                    args.iter().map(String::len).sum::<usize>() <= 8192
                        && env.iter().all(|s| env_name(s)),
                    "invalid arguments or environment names"
                );
            }
            Transport::Http { url, bearer_env } => {
                let parsed = reqwest::Url::parse(url)?;
                let host = parsed
                    .host_str()
                    .unwrap_or_default()
                    .trim_matches(['[', ']']);
                ensure!(
                    parsed.scheme() == "http"
                        && host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
                        && parsed.username().is_empty()
                        && parsed.password().is_none()
                        && parsed.query().is_none()
                        && parsed.fragment().is_none(),
                    "use a numeric loopback HTTP URL without credentials, query or fragment"
                );
                ensure!(
                    bearer_env.as_deref().is_none_or(env_name),
                    "invalid bearer environment reference"
                );
            }
        }
        Ok(())
    }
}
pub(crate) fn seal_config(config: &str) -> Result<String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let sealed = crate::storage::transform(config.as_bytes(), true)?;
    ensure!(
        crate::storage::transform(&sealed, false)? == config.as_bytes(),
        "server protection verification failed"
    );
    Ok(format!("sealed:{}", STANDARD.encode(sealed)))
}
fn read_config(config: &str) -> Result<Server> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    if let Some(encoded) = config.strip_prefix("sealed:") {
        Ok(serde_json::from_slice(&crate::storage::transform(
            &STANDARD.decode(encoded)?,
            false,
        )?)?)
    } else {
        Ok(serde_json::from_str(config)?)
    }
}
pub async fn add(store: &Store, server: Server) -> Result<Value> {
    server.validate()?;
    let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
    let mut config = serde_json::to_string(&server)?;
    if crate::storage::enabled(&mut tx).await? {
        config = seal_config(&config)?;
    }
    let changed = sqlx::query("INSERT OR IGNORE INTO mcp_servers(id,config) VALUES(?,?)")
        .bind(&server.id)
        .bind(config)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    ensure!(changed == 1, "server ID already exists");
    tx.commit().await?;
    Ok(json!({"id":server.id,"enabled":true}))
}
pub async fn enable(store: &Store, id: &str, enabled: bool) -> Result<Value> {
    ensure!(
        sqlx::query("UPDATE mcp_servers SET enabled=? WHERE id=?")
            .bind(enabled)
            .bind(id)
            .execute(&store.db)
            .await?
            .rows_affected()
            == 1,
        "unknown server ID"
    );
    Ok(json!({"id":id,"enabled":enabled}))
}
pub async fn list(store: &Store) -> Result<Vec<Value>> {
    sqlx::query("SELECT * FROM mcp_servers ORDER BY id").fetch_all(&store.db).await?.iter().map(|r|{
        let s:Server=read_config(r.try_get("config")?)?;
        Ok(json!({"id":s.id,"display_name":s.display_name,"enabled":r.get::<bool,_>("enabled"),"timeout_ms":s.timeout_ms,
            "transport":match s.transport{Transport::Http{..}=>"http",Transport::Stdio{..}=>"stdio"}}))
    }).collect()
}
pub async fn selected(store: &Store, ids: &[String]) -> Result<Vec<Server>> {
    ensure!(
        !ids.is_empty() && ids.len() <= 16,
        "select 1..16 servers explicitly"
    );
    let mut result = vec![];
    for id in ids {
        if result.iter().any(|s: &Server| s.id == *id) {
            bail!("server selected twice")
        }
        let config: String =
            sqlx::query_scalar("SELECT config FROM mcp_servers WHERE enabled AND id=?")
                .bind(id)
                .fetch_optional(&store.db)
                .await?
                .context("unknown or disabled server ID")?;
        let server: Server = read_config(&config)?;
        server.validate()?;
        result.push(server);
    }
    Ok(result)
}

type Permissions = std::collections::BTreeMap<String, bool>;

pub async fn permissions(store: &Store, id: &str) -> Result<Permissions> {
    let rules = sqlx::query_as::<_, (String, bool)>(
        "SELECT tool,enabled FROM tool_permissions WHERE server=?",
    )
    .bind(id)
    .fetch_all(&store.db)
    .await?;
    Ok(rules.into_iter().collect())
}
pub fn permitted(rules: &Permissions, tool: &str) -> bool {
    rules
        .get(tool)
        .or_else(|| rules.get("*"))
        .copied()
        .unwrap_or(true)
}
pub async fn permission(store: &Store, id: &str, tool: &str, enabled: bool) -> Result<Value> {
    ensure!(
        tool == "*"
            || (!tool.is_empty()
                && tool.len() <= 128
                && tool
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))),
        "use the original tool name, or * for the server default"
    );
    sqlx::query("INSERT INTO tool_permissions VALUES(?,?,?) ON CONFLICT(server,tool) DO UPDATE SET enabled=excluded.enabled")
        .bind(id).bind(tool).bind(enabled).execute(&store.db).await.context("check the registered server ID")?;
    Ok(json!({"server":id,"rules":permissions(store,id).await?,"effective":"new connections"}))
}

pub async fn stats(store: &Store, sid: &str) -> Result<Value> {
    let mut db = store.db.acquire().await?;
    stats_on(&mut db, sid).await
}

pub(crate) async fn stats_on(db: &mut sqlx::SqliteConnection, sid: &str) -> Result<Value> {
    let rows=sqlx::query("SELECT server,tool,count(*) n,avg(duration_ms) mean,max(duration_ms) peak,
        sum(status IN ('timeout','protocol_error','transport_error','tool_error')) errors,
        sum(status='timeout') timeouts,sum(status='cancelled') cancelled,sum(status IN ('pending','outcome_unknown')) unknown,
        sum(request_bytes) sent,coalesce(sum(response_bytes),0) received
        FROM mcp_requests WHERE session_id=? GROUP BY server,tool ORDER BY server,tool LIMIT 4097")
        .bind(sid).fetch_all(db).await?;
    ensure!(rows.len() <= 4096, "too many tool groups for one summary");
    let groups:Vec<_>=rows.iter().map(|r|{
        let count=r.get::<i64,_>("n");
        let errors=r.get::<i64,_>("errors");
        let sent=r.get::<i64,_>("sent");
        let received=r.get::<i64,_>("received");
        json!({"server":r.get::<String,_>("server"),"tool":r.get::<String,_>("tool"),"calls":count,
            "mean_ms":r.get::<Option<f64>,_>("mean"),"max_ms":r.get::<Option<i64>,_>("peak"),
            "errors":errors,"error_rate":errors as f64/count as f64,"timeouts":r.get::<i64,_>("timeouts"),
            "cancelled":r.get::<i64,_>("cancelled"),"pending_or_unknown":r.get::<i64,_>("unknown"),
            "request_bytes":sent,"response_bytes":received,"estimated_traffic_tokens":(sent+received+3)/4})
    }).collect();
    Ok(
        json!({"tools":groups,"estimate":"Serialized MCP bytes / 4 rounded up per tool. Excludes framing. No model usage or billing data."}),
    )
}

pub async fn client_permission(
    store: &Store,
    id: &str,
    client: &str,
    tool: &str,
    enabled: bool,
) -> Result<Value> {
    ensure!(
        !client.is_empty() && client.len() <= 128 && !client.chars().any(char::is_control),
        "use a client name of 1..128 bytes"
    );
    ensure!(
        tool == "*"
            || (!tool.is_empty()
                && tool.len() <= 128
                && tool
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))),
        "invalid tool name"
    );
    sqlx::query("INSERT INTO client_permissions VALUES(?,?,?,?) ON CONFLICT(server,client,tool) DO UPDATE SET enabled=excluded.enabled")
        .bind(id).bind(client).bind(tool).bind(enabled).execute(&store.db).await?;
    Ok(json!({"server":id,"client":client,"tool":tool,"enabled":enabled}))
}
pub async fn limits(store: &Store, id: &str, concurrency: i64, retries: i64) -> Result<Value> {
    ensure!(
        (1..=64).contains(&concurrency) && (0..=2).contains(&retries),
        "use concurrency 1..64 and discovery retries 0..2"
    );
    ensure!(
        sqlx::query("UPDATE mcp_servers SET concurrency=?,discovery_retries=? WHERE id=?")
            .bind(concurrency)
            .bind(retries)
            .bind(id)
            .execute(&store.db)
            .await?
            .rows_affected()
            == 1,
        "unknown server"
    );
    Ok(json!({"server":id,"concurrency":concurrency,"discovery_retries":retries}))
}
pub(crate) async fn admission(
    db: &mut sqlx::SqliteConnection,
    server: &str,
    tool: &str,
    client: &str,
) -> Result<Option<&'static str>> {
    let rules:Option<(bool,bool,bool,i64,i64)>=sqlx::query_as(
        "SELECT enabled,coalesce((SELECT enabled FROM tool_permissions WHERE server=?1 AND tool IN ('*',?2) ORDER BY tool=?2 DESC LIMIT 1),1),
         coalesce((SELECT enabled FROM client_permissions WHERE server=?1 AND client IN ('*',?3) AND tool IN ('*',?2)
         ORDER BY client=?3 DESC,tool=?2 DESC LIMIT 1),1),concurrency,
         (SELECT count(*) FROM mcp_requests WHERE server=?1 AND status='pending') FROM mcp_servers WHERE id=?1")
        .bind(server).bind(tool).bind(client).fetch_optional(db).await?;
    Ok(match rules {
        Some((false, _, _, _, _)) => Some("server_disabled"),
        Some((_, false, _, _, _)) => Some("tool_disabled"),
        Some((_, _, false, _, _)) => Some("client_denied"),
        Some((_, _, _, max, n)) if n >= max => Some("server_busy"),
        _ => None,
    })
}
/// Update existing server settings without exposing executable arguments to the UI.
pub async fn configure(
    store: &Store,
    id: &str,
    timeout: u64,
    concurrency: i64,
    retries: i64,
) -> Result<Value> {
    ensure!(
        (1..=64).contains(&concurrency) && (0..=2).contains(&retries),
        "Invalid concurrency or retries"
    );
    let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
    let original: String = sqlx::query_scalar("SELECT config FROM mcp_servers WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let mut server = read_config(&original)?;
    server.timeout_ms = timeout;
    server.validate()?;
    let config = serde_json::to_string(&server)?;
    let config = if crate::storage::enabled(&mut tx).await? {
        seal_config(&config)?
    } else {
        config
    };
    sqlx::query("UPDATE mcp_servers SET config=?, concurrency=?, discovery_retries=? WHERE id=?")
        .bind(config)
        .bind(concurrency)
        .bind(retries)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(json!({"id":id}))
}
pub async fn remove(store: &Store, id: &str) -> Result<Value> {
    let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
    let pending: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM mcp_requests WHERE server=? AND status='pending'",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    ensure!(pending == 0, "Wait for pending requests to finish before removing this server");
    sqlx::query("DELETE FROM client_permissions WHERE server=?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM tool_permissions WHERE server=?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let changed = sqlx::query("DELETE FROM mcp_servers WHERE id=?")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    ensure!(changed == 1, "unknown server ID");
    tx.commit().await?;
    Ok(json!({"id": id, "removed": true}))
}
pub async fn detail(store: &Store, id: &str) -> Result<Value> {
    let r = sqlx::query("SELECT config, enabled, concurrency, discovery_retries FROM mcp_servers WHERE id=?")
        .bind(id)
        .fetch_optional(&store.db)
        .await?
        .context("unknown server ID")?;
    let s: Server = read_config(r.try_get("config")?)?;
    Ok(json!({
        "id": s.id,
        "display_name": s.display_name,
        "timeout_ms": s.timeout_ms,
        "transport": s.transport,
        "enabled": r.get::<bool, _>("enabled"),
        "concurrency": r.get::<i64, _>("concurrency"),
        "discovery_retries": r.get::<i64, _>("discovery_retries"),
    }))
}
pub async fn health(store: &Store, sid: &str) -> Result<Value> {
    let rows=sqlx::query("SELECT s.id,s.enabled,s.concurrency,s.discovery_retries,
       (SELECT count(*) FROM mcp_requests r WHERE r.server=s.id AND r.status='pending') AS pending,
       (SELECT status FROM mcp_requests r WHERE r.server=s.id AND r.session_id=? ORDER BY rowid DESC LIMIT 1) AS last_status
       FROM mcp_servers s ORDER BY s.id").bind(sid).fetch_all(&store.db).await?;
    let servers:Vec<_>=rows.iter().map(|r|json!({"id":r.get::<String,_>("id"),"enabled":r.get::<bool,_>("enabled"),
        "concurrency":r.get::<i64,_>("concurrency"),"pending":r.get::<i64,_>("pending"),"discovery_retries":r.get::<i64,_>("discovery_retries"),
        "last_status":r.get::<Option<String>,_>("last_status")})).collect();
    Ok(json!({"servers":servers,"observed_connections":store.connections(sid).await?}))
}
