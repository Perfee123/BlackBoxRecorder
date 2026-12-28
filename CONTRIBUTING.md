<p><img src="docs/images/icon.png" alt="BlackBox Recorder" width="32" align="absmiddle">&nbsp;&nbsp;<strong>Contributing to BlackBox Recorder</strong></p>

# Contributing to BlackBox Recorder

Small fixes, test cases and documentation improvements are welcome. For a new integration, schema change or expansion of what the recorder can see or modify, discuss the scope in an issue first.

## Set up on Windows

Use stable Rust with Cargo and the MSVC target, Visual Studio Build Tools with Desktop development with C++ and a Windows SDK, Git and PowerShell 7. The bundled SQLite build needs a C compiler. From the repository root, run these commands.

```powershell
rustup component add rustfmt clippy
npm --prefix desktop ci
npm --prefix desktop run build
cargo build --locked --workspace --bins --examples
.\target\debug\bbr.exe --help
```

Use a private data directory outside the selected project. The examples create their own disposable fixtures. Leave your real projects and client configuration alone during tests.

## Desktop development

Use Node.js 24, npm, WebView2 and the Rust tools above. Install dependencies with `npm ci` in `desktop`. Use `npm run tauri -- dev` there for the desktop host. Vite alone has no recording API. Set `BLACKBOX_DATA_DIR` to a disposable path in the same terminal before launch. Stop other desktop instances first.

```powershell
Set-Location desktop
npm run typecheck
npm run lint
npm test
npm run build
npm run release
```

Check the custom and native title bars, compact window, keyboard focus, both themes, and a CLI-created session. Test background close and tray stop with a temporary project. Review the [desktop boundaries](docs/desktop.md) before changing IPC, plugins or capabilities. Keep setup files, binaries, captures with personal data and temporary stores out of Git. For the release recorder benchmark build `cargo build --release -p blackbox-cli --bins --examples` and run `pwsh -NoProfile -File examples/measure.ps1 -Profile release -Seconds 120`.

## Find the right layer

- [blackbox-core](crates/blackbox-core/src) owns observation, Git inspection, SQLite, checkpoints, verification, client adapters, MCP routing, Guardian analysis, recovery, capsules and project memory.
- [blackbox-cli](crates/blackbox-cli/src) owns Clap arguments, terminal input, JSON output, exit codes and shutdown. Keep the executable named `bbr`.
- [Migrations](crates/blackbox-core/migrations) are embedded by SQLx. Append a numbered migration, preserve previously shipped files byte for byte and test upgrading older histories. Rebuild after adding migration files.
- [Examples](examples) are executable instructions. Keep Windows paths, spaces and Unicode working. The [lab](crates/blackbox-cli/examples/lab.rs) is a disposable MCP upstream.
- [Desktop](desktop) owns WebView presentation, OS integration and the typed command boundary. Keep recording logic and SQL projections in core. Never route shell text through a generic invoke command.

Use idiomatic stable Rust, small modules and typed inputs. Prefer the existing Tokio, SQLx, notify, BLAKE3, cap-std and official rmcp APIs. Propagate errors with useful context and keep blocking work away from the recorder loop. Discuss new dependencies before adding them. Explain the need, maintenance, license, security and build impact. Keep the lockfile consistent and avoid unrelated upgrades.

## Evidence and privacy rules

