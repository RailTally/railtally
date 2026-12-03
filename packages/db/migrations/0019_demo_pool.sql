ALTER TABLE `demo_sandboxes` ADD `claimed_at` integer;--> statement-breakpoint
-- Sandboxes made before the pool already belong to visitors.
UPDATE `demo_sandboxes` SET `claimed_at` = `created_at`;
