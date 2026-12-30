ALTER TABLE stickers ADD COLUMN prev_image_blob_key TEXT;
--> statement-breakpoint
ALTER TABLE stickers ADD COLUMN prev_image_name TEXT;
--> statement-breakpoint
ALTER TABLE stickers ADD COLUMN prev_image_mime TEXT;
--> statement-breakpoint
ALTER TABLE stickers ADD COLUMN prev_image_width INTEGER;
--> statement-breakpoint
ALTER TABLE stickers ADD COLUMN prev_image_height INTEGER;
--> statement-breakpoint
ALTER TABLE stickers ADD COLUMN prev_image_size INTEGER;
