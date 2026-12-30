use crate::files::Policy;
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command};

async fn run(root: &Path, args: &[&str]) -> Result<(bool, Vec<u8>)> {
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(key);
        }
    }
    cmd.current_dir(root)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .args([
            "--no-pager",
            "--no-optional-locks",
            "--git-dir=.git",
            "--work-tree=.",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
            "-c",
            "core.preloadIndex=false",
        ])
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().context("Git executable unavailable")?;
    let mut pipe = child.stdout.take().unwrap().take(4 * 1024 * 1024 + 1);
    tokio::time::timeout(Duration::from_secs(20), async {
        let mut bytes = vec![];
        pipe.read_to_end(&mut bytes).await?;
        ensure!(bytes.len() <= 4 * 1024 * 1024, "Git output exceeded 4 MiB");
        Ok((child.wait().await?.success(), bytes))
    })
    .await
    .context("Git inspection timed out")?
}

async fn local_config(root: &Path) -> Result<Option<&'static str>> {
    let marker = root.join(".git");
    if !marker.try_exists()? {
        return Ok(Some("selected directory has no .git"));
    }
    if !std::fs::symlink_metadata(&marker)?.is_dir() || dunce::canonicalize(&marker)? != marker {
        return Ok(Some("external Git directory"));
    }
    let (ok, keys) = run(
        root,
        &[
            "config",
            "--local",
            "--no-includes",
            "--name-only",
            "--list",
        ],
    )
    .await?;
    ensure!(ok, "Git could not read the local configuration");
    if String::from_utf8_lossy(&keys).lines().any(|k| {
        [
            "filter.",
            "include.",
            "includeif.",
            "core.worktree",
            "extensions.worktreeconfig",
        ]
        .iter()
        .any(|p| k.to_lowercase().starts_with(p))
    }) {
        return Ok(Some(
            "repository has external filters, includes or worktree configuration",
        ));
    }
    Ok(None)
}
pub(crate) async fn refs(root: &Path) -> Result<(Option<String>, Option<String>)> {
    if let Some(reason) = local_config(root).await? {
        anyhow::bail!(reason)
    }
    read_refs(root).await
}
async fn read_refs(root: &Path) -> Result<(Option<String>, Option<String>)> {
    let (ok, head) = run(root, &["rev-parse", "--verify", "HEAD"]).await?;
    let head = ok.then(|| String::from_utf8_lossy(&head).trim().to_owned());
    let (ok, branch) = run(root, &["symbolic-ref", "--quiet", "--short", "HEAD"]).await?;
    let branch = ok.then(|| String::from_utf8_lossy(&branch).trim().to_owned());
    ensure!(
        head.is_some() || branch.is_some(),
        "unable to read Git refs"
    );
    Ok((head, branch))
}
pub async fn inspect(root: &Path, policy: &Policy) -> Result<Value> {
    if let Some(reason) = local_config(root).await? {
        return Ok(json!({"available":false,"reason":reason}));
    }
    let (head, branch) = read_refs(root).await?;
    let mut args = vec![
        "status",
        "--porcelain=v1",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        "--ignore-submodules=all",
        "--",
        ".",
    ];
    let exclusions: Vec<_> = policy
        .patterns()
        .flat_map(|p| {
            [
                format!(":(exclude,icase,glob)**/{p}"),
                format!(":(exclude,icase,glob)**/{p}/**"),
            ]
        })
        .collect();
    args.extend(exclusions.iter().map(String::as_str));
    let (ok, output) = run(root, &args).await?;
    ensure!(
        ok,
        "Git status failed; inspect repository permissions and ownership"
    );
    let mut changes = vec![];
    for line in output.split(|&c| c == 0).filter(|s| s.len() >= 4) {
        let path = std::str::from_utf8(&line[3..]).context("non-UTF-8 Git path")?;
        if !path.split('/').any(|p| policy.excluded(p)) {
            changes.push(
                json!({"path":path,"index":char::from(line[0]),"worktree":char::from(line[1])}),
            );
        }
    }
    let staged = numstat(root, true, &exclusions).await?;
    let unstaged = numstat(root, false, &exclusions).await?;
    Ok(
        json!({"available":true,"root":root,"head":head,"branch":branch,"changes":changes,"staged":staged,"unstaged":unstaged}),
    )
}

async fn numstat(root: &Path, staged: bool, excludes: &[String]) -> Result<Vec<Value>> {
    let mut args = vec![
        "diff",
        "--numstat",
        "-z",
        "--no-textconv",
        "--no-ext-diff",
        "--no-renames",
        "--ignore-submodules=all",
    ];
    if staged {
        args.push("--cached");
    }
    args.extend(["--", "."]);
    args.extend(excludes.iter().map(String::as_str));
    let (ok, bytes) = run(root, &args).await?;
    ensure!(ok, "Git diff inspection failed");
    let mut changes = vec![];
    for record in bytes.split(|&b| b == 0).filter(|r| !r.is_empty()) {
        let mut fields = std::str::from_utf8(record)?.splitn(3, '\t');
        let added = fields.next().context("missing addition count")?;
        let removed = fields.next().context("missing deletion count")?;
        let path = fields.next().context("missing diff path")?;
        changes.push(json!({"path":path,"added_lines":added.parse::<u64>().ok(),"removed_lines":removed.parse::<u64>().ok(),"binary":added=="-"}));
    }
    Ok(changes)
}

