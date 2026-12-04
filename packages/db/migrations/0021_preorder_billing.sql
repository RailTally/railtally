ALTER TABLE `order_lines` ADD `from_order_id` text REFERENCES orders(id);--> statement-breakpoint
CREATE INDEX `order_lines_from_order_idx` ON `order_lines` (`from_order_id`);