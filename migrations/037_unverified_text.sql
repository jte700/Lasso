-- Text added to a Word document where no Lasso was recording: a save that
-- came from somewhere else rather than from Word on this Mac. Nothing can say
-- whether a person or an AI wrote it, so it is kept as unverified, as runs
-- over the version's readable text: { arrivals: [{ savedBy, after, at }],
-- spans: [{ s, e, a }] } with a an arrival's place in the list.
ALTER TABLE ai_spans ADD COLUMN unseen_json TEXT;

-- The names Word saved documents under on this Mac, learned from saves made
-- while Word had the document open here, so a save Word made as it closed
-- (heard once its owner file was gone) is still known as this Mac's.
CREATE TABLE IF NOT EXISTS word_local_savers (
  name TEXT PRIMARY KEY,
  seen_at TEXT NOT NULL
) WITHOUT ROWID;

INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (37, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
