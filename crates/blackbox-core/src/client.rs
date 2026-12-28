//! Allowlisted projections of explicitly piped client data. No transcript discovery.
use crate::store::Store;
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncBufReadExt};

type Observation = (&'static str, Value);
const PROFILES: [(&str, &str, &str, &str, &str); 7] = [
    (
        "codex",
        "codex_reported",
        "exec --json, hooks",
        "MCP / supported hooks",
        "lifecycle, command, exit, MCP, errors, usage",
    ),
    (
        "claude",
        "claude_reported",
        "Claude Code stream-json, hooks",
        "Claude Desktop MCP only",
        "lifecycle, tool, command, MCP, errors, usage",
    ),
    (
        "antigravity",
        "antigravity_reported",
        "native hooks",
        "native hooks on supported versions",
        "lifecycle, tool, command, errors",
    ),
    (
        "copilot",
        "copilot_reported",
        "PascalCase hooks",
        "compatible VS Code hooks",
        "lifecycle, tool, command, errors",
    ),
    (
        "cursor",
        "cursor_reported",
        "compatible hooks only",
        "compatible hooks only",
        "lifecycle, tool, command, errors",
    ),
    (
        "windsurf",
        "windsurf_reported",
        "none",
        "Cascade hooks",
        "command, MCP, writes, response",
    ),
    (
        "generic",
        "generic_reported",
        "BBR JSONL",
        "BBR JSONL via bridge",
        "lifecycle, tool, command, exit, verification claim, errors, usage",
    ),
];
pub fn capabilities() -> Value {
    json!(PROFILES.iter().map(|(id,source,cli,desktop,fields)|json!({"adapter":id,"pre_action":match *id{"antigravity"|"claude"|"copilot"=>"deny_or_ask","codex"|"windsurf"|"cursor"=>"deny","generic"=>"observe_only",_=>"unknown"},"source":source,"cli":cli,"desktop":desktop,"reported":fields.split(", ").collect::<Vec<_>>(),"filesystem":true,"independent_verification":"bbr verify only","gateway":"optional, requires configured MCP client"})).collect::<Vec<_>>())
}
fn source(agent: &str) -> Result<&'static str> {
    PROFILES
        .iter()
        .find(|p| p.0 == agent)
        .map(|p| p.1)
        .context("unknown adapter. See bbr client capabilities")
}
pub async fn import<R: AsyncBufRead + Unpin>(
    store: &Store,
    sid: &str,
    agent: &str,
    mut input: R,
) -> Result<Value> {
    let source = source(agent)?;
    store.running(sid).await?;
    let mut line = vec![];
    let mut oversized = false;
    let mut recorded = 0;
    let mut skipped = 0;
    let mut number = 0;
    let mut thread = None;
    loop {
        let buf = input.fill_buf().await?;
        let eof = buf.is_empty();
        let split = buf.iter().position(|&c| c == b'\n');
        let n = split.map_or(buf.len(), |i| i + 1);
        if line.len() + n > 1024 * 1024 {
            oversized = true
        }
        if !oversized {
            line.extend_from_slice(&buf[..n]);
        }
        input.consume(n);
        if split.is_some() || eof {
            number += 1;
            if oversized {
                skipped += 1
            } else if !line.iter().all(u8::is_ascii_whitespace) {
                let value: Value = serde_json::from_slice(&line)
                    .with_context(|| format!("invalid {agent} JSONL at line {number}"))?;
                let observations = project(agent, &value);
                if !observations.is_empty() {
                    let mut tx = store.begin_active(sid).await?;
                    for (kind, mut data) in observations {
                        if kind == "client.thread_started" {
                            thread = data["thread_id"].as_str().map(str::to_owned);
                        }
                        data["thread_id"] = json!(thread);

                        crate::store::event(&mut tx, sid, source, kind, None, data).await?;
                        recorded += 1;
                    }
                    tx.commit().await?;
                } else {
                    skipped += 1
                }
            }
            line.clear();
            oversized = false;
        }
        if eof {
            break;
        }
    }
    Ok(json!({"recorded":recorded,"skipped":skipped}))
}
fn identifier(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| {
        s.len() <= 128
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
    })
}

