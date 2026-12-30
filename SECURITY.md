<p><img src="docs/images/icon.png" alt="BlackBox Recorder" width="32" align="absmiddle">&nbsp;&nbsp;<strong>BlackBox Recorder Security &amp; Recovery</strong></p>

# Security and Recovery

If you discover a security issue, please use GitHub's private vulnerability reporting feature for [BlackBox Recorder](https://github.com/Perfee123/BlackBoxRecorder/security) when enabled, or ask the maintainer for a private contact channel without posting sensitive details publicly. Never attach real recordings, keys, private paths, credentials, or client transcripts.

## Data Protection

BlackBox Recorder operates locally with no cloud account and no telemetry.

- **Encryption at rest:** New Windows stores protect sensitive fields (snapshot bytes, safety copies, memory note bodies, captured verification arguments/output, MCP payloads, and server configurations) using per-value **AES-256-GCM** (`ring`) with keys wrapped by **Windows user DPAPI**.
- **Visible operational metadata:** Paths, timestamps, hashes, event types, tool names, server IDs, policies, and outcome summaries remain readable so search, filtering, and diagnostics stay fast.
- **Opt-in capture:** Content snapshots, command argument/output capture, MCP payload recording, and note sharing are disabled unless explicitly enabled.
- **Local storage:** Keep your recording store in a private local NTFS directory accessible only to your Windows account (default: `%LOCALAPPDATA%\BlackBoxRecorder`, overridable via `BLACKBOX_DATA_DIR`).

## Recovery Safeguards

Selective file recovery enforces multiple safety checks before touching disk:

- Rejects unsafe paths, symlinks, hard links, reparse points, and stale preview tokens.
- Stages replacement files cleanly, verifies BLAKE3 hashes, and saves a safety copy before replacing existing content.
- Requires explicit preview and user confirmation before applying changes; missing parent directory creation requires separate opt-in.
- Stops on the first failure in a batch and records outcomes in the **Recovery journal** for manual review.

Pause other writers before restoring files.

## Desktop & Integration Boundaries

- Packaged builds load only locally bundled assets and fonts (`Inter Variable`, `JetBrains Mono Variable`, and inline SVG icons) — no external font CDNs or remote scripts.
- IPC commands between the WebView2 UI and the Rust host are strictly typed and validated in Rust (`deny_unknown_fields`); the frontend has no unrestricted shell or filesystem access.
- External link opening is allowlisted to `https://github.com/` URLs.
- Local Git inspection is strictly read-only and never commits, pushes, switches, or modifies branches.
- MCP config discovery is read-only and never modifies external client configurations. Registering or connecting a server requires explicit confirmation.
- Optional loopback MCP HTTP routing binds only to `127.0.0.1` and requires a user-supplied bearer token.

## Migration & Retention

Back up the entire store directory (including WAL files) and stop all active writers before upgrading or running `bbr storage encrypt --confirm`. Retention cleanup previews eligible closed sessions and requires explicit confirmation before deleting records.

## Sharing Exports

Plaintext event exports and metadata capsules can still reveal file paths, timing, and activity. When sharing a content capsule across accounts, use portable 256-bit encryption with a fresh random key sent separately. Always review exported reports before sharing.
