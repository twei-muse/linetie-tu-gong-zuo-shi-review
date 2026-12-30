ALTER TABLE projects ADD COLUMN reference_blob_key TEXT;
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN reference_name TEXT;
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN reference_mime TEXT;
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN reference_width INTEGER;
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN reference_height INTEGER;
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN reference_size INTEGER;
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN reference_description TEXT NOT NULL DEFAULT '';