fn git(command: &Value) -> Option<String> {
    let cmd = command.as_str()?;
    let args: Vec<_> = cmd.split_whitespace().take(32).map(str::to_owned).collect();
    crate::contract::git_operation(&args).map(str::to_owned)
}
fn usage(v: &Value) -> Value {
    let mut data = json!({});
    for key in [
        "input_tokens",
        "output_tokens",
        "cached_input_tokens",
        "reasoning_output_tokens",
        "cache_read_input_tokens",
        "cache_creation_input_tokens",
    ] {
        if let Some(n) = v["usage"][key].as_u64() {
            data["usage"][key] = json!(n);
        }
    }
    data
}
fn tool(name: &Value, args: &Value, failed: bool, phase: &str, mcp: bool) -> Observation {
    let name = identifier(name).unwrap_or("unknown");
    let command = args
        .get("command")
        .or_else(|| args.get("CommandLine"))
        .or_else(|| args.get("command_line"))
        .unwrap_or(&Value::Null);
    let is_command = matches!(
        name,
        "Bash" | "Shell" | "PowerShell" | "run_command" | "bash" | "powershell" | "command"
    );
    let mut data = json!({"tool":name,"phase":phase,"status":if failed{"failed"}else{"reported"}});
    if is_command && let Some(s) = command.as_str() {
        data["command_hash"] = json!(blake3::hash(s.as_bytes()).to_hex().to_string());
        data["git_operation"] = json!(git(command));
        data["dependency_install"] = json!(crate::contract::install_command(s));
    }
    (
        if mcp || name.starts_with("mcp__") {
            "client.mcp"
        } else if is_command {
            "client.command"
        } else {
            "client.tool"
        },
        data,
    )
}
fn codex(v: &Value) -> Option<(&'static str, Value)> {
    match v["type"].as_str()? {
        "thread.started" => Some((
            "client.thread_started",
            json!({"thread_id":identifier(&v["thread_id"])?}),
        )),
        "turn.started" => Some(("client.turn_started", json!({}))),
        "turn.completed" => Some(("client.turn_completed", usage(v))),
        "error" => Some(("client.error", json!({}))),
        "item.completed" if v["item"]["type"] == "mcp_tool_call" => Some(tool(
            &v["item"]["tool"],
            &Value::Null,
            v["item"]["status"] == "failed",
            "completed",
            true,
        )),
        "turn.failed" => Some(("client.turn_failed", json!({}))),
        phase @ ("item.started" | "item.completed") if v["item"]["type"] == "command_execution" => {
            let i = &v["item"];
            Some((
                "client.command",
                json!({"phase":phase,"item_id":identifier(&i["id"]),"exit_code":i["exit_code"].as_i64(),
                "status":i["status"].as_str().filter(|s|matches!(*s,"completed"|"failed"|"in_progress"|"declined")),
                "dependency_install":i["command"].as_str().is_some_and(crate::contract::install_command),"git_operation":git(&i["command"]),"command_hash":i["command"].as_str().map(|s|blake3::hash(s.as_bytes()).to_hex().to_string())}),
            ))
        }
        _ => None,
    }
}

