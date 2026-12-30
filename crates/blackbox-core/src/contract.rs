//! Explicit operator policy. Commands here are comparisons, never instructions to run.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Observe,
    Enforce,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Response {
    Allow,
    Warn,
    RequireApproval,
    Deny,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Info,
    Warning,
    High,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Contract {
    pub version: u32,
    pub mode: Mode,
    pub response: Response,
    pub blocked_tools: Vec<String>,
    pub block_destructive: bool,
    pub cooldown_seconds: i64,
    pub loop_severity: Severity,
    pub allowed: Vec<String>,
    pub restricted: Vec<String>,
    pub protected: Vec<String>,
    pub max_files: Option<usize>,
    pub allow_dependencies: bool,
    pub allow_create: bool,
    pub allow_delete: bool,
    pub forbidden_git: Vec<String>,
    pub allow_git_ref_change: bool,
    pub required: Vec<Vec<String>>,
    pub repeats: usize,
    pub tool_limit: usize,
    pub window_seconds: i64,
}
impl Default for Contract {
    fn default() -> Self {
        Self {
            version: 1,
            mode: Mode::Observe,
            response: Response::Deny,
            blocked_tools: vec![],
            block_destructive: false,
            cooldown_seconds: 60,
            loop_severity: Severity::Warning,
            allowed: vec![],
            restricted: vec![],
            protected: vec![],
            max_files: None,
            allow_dependencies: true,
            allow_create: true,
            allow_delete: true,
            forbidden_git: vec![],
            allow_git_ref_change: true,
            required: vec![],
            repeats: 4,
            tool_limit: 30,
            window_seconds: 300,
        }
    }
}
impl Contract {
    pub fn load(path: &Path) -> Result<Self> {
        let mut data = vec![];
        File::open(path)?.take(65537).read_to_end(&mut data)?;
        ensure!(data.len() <= 65536, "contract exceeds 64 KiB");
        let c: Self = serde_json::from_slice(&data).context("invalid contract JSON")?;
        c.validate()?;
        Ok(c)
    }
    pub fn create(path: &Path) -> Result<Self> {
        let c = Self {
            protected: vec![".github/workflows".into()],
            allow_dependencies: false,
            forbidden_git: vec!["push".into(), "reset".into()],
            ..Self::default()
        };
        let mut file = File::create_new(path).context("choose a new contract file")?;
        file.write_all(&serde_json::to_vec_pretty(&c)?)?;
        Ok(c)
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            (0..=86400).contains(&self.cooldown_seconds),
            "use cooldown_seconds 0..86400"
        );
        ensure!(
            self.blocked_tools.len() <= 128
                && self
                    .blocked_tools
                    .iter()
                    .all(|v| !v.is_empty() && v.len() <= 128),
            "invalid blocked_tools list"
        );
        ensure!(self.version == 1, "unsupported contract version");
        ensure!(
            (2..=100).contains(&self.repeats)
                && (2..=1000).contains(&self.tool_limit)
                && (1..=86400).contains(&self.window_seconds),
            "use repeats 2..100, tool_limit 2..1000 and window_seconds 1..86400"
        );
        for paths in [&self.allowed, &self.restricted, &self.protected] {
            ensure!(
                paths.len() <= 128
                    && paths.iter().all(|p| p.len() <= 1024
                        && !p.contains(['\\', ':', '*', '?', '\0'])
                        && p.split('/')
                            .all(|c| !matches!(c, "" | "." | "..") && !c.ends_with([' ', '.']))),
                "use up to 128 relative paths per rule, with / separators and no wildcards or trailing slash"
            );
        }
        ensure!(
            self.required.len() <= 64
                && self.required.iter().all(|a| !a.is_empty()
                    && !a[0].trim().is_empty()
                    && a.len() <= 1024
                    && a.iter().map(String::len).sum::<usize>() <= 8192),
            "required checks must be nonempty argv arrays (maximum 64 checks, 8192 bytes each)"
        );
        ensure!(
            self.forbidden_git.len() <= 128 && self.forbidden_git.iter().all(|s| valid_op(s)),
            "use lowercase Git subcommands"
        );
        Ok(())
    }
    pub(crate) fn rules(&self, path: &str, change: &str) -> Vec<(&'static str, &'static str)> {
        let mut result = vec![];
        let matches = |paths: &[String]| {
            paths.iter().any(|p| {
                let (p, path) = if cfg!(windows) {
                    (p.to_lowercase(), path.to_lowercase())
                } else {
                    (p.clone(), path.into())
                };
                path == p || path.strip_prefix(&p).is_some_and(|s| s.starts_with('/'))
            })
        };
        if !self.allowed.is_empty() && !matches(&self.allowed) {
            result.push(("outside_scope", "Path is outside all allowed roots"))
        }
        if matches(&self.restricted) {
            result.push(("restricted", "A restricted path changed"))
        }
        if matches(&self.protected) {
            result.push(("protected", "A protected path changed"))
        }
        if !self.allow_dependencies && dependency(path) {
            result.push(("dependency", "Dependency manifest or lockfile changed"))
        }
        if !self.allow_create && change == "created" {
            result.push(("creation", "New files are disallowed"))
        }
        if !self.allow_delete && change == "deleted" {
            result.push(("deletion", "File deletions are disallowed"))
        }
        result
    }
}
pub(crate) fn dependency(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or("").to_ascii_lowercase();
    matches!(
        name.as_str(),
        "cargo.lock"
            | "cargo.toml"
            | "package.json"
            | "package-lock.json"
            | "yarn.lock"
            | "pnpm-lock.yaml"
            | "bun.lock"
            | "bun.lockb"
            | "pyproject.toml"
            | "requirements.txt"
            | "poetry.lock"
            | "uv.lock"
            | "pipfile"
            | "pipfile.lock"
            | "go.mod"
            | "go.sum"
            | "pom.xml"
            | "build.gradle"
            | "build.gradle.kts"
            | "composer.json"
            | "composer.lock"
            | "gemfile"
            | "gemfile.lock"
            | "packages.lock.json"
            | "directory.packages.props"
    ) || name.ends_with(".csproj")
}
fn valid_op(s: &str) -> bool {
    !s.is_empty() && s.len() <= 48 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
}
pub(crate) fn git_operation(argv: &[String]) -> Option<&str> {
    let program = argv.first()?.rsplit(['/', '\\']).next()?;
    if !program.eq_ignore_ascii_case("git") && !program.eq_ignore_ascii_case("git.exe") {
        return None;
    }
    let mut args = argv[1..].iter();
    while let Some(arg) = args.next() {
        if matches!(
            arg.as_str(),
            "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace" | "--config-env"
        ) {
            args.next()?;
        } else if !arg.starts_with('-') {
            return valid_op(arg).then_some(arg);
        }
    }
    None
}

