CREATE INDEX `payments_order_line_idx` ON `payments` (`order_line_id`);--> statement-breakpoint
-- Top-level locations with the same name (only possible by writing to the database directly:
-- the app refuses them) would stop the unique index below. Later ones get " (duplicate <their
-- id>)"; name_norm follows normalizeName's rule (lowercase letters and digits only). Codex
-- review #44 and its reviews, data-model §13 2026-12-08.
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
-- Someone may already have typed that very name. Then the renamed row (never theirs) also gets
-- random letters, so the index below can be made.
UPDATE `locations` SET
  `name` = `locations`.`name` || ' ' || d.r,
  `name_norm` = `locations`.`name_norm` || d.r
FROM (
  SELECT `id`, lower(hex(randomblob(6))) AS r, row_number() OVER (
    PARTITION BY `collection_id`, `name_norm`
    ORDER BY `name` LIKE '% (duplicate ' || `id` || ')', `created_at`, `id`
  ) - 1 AS n
  FROM `locations`
  WHERE `parent_id` IS NULL AND `deleted_at` IS NULL AND `merged_into_id` IS NULL
) AS d
WHERE `locations`.`id` = d.`id` AND d.n > 0;--> statement-breakpoint
CREATE UNIQUE INDEX `locations_root_name_uq` ON `locations` (`collection_id`,`name_norm`) WHERE "locations"."parent_id" is null and "locations"."deleted_at" is null and "locations"."merged_into_id" is null;
