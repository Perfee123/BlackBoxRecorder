# Command guide

[Desktop guide](desktop.md) · [Security and recovery](../SECURITY.md)

Both interfaces open the same store. The desktop follows `BLACKBOX_DATA_DIR` or the Windows default. If you use `--data-dir`, set that same path in the environment before starting the first desktop instance. The CLI requires no graphical session. Ordinary storage output says **Protected fields** when enabled. Use `bbr doctor` or `bbr storage usage --verbose` for details.

Use PowerShell 7. Examples assume the repository root, a built executable and the **same data directory** in each terminal. For an isolated walkthrough run [guardian.ps1](../examples/guardian.ps1). Commands print human-readable summaries. Add `--json` for automation, `--jsonl` for events or `--verbose` for full human detail. Errors go to stderr. MCP stdio commands reserve stdout for the protocol.

## Sessions and verification

```powershell
$bbr = (Resolve-Path .\target\debug\bbr.exe).Path
& $bbr init
& $bbr doctor
& $bbr status
& $bbr session start --project (Read-Host 'Project directory') --client generic --exclude 'private-*'
```

Leave this terminal running. In another terminal, use the following commands as needed. Replace the check with the exact executable and arguments your project requires. Use a known executable path when command lookup is ambiguous.

```powershell
$bbr = (Resolve-Path .\target\debug\bbr.exe).Path
$sid = Read-Host 'Session ID'
& $bbr session list
& $bbr session inspect $sid --live
$point = (& $bbr checkpoint create $sid --snapshot --json | ConvertFrom-Json).id
& $bbr checkpoint list $sid
& $bbr checkpoint inspect $point
& $bbr verify $sid --timeout-secs 300 -- cargo test
& $bbr results $sid
& $bbr events list $sid --after 0 --limit 100
& $bbr events watch $sid --after 0
```

Ctrl+C stops watching. Use `session stop $sid` after any live imports, verification or gateway calls. The foreground recorder flushes the final scan and exits. It also handles Ctrl+C. The next store open reconciles abandoned session leases and marks unfinished operations with unknown outcomes. A crash timestamp reflects detection time. An interrupted session might lack a final Git comparison.

`verify` runs literal argv in the selected root. The exit status, timing, program, count, BLAKE3 argv fingerprint and recognizable direct Git subcommand are recorded. `--record-args` saves the argument array with best-effort secret redaction. `--capture-output` stores up to 8 KiB per stream. Omit both when arguments or output might be private. The fingerprint lets observers test guesses about command arguments. Keep secrets out of commands.

## Contracts and the proof-of-work report

Create a new file outside the observed root. The starter policy protects workflow files and restricts dependencies and some Git operations. Replace its contents with a policy appropriate for your project.

```powershell
$policy = Join-Path $env:TEMP ("guardian-" + [guid]::NewGuid() + ".json")
& $bbr contract create $policy
```

Example version 1 policy in UTF-8 JSON, limited to 64 KiB.

```json
{
  "version": 1,
  "allowed": ["src", "tests", "Cargo.toml", "Cargo.lock"],
  "restricted": ["src/generated"],
  "protected": [".github/workflows", "src/config.rs"],
  "max_files": 8,
  "allow_dependencies": false,
  "allow_create": true,
  "allow_delete": false,
  "forbidden_git": ["push", "reset", "commit"],
  "allow_git_ref_change": false,
  "required": [["cargo", "test"], ["cargo", "build"]],
  "repeats": 4,
  "tool_limit": 30,
  "window_seconds": 300
}
```

```powershell
& $bbr contract inspect $policy
& $bbr guardian $sid --contract $policy
& $bbr contract evaluate $sid $policy
& $bbr report $sid --contract $policy
& $bbr report $sid
```

