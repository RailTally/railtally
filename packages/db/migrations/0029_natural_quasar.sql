PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_eta_suggestions` (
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
	CONSTRAINT "eta_suggestions_eta_precision_check" CHECK("__new_eta_suggestions"."eta_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "eta_suggestions_resolution_check" CHECK("__new_eta_suggestions"."resolution" in ('accepted', 'dismissed', 'replaced'))
);
--> statement-breakpoint
INSERT INTO `__new_eta_suggestions`("id", "collection_id", "item_id", "eta_on", "eta_precision", "source_url", "note", "created_at", "created_by", "resolved_at", "resolution") SELECT "id", "collection_id", "item_id", "eta_on", "eta_precision", "source_url", "note", "created_at", "created_by", "resolved_at", "resolution" FROM `eta_suggestions`;--> statement-breakpoint
DROP TABLE `eta_suggestions`;--> statement-breakpoint
ALTER TABLE `__new_eta_suggestions` RENAME TO `eta_suggestions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `eta_suggestions_item_idx` ON `eta_suggestions` (`item_id`);