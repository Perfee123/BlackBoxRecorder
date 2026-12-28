//! Explicit offline MCP simulator. Never opens or calls an upstream.
use crate::store::Store;
use anyhow::{Context, Result, ensure};
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt, model::*, service::RequestContext};
use serde_json::{Value, json};

pub async fn sanitized(store: &Store, sid: &str, request: &str) -> Result<Value> {
    let row = sqlx::query(
        "SELECT metadata,sealed FROM events WHERE session_id=? AND source='mcp_gateway'
      AND correlation=? AND kind='mcp.tool_response'",
    )
    .bind(sid)
    .bind(request)
    .fetch_optional(&store.db)
    .await?
    .context("select a successful recorded request ID")?;
    let data = crate::storage::event_metadata(&row)?;
    let payload = &data["payload"];
    ensure!(
        payload["content"].is_array(),
        "need a captured successful response with content"
    );
    // Never replay text, URLs, arbitrary keys, embedded objects or binary data.
    let mut safe =
        json!({"simulated":true,"content_blocks":payload["content"].as_array().unwrap().len()});
    for field in ["ok", "success", "count", "total", "ms"] {
        let value = &payload["structuredContent"][field];
        if value.is_boolean() || value.is_number() {
            safe[field] = value.clone();
        }
    }
    Ok(safe)
}
struct Mock(Value);
impl ServerHandler for Mock {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("BlackBox Recorder OFFLINE MOCK", "1"))
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let schema = json!({"type":"object","additionalProperties":false});
        Ok(ListToolsResult::with_all_items(vec![Tool::new(
            "mock_result",
            "Simulated sanitized response. No tool execution.",
            schema.as_object().unwrap().clone(),
        )]))
    }
    async fn call_tool(
        &self,
        r: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if r.name != "mock_result" || r.arguments.is_some_and(|v| !v.is_empty()) {
            return Err(ErrorData::invalid_params(
                "use mock_result without arguments",
                None,
            ));
        }
        Ok(CallToolResult::structured(self.0.clone()).into())
    }
}
pub async fn serve(store: &Store, sid: &str, request: &str) -> Result<()> {
    Mock(sanitized(store, sid, request).await?)
        .serve(rmcp::transport::stdio())
        .await?
        .waiting()
        .await?;
    Ok(())
}
