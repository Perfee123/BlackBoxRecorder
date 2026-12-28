//! On-demand analysis in event order. Only explicit contract evaluation appends findings.
use crate::{
    checkpoint,
    contract::{Contract, dependency},
    registry,
    store::{self, Store},
    verify,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

fn command_key(cmd: &Value) -> Option<String> {
    if let Some(hash) = cmd["argv_hash"].as_str() {
        return Some(hash.into());
    }
    // Schema 1/2 only disclosed argv on opt-in. Never equate two unknown arg lists.
    let mut argv = vec![cmd["program"].as_str()?.to_owned()];
    if cmd["argument_count"] != 0 {
        argv.extend(serde_json::from_value::<Vec<String>>(cmd["arguments"].clone()).ok()?);
    }
    Some(verify::fingerprint(&argv))
}

#[derive(Default)]
struct Loops {
    runs: BTreeMap<(&'static str, String), VecDeque<(i64, i64)>>,
    edits: BTreeMap<String, VecDeque<(i64, i64)>>,
    alerts: Vec<Value>,
    last_alert: BTreeMap<(&'static str, String), i64>,
    seen_hashes: BTreeSet<(String, String)>,
}
impl Loops {
    fn reset(&mut self, keep_edits: bool) {
        self.runs.clear();
        if !keep_edits {
            self.edits.clear();
            self.seen_hashes.clear();
        }
    }
    fn hit(&mut self, c: &Contract, e: &Value, kind: &'static str, key: String) {
        let limit = if kind == "tool_volume" {
            c.tool_limit
        } else {
            c.repeats
        };
        let id = e["id"].as_i64().unwrap();
        let at = e["at_ms"].as_i64().unwrap();
        let alert_key = (kind, key.clone());
        let run = if matches!(kind, "repeated_edits" | "oscillation") {
            self.edits.entry(format!("{kind}:{key}")).or_default()
        } else {
            self.runs.entry((kind, key)).or_default()
        };
        while run
            .front()
            .is_some_and(|&(t, _)| at < t || at.saturating_sub(t) > c.window_seconds * 1000)
        {
            run.pop_front();
        }
        run.push_back((at, id));
        if run.len() == limit {
            if self
                .last_alert
                .get(&alert_key)
                .is_some_and(|last| at.saturating_sub(*last) < c.cooldown_seconds * 1000)
            {
                run.clear();
                return;
            }
            self.last_alert.insert(alert_key, at);
            let (confidence, why) = match kind {
                "oscillation" => (
                    "high",
                    "Previously seen content returned repeatedly on the same path",
                ),
                "repeated_edits" => (
                    "low",
                    "Repeated edits to one path without a passing check. Review for legitimate iteration",
                ),
                "failed_verification" => (
                    "high",
                    "Comparable verification attempts failed without an observed edit or pass",
                ),
                "failed_command" => (
                    "medium",
                    "The client reported the same failed command repeatedly",
                ),
                "repeated_error" => ("high", "The verification error signature repeated"),
                "dependency_install" => (
                    "medium",
                    "Repeated dependency installation command without measured progress",
                ),
                "identical_mcp" => (
                    "medium",
                    "Same connection, tool and argument fingerprint repeated without measured progress",
                ),
                "tool_volume" => (
                    "low",
                    "Tool count crossed the configured limit without measured progress",
                ),
                _ => (
                    "medium",
                    "Multiple failures without an observed file change or passing check",
                ),
            };
            self.alerts.push(json!({"kind":kind,"severity":c.loop_severity,"confidence":confidence,"explanation":why,"threshold":limit,"window_seconds":c.window_seconds,
                "events":run.iter().map(|(_,i)|i).collect::<Vec<_>>(),"at_ms":at}));
            run.clear();
        }
    }
}

#[derive(Default)]
struct Analysis {
    touched: BTreeSet<String>,
    files: Vec<Value>,
    violations: Vec<Value>,
    signals: Vec<Value>,
    loops: Loops,
    change: Option<i64>,
    checkpoint: Option<String>,
    starts: BTreeMap<String, Value>,
    git_refs: Value,
    runs: BTreeMap<String, Vec<Value>>,
    errors: Vec<Value>,
    agent: Vec<Value>,
    history: Vec<Value>,
    decisions: Vec<Value>,
    hooks: BTreeMap<String, Vec<(i64, i64, String)>>,
}
impl Analysis {
    fn violation(&mut self, code: &str, message: &str, evidence: Value) {
        self.violations.push(
            json!({"code":code,"severity":"error","explanation":message,"evidence":evidence}),
        );
    }
    fn file(&mut self, c: &Contract, e: &Value, path: &str, kind: &str) {
        let id = e["id"].as_i64().unwrap();
        let evidence = json!({"event":id,"source":e["source"],"attribution":"unknown","path":path,"change":kind,"at_ms":e["at_ms"]});
        self.files.push(evidence.clone());
        self.change = Some(self.change.unwrap_or(0).max(id));
        let m = &e["metadata"];
        if let Some(before) = m["before"]["hash"].as_str() {
            self.loops.seen_hashes.insert((path.into(), before.into()));
        }
        let repeated = m["after"]["hash"]
            .as_str()
            .is_some_and(|after| !self.loops.seen_hashes.insert((path.into(), after.into())));
        if repeated {
            self.loops.hit(c, e, "oscillation", path.into());
        } else {
            self.loops.reset(true);
        }
        if kind == "modified" {
            self.loops.hit(c, e, "repeated_edits", path.into());
        }
        if self.touched.insert(path.into()) && c.max_files == Some(self.touched.len() - 1) {
            self.violation(
                "max_files",
                "Unique paths exceed the contract limit",
                json!({"limit":c.max_files,"first_excess":evidence}),
            );
        }
        if dependency(path) {
            self.signals
                .push(json!({"kind":"dependency_change","evidence":evidence}));
        }
        for (code, why) in c.rules(path, kind) {
            if code == "protected" {
                self.signals
                    .push(json!({"kind":"protected_change","evidence":evidence}));
            }
            self.violation(code, why, evidence.clone());
        }
    }
    fn observe(&mut self, c: &Contract, e: &Value) {
        let kind = e["kind"].as_str().unwrap_or("");
        let source = e["source"].as_str().unwrap_or("");
        let m = &e["metadata"];
        let id = e["id"].as_i64().unwrap();
        let request = e["request_id"].as_str().unwrap_or("");
        if source == "git" && kind == "git.final_refs" {
            self.git_refs = m.clone();
            if !c.allow_git_ref_change && (m["head_changed"] == true || m["branch_changed"] == true)
            {
                self.violation(
                    "git_refs",
                    "Final HEAD or branch differs from the session baseline",
                    json!({"event":id,"refs":m}),
                );
            }
        }
        if source == "guardian" && kind == "guardian.violation" {
            self.history
                .push(json!({"event":id,"recorded_ms":e["at_ms"],"finding":m}));
            return;
        }
        if source == "filesystem"
            && let Some(path) = m["path"].as_str()
        {
            match kind {
                "file.created" => self.file(c, e, path, "created"),
                "file.modified" => self.file(c, e, path, "modified"),
                "file.deleted" => self.file(c, e, path, "deleted"),
                "file.renamed" => {
                    if let Some(old) = m["from"].as_str() {
                        self.file(c, e, old, "deleted")
                    }
                    self.file(c, e, path, "created")
                }
                _ => (),
            }
        }
        if source == "checkpoint" && kind == "checkpoint.created" {
            self.checkpoint = m["id"].as_str().map(str::to_owned)
        }
        let reported = source.ends_with("_reported");
        let failed =
            m["exit_code"].as_i64().is_some_and(|code| code != 0) || m["status"] == "failed";
        let mut error = matches!(
            kind,
            "mcp.tool_failed"
                | "mcp.connection_failed"
                | "mcp.request_timed_out"
                | "client.error"
                | "client.turn_failed"
                | "file.unavailable"
                | "verification.outcome_unknown"
                | "mcp.outcome_unknown"
        );
        if kind == "guardian.decision" || kind == "mcp.denied" {
            self.decisions
                .push(json!({"event":id,"at_ms":e["at_ms"],"kind":kind,"detail":m}));
        }
        if reported {
            if m["native_hook"] == true
                && m["phase"] == "completed"
                && m["status"] == "reported"
                && matches!(
                    m["tool"].as_str(),
                    Some(
                        "write_file"
                            | "edit_file"
                            | "write_code"
                            | "delete_file"
                            | "Write"
                            | "Edit"
                            | "MultiEdit"
                            | "replace_file_content"
                            | "multi_replace_file_content"
                    )
                )
                && let Some(key) = m["path_key"].as_str()
            {
                self.hooks.entry(key.into()).or_default().push((
                    e["at_ms"].as_i64().unwrap(),
                    id,
                    source.to_owned(),
                ));
            }
            if m["dependency_install"] == true
                && !matches!(m["phase"].as_str(), Some("started" | "item.started"))
            {
                self.loops.hit(
                    c,
                    e,
                    "dependency_install",
                    format!("{source}/{}", m["command_hash"]),
                );
            }
            self.agent.push(
                json!({"event":id,"source":source,"kind":kind,"at_ms":e["at_ms"],"metadata":m}),
            );
            error |= failed;
            if failed
                && kind == "client.command"
                && let Some(hash) = m["command_hash"].as_str()
            {
                self.loops
                    .hit(c, e, "failed_command", format!("{source}/{hash}"));
            }
            if matches!(kind, "client.tool" | "client.mcp") && m["phase"] != "started" {
                self.loops.hit(c, e, "tool_volume", source.into());
            }
        }
        if source == "mcp_gateway" && kind == "mcp.tool_called" {
            self.loops.hit(c, e, "tool_volume", "gateway".into());
            if let Some(hash) = m["arguments_hash"].as_str() {
                self.loops.hit(
                    c,
                    e,
                    "identical_mcp",
                    format!("{}/{}/{}/{}", m["gateway"], m["server"], m["tool"], hash),
                );
            }
        }
        if source == "verification" && kind == "verification.started" {
            let cmd = &m["command"];
            self.starts.insert(
                request.into(),
                json!({"event":id,"start_event":id,"id":request,
                "command":cmd,"status":"running","at_ms":e["at_ms"]}),
            );
            if let Some(op) = cmd["git_operation"].as_str()
                && c.forbidden_git.iter().any(|x| x == op)
            {
                self.violation(
                    "git_operation",
                    "Restricted Git subcommand submitted to verify",
                    json!({"event":id,"operation":op}),
                );
            }
        }
        if reported
            && m["phase"] != "started"
            && m["phase"] != "item.started"
            && let Some(op) = m["git_operation"].as_str()
            && c.forbidden_git.iter().any(|x| x == op)
        {
            self.violation(
                "git_reported",
                "Client reported a restricted Git command",
                json!({"event":id,"operation":op,"source":source}),
            );
        }
        if source == "verification" && kind == "verification.finished" {
            let key = command_key(&m["command"]);
            let start = self
                .starts
                .remove(request)
                .and_then(|v| v["event"].as_i64());
            let run = json!({"error_signature":m["error_signature"],"cwd":m["cwd"],"event":id,"start_event":start,"id":request,"command":m["command"],"status":m["status"],"exit_code":m["exit_code"],"at_ms":e["at_ms"],"checkpoint":self.checkpoint,"preceding_change":self.change});
            let runs = self
                .runs
                .entry(key.clone().unwrap_or_else(|| format!("unknown-{id}")))
                .or_default();
            if m["status"] == "passed" {
                self.loops.reset(false);
            } else if m["status"] != "cancelled" {
                error = true;
                if let Some(key) = key {
                    let group = format!("{key}/{}/{}", m["cwd"], m["command"]["context_hash"]);
                    self.loops.hit(c, e, "failed_verification", group.clone());
                    if let Some(signature) = m["error_signature"].as_str() {
                        self.loops
                            .hit(c, e, "repeated_error", format!("{group}/{signature}"));
                    }
                    if m["status"] == "failed"
                        && m["cwd"].is_string()
                        && m["command"]["context_hash"].is_string()
                        && let Some(prev) = runs
                            .iter()
                            .rev()
                            .find(|r| {
                                r["cwd"] == m["cwd"]
                                    && r["command"]["context_hash"] == m["command"]["context_hash"]
                            })
                            .filter(|r| {
                                r["status"] == "passed"
                                    && start.is_some_and(|i| r["event"].as_i64().unwrap() < i)
                            })
                    {
                        let since = prev["event"].as_i64().unwrap();
                        let mut suggestions = vec![];
                        for f in self
                            .files
                            .iter()
                            .rev()
                            .take_while(|f| f["event"].as_i64().unwrap() > since)
                            .take(128)
                        {
                            if f["event"].as_i64().unwrap() >= start.unwrap_or(0) {
                                continue;
                            }
                            let path = f["path"].as_str().unwrap();
                            let sensitive = dependency(path)
                                || c.rules(path, "modified").iter().any(|r| r.0 == "protected");
                            suggestions.push(json!({"event":f["event"],"path":path,"priority":if sensitive{1}else{2},
                                "why":if sensitive{"Review dependency or protected change between comparable runs"}else{"Review recent change before failed run"}}));
                        }
                        suggestions.sort_by_key(|v| v["priority"].as_i64());
                        suggestions.truncate(8);
                        self.signals.push(json!({"kind":"pass_to_fail","passing_event":prev["event"],"failing_event":id,"preceding_change":self.change,"checkpoint":self.checkpoint,
                            "baseline_checkpoint":prev["checkpoint"],"error_signature":m["error_signature"],"investigate":suggestions}));
                    }
                }
            }
            runs.push(run);
        }
        if source == "recorder"
            && kind == "verification.outcome_unknown"
            && let Some(mut run) = self.starts.remove(request)
        {
            run["event"] = json!(id);
            run["status"] = json!("outcome_unknown");
            let key = command_key(&run["command"]).unwrap_or_else(|| format!("unknown-{id}"));
            self.runs.entry(key).or_default().push(run);
        }
        if error {
            self.errors.push(json!({"event":id,"source":source,"kind":kind,"status":m["status"],"at_ms":e["at_ms"],"preceding_change":self.change,"checkpoint":self.checkpoint}));
            if let Some(change) = self.change
                && kind != "file.unavailable"
            {
                self.signals.push(json!({"kind":"error_after_change","change":change,"error":id,"checkpoint":self.checkpoint}));
            }
            if kind != "file.unavailable" {
                self.loops
                    .hit(c, e, "failures_without_progress", source.into());
            }
        }
    }
    fn required(&mut self, c: &Contract) -> Vec<Value> {
        let mut checks = vec![];
        for (index, argv) in c.required.iter().enumerate() {
            let key = verify::fingerprint(argv);
            let runs = self.runs.get(&key);
            let last = runs.and_then(|r| r.last());
            let state = match last {
                None => "missing",
                Some(r) if r["status"] != "passed" => "not_passed",
                Some(r)
                    if self
                        .change
                        .is_some_and(|i| r["start_event"].as_i64().is_none_or(|n| n <= i)) =>
                {
                    "stale"
                }
                _ => "passed",
            };
            let check = json!({"index":index,"argv_hash":key,"state":state,"baseline":runs.and_then(|r|r.first()).map(|r|&r["event"]),
                "latest":last.map(|r|&r["event"]),"last_change":self.change});
            if state != "passed" {
                self.violation(
                    "required_verification",
                    "Need an independent pass started after the last observed change",
                    check.clone(),
                );
            }
            checks.push(check);
        }
        checks
    }
}

pub async fn report(store: &Store, sid: &str, contract: &Contract, persist: bool) -> Result<Value> {
    contract.validate()?;
    let policy_hash = blake3::hash(&serde_json::to_vec(contract)?)
        .to_hex()
        .to_string();
    let mut a = Analysis::default();
    let mut tx = store.db.begin().await?;
    let (status, started_ms, ended_ms): (String, i64, Option<i64>) =
        sqlx::query_as("SELECT status,started_ms,ended_ms FROM sessions WHERE id=?")
            .bind(sid)
            .fetch_optional(&mut *tx)
            .await?
            .context("unknown session ID")?;
    let at = store::now();
    let mcp = registry::stats_on(&mut tx, sid).await?;
    let (count,size):(i64,i64)=sqlx::query_as("SELECT count(*),coalesce(sum(length(CAST(metadata AS BLOB))),0) FROM events WHERE session_id=?")
        .bind(sid).fetch_one(&mut *tx).await?;
    ensure!(
        count <= 50000 && size <= 32 * 1024 * 1024,
        "report exceeds 50,000 events or 32 MiB metadata. Inspect paged events instead"
    );
    let mut cursor = 0;
    let mut points = vec![];
    loop {
        let rows=sqlx::query_scalar::<_,String>("SELECT json_object('id',id,'at_ms',at_ms,'source',source,'kind',kind,'request_id',correlation,'metadata',json(metadata)) FROM events WHERE session_id=? AND id>? ORDER BY id LIMIT 256")
            .bind(sid).bind(cursor).fetch_all(&mut *tx).await?;
        if rows.is_empty() {
            break;
        }
        for row in rows {
            let e: Value = serde_json::from_str(&row)?;
            cursor = e["id"].as_i64().unwrap();
            if e["kind"] == "checkpoint.created"
                && e["source"] == "checkpoint"
                && e["metadata"]["id"].is_string()
            {
                points.push(json!({"event":cursor,"at_ms":e["at_ms"],"id":e["metadata"]["id"],"snapshot":e["metadata"]["snapshot"]}));
            }
            a.observe(contract, &e);
        }
    }
    tx.commit().await?;
    for (request, run) in std::mem::take(&mut a.starts) {
        let key = command_key(&run["command"]).unwrap_or_else(|| format!("unknown-{request}"));
        a.runs.entry(key).or_default().push(run);
    }
    let diff = if points.len() > 1 {
        checkpoint::diff(
            store,
            points[0]["id"].as_str().unwrap(),
            points.last().unwrap()["id"].as_str().unwrap(),
        )
        .await?
    } else {
        Value::Null
    };
    // A snapshot can catch a change between filesystem scans. Count each path
    // once here and never infer a deletion from an unavailable observation.
    if let (Some(changes), Some(point)) = (diff.as_array(), points.last()) {
        for item in changes {
            let kind = match item["kind"].as_str() {
                Some("added") => "created",
                Some("modified") => "modified",
                Some("deleted") => "deleted",
                _ => continue,
            };
            if let Some(path) = item["path"].as_str()
                && !a.touched.contains(path)
            {
                a.file(
                    contract,
                    &json!({"id":point["event"],"at_ms":point["at_ms"],"source":"checkpoint"}),
                    path,
                    kind,
                );
            }
        }
    }
    for file in &mut a.files {
        let key = crate::contract::path_key(file["path"].as_str().unwrap());
        if let Some(hooks) = a.hooks.get(&key) {
            let t = file["at_ms"].as_i64().unwrap();
            let i = hooks.partition_point(|h| h.0 < t.saturating_sub(10000));
            if let Some((at, id, source)) = hooks.get(i)
                && at.abs_diff(t) <= 10000
            {
                file["attribution"] = json!("correlated");
                file["matching_hook"] = json!({"event":id,"source":source,"basis":"same path and within 10 seconds, writer unknown"});
            }
        }
    }
    // Bound the extra checkpoint reads on histories with many regressions.
    for signal in a
        .signals
        .iter_mut()
        .rev()
        .filter(|s| s["kind"] == "pass_to_fail")
        .take(4)
    {
        if let (Some(from), Some(to)) = (
            signal["baseline_checkpoint"].as_str(),
            signal["checkpoint"].as_str(),
        ) && from != to
        {
            let differences = checkpoint::diff(store, from, to).await?;
            if let Some(changes) = differences.as_array() {
                signal["checkpoint_changes"] =
                    json!({"count":changes.len(),"sample":&changes[..changes.len().min(32)]});
            }
        }
    }
    let checks = a.required(contract);
    let duration = ended_ms.unwrap_or(at).saturating_sub(started_ms).max(0);
    ensure!(
        a.violations.len() <= 10000,
        "too many violations for a single evaluation"
    );
    let mut recorded = 0;
    if persist {
        let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
        for v in &a.violations {
            let data = json!({"contract_hash":policy_hash,"violation":v});
            let key = blake3::hash(data.to_string().as_bytes())
                .to_hex()
                .to_string();
            let exists:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM events WHERE session_id=? AND source='guardian' AND kind='guardian.violation' AND correlation=?)")
                .bind(sid).bind(&key).fetch_one(&mut *tx).await?;
            if !exists {
                store::event(
                    &mut tx,
                    sid,
                    "guardian",
                    "guardian.violation",
                    Some(&key),
                    data,
                )
                .await?;
                recorded += 1;
            }
        }
        tx.commit().await?;
    }
    let comparisons: Vec<_> = a
        .runs
        .values()
        .flat_map(|runs| {
            let mut groups = BTreeMap::new();
            for run in runs {
                let context = (&run["cwd"], &run["command"]["context_hash"]);
                let key = if context.0.is_string() && context.1.is_string() {
                    json!(context)
                } else {
                    json!(run["event"])
                };
                groups
                    .entry(key.to_string())
                    .or_insert_with(Vec::new)
                    .push(run);
            }
            groups.into_values()
        })
        .map(|runs| {
            json!({
                "first":runs.first().map(|r|&r["status"]),
                "last":runs.last().map(|r|&r["status"]),
                "runs":runs
            })
        })
        .collect();
    Ok(
        json!({"session_id":sid,"status":status,"started_ms":started_ms,"ended_ms":ended_ms,"duration_ms":duration,
        "as_of_ms":at,"through_event":cursor,"mode":"detection_only","contract_hash":policy_hash,"required":checks,
        "violations":a.violations,"newly_recorded":recorded,"prior_violations":a.history,
        "decisions":a.decisions,"signals":a.signals,"possible_loops":a.loops.alerts,"files":a.files,"distinct_paths":a.touched.len(),
        "independent_verification":comparisons,"agent_reported":a.agent,"errors":a.errors,"mcp":mcp,
        "git_final_refs":a.git_refs,"checkpoints":points,"first_to_last":diff}),
    )
}
