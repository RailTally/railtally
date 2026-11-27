PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_road_names` (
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
	`reporting_mark` text,
	`kind` text NOT NULL,
	`is_fictional` integer DEFAULT false NOT NULL,
	`share_with_community` integer DEFAULT true NOT NULL,
	`country` text,
	`active_from_year` integer,
	`active_to_year` integer,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `road_names`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "road_names_aliases_check" CHECK(json_valid("__new_road_names"."aliases")),
	CONSTRAINT "road_names_hidden_check" CHECK("__new_road_names"."hidden" in (0, 1)),
	CONSTRAINT "road_names_origin_check" CHECK("__new_road_names"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "road_names_user_modified_check" CHECK("__new_road_names"."user_modified" in (0, 1)),
	CONSTRAINT "road_names_scale_ids_check" CHECK(json_valid("__new_road_names"."scale_ids")),
	CONSTRAINT "road_names_kind_check" CHECK("__new_road_names"."kind" in ('class1', 'regional', 'shortline', 'leasing', 'private_owner', 'fictional', 'fantasy')),
	CONSTRAINT "road_names_is_fictional_check" CHECK("__new_road_names"."is_fictional" in (0, 1)),
	CONSTRAINT "road_names_share_with_community_check" CHECK("__new_road_names"."share_with_community" in (0, 1))
);
--> statement-breakpoint
INSERT INTO `__new_road_names`("id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "global_key", "name", "name_norm", "aliases", "hidden", "origin", "user_modified", "merged_into_id", "scale_ids", "sort_order", "notes", "reporting_mark", "kind", "is_fictional", "share_with_community", "country", "active_from_year", "active_to_year") SELECT "id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "global_key", "name", "name_norm", "aliases", "hidden", "origin", "user_modified", "merged_into_id", "scale_ids", "sort_order", "notes", "reporting_mark", "kind", "is_fictional", "share_with_community", "country", "active_from_year", "active_to_year" FROM `road_names`;--> statement-breakpoint
DROP TABLE `road_names`;--> statement-breakpoint
ALTER TABLE `__new_road_names` RENAME TO `road_names`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `road_names_global_key_uq` ON `road_names` (`collection_id`,`global_key`) WHERE "road_names"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `road_names_name_uq` ON `road_names` (`collection_id`,`name_norm`) WHERE "road_names"."deleted_at" is null and "road_names"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `road_names_merged_into_idx` ON `road_names` (`merged_into_id`);--> statement-breakpoint
CREATE INDEX `road_names_mark_idx` ON `road_names` (`collection_id`,`reporting_mark`);--> statement-breakpoint
ALTER TABLE `products` ADD `factory_reporting_mark` text;--> statement-breakpoint
ALTER TABLE `items` ADD `delivered_reporting_mark` text;--> statement-breakpoint
ALTER TABLE `items` ADD `current_reporting_mark` text;