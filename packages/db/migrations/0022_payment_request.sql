ALTER TABLE `payments` ADD `request_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `payments_collection_request_uq` ON `payments` (`collection_id`,`request_id`);