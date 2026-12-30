use anyhow::{Context, Result, ensure};
use blackbox_core::{checkpoint, desktop, session::Recorder, storage, store::Store};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::{Mutex, OnceCell};
use tokio_util::sync::CancellationToken;

use blackbox_core::{capsule, gateway, memory, registry};
use tokio_util::task::TaskTracker;

fn decode(key: Option<String>) -> Result<Option<[u8; 32]>> {
    key.map(|s| {
        ensure!(
            s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()),
            "Use a random key of 64 hex digits"
        );
        let mut k = [0u8; 32];
        for (i, byte) in k.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16)?
        }
        Ok(k)
    })
    .transpose()
}
fn approve(app: &AppHandle, title: &str, cfg: &registry::Server) -> Result<()> {
    let config = serde_json::to_string_pretty(cfg)?;
    ensure!(app.dialog().message(format!("{title}\nOnly approve trusted programs and arguments. They can run with your account permissions.\n{config}")).buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel).blocking_show(),"Operation cancelled");
    Ok(())
}
async fn configuration(
    app: &AppHandle,
    db: &Store,
    sid: String,
    id: String,
    payloads: bool,
) -> Result<gateway::GatewayConfig> {
    db.running(&sid).await?;
    let servers = registry::selected(db, &[id]).await?;
    approve(
        app,
        "Connect to this server for tool discovery or routing?",
        &servers[0],
    )?;
    Ok(gateway::GatewayConfig {
        store: db.clone(),
        session: sid,
        servers,
        capture: gateway::Capture {
            payloads,
            redact_keys: vec![],
            max_bytes: 8192,
        },
    })
}
#[derive(Default)]
pub struct Workspace {
    pub operations: tokio::sync::RwLock<()>,
    capsule: Mutex<Option<PathBuf>>,
    pub gateway: Mutex<Option<(Value, CancellationToken)>>,
    store: OnceCell<Store>,
    watch: Mutex<Option<(String, CancellationToken)>>,
    projects: Mutex<HashSet<PathBuf>>,
    pub owned: Mutex<Option<(String, CancellationToken)>>,
    pub active: AtomicBool,
    pub background: AtomicBool,
    pub notifications: AtomicBool,
    pub exiting: AtomicBool,
}

