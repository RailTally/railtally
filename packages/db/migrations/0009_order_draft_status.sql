PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`direction` text DEFAULT 'purchase' NOT NULL,
	`retailer_id` text,
	`order_number` text,
	`ordered_on` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`currency` text NOT NULL,
	`fx_rate_to_base` real,
	`subtotal_minor` integer DEFAULT 0 NOT NULL,
	`shipping_minor` integer DEFAULT 0 NOT NULL,
	`tax_minor` integer DEFAULT 0 NOT NULL,
	`fees_minor` integer DEFAULT 0 NOT NULL,
	`discount_minor` integer DEFAULT 0 NOT NULL,
	`shipping_cost_minor` integer DEFAULT 0 NOT NULL,
	`total_minor` integer DEFAULT 0 NOT NULL,
	`net_received_minor` integer,
	`allocation_method` text DEFAULT 'even' NOT NULL,
	`notes` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`retailer_id`) REFERENCES `retailers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "orders_direction_check" CHECK("__new_orders"."direction" in ('purchase', 'sale')),
	CONSTRAINT "orders_status_check" CHECK("__new_orders"."status" in ('open', 'partially_received', 'complete', 'cancelled', 'draft')),
	CONSTRAINT "orders_allocation_method_check" CHECK("__new_orders"."allocation_method" in ('even', 'by_price')),
	CONSTRAINT "orders_non_negative_check" CHECK("__new_orders"."shipping_minor" >= 0 and "__new_orders"."tax_minor" >= 0 and "__new_orders"."fees_minor" >= 0 and "__new_orders"."discount_minor" >= 0 and "__new_orders"."shipping_cost_minor" >= 0),
	CONSTRAINT "orders_sale_only_fields_check" CHECK("__new_orders"."direction" = 'sale' or ("__new_orders"."shipping_cost_minor" = 0 and "__new_orders"."net_received_minor" is null)),
	CONSTRAINT "orders_fx_rate_check" CHECK("__new_orders"."fx_rate_to_base" > 0)
);
--> statement-breakpoint
INSERT INTO `__new_orders`("id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "direction", "retailer_id", "order_number", "ordered_on", "status", "currency", "fx_rate_to_base", "subtotal_minor", "shipping_minor", "tax_minor", "fees_minor", "discount_minor", "shipping_cost_minor", "total_minor", "net_received_minor", "allocation_method", "notes") SELECT "id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "direction", "retailer_id", "order_number", "ordered_on", "status", "currency", "fx_rate_to_base", "subtotal_minor", "shipping_minor", "tax_minor", "fees_minor", "discount_minor", "shipping_cost_minor", "total_minor", "net_received_minor", "allocation_method", "notes" FROM `orders`;--> statement-breakpoint
DROP TABLE `orders`;--> statement-breakpoint
ALTER TABLE `__new_orders` RENAME TO `orders`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `orders_date_idx` ON `orders` (`collection_id`,`ordered_on`);--> statement-breakpoint
CREATE INDEX `orders_retailer_idx` ON `orders` (`retailer_id`);