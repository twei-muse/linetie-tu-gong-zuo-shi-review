UPDATE stickers SET checks = json_object(
    'phraseFinal', CASE WHEN json_type(checks, '$.phraseFinal') = 'true' THEN json('true') ELSE json('false') END,
    'drawn', CASE WHEN json_type(checks, '$.drawn') = 'true' THEN json('true') ELSE json('false') END,
    'textChecked', CASE WHEN json_type(checks, '$.textChecked') = 'true' THEN json('true') ELSE json('false') END,
    'animated', CASE WHEN json_type(checks, '$.animated') = 'true' THEN json('true') ELSE json('false') END,
    'specChecked', CASE WHEN json_type(checks, '$.specChecked') = 'true' THEN json('true') ELSE json('false') END)
WHERE CASE WHEN json_valid(checks) = 0 THEN 0 WHEN json_type(checks) <> 'object' THEN 0 ELSE ((json_type(checks, '$.phraseFinal') IS NOT NULL AND json_type(checks, '$.phraseFinal') NOT IN ('true', 'false')) OR (json_type(checks, '$.drawn') IS NOT NULL AND json_type(checks, '$.drawn') NOT IN ('true', 'false')) OR (json_type(checks, '$.textChecked') IS NOT NULL AND json_type(checks, '$.textChecked') NOT IN ('true', 'false')) OR (json_type(checks, '$.animated') IS NOT NULL AND json_type(checks, '$.animated') NOT IN ('true', 'false')) OR (json_type(checks, '$.specChecked') IS NOT NULL AND json_type(checks, '$.specChecked') NOT IN ('true', 'false'))) END;
--> statement-breakpoint
UPDATE projects SET submission = json_object(
    'allImages', CASE WHEN json_type(submission, '$.allImages') = 'true' THEN json('true') ELSE json('false') END,
    'textChecked', CASE WHEN json_type(submission, '$.textChecked') = 'true' THEN json('true') ELSE json('false') END,
    'mainTab', CASE WHEN json_type(submission, '$.mainTab') = 'true' THEN json('true') ELSE json('false') END,
    'aiDeclared', CASE WHEN json_type(submission, '$.aiDeclared') = 'true' THEN json('true') ELSE json('false') END,
    'titleReady', CASE WHEN json_type(submission, '$.titleReady') = 'true' THEN json('true') ELSE json('false') END,
    'priceReady', CASE WHEN json_type(submission, '$.priceReady') = 'true' THEN json('true') ELSE json('false') END)
WHERE CASE WHEN json_valid(submission) = 0 THEN 0 WHEN json_type(submission) <> 'object' THEN 0 ELSE ((json_type(submission, '$.allImages') IS NOT NULL AND json_type(submission, '$.allImages') NOT IN ('true', 'false')) OR (json_type(submission, '$.textChecked') IS NOT NULL AND json_type(submission, '$.textChecked') NOT IN ('true', 'false')) OR (json_type(submission, '$.mainTab') IS NOT NULL AND json_type(submission, '$.mainTab') NOT IN ('true', 'false')) OR (json_type(submission, '$.aiDeclared') IS NOT NULL AND json_type(submission, '$.aiDeclared') NOT IN ('true', 'false')) OR (json_type(submission, '$.titleReady') IS NOT NULL AND json_type(submission, '$.titleReady') NOT IN ('true', 'false')) OR (json_type(submission, '$.priceReady') IS NOT NULL AND json_type(submission, '$.priceReady') NOT IN ('true', 'false'))) END;
