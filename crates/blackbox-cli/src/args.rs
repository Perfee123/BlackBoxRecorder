use clap::{Args, Parser, Subcommand};
use std::{net::SocketAddr, path::PathBuf};

#[derive(Parser)]
#[command(
    name = "bbr",
    bin_name = "bbr",
    display_name = "BlackBoxRecorder",
    version,
    about = "BlackBoxRecorder local flight recorder for development sessions"
)]
pub struct Cli {
    /// Private recording directory. Defaults to the current user's local app data.
    #[arg(long, global = true, env = "BLACKBOX_DATA_DIR")]
    pub data_dir: Option<PathBuf>,
    #[command(subcommand)]
    pub command: Command,
}
#[derive(Subcommand)]
pub enum Command {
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
    /// Start a foreground recorder. The first JSON line contains its session ID.
    Start {
        #[arg(long)]
        project: PathBuf,
        #[arg(long)]
        client: Option<String>,
        /// Exclude matching path components (case insensitive, one '*' allowed).
        #[arg(long)]
        exclude: Vec<String>,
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
