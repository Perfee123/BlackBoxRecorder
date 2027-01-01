<p align="center">
  <img src="https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/icon.png" alt="BlackBox Recorder" width="88" height="88">
</p>

<h1 align="center">BlackBox Recorder</h1>

<p align="center">The flight recorder for AI-assisted development.</p>

<p align="center">
  <a href="https://github.com/Perfee123/BlackBoxRecorder/releases"><img src="https://img.shields.io/github/v/release/Perfee123/BlackBoxRecorder?include_prereleases&amp;style=flat-square&amp;label=release&amp;labelColor=111111&amp;color=ff4500" alt="Release"></a>
  <a href="https://www.npmjs.com/package/blackboxrecorder-cli"><img src="https://img.shields.io/npm/dm/blackboxrecorder-cli?style=flat-square&amp;label=downloads&amp;labelColor=111111&amp;color=262626" alt="npm downloads"></a>
  <a href="https://github.com/Perfee123/BlackBoxRecorder/blob/main/LICENSE"><img src="https://img.shields.io/github/license/Perfee123/BlackBoxRecorder?style=flat-square&amp;label=license&amp;labelColor=111111&amp;color=262626" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/Perfee123/BlackBoxRecorder/releases">Download</a>
  &nbsp;·&nbsp;
  <a href="#installation">Installation</a>
  &nbsp;·&nbsp;
  <a href="#documentation">Documentation</a>
</p>

---

BlackBox Recorder tracks AI-assisted coding sessions on Windows so you can see what changed, verify what passed or failed, and restore files selectively when something breaks. Everything stays on your machine across the desktop app and the `bbr` CLI.

<p align="center">
  <img src="https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/banner.webp" alt="BlackBox Recorder — The flight recorder for AI-assisted development" width="100%">
</p>

## Installation

Beta builds support **Windows 10 and 11 (x64)**. Native ARM64, macOS, and Linux builds are not available yet. Keep independent backups of important files during the beta.

### Windows Desktop

