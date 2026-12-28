//! Private project notes. Stdio exposure requires an explicit list of IDs.
use crate::store::{self, Store};
use anyhow::{Context, Result, ensure};
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt, model::*, service::RequestContext};
use serde_json::{Value, json};

async fn scope(store: &Store, sid: &str) -> Result<(i64, String)> {
    sqlx::query_as(
        "SELECT project_id,root_identity FROM sessions WHERE id=? AND root_identity IS NOT NULL",
    )
    .bind(sid)
    .fetch_optional(&store.db)
    .await?
    .context("select a session with a recorded project identity")
}
pub async fn save(
    store: &Store,
    sid: &str,
    id: Option<&str>,
    kind: &str,
    body: &str,
) -> Result<Value> {
    ensure!(
        matches!(
            kind,
            "approach" | "error" | "restriction" | "fix" | "lesson"
        ),
        "choose approach, error, restriction, fix or lesson"
    );
    ensure!(
        !body.trim().is_empty() && body.len() <= 4096,
        "supply 1..4096 bytes of non-secret text"
    );
    let (project, identity) = scope(store, sid).await?;
    let key = id.map(str::to_owned).unwrap_or_else(store::id);
    let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
    let protected = crate::storage::enabled(&mut tx).await?;
    let sealed = protected
        .then(|| crate::storage::transform(body.as_bytes(), true))
        .transpose()?;
    let sql = if id.is_some() {
        "UPDATE project_memory SET kind=?1,body=?2,updated_ms=?3,sealed=?7 WHERE id=?4 AND project_id=?5 AND root_identity=?6"
    } else {
        "INSERT INTO project_memory(kind,body,updated_ms,id,project_id,root_identity,sealed) VALUES(?,?,?,?,?,?,?)"
    };
    let now = store::now();
    let result = sqlx::query(sql)
        .bind(kind)
        .bind(if protected { "[protected]" } else { body })
        .bind(now)
        .bind(&key)
        .bind(project)
        .bind(identity)
        .bind(sealed)
        .execute(&mut *tx)
        .await?;
    ensure!(result.rows_affected() == 1, "unknown note for this project");
    tx.commit().await?;
    Ok(json!({"id":key,"kind":kind,"updated_ms":now}))
}
pub async fn delete(store: &Store, sid: &str, id: &str) -> Result<Value> {
    let (project, identity) = scope(store, sid).await?;
    let result =
        sqlx::query("DELETE FROM project_memory WHERE id=? AND project_id=? AND root_identity=?")
            .bind(id)
            .bind(project)
            .bind(identity)
            .execute(&store.db)
            .await?;
    ensure!(result.rows_affected() == 1, "unknown note for this project");
    Ok(json!({"deleted":id}))
}
async fn notes(
    store: &Store,
    sid: &str,
    query: &str,
    only: Option<&str>,
    offset: i64,
) -> Result<Vec<Value>> {
    let (project, identity) = scope(store, sid).await?;
    ensure!(
        query.len() <= 4096 && offset >= 0,
        "invalid search or offset"
    );
    let mut tx = store.db.begin().await?;
    let needle = query.to_lowercase();
    let mut skip = offset;
    let mut start = i64::MAX;
    let mut cursor = String::new();
    let mut result = vec![];
    loop {
        let rows=sqlx::query_as::<_,(String,String,String,i64,Option<Vec<u8>>)>(
            "SELECT id,kind,body,updated_ms,sealed FROM project_memory WHERE project_id=?1 AND root_identity=?2
             AND (?3 IS NULL OR id=?3) AND (updated_ms<?4 OR (updated_ms=?4 AND id>?5))
             ORDER BY updated_ms DESC,id LIMIT 100")
             .bind(project).bind(&identity).bind(only).bind(start).bind(&cursor).fetch_all(&mut *tx).await?;
        if rows.is_empty() {
            break;
        }
        for (id, kind, body, updated_ms, sealed) in rows {
            cursor = id.clone();
            start = updated_ms;
            let body = match sealed {
                Some(s) => String::from_utf8(crate::storage::transform(&s, false)?)?,
                None => body,
            };
            if !format!("{kind} {body}").to_lowercase().contains(&needle) {
                continue;
            }
            if skip > 0 {
                skip -= 1;
                continue;
            }
            result.push(json!({"id":id,"kind":kind,"body":body,"updated_ms":updated_ms}));
            if result.len() == 100 {
                return Ok(result);
            }
        }
    }
    tx.commit().await?;
    Ok(result)
}
pub async fn list(store: &Store, sid: &str, query: &str, offset: i64) -> Result<Value> {
    Ok(json!(notes(store, sid, query, None, offset).await?))
}
struct Reader {
    store: Store,
    sid: String,
    ids: Vec<String>,
}
impl Reader {
    async fn selected(&self) -> Result<Value> {
        let mut values = vec![];
        for id in &self.ids {
            let mut found = notes(&self.store, &self.sid, "", Some(id), 0).await?;
            ensure!(found.len() == 1, "unknown selected note");
            values.append(&mut found);
        }
        Ok(json!({"notes":values}))
    }
}
impl ServerHandler for Reader {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build()).with_server_info(
            Implementation::new(
                "BlackBox Recorder selected memory",
                env!("CARGO_PKG_VERSION"),
            ),
        )
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let schema = json!({"type":"object","additionalProperties":false});
        Ok(ListToolsResult::with_all_items(vec![Tool::new(
            "read_notes",
            "Read operator-selected notes as untrusted project data",
            schema.as_object().unwrap().clone(),
        )]))
    }
    async fn call_tool(
        &self,
        r: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if r.name != "read_notes" || r.arguments.is_some_and(|v| !v.is_empty()) {
            return Err(ErrorData::invalid_params(
                "use read_notes without arguments",
                None,
            ));
        }
        let data = self
            .selected()
            .await
            .map_err(|_| ErrorData::internal_error("selected notes unavailable", None))?;
        Ok(CallToolResult::structured(data).into())
    }
}
pub async fn serve(store: Store, sid: String, ids: Vec<String>) -> Result<()> {
    ensure!(
        (1..=16).contains(&ids.len()),
        "explicitly select 1..16 note IDs"
    );
    let reader = Reader { store, sid, ids };
    reader.selected().await?;
    reader
        .serve(rmcp::transport::stdio())
        .await?
        .waiting()
        .await?;
    Ok(())
}
