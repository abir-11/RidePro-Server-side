-- Stored messages that still carry the old product name. Account emails are left alone: they are sign-in names.
UPDATE "Announcement" SET "title" = replace("title", 'DriveMate', 'RidePro'), "body" = replace("body", 'DriveMate', 'RidePro')
WHERE "title" LIKE '%DriveMate%' OR "body" LIKE '%DriveMate%';
UPDATE "Notification" SET "title" = replace("title", 'DriveMate', 'RidePro'), "body" = replace("body", 'DriveMate', 'RidePro')
WHERE "title" LIKE '%DriveMate%' OR "body" LIKE '%DriveMate%';
