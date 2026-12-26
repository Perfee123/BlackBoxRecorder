# BlackBoxRecorder

Read this file at the start of every development session. BlackBoxRecorder records local evidence of coding sessions for later investigation. Stage 1 covers recording, checkpoints, verification and MCP routing. Guardian, recovery and the desktop UI require separate approval.

## Workspace

The application is BlackBoxRecorder and its CLI executable is `bbr`. Stable Rust, Cargo, Tokio, SQLite via SQLx, Clap, notify, BLAKE3 and the official rmcp SDK. Keep storage, observation, client adapters and gateway logic in `crates/blackbox-core`. Keep terminal behavior in `crates/blackbox-cli`.

## Conventions

Use transactions for related evidence. Attribute observations to their source. Bound captured data. Authorize project roots explicitly, exclude secrets and filesystem links, and keep storage outside projects. Make payload capture opt-in. Never execute recorded data. Keep all diagnostics away from MCP stdout.

## Build and test

```powershell
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build --workspace
```

## Status and milestones

Stage 1 acceptance is complete on Windows. All ten integration tests passed, along with strict Clippy, formatting, both builds and the PowerShell demonstration. MCP Inspector 2.21.0 independently discovered and called a fixture tool through `bbr`.

Stage 1 includes foreground sessions with OS leases, versioned source-tagged events, read-only Git baselines, debounced filesystem observation and two-pass hash or content checkpoints. SQLite stores deduplicated snapshot bytes outside the project. Verification commands receive explicit argv. The Codex JSONL adapter consumes stdin only.

The rmcp gateway routes tools over stdio and authenticated loopback Streamable HTTP. Each downstream client gets separate upstream peers. Discovery is fixed per connection. Never replay a failed tool call automatically. Cancellation is best effort at the upstream.

SQLite schema 2 adds directory identity for new sessions and preserves version 1 histories. Active-session checks and request admission share a write transaction. Directory handles, link checks and two-pass capture protect observation boundaries. Compare exclusion policies before labelling a checkpoint path deleted.

Filesystem observations cannot establish a writer's identity or capture every intermediate save. Git worktrees with external metadata and custom filters are unsupported. Checkpoints are per-file observations, and storage uses plaintext. See README for limits and supported protocol versions.

Run `cargo build --workspace --bins --examples` and `.\examples\demo.ps1` for the Windows demonstration. Workspace tests include a real Windows junction and deterministic MCP lifecycle cases. Wait for explicit approval before starting Stage 2. Its first milestone should be read-only evaluation of required verification evidence against a session baseline.

The optional `pwsh -NoProfile -File .\examples\codex-calculator.ps1` uses a signed-in Codex CLI and a temporary Python project. Codex CLI 0.179.0 repaired the fixture on Windows, called the local echo tool and produced importable JSON events. Keep paid-client checks separate from the offline Cargo test suite.

## Git

Use read-only inspection of the main workspace. Do not create branches or initialize the main repository. Isolated temporary Git test fixtures are allowed. Never stage, commit, push, create PRs, tag, publish, alter remotes, rewrite history or discard work without explicit user authorization. Preserve the license and existing user changes.
