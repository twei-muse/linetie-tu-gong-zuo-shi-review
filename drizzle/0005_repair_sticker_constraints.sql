CREATE TABLE IF NOT EXISTS pending_blob_deletes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  blob_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT OR IGNORE INTO pending_blob_deletes (blob_key, created_at)
SELECT image_blob_key, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM stickers
WHERE image_blob_key IS NOT NULL
  AND (
    project_id NOT IN (SELECT id FROM projects)
    OR id NOT IN (SELECT MAX(id) FROM stickers GROUP BY project_id, slot)
  );
--> statement-breakpoint
CREATE TABLE stickers_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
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
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, slot)
);
--> statement-breakpoint
INSERT INTO stickers_new (id, project_id, slot, phrase, expression, anim_type, intensity, frames, seconds, loops, note, checks, image_blob_key, image_name, image_mime, image_width, image_height, image_size, updated_at)
SELECT id, project_id, slot, phrase, expression, anim_type, intensity, frames, seconds, loops, note, checks, image_blob_key, image_name, image_mime, image_width, image_height, image_size, updated_at
FROM stickers
WHERE project_id IN (SELECT id FROM projects)
  AND id IN (SELECT MAX(id) FROM stickers GROUP BY project_id, slot);
--> statement-breakpoint
UPDATE stickers_new
SET phrase = COALESCE(
  NULLIF(phrase, ''),
  (SELECT s.phrase FROM stickers s
   WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
     AND s.id <> stickers_new.id AND s.phrase <> ''
   ORDER BY s.id DESC LIMIT 1),
  phrase
);
--> statement-breakpoint
UPDATE stickers_new
SET expression = COALESCE(
  NULLIF(expression, ''),
  (SELECT s.expression FROM stickers s
   WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
     AND s.id <> stickers_new.id AND s.expression <> ''
   ORDER BY s.id DESC LIMIT 1),
  expression
);
--> statement-breakpoint
UPDATE stickers_new
SET note = COALESCE(
  NULLIF(note, ''),
  (SELECT s.note FROM stickers s
   WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
     AND s.id <> stickers_new.id AND s.note <> ''
   ORDER BY s.id DESC LIMIT 1),
  note
);
--> statement-breakpoint
UPDATE stickers_new
SET
  image_blob_key = (SELECT s.image_blob_key FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1),
  image_name = (SELECT s.image_name FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1),
  image_mime = (SELECT s.image_mime FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1),
  image_width = (SELECT s.image_width FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1),
  image_height = (SELECT s.image_height FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1),
  image_size = (SELECT s.image_size FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1),
  anim_type = CASE WHEN anim_type = 'bounce' AND intensity = 5 AND frames = 8 AND seconds = 2 AND loops = 1 THEN COALESCE((SELECT s.anim_type FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1), anim_type) ELSE anim_type END,
  intensity = CASE WHEN anim_type = 'bounce' AND intensity = 5 AND frames = 8 AND seconds = 2 AND loops = 1 THEN COALESCE((SELECT s.intensity FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1), intensity) ELSE intensity END,
  frames = CASE WHEN anim_type = 'bounce' AND intensity = 5 AND frames = 8 AND seconds = 2 AND loops = 1 THEN COALESCE((SELECT s.frames FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1), frames) ELSE frames END,
  seconds = CASE WHEN anim_type = 'bounce' AND intensity = 5 AND frames = 8 AND seconds = 2 AND loops = 1 THEN COALESCE((SELECT s.seconds FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1), seconds) ELSE seconds END,
  loops = CASE WHEN anim_type = 'bounce' AND intensity = 5 AND frames = 8 AND seconds = 2 AND loops = 1 THEN COALESCE((SELECT s.loops FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
    ORDER BY s.id DESC LIMIT 1), loops) ELSE loops END,
  checks = CASE WHEN json_valid(checks) = 0 THEN '{}'
    WHEN json_type(checks) <> 'object' THEN '{}'
    ELSE COALESCE(json_patch(
    (SELECT CASE WHEN json_valid(s.checks) = 0 THEN '{}' WHEN json_type(s.checks) <> 'object' THEN '{}' ELSE s.checks END FROM stickers s
      WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
        AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL
      ORDER BY s.id DESC LIMIT 1),
    checks), checks) END
WHERE image_blob_key IS NULL
  AND EXISTS (SELECT 1 FROM stickers s
    WHERE s.project_id = stickers_new.project_id AND s.slot = stickers_new.slot
      AND s.id <> stickers_new.id AND s.image_blob_key IS NOT NULL);
--> statement-breakpoint
DELETE FROM pending_blob_deletes
WHERE blob_key IN (SELECT image_blob_key FROM stickers_new WHERE image_blob_key IS NOT NULL);
--> statement-breakpoint
DROP TABLE stickers;
--> statement-breakpoint
ALTER TABLE stickers_new RENAME TO stickers;
--> statement-breakpoint
CREATE INDEX stickers_project_idx ON stickers (project_id, slot);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS pending_blob_deletes_created_idx ON pending_blob_deletes (created_at);
