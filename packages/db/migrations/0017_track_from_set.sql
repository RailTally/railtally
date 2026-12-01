-- L2 review B5: pieces that came in a set get a real flag instead of the note text "From set: ...".
-- Existing rows keep their meaning: the backfill sets the flag where the old marker text is.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_track_movements` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`item_id` text NOT NULL,
	`occurred_on` text NOT NULL,
	`from_bucket` text,
	`to_bucket` text,
	`from_flag` text DEFAULT 'none' NOT NULL,
	`to_flag` text DEFAULT 'none' NOT NULL,
	`pieces` integer NOT NULL,
	`reason` text NOT NULL,
	`order_line_id` text,
	`group_id` text,
	`from_set` integer DEFAULT false NOT NULL,
	`note` text,
	`created_at` integer NOT NULL,
	`created_by` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_line_id`) REFERENCES `order_lines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "track_movements_from_bucket_check" CHECK("__new_track_movements"."from_bucket" in ('sealed', 'used_pack', 'loose', 'on_layout')),
	CONSTRAINT "track_movements_to_bucket_check" CHECK("__new_track_movements"."to_bucket" in ('sealed', 'used_pack', 'loose', 'on_layout')),
	CONSTRAINT "track_movements_from_flag_check" CHECK("__new_track_movements"."from_flag" in ('none', 'for_sale', 'set_aside')),
	CONSTRAINT "track_movements_to_flag_check" CHECK("__new_track_movements"."to_flag" in ('none', 'for_sale', 'set_aside')),
	CONSTRAINT "track_movements_reason_check" CHECK("__new_track_movements"."reason" in ('purchase', 'open_pack', 'install', 'remove', 'sell', 'flag', 'unflag', 'damage', 'count_correction', 'import')),
	CONSTRAINT "track_movements_from_set_check" CHECK("__new_track_movements"."from_set" in (0, 1)),
	CONSTRAINT "track_movements_has_bucket_check" CHECK("__new_track_movements"."from_bucket" is not null or "__new_track_movements"."to_bucket" is not null),
	CONSTRAINT "track_movements_pieces_check" CHECK("__new_track_movements"."pieces" > 0)
);
--> statement-breakpoint
INSERT INTO `__new_track_movements`("id", "collection_id", "item_id", "occurred_on", "from_bucket", "to_bucket", "from_flag", "to_flag", "pieces", "reason", "order_line_id", "group_id", "from_set", "note", "created_at", "created_by") SELECT "id", "collection_id", "item_id", "occurred_on", "from_bucket", "to_bucket", "from_flag", "to_flag", "pieces", "reason", "order_line_id", "group_id", (CASE WHEN "note" LIKE 'From set:%' THEN 1 ELSE 0 END), "note", "created_at", "created_by" FROM `track_movements`;--> statement-breakpoint
DROP TABLE `track_movements`;--> statement-breakpoint
ALTER TABLE `__new_track_movements` RENAME TO `track_movements`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `track_movements_item_idx` ON `track_movements` (`item_id`,`occurred_on`);