fn hook(agent: &str, v: &Value) -> Option<Observation> {
    let (event, name, args) = match agent {
        "antigravity" => (
            &v["hookEventName"],
            &v["toolCall"]["name"],
            &v["toolCall"]["args"],
        ),
        "windsurf" => {
            let info = &v["tool_info"];
            return match v["agent_action_name"].as_str()? {
                "post_run_command" => {
                    Some(tool(&json!("run_command"), info, false, "completed", false))
                }
                "post_mcp_tool_use" => {
                    Some(tool(&info["mcp_tool_name"], info, false, "completed", true))
                }
                "post_write_code" => {
                    Some(tool(&json!("write_code"), info, false, "completed", false))
                }
                "post_cascade_response" => Some(("client.turn_completed", json!({}))),
                _ => None,
            };
        }
        _ => (&v["hook_event_name"], &v["tool_name"], &v["tool_input"]),
    };
    match event.as_str()? {
        "SessionStart" | "sessionStart" => Some(("client.thread_started", json!({}))),
        "SessionEnd" | "sessionEnd" => Some(("client.thread_ended", json!({}))),
        "PreInvocation" => Some(("client.turn_started", json!({}))),
        "Stop" | "stop" | "PostInvocation" => Some(("client.turn_completed", json!({}))),
        "StopFailure" => Some(("client.error", json!({}))),
        "afterShellExecution" if agent == "cursor" => {
            Some(tool(&json!("Shell"), v, false, "completed", false))
        }
        "PreToolUse" | "preToolUse" => Some(tool(name, args, false, "started", false)),
        "PostToolUse" | "postToolUse" | "PostToolUseFailure" | "postToolUseFailure" => Some(tool(
            name,
            args,
            event.as_str()?.ends_with("Failure")
                || v["error"].as_str().is_some_and(|s| !s.is_empty()),
            "completed",
            false,
        )),
        _ => None,
    }
}
fn claude(v: &Value) -> Vec<Observation> {
    match v["type"].as_str().unwrap_or("") {
        "system" if v["subtype"] == "init" => vec![("client.thread_started", json!({}))],
        "result" => {
            let event = if v["is_error"] == true {
                "client.turn_failed"
            } else {
                "client.turn_completed"
            };
            vec![(event, usage(v))]
        }
        role @ ("assistant" | "user") => {
            let mut items = vec![];
            for block in v["message"]["content"].as_array().into_iter().flatten() {
                if role == "assistant" && block["type"] == "tool_use" {
                    let (kind, mut data) =
                        tool(&block["name"], &block["input"], false, "started", false);
                    data["item_id"] = json!(identifier(&block["id"]));
                    items.push((kind, data));
                } else if role == "user" && block["type"] == "tool_result" {
                    let status = if block["is_error"] == true {
                        "failed"
                    } else {
                        "reported"
                    };
                    items.push(("client.tool",json!({
                        "phase":"completed","status":status,"item_id":identifier(&block["tool_use_id"])
                    })));
                }
                if items.len() == 128 {
                    break;
                }
            }
            items
        }
        _ => vec![],
    }
}

fn generic(v: &Value) -> Option<Observation> {
    let kind = v["type"].as_str()?;
    match kind {
        "start" => Some(("client.thread_started", json!({}))),
        "end" => Some(("client.thread_ended", usage(v))),
        "error" => Some(("client.error", json!({}))),
        "tool" | "mcp" => Some(tool(
            &v["tool"],
            v,
            v["failed"] == true,
            "completed",
            kind == "mcp",
        )),
        "command" | "verification" => {
            let (_, mut data) = tool(
                &json!("command"),
                v,
                v["failed"] == true,
                "completed",
                false,
            );
            data["exit_code"] = json!(v["exit_code"].as_i64());
            let event = if kind == "verification" {
                "client.verification"
            } else {
                "client.command"
            };
            Some((event, data))
        }
        _ => None,
    }
}

fn project(agent: &str, v: &Value) -> Vec<Observation> {
    if agent != "generic"
        && let Some(event) = hook(agent, v)
    {
        return vec![event];
    }
    match agent {
        "codex" => codex(v).into_iter().collect(),
        "claude" => claude(v),
        "generic" => generic(v).into_iter().collect(),
        _ => vec![],
    }
}