fn parse_github_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches(".git");
    if let Some(rest) = trimmed.strip_prefix("https://github.com/") {
        let mut parts = rest.split('/');
        let owner = parts.next()?;
        let repo = parts.next()?;
        if !owner.is_empty() && !repo.is_empty() && parts.next().is_none() {
            return Some(format!("https://github.com/{owner}/{repo}"));
        }
    }
    if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        let mut parts = rest.split('/');
        let owner = parts.next()?;
        let repo = parts.next()?;
        if !owner.is_empty() && !repo.is_empty() && parts.next().is_none() {
            return Some(format!("https://github.com/{owner}/{repo}"));
        }
    }
    None
}

/// Read-only repository overview for the desktop Git workspace.
pub async fn overview(root: &Path) -> Result<Value> {
    if !root.exists() {
        return Ok(json!({"available": false, "reason": "Project directory not found on disk"}));
    }
    if let Some(reason) = local_config(root).await? {
        return Ok(json!({"available": false, "reason": reason}));
    }
    let (head, branch) = read_refs(root).await.unwrap_or((None, None));
    let detached = branch.is_none() && head.is_some();

    let mut changes = vec![];
    if let Ok((true, output)) = run(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=all",
        ],
    )
    .await
    {
        for line in output.split(|&c| c == 0).filter(|s| s.len() >= 4) {
            if let Ok(path) = std::str::from_utf8(&line[3..]) {
                let idx = char::from(line[0]);
                let wt = char::from(line[1]);
                let status = if idx == '?' && wt == '?' {
                    "untracked"
                } else if idx == 'A' || wt == 'A' {
                    "added"
                } else if idx == 'D' || wt == 'D' {
                    "deleted"
                } else {
                    "modified"
                };
                changes.push(json!({
                    "path": path,
                    "index": idx.to_string(),
                    "worktree": wt.to_string(),
                    "status": status,
                }));
            }
        }
    }

    let mut commits = vec![];
    if let Ok((true, log)) = run(
        root,
        &[
            "log",
            "-n",
            "25",
            "--format=%H%x1f%h%x1f%s%x1f%an%x1f%at%x1e",
        ],
    )
    .await
    {
        for rec in String::from_utf8_lossy(&log).split('\x1e') {
            let rec = rec.trim();
            if rec.is_empty() {
                continue;
            }
            let parts: Vec<&str> = rec.split('\x1f').collect();
            if parts.len() >= 5 {
                commits.push(json!({
                    "hash": parts[0],
                    "short": parts[1],
                    "subject": parts[2],
                    "author": parts[3],
                    "at_ms": parts[4].parse::<i64>().unwrap_or(0) * 1000,
                }));
            }
        }
    }

    let mut branches = vec![];
    if let Ok((true, out)) = run(
        root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:short)%x1f%(objectname:short)%x1f%(committerdate:unix)%x1f%(HEAD)",
            "refs/heads",
        ],
    )
    .await
    {
        for line in String::from_utf8_lossy(&out).lines() {
            let parts: Vec<&str> = line.split('\x1f').collect();
            if parts.len() >= 4 {
                branches.push(json!({
                    "name": parts[0],
                    "commit": parts[1],
                    "at_ms": parts[2].parse::<i64>().unwrap_or(0) * 1000,
                    "current": parts[3].trim() == "*",
                }));
            }
        }
    }

    let mut remotes = vec![];
    let mut github_url: Option<String> = None;
    if let Ok((true, out)) = run(root, &["remote", "-v"]).await {
        let mut seen = std::collections::BTreeSet::new();
        for line in String::from_utf8_lossy(&out).lines() {
            let mut cols = line.split_whitespace();
            let Some(name) = cols.next() else { continue };
            let Some(url) = cols.next() else { continue };
            if !seen.insert(name.to_owned()) {
                continue;
            }
            let gh = parse_github_url(url);
            if github_url.is_none() && (name == "origin" || gh.is_some()) {
                github_url = gh.clone();
            }
            remotes.push(json!({
                "name": name,
                "url": url,
                "github": gh,
            }));
        }
    }

    Ok(json!({
        "available": true,
        "root": root,
        "head": head,
        "branch": branch,
        "detached": detached,
        "changes": changes,
        "commits": commits,
        "branches": branches,
        "remotes": remotes,
        "github_url": github_url,
    }))
}
