//! Import explicitly piped Codex exec JSONL. Never discover client transcripts.
use crate::store::Store;
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncBufReadExt};

pub async fn import<R: AsyncBufRead + Unpin>(
    store: &Store,
    sid: &str,
    mut input: R,
) -> Result<Value> {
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
                    .with_context(|| format!("invalid Codex JSONL at line {number}"))?;
                if let Some((kind, mut data)) = project(&value) {
                    if kind == "client.thread_started" {
                        thread = data["thread_id"].as_str().map(str::to_owned);
                    }
                    data["thread_id"] = json!(thread);
                    let mut tx = store.begin_active(sid).await?;
                    crate::store::event(&mut tx, sid, "codex_reported", kind, None, data).await?;
                    tx.commit().await?;
                    recorded += 1;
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
fn project(v: &Value) -> Option<(&'static str, Value)> {
    match v["type"].as_str()? {
        "thread.started" => Some((
            "client.thread_started",
            json!({"thread_id":identifier(&v["thread_id"])?}),
        )),
        "turn.started" => Some(("client.turn_started", json!({}))),
        "turn.completed" => Some(("client.turn_completed", json!({}))),
        "turn.failed" => Some(("client.turn_failed", json!({}))),
        phase @ ("item.started" | "item.completed") if v["item"]["type"] == "command_execution" => {
            let i = &v["item"];
            Some((
                "client.command",
                json!({"phase":phase,"item_id":identifier(&i["id"]),"exit_code":i["exit_code"].as_i64(),
                "status":i["status"].as_str().filter(|s|matches!(*s,"completed"|"failed"|"in_progress"|"declined")),
                "command_hash":i["command"].as_str().map(|s|blake3::hash(s.as_bytes()).to_hex().to_string())}),
            ))
        }
        _ => None,
    }
}

pub fn require_stream(is_terminal: bool) -> Result<()> {
    ensure!(
        !is_terminal,
        "pipe explicitly selected codex exec --json output to client codex-import"
    );
    Ok(())
}
