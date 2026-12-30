//! Metadata-only client inventory. Never start a program or return client options.
use anyhow::{Result, ensure};
use blackbox_core::{
    desktop,
    registry::{Server, Transport},
    store::Store,
};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
};

#[cfg(windows)]
fn version(path: &Path) -> Option<String> {
    use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
    use windows_sys::Win32::Storage::FileSystem::*;
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: both strings are terminated. Storage stays live and sized for the
    // version block until its fixed header has been copied out.
    unsafe {
        let size = GetFileVersionInfoSizeW(name.as_ptr(), null_mut());
        if !(1..=1048576).contains(&size) {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        let mut out = null_mut();
        let mut len = 0;
        if GetFileVersionInfoW(name.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0
            || VerQueryValueW(
                data.as_ptr().cast(),
                [92u16, 0].as_ptr(),
                &mut out,
                &mut len,
            ) == 0
            || out.is_null()
            || (len as usize) < size_of::<VS_FIXEDFILEINFO>()
        {
            return None;
        }
        let v = out.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        let (a, b) = (v.dwFileVersionMS, v.dwFileVersionLS);
        Some(format!(
            "{}.{}.{}.{}",
            a >> 16,
            a & 65535,
            b >> 16,
            b & 65535
        ))
    }
}
#[cfg(not(windows))]
fn version(_: &Path) -> Option<String> {
    None
}
fn local(path: &Path) -> bool {
    path.is_absolute()
        && !path.to_string_lossy().starts_with("//")
        && !path.to_string_lossy().starts_with(r"\\")
}
pub fn clients() -> Value {
    let mut items = blackbox_core::client::capabilities();
    items.as_array_mut().unwrap().push(json!({"adapter":"claude-desktop","source":"mcp_gateway","cli":"Claude Code is separate","desktop":"MCP gateway","reported":["routed MCP requests","responses","errors"],"pre_action":"gateway only","gateway":"requires a configured route"}));
    let path = env::var_os("PATH").unwrap_or_default();
    for c in items.as_array_mut().unwrap() {
        let adapter = c["adapter"].as_str().unwrap();
        if adapter == "generic" {
            continue;
        }
        let names: &[&str] = if adapter == "antigravity" {
            &["agy", "antigravity"]
        } else {
            &[adapter]
        };
        let mut found = env::split_paths(&path)
            .filter(|p| local(p))
            .find_map(|dir| {
                names.iter().find_map(|name| {
                    ["exe", "cmd", "bat"]
                        .iter()
                        .map(|ext| dir.join(format!("{name}.{ext}")))
                        .find(|file| file.is_file())
                })
            });
        if found.is_none()
            && let Some(dir) = env::var_os("LOCALAPPDATA")
        {
            let p = PathBuf::from(dir)
                .join("Programs")
                .join(adapter)
                .join(format!("{adapter}.exe"));
            if local(&p) && p.is_file() {
                found = Some(p)
            }
        }
        if adapter == "claude-desktop" {
            found = env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .map(|p| p.join("AnthropicClaude/Claude.exe"))
                .filter(|p| safe_file(p));
        }
        let codex = adapter == "codex";
        c["launcher"] = json!(found.is_some());
        if let Some(file) = found {
            let package = file
                .parent()
                .unwrap()
                .join("node_modules/@openai/codex/package.json");
            let npm = if codex && safe_file(&package) {
                parse(&package).and_then(|m| m["version"].as_str().map(str::to_owned))
            } else {
                None
            };
            c["version"] = json!(version(&file).or(npm));
            c["path"] = json!(file);
        }
    }
    items
}
pub fn hook_config(root: &Path, store: &Path, adapter: &str) -> Result<Value> {
    let exe = env::current_exe()?.with_file_name("bbr.exe");
    let ready = safe_file(&exe);
    let mut info = json!({"bridge":exe,"ready":ready});
    let Some((dir, name)) = blackbox_core::client::hook_path(adapter) else {
        return Ok(info);
    };
    let path = root.join(dir).join(name);
    info["path"] = json!(path);
    let quote = |p: &Path| -> Result<String> {
        let s = p.to_str().ok_or_else(|| anyhow::anyhow!("Invalid path"))?;
        ensure!(
            local(p)
                && s.chars()
                    .all(|c| c.is_alphanumeric() || " ._:/\\-".contains(c)),
            "Use manual configuration for paths with shell metacharacters"
        );
        Ok(if s.contains(' ') {
            format!("\"{s}\"")
        } else {
            s.into()
        })
    };
    let command = format!(
        "{} --data-dir {} client hook auto {}",
        quote(&exe)?,
        quote(store)?,
        adapter
    );
    let handler = json!({"type":"command","command":command,"timeout":15});
    let mut hooks = json!({});
    let events: &[&str] = match adapter {
        "antigravity" => &[
            "PreInvocation",
            "PreToolUse",
            "PostToolUse",
            "PostInvocation",
        ],
        "claude" => &[
            "SessionStart",
            "PreToolUse",
            "PostToolUse",
            "PostToolUseFailure",
            "Stop",
            "SessionEnd",
        ],
        "codex" => &[
            "SessionStart",
            "PreToolUse",
            "PostToolUse",
            "Stop",
            "SessionEnd",
        ],
        "cursor" => &[
            "sessionStart",
            "preToolUse",
            "postToolUse",
            "postToolUseFailure",
            "stop",
            "sessionEnd",
        ],
        "windsurf" => &[
            "pre_run_command",
            "post_run_command",
            "pre_write_code",
            "post_write_code",
            "pre_mcp_tool_use",
            "post_mcp_tool_use",
            "post_cascade_response",
        ],
        _ => return Ok(info),
    };
    for event in events {
        hooks[*event] = match adapter {
            "antigravity" if event.ends_with("Invocation") => json!([handler]),
            "antigravity" => json!([{"matcher":".*","hooks":[handler]}]),
            "cursor" | "windsurf" => json!([{"command":command}]),
            _ => json!([{"hooks":[handler]}]),
        };
    }
    let preview = match adapter {
        "antigravity" => json!({"blackbox-recorder":hooks}),
        "cursor" => json!({"version":1,"hooks":hooks}),
        _ => json!({"hooks":hooks}),
    };
    let exists = fs::symlink_metadata(&path).is_ok();
    let parsed = if exists && safe_file(&path) {
        parse(&path)
    } else {
        None
    };
    let configured = parsed.as_ref().is_some_and(|v| {
        let group = if adapter == "antigravity" {
            "blackbox-recorder"
        } else {
            "hooks"
        };
        events.iter().all(|k| {
            v[group][*k]
                .as_array()
                .is_some_and(|a| a.contains(&hooks[*k][0]))
        })
    });
    info["configured"] = json!(configured);
    info["can_create"] = json!(!exists && ready);
    info["preview"] = json!(serde_json::to_string_pretty(&preview)?);
    if !ready {
        info["problem"] = json!("The matching bbr.exe is missing beside BlackBox Recorder.")
    } else if exists && !configured {
        info["problem"] = json!(if parsed.is_none() {
            "Config is unreadable or not plain JSON. Review it manually."
        } else {
            "Existing configuration differs. Merge the preview manually and check client trust."
        });
    }
    Ok(info)
}
#[derive(serde::Serialize)]
pub struct Found {
    client: String,
    scope: String,
    pub source: String,
    pub id: String,
    transport: String,
    supported: bool,
    #[serde(skip)]
    pub config: Option<Server>,
}
fn convert(id: &str, v: &Value, base: &Path) -> Option<Server> {
    if id.is_empty()
        || id.len() > 24
        || !id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return None;
    }
    // Only translate literal local endpoints or a native program with no arguments.
    // Unsupported fields may carry authentication or change execution semantics.
    if v.as_object()?.keys().any(|k| {
        !matches!(
            k.as_str(),
            "url" | "serverUrl" | "command" | "type" | "args" | "cwd" | "env"
        )
    }) || v.get("args").is_some_and(|a| a != &json!([]))
        || v.get("env").is_some_and(|a| a != &json!({}))
    {
        return None;
    }
    let transport = if let Some(command) = v.get("command") {
        if v.get("url").is_some()
            || v.get("serverUrl").is_some()
            || v.get("type").is_some_and(|t| t != "stdio" && t != "local")
        {
            return None;
        }
        let exe = PathBuf::from(command.as_str()?);
        let cwd = if let Some(d) = v.get("cwd") {
            PathBuf::from(d.as_str()?)
        } else {
            base.to_owned()
        };
        if !local(&exe) || !local(&cwd) || !exe.extension()?.eq_ignore_ascii_case("exe") {
            return None;
        }
        Transport::Stdio {
            executable: exe,
            cwd,
            args: vec![],
            env: vec![],
        }
    } else {
        if v.get("type")
            .is_some_and(|t| t != "http" && t != "streamable-http")
        {
            return None;
        }
        let url = v.get("url").or_else(|| v.get("serverUrl"))?.as_str()?;
        let port = url
            .strip_prefix("http://127.0.0.1:")
            .or_else(|| url.strip_prefix("http://[::1]:"))?
            .strip_suffix("/mcp")?;
        if port.parse::<u16>().ok()? == 0 {
            return None;
        }
        Transport::Http {
            url: url.into(),
            bearer_env: None,
        }
    };
    Some(Server {
        id: id.into(),
        display_name: id.into(),
        timeout_ms: 30000,
        transport,
    })
}
fn safe_file(path: &Path) -> bool {
    if !local(path) {
        return false;
    }
    for p in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let Ok(m) = fs::symlink_metadata(p) else {
            return false;
        };
        if m.is_symlink() {
            return false;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if m.file_attributes() & 0x400 != 0 {
                return false;
            }
        }
    }
    path.is_file()
}
fn parse(path: &Path) -> Option<Value> {
    let mut s = String::new();
    fs::File::open(path)
        .ok()?
        .take(2_097_153)
        .read_to_string(&mut s)
        .ok()?;
    if s.len() > 2_097_152 {
        return None;
    }
    let s = s.trim_start_matches('\u{feff}');
    if path.extension()?.eq_ignore_ascii_case("toml") {
        serde_json::to_value(toml::from_str::<toml::Value>(s).ok()?).ok()
    } else {
        serde_json::from_str(s).ok()
    }
}
fn inspect(out: &mut Vec<Found>, base: &Path, client: &str, file: &str, scope: &str) {
    let path = base.join(file);
    if !safe_file(&path) {
        return;
    }
    let obj = parse(&path);
    let source = path.to_string_lossy().to_string();
    let mut push = |id: String, transport: &str, config: Option<Server>| {
        out.push(Found {
            client: client.into(),
            scope: scope.into(),
            source: source.clone(),
            id,
            transport: transport.into(),
            supported: config.is_some(),
            config,
        })
    };
    let Some(obj) = obj else {
        push("Unreadable or over 2 MiB".into(), "unknown", None);
        return;
    };
    let Some(servers) = obj
        .get("mcpServers")
        .or_else(|| obj.get("mcp_servers"))
        .or_else(|| obj.get("servers"))
        .and_then(Value::as_object)
    else {
        return;
    };
    for (i, (id, v)) in servers.iter().take(128).enumerate() {
        let kind = if v.get("command").is_some() {
            "stdio"
        } else if v["type"] == "sse" {
            "SSE"
        } else if v.get("url").is_some() || v.get("serverUrl").is_some() {
            "HTTP"
        } else {
            "unknown"
        };
        let name = if id.len() <= 64
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        {
            id.clone()
        } else {
            format!("Hidden name {}", i + 1)
        };
        push(name, kind, convert(id, v, base))
    }
}
pub async fn scan(store: &Store, root: Option<PathBuf>) -> Result<Vec<Found>> {
    let mut out = vec![];
    if let Some(home) = env::var_os("USERPROFILE").map(PathBuf::from) {
        for (client, file) in [
            ("claude", ".claude.json"),
            (
                "claude-desktop",
                "AppData/Roaming/Claude/claude_desktop_config.json",
            ),
            ("cursor", ".cursor/mcp.json"),
            ("copilot", ".copilot/mcp-config.json"),
            ("antigravity", ".gemini/config/mcp_config.json"),
            ("antigravity", ".gemini/antigravity/mcp_config.json"),
            ("windsurf", ".codeium/windsurf/mcp_config.json"),
        ] {
            inspect(&mut out, &home, client, file, "Global")
        }
        let codex = env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".codex"));
        inspect(&mut out, &codex, "codex", "config.toml", "Global")
    }
    if let Some(root) = root {
        ensure!(
            desktop::projects(store)
                .await?
                .contains(&root.to_string_lossy().into_owned()),
            "Select a registered project"
        );
        for (client, file) in [
            ("codex", ".codex/config.toml"),
            ("claude", ".mcp.json"),
            ("cursor", ".cursor/mcp.json"),
            ("copilot", ".github/mcp.json"),
            ("copilot", ".vscode/mcp.json"),
            ("antigravity", ".agents/mcp_config.json"),
        ] {
            inspect(&mut out, &root, client, file, "Project")
        }
    }
    Ok(out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn antigravity_hook_layout_and_manual_merge() -> Result<()> {
        let base = env::temp_dir().join(blackbox_core::store::id());
        fs::create_dir(&base)?;
        let base = blackbox_core::store::project_root(&base)?;
        let info = hook_config(&base, &base, "antigravity")?;
        let preview = info["preview"].as_str().unwrap();
        let config: Value = serde_json::from_str(preview)?;
        let group = &config["blackbox-recorder"];
        assert_eq!(group["PreInvocation"][0]["type"], "command");
        assert_eq!(group["PostToolUse"][0]["matcher"], ".*");
        assert!(
            group["PostToolUse"][0]["hooks"][0]["command"]
                .as_str()
                .unwrap()
                .ends_with("client hook auto antigravity")
        );
        blackbox_core::client::write_project_hook(&base, "antigravity", preview)?;
        assert!(blackbox_core::client::write_project_hook(&base, "antigravity", "{}").is_err());
        assert_eq!(
            hook_config(&base, &base, "antigravity")?["configured"],
            true
        );
        fs::remove_file(base.join(".agents/hooks.json"))?;
        fs::remove_dir(base.join(".agents"))?;
        fs::remove_dir(base)?;
        Ok(())
    }
    #[test]
    fn credentials_and_arguments_are_never_translated() {
        let base = Path::new("test");
        let url = "http://127.0.0.1:8181/mcp";
        assert!(convert("local", &json!({"url":url}), base).is_some());
        for v in [
            json!({"url":url,"headers":{"Authorization":"private"}}),
            json!({"url":"http://127.0.0.1:8181/mcp?key=secret"}),
            json!({"command":"node","args":["key"]}),
            json!({"url":"https://outside.invalid/mcp"}),
        ] {
            assert!(convert("local", &v, base).is_none())
        }
    }
}
