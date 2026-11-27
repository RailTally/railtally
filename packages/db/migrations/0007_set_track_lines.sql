CREATE TABLE `set_track_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`pack_item_id` text NOT NULL,
	`product_id` text NOT NULL,
	`pieces` integer NOT NULL,
	`added_on` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pack_item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "set_track_lines_pieces_check" CHECK("set_track_lines"."pieces" > 0)
);
--> statement-breakpoint
CREATE INDEX `set_track_lines_pack_idx` ON `set_track_lines` (`pack_item_id`);