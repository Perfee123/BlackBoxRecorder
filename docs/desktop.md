# BlackBox Recorder for Windows

The desktop app and the `bbr` CLI share a single local SQLite recording store and can run independently. See the [CLI guide](guide.md) and [security overview](../SECURITY.md).

## Build and launch

Install the stable MSVC Rust toolchain, Visual Studio C++ Build Tools, Windows SDK, Git, Node.js 24+, and Microsoft Edge WebView2. From the repository root in PowerShell:

```powershell
Set-Location desktop
npm ci
npm run tauri -- dev
# Production build (NSIS installer under target\release\bundle\nsis)
npm run release
```

To build just the desktop executable without bundling an installer:

```powershell
npm run tauri -- build --no-bundle
```

Run `npm run build` in `desktop` before compiling or testing the Cargo workspace so embedded frontend assets are up to date.

## Workspaces

### Overview
- Displays current session status, Git branch link, live/elapsed duration, an interactive 60-bin activity timeline (click any bar to inspect that time window in Flight Recorder), and a 6-metric summary strip.
- **File activity** breaks down created, modified, deleted, and renamed counts with a clear color legend and clickable top modified files.
- **Recording coverage** tracks content snapshots, verification outcomes, Guardian findings, and client-reported agent activity with direct links to each workspace.

### Projects
- Lightweight sidebar quick switcher (**Ctrl+P**) for fast project switching, plus a dedicated **Manage projects** workspace supporting grid and list layouts, search, sorting, pinning, storage usage, and missing-directory detection.
- Removing a project hides its registration on this device while preserving recordings and leaving source files untouched. Permanently deleting recordings is a separate confirmed action.

### Sessions & History
- Branch-aware session organization for Git repositories (with optional date grouping and custom groups for non-Git projects).
- Quick three-dot actions for renaming, editing descriptions/tags, pinning, viewing details, exporting evidence, or deleting closed sessions.
- **Session details** keeps `Open recording` as the primary action, with inline pencil-icon renaming right next to the session title (`Enter` saves, `Esc` cancels).

### Flight Recorder
- Virtualized event table with live following, pause/resume, sort toggle, configurable column visibility, comfortable/compact row density, and numbered pagination (`Previous · 1 · 2 · 3 · … · Next`).
- **Filter popover** supports combining categories, agent/source, result status, severity, file path, failures only, and snapshots available across the full recording history. Active filters appear as removable chips.
- Event detail dialogs use a fixed header, single scrollable body, expandable size, GitHub-style unified diffs (with collapsible unchanged lines, word wrap, expand modal, and copy), clear snapshot timestamps, and collapsed **Advanced details**.

### Guardian & Proof of Work
- Development safety center showing contract status, enforcement capability, active findings, regression signals, and verification errors.
- Filter findings by type, severity, and local review state (`Active`, `Acknowledged`, `Reviewed`) without erasing underlying evidence.
- **Finding evidence** displays human-readable explanations, recommended next steps, and attached verification command output when recorded.
- **Proof of Work** presents collapsible sections (with Expand/Collapse all), deduplicated changed file counts, real verification command names/exit codes/durations, and separate session vs report-generation timestamps.

### Recovery
- Organized into **Checkpoints**, **Compare changes** (with Swap), and **Journal**.
- Directory tree supports folder checkboxes with indeterminate state, `Select all`, `Deselect all`, and `Select changed` (respecting the 64-file batch limit). Hash-only checkpoints explain why recovery selection is unavailable.
- Unified diff previews include word wrap, full-size expanded modal, and copy controls. Replacements require review, explicit confirmation, and save a safety copy beforehand.

### Git
- Read-only local repository view showing current branch, HEAD commit, detached HEAD status, working tree changes, local branches linked to sessions, recent commits, and remotes (with **Open on GitHub** for recognized GitHub remotes). Never commits, pushes, switches, or modifies branches.

### MCP Manager
- Separate **Registered** and **Discovered** views with search and client/transport filters.
- Server details are organized into **Overview**, **Tools**, **Permissions**, **Traffic**, and **Configuration**, with an expandable full-screen topology dialog supporting pan, zoom, and node inspection.

### Analytics
- Rolling time windows (`Hour`, `Day`, `Week`, `Month`, `Lifetime`) plus UTC custom date ranges.
- Includes activity charts, hourly heatmap, semantic change breakdown, top file types, equal-height **Frequently modified** and **Agent reports** cards with brand icons, session comparisons, and client-side searchable **MCP traffic**.

### Project Memory & Capsules
- **Project Memory** stores private directory-scoped notes with search, category filter, sorting, pinning, copy, and optional manual `stdio` MCP exposure.
- **Capsules** provides a local capsule library alongside focused **Create capsule** and **Import & inspect capsule** dialogs supporting metadata-only or snapshot bundles with local Windows protection or a portable 256-bit key.

### AI Agents, Settings & Help
- **AI Agents** displays official local SVG brand icons, launcher detection, version/capability info, MCP config discovery, and setup instructions.
- **Settings** offers searchable category navigation covering General, Appearance (bundled `Inter Variable` & `JetBrains Mono Variable`, system/light/dark themes, density, font sizes, line numbers, word wrap, reduced motion), Recording, Checkpoints & Recovery, Guardian, AI Agents, MCP, Storage, Privacy & Security, Notifications, Keyboard Shortcuts, and Advanced (diagnostics, open data/logs folder, reset preferences with confirmation).
- **Help** provides searchable workspace guides, troubleshooting tips, shortcuts, and CLI command references.

## Read-only MCP Inventory

The desktop app scans supported local configuration files in read-only mode (skipping symlinks and reparse points) to help you review existing servers:

- **Codex:** `CODEX_HOME/config.toml`, `~/.codex/config.toml`, project `.codex/config.toml`
- **Cursor:** `.cursor/mcp.json`
- **Claude Code:** `~/.claude.json`, project `.mcp.json`
- **GitHub Copilot:** `~/.copilot/mcp-config.json`, `.github/mcp.json`, `.vscode/mcp.json`
- **Google Antigravity / Windsurf:** `~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json`, `~/.gemini/antigravity/mcp_config.json`, `~/.codeium/windsurf/mcp_config.json`

Files are never modified automatically. Registration requires explicit user confirmation.

## Architecture

- **Rust Core (`blackbox-core`):** Recorder loop, SQLite/SQLx WAL store and migrations, Git inspection, checkpoints, verification runner, Guardian rules/analysis, selective recovery, capsules, client adapters, project memory, and MCP gateway.
- **Rust CLI (`blackbox-cli`):** Clap command-line interface producing human-readable, JSON, or JSONL output.
- **Rust Tauri Host (`desktop/src-tauri`):** Typed IPC command handler, native dialogs, window lifecycle, tray icon, and read-only config discovery.
- **Frontend (`desktop/src`):** React 19, strict TypeScript, Vite, Tailwind CSS v4, Radix UI, Zustand, TanStack Query/Virtual, React Flow, Recharts, and locally bundled variable fonts.
