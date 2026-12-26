-- Earlier sessions retain their path-based baseline for historical inspection.
ALTER TABLE sessions ADD COLUMN root_identity TEXT;
