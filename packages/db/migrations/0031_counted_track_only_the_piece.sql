-- Counted track is only what the piece is (data-model §13 2026-12-11 "Counted track"): no
-- condition, packaging, place, serial number, box barcode, acquired date, estimated cost or
-- for-sale flag on a lot. Their price paid stays: it still counts as the lot's cost from
-- before, shown on the Track page, and keeps its acquired date (the date its exchange rate
-- is looked up on; Codex adversarial review of e57469c). Search is rebuilt for the lots that lose a location or
-- serial number (search_pending is read at the next search).
INSERT OR IGNORE INTO `search_pending` (`collection_id`, `item_id`, `created_at`)
SELECT `collection_id`, `id`, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM `items`
WHERE `tracking_mode` = 'lot' AND (`location_id` IS NOT NULL OR `serial_number` IS NOT NULL);
--> statement-breakpoint
UPDATE `items`
SET `condition_grade` = NULL,
	`condition_note` = NULL,
	`packaging_type_id` = NULL,
	`box_condition_grade` = NULL,
	`location_id` = NULL,
	`serial_number` = NULL,
	`box_barcode` = NULL,
	`acquired_on` = CASE WHEN `price_paid_minor` IS NULL THEN NULL ELSE `acquired_on` END,
	`acquired_precision` = CASE WHEN `price_paid_minor` IS NULL THEN NULL ELSE `acquired_precision` END,
	`estimated_cost_minor` = NULL,
	`estimated_cost_currency` = NULL,
	`for_sale` = 0
WHERE `tracking_mode` = 'lot';
