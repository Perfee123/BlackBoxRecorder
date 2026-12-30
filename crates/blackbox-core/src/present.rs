//! Canonical presentation projections, attribution labels, Guardian guidance,
//! Proof of Work file summaries, and Analytics insights.
//!
//! Keeping these rules in Rust gives the desktop shell and CLI consumers a single
//! source of truth for display semantics, attribution honesty, and metrics math.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// Human-readable display name for a known AI client or integration profile.
pub fn client_display_name(raw: &str) -> String {
    let key = raw.trim().to_ascii_lowercase();
    let base = key.strip_suffix("_reported").unwrap_or(&key);
    match base {
        "" | "generic" => "Generic".into(),
        "codex" | "openai" => "Codex".into(),
        "antigravity" => "Google Antigravity".into(),
        "claude" => "Claude Code".into(),
        "claude-desktop" => "Claude Desktop".into(),
        "cursor" => "Cursor".into(),
        "windsurf" => "Windsurf".into(),
        "copilot" => "GitHub Copilot".into(),
        other => capitalize(other),
    }
}

/// Honest attribution classification for an event source.
///
/// Filesystem events are never falsely assigned to a selected AI agent.
pub fn attribution_label(source: &str) -> &'static str {
    if source.ends_with("_reported") {
        "Client reported"
    } else if source == "filesystem" {
        "Filesystem observed"
    } else if source == "mcp_gateway" {
        "Gateway observed"
    } else if matches!(
        source,
        "checkpoint" | "recorder" | "session" | "recovery" | "git" | "verification" | "guardian"
    ) {
        "Recorder observed"
    } else {
        "Unattributed"
    }
}

/// Human-readable label for the source column.
pub fn source_display(source: &str) -> String {
    if source.ends_with("_reported") {
        return client_display_name(source);
    }
    match source {
        "filesystem" => "Filesystem".into(),
        "mcp_gateway" => "MCP gateway".into(),
        "verification" => "Verification".into(),
        "guardian" => "Guardian".into(),
        "git" => "Git".into(),
        "recorder" | "checkpoint" | "recovery" => "BlackBox Recorder".into(),
        other => other.replace('_', " "),
    }
}

