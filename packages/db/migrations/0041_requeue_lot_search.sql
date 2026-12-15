-- Migration 0031 cleared counted track's condition note, which item search indexes, but queued
-- only the lots that lost a location or serial number, so an old note kept matching searches
-- until a full reindex (Antigravity review M1). A lot no longer holds a note, so the ones it
-- cleared can't be picked out: every lot is queued again (search_pending is read at the next
-- search). Never edit 0031 itself: migrations are forward-only.
INSERT OR IGNORE INTO `search_pending` (`collection_id`, `item_id`, `created_at`)
SELECT `collection_id`, `id`, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM `items`
WHERE `tracking_mode` = 'lot';
