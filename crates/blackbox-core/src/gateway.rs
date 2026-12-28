use crate::{
    registry::{Server, Transport},
    store::{self, Store, event},
};
use anyhow::{Context, Result, ensure};
use rmcp::{
    ErrorData, Peer, RoleClient, RoleServer, ServerHandler, ServiceError, ServiceExt,
    model::*,
    service::{RequestContext, RunningService},
    transport::{
        StreamableHttpClientTransport, streamable_http_client::StreamableHttpClientTransportConfig,
    },
};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::BTreeMap,
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{process::Command, sync::OnceCell};
use tokio_util::{
    sync::{CancellationToken, DropGuard},
    task::TaskTracker,
};

#[derive(Clone, Default)]
pub struct Capture {
    pub payloads: bool,
    pub redact_keys: Vec<String>,
    pub max_bytes: usize,
}
impl Capture {
    fn payload(&self, value: &Value) -> Option<Value> {
        if !self.payloads {
            return None;
        }
        if value.to_string().len() > self.max_bytes.min(16384) {
            return Some(json!({"omitted":"size_limit"}));
        }
        let mut v = value.clone();
        self.redact(&mut v, 0);
        if v.to_string().len() > self.max_bytes.min(16384) {
            return Some(json!({"omitted":"size_limit"}));
        }
        Some(v)
    }
    fn redact(&self, v: &mut Value, embedded: u8) {
        match v {
            Value::Object(obj) => {
                for (key, v) in obj {
                    let k = key.to_ascii_lowercase();
                    if [
                        "password",
                        "token",
                        "authorization",
                        "cookie",
                        "secret",
                        "api_key",
                        "apikey",
                        "credential",
                        "private_key",
                    ]
                    .iter()
                    .any(|s| k.contains(s))
                        || self.redact_keys.iter().any(|s| k.eq_ignore_ascii_case(s))
                    {
                        *v = json!("[redacted]");
                    } else {
                        self.redact(v, embedded);
                    }
                }
            }
            Value::Array(items) => {
                for v in items {
                    self.redact(v, embedded);
                }
            }
            Value::String(s) if s.trim_start().starts_with(['{', '[']) => {
                if embedded >= 2 {
                    *s = "[omitted nested JSON]".into();
                } else if let Ok(mut nested) = serde_json::from_str::<Value>(s) {
                    self.redact(&mut nested, embedded + 1);
                    *s = nested.to_string();
                }
            }
            _ => (),
        }
    }
}
#[derive(Clone)]
pub struct GatewayConfig {
    pub store: Store,
    pub session: String,
    pub servers: Vec<Server>,
    pub capture: Capture,
}
struct Route {
    tool: Tool,
    original: String,
    server: String,
    peer: Peer<RoleClient>,
    timeout: Duration,
}
pub struct Gateway {
    config: GatewayConfig,
    id: String,
    routes: OnceCell<Result<BTreeMap<String, Route>, String>>,
    stop: CancellationToken,
    _guard: DropGuard,
    tasks: TaskTracker,
    lease: OnceCell<std::fs::File>,
}
impl Gateway {
    pub fn new(config: GatewayConfig, parent: &CancellationToken, tasks: TaskTracker) -> Self {
        let stop = parent.child_token();
        Self {
            config,
            id: store::id(),
            routes: OnceCell::new(),
            _guard: stop.clone().drop_guard(),
            stop,
            tasks,
            lease: OnceCell::new(),
        }
    }
    async fn routes(&self) -> Result<&BTreeMap<String, Route>, ErrorData> {
        self.routes
            .get_or_init(|| async {
                self.lease
                    .get_or_try_init(|| async { self.config.store.acquire_lease(&self.id) })
                    .await
                    .map_err(|_| "gateway lease unavailable".to_owned())?;
                let mut routes = BTreeMap::new();
                for server in &self.config.servers {
                    if let Err(e) = self.connect(server, &mut routes).await {
                        let _ = self
                            .lifecycle(
                                &server.id,
                                "mcp.connection_failed",
                                json!({"reason":e.to_string()}),
                            )
                            .await;
                        self.stop.cancel();
                        return Err(format!("{}: {e}", server.id));
                    }
                }
                Ok(routes)
            })
            .await
            .as_ref()
            .map_err(|e| ErrorData::internal_error(e.clone(), None))
    }
    async fn lifecycle(&self, server: &str, kind: &str, detail: Value) -> Result<()> {
        self.config
            .store
            .record(
                &self.config.session,
                "mcp_gateway",
                kind,
                Some(&self.id),
                json!({"server":server,"gateway":self.id,"detail":detail}),
            )
            .await
    }
    async fn initialize_upstream(
        &self,
        server: &Server,
        ct: CancellationToken,
    ) -> Result<RunningService<RoleClient, ClientConfig>> {
        let client = ClientConfig::new(
            ClientCapabilities::default(),
            Implementation::new("BlackBox Recorder", env!("CARGO_PKG_VERSION")),
        );
        match &server.transport {
            Transport::Stdio {
                executable,
                args,
                cwd,
                env,
            } => {
                let mut cmd = Command::new(executable);
                #[cfg(windows)]
                cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
                cmd.current_dir(cwd)
                    .args(args)
                    .env_clear()
                    .kill_on_drop(true)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null());
                for key in [
                    "SystemRoot",
                    "WINDIR",
                    "PATH",
                    "TEMP",
                    "TMP",
                    "TMPDIR",
                    "LANG",
                ] {
                    if let Some(v) = std::env::var_os(key) {
                        cmd.env(key, v);
                    }
                }
                for key in env {
                    cmd.env(
                        key,
                        std::env::var_os(key)
                            .context("referenced environment variable is missing")?,
                    );
                }
                let mut child = cmd.spawn().context("could not spawn configured server")?;
                let input = child.stdout.take().context("missing child stdout")?;
                let output = child.stdin.take().context("missing child stdin")?;
                let store = self.config.store.clone();
                let session = self.config.session.clone();
                let gateway = self.id.clone();
                let server_id = server.id.clone();
                let child_stop = ct.clone();
                self.tasks.spawn(async move{
                        let (reason,status)=tokio::select!{
                            value=child.wait()=>("exited",value),
                            _=child_stop.cancelled()=>{
                                let status=match tokio::time::timeout(Duration::from_secs(1),child.wait()).await {
                                    Ok(status)=>status,
                                    Err(_)=>{let _=child.start_kill();child.wait().await}
                                };
                                ("shutdown",status)
                            }
                        };
                        let _=store.record(&session,"mcp_gateway","mcp.process_exited",Some(&gateway),
                            json!({"server":server_id,"gateway":gateway,"reason":reason,"exit_code":status.ok().and_then(|s|s.code())})).await;
                    });
                client
                    .serve_with_ct((input, output), ct.clone())
                    .await
                    .map_err(|_| anyhow::anyhow!("stdio initialization failed"))
            }
            Transport::Http { url, bearer_env } => {
                let mut cfg = StreamableHttpClientTransportConfig::with_uri(url.clone())
                    .max_concurrent_requests(16);
                cfg.reinit_on_expired_session = false;
                if let Some(key) = bearer_env {
                    cfg = cfg.auth_header(
                        std::env::var(key).context("missing HTTP bearer environment variable")?,
                    );
                }
                let http = reqwest::Client::builder()
                    .no_proxy()
                    .redirect(reqwest::redirect::Policy::none())
                    .build()?;
                client
                    .serve_with_ct(
                        StreamableHttpClientTransport::with_client(http, cfg),
                        ct.clone(),
                    )
                    .await
                    .map_err(|_| anyhow::anyhow!("HTTP initialization failed"))
            }
        }
    }
    async fn connect(&self, server: &Server, routes: &mut BTreeMap<String, Route>) -> Result<()> {
        self.config.store.running(&self.config.session).await?;
        // A long-lived HTTP listener can outlive the registry selection made at startup.
        let enabled: Option<bool> =
            sqlx::query_scalar("SELECT enabled FROM mcp_servers WHERE id=?")
                .bind(&server.id)
                .fetch_optional(&self.config.store.db)
                .await?;
        ensure!(enabled != Some(false), "server disabled");
        let deadline = Duration::from_millis(server.timeout_ms);
        let ct = self.stop.child_token();
        let service = tokio::time::timeout(deadline, self.initialize_upstream(server, ct.clone()))
            .await
            .context("upstream initialization timed out")??;
        self.lifecycle(&server.id, "mcp.connected", json!({}))
            .await?;
        let peer = service.peer().clone();
        let supports_tools = peer
            .peer_info()
            .is_some_and(|i| i.capabilities.tools.is_some());
        let store = self.config.store.clone();
        let sid = self.config.session.clone();
        let gid = self.id.clone();
        let name = server.id.clone();
        self.tasks.spawn(async move {
            let _ = service.waiting().await;
            ct.cancel();
            let _ = store
                .record(
                    &sid,
                    "mcp_gateway",
                    "mcp.disconnected",
                    Some(&gid),
                    json!({"server":name,"gateway":gid}),
                )
                .await;
        });
        ensure!(supports_tools, "upstream did not advertise tools");
        let mut remaining: i64 =
            sqlx::query_scalar("SELECT discovery_retries FROM mcp_servers WHERE id=?")
                .bind(&server.id)
                .fetch_optional(&self.config.store.db)
                .await?
                .unwrap_or(0)
                .clamp(0, 2);
        let tools = loop {
            let result =
                tokio::time::timeout(deadline, peer.list_all_tools_with_max_pages(32)).await;
            match result {
                Ok(Ok(page)) => break page.items,
                _ if remaining > 0 && !self.stop.is_cancelled() => {
                    remaining -= 1;
                    self.lifecycle(
                        &server.id,
                        "mcp.discovery_retry",
                        json!({"remaining":remaining}),
                    )
                    .await?;
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                Err(_) => anyhow::bail!("tool discovery timed out"),
                _ => anyhow::bail!("tool discovery failed"),
            }
        };
        ensure!(routes.len() + tools.len() <= 2048, "too many tools");
        let permissions = crate::registry::permissions(&self.config.store, &server.id).await?;
        for mut tool in tools {
            let original = tool.name.to_string();
            if !crate::registry::permitted(&permissions, &original) {
                continue;
            }
            ensure!(
                !original.is_empty()
                    && original.len() <= 128
                    && original
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)),
                "unsupported upstream tool name"
            );
            let alias = format!("{}__{}", server.id, original);
            ensure!(
                alias.len() <= 128 && !routes.contains_key(&alias),
                "duplicate or overlong tool alias"
            );
            tool.name = alias.clone().into();
            self.lifecycle(
                &server.id,
                "mcp.tool_discovered",
                json!({"tool":original,"alias":alias}),
            )
            .await?;
            routes.insert(
                alias,
                Route {
                    tool,
                    original,
                    server: server.id.clone(),
                    peer: peer.clone(),
                    timeout: deadline,
                },
            );
        }
        Ok(())
    }
    pub async fn tools(&self) -> Result<Vec<Tool>, ErrorData> {
        Ok(self
            .routes()
            .await?
            .values()
            .map(|r| r.tool.clone())
            .collect())
    }
    async fn route(
        &self,
        mut request: CallToolRequestParams,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let db_error = |_| ErrorData::internal_error("recording unavailable", None);
        let cfg = &self.config;
        cfg.store.running(&cfg.session).await.map_err(db_error)?;
        let route = self
            .routes()
            .await?
            .get(request.name.as_ref())
            .ok_or_else(|| ErrorData::invalid_params("unknown tool alias", None))?;
        let request_id = store::id();
        let client = ctx.peer.peer_info().map(|i| i.client_info.name.clone());
        if client
            .as_ref()
            .is_some_and(|s| s.len() > 128 || s.chars().any(char::is_control))
        {
            return Err(ErrorData::invalid_params("invalid client name", None));
        }
        let input = serde_json::to_value(&request)
            .map_err(|_| ErrorData::invalid_params("invalid tool parameters", None))?;
        let size = input.to_string().len() as i64;
        if size > 1_048_576 {
            return Err(ErrorData::invalid_params("MCP request exceeds 1 MiB", None));
        }
        let downstream = ctx.id.to_string();
        ensure_id(&downstream)?;
        let started = store::now();
        let clock = Instant::now();
        let mut tx = cfg
            .store
            .begin_active(&cfg.session)
            .await
            .map_err(|_| ErrorData::internal_error("request recording failed", None))?;
        let mut denied = crate::registry::admission(
            &mut tx,
            &route.server,
            &route.original,
            client.as_deref().unwrap_or(""),
        )
        .await
        .map_err(db_error)?;
        if denied.is_none()
            && let Some(c) = crate::contract::bound(&mut tx, &cfg.session)
                .await
                .map_err(db_error)?
        {
            let root: String = sqlx::query_scalar(
                "SELECT root FROM projects p JOIN sessions s ON s.project_id=p.id WHERE s.id=?",
            )
            .bind(&cfg.session)
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| ErrorData::internal_error("policy unavailable", None))?;
            if let Some((why, response)) =
                c.decision(request.name.as_ref(), &input["arguments"], &root)
            {
                event(&mut tx,&cfg.session,"guardian","guardian.decision",Some(&request_id),
                    json!({"source":"mcp_gateway","tool":route.original,"rule":why,"action":response,"mode":c.mode})).await.map_err(db_error)?;
                if matches!(
                    response,
                    crate::contract::Response::Deny | crate::contract::Response::RequireApproval
                ) {
                    denied = Some(why)
                }
            }
        }
        if let Some(why) = denied {
            event(
                &mut tx,
                &cfg.session,
                "mcp_gateway",
                "mcp.denied",
                Some(&request_id),
                json!({"server":route.server,"tool":route.original,"client":client,"reason":why}),
            )
            .await
            .map_err(db_error)?;
            tx.commit()
                .await
                .map_err(|_| ErrorData::internal_error("recording unavailable", None))?;
            return Err(ErrorData::invalid_params(
                format!("request refused by gateway ({why})"),
                None,
            ));
        }
        sqlx::query("INSERT INTO mcp_requests(id,session_id,gateway_id,client,downstream_id,server,tool,started_ms,request_bytes,status) VALUES(?,?,?,?,?,?,?,?,?,'pending')")
            .bind(&request_id).bind(&cfg.session).bind(&self.id).bind(&client).bind(&downstream).bind(&route.server).bind(&route.original).bind(started).bind(size)
            .execute(&mut *tx).await.map_err(|_|ErrorData::internal_error("request recording failed",None))?;
        let fingerprint = blake3::hash(input["arguments"].to_string().as_bytes())
            .to_hex()
            .to_string();
        event(&mut tx,&cfg.session,"mcp_gateway","mcp.tool_called",Some(&request_id),json!({"gateway":self.id,"server":route.server,"tool":route.original,"arguments_hash":fingerprint,
            "downstream_id":downstream,"client":client,"request_bytes":size,"payload":cfg.capture.payload(&input)})).await.map_err(db_error)?;
        tx.commit()
            .await
            .map_err(|_| ErrorData::internal_error("request recording failed", None))?;
        request.name = route.original.clone().into();
        let cancelled = || ErrorData::internal_error("request cancelled", None);
        let (status, outcome) = tokio::select! {
            biased;
            _=ctx.ct.cancelled()=>("cancelled",Err(cancelled())),
            _=self.stop.cancelled()=>("cancelled",Err(cancelled())),
            res=tokio::time::timeout(route.timeout,route.peer.call_tool(request))=>match res{
                Err(_)=>("timeout",Err(ErrorData::internal_error("upstream request timed out",None))),
                Ok(Err(ServiceError::McpError(e)))=>("protocol_error",Err(e)),
                Ok(Err(_))=>("transport_error",Err(ErrorData::internal_error("upstream request failed",None))),
                Ok(Ok(v))=>(if v.is_error==Some(true){"tool_error"}else{"success"},Ok(v)),
            }
        };
        let value = match &outcome {
            Ok(v) => serde_json::to_value(v),
            Err(e) => serde_json::to_value(e),
        }
        .map_err(|_| ErrorData::internal_error("result encoding failed", None))?;
        let bytes = value.to_string().len() as i64;
        let elapsed = clock.elapsed().as_millis() as i64;
        let kind = match status {
            "timeout" => "mcp.request_timed_out",
            "cancelled" => "mcp.request_cancelled",
            "success" => "mcp.tool_response",
            _ => "mcp.tool_failed",
        };
        let upstream_response = matches!(status, "success" | "tool_error" | "protocol_error");
        let mut tx = cfg
            .store
            .db
            .begin()
            .await
            .map_err(|_| ErrorData::internal_error("result recording failed", None))?;
        sqlx::query(
            "UPDATE mcp_requests SET ended_ms=?,duration_ms=?,response_bytes=?,status=? WHERE id=?",
        )
        .bind(store::now())
        .bind(elapsed)
        .bind(upstream_response.then_some(bytes))
        .bind(status)
        .bind(&request_id)
        .execute(&mut *tx)
        .await
        .map_err(|_| ErrorData::internal_error("result recording failed", None))?;
        event(&mut tx,&cfg.session,"mcp_gateway",kind,Some(&request_id),json!({"server":route.server,"tool":route.original,"status":status,
            "duration_ms":elapsed,"response_bytes":upstream_response.then_some(bytes),"payload":cfg.capture.payload(&value)})).await.map_err(db_error)?;
        tx.commit()
            .await
            .map_err(|_| ErrorData::internal_error("result recording failed", None))?;
        outcome.map(CallToolResponse::Complete)
    }
}
fn ensure_id(id: &str) -> Result<(), ErrorData> {
    if id.len() > 256 {
        Err(ErrorData::invalid_params("request ID too long", None))
    } else {
        Ok(())
    }
}
pub async fn serve_stdio(
    config: GatewayConfig,
    stop: &CancellationToken,
    tasks: TaskTracker,
) -> Result<()> {
    let server = Gateway::new(config, stop, tasks);
    let running = tokio::time::timeout(
        Duration::from_secs(30),
        server.serve_with_ct(rmcp::transport::stdio(), stop.child_token()),
    )
    .await
    .context("downstream initialization timed out")??;
    running.waiting().await?;
    Ok(())
}
impl ServerHandler for Gateway {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build()).with_server_info(
            Implementation::new("BlackBox Recorder", env!("CARGO_PKG_VERSION")),
        )
    }
    fn supported_protocol_versions(&self) -> Cow<'static, [ProtocolVersion]> {
        Cow::Owned(vec![
            ProtocolVersion::V_2025_11_25,
            ProtocolVersion::V_2025_06_18,
            ProtocolVersion::V_2025_03_26,
        ])
    }
    async fn list_tools(
        &self,
        params: Option<PaginatedRequestParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        if params.is_some_and(|p| p.cursor.is_some()) {
            return Err(ErrorData::invalid_params("unknown cursor", None));
        }
        let client = ctx
            .peer
            .peer_info()
            .map(|p| p.client_info.name.clone())
            .unwrap_or_default();
        let routes = self.routes().await?;
        let mut allowed = vec![];
        let mut db = self
            .config
            .store
            .db
            .acquire()
            .await
            .map_err(|_| ErrorData::internal_error("permissions unavailable", None))?;
        for route in routes.values() {
            let denied =
                crate::registry::admission(&mut db, &route.server, &route.original, &client)
                    .await
                    .map_err(|_| ErrorData::internal_error("permissions unavailable", None))?;
            if matches!(denied, None | Some("server_busy")) {
                allowed.push(route.tool.clone());
            }
        }
        Ok(ListToolsResult::with_all_items(allowed))
    }
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        self.route(request, context).await
    }
}

