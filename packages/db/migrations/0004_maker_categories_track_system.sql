ALTER TABLE `products` ADD `track_system_id` text REFERENCES reference_values(id);--> statement-breakpoint
-- Hand-written: drizzle-kit generated a table rebuild that selected the new column from the
-- old table (which doesn't have it). SQLite can add a column with its CHECK directly.
ALTER TABLE `manufacturers` ADD `categories` text CONSTRAINT "manufacturers_categories_check" CHECK(json_valid("categories"));
