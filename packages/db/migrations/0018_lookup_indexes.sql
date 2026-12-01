CREATE INDEX `memberships_user_idx` ON `memberships` (`user_id`);--> statement-breakpoint
CREATE INDEX `track_movements_group_idx` ON `track_movements` (`group_id`);--> statement-breakpoint
CREATE INDEX `track_movements_order_line_idx` ON `track_movements` (`order_line_id`);