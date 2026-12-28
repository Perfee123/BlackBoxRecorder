<p><img src="docs/images/icon.png" alt="BlackBox Recorder" width="32" align="absmiddle">&nbsp;&nbsp;<strong>BlackBox Recorder Security &amp; Recovery</strong></p>

# Security and recovery

Use GitHub private vulnerability reporting for [BlackBox Recorder](https://github.com/Perfee123/BlackBoxRecorder/security) if enabled. Otherwise ask the maintainer for a private channel without disclosing the issue. Include the affected revision, Windows build, filesystem and a synthetic reproduction. Never attach a real recording, key, private path, access token or client transcript.

## What protection covers

New Windows stores protect sensitive fields before SQLite receives them. Each new sealed value uses a fresh 256-bit data key and nonce from the OS random source and [ring AES-256-GCM](https://docs.rs/ring/latest/ring/aead/). [Windows user DPAPI](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata) wraps the key. The header and wrapped key are authenticated. The database contains the wrapped keys. Losing the Windows profile can make recovery impossible. Opening a protected store verifies a protected probe. Older direct DPAPI records remain readable. Do not mix old and new writers.

- Protected content includes snapshot and safety bytes, imported file contents, memory bodies, captured verification arguments and output, event copies of recorded arguments and MCP payloads, and newly registered server configurations. The mock tool reads selected fields from the existing recording. Adapters discard agent prose and raw tool output. They retain selected identifiers and activity summaries.
- Visible data includes project and file paths, exclusions, Git baseline and refs, session and client labels, thread IDs, timestamps, sizes, content and argument fingerprints, tool names, server IDs, policies, permissions, program names, working directories, verification outcomes, error signatures, traffic counters, note categories and recovery plans, hashes, stage names and progress. Guesses can be checked against hashes. These fields also appear in SQLite journals. There is no database-wide authenticity, rollback protection or protection against swapping whole valid records.
- Use a private local NTFS directory with user-only access. The Windows store inherits the parent ACL. Shared, hostile or synced directories are unsuitable. Protect backups. Malware, administrators and processes running under the authorized account can access decrypted data. Encryption does not protect process memory, paging, screen or shell history, exported files, the source project or the outputs of external programs. Explicit client examples can retain plaintext logs outside SQLite.
- Payload capture is off by default. Key-based redaction is best effort and cannot recognize every credential. Avoid secrets in identifiers, configuration files, verification arguments and tool text. Only launch trusted programs. No recorder telemetry or privileged system-wide monitoring is required.

## Migration and retention

Stop all writers and make an offline backup of the entire store including WAL before upgrading. Opening a store applies schema migrations. Existing plaintext history remains plaintext with a warning until you run `bbr storage encrypt --confirm`. This one-way operation rewrites sensitive values in a single transaction, verifies decryption and attempts WAL truncation. Allow free space for another database-sized WAL. On interruption reopen with the same account and check `storage usage`. Retry only if still plaintext. Keep the backup until you have checked previews and verification results. An unavailable or damaged key must be resolved by restoring the Windows profile and a consistent backup. Never reset the protection flag manually.

Only `bbr init --plaintext` deliberately initializes a new unprotected store. Cleanup deletes selected logical records and allows page reuse. Neither migration, WAL truncation nor cleanup guarantees erasure from SSDs, old WAL files, backups or other filesystem remnants.

## Recovery boundary

Pause other writers. Preview first and review any conflict. Treat the store and parent directories as trusted. Reject links, unsafe names, multiple hard links, unexpected directory identity and stale previews. On supported Windows filesystems each replacement stages an exclusive plaintext sibling, checks hashes, flushes it, verifies the old file and publishes by [handle-relative rename](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information). Existing targets deny normal concurrent writers but must share deletion. A competing rename between the final lookup and the kernel operation remains possible. A post-publication link-count check detects some conflicts. Windows supplies no expected-file-ID condition here. Do not rely on this against hostile concurrent directory mutation, writable mappings, power loss or a malicious local account.

The old DACL and selected basic flags are copied where supported. Read-only, EFS and offline targets are refused. Owner, audit rules, alternate streams, timestamps and other metadata are outside the content backup. New files inherit directory permissions. A batch is sequential and can partially succeed. A crash can leave new directories or plaintext `.bbr-stage-*` siblings. Use `recover journal SESSION`, compare the displayed paths, hashes and safety points and review any leftover staging file manually. No unattended replay or deletion. See the [guide](docs/guide.md#selective-recovery).

## Desktop boundary

The privileged window loads bundled assets in the packaged application. Development builds trust the local Vite origin. Only use development mode with a trusted checkout, plugins and dependencies. Review [capabilities](desktop/src-tauri/capabilities/main.json) and the [content security policy](desktop/src-tauri/tauri.conf.json). No unrestricted shell, file plugin or remote browsing permission is granted to the frontend. Native file pickers choose projects, server JSON, streams and capsule files.

The WebView profile stores preferences including project path, session ID, client label and exclusions. It can hold decrypted evidence in memory. Event exports are plaintext and can include captured arguments, output or MCP payloads. Clipboard operations leave the protection boundary. Portable keys and HTTP tokens are entered locally and sent to Rust over IPC. Do not include secrets in reports, screenshots, debugging traces or arguments. Ordinary JavaScript memory cannot guarantee erasure.

Register and run only trusted MCP configurations. Check the native approval dialog, including the executable, arguments and working directory. The optional desktop listener binds to numeric loopback with a user-supplied bearer token. Recording in the tray remains active until stopped. A hidden window, desktop lock or minimized app does not revoke access to an active gateway.

Review recovery results and the journal before retrying, including after any forced shutdown. Normal desktop close drains in-flight operations and stops its own recorder unless background mode is selected. A separately launched CLI recorder remains independent.

## Sharing

Metadata exports expose timing and activity. Selected-content exports include paths and private file data. Use portable encryption with a fresh random key per archive and deliver the key over a separate secure channel. Plaintext checksums detect damage only. Even an authenticated archive can contain harmful source code. Inspect changes before recovery and before building or executing restored projects. Import stores bytes only. Hooks and routing control only participating calls. Treat client-provided names and reports as untrusted.