impl Workspace {
    pub async fn db(&self) -> Result<&Store> {
        self.store
            .get_or_try_init(|| async {
                let dir = std::env::var_os("BLACKBOX_DATA_DIR")
                    .map(PathBuf::from)
                    .or_else(|| {
                        std::env::var_os("LOCALAPPDATA")
                            .map(|p| PathBuf::from(p).join("BlackBoxRecorder"))
                    })
                    .context("Set BLACKBOX_DATA_DIR to a private local directory")?;
                Store::open(&dir, None).await
            })
            .await
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Analytics {
        filters: desktop::Filters,
    },
    GitOverview {
        root: PathBuf,
    },
    OpenExternal {
        url: String,
    },
    OpenLogs {},
    Verifications {
        sid: String,
    },
    Notes {
        sid: String,
        search: String,
        offset: i64,
    },
    SaveNote {
        sid: String,
        id: Option<String>,
        kind: String,
        body: String,
    },
    DeleteNote {
        sid: String,
        id: String,
    },
    CapsuleExport {
        sid: String,
        point: Option<String>,
        paths: Vec<String>,
        limit: u32,
        local: bool,
        key: Option<String>,
        repeat: Option<String>,
    },
    CapsuleInspect {
        key: Option<String>,
        limit: u32,
    },
    CapsuleImport {
        sid: String,
        key: Option<String>,
        limit: u32,
        token: String,
        confirm: bool,
    },
    Servers {
        sid: String,
    },
    Register {},
    AddServer {
        server: Box<registry::Server>,
    },
    RemoveServer {
        id: String,
    },
    ServerDetail {
        id: String,
    },
    ProjectStats {
        root: String,
    },
    DeleteProject {
        root: String,
        confirm: bool,
    },
    OpenFolder {
        path: PathBuf,
    },
    PickPath {
        folder: bool,
    },
    SaveReport {
        report: Value,
    },
    Enable {
        id: String,
        enabled: bool,
    },
    Permission {
        id: String,
        tool: String,
        enabled: bool,
        client: Option<String>,
    },
    Configure {
        id: String,
        timeout: u64,
        concurrency: i64,
        retries: i64,
    },
    Discover {
        sid: String,
        id: String,
    },
    Listen {
        sid: String,
        id: String,
        port: u16,
        token: String,
        payloads: bool,
    },
    Disconnect {},
    Mock {
        sid: String,
        id: String,
    },
    Watch {
        sid: String,
        key: String,
    },
    Unwatch {
        key: String,
    },
    ExportEvents {
        sid: String,
        before: i64,
        search: String,
        category: String,
        #[serde(default = "default_page_size")]
        limit: i64,
        #[serde(default)]
        anchor: i64,
        range: Option<(i64, i64)>,
        #[serde(default)]
        filters: desktop::EventFilters,
    },
    FileHistory {
        sid: String,
        path: String,
        at: i64,
    },
    ValidateRules {
        rules: Box<blackbox_core::contract::Contract>,
    },
    RulePath {
        sid: String,
        folder: bool,
    },
    Contract {
        sid: String,
    },
    Report {
        sid: String,
        rules: Box<blackbox_core::contract::Contract>,
        persist: bool,
    },
    Bind {
        sid: String,
        rules: Box<blackbox_core::contract::Contract>,
    },
    Recovery {
        sid: String,
    },
    Journal {
        sid: String,
    },
    Manifest {
        id: String,
    },
    SnapshotSample {
        id: String,
        path: String,
    },
    Diff {
        a: String,
        b: String,
    },
    Preview {
        items: Vec<blackbox_core::recovery::Selection>,
    },
    Apply {
        items: Vec<blackbox_core::recovery::Selection>,
        token: String,
        confirm: bool,
        parents: bool,
    },
    Clients {},
    Integration {
        root: PathBuf,
        adapter: String,
        sid: Option<String>,
        install: bool,
    },
    Exclusions {},
    ScanConfigs {
        root: Option<PathBuf>,
    },
    RegisterFound {
        root: Option<PathBuf>,
        source: String,
        id: String,
    },
    ImportEvents {
        sid: String,
        adapter: String,
    },
    Search {
        term: String,
    },
    Repository {
        page: Option<String>,
    },
    Home {},
    Project {},
    RegisterProject {
        root: PathBuf,
        exclude: Vec<String>,
    },
    Start {
        root: PathBuf,
        client: String,
        exclude: Vec<String>,
        #[serde(default)]
        recording: checkpoint::RecordingOptions,
    },
    Stop {
        sid: String,
    },
    Summary {
        sid: String,
    },
    Points {
        sid: String,
    },
    Checkpoint {
        sid: String,
        snapshot: bool,
    },
    Preferences {
        background: bool,
        notifications: bool,
    },
    Cleanup {
        sid: Option<String>,
        token: Option<String>,
        confirm: bool,
    },
    Usage {},
    Doctor {},
    Retention {
        days: u32,
    },
    Encrypt {
        confirm: bool,
    },
    Timeline {
        sid: String,
        before: i64,
        search: String,
        category: String,
        #[serde(default = "default_page_size")]
        limit: i64,
        #[serde(default)]
        anchor: i64,
        range: Option<(i64, i64)>,
        #[serde(default)]
        filters: desktop::EventFilters,
    },
}

fn default_page_size() -> i64 {
    50
}

#[tauri::command]
pub async fn workspace(
    app: AppHandle,
    state: State<'_, Workspace>,
    request: Request,
) -> Result<Value, String> {
    handle(app, &state, request)
        .await
        .map_err(|e| format!("{e:#}"))
}

async fn handle(app: AppHandle, w: &Workspace, r: Request) -> Result<Value> {
    use Request::*;
    let _guard = w.operations.read().await;
    ensure!(
        !w.exiting.load(Ordering::Acquire),
        "Application shutting down"
    );
    let db = w.db().await?;
    match r {
        Analytics { filters } => desktop::analytics(db, filters).await,
        GitOverview { root } => blackbox_core::git::overview(&root).await,
        OpenExternal { url } => {
            ensure!(
                url.starts_with("https://github.com/"),
                "Only GitHub HTTPS links can be opened externally"
            );
            #[cfg(windows)]
            std::process::Command::new("explorer.exe")
                .arg(&url)
                .spawn()?;
            Ok(Value::Null)
        }
        OpenLogs {} => {
            ensure!(db.dir.exists(), "Data directory unavailable");
            #[cfg(windows)]
            std::process::Command::new("explorer.exe")
                .arg(&db.dir)
                .spawn()?;
            Ok(Value::Null)
        }
        Verifications { sid } => Ok(json!(blackbox_core::verify::results(db, &sid).await?)),
        Notes {
            sid,
            search,
            offset,
        } => memory::list(db, &sid, &search, offset).await,
        SaveNote {
            sid,
            id,
            kind,
            body,
        } => memory::save(db, &sid, id.as_deref(), &kind, &body).await,
        DeleteNote { sid, id } => memory::delete(db, &sid, &id).await,
        CapsuleExport {
            sid,
            point,
            paths,
            limit,
            local,
            key,
            repeat,
        } => {
            ensure!(key == repeat, "Portable keys do not match");
            let key = decode(key)?;
            let Some(file) = app
                .dialog()
                .file()
                .set_file_name("recording.bbr")
                .blocking_save_file()
            else {
                return Ok(Value::Null);
            };
            capsule::export_keyed(
                db,
                &sid,
                &file.into_path()?,
                &capsule::Options {
                    point,
                    paths,
                    max_mib: limit,
                    encrypt: local,
                },
                key.as_ref(),
            )
            .await
        }
        CapsuleInspect { key, limit } => {
            let key = decode(key)?;
            let Some(file) = app.dialog().file().blocking_pick_file() else {
                return Ok(Value::Null);
            };
            let path = file.into_path()?;
            let review = capsule::inspect_keyed(&path, limit, key.as_ref())?;
            *w.capsule.lock().await = Some(path);
            Ok(review)
        }
        CapsuleImport {
            sid,
            key,
            limit,
            token,
            confirm,
        } => {
            let path = w
                .capsule
                .lock()
                .await
                .clone()
                .context("Inspect a capsule first")?;
            let key = decode(key)?;
            capsule::import_keyed(db, &sid, &path, limit, &token, confirm, key.as_ref()).await
        }
        Servers { sid } => {
            let mut servers = registry::list(db).await?;
            for item in &mut servers {
                let id = item["id"].as_str().context("Invalid server")?;
                item["permissions"] = json!(registry::permissions(db, id).await?);
            }
            let listener = w.gateway.lock().await.as_ref().map(|g| g.0.clone());
            let stats = if sid.is_empty() {
                json!({"tools":[]})
            } else {
                registry::stats(db, &sid).await?
            };
            Ok(
                json!({"servers":servers,"health":registry::health(db,&sid).await?,"stats":stats,"calls":desktop::recent_calls(db,&sid).await?,"listener":listener}),
            )
        }
        SaveReport { report } => {
            let Some(file) = app
                .dialog()
                .file()
                .set_file_name("proof-of-work.json")
                .add_filter("Report", &["json"])
                .blocking_save_file()
            else {
                return Ok(json!(false));
            };
            let path = file.into_path()?;
            ensure!(
                path.extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case("json")),
                "Choose a .json file"
            );
            serde_json::to_writer_pretty(std::fs::File::create_new(path)?, &report)?;
            Ok(json!(true))
        }
        AddServer { server } => {
            server.validate()?;
            approve(
                &app,
                "Register this trusted MCP server? No process will start.",
                &server,
            )?;
            registry::add(db, *server).await
        }
        Register {} => {
            let Some(file) = app
                .dialog()
                .file()
                .add_filter("Server configuration", &["json"])
                .blocking_pick_file()
            else {
                return Ok(Value::Null);
            };
            let f = std::fs::File::open(file.into_path()?)?;
            ensure!(
                f.metadata()?.len() <= 65536,
                "Server configuration exceeds 64 KiB"
            );
            let cfg: registry::Server =
                serde_json::from_reader(f).context("Invalid server JSON")?;
            cfg.validate()?;
            approve(&app, "Register this trusted MCP server?", &cfg)?;
            registry::add(db, cfg).await
        }
        Enable { id, enabled } => registry::enable(db, &id, enabled).await,
        RemoveServer { id } => {
            ensure!(
                w.gateway
                    .lock()
                    .await
                    .as_ref()
                    .is_none_or(|(info, _)| info["server"].as_str() != Some(&id)),
                "Stop the gateway for this server before removing it"
            );
            registry::remove(db, &id).await
        }
        ServerDetail { id } => registry::detail(db, &id).await,
        ProjectStats { root } => desktop::project_stats(db, &root).await,
        DeleteProject { root, confirm } => desktop::delete_project(db, &root, confirm).await,
        OpenFolder { path } => {
            ensure!(
                path.is_absolute() && path.exists(),
                "Directory does not exist"
            );
            #[cfg(windows)]
            std::process::Command::new("explorer.exe")
                .arg(&path)
                .spawn()?;
            Ok(Value::Null)
        }
        PickPath { folder } => {
            let window = app
                .get_webview_window("main")
                .context("Recorder window unavailable")?;
            let picker = app.dialog().file().set_parent(&window);
            let picked = if folder {
                picker.set_title("Select folder").blocking_pick_folder()
            } else {
                picker.set_title("Select file").blocking_pick_file()
            };
            match picked {
                Some(p) => Ok(json!(p.into_path()?)),
                None => Ok(Value::Null),
            }
        }
        Permission {
            id,
            tool,
            enabled,
            client,
        } => match client {
            Some(name) => registry::client_permission(db, &id, &name, &tool, enabled).await,
            None => registry::permission(db, &id, &tool, enabled).await,
        },
        Configure {
            id,
            timeout,
            concurrency,
            retries,
        } => registry::configure(db, &id, timeout, concurrency, retries).await,
        Mock { sid, id } => blackbox_core::mock::sanitized(db, &sid, &id).await,
        Discover { sid, id } => {
            let cfg = configuration(&app, db, sid, id, false).await?;
            let stop = CancellationToken::new();
            let tasks = TaskTracker::new();
            let gateway = gateway::Gateway::new(cfg, &stop, tasks.clone());
            let result = gateway.tools().await;
            stop.cancel();
            tasks.close();
            tasks.wait().await;
            Ok(json!(result?))
        }
        Listen {
            sid,
            id,
            port,
            token,
            payloads,
        } => {
            ensure!(
                port >= 1024
                    && (32..=512).contains(&token.len())
                    && token.is_ascii()
                    && !token.chars().any(char::is_whitespace),
                "Choose a high port and a random bearer token of at least 32 ASCII characters"
            );
            let mut slot = w.gateway.try_lock().context("Gateway busy")?;
            ensure!(slot.is_none(), "Stop the current gateway first");
            let cfg = configuration(&app, db, sid.clone(), id.clone(), payloads).await?;
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
            let stop = CancellationToken::new();
            let info = json!({"sid":sid,"server":id,"port":port,"payloads":payloads});
            *slot = Some((info.clone(), stop.clone()));
            tokio::spawn(async move {
                let tasks = TaskTracker::new();
                let db = cfg.store.clone();
                let monitor = stop.clone();
                tokio::spawn(async move {
                    loop {
                        tokio::select! {_=monitor.cancelled()=>break,_=tokio::time::sleep(std::time::Duration::from_millis(500))=>{if db.running(&sid).await.is_err(){monitor.cancel();break}}}
                    }
                });
                let result =
                    gateway::serve_http(cfg, listener, token, stop.clone(), tasks.clone()).await;
                stop.cancel();
                tasks.close();
                tasks.wait().await;
                app.state::<Workspace>().gateway.lock().await.take();
                if let Err(e) = result {
                    let _ = app.emit("recorder-error", e.to_string());
                }
                let _ = app.emit("sessions-changed", ());
            });
            Ok(info)
        }
        Disconnect {} => {
            if let Some((_, stop)) = w.gateway.lock().await.as_ref() {
                stop.cancel()
            }
            Ok(Value::Null)
        }
        Watch { sid, key } => {
            ensure!(key.len() <= 64, "Invalid subscription");
            let mut slot = w.watch.lock().await;
            let stop = CancellationToken::new();
            if let Some((_, old)) = slot.replace((key, stop.clone())) {
                old.cancel()
            }
            let db = db.clone();
            tokio::spawn(async move {
                let mut cursor = None;
                loop {
                    tokio::select! {_=stop.cancelled()=>break,_=tokio::time::sleep(std::time::Duration::from_millis(500))=>{}}
                    match desktop::cursor(&db, &sid).await {
                        Ok(n) if cursor != Some(n) => {
                            cursor = Some(n);
                            if app.emit("timeline-changed", &sid).is_err() {
                                break;
                            }
                        }
                        Ok(_) => {}
                        Err(e) => {
                            let _ = app.emit("recorder-error", e.to_string());
                            break;
                        }
                    }
                }
            });
            Ok(Value::Null)
        }
        Unwatch { key } => {
            let mut slot = w.watch.lock().await;
            if slot.as_ref().is_some_and(|(k, _)| *k == key)
                && let Some((_, stop)) = slot.take()
            {
                stop.cancel()
            }
            Ok(Value::Null)
        }
        ExportEvents {
            sid,
            before,
            search,
            category,
            limit,
            anchor,
            range,
            filters,
        } => {
            let Some(file) = app
                .dialog()
                .file()
                .set_file_name("events.json")
                .blocking_save_file()
            else {
                return Ok(Value::Null);
            };
            let rows = desktop::windowed_events_filtered(
                db,
                &sid,
                (before, limit, anchor),
                &search,
                &category,
                range,
                filters,
            )
            .await?
            .rows;
            let path = file.into_path()?;
            let out = std::fs::File::create_new(&path)?;
            serde_json::to_writer_pretty(out, &rows)?;
            Ok(json!(rows.len()))
        }
        FileHistory { sid, path, at } => desktop::file_history(db, &sid, &path, at).await,
        ValidateRules { rules } => {
            rules.validate()?;
            Ok(json!(rules))
        }
        RulePath { sid, folder } => {
            let sessions = desktop::sessions(db).await?;
            let root = PathBuf::from(
                sessions
                    .iter()
                    .find(|s| s["id"] == sid)
                    .and_then(|s| s["root"].as_str())
                    .context("Unknown session")?,
            );
            let picker = app.dialog().file().set_directory(&root);
            let Some(path) = (if folder {
                picker.blocking_pick_folder()
            } else {
                picker.blocking_pick_file()
            }) else {
                return Ok(Value::Null);
            };
            let real = std::fs::canonicalize(path.into_path()?)?;
            let relative = real
                .strip_prefix(std::fs::canonicalize(root)?)
                .context("Choose a path inside this project")?;
            ensure!(
                !relative.as_os_str().is_empty(),
                "Choose a path below the project root"
            );
            Ok(json!(relative.to_string_lossy().replace('\\', "/")))
        }
        Contract { sid } => desktop::policy(db, &sid).await,
        Report {
            sid,
            rules,
            persist,
        } => {
            ensure!(
                serde_json::to_vec(&rules)?.len() <= 65536,
                "Contract exceeds 64 KiB"
            );
            rules.validate()?;
            let report = blackbox_core::guardian::report(db, &sid, &rules, persist).await?;
            Ok(blackbox_core::present::enrich_guardian_report(report))
        }
        Bind { sid, rules } => blackbox_core::contract::bind(db, &sid, *rules).await,
        Recovery { sid } => blackbox_core::recovery::list_points(db, &sid, true).await,
        Journal { sid } => blackbox_core::recovery::journal(db, &sid).await,
        Manifest { id } => checkpoint::inspect(db, &id).await,
        SnapshotSample { id, path } => {
            blackbox_core::recovery::snapshot_sample(db, &id, &path).await
        }
        Diff { a, b } => checkpoint::diff(db, &a, &b).await,
        Preview { items } => Ok(json!(
            blackbox_core::recovery::plan(db, &items, true).await?
        )),
        Apply {
            items,
            token,
            confirm,
            parents,
        } => blackbox_core::recovery::apply_batch(db, &items, &token, confirm, parents).await,
        Clients {} => Ok(crate::discovery::clients()),
        Exclusions {} => Ok(json!(blackbox_core::files::DEFAULT_EXCLUDES)),
        Integration {
            root,
            adapter,
            sid,
            install,
        } => {
            ensure!(
                desktop::projects(db)
                    .await?
                    .contains(&root.to_string_lossy().into_owned()),
                "Select a registered project"
            );
            let mut info = crate::discovery::hook_config(&root, &db.dir, &adapter)?;
            if let Some(sid) = sid {
                ensure!(
                    db.session(&sid).await?["root"] == json!(root),
                    "Session belongs to another project"
                );
                info["activity"] = desktop::integration(db, &sid, &adapter).await?;
            }
            if install {
                ensure!(
                    info["can_create"] == true,
                    "Existing settings are never overwritten. Merge the preview manually."
                );
                let path = info["path"].as_str().context("Unknown setup")?;
                let preview = info["preview"].as_str().context("Missing preview")?;
                ensure!(app.dialog().message(format!("Create {path}?\nThis project hook runs BBR when the client sends events, including in future sessions.\n{preview}")).buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel).blocking_show(),"Setup cancelled");
                blackbox_core::client::write_project_hook(&root, &adapter, preview)?;
                info = crate::discovery::hook_config(&root, &db.dir, &adapter)?;
            }
            Ok(info)
        }
        ScanConfigs { root } => {
            let configs = crate::discovery::scan(db, root).await?;
            Ok(json!(configs))
        }
        RegisterFound { root, source, id } => {
            let items = crate::discovery::scan(db, root).await?;
            let cfg = items
                .into_iter()
                .find(|c| c.source == source && c.id == id)
                .and_then(|c| c.config)
                .context("Configuration changed or unsupported. Refresh and inspect the source.")?;
            cfg.validate()?;
            approve(
                &app,
                "Register this local configuration? No process will be started.",
                &cfg,
            )?;
            registry::add(db, cfg).await
        }
        ImportEvents { sid, adapter } => {
            let Some(path) = app
                .dialog()
                .file()
                .add_filter("Client events", &["jsonl", "ndjson"])
                .blocking_pick_file()
            else {
                return Ok(Value::Null);
            };
            let file = tokio::fs::File::open(path.into_path()?).await?;
            ensure!(
                file.metadata().await?.len() <= 64 * 1024 * 1024,
                "Import exceeds 64 MiB"
            );
            blackbox_core::client::import(db, &sid, &adapter, tokio::io::BufReader::new(file)).await
        }
        Search { term } => desktop::search(db, &term).await,
        Repository { page } => {
            let url = match page.as_deref() {
                Some("issues") => "https://github.com/Perfee123/BlackBoxRecorder/issues/new",
                Some("docs") => "https://github.com/Perfee123/BlackBoxRecorder/tree/HEAD/docs",
                _ => "https://github.com/Perfee123/BlackBoxRecorder",
            };
            #[cfg(windows)]
            std::process::Command::new("explorer.exe")
                .arg(url)
                .spawn()?;
            Ok(Value::Null)
        }
        Home {} => Ok(
            json!({"version":env!("CARGO_PKG_VERSION"),"build":format!("{} · {} · {}",std::env::consts::OS,std::env::consts::ARCH,if cfg!(debug_assertions){"Debug"}else{"Release"}),"projects":desktop::projects(db).await?,"sessions":desktop::sessions(db).await?,"protected":storage::protected(db).await?,"directory":db.dir}),
        ),
        RegisterProject { root, exclude } => {
            ensure!(
                w.projects.lock().await.contains(&root)
                    || desktop::projects(db)
                        .await?
                        .contains(&root.to_string_lossy().into_owned()),
                "Select the project folder first"
            );
            blackbox_core::files::Policy::new(exclude)?;
            desktop::register_project(db, &root).await?;
            Ok(Value::Null)
        }
        Project {} => {
            let window = app
                .get_webview_window("main")
                .context("Recorder window unavailable")?;
            let Some(picked) = app
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("Select project directory")
                .blocking_pick_folder()
            else {
                return Ok(Value::Null);
            };
            let path = picked.into_path()?;
            let root = blackbox_core::store::project_root(&path)
                .context("Select an accessible local project folder")?;
            blackbox_core::store::separate(&root, &db.dir).with_context(|| {
                format!(
                    "Choose a project outside the recording store ({}) and its parents",
                    db.dir.display()
                )
            })?;
            w.projects.lock().await.insert(root.clone());
            Ok(json!(root))
        }
        Start {
            root,
            client,
            exclude,
            recording,
        } => {
            let mut slot = w.owned.try_lock().context("Recorder is busy")?;
            ensure!(
                slot.is_none() && !w.exiting.load(Ordering::Acquire),
                "Stop the desktop recorder before starting another"
            );
            ensure!(
                exclude.len() <= 128 && client.len() <= 64 && root.is_absolute(),
                "Invalid recording settings"
            );
            ensure!(
                desktop::projects(db)
                    .await?
                    .contains(&root.to_string_lossy().into_owned())
                    && blackbox_core::store::project_root(&root)? == root,
                "Select a project folder first"
            );
            let recorder =
                Recorder::configured(db.clone(), &root, Some(&client), exclude, recording).await?;
            let id = recorder.id.clone();
            let stop = CancellationToken::new();
            *slot = Some((id.clone(), stop.clone()));
            w.active.store(true, Ordering::Release);
            crate::tray::update(&app, true);
            let _ = app.emit("sessions-changed", ());
            tokio::spawn(async move {
                let outcome = recorder.run(stop).await;
                let state = app.state::<Workspace>();
                let mut owned = state.owned.lock().await;
                owned.take();
                crate::tray::update(&app, false);
                state.active.store(false, Ordering::Release);
                if let Err(e) = outcome {
                    let _ = app.emit("recorder-error", e.to_string());
                }
                let _ = app.emit("sessions-changed", ());
                drop(owned);
            });
            Ok(json!(id))
        }
        Stop { sid } => db.stop(&sid).await,
        Summary { sid } => desktop::summary(db, &sid).await,
        Points { sid } => Ok(json!(checkpoint::list(db, &sid).await?)),
        Checkpoint { sid, snapshot } => checkpoint::create(db, &sid, snapshot, 64, 256).await,
        Preferences {
            background,
            notifications,
        } => {
            w.background.store(background, Ordering::Release);
            w.notifications.store(notifications, Ordering::Release);
            Ok(Value::Null)
        }
        Cleanup {
            sid,
            token,
            confirm,
        } => storage::cleanup_selection(db, sid.as_deref(), token.as_deref(), confirm).await,
        Usage {} => storage::usage(db).await,
        Doctor {} => db.diagnostics().await,
        Retention { days } => storage::retention(db, days).await,
        Encrypt { confirm } => storage::encrypt(db, confirm).await,
        Timeline {
            sid,
            before,
            search,
            category,
            limit,
            anchor,
            range,
            filters,
        } => Ok(json!(
            desktop::windowed_events_filtered(
                db,
                &sid,
                (before, limit, anchor),
                &search,
                &category,
                range,
                filters,
            )
            .await?
        )),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_invalid_keys_and_untyped_commands() {
        assert!(decode(Some("00".repeat(32))).is_ok());
        assert!(decode(Some("zz".repeat(32))).is_err());
        assert!(serde_json::from_value::<Request>(json!({"op":"execute","argv":[]})).is_err());
        assert!(
            serde_json::from_value::<Request>(
                json!({"op":"apply","items":[],"token":"x","parents":false})
            )
            .is_err()
        );
        assert!(serde_json::from_value::<Request>(json!({"op":"home","cmd":"git"})).is_err());
    }
}
