use clap::{Args, Parser, Subcommand};
use std::{net::SocketAddr, path::PathBuf};

#[derive(Parser)]
#[command(
    name = "bbr",
    bin_name = "bbr",
    display_name = "BlackBox Recorder",
    version,
    after_help = "Examples:\n  bbr doctor\n  bbr session start --project .\n  bbr session list --json\n  bbr events watch SESSION --jsonl\n  bbr storage usage\n\nUse full IDs from session list. Run bbr COMMAND --help for options.",
    about = "BlackBox Recorder local flight recorder for development sessions"
)]
pub struct Cli {
    /// Emit machine-readable JSON. Watch emits one object per line.
    #[arg(long, global = true, conflicts_with = "jsonl")]
    pub json: bool,
    /// Emit one JSON object per line for events list or watch.
    #[arg(long, global = true)]
    pub jsonl: bool,
    /// Include detailed fields in human-readable output.
    #[arg(long, short, global = true)]
    pub verbose: bool,
    /// For capsule commands, read a portable 256-bit key as 64 hex digits on stdin.
    #[arg(long, global = true)]
    pub portable: bool,
    /// Only with init. Opt into unprotected storage for a new directory.
    #[arg(long, global = true)]
    pub plaintext: bool,
    /// Private recording directory. Defaults to the current user's local app data.
    #[arg(long, global = true, env = "BLACKBOX_DATA_DIR")]
    pub data_dir: Option<PathBuf>,
    #[command(subcommand)]
    pub command: Command,
}
#[derive(Subcommand)]
pub enum Command {
    /// Report usage, protect sensitive fields, or preview and confirm retention.
    #[command(subcommand)]
    Storage(Storage),
    /// Create, validate or evaluate a development contract or bind it to a session.
    #[command(subcommand)]
    Contract(ContractCmd),
    /// Analyze recorded evidence and loop signals without appending findings.
    Guardian(Report),
    /// Show independent results, file changes, prior findings and agent reports.
    Report(Report),
    /// Preview or explicitly confirm journaled file restoration.
    #[command(subcommand)]
    Recover(Recover),
    /// Inspect evidence or explicitly transfer selected snapshots.
    #[command(subcommand)]
    Capsule(Capsule),
    /// Manage private notes scoped to a session's project identity.
    #[command(subcommand)]
    Memory(Memory),
    /// Initialize or migrate the local recording store.
    Init,
    /// Check SQLite integrity and report Git availability.
    Doctor,
    /// Show session counts and storage location.
    Status,
    /// Start or stop a project recorder and inspect session history.
    #[command(subcommand)]
    Session(Session),
    /// Capture, inspect and compare project snapshots or hash manifests.
    #[command(subcommand)]
    Checkpoint(Checkpoint),
    /// List or follow a session's recorded events.
    #[command(subcommand)]
    Events(Events),
    /// Register local MCP servers, discover tools and run the gateway.
    #[command(subcommand)]
    Mcp(Mcp),
    /// Import events reported by a supported coding client.
    #[command(subcommand)]
    Client(Client),
    /// Run the supplied executable in the session's project and record the outcome.
    Verify {
        session: String,
        /// Store the first 8 KiB of each stream in the local database.
        #[arg(long)]
        capture_output: bool,
        /// Store the literal argument list, which may include sensitive values.
        #[arg(long)]
        record_args: bool,
        #[arg(long, default_value_t = 300)]
        timeout_secs: u64,
        #[arg(last=true,required=true,num_args=1..)]
        command: Vec<String>,
    },
    /// Inspect persisted verification outcomes and optional bounded output.
    Results { session: String },
}
#[derive(Subcommand)]
pub enum Session {
    /// Start a foreground recorder. With --json the first line contains its session ID.
    Start {
        #[arg(long)]
        project: PathBuf,
        #[arg(long)]
        client: Option<String>,
        /// Exclude matching path components (case insensitive, one '*' allowed).
        #[arg(long)]
        exclude: Vec<String>,
        /// Checkpoint triggers: start,end,before_edit,changes,before_verify,passed
        #[arg(long, value_delimiter = ',')]
        auto: Vec<String>,
        #[arg(long, default_value_t = 0)]
        interval_seconds: u64,
        #[arg(long)]
        auto_snapshot: bool,
        #[arg(long, default_value_t = 20)]
        keep_auto: usize,
        /// Opt into redacted command, argument and output capture (0..8192 bytes per field).
        #[arg(long, default_value_t = 0)]
        output_bytes: usize,
    },
    /// Ask the foreground recorder to flush its final observation and stop.
    Stop {
        id: String,
    },
    List,
    /// Inspect the stored baseline. --live adds a current read-only Git comparison.
    Inspect {
        id: String,
        #[arg(long)]
        live: bool,
    },
}
#[derive(Subcommand)]
pub enum Checkpoint {
    /// Capture a manifest. Add --snapshot to store eligible file contents.
    Create {
        session: String,
        #[arg(long)]
        snapshot: bool,
        #[arg(long, default_value_t = 64)]
        capture_mib: u32,
        #[arg(long, default_value_t = 256)]
        store_mib: u32,
    },
    List {
        session: String,
    },
    Inspect {
        id: String,
    },
    Diff {
        before: String,
        after: String,
    },
}
#[derive(Args)]
pub struct EventQuery {
    pub session: String,
    /// Start after this event ID (exclusive).
    #[arg(long, default_value_t = 0)]
    pub after: i64,
    #[arg(long, default_value_t = 250)]
    pub limit: u32,
}
#[derive(Subcommand)]
pub enum Events {
    List(EventQuery),
    /// Tail the timeline as JSON Lines. Ctrl+C stops tailing.
    Watch(EventQuery),
}
#[derive(Subcommand)]
pub enum Client {
    /// Show observed connections and reported client activity.
    Activity { session: String },
    /// Show supported input formats, surfaces and evidence sources.
    Capabilities,
    /// Project a JSONL stream read from stdin. See capabilities for adapters.
    Import { session: String, agent: String },
    /// Pipe a live JSONL client stream from the recorded project directory.
    Stream { session: String, agent: String },
    /// Read a single native hook object from stdin and return an empty JSON object.
    Hook { session: String, agent: String },
    /// Import selected Codex exec --json output from standard input.
    CodexImport { session: String },
}
#[derive(Args)]
pub struct Upstreams {
    pub session: String,
    /// Explicitly authorize connecting to this registered server for this invocation.
    #[arg(long, required = true)]
    pub server: Vec<String>,
}
#[derive(Subcommand)]
pub enum Mcp {
    /// Apply additional restrictions to a self-reported client name.
    ClientPermission {
        id: String,
        client: String,
        tool: String,
        #[arg(value_enum)]
        policy: Access,
    },
    /// Configure maximum pending calls and optional discovery-only retries.
    Limits {
        id: String,
        #[arg(long)]
        concurrency: i64,
        #[arg(long, default_value_t = 0)]
        discovery_retries: i64,
    },
    /// Report observed server connections, pending calls and last outcomes.
    Health {
        session: String,
    },
    /// Preview sanitized mock data. Use --serve to expose only the mock_result stdio tool.
    Mock {
        session: String,
        request: String,
        #[arg(long)]
        serve: bool,
    },
    /// Allow or deny an upstream tool. Calls recheck current rules. Use '*' for the default.
    Permission {
        id: String,
        tool: String,
        #[arg(value_enum)]
        policy: Access,
    },
    /// List tool overrides on a registered server.
    Permissions {
        id: String,
    },
    /// Aggregate latency, errors and estimated traffic by tool.
    Stats {
        session: String,
    },
    /// Register one explicitly selected local JSON configuration.
    Add {
        file: PathBuf,
    },
    Enable {
        id: String,
    },
    Disable {
        id: String,
    },
    Servers,
    /// Show the most recent connection observation for each gateway/upstream pair.
    Status {
        session: String,
    },
    /// Connect, discover available tools and shut down.
    Tools(Upstreams),
    /// Serve tools over stdio, or over authenticated HTTP with --listen.
    Start {
        #[command(flatten)]
        upstreams: Upstreams,
        #[arg(long)]
        listen: Option<SocketAddr>,
        /// Environment variable containing the HTTP listener's bearer token.
        #[arg(long, default_value = "BLACKBOX_HTTP_TOKEN")]
        token_env: String,
        /// Retain bounded, key-redacted tool parameters and results.
        #[arg(long)]
        record_payloads: bool,
        #[arg(long)]
        redact_key: Vec<String>,
        #[arg(long,default_value_t=4096,value_parser=clap::value_parser!(u32).range(1..=16384))]
        payload_bytes: u32,
    },
}

