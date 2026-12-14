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
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`series_id`) REFERENCES `series`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "series_entries_kind_check" CHECK("__new_series_entries"."kind" in ('regular', 'special'))
);
--> statement-breakpoint
INSERT INTO `__new_series_entries`("id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "series_id", "position", "number", "number_norm", "label", "kind", "note") SELECT "id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "series_id", "position", "number", "number_norm", "label", "kind", "note" FROM `series_entries`;--> statement-breakpoint
DROP TABLE `series_entries`;--> statement-breakpoint
ALTER TABLE `__new_series_entries` RENAME TO `series_entries`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `series_entries_series_idx` ON `series_entries` (`series_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `series_entries_id_series_uq` ON `series_entries` (`id`,`series_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `series_entries_number_uq` ON `series_entries` (`series_id`,`number_norm`) WHERE "series_entries"."number_norm" is not null and "series_entries"."deleted_at" is null;