use crate::store::{self, Store};
use serde_json::{Value, json};

pub async fn bind(store: &Store, sid: &str, mut c: Contract) -> Result<Value> {
    c.validate()?;
    // Required commands are for retrospective evaluation only. Never persist
    // arbitrary operator argv in the live admission policy.
    c.required.clear();
    let mut tx = store.begin_active(sid).await?;
    let rules = serde_json::to_string(&c)?;
    sqlx::query("INSERT INTO session_policy VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET rules=excluded.rules")
        .bind(sid).bind(&rules).execute(&mut *tx).await?;
    let summary = json!({"mode":c.mode,"response":c.response,"policy_hash":blake3::hash(rules.as_bytes()).to_hex().to_string()});
    store::event(
        &mut tx,
        sid,
        "guardian",
        "guardian.bound",
        None,
        summary.clone(),
    )
    .await?;
    tx.commit().await?;
    Ok(summary)
}
pub(crate) async fn bound(db: &mut sqlx::SqliteConnection, sid: &str) -> Result<Option<Contract>> {
    let row: Option<String> =
        sqlx::query_scalar("SELECT rules FROM session_policy WHERE session_id=?")
            .bind(sid)
            .fetch_optional(db)
            .await?;
    row.map(|v| serde_json::from_str(&v))
        .transpose()
        .map_err(Into::into)
}

pub fn relative(root: &str, raw: &str) -> Option<String> {
    let path = raw.replace('\\', "/");
    let path = Path::new(&path);
    let rel = if path.is_absolute() {
        path.strip_prefix(root).ok()?
    } else {
        path
    };
    if rel.components().any(|c| {
        !matches!(
            c,
            std::path::Component::Normal(_) | std::path::Component::CurDir
        )
    }) {
        return None;
    }
    let name = rel
        .components()
        .filter_map(|c| {
            if let std::path::Component::Normal(n) = c {
                n.to_str()
            } else {
                None
            }
        })
        .collect::<Vec<_>>()
        .join("/");
    if name.is_empty()
        || name.contains([':', '~', '\0'])
        || name.split('/').any(|c| c.ends_with([' ', '.']))
    {
        None
    } else {
        Some(name)
    }
}
pub fn path_key(path: &str) -> String {
    let name = if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_owned()
    };
    blake3::hash(name.as_bytes()).to_hex().to_string()
}

