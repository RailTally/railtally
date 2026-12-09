-- Search rows that failed to update (Codex adversarial review 2026-12-09, batch 7): kept here so
-- the next search, even after a restart, rebuilds them. item_id '' = the whole collection.
-- Derived data like search_index: never exported or archived on its own.
CREATE TABLE `search_pending` (
	`collection_id` text NOT NULL,
	`item_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY (`collection_id`, `item_id`)
) WITHOUT ROWID;
