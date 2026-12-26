# BlackBoxRecorder

**Let your AI code. Keep your project under control.**

BlackBoxRecorder is a local flight recorder for AI-assisted development. Start it in a project you select, keep working in your coding client, and inspect what changed. A session combines filesystem observations, a Git baseline, checkpoints, authorized verification commands and the MCP traffic routed through BlackBoxRecorder. Each event identifies its source.

## Build on Windows

Install stable Rust with a working native linker and C compiler for bundled SQLite. Install Git for repository inspection. Run the following from the workspace in PowerShell.

```powershell
cargo build --locked --workspace
.\target\debug\bbr.exe --help
.\target\debug\bbr.exe doctor
```

To put the `bbr` executable on Cargo's binary path, use `cargo install --locked --path crates/blackbox-cli`. The CLI stores data under `%LOCALAPPDATA%\BlackBoxRecorder` on Windows. Set `BLACKBOX_DATA_DIR` or pass the global `--data-dir` option to select another private directory.

## Run the demonstration

```powershell
cargo build --locked --workspace --bins --examples
.\examples\demo.ps1
```

The script creates a fresh temporary Git project with an existing untracked file. It starts a foreground recorder in a child process, edits that file, compares two content checkpoints, runs a verification command and sends MCP requests through the real stdio gateway. It checks the returned tool data, a deliberate tool failure and the persisted events. The final JSON includes the temporary recording directory and session ID for inspection. The script leaves those artifacts available.

## Record a project

In one terminal, select the project and start the recorder. Copy the ID from its first JSON line. Keep that process running during development.

```powershell
$bbr = (Resolve-Path .\target\debug\bbr.exe).Path
& $bbr session start --project C:\work\sample --client codex --exclude 'customer-*'
```

In a second terminal, use the same data directory. The optional client label describes the session. Filesystem events carry `filesystem` provenance regardless of that label.

```powershell
$bbr = (Resolve-Path .\target\debug\bbr.exe).Path
$sid = (Read-Host 'Session ID')
& $bbr session inspect $sid --live
$before = (& $bbr checkpoint create $sid --snapshot | ConvertFrom-Json).id
# Make an authorized edit in the selected project.
$after = (& $bbr checkpoint create $sid --snapshot | ConvertFrom-Json).id
& $bbr checkpoint diff $before $after
& $bbr verify $sid --record-args --capture-output -- cargo test
& $bbr results $sid
& $bbr events list $sid --after 0 --limit 100
& $bbr session stop $sid
& $bbr session list
```

| Command | Evidence or action |
| --- | --- |
| `init`, `doctor`, `status` | Apply migrations, check SQLite integrity and Git availability, or show store location and session counts. |
| `session inspect ID --live` | Compare stored and current Git status. Index and worktree columns use Git porcelain codes. Separate staged and unstaged line counts include binary-file indicators. |
| `events watch ID --after N` | Tail versioned JSON Lines starting after an event ID. Use Ctrl+C to stop tailing. |
| `checkpoint create ID`, `checkpoint list ID`, `checkpoint inspect CHECKPOINT` | Create a hash manifest or inspect its paths, hashes, sizes, content availability and capture issues. |
| `verify ID -- PROGRAM ARG...` | Run an explicit executable in the selected project. Record timing, program, argument count and exit status. `--record-args` and `--capture-output` retain literal arguments and up to 8 KiB per output stream. A failed check gives the CLI a nonzero exit. |
| `mcp servers`, `mcp enable ID`, `mcp disable ID` | Inspect registry entries or control eligibility for future connections. |
| `mcp status SESSION` | Show the last observed connection event for each client gateway and upstream. |

Stopping a session requests a final filesystem scan. The foreground process exits after that scan commits. Ctrl+C in the recorder also flushes and closes it. An OS file lease identifies the live owner. After a crash, the next store open marks abandoned sessions interrupted and unfinished requests or verification runs as having unknown outcomes. On interruption, the closure timestamp is the time BlackBoxRecorder detected it.

## Configure MCP routing

