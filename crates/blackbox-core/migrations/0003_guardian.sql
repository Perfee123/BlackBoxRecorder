-- Existing immutable evidence is left in place.
CREATE TABLE project_memory (
    id TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects,
    root_identity TEXT NOT NULL, kind TEXT NOT NULL,
    body TEXT NOT NULL CHECK(length(CAST(body AS BLOB)) BETWEEN 1 AND 4096),
    updated_ms INTEGER NOT NULL
);
CREATE INDEX project_notes ON project_memory(project_id, root_identity, updated_ms);
CREATE TABLE tool_permissions (
    server TEXT NOT NULL REFERENCES mcp_servers, tool TEXT NOT NULL,
    enabled INTEGER NOT NULL, PRIMARY KEY(server, tool)
);
-- Single-file safety copies never participate in whole-project diffs.
CREATE TABLE recovery_points (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions,
    path TEXT NOT NULL, blob_hash TEXT REFERENCES blobs, at_ms INTEGER NOT NULL
);
CREATE INDEX recovery_session ON recovery_points(session_id, at_ms);
CREATE UNIQUE INDEX guardian_findings ON events(session_id,correlation)
    WHERE source='guardian' AND kind='guardian.violation';