impl Contract {
    pub(crate) fn decision(
        &self,
        tool: &str,
        args: &Value,
        root: &str,
    ) -> Option<(&'static str, Response)> {
        let mut reason = self
            .blocked_tools
            .iter()
            .any(|v| v == tool)
            .then_some("blocked_tool");
        let check = |raw: &str, change: &str| {
            let Some(path) = relative(root, raw) else {
                return Some("unsafe_path");
            };
            self.rules(&path, change).first().map(|(code, _)| *code)
        };
        let leaf = tool.rsplit("__").next().unwrap_or(tool);
        if matches!(
            leaf,
            "Edit"
                | "Write"
                | "MultiEdit"
                | "edit_file"
                | "write_file"
                | "delete_file"
                | "remove_file"
                | "pre_write_code"
        ) {
            let change = if matches!(leaf, "delete_file" | "remove_file") {
                "deleted"
            } else {
                "modified"
            };
            reason = reason.or_else(|| match input_path(args) {
                Some(path) => check(path, change),
                None => Some("unknown_destination"),
            })
        }
        if matches!(
            leaf,
            "Bash"
                | "Shell"
                | "PowerShell"
                | "run_command"
                | "bash"
                | "powershell"
                | "command"
                | "pre_run_command"
                | "apply_patch"
        ) {
            let cmd = args["command"]
                .as_str()
                .or_else(|| args["CommandLine"].as_str())
                .or_else(|| args["command_line"].as_str())
                .unwrap_or("");
            if leaf == "apply_patch" || cmd.starts_with("*** Begin Patch") {
                let mut seen = false;
                for line in cmd.lines() {
                    for (prefix, kind) in [
                        ("*** Delete File: ", "deleted"),
                        ("*** Add File: ", "created"),
                        ("*** Update File: ", "modified"),
                        ("*** Move to: ", "created"),
                    ] {
                        if let Some(path) = line.strip_prefix(prefix) {
                            seen = true;
                            reason = reason.or_else(|| check(path, kind));
                            if prefix == "*** Move to: " && !self.allow_delete {
                                reason = Some("deletion")
                            }
                        }
                    }
                }
                if !seen {
                    reason = Some("unknown_patch")
                }
            } else {
                for segment in cmd.split([';', '&', '|', '\n']) {
                    let argv: Vec<_> = segment
                        .split_whitespace()
                        .take(64)
                        .map(|s| s.trim_matches(['"', '\'']).to_owned())
                        .collect();
                    let Some(program) = argv.first() else {
                        continue;
                    };
                    let program = program
                        .rsplit(['/', '\\'])
                        .next()
                        .unwrap()
                        .to_ascii_lowercase();
                    let op = git_operation(&argv);
                    if op.is_some_and(|op| self.forbidden_git.iter().any(|s| s == op)) {
                        reason = Some("git_operation")
                    }
                    let delete = matches!(
                        program.as_str(),
                        "del" | "erase" | "rm" | "rm.exe" | "remove-item" | "rd" | "rmdir"
                    ) || op == Some("rm");
                    if delete && !self.allow_delete {
                        reason = Some("deletion")
                    }
                    if self.block_destructive
                        && (delete
                            || matches!(op, Some("reset" | "clean" | "restore"))
                            || matches!(program.as_str(), "format" | "format.com" | "diskpart"))
                    {
                        reason = Some("destructive_command")
                    }
                    if !self.allow_dependencies && install_command(segment) {
                        reason = Some("dependency")
                    }
                }
            }
        }
        reason.map(|why| {
            (
                why,
                if self.mode == Mode::Observe {
                    Response::Warn
                } else {
                    self.response
                },
            )
        })
    }
}
pub(crate) fn input_path(v: &Value) -> Option<&str> {
    [
        "Path",
        "file_path",
        "path",
        "AbsolutePath",
        "TargetFile",
        "FilePath",
        "filePath",
        "file",
        "filePathAbsolute",
        "ImagePath",
    ]
    .iter()
    .find_map(|k| v[k].as_str())
}
pub(crate) fn install_command(s: &str) -> bool {
    let mut words = s.split_whitespace();
    let program = words.next().unwrap_or("").to_ascii_lowercase();
    matches!(
        program.as_str(),
        "npm" | "pnpm" | "yarn" | "bun" | "pip" | "pip3" | "uv" | "cargo" | "poetry" | "dotnet"
    ) && matches!(
        words.next(),
        Some(
            "i" | "install" | "ci" | "add" | "update" | "upgrade" | "remove" | "uninstall" | "sync"
        )
    )
}
