UPDATE stickers SET checks = '{}' WHERE NOT json_valid(checks);
--> statement-breakpoint
UPDATE projects SET submission = '{}' WHERE NOT json_valid(submission);