Register only a server you intend to run. Registration stores configuration locally. Each gateway invocation requires one or more explicit `--server ID` selections. A stdio entry uses an absolute executable, argument array and absolute working directory. On Windows, use a native `.exe`. Any extra environment names in `env` are resolved when connecting. Keep secret values out of configuration files and argument lists.

```json
{
  "id": "lab",
  "display_name": "Local test lab",
  "timeout_ms": 5000,
  "transport": {
    "type": "stdio",
    "executable": "C:\\work\\BlackBoxRecorder\\target\\debug\\examples\\lab.exe",
    "args": [],
    "cwd": "C:\\work\\sample",
    "env": []
  }
}
```

```powershell
& $bbr mcp add .\lab.json
& $bbr mcp tools $sid --server lab
& $bbr mcp start $sid --server lab
```

Configure the last command as a **stdio MCP server** in a client, using the absolute binary path. Reserve stdout for the protocol. Each connection gets its own upstream peers and correlation IDs. Tool aliases combine the server ID, two underscores and the upstream tool name, for example `lab__echo`. Discovery runs on first use and remains fixed for that connection. Tool execution errors and JSON-RPC errors retain their respective protocol representations. A timeout or cancellation ends the local wait. The upstream may already have performed the operation.

For an HTTP upstream, supply a numeric loopback URL and optionally the **name** of an environment variable containing a bearer token.

```json
{
  "id": "local-http",
  "display_name": "Local HTTP tools",
  "transport": {
    "type": "http",
    "url": "http://127.0.0.1:9000/mcp",
    "bearer_env": "LOCAL_MCP_TOKEN"
  }
}
```

