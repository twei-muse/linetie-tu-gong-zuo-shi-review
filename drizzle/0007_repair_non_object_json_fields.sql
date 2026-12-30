UPDATE stickers SET checks = '{}' WHERE CASE WHEN json_valid(checks) = 0 THEN 1 WHEN json_type(checks) <> 'object' THEN 1 ELSE 0 END;
--> statement-breakpoint
UPDATE projects SET submission = '{}' WHERE CASE WHEN json_valid(submission) = 0 THEN 1 WHEN json_type(submission) <> 'object' THEN 1 ELSE 0 END;
