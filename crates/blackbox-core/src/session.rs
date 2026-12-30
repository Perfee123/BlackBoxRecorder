use crate::{
    checkpoint::RecordingOptions,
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
    options: RecordingOptions,
    git_state: Value,
    overflow: Arc<std::sync::atomic::AtomicBool>,
    _lease: File,
}
impl Recorder {
    pub async fn start(
        store: Store,
        root: &Path,
        client: Option<&str>,
        extra: Vec<String>,
    ) -> Result<Self> {
        Self::configured(store, root, client, extra, RecordingOptions::default()).await
    }
    pub async fn configured(
        store: Store,
        root: &Path,
        client: Option<&str>,
        extra: Vec<String>,
        options: RecordingOptions,
    ) -> Result<Self> {
        options.validate()?;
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
        let (tx, incoming) = mpsc::channel(16384);
        let overflow = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let dropped = overflow.clone();
        let watcher = notify::recommended_watcher(move |evt: notify::Result<Event>| {
            if !matches!(&evt,Ok(e) if matches!(e.kind,EventKind::Access(_))) {
                if tx.try_send(evt).is_err() {
                    dropped.store(true, std::sync::atomic::Ordering::Release);
                }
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
            git_state: baseline.clone(),
            options,
            overflow,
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
            json!({"baseline_files":rec.previous.files.len(),"client":client,"recording":rec.options}),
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
        rec.options.trigger(&rec.store, &rec.id, "start").await?;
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
            self.options.trigger(&self.store, &self.id, "end").await?;
            self.observe_git().await?;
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
    async fn observe_git(&mut self) -> Result<()> {
        if self.git_state["available"] != true {
            return Ok(());
        }
        files::check_anchor(&self.root, &self.handle)?;
        let Ok(next) = git::inspect(&self.root, &self.policy).await else {
            return Ok(());
        };
        files::check_anchor(&self.root, &self.handle)?;
        if next["available"] != true {
            return Ok(());
        }
        for (key, kind) in [
            ("head", "git.head_changed"),
            ("branch", "git.branch_changed"),
        ] {
            if next[key] != self.git_state[key] {
                self.store
                    .record(
                        &self.id,
                        "git",
                        kind,
                        None,
                        json!({"previous":self.git_state[key],"current":next[key]}),
                    )
                    .await?;
            }
        }
        if next["changes"] != self.git_state["changes"] {
            let changes = next["changes"].as_array().unwrap();
            let sample: Vec<_> = changes
                .iter()
                .take(40)
                .filter(|v| v.to_string().len() <= 1024)
                .collect();
            self.store
                .record(
                    &self.id,
                    "git",
                    "git.worktree_changed",
                    None,
                    json!({"entries":changes.len(),"changes":sample}),
                )
                .await?;
        }
        self.git_state = next;
        Ok(())
    }
    async fn observe(&mut self, stop: CancellationToken) -> Result<()> {
        let mut last = Instant::now();
        let mut last_git = last;
        let mut point = last;
        let mut tick = tokio::time::interval(Duration::from_millis(150));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut initial = true;
        loop {
            tokio::select! {_=stop.cancelled()=>{},_=tick.tick()=>{}}
            let running: bool =
                sqlx::query_scalar("SELECT status='running' FROM sessions WHERE id=?")
                    .bind(&self.id)
                    .fetch_one(&self.store.db)
                    .await?;
            let ending = !running || stop.is_cancelled();
            let interval = if self.watched.len() == self.previous.dirs.len()
                && self.previous.files.len() >= 1000
            {
                15
            } else {
                3
            };
            if initial
                || ending
                || !self.incoming.is_empty()
                || last.elapsed() >= Duration::from_secs(interval)
            {
                self.reconcile().await?;
                last = Instant::now();
                initial = false;
            }
            if ending {
                return Ok(());
            }
            if self.options.interval_seconds > 0
                && point.elapsed().as_secs() >= self.options.interval_seconds
            {
                self.options
                    .trigger(&self.store, &self.id, "interval")
                    .await?;
                point = Instant::now();
            }
            if last_git.elapsed().as_secs() >= 5 {
                self.observe_git().await?;
                last_git = Instant::now();
            }
        }
    }
    async fn reconcile(&mut self) -> Result<()> {
        let mut renames = vec![];
        let mut pending = None;
        let mut edges = vec![];
        let mut writes = std::collections::BTreeMap::<String, u64>::new();
        let mut gap = self
            .overflow
            .swap(false, std::sync::atomic::Ordering::AcqRel);
        let relative = |p: &Path| {
            let name = p
                .strip_prefix(&self.root)
                .ok()?
                .to_str()?
                .replace('\\', "/");
            (!name.is_empty()
                && !name
                    .split('/')
                    .any(|part| part == ".." || self.policy.excluded(part)))
            .then_some(name)
        };
        for _ in 0..self.incoming.len() {
            let Ok(Ok(e)) = self.incoming.try_recv() else {
                gap = true;
                continue;
            };
            gap |= e.need_rescan();
            let from = pending.take();
            match (e.kind, e.paths.as_slice()) {
                (EventKind::Create(_), [p]) => {
                    if let Some(p) = relative(p) {
                        edges.push(("file.created", None, p))
                    }
                }
                (EventKind::Remove(_), [p]) => {
                    if let Some(p) = relative(p) {
                        edges.push(("file.deleted", None, p))
                    }
                }
                (EventKind::Modify(ModifyKind::Name(RenameMode::Both)), [a, b]) => {
                    if let (Some(a), Some(b)) = (relative(a), relative(b)) {
                        renames.push((a.clone(), b.clone(), false));
                        edges.push(("file.renamed", Some(a), b));
                    }
                }
                (EventKind::Modify(ModifyKind::Name(RenameMode::From)), [a]) => {
                    pending = relative(a)
                }
                (EventKind::Modify(ModifyKind::Name(RenameMode::To)), [b]) => {
                    if let (Some(a), Some(b)) = (from, relative(b)) {
                        renames.push((a.clone(), b.clone(), true));
                        edges.push(("file.renamed", Some(a), b));
                    }
                }
                (EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Any), [p]) => {
                    if let Some(p) = relative(p) {
                        *writes.entry(p).or_default() += 1;
                    }
                }
                _ => {}
            }
        }
        files::check_anchor(&self.root, &self.handle)?;
        let mut next = read_tree(self.handle.clone(), self.policy.clone()).await?;
        files::check_anchor(&self.root, &self.handle)?;
        self.update_watches(&next.dirs);
        let mut tx = self.store.db.begin().await?;
        let mut paired = BTreeSet::new();
        if gap {
            event(&mut tx,&self.id,"recorder","watcher.gap",None,json!({"status":"warning","message":"Notifications lost. Reconciled current file hashes."})).await?;
        }
        // Preserve complete transient lifetimes without duplicating scan-confirmed changes.
        let mut transient = BTreeSet::new();
        for (kind, from, path) in edges {
            if self.previous.files.contains_key(&path)
                || (next.files.contains_key(&path) && kind != "file.renamed")
                || next.dirs.contains(Path::new(&path))
            {
                continue;
            }
            let keep = match kind {
                "file.created" => transient.insert(path.clone()),
                "file.renamed" => {
                    from.as_ref().is_some_and(|a| transient.remove(a))
                        && transient.insert(path.clone())
                }
                _ => transient.remove(&path),
            };
            if keep {
                if next.files.contains_key(&path) {
                    paired.insert(path.clone());
                }
                event(&mut tx,&self.id,"filesystem",kind,None,json!({"path":path,"from":from,"after":next.files.get(&path),"evidence":"notification_only","inferred":from.is_some()})).await?;
            }
        }
        for (a, b, inferred) in &renames {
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
                    json!({"path":path,"before":before,"after":after,"write_notifications":writes.get(path)}),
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
                    json!({"path":path,"after":after,"write_notifications":writes.get(path)}),
                )
                .await?;
            }
        }
        tx.commit().await?;
        let changed = self.previous.files != next.files;
        self.previous = next;
        if changed && self.store.running(&self.id).await.is_ok() {
            self.options
                .trigger(&self.store, &self.id, "changes")
                .await?;
        }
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
