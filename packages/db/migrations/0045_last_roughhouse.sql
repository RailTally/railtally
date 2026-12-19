CREATE TABLE `catalog_photo_sends` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`product_id` text NOT NULL,
	`attachment_id` text NOT NULL,
	`send_id` text NOT NULL,
	`catalog_photo_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`note` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`attachment_id`) REFERENCES `attachments`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "catalog_photo_sends_status_check" CHECK("catalog_photo_sends"."status" in ('pending', 'approved', 'rejected', 'removed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_photo_sends_uq` ON `catalog_photo_sends` (`product_id`,`attachment_id`);--> statement-breakpoint
CREATE INDEX `catalog_photo_sends_attachment_idx` ON `catalog_photo_sends` (`attachment_id`);