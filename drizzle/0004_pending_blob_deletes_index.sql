CREATE TABLE IF NOT EXISTS pending_blob_deletes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  blob_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS pending_blob_deletes_created_idx ON pending_blob_deletes (created_at);