- Inspection expands defaults. Omitted path and command lists are empty, creation, deletion, dependency and ref changes are allowed, and the file count is unlimited. Default loop settings match the example. Unknown keys fail validation.
- Paths are literal relative names or directory prefixes separated by `/`, without globs or a trailing slash. Windows comparison lowercases names. An empty allow list accepts every observed path. Restricted and protected paths take precedence. A rename counts as removal and creation. [Recognized dependency filenames](../crates/blackbox-core/src/contract.rs) include common manifests and lockfiles. Protect custom filenames explicitly.
- Git rules cover recognizable direct invocations submitted to verification or reported by a client. Shell wrappers, aliases and unrelated processes can be invisible. A normal stop compares HEAD and branch when Git was available at startup. A ref change cannot identify an actor or distinguish a checkout from a commit.
- Each required command is an exact argv array. Guardian never executes it. A check needs a recorded pass started after the latest observed change. Missing, stale, failed, unfinished and unknown evidence cannot confirm the check. Old recordings with undisclosed arguments may be unmatchable. Wait for watcher reconciliation before verifying and stop the recorder for the final report.
- `guardian` and `report` analyze saved events. With no policy they use permissive defaults and include previously recorded findings separately. `contract evaluate` appends timestamped, source-tagged findings in one transaction and suppresses duplicates for identical policy and evidence. A successful evaluation can contain violations. Inspect the JSON arrays when scripting.
- `independent_verification` groups outcomes by command. `pass_to_fail` links a previously passing run to a later non-overlapping failed run of the same command. Separate signals show dependencies, protected changes and errors following edits. Event IDs and checkpoint references provide context. `first_to_last` compares the first and last checkpoint. Paths missing from watcher evidence can be supplied by that comparison. `agent_reported` remains separate.
- `possible_loops` groups identical gateway arguments per connection and tool, repeated failed commands or checks, repeated edits, and failures without observed progress. `repeats` accepts 2–100, `tool_limit` 2–1000, and the time window 1–86400 seconds. A pass resets counters. Observed file changes reset tool and failure counts. Alerts list the event IDs for each threshold crossing. Unproductive work is a hypothesis, so no processes are stopped.

### Live rules and evidence

`contract evaluate` reviews historical evidence. To control future requests put the following in a separate policy file and use `bbr contract bind SESSION FILE`. Rebind with observe mode to undo enforcement. The binding is scoped to that session. Pass the original file to evaluate required checks separately.

```json
{
  "mode":"enforce", "response":"deny", "protected":["config",".github"],
  "restricted":["private"], "forbidden_git":["commit","push"],
  "allow_dependencies":false, "allow_delete":false, "allow_create":false,
  "block_destructive":true, "blocked_tools":["lab__disconnect"],
  "loop_severity":"warning", "cooldown_seconds":60
}
```

Observe mode warns and records matches. Enforce mode allows `allow`, `warn`, `require_approval` and `deny`. Only recognized direct commands, patch headers, named tools and supported write targets can be checked. A general write cannot reliably distinguish creation from modification. Count, verification and final Git state are retrospective. Shell parsing handles simple commands only. Client timeouts, disabled hooks and unsupported inputs may let a call through. Never rely on these controls for hostile code.

The regression view separates exact command fingerprints by working directory and a hash of CI, RUSTUP_TOOLCHAIN, CARGO_BUILD_TARGET, NODE_ENV, GOOS and GOARCH. Missing context prevents a pass-to-fail signal. Other environment changes can be invisible. Error signatures include status, exit code and captured output if enabled. Inspect ranked recent paths, prioritizing protected and dependency files, and up to 32 checkpoint changes for each of the latest four regressions. Correlation alone cannot prove cause. Loop evidence also covers recurring content hashes, install commands and error signatures. Alerts carry confidence, explanation and severity (`info`, `warning`, `high`). Cooldown suppresses repeated alerts for the same category and key.

## Selective recovery

Pause other writers. Inspect the manifest for a path with `stored: true`. Hash manifests have no restorable bytes. Use the exact spelling, including Unicode and forward slashes.

```powershell
& $bbr recover list $sid
& $bbr checkpoint inspect $point
$path = Read-Host 'Relative file from the snapshot'
$preview = & $bbr recover preview $point $path --show --json | ConvertFrom-Json
$preview | ConvertTo-Json -Depth 5
```

Default previews include hashes, action, conflict status and a token. `--show` prints up to 4096 characters per UTF-8 text file and can expose sensitive content. Differing existing content is a conflict. Compare the two versions before authorizing replacement. A missing file can be recreated in an existing directory or under missing parents with explicit authorization. Run this separate command **only if the reviewed change is intended**.

