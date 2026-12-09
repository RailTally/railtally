CREATE TABLE `demo_visits` (
	`id` text PRIMARY KEY NOT NULL,
	`day` text NOT NULL,
	`country` text DEFAULT '' NOT NULL,
	`region` text DEFAULT '' NOT NULL,
	`count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `demo_visits_place_uq` ON `demo_visits` (`day`,`country`,`region`);