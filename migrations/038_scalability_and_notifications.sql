-- Scalability indexes eliminating full table scans across The Loop,
-- predictions, dependency links, shares, and folder reviews.
CREATE INDEX IF NOT EXISTS project_files_project_idx
  ON project_files(project_id);
CREATE INDEX IF NOT EXISTS object_share_grants_project_created_idx
  ON object_share_grants(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS object_share_grants_revoked_idx
  ON object_share_grants(revoked_at);
CREATE INDEX IF NOT EXISTS dependency_share_grants_revoked_idx
  ON dependency_share_grants(revoked_at);
CREATE INDEX IF NOT EXISTS recommendation_usage_last_used_idx
  ON recommendation_usage(last_used_at_ms);
CREATE INDEX IF NOT EXISTS recommendation_usage_file_kind_idx
  ON recommendation_usage(project_file_id, kind);
CREATE INDEX IF NOT EXISTS recommendation_usage_project_recent_idx
  ON recommendation_usage(project_id, last_used_at_ms DESC);
CREATE INDEX IF NOT EXISTS claim_dependency_versions_source_idx
  ON claim_dependency_versions(source_object_id, dependency_id);
CREATE INDEX IF NOT EXISTS claim_dependencies_project_created_idx
  ON claim_dependencies(project_id, created_at);
CREATE INDEX IF NOT EXISTS scientific_object_versions_object_hash_idx
  ON scientific_object_versions(object_id, content_hash);
CREATE INDEX IF NOT EXISTS object_changes_snapshot_kind_idx
  ON object_changes(snapshot_id, kind);
CREATE INDEX IF NOT EXISTS index_failures_open_detected_idx
  ON index_failures(resolved_at, detected_at);
CREATE INDEX IF NOT EXISTS provenance_links_project_from_path_idx
  ON provenance_links(project_id, from_path);
CREATE INDEX IF NOT EXISTS provenance_links_project_to_path_idx
  ON provenance_links(project_id, to_path);
CREATE INDEX IF NOT EXISTS review_comments_approval_idx
  ON review_comments(approval_id);
CREATE INDEX IF NOT EXISTS review_requests_created_idx
  ON review_requests(created_at DESC);

-- Persisted dismissals for Loop notifications and Needs Review items, such as
-- unreadable files that the user has acknowledged.
CREATE TABLE IF NOT EXISTS loop_dismissed_notifications (
  item_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL DEFAULT '',
  dismissed_at TEXT NOT NULL
) WITHOUT ROWID;

INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (38, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
