use crate::{
    files::{self, Policy, Scan},
    git,
    store::{self, Store, event},
};
use anyhow::{Context, Result, ensure};
use cap_std::fs::Dir;
use notify::{
    Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{ModifyKind, RenameMode},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs::File,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub struct Recorder {
    pub id: String,
    store: Store,
    root: PathBuf,
    handle: Arc<Dir>,
    policy: Policy,
    previous: Scan,
    watcher: RecommendedWatcher,
    watched: BTreeSet<PathBuf>,
    incoming: mpsc::Receiver<notify::Result<Event>>,
    _lease: File,
}
impl Recorder {
    pub async fn start(
        store: Store,
        root: &Path,
        client: Option<&str>,
        extra: Vec<String>,
    ) -> Result<Self> {
        let root = store::project_root(root)?;
        store::separate(&root, &store.dir)?;
        ensure!(
            client.is_none_or(|c| c.len() <= 256),
            "client name exceeds 256 bytes"
        );
        let policy = Policy::new(extra.clone())?;
        let handle = Arc::new(files::anchor(&root)?);
        let baseline = git::inspect(&root, &policy)
            .await
            .unwrap_or_else(|e| json!({"available":false,"reason":e.to_string()}));
        let previous = read_tree(handle.clone(), policy.clone()).await?;
        let (tx, incoming) = mpsc::channel(1024);
        let watcher = notify::recommended_watcher(move |evt: notify::Result<Event>| {
            if !matches!(&evt,Ok(e) if matches!(e.kind,EventKind::Access(_))) {
                let _ = tx.try_send(evt);
            }
        })?;
        let id = store::id();
        let lease = store.acquire_lease(&id)?;
        let mut rec = Self {
            id,
            store,
            root,
            handle,
            policy,
            previous,
            watcher,
            watched: BTreeSet::new(),
            incoming,
            _lease: lease,
        };
        let dirs = rec.previous.dirs.clone();
        files::check_anchor(&rec.root, &rec.handle)?;
        rec.update_watches(&dirs);
        let mut tx = rec.store.db.begin().await?;
        let project_id:i64=sqlx::query_scalar("INSERT INTO projects(root) VALUES(?) ON CONFLICT(root) DO UPDATE SET root=excluded.root RETURNING id")
            .bind(rec.root.to_str().context("project path must be UTF-8")?).fetch_one(&mut *tx).await?;
        sqlx::query("INSERT INTO sessions(id,project_id,client,started_ms,status,exclusions,git_baseline,root_identity) VALUES(?,?,?,?,'running',?,?,?)")
            .bind(&rec.id).bind(project_id).bind(client).bind(store::now()).bind(serde_json::to_string(&extra)?).bind(baseline.to_string()).bind(files::identity(&rec.handle)?).execute(&mut *tx).await?;
        event(
            &mut tx,
            &rec.id,
            "recorder",
            "session.started",
            None,
            json!({"baseline_files":rec.previous.files.len(),"client":client}),
        )
        .await?;
        for (path, reason) in &rec.previous.issues {
            event(
                &mut tx,
                &rec.id,
                "filesystem",
                "file.unavailable",
                None,
                json!({"path":path,"reason":reason}),
            )
            .await?;
        }
        tx.commit().await?;
        Ok(rec)
    }
    fn update_watches(&mut self, dirs: &BTreeSet<PathBuf>) {
        for dir in self.watched.difference(dirs).cloned().collect::<Vec<_>>() {
            let _ = self.watcher.unwatch(&self.root.join(&dir));
            self.watched.remove(&dir);
        }
        for dir in dirs.difference(&self.watched).cloned().collect::<Vec<_>>() {
            let path = self.root.join(&dir);
            if dunce::canonicalize(&path).ok().as_ref() == Some(&path)
                && self
                    .watcher
                    .watch(&path, RecursiveMode::NonRecursive)
                    .is_ok()
            {
                self.watched.insert(dir);
            } else {
                tracing::debug!(
                    "Directory notifications unavailable; periodic reconciliation is active"
                );
            }
        }
    }
    pub async fn run(mut self, stop: CancellationToken) -> Result<()> {
        let result = async {
            self.observe(stop).await?;
            // A changed ref does not identify the actor or the Git command.
            let session = self.store.session(&self.id).await?;
            let baseline = &session["git_baseline"];
            if baseline["available"] == true {
                files::check_anchor(&self.root, &self.handle)?;
                let latest = git::refs(&self.root).await;
                files::check_anchor(&self.root, &self.handle)?;
                let detail = match latest {
                    Ok((head, branch)) => json!({"available":true,
                        "head_changed":baseline["head"]!=json!(head),
                        "branch_changed":baseline["branch"]!=json!(branch)}),
                    Err(_) => json!({"available":false}),
                };
                self.store
                    .record(&self.id, "git", "git.final_refs", None, detail)
                    .await?;
            }
            Ok::<(), anyhow::Error>(())
        }
        .await;
        self.store
            .end(
                &self.id,
                if result.is_ok() {
                    "stopped"
                } else {
                    "interrupted"
                },
            )
            .await?;
        result
    }
    async fn observe(&mut self, stop: CancellationToken) -> Result<()> {
        let mut last = Instant::now();
        let mut dirty = true;
        let mut renames = vec![];
        let mut from = None;
        let mut tick = tokio::time::interval(Duration::from_millis(200));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _=stop.cancelled()=>{self.reconcile(&renames).await?;return Ok(())},
                _=tick.tick()=>{
                    let state:String=sqlx::query_scalar("SELECT status FROM sessions WHERE id=?").bind(&self.id).fetch_one(&self.store.db).await?;
                    // Full rescans hash every byte. Keep the short fallback for
                    // missed watches, and use notifications between large-tree audits.
                    let healthy=self.watched.len()==self.previous.dirs.len();
                    let interval=if healthy && self.previous.files.len()>=1000 {15} else {3};
                    if dirty || last.elapsed()>=Duration::from_secs(interval) || state!="running" {
                        self.reconcile(&renames).await?;
                        dirty=false;
                        renames.clear();
                        last=Instant::now();
                    }
                    if state!="running" {return Ok(())}
                }
                Some(evt)=self.incoming.recv()=>{
                    dirty=true;
                    if let Ok(e)=evt && renames.len()<1024 {
                        let relative=|p:&Path|p.strip_prefix(&self.root).ok().map(|p|p.to_string_lossy().replace('\\',"/"));
                        let pending=from.take();
                        match (e.kind,e.paths.as_slice()) {
                            (EventKind::Modify(ModifyKind::Name(RenameMode::Both)),[a,b])=>{
                                if let (Some(a),Some(b))=(relative(a),relative(b)){renames.push((a,b,false));}
                            }
                            (EventKind::Modify(ModifyKind::Name(RenameMode::From)),[a])=>from=relative(a),
                            (EventKind::Modify(ModifyKind::Name(RenameMode::To)),[b])=>{
                                if let (Some(a),Some(b))=(pending,relative(b)){renames.push((a,b,true));}
                            }
                            _=>{}
                        }
                    } else { from=None; }
                }
            }
        }
    }
    async fn reconcile(&mut self, renames: &[(String, String, bool)]) -> Result<()> {
        files::check_anchor(&self.root, &self.handle)?;
        let mut next = read_tree(self.handle.clone(), self.policy.clone()).await?;
        files::check_anchor(&self.root, &self.handle)?;
        self.update_watches(&next.dirs);
        let mut tx = self.store.db.begin().await?;
        let mut paired = BTreeSet::new();
        for (a, b, inferred) in renames {
            if !paired.contains(a)
                && !paired.contains(b)
                && self.previous.files.contains_key(a)
                && !next.files.contains_key(a)
                && !self.previous.files.contains_key(b)
                && next.files.contains_key(b)
                && (!inferred
                    || (self.previous.files[a].identity.1 != 0
                        && self.previous.files[a].identity == next.files[b].identity))
            {
                event(&mut tx,&self.id,"filesystem","file.renamed",None,json!({"from":a,"path":b,"evidence":if *inferred {"native_from_to_and_file_identity"} else {"native_pair"},"inferred":inferred,"before":self.previous.files[a],"after":next.files[b]})).await?;
                paired.extend([a.clone(), b.clone()]);
            }
        }
        for (path, reason) in &next.issues {
            if self.previous.issues.get(path) != Some(reason) {
                event(
                    &mut tx,
                    &self.id,
                    "filesystem",
                    "file.unavailable",
                    None,
                    json!({"path":path,"reason":reason}),
                )
                .await?;
            }
        }
        for (path, before) in &self.previous.files {
            if paired.contains(path) {
                continue;
            }
            if !next.files.contains_key(path) && next.uncertain(path) {
                next.files.insert(path.clone(), before.clone());
                continue;
            }
            let after = next.files.get(path);
            if after != Some(before) {
                event(
                    &mut tx,
                    &self.id,
                    "filesystem",
                    if after.is_some() {
                        "file.modified"
                    } else {
                        "file.deleted"
                    },
                    None,
                    json!({"path":path,"before":before,"after":after}),
                )
                .await?;
            }
        }
        for (path, after) in &next.files {
            if !paired.contains(path) && !self.previous.files.contains_key(path) {
                event(
                    &mut tx,
                    &self.id,
                    "filesystem",
                    if self.previous.uncertain(path) {
                        "file.observed"
                    } else {
                        "file.created"
                    },
                    None,
                    json!({"path":path,"after":after}),
                )
                .await?;
            }
        }
        tx.commit().await?;
        self.previous = next;
        Ok(())
    }
}
async fn read_tree(handle: Arc<Dir>, policy: Policy) -> Result<Scan> {
    tokio::task::spawn_blocking(move || files::scan(&handle, &policy, None)).await?
}
pub(crate) async fn project(store: &Store, sid: &str) -> Result<(PathBuf, Policy, Dir)> {
    let row = store.session(sid).await?;
    let root = PathBuf::from(row["root"].as_str().context("missing project root")?);
    let directory = files::anchor(&root)
        .context("Original project folder unavailable. Reconnect it before accessing live files")?;
    if let Some(saved) = row["root_identity"].as_str() {
        ensure!(
            files::identity(&directory)? == saved,
            "the selected project directory has been replaced"
        );
    }
    Ok((
        root,
        Policy::new(serde_json::from_value(row["exclusions"].clone())?)?,
        directory,
    ))
}
pub async fn inspect_live(store: &Store, sid: &str) -> Result<Value> {
    let mut session = store.session(sid).await?;
    let (root, policy, directory) = project(store, sid).await?;
    let live = git::inspect(&root, &policy).await?;
    files::check_anchor(&root, &directory)?;
    if let (Some(before), Some(after)) = (
        session["git_baseline"]["changes"].as_array(),
        live["changes"].as_array(),
    ) {
        session["git_status_delta"] = json!({"removed_states":before.iter().filter(|v|!after.contains(v)).collect::<Vec<_>>(),
            "added_states":after.iter().filter(|v|!before.contains(v)).collect::<Vec<_>>()});
    }
    session["git_current"] = live;
    Ok(session)
}
