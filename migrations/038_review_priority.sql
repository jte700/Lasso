-- How pressing a review asked for by name is: low, medium or high, chosen
-- when it is asked for. Reviews asked for before this were medium.
ALTER TABLE review_requests ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium';

INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (38, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
