CREATE TABLE `user_preferences` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "user_preferences_value_check" CHECK(json_valid("user_preferences"."value"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_preferences_user_key_uq` ON `user_preferences` (`user_id`,`key`);