#[derive(Clone, clap::ValueEnum)]
pub enum Access {
    Allow,
    Deny,
}
#[derive(Args)]
pub struct Report {
    pub session: String,
    /// Version 1 contract JSON. Defaults to observation only.
    #[arg(long)]
    pub contract: Option<PathBuf>,
}
#[derive(Subcommand)]
pub enum ContractCmd {
    /// Attach pre-action rules to hooks and MCP for this running session.
    Bind { session: String, file: PathBuf },
    /// Write a starter policy to a new file.
    Create { file: PathBuf },
    /// Validate and print the effective policy.
    Inspect { file: PathBuf },
    /// Record new violations and return the analysis. Never runs the listed commands.
    Evaluate { session: String, file: PathBuf },
}
#[derive(Subcommand)]
pub enum Recover {
    /// Review completed or interrupted batches and their safety points.
    Journal { session: String },
    /// Preview multiple files. Repeat with the returned --token and --confirm to apply.
    Batch {
        point: String,
        #[arg(required = true)]
        paths: Vec<String>,
        #[arg(long)]
        token: Option<String>,
        #[arg(long)]
        confirm: bool,
        #[arg(long)]
        parents: bool,
    },
    /// List stored snapshots, imported files and safety copies.
    List { session: String },
    /// Compare stored bytes with the current file and issue a confirmation token.
    Preview {
        point: String,
        path: String,
        /// Print up to 4096 characters per UTF-8 file. May contain private data.
        #[arg(long)]
        show: bool,
    },
    /// Apply only if current content still matches the preview (Windows).
    Apply {
        point: String,
        path: String,
        #[arg(long)]
        token: String,
        /// Authorize creation of missing safe parent directories.
        #[arg(long)]
        parents: bool,
        #[arg(long, required = true)]
        confirm: bool,
    },
}
#[derive(Subcommand)]
pub enum Capsule {
    /// Export metadata by default. Pair --snapshot and --path to include bytes.
    Export {
        session: String,
        file: PathBuf,
        #[arg(long)]
        snapshot: Option<String>,
        #[arg(long)]
        path: Vec<String>,
        #[arg(long, default_value_t = 8)]
        max_mib: u32,
        #[arg(long)]
        encrypt: bool,
    },
    /// Validate and preview a capsule without touching the database.
    Inspect {
        file: PathBuf,
        #[arg(long, default_value_t = 8)]
        max_mib: u32,
    },
    /// Import reviewed files as local recovery points only.
    Import {
        session: String,
        file: PathBuf,
        #[arg(long, default_value_t = 8)]
        max_mib: u32,
        #[arg(long)]
        token: String,
        #[arg(long, required = true)]
        confirm: bool,
    },
}
#[derive(Subcommand)]
pub enum Storage {
    /// Report allocated and reusable space and field protection.
    Usage,
    /// Migrate plaintext fields to AES-GCM with Windows DPAPI. Back up the store first.
    Encrypt {
        #[arg(long, required = true)]
        confirm: bool,
    },
    /// Configure manual expiry in days. Zero disables cleanup.
    Retention { days: u32 },
    /// Preview expired sessions or delete only the confirmed selection.
    Cleanup {
        #[arg(long)]
        token: Option<String>,
        #[arg(long)]
        confirm: bool,
    },
}
#[derive(Subcommand)]
pub enum Memory {
    /// Add a non-secret approach, error, restriction, fix or lesson.
    Add {
        session: String,
        kind: String,
        body: String,
    },
    /// Search note type and text in pages of 100.
    List {
        session: String,
        #[arg(long, default_value = "")]
        search: String,
        #[arg(long, default_value_t = 0)]
        offset: i64,
    },
    Edit {
        session: String,
        id: String,
        kind: String,
        body: String,
    },
    Delete {
        session: String,
        id: String,
    },
    /// Expose only selected notes via the read_notes stdio MCP tool.
    Serve {
        session: String,
        #[arg(long, required = true)]
        id: Vec<String>,
    },
}
