use crate::{
    session,
    store::{self, Store, event},
};
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};

pub async fn verify(
    store: &Store,
    sid: &str,
    argv: &[String],
    capture: bool,
    record_args: bool,
    seconds: u64,
) -> Result<Value> {
    ensure!(
        !argv.is_empty() && argv.iter().map(String::len).sum::<usize>() <= 8192,
        "supply an executable and at most 8192 argument bytes after --"
    );
    ensure!(
        (1..=86400).contains(&seconds),
        "verification timeout must be 1..86400 seconds"
    );
    store.running(sid).await?;
    let (cwd, _, directory) = session::project(store, sid).await?;
    let id = store::id();
    let _lease = store.acquire_lease(&id)?;
    let started = store::now();
    let clock = Instant::now();
    let command = json!({"program":argv[0],"argument_count":argv.len()-1,"arguments":record_args.then(||&argv[1..])});
    let mut tx = store.begin_active(sid).await?;
    crate::files::check_anchor(&cwd, &directory)?;
    sqlx::query("INSERT INTO verification_results(id,session_id,cwd,command,started_ms,status) VALUES(?,?,?,?,?,'running')")
        .bind(&id).bind(sid).bind(cwd.to_string_lossy().as_ref()).bind(command.to_string()).bind(started).execute(&mut *tx).await?;
    event(
        &mut tx,
        sid,
        "verification",
        "verification.started",
        Some(&id),
        json!({"command":command,"cwd":cwd}),
    )
    .await?;
    tx.commit().await?;
    let pipe = || {
        if capture {
            Stdio::piped()
        } else {
            Stdio::null()
        }
    };
    let child = Command::new(&argv[0])
        .args(&argv[1..])
        .current_dir(&cwd)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(pipe())
        .stderr(pipe())
        .spawn();
    let (status, code, output) = match child {
        Err(e) => (
            "spawn_failed",
            None,
            json!({"error_kind":e.kind().to_string()}),
        ),
        Ok(mut child) => {
            let stdout = child.stdout.take();
            let stderr = child.stderr.take();
            let wait = async { tokio::try_join!(child.wait(), drain(stdout), drain(stderr)) };
            tokio::select! {
                _=tokio::signal::ctrl_c()=>{let _=child.kill().await;("cancelled",None,Value::Null)},
                result=tokio::time::timeout(Duration::from_secs(seconds),wait)=>match result {
                    Ok(Ok((exit,out,err)))=>(if exit.success(){"passed"}else{"failed"},exit.code(),if capture{json!({"stdout":out,"stderr":err})}else{Value::Null}),
                    Ok(Err(e))=>("io_error",None,json!({"error_kind":e.kind().to_string()})),
                    Err(_)=>{let _=child.kill().await;("timeout",None,Value::Null)}
                }
            }
        }
    };
    let ended = store::now();
    let elapsed = clock.elapsed().as_millis() as i64;
    let mut tx = store.db.begin().await?;
    sqlx::query("UPDATE verification_results SET ended_ms=?,duration_ms=?,exit_code=?,status=?,output=? WHERE id=?")
        .bind(ended).bind(elapsed).bind(code).bind(status).bind((!output.is_null()).then(||output.to_string())).bind(&id).execute(&mut *tx).await?;
    let result = json!({"id":id,"session_id":sid,"command":command,"cwd":cwd,"started_ms":started,"ended_ms":ended,"duration_ms":elapsed,"status":status,"exit_code":code});
    event(
        &mut tx,
        sid,
        "verification",
        "verification.finished",
        Some(&id),
        result.clone(),
    )
    .await?;
    tx.commit().await?;
    Ok(result)
}
async fn drain<R: AsyncRead + Unpin>(reader: Option<R>) -> std::io::Result<Value> {
    let Some(mut reader) = reader else {
        return Ok(Value::Null);
    };
    let mut prefix = vec![];
    let mut total = 0usize;
    let mut buf = [0; 4096];
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        total += n;
        prefix.extend_from_slice(&buf[..n.min(8192 - prefix.len())]);
    }
    Ok(json!({"text":String::from_utf8_lossy(&prefix),"truncated":total>prefix.len()}))
}
pub async fn results(store: &Store, sid: &str) -> Result<Vec<Value>> {
    use sqlx::Row;
    sqlx::query("SELECT * FROM verification_results WHERE session_id=? ORDER BY started_ms,id").bind(sid).fetch_all(&store.db).await?.iter().map(|r|Ok(json!({
        "id":r.get::<String,_>("id"),"command":crate::store::parse(r,"command")?,"cwd":r.get::<String,_>("cwd"),"status":r.get::<String,_>("status"),
        "started_ms":r.get::<i64,_>("started_ms"),"ended_ms":r.get::<Option<i64>,_>("ended_ms"),"duration_ms":r.get::<Option<i64>,_>("duration_ms"),
        "exit_code":r.get::<Option<i32>,_>("exit_code"),"output":r.get::<Option<&str>,_>("output").map(serde_json::from_str::<Value>).transpose()?
    }))).collect()
}
