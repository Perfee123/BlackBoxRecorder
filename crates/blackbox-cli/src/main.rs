mod args;
use anyhow::{Context, Result, ensure};
use args::*;
use blackbox_core::{
    checkpoint, codex,
    gateway::{self, Capture, Gateway, GatewayConfig},
    registry,
    session::{self, Recorder},
    store::{self, Store},
    verify,
};
use clap::Parser;
use serde_json::{Value, json};
use std::{
    io::{IsTerminal, Write},
    path::PathBuf,
    process::ExitCode,
    time::Duration,
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

fn main() -> ExitCode {
    let cli = Cli::parse();
    let runtime = tokio::runtime::Runtime::new().expect("create Tokio runtime");
    let result = runtime.block_on(run(cli));
    // Tokio reads stdin on a blocking thread. An idle MCP client can hold the
    // pipe open after session stop. All managed children are joined in run().
    runtime.shutdown_timeout(Duration::from_millis(500));
    match result {
        Ok(code) => ExitCode::from(code),
        Err(e) => {
            eprintln!("bbr: {e:#}");
            ExitCode::FAILURE
        }
    }
}
fn default_data() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("LOCALAPPDATA") {
        return Ok(PathBuf::from(path).join("BlackBoxRecorder"));
    }
    if let Some(path) = std::env::var_os("XDG_DATA_HOME") {
        return Ok(PathBuf::from(path).join("blackbox"));
    }
    Ok(
        PathBuf::from(std::env::var_os("HOME").context("set --data-dir or BLACKBOX_DATA_DIR")?)
            .join(".local/share/blackbox"),
    )
}
fn line(value: &Value) -> Result<()> {
    let mut out = std::io::stdout().lock();
    serde_json::to_writer(&mut out, value)?;
    writeln!(out)?;
    out.flush()?;
    Ok(())
}
fn interrupt() -> CancellationToken {
    let token = CancellationToken::new();
    let signal = token.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            signal.cancel();
        }
    });
    token
}
async fn run(cli: Cli) -> Result<u8> {
    let root = if let Command::Session(Session::Start { project, .. }) = &cli.command {
        Some(store::project_root(project)?)
    } else {
        None
    };
    let data = match cli.data_dir {
        Some(p) => p,
        None => default_data()?,
    };
    let store = Store::open(&data, root.as_deref()).await?;
    let result = match cli.command {
        Command::Init => json!({"directory":store.dir,"schema":store.schema_version().await?}),
        Command::Doctor => store.diagnostics().await?,
        Command::Status => store.status().await?,
        Command::Session(cmd) => match cmd {
            Session::Start {
                project,
                client,
                exclude,
            } => {
                let recorder = Recorder::start(store, &project, client.as_deref(), exclude).await?;
                line(&json!({"id":recorder.id,"status":"running"}))?;
                recorder.run(interrupt()).await?;
                return Ok(0);
            }
            Session::Stop { id } => store.stop(&id).await?,
            Session::List => json!(store.sessions().await?),
            Session::Inspect { id, live } => {
                if live {
                    session::inspect_live(&store, &id).await?
                } else {
                    store.session(&id).await?
                }
            }
        },
        Command::Checkpoint(cmd) => match cmd {
            Checkpoint::Create {
                session,
                snapshot,
                capture_mib,
                store_mib,
            } => checkpoint::create(&store, &session, snapshot, capture_mib, store_mib).await?,
            Checkpoint::List { session } => json!(checkpoint::list(&store, &session).await?),
            Checkpoint::Inspect { id } => checkpoint::inspect(&store, &id).await?,
            Checkpoint::Diff { before, after } => checkpoint::diff(&store, &before, &after).await?,
        },
        Command::Events(cmd) => match cmd {
            Events::List(q) => json!(store.events(&q.session, q.after, q.limit).await?),
            Events::Watch(mut q) => {
                store.session(&q.session).await?;
                let stop = interrupt();
                loop {
                    let batch = store.events(&q.session, q.after, q.limit).await?;
                    for e in &batch {
                        q.after = e["id"].as_i64().unwrap();
                        line(e)?;
                    }
                    if batch.len() < q.limit as usize {
                        tokio::select! {_=stop.cancelled()=>return Ok(0),_=tokio::time::sleep(Duration::from_millis(250))=>()}
                    }
                }
            }
        },
        Command::Client(Client::CodexImport { session }) => {
            codex::require_stream(std::io::stdin().is_terminal())?;
            codex::import(
                &store,
                &session,
                tokio::io::BufReader::new(tokio::io::stdin()),
            )
            .await?
        }
        Command::Verify {
            session,
            capture_output,
            record_args,
            timeout_secs,
            command,
        } => {
            let result = verify::verify(
                &store,
                &session,
                &command,
                capture_output,
                record_args,
                timeout_secs,
            )
            .await?;
            line(&result)?;
            return Ok(if result["status"] == "passed" {
                0
            } else {
                result["exit_code"]
                    .as_u64()
                    .and_then(|n| u8::try_from(n).ok())
                    .filter(|n| *n != 0)
                    .unwrap_or(1)
            });
        }
        Command::Results { session } => json!(verify::results(&store, &session).await?),
        Command::Mcp(cmd) => match cmd {
            Mcp::Add { file } => {
                let f = std::fs::File::open(file)?;
                ensure!(f.metadata()?.len() <= 65536, "server config exceeds 64 KiB");
                let server =
                    serde_json::from_reader(f).context("invalid server JSON configuration")?;
                registry::add(&store, server).await?
            }
            Mcp::Enable { id } => registry::enable(&store, &id, true).await?,
            Mcp::Disable { id } => registry::enable(&store, &id, false).await?,
            Mcp::Servers => json!(registry::list(&store).await?),
            Mcp::Status { session } => store.connections(&session).await?,
            Mcp::Tools(u) => {
                let cfg = configuration(store, u, Capture::default()).await?;
                let stop = interrupt();
                let tasks = TaskTracker::new();
                let gateway = Gateway::new(cfg, &stop, tasks.clone());
                let result = gateway.tools().await;
                stop.cancel();
                tasks.close();
                tasks.wait().await;
                json!(result?)
            }
            Mcp::Start {
                upstreams,
                listen,
                token_env,
                record_payloads,
                redact_key,
                payload_bytes,
            } => {
                let cfg = configuration(
                    store,
                    upstreams,
                    Capture {
                        payloads: record_payloads,
                        redact_keys: redact_key,
                        max_bytes: payload_bytes as usize,
                    },
                )
                .await?;
                let stop = interrupt();
                let tasks = TaskTracker::new();
                let monitor = stop.clone();
                let db = cfg.store.clone();
                let sid = cfg.session.clone();
                tokio::spawn(async move {
                    loop {
                        tokio::select! {_=monitor.cancelled()=>break,_=tokio::time::sleep(Duration::from_millis(300))=>{
                            if db.running(&sid).await.is_err(){monitor.cancel();break}
                        }}
                    }
                });
                let result = if let Some(addr) = listen {
                    ensure!(
                        addr.ip().is_loopback(),
                        "--listen must use a numeric loopback address"
                    );
                    let token = std::env::var(token_env)
                        .context("set the HTTP bearer environment variable")?;
                    let listener = tokio::net::TcpListener::bind(addr).await?;
                    eprintln!(
                        "BlackBoxRecorder listening on http://{}/mcp",
                        listener.local_addr()?
                    );
                    gateway::serve_http(cfg, listener, token, stop.clone(), tasks.clone()).await
                } else {
                    gateway::serve_stdio(cfg, &stop, tasks.clone()).await
                };
                stop.cancel();
                tasks.close();
                tasks.wait().await;
                result?;
                return Ok(0);
            }
        },
    };
    line(&result)?;
    Ok(0)
}
async fn configuration(store: Store, u: Upstreams, capture: Capture) -> Result<GatewayConfig> {
    store.running(&u.session).await?;
    let servers = registry::selected(&store, &u.server).await?;
    Ok(GatewayConfig {
        store,
        session: u.session,
        servers,
        capture,
    })
}
