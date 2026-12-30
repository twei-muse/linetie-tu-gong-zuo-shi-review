DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  character TEXT NOT NULL DEFAULT '',
  style TEXT NOT NULL DEFAULT '',
  sticker_count INTEGER NOT NULL DEFAULT 16,
  status TEXT NOT NULL DEFAULT 'planning',
  main_slot INTEGER,
  tab_slot INTEGER,
  submission TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE stickers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  slot INTEGER NOT NULL,
  phrase TEXT NOT NULL DEFAULT '',
  expression TEXT NOT NULL DEFAULT '',
  anim_type TEXT NOT NULL DEFAULT 'bounce',
  intensity INTEGER NOT NULL DEFAULT 5,
  frames INTEGER NOT NULL DEFAULT 8,
  seconds INTEGER NOT NULL DEFAULT 2,
  loops INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  checks TEXT NOT NULL DEFAULT '{}',
  image_blob_key TEXT,
  image_name TEXT,
  image_mime TEXT,
  image_width INTEGER,
  image_height INTEGER,
  image_size INTEGER,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX stickers_project_idx ON stickers (project_id, slot);
