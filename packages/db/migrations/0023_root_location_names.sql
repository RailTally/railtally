CREATE INDEX `payments_order_line_idx` ON `payments` (`order_line_id`);--> statement-breakpoint
-- Top-level locations with the same name (only possible by writing to the database directly:
-- the app refuses them) would stop the unique index below. Later ones get " (duplicate <their
-- id>)", which no other name can already have, so the index can always be made; name_norm
-- follows normalizeName's rule (lowercase letters and digits only). Codex review #44 and its
-- review, data-model §13 2026-12-08.
UPDATE `locations` SET
  `name` = `locations`.`name` || ' (duplicate ' || `locations`.`id` || ')',
  `name_norm` = `locations`.`name_norm` || 'duplicate' || lower(replace(`locations`.`id`, '-', '')),
  `version` = `locations`.`version` + 1
FROM (
  SELECT `id`, row_number() OVER (PARTITION BY `collection_id`, `name_norm` ORDER BY `created_at`, `id`) - 1 AS n
  FROM `locations`
  WHERE `parent_id` IS NULL AND `deleted_at` IS NULL AND `merged_into_id` IS NULL
) AS d
WHERE `locations`.`id` = d.`id` AND d.n > 0;--> statement-breakpoint
CREATE UNIQUE INDEX `locations_root_name_uq` ON `locations` (`collection_id`,`name_norm`) WHERE "locations"."parent_id" is null and "locations"."deleted_at" is null and "locations"."merged_into_id" is null;