/// Detailed explanation shown in tooltips and event detail dialogs.
pub fn source_detail(source: &str) -> &'static str {
    if source == "filesystem" {
        "Observed on disk. Writer identity is unavailable — not attributed to the selected agent."
    } else if source.ends_with("_reported") {
        "Reported by client integration. Writer identity is self-reported."
    } else if source == "mcp_gateway" {
        "Observed directly on the routed MCP transport."
    } else {
        attribution_label(source)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EventResult {
    pub label: String,
    pub tone: String,
    pub icon: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EventDisplay {
    pub title: String,
    pub resource: String,
    pub source_label: String,
    pub attribution: String,
    pub source_detail: String,
    pub result: Option<EventResult>,
    pub tone: String,
}

/// Computes the canonical UI projection for a single Flight Recorder event.
pub fn present_event(kind: &str, source: &str, metadata: &Value) -> EventDisplay {
    let title = event_title_for(kind, metadata);
    let resource = event_resource(metadata);
    let result = event_result(kind, metadata);
    let tone = event_row_tone(kind, metadata).into();
    EventDisplay {
        title,
        resource,
        source_label: source_display(source),
        attribution: attribution_label(source).into(),
        source_detail: source_detail(source).into(),
        result,
        tone,
    }
}

fn event_base_title(kind: &str) -> String {
    let words = match kind {
        "session.started" => "Recording started".to_string(),
        "session.ended" => "Recording stopped".to_string(),
        other => other.replace(['.', '_'], " "),
    };
    let capped = capitalize(&words);
    if let Some(rest) = capped.strip_prefix("Mcp ") {
        format!("MCP {rest}")
    } else {
        capped
    }
}

fn event_title_for(kind: &str, m: &Value) -> String {
    if !kind.starts_with("client.") {
        return event_base_title(kind);
    }
    let op = m.get("operation").and_then(Value::as_str);
    let verification = m.get("verification").and_then(Value::as_bool) == Some(true);
    let operation = if op == Some("task") {
        "Task".into()
    } else if let Some(op_str) = op {
        format!("File {op_str}")
    } else if kind == "client.command" && verification {
        "Test command".into()
    } else {
        event_base_title(kind.strip_prefix("client.").unwrap_or(kind))
    };
    let phase = m
        .get("phase")
        .and_then(Value::as_str)
        .map(|p| p.strip_prefix("item.").unwrap_or(p))
        .unwrap_or("");
    if phase.is_empty() {
        operation
    } else {
        format!("{operation} · {phase}")
    }
}

fn event_resource(m: &Value) -> String {
    if let (Some(from), Some(path)) = (
        m.get("from").and_then(Value::as_str),
        m.get("path").and_then(Value::as_str),
    ) {
        return format!("{from} → {path}");
    }
    if let Some(path) = m.get("path").and_then(Value::as_str) {
        return path.into();
    }
    if let Some(cmd) = m
        .get("payload")
        .and_then(|p| p.get("command"))
        .and_then(Value::as_str)
    {
        return cmd.into();
    }
    if let Some(prog) = m
        .get("command")
        .and_then(Value::as_object)
        .and_then(|c| c.get("program"))
        .and_then(Value::as_str)
    {
        return prog.into();
    }
    if let Some(trigger) = m.get("trigger").and_then(Value::as_str) {
        return trigger.replace('_', " ");
    }
    if let Some(tool) = m.get("tool").and_then(Value::as_str) {
        return match m.get("server").and_then(Value::as_str) {
            Some(server) => format!("{server} / {tool}"),
            None => tool.into(),
        };
    }
    if let Some(cmd) = m.get("command").and_then(Value::as_str) {
        return cmd.into();
    }
    if let Some(id) = m.get("id").and_then(Value::as_str) {
        return id.chars().take(8).collect();
    }
    String::new()
}

fn event_result(kind: &str, m: &Value) -> Option<EventResult> {
    if let Some(status) = m.get("status").and_then(Value::as_str) {
        if status == "passed" || status == "ok" {
            return Some(EventResult {
                label: if status == "passed" { "Passed" } else { "OK" }.into(),
                tone: "good".into(),
                icon: true,
            });
        }
        if status.contains("fail")
            || status.contains("error")
            || status.contains("timeout")
            || status.contains("denied")
        {
            return Some(EventResult {
                label: capitalize(&status.replace('_', " ")),
                tone: "bad".into(),
                icon: true,
            });
        }
        if status == "stopped" {
            return Some(EventResult {
                label: "Stopped".into(),
                tone: "neutral".into(),
                icon: false,
            });
        }
        return Some(EventResult {
            label: capitalize(status),
            tone: "neutral".into(),
            icon: false,
        });
    }
    if let Some(sev) = m.get("severity").and_then(Value::as_str) {
        if sev == "error" {
            return Some(EventResult {
                label: "Error".into(),
                tone: "bad".into(),
                icon: true,
            });
        }
        if sev == "high" || sev == "warning" {
            return Some(EventResult {
                label: if sev == "high" {
                    "High warning"
                } else {
                    "Warning"
                }
                .into(),
                tone: "amber".into(),
                icon: true,
            });
        }
        return Some(EventResult {
            label: "Info".into(),
            tone: "neutral".into(),
            icon: false,
        });
    }
    if kind == "checkpoint.created" || kind == "checkpoint.reused" {
        let has_snap = m.get("snapshot").and_then(Value::as_bool) == Some(true);
        return Some(EventResult {
            label: if has_snap { "Snapshot" } else { "Hashes only" }.into(),
            tone: if has_snap { "good" } else { "neutral" }.into(),
            icon: false,
        });
    }
    match kind {
        "session.started" => Some(EventResult {
            label: "Recorded".into(),
            tone: "neutral".into(),
            icon: false,
        }),
        "session.ended" => Some(EventResult {
            label: "Stopped".into(),
            tone: "neutral".into(),
            icon: false,
        }),
        _ => None,
    }
}

fn event_row_tone(kind: &str, m: &Value) -> &'static str {
    let status = m.get("status").and_then(Value::as_str).unwrap_or("");
    let combined = format!("{kind} {status}");
    if combined.contains("fail")
        || combined.contains("error")
        || combined.contains("deleted")
        || combined.contains("violation")
    {
        "negative"
    } else if kind == "file.created" || status == "passed" {
        "positive"
    } else if kind.starts_with("guardian.") {
        "warning"
    } else {
        ""
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FindingPresentation {
    pub title: String,
    pub group_label: String,
    pub severity_label: String,
    pub severity_tone: String,
    pub why: String,
    pub next: String,
}

/// Human-readable title, severity tone, explanation, and suggested action for a Guardian finding.
pub fn present_finding(group: &str, key: &str, severity: Option<&str>) -> FindingPresentation {
    let title = match key {
        "verification.finished" => "Verification failed".into(),
        "mcp.tool.failed" => "MCP tool failed".into(),
        "error_after_change" => "Error after a file change".into(),
        "protected" => "Protected path modified".into(),
        "deletion" => "File deletion detected".into(),
        "restricted" => "Restricted path modified".into(),
        "outside_allowed" => "Change outside allowed paths".into(),
        "" => "Finding".into(),
        other => capitalize(&other.replace(['.', '_'], " ")),
    };
    let group_label = match group {
        "violations" => "Violation".into(),
        "prior_violations" => "Prior violation".into(),
        "signals" => "Regression signal".into(),
        "possible_loops" => "Loop signal".into(),
        "errors" => "Verification error".into(),
        "decisions" => "Decision".into(),
        other => other.replace('_', " "),
    };
    let severity_tone = if severity == Some("error") || group == "errors" {
        "bad"
    } else if matches!(severity, Some("high" | "warning")) || group == "violations" {
        "amber"
    } else {
        "neutral"
    };
    let severity_label = match severity {
        Some(s) if !s.is_empty() => capitalize(s),
        _ if group == "errors" => "Error".into(),
        _ => "Info".into(),
    };
    let (why, next) = match (group, key) {
        (_, "verification.finished") => (
            "A recorded verification check exited with a failure, timeout, or spawn error.",
            "Inspect the command output below and compare file changes before re-running the check.",
        ),
        (_, "error_after_change") => (
            "A failure followed recent file modifications inside this session.",
            "Compare the related edits and re-run the same verification command to confirm the cause.",
        ),
        (_, "protected" | "restricted") => (
            "A file listed under your development contract was changed.",
            "Verify the change was intentional or restore from the latest content checkpoint.",
        ),
        ("possible_loops", _) => (
            "Repeated modifications or tool calls exceeded the configured loop threshold.",
            "Review the timeline around this sequence to confirm progress wasn't stalled.",
        ),
        ("prior_violations", _) => (
            "A violation recorded under an earlier rule evaluation in this session.",
            "Review the historical event evidence. Acknowledging does not erase the record.",
        ),
        _ => (
            "Guardian recorded a notable policy or safety condition during this session.",
            "Inspect the supporting timeline event and related checkpoint snapshots.",
        ),
    };
    FindingPresentation {
        title,
        group_label,
        severity_label,
        severity_tone: severity_tone.into(),
        why: why.into(),
        next: next.into(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProofFileCount {
    pub path: String,
    pub count: usize,
}

/// Deduplicates changed file entries from a Guardian/Proof of Work report,
/// ordered by descending change count and ascending path.
pub fn summarize_proof_files(files: &[Value]) -> Vec<ProofFileCount> {
    let mut counts = BTreeMap::<String, usize>::new();
    for item in files {
        let path = match item {
            Value::String(s) => s.as_str(),
            Value::Object(map) => map.get("path").and_then(Value::as_str).unwrap_or(""),
            _ => "",
        };
        if !path.is_empty() {
            *counts.entry(path.to_owned()).or_default() += 1;
        }
    }
    let mut list: Vec<ProofFileCount> = counts
        .into_iter()
        .map(|(path, count)| ProofFileCount { path, count })
        .collect();
    list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.path.cmp(&b.path)));
    list
}

/// Attaches UI presentation metadata and deduplicated Proof of Work file counts
/// onto a Guardian report payload without altering existing report keys.
pub fn enrich_guardian_report(mut report: Value) -> Value {
    const GROUPS: [&str; 6] = [
        "violations",
        "signals",
        "possible_loops",
        "errors",
        "decisions",
        "prior_violations",
    ];
    if let Some(obj) = report.as_object_mut() {
        for group in GROUPS {
            if let Some(items) = obj.get_mut(group).and_then(Value::as_array_mut) {
                for raw in items.iter_mut() {
                    let target = if raw.get("finding").and_then(|f| f.get("violation")).is_some() {
                        &raw["finding"]["violation"]
                    } else {
                        &*raw
                    };
                    let key = target
                        .get("code")
                        .or_else(|| target.get("kind"))
                        .and_then(Value::as_str)
                        .unwrap_or(group);
                    let sev = target.get("severity").and_then(Value::as_str);
                    let pres = present_finding(group, key, sev);
                    if let Some(item_obj) = raw.as_object_mut() {
                        item_obj.insert("presentation".into(), json!(pres));
                    }
                }
            }
        }
        let proof_files = obj
            .get("files")
            .and_then(Value::as_array)
            .map(|arr| summarize_proof_files(arr))
            .unwrap_or_default();
        obj.insert("proof_files".into(), json!(proof_files));
    }
    report
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BreakdownItem {
    pub key: String,
    pub label: String,
    pub count: i64,
    pub pct: f64,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnalyticsInsights {
    pub total_events: i64,
    pub total_file_changes: i64,
    pub total_findings: i64,
    pub checks_passed: i64,
    pub checks_failed: i64,
    pub total_checkpoints: i64,
    pub total_restored: i64,
    pub total_mcp_calls: i64,
    pub total_mcp_errors: i64,
    pub checks_pass_rate: String,
    pub checks_fail_rate: String,
    pub mcp_error_rate: String,
    pub active_hour_buckets: usize,
    pub peak_hour_events: i64,
    pub change_breakdown: Vec<BreakdownItem>,
    pub top_file_types: Vec<BreakdownItem>,
    pub agent_reports: Vec<BreakdownItem>,
}

pub fn format_rate(numerator: i64, denominator: i64) -> String {
    if denominator <= 0 {
        "—".into()
    } else {
        format!("{:.1}%", (100.0 * numerator as f64) / denominator as f64)
    }
}

pub fn tool_error_rate_pct(calls: i64, errors: i64) -> f64 {
    if calls <= 0 {
        0.0
    } else {
        ((100.0 * errors as f64) / calls as f64 * 10.0).round() / 10.0
    }
}

/// Computes derived rates, peak hour intensity, and formatted breakdown bars for Analytics.
pub fn compute_analytics_insights(
    series: &[(i64, i64, i64, i64, i64, i64, i64, i64, i64)],
    hours: &[(String, i64)],
    changes: &[(String, i64)],
    file_types: &[(String, i64)],
    agents: &[(String, i64)],
    total_mcp_calls: i64,
    total_mcp_errors: i64,
) -> AnalyticsInsights {
    let mut total_events = 0;
    let mut total_file_changes = 0;
    let mut total_findings = 0;
    let mut checks_passed = 0;
    let mut checks_failed = 0;
    let mut total_checkpoints = 0;
    let mut total_restored = 0;
    let mut series_mcp_calls = 0;

    for row in series {
        total_events += row.1;
        total_file_changes += row.2;
        total_findings += row.3;
        checks_passed += row.4;
        checks_failed += row.5;
        total_checkpoints += row.6;
        total_restored += row.7;
        series_mcp_calls += row.8;
    }

    let checks_total = checks_passed + checks_failed;
    let peak_hour_events = hours.iter().map(|(_, n)| *n).max().unwrap_or(0);

    let max_change = changes.first().map(|(_, n)| *n).unwrap_or(0).max(1);
    let change_breakdown = changes
        .iter()
        .map(|(k, n)| {
            let color = match k.as_str() {
                "file.created" => "var(--positive)",
                "file.modified" => "var(--muted)",
                "file.deleted" => "var(--red)",
                "file.renamed" => "var(--orange)",
                _ => "var(--muted)",
            };
            BreakdownItem {
                key: k.clone(),
                label: capitalize(k.strip_prefix("file.").unwrap_or(k)),
                count: *n,
                pct: (100.0 * (*n as f64)) / (max_change as f64),
                color: color.into(),
            }
        })
        .collect();

    let max_type = file_types.first().map(|(_, n)| *n).unwrap_or(0).max(1);
    let top_file_types = file_types
        .iter()
        .map(|(k, n)| BreakdownItem {
            key: k.clone(),
            label: if k == "no extension" {
                "No extension".into()
            } else {
                format!(".{k}")
            },
            count: *n,
            pct: (100.0 * (*n as f64)) / (max_type as f64),
            color: "var(--muted)".into(),
        })
        .collect();

    let max_agent = agents.first().map(|(_, n)| *n).unwrap_or(0).max(1);
    let agent_reports = agents
        .iter()
        .map(|(k, n)| BreakdownItem {
            key: k.clone(),
            label: client_display_name(k),
            count: *n,
            pct: (100.0 * (*n as f64)) / (max_agent as f64),
            color: "var(--orange)".into(),
        })
        .collect();

    AnalyticsInsights {
        total_events,
        total_file_changes,
        total_findings,
        checks_passed,
        checks_failed,
        total_checkpoints,
        total_restored,
        total_mcp_calls: total_mcp_calls.max(series_mcp_calls),
        total_mcp_errors,
        checks_pass_rate: format_rate(checks_passed, checks_total),
        checks_fail_rate: format_rate(checks_failed, checks_total),
        mcp_error_rate: format_rate(total_mcp_errors, total_mcp_calls),
        active_hour_buckets: hours.len(),
        peak_hour_events,
        change_breakdown,
        top_file_types,
        agent_reports,
    }
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attribution_never_blames_agent_for_filesystem_events() {
        assert_eq!(attribution_label("filesystem"), "Filesystem observed");
        assert_eq!(source_display("filesystem"), "Filesystem");
        assert!(source_detail("filesystem").contains("not attributed"));
        assert_eq!(attribution_label("claude_reported"), "Client reported");
        assert_eq!(source_display("claude_reported"), "Claude Code");
        assert_eq!(attribution_label("mcp_gateway"), "Gateway observed");
        assert_eq!(source_display("recorder"), "BlackBox Recorder");
        assert_eq!(attribution_label("unknown_source"), "Unattributed");
    }

    #[test]
    fn present_event_formats_client_and_checkpoint_events() {
        let ev = present_event(
            "client.command",
            "codex_reported",
            &json!({"verification": true, "phase": "item.completed", "status": "passed", "payload": {"command": "pytest"}}),
        );
        assert_eq!(ev.title, "Test command · completed");
        assert_eq!(ev.resource, "pytest");
        assert_eq!(ev.source_label, "Codex");
        assert_eq!(
            ev.result,
            Some(EventResult {
                label: "Passed".into(),
                tone: "good".into(),
                icon: true
            })
        );
        assert_eq!(ev.tone, "positive");

        let cp = present_event(
            "checkpoint.created",
            "checkpoint",
            &json!({"snapshot": false, "id": "abcdef123456"}),
        );
        assert_eq!(cp.resource, "abcdef12");
        assert_eq!(cp.source_label, "BlackBox Recorder");
        assert_eq!(cp.result.unwrap().label, "Hashes only");
    }

    #[test]
    fn present_event_handles_rename_and_mcp_resources() {
        let ren = present_event(
            "file.renamed",
            "filesystem",
            &json!({"from": "a.rs", "path": "b.rs"}),
        );
        assert_eq!(ren.resource, "a.rs → b.rs");
        assert_eq!(ren.tone, "");
        assert!(ren.result.is_none());

        let mcp = present_event(
            "mcp.tool_called",
            "mcp_gateway",
            &json!({"server": "local-fs", "tool": "read_file", "status": "tool_error"}),
        );
        assert_eq!(mcp.title, "MCP tool called");
        assert_eq!(mcp.resource, "local-fs / read_file");
        assert_eq!(mcp.tone, "negative");
        assert_eq!(mcp.result.unwrap().label, "Tool error");
    }

    #[test]
    fn summarize_proof_files_deduplicates_and_sorts() {
        let list = summarize_proof_files(&[
            json!("b.rs"),
            json!({"path": "a.rs"}),
            json!("b.rs"),
            json!({"path": "c.rs"}),
            json!(""),
        ]);
        assert_eq!(
            list,
            vec![
                ProofFileCount {
                    path: "b.rs".into(),
                    count: 2
                },
                ProofFileCount {
                    path: "a.rs".into(),
                    count: 1
                },
                ProofFileCount {
                    path: "c.rs".into(),
                    count: 1
                },
            ]
        );
    }

    #[test]
    fn enrich_guardian_report_preserves_fields_and_adds_presentations() {
        let report = enrich_guardian_report(json!({
            "through_event": 42,
            "files": ["src/main.rs", "src/main.rs"],
            "violations": [{"code": "protected", "severity": "high"}],
            "errors": [{"finding": {"violation": {"kind": "verification.finished", "severity": "error"}}}],
            "signals": []
        }));
        assert_eq!(report["through_event"], 42);
        assert_eq!(report["proof_files"][0]["path"], "src/main.rs");
        assert_eq!(report["proof_files"][0]["count"], 2);
        assert_eq!(
            report["violations"][0]["presentation"]["title"],
            "Protected path modified"
        );
        assert_eq!(
            report["violations"][0]["presentation"]["severity_tone"],
            "amber"
        );
        assert_eq!(
            report["errors"][0]["presentation"]["title"],
            "Verification failed"
        );
        assert_eq!(report["errors"][0]["presentation"]["severity_tone"], "bad");
    }

    #[test]
    fn analytics_insights_handles_zero_denominators_honestly() {
        let ins = compute_analytics_insights(&[], &[], &[], &[], &[], 0, 0);
        assert_eq!(ins.checks_pass_rate, "—");
        assert_eq!(ins.checks_fail_rate, "—");
        assert_eq!(ins.mcp_error_rate, "—");
        assert_eq!(ins.peak_hour_events, 0);
        assert_eq!(tool_error_rate_pct(0, 0), 0.0);
        assert_eq!(tool_error_rate_pct(9, 2), 22.2);
    }

    #[test]
    fn analytics_insights_computes_rates_and_breakdowns() {
        let ins = compute_analytics_insights(
            &[(0, 10, 4, 1, 3, 1, 2, 0, 5)],
            &[("1-09".into(), 6), ("2-14".into(), 4)],
            &[("file.modified".into(), 3), ("file.created".into(), 1)],
            &[("rs".into(), 4), ("no extension".into(), 1)],
            &[("codex_reported".into(), 5)],
            5,
            1,
        );
        assert_eq!(ins.checks_pass_rate, "75.0%");
        assert_eq!(ins.checks_fail_rate, "25.0%");
        assert_eq!(ins.mcp_error_rate, "20.0%");
        assert_eq!(ins.peak_hour_events, 6);
        assert_eq!(ins.active_hour_buckets, 2);
        assert_eq!(ins.change_breakdown[0].label, "Modified");
        assert_eq!(ins.change_breakdown[1].color, "var(--positive)");
        assert_eq!(ins.top_file_types[0].label, ".rs");
        assert_eq!(ins.top_file_types[1].label, "No extension");
        assert_eq!(ins.agent_reports[0].label, "Codex");
    }
}