```powershell
& $bbr recover apply $point $path --token $preview.token --confirm
```

Apply reopens the project by identity and checks path, link count, exclusions, current file identity and hashes. Add `--parents` to authorize missing parent creation. A token binds observed state to the request. It grants no OS privileges. Windows publishes a verified sibling by handle-relative rename. Stop other writers because delete sharing permits a last-moment rename race. See [filesystem limits](../SECURITY.md#recovery-boundary).

```powershell
$plan = & $bbr recover batch $point src/a.rs src/b.rs --json | ConvertFrom-Json
$plan.files
# After review only
& $bbr recover batch $point src/a.rs src/b.rs --token $plan.token --confirm
& $bbr recover journal $sid
```

Up to 64 selections run sequentially. Each changed file gets its own durable safety record before publication. The first failure stops the batch. Opening the store checks abandoned leases. Review the latest 50 batches, including interrupted entries and observed original, target, conflicting or unavailable bytes. Re-preview remaining files before deciding whether to continue. To undo a replacement use its safety point with the original relative path in a fresh preview and confirmed apply. An absence record never triggers deletion. A crash can leave a plaintext stage sibling. Check the journal and review it manually. Safety bytes share a 256 MiB blob budget.

## Portable capsules

```powershell
$index = Join-Path $env:TEMP ("evidence-" + [guid]::NewGuid() + ".json")
& $bbr capsule export $sid $index
& $bbr capsule inspect $index
```

Export to a new file outside the project. Version 1 contains timing, session and event IDs, file and verification aliases, outcomes, errors, previously recorded violations, checkpoint references and recovery instructions. Evaluate a policy first to include its findings. There are no raw file paths, command lines, output, model messages, notes, MCP payloads or snapshot bytes in this format. Timestamps and IDs can still identify activity. Capsules are limited to 8 MiB. Inspection checks the envelope locally and treats the contents as untrusted data. It neither authenticates the author nor imports or executes the contents.

Version 2 adds 1–64 selected files from one snapshot with lengths, BLAKE3 content and manifest checksums. Unencrypted hashes do not authenticate a sender. Metadata indexes remain limited to 8 MiB. Set `--max-mib` from 1 to 64 for the overall encoded file including encryption overhead, default 8. Structural limits also apply. Use `--encrypt` for local Windows user protection. For cross-account transfer pipe a fresh random key with `--portable`. Keep it in a trusted secret manager and send it separately. Do not put the key on the command line. Omitting both flags produces a plaintext export.

```powershell
$key = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$bundle = Join-Path $env:TEMP ("snapshot-" + [guid]::NewGuid() + ".bbr")
$key | & $bbr capsule export $sid $bundle --snapshot $point --path $path --portable
$review = $key | & $bbr capsule inspect $bundle --portable --json | ConvertFrom-Json
$review.files
# Select a session recorded in the destination project and its separate store
$key | & $bbr --data-dir $otherStore capsule import $otherSession $bundle --portable --token $review.token --confirm
```

Inspection requires no database. Import validates file hashes, paths and exclusions and creates individual recovery points. No extraction or execution occurs. Review each returned point with `recover preview`. Treat imported evidence as untrusted.

## Project memory

A session ID selects the project and its recorded directory identity. Other sessions for that same identity can use the notes. No notes are created automatically. Use non-sensitive text of 1–4096 bytes. Types are `approach`, `error`, `restriction`, `fix` and `lesson`.

```powershell
$note = & $bbr memory add $sid error 'Fixture comparison failed' --json | ConvertFrom-Json
& $bbr memory edit $sid $note.id fix 'Compare output with the fixture before packaging'
& $bbr memory list $sid --search fixture --offset 0
```

Search uses substring matching across type and body, up to 100 notes per page. To share selected notes, configure this as a stdio MCP server command. Repeat `--id` for up to 16 notes. The sole tool `read_notes` takes no arguments and reads those IDs again on each call. Edits can change what the client sees. The receiving agent could send content to a model provider. Treat note text as untrusted.

```powershell
& $bbr memory serve $sid --id $note.id
```

After disconnecting, remove a note with `& $bbr memory delete $sid $note.id`. Deletion is logical and cannot erase old backups or client copies.

## Client adapters

A session label never establishes a client connection. In **AI Agents**, select the client and choose **Set up / repair**. Review the project file and executable path before confirming. BlackBox only creates missing files. Merge settings yourself if a file already exists. The installed bridge must be next to the desktop executable. Review the client’s trust prompt and open a new conversation. **Test integration** checks the launcher, matching project configuration, observed reports and live stream lease without injecting evidence. A hook runs on demand and cannot prove a persistent connection.

For [Codex](https://developers.openai.com/codex/noninteractive/) or [Claude Code](https://code.claude.com/docs/en/headless), choose the stream or hook route for a given run. Start the recorder in one terminal. Run one selected pipeline in another terminal **from the same project directory**, with the same store and recording ID.

```powershell
& $bbr --json session start --project . --auto start,end,changes,before_edit,before_verify,passed --auto-snapshot --interval-seconds 300 --keep-auto 20 --output-bytes 2048
# In the second terminal set $sid to the ID printed above.
codex exec --json "Run the existing tests" | & $bbr client stream $sid codex
claude -p "Run the existing tests" --verbose --output-format stream-json | & $bbr client stream $sid claude
```

In **Settings → Recording**, choose the command and output limit. The default is metadata only. Opting in stores bounded, best-effort redacted previews under the store’s payload protection policy. Redaction cannot identify all secrets. Leave it off when tools may print sensitive data. Merged output remains merged. Observed time between reports includes delivery delays. Token counts and model names appear only when reported. Assistant prose and reasoning blocks are ignored.

In **Settings → Checkpoints and Recovery**, choose triggers and storage mode for future sessions. Without `--auto-snapshot`, automatic checkpoints contain only hashes. Automatic snapshots have a 64 MiB capture and 256 MiB store limit. Repeated states can reference an existing checkpoint. Retention removes older automatic points within the session and keeps manual and recovery points. Add exclusions for any project-specific sensitive content. Blocking pre-tool hooks can save a state before the edit. Stream notifications arrive asynchronously and may arrive after execution. File imports do not trigger historical checkpoints. The watcher can capture transient paths but cannot recover vanished bytes or prove the writer. Check for watcher gaps.


```powershell
& $bbr client capabilities
'{"type":"verification","command":"cargo test","exit_code":0}' | & $bbr client import $sid generic
```

Pipe selected UTF-8 JSON Lines to `client import SESSION ADAPTER`. Each line is bounded at 1 MiB. Blank lines are ignored, oversized or unrecognized records count as skipped and malformed JSON stops the import. Event time is import time. Reimporting can append observations. Repeated matching tool deliveries with the same thread, item, path and phase are suppressed when possible. No private logs are searched.

- **generic** accepts `start`, `end`, `command`, `verification`, `error`, `tool` and `mcp` in the `type` field. Supply `command` and integer `exit_code` for commands, `tool` and boolean `failed` for tools, and optional numeric `usage.input_tokens` and `usage.output_tokens` on end. Command text defaults to a hash. A verification claim cannot satisfy a contract.
- **codex** accepts [Codex exec JSONL](https://developers.openai.com/codex/noninteractive/). The original `client codex-import SESSION` is still supported. Thread and turn events, recognized command items, MCP completions, errors and usage counts are retained.
- **claude** accepts [Claude Code stream JSON](https://code.claude.com/docs/en/headless). Use `-p`, `--verbose` and `--output-format stream-json` in the client. The adapter projects initialization, assistant tool uses, user tool results and final outcome and usage fields. It ignores model prose. Tool responses require opt-in preview capture.

For one native hook payload, set the client’s command to the absolute executable with `--data-dir STORE client hook SESSION ADAPTER`. It reads one JSON object from stdin, returns neutral output for observation and a client-specific response on a matching pre-action. Use a trusted project. Replace SESSION with `auto` for single-workspace hooks supplying the exact project root. The bridge refuses ambiguous recordings and ignores unmatched roots. Explicit session IDs remain available for compatible hooks without workspace evidence. Remove stale fixed-ID hooks when stopping the session.

| Adapter | Recognized hook input |
| --- | --- |
| [antigravity](https://antigravity.google/docs/hooks/) | Native `hookEventName`, `toolCall.name`, `toolCall.args` and error presence. Use SessionStart, PreToolUse, PostToolUse and Stop. Deny or force_ask. |
| [claude](https://code.claude.com/docs/en/hooks), [codex](https://developers.openai.com/codex/hooks/), [copilot](https://docs.github.com/en/copilot/reference/hooks-reference) | `hook_event_name`, `tool_name`, `tool_input`. Select supported SessionStart, PreToolUse, PostToolUse, PostToolUseFailure or Stop events. Use PascalCase event configuration in Copilot. Claude and Copilot support ask or deny responses. The Codex adapter denies approval-required matches. |
| [cursor](https://cursor.com/blog/hooks-partners) | Compatible `hook_event_name` payloads such as `beforeShellExecution` and `afterShellExecution` with `command`, or tool hooks with snake_case fields. Verify your installed version. |
| [windsurf](https://docs.windsurf.com/de/windsurf/cascade/hooks) | Cascade `agent_action_name` with `tool_info` for pre_run_command, pre_write_code, pre_mcp_tool_use, post_run_command, post_mcp_tool_use, post_write_code and post_cascade_response. |

Cursor and Windsurf use exit 2 for blocked supported pre-actions. Approval-required matches fall back to denial there and in the gateway. Generic JSONL is observation only. Configure only a trusted workspace, review the vendor prompt, test a harmless denial and remove only your own entry at session end. Use `bbr client activity SESSION` for connected gateway observations and reported threads. Confirmed means direct observation of the gateway connection. Reported events are correlated. Files remain unknown unless a completed recognized write matches the path within ten seconds, which still cannot prove writer identity. No system-wide ETW session or inferred process identity is used.

The [Antigravity workspace hook format](https://antigravity.google/docs/hooks/) uses `.agents/hooks.json`. The setup preview places command handlers directly in PreInvocation and PostInvocation. PreToolUse and PostToolUse each wrap a command list in a matcher group. This layout was verified with Antigravity App 2.43.1.0. Claude Desktop supports routed MCP traffic only. No client is connected by selecting its label.

### Optional live Codex check

Use PowerShell 7, Python 3, Git, a signed-in Codex CLI and the built lab example. This sends a **temporary calculator task** to the configured service and consumes account access. Raw JSONL remains in the printed temporary directory and can contain private information.

```powershell
pwsh -NoProfile -File .\examples\codex-calculator.ps1
```

On Windows, CLI 0.179.0 changed only `calculator.py`, preserved the test file, called the local echo tool once and produced projected events. Independent unittest exit codes moved from 1 to 0. Counts depend on the client's approach.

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

### Tool permissions and statistics

The server must be enabled and explicitly selected. Restrict the default before starting the gateway. Exact upstream names take precedence over the wildcard. Discovery is fixed per connection. Each new call checks current permissions. Reconnect to discover newly allowed tools.

```powershell
& $bbr mcp servers
& $bbr mcp disable lab
& $bbr mcp enable lab
& $bbr mcp permission lab '*' deny
& $bbr mcp permission lab echo allow
& $bbr mcp permissions lab
& $bbr mcp tools $sid --server lab
& $bbr mcp status $sid
& $bbr mcp stats $sid
```

A denied tool is absent from the catalog and a direct call cannot reach it. Previously registered servers without rules retain the original allow default. Per-server `timeout_ms` accepts 50–300000 with a 30000 default. The retry policy is zero automatic tool retries, even for timeouts. Check effects before any manual retry.

Statistics group admitted calls by server and tool. Error rate divides protocol, transport, tool and timeout failures by total calls. Cancellation and pending or unknown outcomes have separate counts. Estimated traffic rounds combined serialized request and response bytes up at four bytes per token per tool. This cannot measure model context, consumption or billing.

Client names are self-reported. Restrict the entire server or tool independently for a real boundary. An exact client overrides the wildcard, then an exact tool overrides its wildcard. Busy calls are refused. Only discovery can retry, up to twice. Health reflects observed outcomes. Offline replay serves a separate simulated `mock_result` tool from allowlisted numeric and boolean fields of a recorded successful response. Review its preview before sharing. It never calls an upstream.

```powershell
bbr mcp client-permission lab '*' echo deny
bbr mcp limits lab --concurrency 4 --discovery-retries 1
bbr mcp health $sid
bbr mcp mock $sid $request
bbr mcp mock $sid $request --serve
```

## Storage management

New Windows stores protect sensitive fields by default. Review the [migration and threat model](../SECURITY.md) before converting existing stores. Back up and stop sessions first. Use `init --plaintext` only to deliberately create an unprotected store. Set checkpoint blob limits with `--store-mib`. Database usage includes snapshots and reusable pages. WAL is separate. Retention is manual, disabled by default. Preview up to 100 eligible closed sessions. Active work, recovery batches and recovery points are excluded. Confirm only after reviewing the exact selection. Deletion is transactional, keeps project notes and preserves referenced blobs. Set retention to 0 to disable it.

```powershell
bbr storage usage
bbr storage encrypt --confirm
bbr storage retention 30
$cleanup = bbr storage cleanup --json | ConvertFrom-Json
$cleanup.sessions
# After review only
bbr storage cleanup --token $cleanup.token --confirm
```

## Operational limits

- **Storage.** The Cargo workspace separates Clap, the Tauri host and the Rust recording engine. SQLx applies embedded migrations to SQLite. Related writes use transactions, with WAL for concurrent readers. The default database page ceiling is about 1 GiB with 4 KiB pages. WAL files and lease markers use additional space. The store requires a separate directory tree from the selected project.
- **Observation.** Nonrecursive notify watches cover eligible directories. A 200 ms reconciliation tick coalesces bursts, and a periodic scan checks for missed notifications after 3 seconds, or 15 seconds with at least 1,000 files and all watches registered. BLAKE3 hashes determine content changes. A paired native rename can produce a rename event. Other renames appear as deletion and creation. Short-lived intermediate states can disappear between observations.
- **Boundaries.** Exclusions match path components case-insensitively. Defaults cover VCS metadata, build outputs, dependency caches, common credential directories, keys and environment files. The scanner opens children relative to directory handles, skips symlinks and Windows reparse points, and omits multiply linked files. Scans cap regular files at 16 MiB, directory depth at 128 and eligible entries at 50,000. Add project-specific exclusions for private filenames. [Default patterns](../crates/blackbox-core/src/files.rs)
- **Checkpoints.** Hash-only is the default. `--snapshot` stores deduplicated bytes in SQLite. Two passes compare hashes and file availability. Changes detected during capture are reported as issues, and comparisons mark uncertain paths unknown. Capture spans time across files. Default in-memory capture and total blob budgets are 64 and 256 MiB, adjustable with `--capture-mib` and `--store-mib`. Exceeding a budget rejects the checkpoint. New files written after a scan has completed belong to a later observation.
- **Git.** Inspection uses optional locks disabled, ignores submodules and external diff programs, and records pre-existing dirty paths as baseline evidence. A missing Git executable, linked worktree or unsupported filter/include configuration produces an unavailable baseline with a reason. Choose the repository root for Git inspection. Line counts summarize differences without storing raw source patches.
- **MCP scope.** The gateway routes tools over negotiated 2025-03-26, 2025-06-18 and 2025-11-25 downstream protocols. Discovery supports bounded upstream pagination. Resources, prompts, task handles, sampling, elicitation, dynamic catalog updates and progress forwarding are outside this gateway's advertised tool service. A new connection refreshes the catalog. An operator can reconnect a failed server explicitly. [Official Rust MCP SDK](https://docs.rs/rmcp/3.17.0/rmcp/)
- **Privacy and process permissions.** Operational metadata remains readable. Use a private local directory and protect backups accordingly. Names, paths, identifiers and hashes can be sensitive. Structured key redaction can miss credentials in prose, command arguments and arbitrary output. Verification and configured server programs execute with the OS permissions of the invoking user. Shutdown manages direct child processes. A server or command that launches independent services controls those descendants.

Schema 4 adds field protection, recovery journals, session policies, client permissions and gateway limits. Schema 3 adds project memory, per-tool permissions, single-file safety points and a uniqueness constraint for Guardian findings. Earlier sessions remain readable. Sessions without recorded directory identity cannot authorize recovery or memory. Each event has a 64 KiB metadata ceiling. Query history in pages of 1–5000 events. Store backups should include committed WAL data. Use a trusted local directory accessible only to your account.