pub async fn import_hook<R: tokio::io::AsyncRead + Unpin>(
    store: &Store,
    sid: &str,
    agent: &str,
    input: R,
) -> Result<Value> {
    Ok(handle_hook(store, sid, agent, input).await?.output)
}
#[derive(serde::Serialize)]
pub struct HookReply {
    pub output: Value,
    pub exit_code: u8,
    pub warning: Option<String>,
}
fn decision_reply(agent: &str, why: &str, response: crate::contract::Response) -> HookReply {
    use crate::contract::Response;
    let msg = format!("BlackBox Recorder policy matched {why}");
    let mut reply = HookReply {
        output: json!({}),
        exit_code: 0,
        warning: None,
    };
    if matches!(response, Response::Allow | Response::Warn) {
        if response == Response::Warn {
            reply.warning = Some(msg)
        }
        return reply;
    }
    let ask = response == Response::RequireApproval
        && matches!(agent, "claude" | "antigravity" | "copilot");
    let decision = if ask { "ask" } else { "deny" };
    reply.output = match agent {
        "antigravity" => json!({"decision":if ask{"force_ask"}else{"deny"},"reason":msg}),
        "claude" | "codex" => {
            json!({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":decision,"permissionDecisionReason":msg}})
        }
        "copilot" => json!({"permissionDecision":decision,"permissionDecisionReason":msg}),
        "cursor" | "windsurf" => {
            reply.exit_code = 2;
            reply.warning = Some(msg);
            Value::Null
        }
        _ => json!({}),
    };
    reply
}

pub async fn handle_hook<R: tokio::io::AsyncRead + Unpin>(
    store: &Store,
    sid: &str,
    agent: &str,
    input: R,
) -> Result<HookReply> {
    use crate::contract::{self, Response};
    use crate::store::event;
    use tokio::io::AsyncReadExt;
    let mut body = vec![];
    input.take(1048577).read_to_end(&mut body).await?;
    ensure!(body.len() <= 1048576, "hook exceeds 1 MiB");
    let v: Value = serde_json::from_slice(&body)?;
    ensure!(agent != "generic", "use client import SESSION generic");
    let source = source(agent)?;
    let (phase, name, args) = match agent {
        "antigravity" => (
            &v["hookEventName"],
            &v["toolCall"]["name"],
            &v["toolCall"]["args"],
        ),
        "windsurf" => (
            &v["agent_action_name"],
            &v["agent_action_name"],
            &v["tool_info"],
        ),
        _ => (&v["hook_event_name"], &v["tool_name"], &v["tool_input"]),
    };
    let pre = matches!(
        phase.as_str(),
        Some(
            "PreToolUse"
                | "preToolUse"
                | "pre_run_command"
                | "pre_write_code"
                | "pre_mcp_tool_use"
                | "beforeShellExecution"
        )
    );
    let shell = phase == "beforeShellExecution";
    let args = if shell { &v } else { args };
    let name = if shell {
        "Shell"
    } else {
        name.as_str().unwrap_or("unknown")
    };
    let mut reply = decision_reply(agent, "", Response::Allow);
    let mut tx = store.begin_active(sid).await?;
    let root: String = sqlx::query_scalar(
        "SELECT root FROM sessions s JOIN projects p ON p.id=s.project_id WHERE s.id=?",
    )
    .bind(sid)
    .fetch_one(&mut *tx)
    .await?;
    let path = contract::input_path(args).and_then(|path| contract::relative(&root, path));
    let thread = identifier(&v["conversationId"])
        .or_else(|| identifier(&v["session_id"]))
        .or_else(|| identifier(&v["conversation_id"]));
    let mut observation = hook(agent, &v);
    if pre {
        if observation.is_none() {
            observation = Some(tool(&json!(name), args, false, "started", false))
        }
        if let Some(c) = contract::bound(&mut tx, sid).await?
            && let Some((why, action)) = c.decision(name, args, &root)
        {
            reply = decision_reply(agent, why, action);
            event(&mut tx,sid,"guardian","guardian.decision",None,json!({"rule":why,"action":action,"source":source,"mode":c.mode,"tool":identifier(&json!(name))})).await?;
        }
    }
    if let Some((kind, mut data)) = observation {
        data["thread_id"] = json!(thread);
        data["path_key"] = json!(path.as_deref().map(contract::path_key));
        data["native_hook"] = json!(true);
        event(&mut tx, sid, source, kind, None, data).await?;
    }
    tx.commit().await?;
    Ok(reply)
}
