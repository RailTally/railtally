-- Full-text search (docs/data-model.md §8 "Search"). Hand-written: drizzle-kit
-- can't generate FTS5 virtual tables. Rows are maintained by packages/core
-- whenever an item, its product, road names or modifications change.

-- Words: names, road names and marks, notes, tags, location path. Accent-insensitive.
CREATE VIRTUAL TABLE `search_index` USING fts5(
	item_id UNINDEXED,
	collection_id UNINDEXED,
	body,
	tokenize = 'unicode61 remove_diacritics 2'
);
--> statement-breakpoint
-- Codes: catalog numbers, identifiers and every road number (current, delivered,
-- previous). Trigram so a partial "8521" finds "176-8521".
CREATE VIRTUAL TABLE `search_codes` USING fts5(
	item_id UNINDEXED,
	collection_id UNINDEXED,
	codes,
	tokenize = 'trigram'
);