Download [BlackBoxRecorder_0.1.0_x64-setup.exe](https://github.com/Perfee123/BlackBoxRecorder/releases/download/v0.1.0-beta/BlackBoxRecorder_0.1.0_x64-setup.exe) and run the installer. Release notes and the standalone CLI executable are on the [v0.1.0-beta release page](https://github.com/Perfee123/BlackBoxRecorder/releases/tag/v0.1.0-beta).

### CLI via npm

Requires x64 Node.js and npm on Windows. The package bundles the `bbr` binary and checks its SHA-256 before each run.

```powershell
npm install -g blackboxrecorder-cli
bbr init
bbr doctor
```

`bbr init` creates or migrates the local store (default `%LOCALAPPDATA%\BlackBoxRecorder`, overridable via `BLACKBOX_DATA_DIR`). `bbr doctor` checks store integrity and Git availability. The `0.1.0-beta` package reports binary version `0.1.0` from `bbr --version`.

To uninstall without deleting recordings:

```powershell
npm uninstall -g blackboxrecorder-cli
```

<details>
<summary>Build from source</summary>

Prerequisites: Windows 10/11 (x64), Git, stable Rust (MSVC), Visual Studio C++ Build Tools, and Windows SDK. The desktop app also requires Node.js 24+, npm, and Microsoft Edge WebView2 Runtime.

```powershell
# Desktop executable
npm --prefix desktop ci
npm --prefix desktop run build
cargo build --locked --release -p blackbox-desktop
.\target\release\blackbox-desktop.exe

# Per-user NSIS installer (target\release\bundle\nsis)
npm --prefix desktop run release

# Standalone CLI (bbr)
cargo install --locked --path crates/blackbox-cli
bbr --version
bbr doctor
```

</details>

## Quick Start

**Desktop**

1. Press `Ctrl+O` (or click **Add project**) and select a directory outside the recording store.
2. Press `Ctrl+Shift+S` (or click **Start recording**) to watch file changes and Git state.
3. Capture content snapshots (`Ctrl+Shift+P` → **Include file contents**) before and after important edits.
4. Run verification checks with `bbr verify SESSION -- <command>` to record pass/fail outcomes.
5. Inspect events in **Flight Recorder**, review findings and **Proof of Work** reports in **Guardian**, or preview selective restores in **Recovery**.

**CLI**

Start a foreground recorder in terminal 1:

```powershell
bbr session start --project C:\path\to\project --exclude .venv --exclude node_modules
```

Record checkpoints, run verification checks, evaluate a Guardian policy, and generate a report in terminal 2:

```powershell
$sid = Read-Host 'Session ID'
$before = (bbr checkpoint create $sid --snapshot --json | ConvertFrom-Json).id
bbr verify $sid --capture-output -- python -m unittest -v

$after = (bbr checkpoint create $sid --snapshot --json | ConvertFrom-Json).id
bbr checkpoint diff $before $after
bbr contract evaluate $sid policy.json
bbr session stop $sid
bbr report $sid
```

Use `--json` for structured output, `bbr events watch SESSION --jsonl` for live streaming, and `bbr --help` for the full command reference.

<details>
<summary>Default keyboard shortcuts</summary>

| Shortcut | Action | Shortcut | Action |
| :--- | :--- | :--- | :--- |
| `Ctrl+K` | Global search and commands | `Ctrl+1`–`9` | Switch workspaces |
| `Ctrl+P` | Switch project | `Ctrl+0` | Settings |
| `Ctrl+J` | Switch session | `Ctrl+B` | Toggle sidebar |
| `Ctrl+H` | Session history | `Ctrl+Shift+S` | Start / stop recording |
| `Ctrl+O` | Add project | `Ctrl+Shift+P` | Create checkpoint |
| `Ctrl+R` | Refresh workspace | `F1` | Help |

All shortcuts can be customized in **Settings → Keyboard Shortcuts**.

</details>

## Screenshots

### Overview

![BlackBox Recorder Overview](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/overview.png)

| Flight Recorder | Selective Recovery |
| :---: | :---: |
| [![Flight Recorder event stream](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/flight-recorder.png)](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/flight-recorder.png) | [![Recovery file tree and snapshot viewer](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/recovery.png)](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/recovery.png) |

| MCP Manager & Topology | Analytics & Activity |
| :---: | :---: |
| [![MCP Manager and gateway topology](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/mcp.png)](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/mcp.png) | [![Analytics metrics and activity heatmap](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/analytics.png)](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/analytics.png) |

<details>
<summary>More workspaces</summary>

| AI Agents | Project Memory |
| :---: | :---: |
| [![AI Agents diagnostics and setup](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/agents.png)](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/agents.png) | [![Project Memory notes and restrictions](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/memory.png)](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/memory.png) |

| Settings |
| :---: |
| [![Settings navigation and controls](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/settings.png)](https://raw.githubusercontent.com/Perfee123/BlackBoxRecorder/main/docs/images/settings.png) |

</details>

## Integrations

| Client / Protocol | Evidence Input |
| :--- | :--- |
| **Codex** | Noninteractive JSONL (`codex-import`) and compatible hooks |
| **Claude Code** | Stream JSON and compatible lifecycle/tool hooks |
| **Google Antigravity, Cursor, Windsurf, GitHub Copilot** | Supported lifecycle and tool hook formats |
| **Generic clients** | Explicit BlackBox JSONL bridge |
| **MCP clients** | Routed `stdio` or authenticated loopback HTTP gateway |

Run `bbr client capabilities` for exact adapter support. BlackBox Recorder is independent and not affiliated with any AI provider. Selecting a client label does not establish a live connection or automatically attribute filesystem writes.

## Architecture

BlackBox Recorder is a Rust workspace with a shared local **SQLite** database and a thin **Tauri v2** desktop layer:

```text
BlackBoxRecorder/
├── crates/
│   ├── blackbox-core/    # Engine: recorder, SQLite, Git, checkpoints, Guardian, recovery, MCP gateway
│   └── blackbox-cli/     # `bbr` CLI binary and integration tests
├── desktop/
│   ├── src/              # Tauri WebView2 UI (React 19, TypeScript, Tailwind CSS)
│   └── src-tauri/        # Tauri v2 host, typed IPC commands, native dialogs, and tray
├── docs/                 # Desktop guide, CLI guide, and screenshots
└── examples/             # Disposable PowerShell walkthrough scripts
```

Recording, policy evaluation, encryption, recovery safety checks, Git inspection, and SQL queries live in `blackbox-core` and `desktop/src-tauri`.

## Security & Privacy

- **Local-first:** No cloud sync, no accounts, and no telemetry.
- **Encryption at rest:** New Windows stores protect sensitive captured content (snapshot bytes, memory notes, captured verification args/output, MCP payloads, and server configs) using **AES-256-GCM** with **Windows DPAPI**-wrapped keys.
- **Opt-in capture:** Content snapshots, verification output, MCP payload capture, and note sharing require explicit opt-in.
- **Safe recovery:** Previews validate paths, reject unsafe links, check BLAKE3 hashes, require confirmation, and save a safety copy before replacing files.
- **Read-only Git:** Local Git inspection never commits, pushes, switches, or modifies branches.
- **Honest attribution:** Filesystem events report `Filesystem` (unknown writer) unless backed by a routed gateway call or client report.

See [SECURITY.md](https://github.com/Perfee123/BlackBoxRecorder/blob/main/SECURITY.md) for protection scope, migration, and private vulnerability reporting.

## Documentation

- [Windows Desktop Guide](https://github.com/Perfee123/BlackBoxRecorder/blob/main/docs/desktop.md)
- [CLI & Workflows Guide](https://github.com/Perfee123/BlackBoxRecorder/blob/main/docs/guide.md)
- [GitHub Packages](https://github.com/Perfee123/BlackBoxRecorder/blob/main/docs/github-packages.md)
- [Security & Recovery](https://github.com/Perfee123/BlackBoxRecorder/blob/main/SECURITY.md)
- [Contributing](https://github.com/Perfee123/BlackBoxRecorder/blob/main/CONTRIBUTING.md)
- [Code of Conduct](https://github.com/Perfee123/BlackBoxRecorder/blob/main/CODE_OF_CONDUCT.md)
- [Examples](https://github.com/Perfee123/BlackBoxRecorder/tree/main/examples)

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](https://github.com/Perfee123/BlackBoxRecorder/blob/main/CONTRIBUTING.md) before opening a pull request, and use [SECURITY.md](https://github.com/Perfee123/BlackBoxRecorder/blob/main/SECURITY.md) for security reports.

## Contributors

Thanks to [everyone who has contributed to BlackBox Recorder](https://github.com/Perfee123/BlackBoxRecorder/graphs/contributors).

## Star History

<a href="https://www.star-history.com/#Perfee123/BlackBoxRecorder&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=Perfee123/BlackBoxRecorder&amp;type=Date&amp;theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=Perfee123/BlackBoxRecorder&amp;type=Date" />
    <img alt="BlackBox Recorder star history" src="https://api.star-history.com/svg?repos=Perfee123/BlackBoxRecorder&amp;type=Date" />
  </picture>
</a>

## License

[MIT License](https://github.com/Perfee123/BlackBoxRecorder/blob/main/LICENSE) © 2026 Perfee.
