ALTER TABLE `service_jobs` ADD `exclude_tag_id` text REFERENCES reference_values(id);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_service_records` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`item_id` text NOT NULL,
	`job_id` text,
	`label` text NOT NULL,
	`done_on` text NOT NULL,
	`performed_by` text DEFAULT 'self' NOT NULL,
	`performed_by_member_id` text,
	`performed_by_name` text,
	`note` text,
	`cost_minor` integer,
	`cost_currency` text,
	`group_id` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`job_id`) REFERENCES `service_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`performed_by_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "service_records_performed_by_check" CHECK("__new_service_records"."performed_by" in ('self', 'member', 'third_party')),
	CONSTRAINT "service_records_cost_minor_currency_check" CHECK(("__new_service_records"."cost_minor" is null) = ("__new_service_records"."cost_currency" is null))
);
--> statement-breakpoint
INSERT INTO `__new_service_records`("id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "item_id", "job_id", "label", "done_on", "performed_by", "performed_by_member_id", "performed_by_name", "note", "group_id") SELECT "id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "item_id", "job_id", "label", "done_on", "performed_by", "performed_by_member_id", "performed_by_name", "note", "group_id" FROM `service_records`;--> statement-breakpoint
DROP TABLE `service_records`;--> statement-breakpoint
ALTER TABLE `__new_service_records` RENAME TO `service_records`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `service_records_item_idx` ON `service_records` (`item_id`);--> statement-breakpoint
CREATE INDEX `service_records_job_idx` ON `service_records` (`job_id`);--> statement-breakpoint
CREATE INDEX `service_records_group_idx` ON `service_records` (`group_id`);