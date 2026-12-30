mod args;
mod display;
use anyhow::{Context, Result, ensure};
use args::*;
use blackbox_core::{
    capsule, checkpoint, client, codex,
    contract::Contract,
    gateway::{self, Capture, Gateway, GatewayConfig},
    guardian, memory, recovery, registry,
    session::{self, Recorder},
    store::{self, Store},
    verify,
};
use clap::{CommandFactory, FromArgMatches};
use serde_json::{Value, json};
use std::{
    io::{IsTerminal, Write},
    path::PathBuf,
    process::ExitCode,
    time::Duration,
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

fn main() -> ExitCode {
    let matches = Cli::command().get_matches();
    let cli = Cli::from_arg_matches(&matches).unwrap_or_else(|e| e.exit());
    let mut path = vec![];
    let mut m = &matches;
    while let Some((name, child)) = m.subcommand() {
        path.push(name);
        m = child;
    }
    let output = display::Output::new(&cli, path.join(" "));
    let runtime = tokio::runtime::Runtime::new().expect("create Tokio runtime");
    let result = runtime.block_on(run(cli, output));
    // Tokio reads stdin on a blocking thread. An idle MCP client can hold the
    // pipe open after session stop. All managed children are joined in run().
    runtime.shutdown_timeout(Duration::from_millis(500));
    match result {
        Ok(code) => ExitCode::from(code),
        Err(e) => {
            display::error(&format!("{e:#}"));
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
async fn run(cli: Cli, out: display::Output) -> Result<u8> {
    ensure!(
        !cli.jsonl || matches!(cli.command, Command::Events(_)),
        "use --jsonl with events list or watch"
    );
    ensure!(
        !cli.plaintext || matches!(cli.command, Command::Init),
        "use --plaintext only with init"
    );
    ensure!(
        !cli.portable || matches!(cli.command, Command::Capsule(_)),
        "use --portable only with capsule commands"
    );
    let key = if cli.portable {
        use std::io::Read;
        ensure!(
            !std::io::stdin().is_terminal(),
            "pipe a random key as 64 hexadecimal digits on stdin"
        );
        let mut s = String::new();
        std::io::stdin().take(128).read_to_string(&mut s)?;
        let s = s.trim();
        ensure!(
            s.len() == 64 && s.is_ascii(),
            "expected 64 hexadecimal digits"
        );
        let mut bytes = [0; 32];
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).context("invalid key encoding")?;
        }
        Some(bytes)
    } else {
        None
    };
    let local = match &cli.command {
        Command::Client(Client::Capabilities) => Some(client::capabilities()),
        Command::Contract(ContractCmd::Create { file }) => Some(json!(Contract::create(file)?)),
        Command::Contract(ContractCmd::Inspect { file }) => Some(json!(Contract::load(file)?)),
        Command::Capsule(Capsule::Inspect { file, max_mib }) => {
            Some(capsule::inspect_keyed(file, *max_mib, key.as_ref())?)
        }
        _ => None,
    };
    if let Some(value) = local {
        out.show(&value)?;
        return Ok(0);
    }
    let root = if let Command::Session(Session::Start { project, .. }) = &cli.command {
        Some(store::project_root(project)?)
    } else {
        None
    };
    let data = match cli.data_dir {
        Some(p) => p,
        None => default_data()?,
    };
    let store = Store::open_with_privacy(&data, root.as_deref(), cli.plaintext).await?;
    if !cli.json
        && matches!(
            cli.command,
            Command::Init
                | Command::Session(Session::Start { .. })
                | Command::Checkpoint(Checkpoint::Create { snapshot: true, .. })
        )
        && !blackbox_core::storage::protected(&store).await?
    {
        display::warning(
            "Plaintext store. Stop sessions and back up the store before running bbr storage encrypt --confirm.",
        );
    }
    let result = match cli.command {
        Command::Client(Client::Capabilities)
        | Command::Contract(ContractCmd::Create { .. } | ContractCmd::Inspect { .. })
        | Command::Capsule(Capsule::Inspect { .. }) => unreachable!(),
        Command::Client(Client::Stream { session, agent }) => {
            ensure!(
                !std::io::stdin().is_terminal(),
                "pipe live client JSONL via stdin"
            );
            client::stream(
                &store,
                &session,
                &agent,
                tokio::io::BufReader::new(tokio::io::stdin()),
            )
            .await?
        }
        Command::Client(Client::Import { session, agent }) => {
            ensure!(!std::io::stdin().is_terminal(), "pipe JSON Lines via stdin");
            client::import(
                &store,
                &session,
                &agent,
                tokio::io::BufReader::new(tokio::io::stdin()),
            )
            .await?
        }
        Command::Client(Client::Hook { session, agent }) => {
            ensure!(
                !std::io::stdin().is_terminal(),
                "pipe a hook payload via stdin"
            );
            let reply = client::handle_hook(&store, &session, &agent, tokio::io::stdin()).await?;
            if let Some(msg) = reply.warning {
                eprintln!("{msg}");
            }
            if !reply.output.is_null() {
                line(&reply.output)?;
            }
            return Ok(reply.exit_code);
        }
        Command::Contract(ContractCmd::Bind { session, file }) => {
            blackbox_core::contract::bind(&store, &session, Contract::load(&file)?).await?
        }
        Command::Contract(ContractCmd::Evaluate { session, file }) => {
            guardian::report(&store, &session, &Contract::load(&file)?, true).await?
        }
        Command::Guardian(q) | Command::Report(q) => {
            let policy = q
                .contract
                .as_deref()
                .map(Contract::load)
                .transpose()?
                .unwrap_or_default();
            guardian::report(&store, &q.session, &policy, false).await?
        }
        Command::Recover(cmd) => match cmd {
            Recover::Journal { session } => recovery::journal(&store, &session).await?,
            Recover::Batch {
                point,
                paths,
                token,
                confirm,
                parents,
            } => {
                let items: Vec<_> = paths
                    .into_iter()
                    .map(|path| recovery::Selection {
                        point: point.clone(),
                        path,
                    })
                    .collect();
                if confirm || token.is_some() {
                    recovery::apply_batch(
                        &store,
                        &items,
                        &token.context("pass the preview token")?,
                        confirm,
                        parents,
                    )
                    .await?
                } else {
                    json!(recovery::plan(&store, &items, false).await?)
                }
            }
            Recover::List { session } => recovery::list(&store, &session).await?,
            Recover::Preview { point, path, show } => {
                recovery::preview(&store, &point, &path, show).await?
            }
            Recover::Apply {
                point,
                path,
                token,
                confirm,
                parents,
            } => recovery::apply_one(&store, &point, &path, &token, confirm, parents).await?,
        },
        Command::Capsule(Capsule::Export {
            session,
            file,
            snapshot,
            path,
            max_mib,
            encrypt,
        }) => {
            if snapshot.is_some() && !encrypt && key.is_none() {
                display::warning(
                    "Exporting private files in plaintext. Use --portable or --encrypt for protection.",
                );
            }
            capsule::export_keyed(
                &store,
                &session,
                &file,
                &capsule::Options {
                    point: snapshot,
                    paths: path,
                    max_mib,
                    encrypt,
                },
                key.as_ref(),
            )
            .await?
        }
        Command::Capsule(Capsule::Import {
            session,
            file,
            max_mib,
            token,
            confirm,
        }) => {
            capsule::import_keyed(
                &store,
                &session,
                &file,
                max_mib,
                &token,
                confirm,
                key.as_ref(),
            )
            .await?
        }
        Command::Storage(cmd) => {
            use blackbox_core::storage;
            match cmd {
                Storage::Usage => storage::usage(&store).await?,
                Storage::Encrypt { confirm } => storage::encrypt(&store, confirm).await?,
                Storage::Retention { days } => storage::retention(&store, days).await?,
                Storage::Cleanup { token, confirm } => {
                    storage::cleanup(&store, token.as_deref(), confirm).await?
                }
            }
        }
        Command::Memory(cmd) => match cmd {
            Memory::Add {
                session,
                kind,
                body,
            } => memory::save(&store, &session, None, &kind, &body).await?,
            Memory::List {
                session,
                search,
                offset,
            } => memory::list(&store, &session, &search, offset).await?,
            Memory::Edit {
                session,
                id,
                kind,
                body,
            } => memory::save(&store, &session, Some(&id), &kind, &body).await?,
            Memory::Delete { session, id } => memory::delete(&store, &session, &id).await?,
            Memory::Serve { session, id } => {
                memory::serve(store, session, id).await?;
                return Ok(0);
            }
        },
        Command::Init => json!({"directory":store.dir,"schema":store.schema_version().await?}),
        Command::Doctor => {
            let mut details = store.diagnostics().await?;
            if !cli.json {
                details["field_protection"] = json!(if blackbox_core::storage::protected(&store)
                    .await?
                {
                    "Windows DPAPI + AES-256-GCM for sensitive fields. Operational metadata remains visible."
                } else {
                    "Plaintext"
                });
            }
            details
        }
        Command::Status => store.status().await?,
        Command::Session(cmd) => match cmd {
            Session::Start {
                project,
                client,
                exclude,
                auto,
                interval_seconds,
                auto_snapshot,
                keep_auto,
                output_bytes,
            } => {
                let recorder = Recorder::configured(
                    store,
                    &project,
                    client.as_deref(),
                    exclude,
                    checkpoint::RecordingOptions {
                        triggers: auto,
                        interval_seconds,
                        snapshot: auto_snapshot,
                        keep: keep_auto,
                        output_bytes,
                    },
                )
                .await?;
                out.show(&json!({"id":recorder.id,"status":"running"}))?;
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
            Events::Watch(q) => {
                let mut stream = blackbox_core::backend::subscribe(
                    store,
                    q.session,
                    q.after,
                    q.limit,
                    interrupt(),
                )
                .await?;
                while let Some(page) = stream.recv().await {
                    for e in page?.events {
                        out.show(&e)?;
                    }
                }
                return Ok(0);
            }
        },
        Command::Client(Client::Activity { session }) => {
            json!(blackbox_core::backend::agents(&store, &session).await?)
        }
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
            out.show(&result)?;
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
            Mcp::ClientPermission {
                id,
                client,
                tool,
                policy,
            } => {
                registry::client_permission(
                    &store,
                    &id,
                    &client,
                    &tool,
                    matches!(policy, Access::Allow),
                )
                .await?
            }
            Mcp::Limits {
                id,
                concurrency,
                discovery_retries,
            } => registry::limits(&store, &id, concurrency, discovery_retries).await?,
            Mcp::Health { session } => registry::health(&store, &session).await?,
            Mcp::Mock {
                session,
                request,
                serve,
            } => {
                if serve {
                    blackbox_core::mock::serve(&store, &session, &request).await?;
                    return Ok(0);
                }
                blackbox_core::mock::sanitized(&store, &session, &request).await?
            }
            Mcp::Stats { session } => registry::stats(&store, &session).await?,
            Mcp::Permission { id, tool, policy } => {
                registry::permission(&store, &id, &tool, matches!(policy, Access::Allow)).await?
            }
            Mcp::Permissions { id } => json!(registry::permissions(&store, &id).await?),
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
                        "BlackBox Recorder listening on http://{}/mcp",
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
    out.show(&result)?;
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
