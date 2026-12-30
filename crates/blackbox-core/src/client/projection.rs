//! Project public tool records only. Free text goes through the store's sealed payload path.
use super::{Observation, identifier, tool, usage};
use crate::{contract, files::Policy, store};
use anyhow::Result;
use serde_json::{Value, json};
use sqlx::{Sqlite, Transaction};

pub(super) fn codex_items(v: &Value) -> Option<Vec<Observation>> {
    let phase = match v["type"].as_str()? {
        "item.started" => "started",
        "item.completed" => "completed",
        "item.updated" => "updated",
        _ => return None,
    };
    let i = &v["item"];
    let mut meta = json!({"phase":phase,"item_id":identifier(&i["id"])});
    if let Some(status) = identifier(&i["status"]) {
        meta["status"] = json!(status);
    }
    match i["type"].as_str()? {
        "file_change" => Some(
            i["changes"]
                .as_array()?
                .iter()
                .take(256)
                .filter_map(|change| {
                    let op = match change["kind"].as_str()? {
                        "add" => "create",
                        "update" => "edit",
                        "delete" => "delete",
                        "move" => "rename",
                        _ => return None,
                    };
                    let mut d = meta.clone();
                    d["operation"] = json!(op);
                    d["raw_path"] = change["path"].clone();
                    Some(("client.file", d))
                })
                .collect(),
        ),
        "tool_call" => {
            meta["tool"] = json!(identifier(&i["tool"]));
            Some(vec![("client.tool", meta)])
        }
        "mcp_tool_call" | "dynamic_tool_call" => {
            let (kind, mut d) = tool(
                &i["tool"],
                &i["arguments"],
                i["status"] == "failed",
                phase,
                i["type"] == "mcp_tool_call",
            );
            d["item_id"] = meta["item_id"].take();
            d["server"] = json!(identifier(&i["server"]));
            Some(vec![(kind, d)])
        }
        "todo_list" | "plan_update" => {
            let items = i["items"].as_array()?;
            meta["steps"] = json!(items.len());
            meta["completed"] = json!(items.iter().filter(|s| s["completed"] == true).count());
            Some(vec![("client.task", meta)])
        }
        "error" => Some(vec![("client.error", meta)]),
        _ => None,
    }
}

fn first<'a>(sources: &[&'a Value], keys: &[&str]) -> Option<&'a Value> {
    sources
        .iter()
        .find_map(|v| keys.iter().find_map(|k| v.get(k).filter(|x| !x.is_null())))
}
fn operation(name: &str) -> Option<&'static str> {
    match name {
        "Read" | "read_file" | "view_file" | "view_image" | "view_file_outline" | "read_code"
        | "open_file" => "read",
        "write_to_file" | "write_file" | "Write" | "create_file" | "write_code"
        | "pre_write_code" => "write",
        "Edit"
        | "MultiEdit"
        | "edit_file"
        | "apply_patch"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "str_replace_editor" => "edit",
        "delete_file" => "delete",
        "rename_file" | "move_file" => "rename",
        "TodoWrite" | "TaskCreate" | "TaskUpdate" | "task_boundary" | "update_plan" => "task",
        _ => return None,
    }
    .into()
}
fn verification(s: &str) -> bool {
    let s = s.to_ascii_lowercase();
    let parts: Vec<_> = s
        .split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ';' | '|' | '&'))
        .filter(|x| !x.is_empty())
        .collect();
    parts
        .iter()
        .any(|p| matches!(*p, "pytest" | "unittest" | "vitest" | "jest" | "ctest"))
        || parts.windows(2).any(|w| {
            matches!(
                w,
                ["cargo" | "go" | "npm" | "pnpm" | "yarn" | "dotnet", "test"]
            )
        })
}

// Withhold an entire suspect field, including multiline keys and continuation lines.
pub(crate) fn preview(s: &str, limit: usize) -> String {
    let lower = s.to_ascii_lowercase();
    if [
        "secret",
        "password",
        "passwd",
        "token",
        "authorization",
        "bearer ",
        "cookie",
        "private key",
        "api_key",
        "api-key",
        "apikey",
        "access_key",
        "credential",
        "x-auth",
        "ghp_",
        "github_pat_",
        "sk-",
        "akia",
        "xoxb-",
        ".env",
        "ssh-rsa",
        "-----begin",
        "clientsecret",
        "sig=",
        "?key=",
        "--key ",
        "connectionstring",
    ]
    .iter()
    .any(|k| lower.contains(k))
        || (s.contains("://") && s.contains('@'))
    {
        return "[redacted]".into();
    }
    let mut end = limit.min(s.len());
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_owned()
}

