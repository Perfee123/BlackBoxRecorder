//! Import explicitly piped Codex exec JSONL. Never discover client transcripts.
use crate::store::Store;
use anyhow::{Result, ensure};
use serde_json::Value;
use tokio::io::AsyncBufRead;

pub async fn import<R: AsyncBufRead + Unpin>(store: &Store, sid: &str, input: R) -> Result<Value> {
    crate::client::import(store, sid, "codex", input).await
}
pub fn require_stream(is_terminal: bool) -> Result<()> {
    ensure!(
        !is_terminal,
        "pipe explicitly selected codex exec --json output to client codex-import"
    );
    Ok(())
}
