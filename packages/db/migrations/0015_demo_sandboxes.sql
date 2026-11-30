CREATE TABLE `demo_sandboxes` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `demo_sandboxes_user_uq` ON `demo_sandboxes` (`user_id`);--> statement-breakpoint
CREATE INDEX `demo_sandboxes_expires_idx` ON `demo_sandboxes` (`expires_at`);