<p align="center">
  <img src="docs/images/icon.png" alt="BlackBox Recorder icon" width="100" height="100">
</p>

<h1 align="center">BlackBox Recorder</h1>

<p align="center">
  <strong>The open-source flight recorder for AI-assisted development.</strong><br>
  Local-first timeline, verified checkpoints, Guardian contracts, MCP routing, and selective file recovery for Windows.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-ff4500?style=flat-square" alt="MIT License"></a>
  <a href="https://www.rust-lang.org/"><img src="https://img.shields.io/badge/Rust-stable-1a1a1a?style=flat-square&logo=rust&logoColor=f5f5f5" alt="Rust stable"></a>
  <a href="#installation"><img src="https://img.shields.io/badge/Windows-10%20%7C%2011-1a1a1a?style=flat-square&logo=windows&logoColor=f5f5f5" alt="Windows 10/11"></a>
  <a href="https://v2.tauri.app/"><img src="https://img.shields.io/badge/Desktop-Tauri%20v2-1a1a1a?style=flat-square&logo=tauri&logoColor=f5f5f5" alt="Tauri v2"></a>
  <a href="https://github.com/Perfee123/BlackBoxRecorder/stargazers"><img src="https://img.shields.io/github/stars/Perfee123/BlackBoxRecorder?style=flat-square&color=ff4500" alt="GitHub stars"></a>
  <a href="https://github.com/Perfee123/BlackBoxRecorder/issues"><img src="https://img.shields.io/github/issues/Perfee123/BlackBoxRecorder?style=flat-square&color=262626" alt="GitHub issues"></a>
</p>

<p align="center">
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#cli-usage">CLI</a> ·
  <a href="#security--privacy">Security</a> ·
  <a href="#documentation">Docs</a>
</p>

---

When a test starts failing after an AI-assisted coding session, find the exact check that broke, trace it back to the files that changed, inspect stored snapshots, and recover selectively without guessing.

BlackBox Recorder stores all evidence locally in a single SQLite database shared by the **Windows desktop app** and the **`bbr` CLI** — with no cloud account, no telemetry, and AES-256-GCM + Windows DPAPI protection for sensitive content.

<p align="center">
  <img src="docs/images/banner.webp" alt="BlackBox Recorder — The open-source flight recorder for AI-assisted development" width="100%">
</p>

## Screenshots

### Overview

![BlackBox Recorder Overview](docs/images/overview.png)

### Flight Recorder

![BlackBox Recorder Flight Recorder](docs/images/flight-recorder.png)

### More Workspaces

|                                 MCP Manager & Gateway Topology                                  |                                       Analytics & Activity                                       |
| :---------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------: |
| [![MCP Manager with registered servers and topology](docs/images/mcp.png)](docs/images/mcp.png) | [![Analytics chart, metrics, and heatmap](docs/images/analytics.png)](docs/images/analytics.png) |

|                                   Selective Recovery & File Browser                                   |                                         AI Agents Setup                                          |
| :---------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------: |
| [![Recovery workspace with file tree and viewer](docs/images/recovery.png)](docs/images/recovery.png) | [![AI Agents diagnostics and integration setup](docs/images/agents.png)](docs/images/agents.png) |

|                                        Project Memory                                        |                                              Settings                                              |
| :------------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------------------: |
| [![Project Memory lessons and restrictions](docs/images/memory.png)](docs/images/memory.png) | [![Settings category navigation and controls](docs/images/settings.png)](docs/images/settings.png) |

## Features

| Workspace           | Capabilities                                                                                                                                                                                                                         |
| :------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**        | Session duration timer, 60-minute activity histogram, 4 primary metrics, file activity breakdown, recording coverage, checkpoints, and recent sessions.                                                                              |
| **Flight Recorder** | Full-width developer event table with live following, category chips, search by path/tool/`#id`, honest attribution (`Filesystem` vs client-reported vs gateway-observed), and modal event detail inspector with GitHub-style diffs. |
| **Guardian**        | Development contracts with allowed, protected, and restricted paths, required verification checks, violation detection, and structured Proof of Work reports (copy & JSON export).                                                   |
| **Recovery**        | Searchable content snapshots, side-by-side and unified comparisons, bulk selection, two-pane recovery preview with conflict detection, safety copies, and recovery journal.                                                          |
| **MCP Manager**     | Separate Registered and Discovered views, native file/folder pickers, routing limits, per-tool permissions, connection topology, request history, and latency/error tracking.                                                        |
| **Analytics**       | Time-series activity charts, hourly heatmap, change breakdown, top file types, session comparisons, and MCP error rates with click-to-inspect drilldown.                                                                             |
| **Project Memory**  | Scoped notes (`lesson`, `approach`, `restriction`, `fix`, `error`) per project identity with optional selective `stdio` MCP exposure.                                                                                                |
| **Capsules**        | Export and inspect portable evidence bundles (metadata-only or selected snapshots) with optional local DPAPI or portable 256-bit encryption.                                                                                         |
| **AI Agents**       | Launcher detection, configuration inspection, connection evidence tests, and integration setup for Codex, Claude Code, Google Antigravity, Cursor, Windsurf, GitHub Copilot, and generic JSONL bridges.                              |

## Installation

### Prerequisites (Windows)

- Windows 10 or 11 (x64)
- Git, stable Rust (MSVC toolchain), Visual Studio C++ Build Tools, Windows SDK
- For the desktop app: Node.js 24+, npm, and Microsoft Edge WebView2 Runtime

### Windows Desktop App

```powershell
npm --prefix desktop ci
npm --prefix desktop run build
cargo build --locked --release -p blackbox-desktop
.\target\release\blackbox-desktop.exe
```

