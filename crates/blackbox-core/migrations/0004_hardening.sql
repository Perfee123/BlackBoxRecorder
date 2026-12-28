CREATE TABLE recovery_journal (
 id TEXT PRIMARY KEY REFERENCES recovery_points, batch TEXT NOT NULL, ordinal INTEGER NOT NULL,
 point TEXT NOT NULL, target_hash TEXT NOT NULL, stage TEXT NOT NULL,
 state TEXT NOT NULL CHECK (state IN ('prepared','staged','applied','failed','interrupted','review')),
 updated_ms INTEGER NOT NULL
);
CREATE INDEX recovery_pending ON recovery_journal(state, updated_ms);
CREATE TABLE storage_settings (
 id INTEGER PRIMARY KEY CHECK(id=1), protected INTEGER NOT NULL DEFAULT 0,
 keep_days INTEGER CHECK(keep_days BETWEEN 1 AND 36500)
);
INSERT INTO storage_settings(id) VALUES(1);
ALTER TABLE project_memory ADD COLUMN sealed BLOB;
CREATE TABLE client_permissions(
 server TEXT NOT NULL REFERENCES mcp_servers, client TEXT NOT NULL, tool TEXT NOT NULL,
 enabled INTEGER NOT NULL, PRIMARY KEY(server,client,tool)
);
CREATE INDEX unfinished_verifications ON verification_results(status) WHERE status='running';
CREATE INDEX unfinished_calls ON mcp_requests(status) WHERE status='pending';

ALTER TABLE blobs ADD COLUMN protected INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN sealed BLOB;
ALTER TABLE verification_results ADD COLUMN sealed BLOB;
ALTER TABLE storage_settings ADD COLUMN probe BLOB;

CREATE TABLE recovery_batches(
 id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions,
 started_ms INTEGER NOT NULL, state TEXT NOT NULL, plan TEXT NOT NULL
);
CREATE INDEX active_recoveries ON recovery_batches(state);

CREATE TABLE session_policy(
 session_id TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,
 rules TEXT NOT NULL CHECK(length(CAST(rules AS BLOB))<=65536)
);
ALTER TABLE mcp_servers ADD COLUMN concurrency INTEGER NOT NULL DEFAULT 16;
ALTER TABLE mcp_servers ADD COLUMN discovery_retries INTEGER NOT NULL DEFAULT 0;
CREATE INDEX protected_sessions ON recovery_points(session_id);