- Attribute every observation to its source. Keep client claims separate from independent verification. Record related evidence transactionally. Admit requests and check active sessions in the same write transaction. Preserve session leases and unknown outcomes.
- Bound reads, stored data, queues and timeouts. Default to local operation without telemetry. Never collect credentials, auto-discover private transcripts or execute commands from evidence, notes, contracts or capsules. Verification uses explicit argv.
- Require an explicitly selected project. Preserve secret exclusions, directory identity checks, no-follow handles, reparse and hard-link checks, and two-pass checkpoint validation. Compare exclusions before labelling a path deleted. Treat inaccessible paths as unknown. Keep storage separate.
- Require a current preview, explicit confirmation and a safety copy before replacing user content. Use disposable projects for recovery tests. Never use destructive Git operations for recovery.
- Keep MCP stdout protocol-only, require explicit upstream selection and isolate peers per downstream connection. Keep discovery fixed for that connection. Never replay a failed tool call automatically. Cancellation is best effort upstream. Keep HTTP loopback-only and authenticated downstream.
- Keep snapshots, command arguments, output, MCP payloads and note sharing opt-in. Redact example data. Avoid spawning visible console windows for child processes on Windows. Do not add autonomous background services or desktop UI as part of Guardian.

## Validate a change

Run the applicable commands during development and the full set before submitting. Run from the workspace root.

```powershell
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build --workspace
cargo build --workspace --examples
.\examples\demo.ps1
pwsh -NoProfile -File .\examples\guardian.ps1
pwsh -NoProfile -File .\examples\hardening.ps1
pwsh -NoProfile -File .\examples\measure.ps1 -Seconds 120
```

Use `cargo fmt --all` to fix formatting. Run `cargo build --example lab` before running the gateway target alone. The Windows tests need a filesystem that supports hard links and junctions. Report any blocked tests and their exact failures. Include regression coverage for fixes, malformed inputs, permission failures and privacy boundaries where relevant. Do not introduce untested behavior.

The optional `pwsh -NoProfile -File .\examples\codex-calculator.ps1` also needs Python 3, Git, a signed-in Codex CLI and model access. It submits a temporary calculator task and retains raw client output in a temporary directory. Keep paid or network-dependent client checks separate from the offline suite.

### Windows validation

Run `cargo test --test hardening reject_symlink_swap -- --ignored` only where creating symlinks is permitted. Report privilege failures separately. The disk-full path uses fault injection. The termination test exits a real child before and after publication. Never run recovery tests on a real project. Use `--json` in automation and reserve hook and MCP stdout for protocol traffic. Keep formatting in blackbox-cli. Check the [security boundary](SECURITY.md) when adding a stored field.

For isolated installation, set a fresh `--root` with `cargo install --locked --path crates/blackbox-cli`, prepend its bin directory to the test process PATH and set BLACKBOX_DATA_DIR to a disposable sibling. Verify CMD and PowerShell outside the checkout. Before distribution prepare checksums, dependency notices and publisher metadata. GitHub Releases, WinGet, Scoop and crates.io remain future work.

The locked ring release declares Apache-2.0 AND ISC, untrusted declares ISC, jiff offers MIT or Unlicense and windows-sys and base64 offer MIT or Apache-2.0. Preserve required notices and review transitive licenses and vendor terms before shipping. Use documented interfaces and the user's authorized client account. Recheck the linked vendor documentation for release-specific behavior.

## Issues, security and review

For bugs include the OS, Rust and client versions, transport, minimal reproduction, expected and observed results, and sanitized errors. For integration requests link the vendor's public documentation and identify the exact CLI or desktop surface.

**Security reports** should go through GitHub's private vulnerability reporting option under Security if available. Otherwise request a private contact channel from the maintainer without disclosing the vulnerability publicly. Never attach a database, snapshot, token, real source tree or raw client transcript to a public issue.

Keep each pull request focused. Include the motivation, changes, commands actually run, known limits and any storage or privacy implications. Update CLI help and documentation when behavior changes. Use short imperative commit subjects such as `guardian: distinguish stale verification results`. Preserve the MIT license and existing work.

AI-assisted contributions are welcome. Understand, review and test every change you submit. Check documented APIs against primary sources. Label fixture tests separately from live integrations. Agents working in a shared checkout should use read-only Git inspection unless the owner explicitly authorizes changes to the index, branches, commits, remotes, tags, publication or history. Never discard someone else's work. Isolated Git fixtures are fine. Desktop work requires separate approval.
