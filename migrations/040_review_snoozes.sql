-- A review put out of sight for a while, as an inbox snoozes a conversation:
-- until a time, or, with no time, until its folder is next saved. Keyed by
-- the review: 'folder:<project id>' for a folder's own review of its edits,
-- 'request:<request id>' for one asked for by name. Approving ends it.
CREATE TABLE IF NOT EXISTS review_snoozes (
  review_key TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  until_at TEXT,
  snoozed_at TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES actors(id)
) WITHOUT ROWID;

INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (40, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
