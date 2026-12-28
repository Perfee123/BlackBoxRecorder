//! Disposable stdio MCP upstream for local demonstrations and integration tests.
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt, model::*, service::RequestContext};
use serde_json::json;
use std::{
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};

#[derive(Default)]
struct Lab {
    cancelled: AtomicUsize,
}
impl ServerHandler for Lab {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("BlackBox Recorder test lab", "1"))
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let schema = json!({"type":"object","properties":{"ms":{"type":"integer"},"text":{"type":"string"}}});
        Ok(ListToolsResult::with_all_items(
            [
                ("echo", "Return the supplied arguments"),
                ("wait", "Wait for ms milliseconds"),
                (
                    "instance",
                    "Report fixture process ID and observed cancellations",
                ),
                ("failure", "Return a tool error"),
                ("invalid", "Return a JSON-RPC error"),
                ("disconnect", "Exit this disposable fixture process"),
            ]
            .into_iter()
            .map(|(n, d)| Tool::new(n, d, schema.as_object().unwrap().clone()))
            .collect(),
        ))
    }
    async fn call_tool(
        &self,
        r: CallToolRequestParams,
        c: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let args = r.arguments.unwrap_or_default();
        let result = match r.name.as_ref() {
            "echo" => CallToolResult::structured(args.into()),
            "instance" => CallToolResult::structured(
                json!({"pid":std::process::id(),"cancelled":self.cancelled.load(Ordering::SeqCst)}),
            ),
            "wait" => {
                let ms = args
                    .get("ms")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(100)
                    .min(60000);
                tokio::select! {_=tokio::time::sleep(Duration::from_millis(ms))=>(),_=c.ct.cancelled()=>{self.cancelled.fetch_add(1,Ordering::SeqCst);}}
                CallToolResult::structured(json!({"ms":ms}))
            }
            "failure" => CallToolResult::error(vec![ContentBlock::text("fixture failure")]),
            "invalid" => {
                return Err(ErrorData::invalid_params(
                    "fixture rejected parameters",
                    None,
                ));
            }
            "disconnect" => std::process::exit(17),
            _ => return Err(ErrorData::invalid_params("unknown fixture tool", None)),
        };
        Ok(result.into())
    }
}
#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    Lab::default()
        .serve(rmcp::transport::stdio())
        .await?
        .waiting()
        .await?;
    Ok(())
}
