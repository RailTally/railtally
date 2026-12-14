CREATE TABLE `series_entry_products` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`series_id` text NOT NULL,
	`product_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`entry_id`,`series_id`) REFERENCES `series_entries`(`id`,`series_id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `series_entry_products_entry_product_uq` ON `series_entry_products` (`entry_id`,`product_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `series_entry_products_series_product_uq` ON `series_entry_products` (`series_id`,`product_id`);--> statement-breakpoint
CREATE INDEX `series_entry_products_product_idx` ON `series_entry_products` (`product_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_series_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`series_id` text NOT NULL,
	`position` integer NOT NULL,
	`number` text,
	`number_norm` text,
	`label` text NOT NULL,
	`kind` text DEFAULT 'regular' NOT NULL,
	`note` text,
	`product_id` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`series_id`) REFERENCES `series`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "series_entries_kind_check" CHECK("__new_series_entries"."kind" in ('regular', 'special'))
);
--> statement-breakpoint
INSERT INTO `__new_series_entries`("id", "collection_id", "created_at", "updated_at", "series_id", "position", "label", "product_id") SELECT "id", "collection_id", 0, 0, "series_id", "position", "label", "product_id" FROM `series_entries`;--> statement-breakpoint
DROP TABLE `series_entries`;--> statement-breakpoint
ALTER TABLE `__new_series_entries` RENAME TO `series_entries`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `series_entries_series_idx` ON `series_entries` (`series_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `series_entries_id_series_uq` ON `series_entries` (`id`,`series_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `series_entries_number_uq` ON `series_entries` (`series_id`,`number_norm`) WHERE "series_entries"."number_norm" is not null and "series_entries"."deleted_at" is null;