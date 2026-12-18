PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_order_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`order_id` text NOT NULL,
	`line_no` integer NOT NULL,
	`kind` text NOT NULL,
	`item_id` text,
	`product_id` text,
	`expense_category_id` text,
	`description` text,
	`quantity` integer DEFAULT 1 NOT NULL,
	`unit_price_minor` integer DEFAULT 0 NOT NULL,
	`line_total_minor` integer DEFAULT 0 NOT NULL,
	`alloc_shipping_minor` integer DEFAULT 0 NOT NULL,
	`alloc_tax_minor` integer DEFAULT 0 NOT NULL,
	`alloc_fees_minor` integer DEFAULT 0 NOT NULL,
	`alloc_discount_minor` integer DEFAULT 0 NOT NULL,
	`alloc_shipping_cost_minor` integer DEFAULT 0 NOT NULL,
	`from_order_id` text,
	`adds_track` integer DEFAULT true NOT NULL,
	`arrives_loose` integer DEFAULT false NOT NULL,
	`ships_later` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`expense_category_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`from_order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "order_lines_kind_check" CHECK("__new_order_lines"."kind" in ('item', 'parts', 'expense')),
	CONSTRAINT "order_lines_adds_track_check" CHECK("__new_order_lines"."adds_track" in (0, 1)),
	CONSTRAINT "order_lines_arrives_loose_check" CHECK("__new_order_lines"."arrives_loose" in (0, 1)),
	CONSTRAINT "order_lines_ships_later_check" CHECK("__new_order_lines"."ships_later" in (0, 1)),
	CONSTRAINT "order_lines_item_line_has_item_check" CHECK("__new_order_lines"."kind" <> 'item' or "__new_order_lines"."item_id" is not null),
	CONSTRAINT "order_lines_quantity_check" CHECK("__new_order_lines"."quantity" >= 1)
);
--> statement-breakpoint
INSERT INTO `__new_order_lines`("id", "collection_id", "order_id", "line_no", "kind", "item_id", "product_id", "expense_category_id", "description", "quantity", "unit_price_minor", "line_total_minor", "alloc_shipping_minor", "alloc_tax_minor", "alloc_fees_minor", "alloc_discount_minor", "alloc_shipping_cost_minor", "from_order_id", "adds_track", "arrives_loose", "created_at", "updated_at") SELECT "id", "collection_id", "order_id", "line_no", "kind", "item_id", "product_id", "expense_category_id", "description", "quantity", "unit_price_minor", "line_total_minor", "alloc_shipping_minor", "alloc_tax_minor", "alloc_fees_minor", "alloc_discount_minor", "alloc_shipping_cost_minor", "from_order_id", "adds_track", "arrives_loose", "created_at", "updated_at" FROM `order_lines`;--> statement-breakpoint
DROP TABLE `order_lines`;--> statement-breakpoint
ALTER TABLE `__new_order_lines` RENAME TO `order_lines`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `order_lines_order_line_no_uq` ON `order_lines` (`order_id`,`line_no`);--> statement-breakpoint
CREATE INDEX `order_lines_item_idx` ON `order_lines` (`item_id`);--> statement-breakpoint
CREATE INDEX `order_lines_from_order_idx` ON `order_lines` (`from_order_id`);--> statement-breakpoint
-- Ships later (data-model §13 2026-12-18): an item still preordered on a purchase ships after the
-- rest of its order, so the order's shipping skips its line. Core `applyOrderSplitRules` re-splits
-- the stored shares at startup (orders.split_rules 3).
UPDATE `order_lines` SET `ships_later` = 1 WHERE `kind` = 'item' AND `item_id` IN (SELECT `id` FROM `items` WHERE `status` = 'preordered') AND `order_id` IN (SELECT `id` FROM `orders` WHERE `direction` = 'purchase');