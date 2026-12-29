-- Every recorded object version is written to each index of its table, and on
-- a large folder those take three quarters of the room the rows do. These
-- answered nothing another index does not.

-- An object's versions are found by UNIQUE(object_id, snapshot_id). Only one
-- question also needs the content hash: whether a later reading of the same
-- bytes marked a cell as a formula (FORMULA_CELL in src/loop/history.js).
-- An index of the formula cells alone answers it, and most rows are not one.
-- SQLite uses it only where a query has this same condition.
DROP INDEX IF EXISTS scientific_object_versions_object_hash_idx;
CREATE INDEX IF NOT EXISTS scientific_object_versions_formula_idx
  ON scientific_object_versions(object_id, content_hash)
  WHERE json_extract(metadata_json, '$.formula') = 1;

-- The start of object_changes_snapshot_kind_idx(snapshot_id, kind).
DROP INDEX IF EXISTS object_changes_snapshot_idx;
-- The same columns as UNIQUE(project_file_id, snapshot_id).
DROP INDEX IF EXISTS document_edit_layer_lookup_idx;
-- Usage is read by when it was last used, never by when it first happened.
DROP INDEX IF EXISTS recommendation_usage_project_time_idx;

-- 041 and 042 belong to a branch not merged yet; a number used twice is applied once.
INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (43, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
