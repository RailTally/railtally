CREATE TABLE `eta_suggestions` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`item_id` text NOT NULL,
	`eta_on` text NOT NULL,
	`eta_precision` text NOT NULL,
	`source_url` text,
	`note` text,
	`created_at` integer NOT NULL,
	`created_by` text,
	`resolved_at` integer,
	`resolution` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "eta_suggestions_eta_precision_check" CHECK("eta_suggestions"."eta_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "eta_suggestions_resolution_check" CHECK("eta_suggestions"."resolution" in ('accepted', 'dismissed'))
);
--> statement-breakpoint
CREATE INDEX `eta_suggestions_item_idx` ON `eta_suggestions` (`item_id`);