pub async fn serve_http(
    config: GatewayConfig,
    listener: tokio::net::TcpListener,
    token: String,
    stop: CancellationToken,
    tasks: TaskTracker,
) -> Result<()> {
    use axum::{
        Router,
        extract::Request,
        http::StatusCode,
        middleware::{self, Next},
    };
    use rmcp::transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    };
    let addr = listener.local_addr()?;
    ensure!(
        addr.ip().is_loopback(),
        "gateway requires a loopback address"
    );
    ensure!(token.len() >= 32, "set a bearer token of at least 32 bytes");
    let expected = blake3::hash(format!("Bearer {token}").as_bytes());
    let auth = middleware::from_fn(move |req: Request, next: Next| async move {
        let valid = req
            .headers()
            .get("authorization")
            .is_some_and(|h| blake3::hash(h.as_bytes()) == expected);
        if valid {
            Ok(next.run(req).await)
        } else {
            Err(StatusCode::UNAUTHORIZED)
        }
    });
    let options = StreamableHttpServerConfig::default()
        .with_allowed_hosts([addr.to_string()])
        .with_allowed_origins([format!("http://{addr}")])
        .with_max_request_body_bytes(1024 * 1024)
        .with_cancellation_token(stop.child_token());
    let parent = stop.clone();
    let service = StreamableHttpService::new(
        move || Ok(Gateway::new(config.clone(), &parent, tasks.clone())),
        Arc::new(LocalSessionManager::default()),
        options,
    );
    let app = Router::new().route_service("/mcp", service).layer(auth);
    axum::serve(listener, app)
        .with_graceful_shutdown(stop.cancelled_owned())
        .await?;
    Ok(())
}
