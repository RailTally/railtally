PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_users` (
	`id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`email` text,
	`is_instance_admin` integer DEFAULT false NOT NULL,
	`must_change_password` integer DEFAULT false NOT NULL,
	`last_login_at` integer,
	`disabled_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "users_is_instance_admin_check" CHECK("__new_users"."is_instance_admin" in (0, 1)),
	CONSTRAINT "users_must_change_password_check" CHECK("__new_users"."must_change_password" in (0, 1))
);
--> statement-breakpoint
INSERT INTO `__new_users`("id", "display_name", "email", "is_instance_admin", "last_login_at", "disabled_at", "created_at", "updated_at") SELECT "id", "display_name", "email", "is_instance_admin", "last_login_at", "disabled_at", "created_at", "updated_at" FROM `users`;--> statement-breakpoint
DROP TABLE `users`;--> statement-breakpoint
ALTER TABLE `__new_users` RENAME TO `users`;--> statement-breakpoint
PRAGMA foreign_keys=ON;