pub(super) fn enrich(
    v: &Value,
    d: &mut Value,
    kind: &str,
    root: &str,
    policy: &Policy,
    limit: usize,
) {
    let item = &v["item"];
    let call = &v["toolCall"];
    let block = v["message"]["content"]
        .as_array()
        .and_then(|a| {
            a.iter().find(|b| {
                d["item_id"].is_string()
                    && (b["id"] == d["item_id"] || b["tool_use_id"] == d["item_id"])
            })
        })
        .unwrap_or(&Value::Null);
    let args = first(
        &[call, block, v, item],
        &[
            "args",
            "input",
            "tool_input",
            "toolInput",
            "tool_info",
            "arguments",
        ],
    )
    .filter(|a| a.is_object())
    .unwrap_or(v);
    let response = first(
        &[v, item],
        &[
            "tool_response",
            "toolResponse",
            "tool_result",
            "toolResult",
            "result",
        ],
    )
    .unwrap_or(&Value::Null);
    let fields = [item, response, v];
    if d["item_id"].is_null() {
        d["item_id"] = json!(identifier(&call["id"]).or_else(|| {
            first(&[v], &["tool_use_id", "toolUseId", "call_id"]).and_then(identifier)
        }));
    }
    if d["model"].is_null() {
        d["model"] =
            json!(first(&[v, item], &["model", "modelId", "model_id"]).and_then(identifier));
    }
    if d["usage"].is_null() && v["usage"].is_object() {
        d["usage"] = usage(v)["usage"].take();
    }
    if let Some(n) =
        first(&fields, &["duration_ms", "durationMs", "elapsed_ms"]).and_then(Value::as_u64)
    {
        d["duration_ms"] = json!(n);
    }
    let cmd = first(
        &[args, item, v],
        &["command", "CommandLine", "command_line", "cmd"],
    )
    .and_then(Value::as_str);
    if matches!(kind, "client.command" | "client.verification") {
        if let Some(cmd) = cmd {
            d["command_hash"] = json!(blake3::hash(cmd.as_bytes()).to_hex().to_string());
            d["verification"] = json!(kind == "client.verification" || verification(cmd));
        }
        if let Some(cwd) = first(
            &[args, item, v],
            &[
                "cwd",
                "Cwd",
                "WorkingDirectory",
                "working_directory",
                "workdir",
            ],
        )
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 2048)
        {
            d["cwd"] = json!(cwd);
        }
    }
    let ag_exit = if v["hookEventName"] == "PostToolUse" && call["name"] == "run_command" {
        response
            .as_str()
            .and_then(|s| {
                s.lines()
                    .next()?
                    .strip_prefix("Command exited with code ")?
                    .strip_suffix('.')?
                    .parse::<i32>()
                    .ok()
            })
            .map(i64::from)
    } else {
        None
    };
    if let Some(code) = first(
        &fields,
        &["exit_code", "exitCode", "ExitCode", "returncode"],
    )
    .and_then(Value::as_i64)
    .or(ag_exit)
    {
        if ag_exit.is_some() {
            d["exit_evidence"] = json!("client result header");
        }
        d["exit_code"] = json!(code);
        if code != 0 {
            d["status"] = json!("failed");
        } else if d["status"] != "failed" {
            d["status"] = json!("passed");
        }
    }
    if kind == "client.error"
        || kind == "client.turn_failed"
        || response["is_error"] == true
        || response["isError"] == true
        || v["is_interrupt"] == true
    {
        d["status"] = json!(if v["is_interrupt"] == true {
            "interrupted"
        } else {
            "failed"
        });
    }
    if v["toolResult"]["resultType"] == "failure"
        || v["status"] == "error"
        || v["error"].is_object()
    {
        d["status"] = json!("failed");
    }
    if let Some(op) = d["tool"].as_str().and_then(operation) {
        d["operation"] = json!(op);
    }
    let raw = d
        .as_object_mut()
        .unwrap()
        .remove("raw_path")
        .unwrap_or_default();
    if let Some(path) = raw.as_str().or_else(|| contract::input_path(args)) {
        if let Some(rel) = contract::relative(root, path)
            .filter(|p| p.len() <= 4096 && !p.split('/').any(|name| policy.excluded(name)))
        {
            d["path_key"] = json!(contract::path_key(&rel));
            d["path"] = json!(rel);
        } else {
            d["path_omitted"] = json!(true);
        }
    }
    if limit == 0 || d["path_omitted"] == true {
        return;
    }
    if cmd.is_some_and(|s| preview(s, limit) == "[redacted]") {
        d["payload"]["command"] = json!("[redacted]");
        d["redacted"] = json!(true);
        return;
    }
    let mut put = |key: &str, s: &str| {
        let text = preview(s, limit);
        if text == "[redacted]" {
            d["redacted"] = json!(true);
        } else if text.len() < s.len() {
            d["truncated"] = json!(true);
        }
        d["payload"][key] = json!(text);
    };
    if matches!(kind, "client.command" | "client.verification") {
        if let Some(s) = cmd {
            put("command", s);
        }
        if let Some(a) =
            first(&[args, item, v], &["argv", "arguments", "args"]).filter(|a| a.is_array())
        {
            put("arguments", &a.to_string());
        }
        for key in ["stdout", "stderr", "aggregated_output", "output"] {
            if let Some(s) = first(&fields, &[key]).and_then(Value::as_str) {
                put(key, s);
            }
        }
    }
    if matches!(
        kind,
        "client.command" | "client.tool" | "client.mcp" | "client.verification"
    ) {
        if let Some(s) = response
            .as_str()
            .or_else(|| block["content"].as_str())
            .or_else(|| response["content"][0]["text"].as_str())
        {
            put("response", s);
        }
    }
    if let Some(s) = first(&fields, &["error"])
        .and_then(|x| x.as_str().or_else(|| x["message"].as_str()))
        .or_else(|| {
            (kind == "client.error")
                .then(|| first(&fields, &["message"])?.as_str())
                .flatten()
        })
    {
        put("error", s);
    }
    if kind == "client.task" || d["operation"] == "task" {
        if let Some(s) =
            first(&[args, v], &["subject", "title", "TaskName", "status"]).and_then(Value::as_str)
        {
            d["payload"]["task"] = json!(preview(s, limit));
        }
    }
    if d.to_string().len() > 60000 {
        d["payload"] = Value::Null;
        d["truncated"] = json!(true);
    }
}

