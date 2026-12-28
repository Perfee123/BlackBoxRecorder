# BlackBox Recorder for Windows

The desktop and `bbr` share a recording store and can run independently. See the [CLI guide](guide.md) and [security model](../SECURITY.md).

## Launch and packaging

Install the stable MSVC Rust toolchain, C++ build tools, Windows SDK, Git, Node.js 24 and WebView2. From the repository root, use PowerShell 7.

```powershell
Set-Location desktop
npm ci
npm run tauri -- dev
# After closing the development app
npm run release
```

The [Tauri Windows bundle](https://v2.tauri.app/distribute/windows-installer/) produces a current-user installer under `target\release\bundle\nsis`. Open the locally built setup file, review Windows prompts and select the installation directory. Launch BlackBox Recorder from Start. Uninstall through Windows Installed apps. Back up the recording directory separately. Do not assume a local build has a trusted publisher signature.

For an embedded executable without bundling use `npm run tauri -- build --no-bundle`. Run `npm run build` in `desktop` before workspace Cargo builds or tests. Cargo embeds the existing frontend. The release script builds both the CLI and desktop in the root target directory. Keep any generated WebView2 loader beside the executable.

## Record and inspect

1. Add a trusted project with **Ctrl+O**, or use **Ctrl+P** to search the sidebar project selector. Choose **Manage projects** for editing and removal. The native picker resolves the canonical directory. Display names, icons, recording overrides and removal from the list are local preferences scoped to the store. Removing a project leaves its directory and recordings intact. Open **Manage projects → All recordings** to inspect hidden projects or delete individual closed sessions after reviewing the cleanup preview. Keep the store outside this tree. The default is `%LOCALAPPDATA%\BlackBoxRecorder`. Override it with `BLACKBOX_DATA_DIR` before launch. A second desktop launch focuses the first instance.
2. Name the session and check the recording label and exclusions. Starting records a Git baseline if available and monitors the project even if no agent is connected. Desktop starts one recorder at a time. CLI sessions can also appear in the selector. Stop targets the selected session.
3. Take a checkpoint. Select **Include file contents** if recovery will be needed. Default checkpoints only record hashes. Desktop snapshots use the core 64 MiB capture and 256 MiB stored-content budgets.
4. Use **Flight Recorder** to inspect evidence. Search covers visible metadata, event IDs, source, kind and request IDs. Choose 25, 50, 100 or 200 matches per page. Use `#123` for an exact event ID. Pause freezes the view. Disable Follow latest to preserve a scroll anchor where possible. Export obtains a fresh page and writes plaintext to a new file. Inspect or copy individual events from the context menu.
5. Use **Ctrl+K** for actions, projects, settings and sessions. Enter two or more characters to search indexed event metadata and checkpoints across recordings, plus memory for the selected project. Use **Ctrl+J** to switch sessions and **Ctrl+H** to filter history. Choose **Details** to rename a session locally, inspect its evidence or open a workspace. The recording ID stays the same. **Ctrl+B** toggles navigation. Change or reset bindings under **Settings → Keyboard shortcuts**. Drag the sidebar edge or focus its separator and use the arrow keys. Choose native decorations in Appearance if the [custom title bar](https://v2.tauri.app/learn/window-customization/) conflicts with the preferred snapping or accessibility behavior.
6. Stop normally to finish reconciliation. With tray recording enabled, closing hides an active desktop recording. Left-click the tray icon to return. Right-click to stop the owned recorder or quit. Launch at sign-in opens the UI only.

## Evidence and recovery

- **Overview** groups events in 60 bins, through the latest recorded evidence or current session time, up to one hour. Guardian counts stored violations and decisions. Current connections are inferred from the latest observed gateway events and session state. A selected client is a label.
- **Guardian** reads the bound contract or permissive defaults. Use Paths, Operations, Verification and Limits in Edit contract. Advanced accepts version 1 JSON. Evaluate to persist findings. Bind updates only the selected live session. Required verification argv are intentionally excluded from live rules. Retain a separate policy file for repeat evaluations. Use the [contract schema and examples](guide.md#contracts-and-the-proof-of-work-report). Refresh to review new evidence. Open **Proof of work** to inspect or copy the report. JSON export writes a new plaintext file.
- **Recovery** compares checkpoint manifests in the selected direction. An unknown change can mean an exclusion or unavailable file. Select up to 64 stored files for a fresh preview against current disk contents. The side-by-side and unified views use bounded text samples. Binary and truncated samples cannot show all differences. Pause other writers. Authorize parent creation separately. Confirm only after reviewing every path. The engine rechecks the plan token. A partial batch requires journal review. To undo, preview the single-file safety point and confirm a new restore.
- **AI Agents** reads launcher paths and available file versions without running a client. Check evidence queries reports for the selected session. A report is historical evidence, and a launcher or MCP entry alone cannot establish connection state. Copy a session-specific hook command into a trusted workspace only after backup. Use the CLI for stream piping or select compatible JSONL for import. The app never edits global agent configuration or reads private histories. See [adapter instructions](guide.md#client-adapters).
- **MCP Manager** inspects global and project MCP entries without starting clients or servers. It can register a simple absolute Windows executable with no arguments or environment overrides, or a numeric loopback HTTP endpoint on the /mcp path. Use the registration form for supported transports or import [server JSON](guide.md#configure-mcp-routing) for advanced configurations. Review native prompts before connecting. Set permissions, discovery retries, timeout and concurrent calls. The desktop manages one authenticated loopback listener with one chosen upstream. Configure the client with its URL and matching bearer token. For stdio or multiple upstreams use the CLI. Discovery, transport activity and actual calls have different meanings. The topology shows up to six clients and six tools per selected server. Inspect historical statistics or preview a sanitized mock and copy its separate stdio command.
- **Analytics** uses rolling one-hour, 24-hour, seven-day and 30-day windows or lifetime. Custom dates cover calendar days in UTC. Chart ticks use local time. Session durations sum overlap with the window, including concurrent sessions independently. File counts represent observed changes. The server and tool filters affect MCP totals only. The comparison shows up to 50 recent sessions in the range. Select a bar and session to inspect that time interval.
- **Project Memory** scopes entries to the original directory identity. Add evidence references to a lesson and inspect the session separately. Selecting notes prepares a command for an optional external stdio process. No serving starts automatically.
- **Capsules** exports either a v1 evidence index or a v2 selection from one snapshot. Portable mode accepts the same random 64-digit hexadecimal secret as the CLI, twice on export. Use a secret manager. Local protection requires the Windows profile. Inspect before import. Only a validated v2 archive with a fresh token can add recovery points. Import never extracts or executes code.

### Read-only MCP inventory

The desktop reads bounded local files, including configurations left behind after uninstall. It skips symlinks and Windows reparse points. The inventory only returns source, client, scope, name, transport and translation availability. A matching server ID can refer to another endpoint. Registration rereads the source and prompts for approval. Tool discovery and gateway startup require separate approval and a live session.

- [Codex](https://developers.openai.com/codex/mcp/) uses `CODEX_HOME/config.toml` or `~/.codex/config.toml` and project `.codex/config.toml`.
- [Cursor](https://cursor.com/guides/coding-agent-mcp) uses `.cursor/mcp.json` under the profile or project.
- [Claude Code](https://code.claude.com/docs/en/mcp) uses top-level servers in `~/.claude.json` and project `.mcp.json`.
- [Copilot](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers) checks `~/.copilot/mcp-config.json`, project `.github/mcp.json` and `.vscode/mcp.json`.
- [Antigravity](https://antigravity.google/docs/mcp/?tab=ide) checks `~/.gemini/config/mcp_config.json` and project `.agents/mcp_config.json`. Additional legacy locations include `~/.gemini/antigravity/mcp_config.json` and `~/.codeium/windsurf/mcp_config.json`.

Only standard JSON and TOML are parsed. The reader does not resolve includes, environment variables, remote catalogs or plugin configurations. It reads at most 2 MiB and lists at most 128 entries per source.

## Architecture

React and strict TypeScript render in WebView2. Vite bundles local assets, Inter and Tailwind styles. The component layer follows the shadcn/ui composition pattern with Radix and class-variance-authority. Lucide supplies icons and CSS transitions respect reduced motion. Zustand holds local preferences. TanStack Query caches views, Table renders tool metrics and Virtual windows large lists. React Router uses hash navigation. React Flow and Recharts are loaded by route. The bounded line diff uses diff. Sonner displays results and cmdk handles command search.

The Tauri host accepts a discriminated Serde request via `workspace`. Tokio tasks manage recorder leases, an optional loopback gateway and subscription cancellation. The host transmits a session invalidation signal when the latest event ID changes, at most twice per second. It avoids pushing payloads across a background stream. The timeline reads a bounded page and decrypts only those rows. A single shared store uses SQLx WAL and existing schema migrations. No second database or management HTTP API is created. Some existing results are still dynamic JSON. Rust owns all command validation and policy decisions.

The [desktop queries](../crates/blackbox-core/src/desktop.rs) omit large Git baselines from session listings. Guardian retains the core report limits. The application cache is transient and cancellation prevents obsolete responses from replacing current views. An issued SQLite query may still finish. The project and session selectors load the full lightweight index. This remains a scale limit for exceptionally long histories.

## Dependency review

Windows Cargo metadata and the npm lockfile include MIT, Apache, ISC, BSD, Unicode and other licenses. The locked Rust graph includes MPL-2.0 cssparser, cssparser-macros, dtoa-short, option-ext and selectors. The frontend build toolchain includes MPL-2.0 Lightning CSS and CC-BY-4.0 caniuse-lite. Inter uses OFL-1.1. Review the locked versions, required notices, source availability and WebView2 distribution terms before any redistribution. The application remains MIT. No third-party distribution clearance is implied.