For downstream Streamable HTTP, set a random bearer token of at least 32 bytes in the listener process environment. Configure the client with the corresponding bearer header. The SDK checks the Host and supplied Origin against the listener address. The route is `/mcp`. Upstream HTTP uses numeric loopback addresses with redirects, proxies and session-expiry replay disabled. [MCP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

```powershell
$env:BLACKBOX_HTTP_TOKEN = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
& $bbr mcp start $sid --server lab --listen 127.0.0.1:8181
```

MCP request events include the client name when provided, gateway, downstream ID, upstream tool, timestamps, duration, status and serialized parameter/result sizes. These sizes exclude transport framing. They measure neither model tokens nor billing. Supply `--record-payloads` to retain bounded payloads. `--redact-key NAME` adds case-insensitive sensitive keys, and `--payload-bytes N` controls the per-payload limit. Oversized payloads receive an omission marker.

## Codex integration

Explicitly pipe a Codex non-interactive invocation into the importer. It reads only stdin and appends evidence to the selected running session. Run Codex from the project you want its report associated with.

```powershell
codex exec --json 'Run the checks for this change' | & $bbr client codex-import $sid
```

The adapter projects thread and turn lifecycle events, command item IDs, command hashes and reported exit codes. It discards assistant messages, command output and raw command text. Timestamps reflect import time. Lines above 1 MiB are counted as skipped. Re-importing the same stream appends another observation. An independently executed `bbr verify` produces separate verification evidence. [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive/)

### Reproduce the live calculator check

On Windows, use PowerShell 7, Python 3, Git and a signed-in Codex CLI. This optional test sends a temporary calculator project to the configured Codex service and uses the account's model access.

```powershell
cargo build --workspace
cargo build --workspace --examples
pwsh -NoProfile -File .\examples\codex-calculator.ps1
```

The script creates a temporary repository, starts `bbr`, snapshots a broken calculator and records its failing Python tests. It asks Codex to call a local echo tool and fix the implementation. Codex uses workspace-write approval review and per-invocation MCP settings. The script imports the real JSONL, hashes the test file to check it was preserved, runs the tests independently, compares checkpoints and reopens the stopped session. Raw Codex output is retained separately in the printed temporary directory. It can contain more information than the projected events in SQLite.

A Windows run with Codex CLI 0.179.0 recorded two failing assertions across three tests before the edit and all three tests passing afterward. Only `calculator.py` changed in the checkpoint comparison. The gateway recorded one successful echo from the real Codex client. The importer retained seven lifecycle and command events in that run. Event counts can vary with the client's approach. The script exercises the documented per-tool approval setting for the echo fixture. [Codex MCP configuration](https://developers.openai.com/codex/mcp/)

## Architecture and limits

- **Storage.** The two-crate Cargo workspace keeps the Clap interface separate from the Rust recording engine. SQLx applies embedded migrations to SQLite. Related writes use transactions, with WAL for concurrent readers. The default database page ceiling is about 1 GiB with 4 KiB pages. WAL files and lease markers use additional space. The store requires a separate directory tree from the selected project.
- **Observation.** Nonrecursive notify watches cover eligible directories. A 200 ms reconciliation tick coalesces bursts, and a periodic scan catches missed notifications. BLAKE3 hashes determine content changes. A paired native rename can produce a rename event. Other renames appear as deletion and creation. Short-lived intermediate states can disappear between observations.
- **Boundaries.** Exclusions match path components case-insensitively. Defaults cover VCS metadata, build outputs, dependency caches, common credential directories, keys and environment files. The scanner opens children relative to directory handles, skips symlinks and Windows reparse points, and omits multiply linked files. Scans cap regular files at 16 MiB, directory depth at 128 and eligible entries at 50,000. Add project-specific exclusions for private filenames. [Default patterns](crates/blackbox-core/src/files.rs)
- **Checkpoints.** Hash-only is the default. `--snapshot` stores deduplicated bytes in SQLite. Two passes compare hashes and file availability. Changes detected during capture are reported as issues, and comparisons mark uncertain paths unknown. Capture spans time across files. Default in-memory capture and total blob budgets are 64 and 256 MiB, adjustable with `--capture-mib` and `--store-mib`. Exceeding a budget rejects the checkpoint. New files written after a scan has completed belong to a later observation.
- **Git.** Inspection uses optional locks disabled, ignores submodules and external diff programs, and records pre-existing dirty paths as baseline evidence. A missing Git executable, linked worktree or unsupported filter/include configuration produces an unavailable baseline with a reason. Choose the repository root for Git inspection. Line counts summarize differences without storing raw source patches.
- **MCP scope.** Stage 1 routes tools over negotiated 2025-03-26, 2025-06-18 and 2025-11-25 downstream protocols. Discovery supports bounded upstream pagination. Resources, prompts, task handles, sampling, elicitation, dynamic catalog updates and progress forwarding are outside this gateway's advertised tool service. A new connection refreshes the catalog. An operator can reconnect a failed server explicitly. [Official Rust MCP SDK](https://docs.rs/rmcp/3.17.0/rmcp/)
- **Privacy and process permissions.** SQLite recordings and optional snapshots are plaintext. Use a private local directory and protect backups accordingly. Names, paths, identifiers and hashes can be sensitive. Structured key redaction can miss credentials in prose, command arguments and arbitrary output. Verification and configured server programs execute with the OS permissions of the invoking user. Shutdown manages direct child processes. A server or command that launches independent services controls those descendants.

## Validation and roadmap

```powershell
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build --workspace
```

Tests use temporary directories, an isolated Git repository and a disposable MCP executable. The Windows link test creates a local directory junction. Standard workspace testing builds the lab example. For a single gateway test target, build it first with `cargo build --example lab`.

Schema version 2 adds a filesystem identity to newly recorded sessions. Recording and checkpoint capture recheck the selected directory before accepting observations. Earlier session histories remain readable with their original path-based identity. Checkpoint comparisons mark paths omitted by a session's exclusions as unknown. The recorder rejects linked SQLite files and records acquisition of an active session before beginning a verification run or routed tool call. Use a data directory controlled by your user account. Other processes running as that user can access or alter local data.

Stage 1 acceptance is complete on Windows. All ten integration tests, the formatting check, strict Clippy, workspace and example builds, CLI help and the PowerShell demonstration passed. MCP Inspector 2.21.0 independently exercised `tools/list` and `tools/call`. The final CLI also migrated a copy of the live calculator recording and recovered all 27 events, both verification outcomes and the checkpoint difference.

Stage 2 starts with observable development contracts and verification baselines, pending approval. Selective recovery and the desktop experience remain on the roadmap. The repository uses the [MIT license](LICENSE).
