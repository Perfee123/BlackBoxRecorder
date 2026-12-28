//! Terminal presentation only. Protocol writers bypass this layer.
use crate::{Cli, line};
use anyhow::{Context, Result};
use serde_json::Value;
use std::io::{IsTerminal, Write};
pub struct Output {
    title: String,
    json: bool,
    jsonl: bool,
    verbose: bool,
    width: usize,
    color: bool,
}
fn clean(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}') {
                ' '
            } else {
                c
            }
        })
        .collect()
}
fn color(tty: bool) -> bool {
    tty && std::env::var_os("NO_COLOR").is_none() && std::env::var("TERM").as_deref() != Ok("dumb")
}
pub fn warning(s: &str) {
    let label = if color(std::io::stderr().is_terminal()) {
        "\x1b[33mwarning\x1b[0m"
    } else {
        "warning"
    };
    eprintln!("bbr {label}: {}", clean(s));
}
pub fn error(s: &str) {
    let label = if color(std::io::stderr().is_terminal()) {
        "\x1b[31merror\x1b[0m"
    } else {
        "error"
    };
    eprintln!("bbr {label}: {}", clean(s));
}
fn size(n: u64) -> String {
    let mut val = n as f64;
    for unit in ["B", "KiB", "MiB", "GiB", "TiB"] {
        if val < 1024.0 {
            return if unit == "B" {
                format!("{n} B")
            } else {
                format!("{val:.2} {unit}")
            };
        }
        val /= 1024.0
    }
    format!("{n} B")
}
fn field(k: &str, v: &Value) -> String {
    if k == "mean_ms"
        && let Some(n) = v.as_f64()
    {
        return format!("{n:.2} ms");
    }
    if let Some(n) = v.as_i64() {
        if matches!(
            k,
            "duration_ms" | "max_ms" | "timeout_ms" | "elapsed_ms" | "latency_ms"
        ) {
            return match n {
                0..=999 => format!("{n} ms"),
                1000..=59999 => format!("{:.3} s", n as f64 / 1000.),
                _ => format!(
                    "{}h {:02}m {:02}s",
                    n / 3600000,
                    n / 60000 % 60,
                    n / 1000 % 60
                ),
            };
        }
        if matches!(
            k,
            "at_ms"
                | "as_of_ms"
                | "started_ms"
                | "ended_ms"
                | "created_ms"
                | "updated_ms"
                | "last_ms"
        ) && let Ok(t) = jiff::Timestamp::from_millisecond(n)
        {
            return t.strftime("%Y-%m-%d %H:%M:%S UTC").to_string();
        }
        if k.ends_with("bytes") && n >= 0 {
            return size(n as u64);
        }
    }
    match v {
        Value::Null => "-".into(),
        Value::String(s) => clean(s),
        _ => v.to_string(),
    }
}
fn label(k: &str) -> String {
    if k == "id" {
        return "ID".into();
    }
    let k = k
        .strip_suffix("_ms")
        .or_else(|| k.strip_suffix("_bytes"))
        .unwrap_or(k);
    let mut s = k.replace('_', " ");
    if let Some(f) = s.get_mut(..1) {
        f.make_ascii_uppercase()
    }
    s
}
impl Output {
    pub fn new(cli: &Cli, title: String) -> Self {
        if !cli.json
            && !cli.jsonl
            && std::io::stderr().is_terminal()
            && matches!(
                title.as_str(),
                "storage encrypt"
                    | "checkpoint create"
                    | "recover apply"
                    | "session start"
                    | "capsule import"
                    | "verify"
            )
        {
            if color(std::io::stderr().is_terminal()) {
                eprintln!("\x1b[38;5;208mRunning {title} ...\x1b[0m");
            } else {
                eprintln!("Running {title} ...");
            }
        }
        Self {
            title,
            json: cli.json,
            jsonl: cli.jsonl,
            verbose: cli.verbose,
            width: std::env::var("COLUMNS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(100)
                .clamp(32, 240),
            color: color(std::io::stdout().is_terminal()),
        }
    }
    fn row(&self, out: &mut impl Write, text: &str) -> Result<()> {
        self.styled(out, text, "")
    }
    fn styled(&self, out: &mut impl Write, text: &str, style: &str) -> Result<()> {
        let tint = self.color && !style.is_empty();
        if tint {
            write!(out, "\x1b[{style}m")?;
        }
        let mut rest = text;
        while let Some((i, _)) = rest.char_indices().nth(self.width) {
            writeln!(out, "{}", &rest[..i])?;
            rest = &rest[i..];
        }
        if tint {
            writeln!(out, "{rest}\x1b[0m")?;
        } else {
            writeln!(out, "{rest}")?;
        }
        Ok(())
    }
    fn render(&self, out: &mut impl Write, key: &str, v: &Value, depth: usize) -> Result<()> {
        let pad = "  ".repeat(depth.min(6));
        let name = label(&clean(key));
        if let Some(a) = v.as_array() {
            if !key.is_empty() {
                self.row(out, &format!("{pad}{name} ({})", a.len()))?
            }
            if a.is_empty() && key.is_empty() {
                writeln!(out, "No records found.")?
            }
            for (i, item) in a.iter().enumerate() {
                if i > 0 && item.is_object() {
                    writeln!(out)?
                }
                self.render(out, "", item, depth + 1)?;
            }
        } else if let Some(obj) = v.as_object() {
            if !key.is_empty() {
                self.row(out, &format!("{pad}{name}"))?
            }
            for (k, value) in obj {
                if !self.verbose
                    && matches!(
                        k.as_str(),
                        "payload" | "structuredContent" | "inputSchema" | "outputSchema"
                    )
                {
                    continue;
                }
                self.render(out, k, value, depth + usize::from(!key.is_empty()))?;
            }
        } else {
            let value = field(key, v);
            let line = if key.is_empty() {
                format!("{pad}- {value}")
            } else {
                format!("{pad}{name:19}  {value}")
            };
            let style = match (key, value.as_str()) {
                (
                    "status" | "state" | "integrity",
                    "passed" | "ok" | "complete" | "running" | "applied",
                )
                | ("applied" | "deleted", "true") => "32",
                (
                    "status" | "state",
                    "failed" | "error" | "timeout" | "io_error" | "spawn_failed",
                ) => "31",
                ("status" | "state", "interrupted" | "stopping")
                | ("conflict" | "truncated", "true") => "33",
                _ if key.ends_with("_ms") || key.ends_with("_hash") => "2",
                _ => "",
            };
            self.styled(out, &line, style)?;
        }
        Ok(())
    }
    pub fn show(&self, v: &Value) -> Result<()> {
        if self.json {
            return line(v);
        }
        if self.jsonl {
            if let Some(events) = v.as_array() {
                for e in events {
                    line(e)?
                }
                return Ok(());
            }
            return line(v);
        }
        let mut out = std::io::stdout().lock();
        let title = match self.title.as_str() {
            "init" => "Recording store initialized",
            "doctor" => "System diagnostics",
            "status" => "Recording status",
            "verify" => "Verification result",
            "results" => "Verification history",
            "session start" => "Recording started",
            "session stop" => "Recording status",
            "checkpoint create" => "Checkpoint created",
            "storage usage" => "Storage overview",
            "session list" => "Recorded sessions",
            "checkpoint list" => "Checkpoint history",
            "checkpoint diff" => "Checkpoint changes",
            "checkpoint inspect" => "Checkpoint manifest",
            "recover list" => "Available recovery points",
            "recover preview" => "Proposed file changes",
            "recover journal" => "Recovery journal",
            "mcp servers" => "Registered MCP servers",
            "mcp stats" => "Routed tool activity",
            "client capabilities" => "Client integration capabilities",
            "memory list" => "Project memory",
            "capsule inspect" => "Capsule contents",
            "guardian" | "report" => "Guardian evidence",
            "events watch" => "",
            _ => &label(&self.title),
        };
        if !title.is_empty() {
            self.styled(&mut out, title, "1;38;5;208")?;
            writeln!(out)?
        }
        match self.title.as_str() {
            "doctor" if v.get("field_protection").is_some() => {
                self.render(&mut out, "", v, 0)?;
            }
            "storage usage" | "storage retention" | "storage encrypt" => {
                let bytes = |k: &str| v[k].as_u64().unwrap_or(0);
                let retention = v["keep_days"]
                    .as_u64()
                    .map(|d| format!("{d} days"))
                    .unwrap_or_else(|| "Unlimited".into());
                let protected = v["protection"] == "dpapi";
                let status = if protected {
                    "Protected fields"
                } else {
                    "Plaintext"
                };
                let width = self.width.min(38);
                for (label, value) in [
                    ("Database", size(bytes("database_bytes"))),
                    ("Write-ahead log", size(bytes("wal_bytes"))),
                    ("Snapshots", size(bytes("blob_bytes"))),
                    ("Sessions", v["sessions"].to_string()),
                    ("Retention", retention),
                    ("Protection", status.to_owned()),
                ] {
                    let gap = width.saturating_sub(label.len() + value.len()).max(1);
                    let space = " ".repeat(gap);
                    if self.color && label == "Protection" {
                        let code = if protected { 32 } else { 33 };
                        writeln!(out, "{label}{space}\x1b[{code}m{value}\x1b[0m")?;
                    } else {
                        self.row(&mut out, &format!("{label}{space}{value}"))?;
                    }
                }
                if self.verbose {
                    self.render(&mut out, "reusable_bytes", &v["reusable_bytes"], 0)?;
                    self.row(&mut out, "Snapshots are included in database size.")?;
                    if protected {
                        self.row(&mut out,"Sensitive fields use Windows DPAPI and AES-256-GCM. Metadata remains visible.")?;
                    }
                }
                if v["wal_truncated"] == false {
                    warning("WAL truncation pending");
                }
            }
            "verify" | "results" if !self.verbose => {
                let runs = v
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(std::slice::from_ref(v));
                if runs.is_empty() {
                    writeln!(out, "No verification results.")?;
                }
                for (i, run) in runs.iter().enumerate() {
                    if i > 0 {
                        writeln!(out)?;
                    }
                    self.render(&mut out, "program", &run["command"]["program"], 0)?;
                    for k in [
                        "status",
                        "exit_code",
                        "duration_ms",
                        "started_ms",
                        "id",
                        "output",
                    ] {
                        if !run[k].is_null() {
                            self.render(&mut out, k, &run[k], 0)?;
                        }
                    }
                }
            }
            "checkpoint list" if self.width >= 76 && !self.verbose => {
                let records = v.as_array().context("expected checkpoints")?;
                if records.is_empty() {
                    writeln!(out, "No records found.")?;
                } else {
                    self.styled(
                        &mut out,
                        &format!("{:<36}  {:<23}  CONTENT", "ID", "CREATED"),
                        "2",
                    )?;
                }
                for p in records {
                    let mode = if p["snapshot"] == true {
                        "Snapshot"
                    } else {
                        "Hashes only"
                    };
                    self.row(
                        &mut out,
                        &format!(
                            "{:<36}  {:<23}  {mode}",
                            field("id", &p["id"]),
                            field("at_ms", &p["at_ms"])
                        ),
                    )?;
                }
            }
            "session list" if self.width >= 72 && !self.verbose => {
                if v.as_array().is_some_and(Vec::is_empty) {
                    writeln!(out, "No records found.")?;
                    return Ok(());
                }
                let wide = self.width >= 92;
                let heading = if wide { "  STARTED" } else { "" };
                self.styled(
                    &mut out,
                    &format!("{:<36}  {:<14}  {:<11}{heading}", "ID", "CLIENT", "STATUS"),
                    "2",
                )?;
                let sessions = v.as_array().context("expected sessions")?;
                for s in sessions {
                    self.row(
                        &mut out,
                        &format!(
                            "{:<36}  {:<14}  {:<11}{}",
                            field("id", &s["id"]),
                            clean(s["client"].as_str().unwrap_or("generic")),
                            field("status", &s["status"]),
                            if wide {
                                format!("  {}", field("started_ms", &s["started_ms"]))
                            } else {
                                String::new()
                            }
                        ),
                    )?
                }
                writeln!(out, "\n{} sessions found.", sessions.len())?;
            }
            "events list" | "events watch" => {
                let events = v
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(std::slice::from_ref(v));
                if events.is_empty() {
                    writeln!(out, "No events found.")?
                }
                for e in events {
                    let m = &e["metadata"];
                    let info = ["path", "client", "tool", "status"]
                        .iter()
                        .filter_map(|k| m[k].as_str())
                        .map(clean)
                        .collect::<Vec<_>>()
                        .join(" ");
                    self.row(
                        &mut out,
                        &format!(
                            "{}  #{}  {}  {}  {}",
                            field("at_ms", &e["at_ms"]),
                            e["id"],
                            field("", &e["source"]),
                            field("", &e["kind"]),
                            info
                        ),
                    )?;
                    if self.verbose {
                        self.render(&mut out, "metadata", m, 1)?
                    }
                }
            }
            "report" | "guardian" | "contract evaluate" if !self.verbose => {
                for key in [
                    "session_id",
                    "status",
                    "duration_ms",
                    "distinct_paths",
                    "independent_verification",
                    "errors",
                    "prior_violations",
                    "required",
                    "violations",
                    "signals",
                    "possible_loops",
                    "newly_recorded",
                ] {
                    if let Some(value) = v.get(key) {
                        self.render(&mut out, key, value, 0)?;
                    }
                }
                self.styled(&mut out, "Use --verbose for the full report.", "2")?;
            }
            _ => self.render(&mut out, "", v, 0)?,
        }
        out.flush()?;
        Ok(())
    }
}
