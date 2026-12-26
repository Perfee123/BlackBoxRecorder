CREATE TABLE projects (
    id INTEGER PRIMARY KEY, root TEXT NOT NULL UNIQUE
);
CREATE TABLE sessions (
    id TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects,
    client TEXT, started_ms INTEGER NOT NULL, ended_ms INTEGER,
    status TEXT NOT NULL CHECK(status IN ('running','stopping','stopped','interrupted')),
    exclusions TEXT NOT NULL, git_baseline TEXT NOT NULL
);
CREATE INDEX session_project ON sessions(project_id, started_ms);
CREATE TABLE events (
    id INTEGER PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1,
    session_id TEXT NOT NULL REFERENCES sessions, at_ms INTEGER NOT NULL,
    source TEXT NOT NULL, kind TEXT NOT NULL, correlation TEXT,
    metadata TEXT NOT NULL CHECK(length(CAST(metadata AS BLOB)) <= 65536)
);
CREATE INDEX timeline ON events(session_id, id);
CREATE INDEX correlation ON events(correlation) WHERE correlation IS NOT NULL;
CREATE TABLE checkpoints (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions,
    at_ms INTEGER NOT NULL, snapshot INTEGER NOT NULL, issues TEXT NOT NULL
);
CREATE INDEX checkpoint_session ON checkpoints(session_id, at_ms);
CREATE TABLE blobs (hash TEXT PRIMARY KEY, data BLOB NOT NULL);
CREATE TABLE checkpoint_files (
    checkpoint_id TEXT NOT NULL REFERENCES checkpoints, path TEXT NOT NULL,
    hash TEXT NOT NULL, size INTEGER NOT NULL, blob_hash TEXT REFERENCES blobs,
    PRIMARY KEY(checkpoint_id, path)
);
CREATE TABLE verification_results (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions, cwd TEXT NOT NULL,
    command TEXT NOT NULL, started_ms INTEGER NOT NULL, ended_ms INTEGER,
    duration_ms INTEGER, exit_code INTEGER, status TEXT NOT NULL, output TEXT
);
CREATE INDEX verification_session ON verification_results(session_id, started_ms);
CREATE TABLE mcp_servers (
    id TEXT PRIMARY KEY, config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE mcp_requests (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions,
    gateway_id TEXT NOT NULL, client TEXT, downstream_id TEXT NOT NULL,
    server TEXT NOT NULL, tool TEXT NOT NULL, started_ms INTEGER NOT NULL,
    ended_ms INTEGER, duration_ms INTEGER, request_bytes INTEGER NOT NULL,
    response_bytes INTEGER, status TEXT NOT NULL
);
CREATE INDEX mcp_history ON mcp_requests(session_id, started_ms);