To build a per-user NSIS installer under `target\release\bundle\nsis`:

```powershell
npm --prefix desktop run release
```

### Standalone CLI (`bbr`)

```powershell
cargo install --locked --path crates/blackbox-cli
bbr --version
bbr doctor
```

The default Windows store is `%LOCALAPPDATA%\BlackBoxRecorder`. Set `BLACKBOX_DATA_DIR` to use a separate private directory outside your project.

## Quick Start

1. Press **Ctrl+O** (or click **Add project**) and choose a local project folder outside the recording store.
2. Click **Start recording** (or press **Ctrl+Shift+S**) to create a session and begin watching file changes and Git state.
3. Capture content-enabled checkpoints (**Ctrl+Shift+P** → check **Include file contents**) before and after significant edits.
4. Run trusted verification commands (`bbr verify SESSION -- <command>`) to record independent pass/fail outcomes.
5. Inspect events in **Flight Recorder**, review contract violations and generate **Proof of Work** in **Guardian**, or preview selective restores in **Recovery**.

### Default Keyboard Shortcuts

| Shortcut | Action                   | Shortcut       | Action                 |
| :------- | :----------------------- | :------------- | :--------------------- |
| `Ctrl+K` | Global search & commands | `Ctrl+1`–`9`   | Switch workspaces      |
| `Ctrl+P` | Switch project           | `Ctrl+0`       | Settings               |
| `Ctrl+J` | Switch session           | `Ctrl+B`       | Toggle sidebar         |
| `Ctrl+H` | Session history          | `Ctrl+Shift+S` | Start / stop recording |
| `Ctrl+O` | Add project              | `Ctrl+Shift+P` | Create checkpoint      |
| `Ctrl+R` | Refresh workspace        | `F1`           | Help                   |

All shortcuts can be customized in **Settings → Keyboard Shortcuts**.

## CLI Usage

Start a foreground recorder in terminal 1:

```powershell
bbr session start --project C:\path\to\project --exclude .venv --exclude node_modules
```

Record checkpoints, verification checks, Guardian evaluation, and a Proof of Work report in terminal 2:

```powershell
$sid = Read-Host 'Session ID'
$before = (bbr checkpoint create $sid --snapshot --json | ConvertFrom-Json).id
bbr verify $sid --capture-output -- python -m unittest -v

# Make edits, then compare and report
$after = (bbr checkpoint create $sid --snapshot --json | ConvertFrom-Json).id
bbr checkpoint diff $before $after
bbr contract evaluate $sid policy.json
bbr session stop $sid
bbr report $sid
```

Use `--json` for structured output, `bbr events watch SESSION --jsonl` for live streaming, and `bbr --help` for full command documentation.

## Supported Integrations

| Integration                                              | Evidence Input                                                                     |
| :------------------------------------------------------- | :--------------------------------------------------------------------------------- |
| **Codex**                                                | Noninteractive JSONL (`codex-import`) and compatible hooks                         |
| **Claude Code**                                          | Stream JSON and compatible lifecycle/tool hooks                                    |
| **Google Antigravity, Cursor, Windsurf, GitHub Copilot** | Supported lifecycle and tool hook formats                                          |
| **Generic clients**                                      | Explicit BlackBox JSONL bridge                                                     |
| **MCP clients**                                          | Tools routed through the configured `stdio` or authenticated loopback HTTP gateway |

Run `bbr client capabilities` to inspect exact adapter support. BlackBox Recorder is an independent open-source project and is not affiliated with any AI provider. Selecting a client label does **not** establish a live connection or identify the writer of disk changes.

## Security & Privacy

- **Local-only:** No cloud sync, no accounts, and no recorder telemetry.
- **Encryption at rest:** New Windows stores protect sensitive fields (snapshot bytes, memory bodies, captured verification args/output, MCP payloads, and server configs) using per-value **AES-256-GCM** with **Windows DPAPI**-wrapped keys. Operational metadata (paths, timestamps, tool names, hashes) remains visible.
- **Opt-in capture:** Content snapshots, command arguments/output, MCP payload capture, and note sharing are explicit opt-in choices.
- **Safe recovery:** Previews reject stale tokens, symlinks, hard links, and unsafe paths; replacements stage an exclusive sibling file, verify BLAKE3 hashes, and save a safety copy before handle-relative publication.
- **Honest attribution:** Filesystem observations are marked as _unknown writer_ unless independently supported by a routed gateway call or client report.

See [SECURITY.md](SECURITY.md) for the complete threat model and recovery boundary.

## Project Structure

```text
BlackBoxRecorder/
├── crates/
│   ├── blackbox-core/    # Recorder, SQLite store, checkpoints, Guardian, recovery, MCP gateway
│   └── blackbox-cli/     # `bbr` CLI binary and integration tests
├── desktop/
│   ├── src/              # React 19 + TypeScript + Tailwind CSS desktop UI
│   └── src-tauri/        # Tauri v2 host, IPC commands, native dialogs, and tray
├── docs/                 # Desktop guide, CLI guide, and screenshots
└── examples/             # Disposable PowerShell walkthrough scripts
```

## Documentation

- [Windows Desktop Guide](docs/desktop.md)
- [CLI & Workflows Guide](docs/guide.md)
- [Security & Recovery Model](SECURITY.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and follow [SECURITY.md](SECURITY.md) for private vulnerability disclosures.

## License

Licensed under the [MIT License](LICENSE) © 2026 Perfee.

---

<p align="center">
  <img src="docs/images/icon.png" alt="BlackBox Recorder" width="28" height="28"><br>
  <sub>Built for transparent, recoverable AI-assisted engineering.</sub>
</p>
