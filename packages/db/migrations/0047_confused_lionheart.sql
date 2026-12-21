PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`order_id` text NOT NULL,
	`kind` text NOT NULL,
	`paid_on` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`method` text,
	`note` text,
	`reference` text,
	`receipt_link_id` text,
	`order_line_id` text,
	`request_id` text,
	`request_key` text,
	`left_out_of_spending` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`receipt_link_id`) REFERENCES `attachment_links`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_line_id`) REFERENCES `order_lines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "payments_kind_check" CHECK("__new_payments"."kind" in ('deposit', 'payment', 'balance', 'refund', 'adjustment')),
	CONSTRAINT "payments_left_out_of_spending_check" CHECK("__new_payments"."left_out_of_spending" in (0, 1)),
	CONSTRAINT "payments_amount_check" CHECK("__new_payments"."amount_minor" >= 0)
);
--> statement-breakpoint
INSERT INTO `__new_payments`("id", "collection_id", "order_id", "kind", "paid_on", "amount_minor", "currency", "method", "note", "reference", "receipt_link_id", "order_line_id", "request_id", "request_key", "created_at", "created_by") SELECT "id", "collection_id", "order_id", "kind", "paid_on", "amount_minor", "currency", "method", "note", "reference", "receipt_link_id", "order_line_id", "request_id", "request_key", "created_at", "created_by" FROM `payments`;--> statement-breakpoint
DROP TABLE `payments`;--> statement-breakpoint
ALTER TABLE `__new_payments` RENAME TO `payments`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `payments_order_idx` ON `payments` (`order_id`);--> statement-breakpoint
CREATE INDEX `payments_order_line_idx` ON `payments` (`order_line_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `payments_collection_request_uq` ON `payments` (`collection_id`,`request_id`);