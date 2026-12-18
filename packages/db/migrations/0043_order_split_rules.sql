-- Order split rules (data-model §13, 2026-12-18): allocation_method now says only how shipping
-- (and a sale's shipping cost) is spread; tax, fees and discount always go by price. The old
-- single choice mostly held the order form's default (by price), not a choice about shipping,
-- so every existing order starts over with shipping spread evenly. The stored alloc_* columns
-- are rewritten to match by core `applyOrderSplitRules` when the server starts.
UPDATE `orders` SET `allocation_method` = 'even' WHERE `allocation_method` <> 'even';
