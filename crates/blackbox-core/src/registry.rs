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
pub async fn add(store: &Store, server: Server) -> Result<Value> {
    server.validate()?;
    let changed = sqlx::query("INSERT OR IGNORE INTO mcp_servers(id,config) VALUES(?,?)")
        .bind(&server.id)
        .bind(serde_json::to_string(&server)?)
        .execute(&store.db)
        .await?
        .rows_affected();
    ensure!(changed == 1, "server ID already exists");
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
        let s:Server=serde_json::from_str(r.try_get("config")?)?;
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
        let server: Server = serde_json::from_str(&config)?;
        server.validate()?;
        result.push(server);
    }
    Ok(result)
}
