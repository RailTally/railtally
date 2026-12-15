PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_series` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`global_key` text,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`aliases` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'user' NOT NULL,
	`user_modified` integer DEFAULT false NOT NULL,
	`merged_into_id` text,
	`scale_ids` text,
	`sort_order` integer,
	`notes` text,
	`manufacturer_id` text,
	`description` text,
	`community_id` text,
	`community_revision` integer,
	`community_licence` text,
	`community_credit` text,
	`catalog_send_state` text DEFAULT 'none' NOT NULL,
	`catalog_send_state_at` integer,
	`catalog_submission_id` text,
	`catalog_sent` text,
	`catalog_review_note` text,
	`catalog_offers` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`manufacturer_id`) REFERENCES `manufacturers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `series`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "series_aliases_check" CHECK(json_valid("__new_series"."aliases")),
	CONSTRAINT "series_hidden_check" CHECK("__new_series"."hidden" in (0, 1)),
	CONSTRAINT "series_origin_check" CHECK("__new_series"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "series_user_modified_check" CHECK("__new_series"."user_modified" in (0, 1)),
	CONSTRAINT "series_scale_ids_check" CHECK(json_valid("__new_series"."scale_ids")),
	CONSTRAINT "series_catalog_send_state_check" CHECK("__new_series"."catalog_send_state" in ('none', 'dismissed', 'submitted', 'approved', 'rejected')),
	CONSTRAINT "series_catalog_sent_check" CHECK(json_valid("__new_series"."catalog_sent")),
	CONSTRAINT "series_catalog_offers_check" CHECK(json_valid("__new_series"."catalog_offers"))
);
--> statement-breakpoint
INSERT INTO `__new_series`("id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "global_key", "name", "name_norm", "aliases", "hidden", "origin", "user_modified", "merged_into_id", "scale_ids", "sort_order", "notes", "manufacturer_id", "description", "community_id") SELECT "id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "global_key", "name", "name_norm", "aliases", "hidden", "origin", "user_modified", "merged_into_id", "scale_ids", "sort_order", "notes", "manufacturer_id", "description", "community_id" FROM `series`;--> statement-breakpoint
DROP TABLE `series`;--> statement-breakpoint
ALTER TABLE `__new_series` RENAME TO `series`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `series_global_key_uq` ON `series` (`collection_id`,`global_key`) WHERE "series"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `series_name_uq` ON `series` (`collection_id`,`name_norm`) WHERE "series"."deleted_at" is null and "series"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `series_merged_into_idx` ON `series` (`merged_into_id`);--> statement-breakpoint
ALTER TABLE `series_entries` ADD `community_entry_id` text;