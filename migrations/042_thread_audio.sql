-- A transcript belongs to a particular recording in a particular folder.
-- Identical bytes in a different file do not inherit the annotations.
CREATE TABLE IF NOT EXISTS thread_audio_imports (
  snapshot_id TEXT PRIMARY KEY REFERENCES snapshots(id) ON DELETE CASCADE,
  project_file_id TEXT NOT NULL REFERENCES project_files(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS thread_audio_recording_idx
  ON thread_audio_imports(project_file_id, content_hash);

-- Only pointers and times here. The native source objects contain the text.
CREATE TABLE IF NOT EXISTS thread_audio_segments (
  snapshot_id TEXT NOT NULL REFERENCES thread_audio_imports(snapshot_id) ON DELETE CASCADE,
  start_ms INTEGER NOT NULL CHECK (start_ms >= 0),
  end_ms INTEGER NOT NULL CHECK (end_ms > start_ms),
  version_id TEXT NOT NULL REFERENCES scientific_object_versions(id) ON DELETE CASCADE,
  PRIMARY KEY(snapshot_id, start_ms, end_ms, version_id)
) WITHOUT ROWID;

INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (42, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