pub(super) fn trigger(data: &Value) -> Option<&'static str> {
    let started = matches!(data["phase"].as_str(), Some("started" | "item.started"));
    if started
        && matches!(
            data["operation"].as_str(),
            Some("edit" | "write" | "delete" | "rename" | "create")
        )
    {
        return Some("before_edit");
    }
    if data["verification"] == true {
        if started {
            return Some("before_verify");
        }
        if data["exit_code"] == 0 && data["status"] == "passed" {
            return Some("passed");
        }
    }
    None
}
pub(super) async fn save(
    tx: &mut Transaction<'_, Sqlite>,
    sid: &str,
    source: &str,
    kind: &str,
    mut data: Value,
) -> Result<bool> {
    let pair = data["thread_id"]
        .as_str()
        .zip(data["item_id"].as_str())
        .map(|(t, i)| format!("{source}/{t}/{i}"));
    if let Some(key) = &pair {
        let prior:Option<(i64,String)>=sqlx::query_as("SELECT at_ms,metadata FROM events WHERE session_id=? AND correlation=? AND kind=? AND json_extract(metadata,'$.path') IS ? ORDER BY id DESC LIMIT 1")
            .bind(sid).bind(key).bind(kind).bind(data["path"].as_str()).fetch_optional(&mut **tx).await?;
        if let Some((at, prev)) = prior {
            let prev: Value = serde_json::from_str(&prev)?;
            if prev["phase"] == data["phase"]
                && prev["exit_code"] == data["exit_code"]
                && prev["operation"] == data["operation"]
                && prev["transport"] == data["transport"]
                && prev["status"] == data["status"]
                && data["phase"] != "updated"
                && prev["command_hash"] == data["command_hash"]
            {
                return Ok(false);
            }
            if data["transport"] != "import"
                && matches!(prev["phase"].as_str(), Some("started" | "item.started"))
                && matches!(data["phase"].as_str(), Some("completed" | "item.completed"))
                && data["duration_ms"].is_null()
            {
                data["observed_ms"] = json!((store::now() - at).max(0));
            }
        }
    }
    store::event(tx, sid, source, kind, pair.as_deref(), data).await?;
    Ok(true)
}
