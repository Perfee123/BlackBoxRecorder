//! Structured interfaces shared by local consumers. No terminal or webview dependency.
use crate::store::Store;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Serialize, Deserialize)]
pub struct EventPage {
    pub after: i64,
    pub events: Vec<Value>,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct AgentActivity {
    pub source: String,
    pub connection: Option<String>,
    pub last_ms: i64,
    pub observations: i64,
    pub attribution: Attribution,
    pub connected: Option<bool>,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Attribution {
    Confirmed,
    Correlated,
    Unknown,
}

/// A gateway connection is observed directly. Imported identities are self-reports.
/// Neither category establishes who wrote an arbitrary file.
pub async fn agents(store: &Store, sid: &str) -> Result<Vec<AgentActivity>> {
    let rows=sqlx::query_as::<_,(String,Option<String>,i64,i64,Option<bool>)>(
        "WITH activity AS (
        SELECT source, CASE WHEN source='mcp_gateway' THEN correlation ELSE json_extract(metadata,'$.thread_id') END AS connection,
        at_ms,kind,id,row_number() OVER(PARTITION BY source,correlation,json_extract(metadata,'$.server') ORDER BY id DESC) rn
        FROM events WHERE session_id=? AND (source GLOB '*_reported' OR kind IN ('mcp.connected','mcp.disconnected','mcp.connection_failed')))
        SELECT source,connection,max(at_ms),count(*),CASE WHEN source='mcp_gateway' THEN max(rn=1 AND kind='mcp.connected') END
        FROM activity GROUP BY source,connection ORDER BY max(id) DESC LIMIT 256")
        .bind(sid).fetch_all(&store.db).await?;
    let running: bool = sqlx::query_scalar("SELECT status='running' FROM sessions WHERE id=?")
        .bind(sid)
        .fetch_one(&store.db)
        .await?;
    Ok(rows
        .into_iter()
        .map(
            |(source, connection, last_ms, observations, connected)| AgentActivity {
                attribution: if source == "mcp_gateway" {
                    Attribution::Confirmed
                } else {
                    Attribution::Correlated
                },
                source,
                connection,
                last_ms,
                observations,
                connected: connected.map(|v| v && running),
            },
        )
        .collect())
}

pub async fn subscribe(
    store: Store,
    sid: String,
    after: i64,
    limit: u32,
    stop: CancellationToken,
) -> Result<mpsc::Receiver<Result<EventPage>>> {
    ensure!(
        after >= 0 && (1..=5000).contains(&limit),
        "invalid timeline cursor or page size"
    );
    store.session(&sid).await?;
    let (send, receive) = mpsc::channel(2);
    tokio::spawn(async move {
        let mut cursor = after;
        loop {
            let events = match store.events(&sid, cursor, limit.min(128)).await {
                Ok(batch) => batch,
                Err(e) => {
                    tokio::select! { _=stop.cancelled()=>{}, _=send.send(Err(e))=>{} }
                    break;
                }
            };
            if events.is_empty() {
                tokio::select! {_=stop.cancelled()=>break,_=send.closed()=>break,_=tokio::time::sleep(std::time::Duration::from_millis(350))=>continue}
            }
            cursor = events.last().unwrap()["id"].as_i64().unwrap();
            tokio::select! {_=stop.cancelled()=>break, result=send.send(Ok(EventPage{after:cursor,events}))=>if result.is_err(){break}}
        }
    });
    Ok(receive)
}
