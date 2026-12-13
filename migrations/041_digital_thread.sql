-- Object/version endpoints for a subset of the timeline's provenance links.
-- Keeping the original links also keeps both snapshots' bytes under retention.
CREATE TABLE IF NOT EXISTS digital_thread_edges (
  link_id TEXT PRIMARY KEY REFERENCES provenance_links(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dependent_id TEXT NOT NULL REFERENCES scientific_objects(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES scientific_objects(id) ON DELETE CASCADE,
  dependent_version TEXT NOT NULL REFERENCES scientific_object_versions(id) ON DELETE CASCADE,
  source_version TEXT NOT NULL REFERENCES scientific_object_versions(id) ON DELETE CASCADE,
  dependent_snapshot TEXT NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
  source_snapshot TEXT NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
  edge_type TEXT NOT NULL,
  UNIQUE (dependent_snapshot, dependent_id, source_snapshot, source_id, edge_type)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS thread_upstream ON digital_thread_edges(project_id, dependent_id);
CREATE INDEX IF NOT EXISTS thread_downstream ON digital_thread_edges(project_id, source_id);

INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (41, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
