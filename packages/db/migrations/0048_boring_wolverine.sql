CREATE TABLE `service_job_skips` (
	`job_id` text NOT NULL,
	`item_id` text NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`job_id`, `item_id`),
	FOREIGN KEY (`job_id`) REFERENCES `service_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `service_job_skips_item_idx` ON `service_job_skips` (`item_id`);--> statement-breakpoint
CREATE TABLE `service_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`interval_months` integer NOT NULL,
	`category` text NOT NULL,
	`tag_id` text,
	`starts_on` text NOT NULL,
	`notes` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tag_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "service_jobs_category_check" CHECK("service_jobs"."category" in ('locomotive', 'rolling_stock', 'structure', 'track', 'electronics', 'scenery', 'vehicle', 'figure', 'accessory')),
	CONSTRAINT "service_jobs_interval_check" CHECK("service_jobs"."interval_months" between 1 and 240)
);
--> statement-breakpoint
CREATE INDEX `service_jobs_collection_idx` ON `service_jobs` (`collection_id`);--> statement-breakpoint
CREATE TABLE `service_records` (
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
	`group_id` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`job_id`) REFERENCES `service_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`performed_by_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "service_records_performed_by_check" CHECK("service_records"."performed_by" in ('self', 'member', 'third_party'))
);
--> statement-breakpoint
CREATE INDEX `service_records_item_idx` ON `service_records` (`item_id`);--> statement-breakpoint
CREATE INDEX `service_records_job_idx` ON `service_records` (`job_id`);--> statement-breakpoint
CREATE INDEX `service_records_group_idx` ON `service_records` (`group_id`);